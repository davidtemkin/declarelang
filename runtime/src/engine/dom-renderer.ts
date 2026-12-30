// engine/dom-renderer — THE DOM RENDERER, BY HANDLE (renderer.ts): each view is one element, kept by
// handle, and every view is written the same way — its place and size, transform (3D included),
// visibility, opacity, paint (fill, corners, stroke, shadow), clip (box and path), effects (blend,
// filter, backdrop, mask), text (a text's look is a class of one shared sheet), drawing, field, link,
// accessibility and input (a sink asked for on the first event that reaches it). A template's first
// view is the recipe its later ones are cloned from.
//
// NO VIEW OBJECTS, but for the features the browser keeps state for: a scroller, the root page, an
// image or media, an island, a rich-text flow. A view with one adopts a DomSurface over its own
// element (dom-backend.ts), which holds that feature's state; everything else about the view stays
// as this renderer writes it.

import { SLOW } from "./slow.js";
import type { Renderer, Handle } from "./renderer.js";
import type { Bitmap, EditableSpec, InputSink, InputWants, RichNode, MaskSpec } from "../backend.js";
import { refusedRef } from "../backend.js";
import { EditBox } from "../editable-dom.js";
import { replay, rasterPad, rasterTotalCap, RASTER_MAX_DIM, type DisplayList } from "../draw.js";
import type { TextStyle } from "../measure.js";
import { colorToCss, gradientCss, strokeUniform, type BoxStroke, type Fill, type Filter } from "../value.js";
import { sideShadows } from "../stroke-sides.js";
import { fontString, fontMetrics, effectiveFamily, cssWeight, transformText } from "../measure.js";
import { renderClamped, type ClampRule } from "../text-clamp.js";
import { onFontsLoaded } from "../face-table.js";
import { DomBackend, bare, revealElement, provideLookStats, movingFocus, pointerTarget, setClipPath, insideClipOf, setSelectableRegion, boxClip, noteGivenHeight, anchorEnds, setEndAnchor,
  placeChild, partitioned, orderPartition, setDirection, setBlend, setBackdrop, setFilter, setIgnoreClip, type DomSurface } from "../dom-backend.js";
import { domTransform3D, type Spec3D } from "../projective.js";
import { provideStencilDrawing, stencilRepainted, forgetStencil, setMask } from "../dom-effects.js";
import { onDprChange } from "../dpr.js";
import { drawingOf } from "./drawing.js";
import { sharedClock } from "../animate.js";
import { cssMatrix, isIdentity, IDENTITY as IDENTITY_M, type Affine } from "../affine.js";
import { TRANSFORMS, TX } from "../page-scroll.js";
import { sayOnce } from "./say.js";
import { profileHook } from "../reactive.js";
import { objectOf } from "./objects.js";
import { rootOf } from "./store.js";
import { resolvePath } from "../asset-base.js";

type ViewEl = HTMLElement & { $dk?: number; /** its last fill, once it has had one (a text field made in it follows it) */ $fill?: Fill };
type ShadowV = { dx: number; dy: number; blur: number; color: number };
type Sinked = { sink: InputSink; wants: InputWants };

const A11Y = typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__;
const SHEET = ".dk{position:absolute;left:0;top:0;margin:0;padding:0;border:0;box-sizing:border-box;pointer-events:none}.dk.t{white-space:pre;pointer-events:var(--sel,none)}.dk.in{pointer-events:var(--pe,auto)}.dk.ns{user-select:none;-webkit-user-select:none;--sel:none}.dk:focus{outline:none}";
let sheet: CSSStyleSheet | null = null;
function rules(): CSSStyleSheet {
  if (sheet === null) {
    const sh = document.createElement("style");
    sh.textContent = SHEET;
    document.head.appendChild(sh);
    sheet = sh.sheet!;
  }
  return sheet;
}

/** Each drawing's element and list; `owed`: hidden, it holds no pixels (main's hidden-raster skip:
 *  a zero-sized canvas holds no backing store) and paints when it is shown again.
 *
 *  A small drawing that holds still — a check mark, a chevron, an icon — is shown as an image on a
 *  plain element, not on a canvas of its own: the browser makes every <canvas> a compositor layer,
 *  and a page of small marks then has hundreds, each weighed again in every frame anything changes
 *  (Chrome's layerization: 40 ms a frame on a page of 120 rows of controls, 1.7 without). Its pixels
 *  are the canvas's, rastered by the same replay onto a shared canvas and kept as an image, one per
 *  look (a list's hundred chevrons are one image). A large drawing, one that draws images, or one
 *  whose look keeps changing (an animation) keeps a canvas. */
type Drawn = { canvas: HTMLCanvasElement | HTMLElement; list: DisplayList; owed?: boolean; live?: boolean; misses?: number[]; shows?: string };
const DRAWN = new Map<Handle, Drawn>();
/** A drawing's raster area, in device pixels, up to which it may be shown as an image. */
const SMALL_RASTER = 256 * 256;
/** Each look's image (its raster's size, place and ops), shared by every drawing that looks so —
 *  held, as the canvas renderer's raster cache is, within a budget of decoded bytes the viewport
 *  sets (draw.ts rasterTotalCap), the least recently used let go first. */
const LOOKS = new Map<string, { url: string; bytes: number }>();
let lookBytes = 0, lookPaints = 0, lookRastered = 0;
let scratch: HTMLCanvasElement | null = null;
/** The looks held: RuntimeMetrics' graphics.rasterCache, for the DOM. */
export function lookCacheStats(): { entries: number; bytes: number; budgetScale: number; shrinks: number; paints: number; rasterized: number } {
  return { entries: LOOKS.size, bytes: lookBytes, budgetScale: 1, shrinks: 0, paints: lookPaints, rasterized: lookRastered };
}
// (a mask's stencil drawing is this renderer's: dom-effects.ts applyDomMask)
provideStencilDrawing(drawingOf);
provideLookStats(() => {
  // (the drawings this renderer holds, and their canvases' backing stores: counted when asked)
  let canvasBytes = 0;
  for (const d of DRAWN.values()) if (d.canvas instanceof HTMLCanvasElement) canvasBytes += d.canvas.width * d.canvas.height * 4;
  return { cache: lookCacheStats(), drawings: DRAWN.size, canvasBytes };
});
/** A look's image: from the cache, or rastered now (and `missed`). */
function lookImage(list: DisplayList, w: number, hh: number, k: number, x0: number, y0: number, missed: () => void, h = -1): string {
  const key = `${w}x${hh}/${k}/${x0},${y0}/${JSON.stringify(list.ops)}`;
  const had = LOOKS.get(key);
  lookPaints++;
  if (had !== undefined) { LOOKS.delete(key); LOOKS.set(key, had); return had.url; }   // (most recently used last)
  missed();
  lookRastered++;
  const c = (scratch ??= document.createElement("canvas"));
  c.width = w; c.height = hh;
  // (a software canvas: its pixels are read back as the image, and a GPU one pays a readback for each)
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
  // (while a profile records: the drawing's raster, whose and its script's share, as a canvas's)
  const p = profileHook, t0 = p === null ? 0 : performance.now();
  replay(ctx, list);
  if (p !== null) p.rastered(h >= 0 ? objectOf(h) : undefined, list, w, hh, performance.now() - t0, [k, 0, 0, k, -x0 * k, -y0 * k]);
  const url = c.toDataURL(), bytes = w * hh * 4;
  const cap = rasterTotalCap(Math.max(1, innerWidth * (devicePixelRatio || 1)) * Math.max(1, innerHeight * (devicePixelRatio || 1)) * 4);
  for (const [k0, v] of LOOKS) { if (lookBytes + bytes <= cap) break; LOOKS.delete(k0); lookBytes -= v.bytes; }
  LOOKS.set(key, { url, bytes }); lookBytes += bytes;
  return url;
}
/** Is `list`'s look kept as an image: small, drawing no images, and holding still? */
const asImage = (d: Drawn, w: number, hh: number): boolean =>
  d.live !== true && w * hh <= SMALL_RASTER && !d.list.ops.some((o) => o.op === "drawImage");
/** A clipped drawing rasters only its box: the box resized, it paints again at the new one. */
function reclip(h: Handle, e: HTMLElement): void {
  const d = DRAWN.get(h);
  if (d !== undefined && e.style.overflow === "clip") paintOrOwe(h, e, d, SEEN_SCALE.get(h) ?? 1);
}
/** Paint `h`'s drawing — or, its element hidden, owe it: the canvas let go of its pixels. */
function paintOrOwe(h: Handle, e: HTMLElement, d: Drawn, seen: number): void {
  if (e.style.display === "none") {
    if (d.canvas instanceof HTMLCanvasElement) { d.canvas.width = 0; d.canvas.height = 0; } else { d.canvas.style.backgroundImage = ""; d.shows = undefined; }
    d.owed = true; return;
  }
  d.owed = false;
  paint(e, d, seen, h);
}
/** Paint `list` into `c`: its box the drawing's bounds and their bleed (blur and shadow paint past
 *  the shapes), held to the view's box where the view clips or the ink is too far out to raster;
 *  grown to whole raster pixels so a mark lands on the same pixel whatever the box; at the device's
 *  pixel ratio. */
function paint(e: HTMLElement, d: Drawn, seen = 1, h = -1): void {
  const list = d.list;
  const b0 = list.bounds!, pad = rasterPad(list);
  const ink = pad === 0 ? b0 : { x: b0.x - pad, y: b0.y - pad, w: b0.w + 2 * pad, h: b0.h + 2 * pad };
  // (at the device's pixel ratio, times the scale the drawing is seen at: setRasterScale — or, under
  // a view that scales pixelated (`imageRendering = pixelated`), at one pixel per view unit, enlarged
  // whole by the browser)
  const k = e.closest("[data-declare-scaling]") !== null ? 1 : (window.devicePixelRatio || 1) * seen;
  const fw = parseFloat(e.style.width) || 0, fh = parseFloat(e.style.height) || 0;
  const tooFar = ink.w * k > RASTER_MAX_DIM || ink.h * k > RASTER_MAX_DIM;
  const bp = e.style.overflow === "clip" || tooFar ? toBox(ink, fw, fh) : ink;
  const x0 = Math.floor(bp.x - 1 / k), y0 = Math.floor(bp.y - 1 / k);
  const w = Math.max(1, Math.ceil((bp.x + bp.w - x0) * k + 1 - 1e-6)), hh = Math.max(1, Math.ceil((bp.y + bp.h - y0) * k + 1 - 1e-6));
  if (asImage(d, w, hh)) {
    const url = lookImage(list, w, hh, k, x0, y0, () => {
      // (a look new three times in a second of the frame clock is an animation: it goes to a canvas
      // of its own — the frame clock's, so a run driven on a virtual clock decides it the same way)
      const now = sharedClock.now(), m = (d.misses ??= []).filter((t) => now - t < 1000);
      m.push(now); d.misses = m;
      if (m.length >= 3) d.live = true;
    }, h);
    if (d.live !== true) {
      // (an image holder: a canvas — the drawing was large, and is small now — swapped for one, in
      // its place. Left a canvas, it would keep its old pixels and backing store under the image)
      if (d.canvas instanceof HTMLCanvasElement) { const n = drawingElement(false); d.canvas.replaceWith(n); d.canvas = n; d.shows = undefined; }
      const st = d.canvas.style;
      st.left = x0 + "px"; st.top = y0 + "px"; st.width = w / k + "px"; st.height = hh / k + "px";
      // (what it shows is remembered here: reading the style back would serialize the whole URL)
      if (d.shows !== url) { st.backgroundImage = `url("${url}")`; d.shows = url; }
      return;
    }
  }
  // (a canvas: an image holder swapped for one, in its place)
  // (the holder's image goes with it: one shown again later is written afresh)
  if (!(d.canvas instanceof HTMLCanvasElement)) { const n = drawingElement(true); d.canvas.replaceWith(n); d.canvas = n; d.shows = undefined; }
  const c = d.canvas as HTMLCanvasElement;
  const ctx = c.getContext("2d")!;
  if (c.width !== w || c.height !== hh || typeof ctx.reset !== "function") { c.width = w; c.height = hh; } else ctx.reset();
  c.style.left = x0 + "px"; c.style.top = y0 + "px"; c.style.width = w / k + "px"; c.style.height = hh / k + "px";
  ctx.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
  // (while a profile records: the drawing's raster, whose and its script's share — main's DomSurface)
  const p = profileHook;
  if (p === null) { replay(ctx, list); return; }
  const t0 = performance.now();
  replay(ctx, list);
  p.rastered(h >= 0 ? objectOf(h) : undefined, list, w, hh, performance.now() - t0, [k, 0, 0, k, -x0 * k, -y0 * k]);
}
/** A drawing's element: a canvas, or a plain element its image is shown on. */
function drawingElement(canvas: boolean): HTMLElement {
  const c = document.createElement(canvas ? "canvas" : "div");
  if (canvas) { (c as HTMLCanvasElement).width = 0; (c as HTMLCanvasElement).height = 0; }   // (a fresh canvas holds 300×150 of backing store before it draws)
  else { c.style.backgroundSize = "100% 100%"; c.style.backgroundRepeat = "no-repeat"; }
  c.style.position = "absolute";
  c.style.pointerEvents = "none";   // its hits are its view's box
  c.setAttribute("aria-hidden", "true");
  return c;
}
/** The part of `r` inside the box 0…w × 0…h, a unit of margin kept for an edge's antialiasing. */
function toBox(r: { x: number; y: number; w: number; h: number }, w: number, h: number): { x: number; y: number; w: number; h: number } {
  const x = Math.max(r.x, -1), y = Math.max(r.y, -1);
  return { x, y, w: Math.max(0, Math.min(r.x + r.w, w + 1) - x), h: Math.max(0, Math.min(r.y + r.h, h + 1) - y) };
}

/** The scale each drawing is seen at (engine/drawing.ts), when not 1. */
const SEEN_SCALE = new Map<Handle, number>();

/** Where each traveling view's element lives when at home (its parent's element). */
const HOME = new Map<Handle, HTMLElement>();
/** Each bare element painting in another view's frame, by that host: one inserted after it set out
 *  (an element made on its first showing travels before its parent takes it in) stays with its host,
 *  its parent noted as its home. */
const AWAY = new Map<Handle, Handle>();

/** Each text field's box, by its view's handle. */
const EDIT = new Map<Handle, EditBox>();
/** A view is being moved: a blur it causes is not the person leaving the field. */
let MOVING = false;
/** Move `e` (by `move`) without losing a focused field inside it. */
function keepingFocus(e: Element, move: () => void): void {
  const active = e.ownerDocument.activeElement as HTMLElement | null;
  const held = active !== null && active !== e.ownerDocument.body && e.contains(active) ? active : null;
  if (held === null) { move(); return; }
  MOVING = true;
  try { move(); } finally { MOVING = false; }
  if (e.ownerDocument.activeElement !== held) held.focus({ preventScroll: true });
}

/** A template's recipe: its first view's element as its values left it (cloned for each later view),
 *  its box's stroke and shadow halves, and its inline style values as read (once each). */
interface Recipe { e: ViewEl; stroke: string; shadow: string; vals: Record<string, string>; left: number | undefined; top: number | undefined; width: number | undefined; height: number | undefined }

/** A feature's calls that ask, or that a view without the feature has nothing for: answered without
 *  making the view a surface. */
const QUIET: Record<string, unknown> = { revealRichAnchor: false, hasNativeLink: false, isTraveling: false, scrollbarHeld: false, userScrollByTouch: false,
  richMetrics: null, reassertScroll: undefined, setRasterScale: undefined, setContentExtent: undefined };
/** A value that asks for nothing (a setter given it on a bare element is a no-op). */
const off = (v: unknown): boolean => v === null || v === undefined || v === false || v === "" || v === "normal" || v === "none";

/** A view's `box-shadow`: its drop shadow first, then its stroke's inset bands (exported for the tests
 *  of what the DOM paints). */
export const boxShadowCss = (shadow: string, stroke: string): string => (shadow !== "" && stroke !== "" ? shadow + ", " + stroke : shadow + stroke);
export function strokeCss(v: unknown): string {
  const st = (v ?? null) as BoxStroke;
  const uni = strokeUniform(st);
  if (uni === undefined) return sideShadows(st).join(", ");
  return uni === null ? "" : `inset 0 0 0 ${uni.width}px ${colorToCss(uni.color)}`;
}
export function shadowCss(v: unknown): string {
  const x = (v ?? null) as ShadowV | null;
  return x === null ? "" : `${x.dx}px ${x.dy}px ${x.blur}px ${colorToCss(x.color)}`;
}

/** TEXT STYLES AS CLASSES: each distinct style a bare run is given becomes one rule of the shared
 *  sheet, made the first time it is seen (a list's rows share theirs). A style a class cannot
 *  carry (a gradient or a stroke on the glyphs, a shadow, capitalized words, a line clamp) is a
 *  surface's. Whether a run is selectable is no part of its style: it is inherited, as on any page,
 *  from the nearest view that says (dom-backend.ts setSelectableRegion). */
const STYLE_CLASS = new Map<string, string>();
const STYLE_OF = new WeakMap<object, string | null>();
/** a style's class by its fields, before its CSS is written out (most new records repeat one) */
const BY_FIELDS = new Map<string, string | null>();
function styleClass(x: TextStyle): string | null {
  const memo = STYLE_OF.get(x);
  if (memo !== undefined) return memo;
  const tf = x.textFill;
  if ((tf != null && typeof tf !== "number") || x.shadow != null || x.textStroke != null || (x.textTransform === "capitalize" || x.textTransform === "capitalizeWords")
    || (x.maxLines ?? 0) > 0) { STYLE_OF.set(x, null); return null; }
  const k = `${x.fontFamily}|${x.fontSize}|${x.fontWeight}|${x.italic}|${x.letterSpacing}|${x.color}|${tf}|${x.align}|${x.direction}|${x.wrap}|${x.textTransform}|${x.smallCaps}|${x.underline}|${x.strike}|${x.padTop},${x.padRight},${x.padBottom},${x.padLeft}|${x.lineHeight}|${(x as { face?: unknown }).face}|${(x as { numeralStyle?: unknown }).numeralStyle}|${(x as { numeralWidth?: unknown }).numeralWidth}|${(x as { slashedZero?: unknown }).slashedZero}`;
  const known = BY_FIELDS.get(k);
  if (known !== undefined) { STYLE_OF.set(x, known); return known; }
  const cls = styleClassOf(x);
  BY_FIELDS.set(k, cls);
  return cls;
}
function styleClassOf(x: TextStyle): string | null {
  const tf = x.textFill;
  if ((tf != null && typeof tf !== "number") || x.shadow != null || x.textStroke != null || (x.textTransform === "capitalize" || x.textTransform === "capitalizeWords")
    || (x.maxLines ?? 0) > 0) { STYLE_OF.set(x, null); return null; }
  const decl = declOf(x);
  let cls = STYLE_CLASS.get(decl);
  if (cls === undefined) {
    cls = "dks" + STYLE_CLASS.size;
    STYLE_CLASS.set(decl, cls);
    const sh = rules();
    sh.insertRule(`.dk.${cls}{${decl}}`, sh.cssRules.length);
    CLASSED.push({ cls, x, decl });
  }
  STYLE_OF.set(x, cls);
  return cls;
}
/** Each class made, with the style it was made from: its line height is the font's own when the
 *  style names none, so a face that lands after the class was made rewrites its rule in place */
const CLASSED: { cls: string; x: TextStyle; decl: string }[] = [];
onFontsLoaded(() => {
  // (after the measurer has heard the face: the listeners are called before its generation moves)
  queueMicrotask(() => {
    if (CLASSED.length === 0) return;
    const sh = rules();
    for (const c of CLASSED) {
      const decl = declOf(c.x);
      if (decl === c.decl) continue;
      const sel = `.dk.${c.cls}`;
      for (let i = 0; i < sh.cssRules.length; i++) {
        const r = sh.cssRules[i] as CSSStyleRule;
        if (r.selectorText === sel) { sh.deleteRule(i); sh.insertRule(`${sel}{${decl}}`, i); break; }
      }
      STYLE_CLASS.delete(c.decl); STYLE_CLASS.set(decl, c.cls); c.decl = decl;
    }
  });
});
function declOf(x: TextStyle): string {
  const tf = x.textFill;
  const font = fontString(x);
  const m = fontMetrics(font);
  const adv = x.lineHeight != null && x.lineHeight > 0 ? Math.round(x.fontSize * x.lineHeight) : m.ascent + m.descent;
  const pt = x.padTop ?? 0, pr = x.padRight ?? 0, pb = x.padBottom ?? 0, pl = x.padLeft ?? 0;
  const deco = ((x.underline ? "underline " : "") + (x.strike ? "line-through" : "")).trim();
  const decl = `font:${font};line-height:${adv}px;color:${colorToCss(typeof tf === "number" ? tf : x.color)};`
    + (x.letterSpacing !== 0 ? `letter-spacing:${x.letterSpacing}px;` : "")
    // (left said too: an element's own default is its start, which in a right-to-left run is right)
    + (x.align === "right" || x.align === "center" || x.align === "left" ? `text-align:${x.align};` : "")
    // (its own direction, worked out: under `auto` it is this text's first letter that says, not its box's)
    + (x.direction !== undefined ? `direction:${x.direction};` : "")
    + (x.wrap === true ? "white-space:pre-wrap;" : "")
    + (x.textTransform === "uppercase" || x.textTransform === "lowercase" ? `text-transform:${x.textTransform};` : "")
    + (x.smallCaps ? "font-variant:small-caps;" : "") + (deco !== "" ? `text-decoration:${deco};` : "")
    + (pt || pr || pb || pl ? `padding:${pt}px ${pr}px ${pb}px ${pl}px;` : "");
  return decl;
}

/** The longest increasing subsequence of `a`, as a set of its values. */
function increasingRun(a: number[]): Set<number> {
  const tails: number[] = [], prevIx: number[] = new Array(a.length), tailIx: number[] = [];
  for (let i = 0; i < a.length; i++) {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (tails[m] < a[i]) lo = m + 1; else hi = m; }
    tails[lo] = a[i]; tailIx[lo] = i;
    prevIx[i] = lo > 0 ? tailIx[lo - 1] : -1;
  }
  const out = new Set<number>();
  for (let i = tailIx[tails.length - 1] ?? -1; i >= 0; i = prevIx[i]) out.add(a[i]);
  return out;
}

export interface DomRenderer extends Renderer {
  platformFocus?: (h: Handle) => boolean;
  platformPress?: (h: Handle) => boolean | null;
  resolveInput?: (h: Handle) => Sinked | null;
  rewrite?: (h: Handle) => void;
}

/** A run the shared sheet cannot style (a shadow, a gradient fill, an outline, a clamp,
 *  capitalized text): its look written on its own element, as main's DomSurface writes it
 *  (dom-backend.ts setTextStyle), and — clamped — its text cut by the shared rule (text-clamp.ts),
 *  never the browser's own, which loses its ellipsis off centred lines. */
interface Inline { raw: string; rule: ClampRule | null; cap: boolean }
function inlineStyle(e: HTMLElement, st: TextStyle, run: Inline): void {
  const s = e.style as CSSStyleDeclaration & { webkitBackgroundClip: string; webkitTextFillColor: string; webkitTextStroke: string; webkitUserSelect: string };
  s.paddingLeft = (st.padLeft ?? 0) + "px"; s.paddingTop = (st.padTop ?? 0) + "px"; s.paddingRight = (st.padRight ?? 0) + "px";
  s.fontFamily = effectiveFamily(st); s.fontSize = st.fontSize + "px"; s.fontWeight = cssWeight(st.fontWeight);
  s.fontStyle = st.italic ? "italic" : "normal";
  s.letterSpacing = st.letterSpacing === 0 ? "normal" : st.letterSpacing + "px";
  const tf = st.textFill;
  if (tf != null && typeof tf !== "number") {
    s.backgroundImage = gradientCss(tf as never); s.webkitBackgroundClip = "text"; s.backgroundClip = "text"; s.webkitTextFillColor = "transparent"; s.color = "transparent";
  } else {
    s.backgroundImage = ""; s.backgroundClip = ""; s.webkitTextFillColor = "";
    s.color = colorToCss(typeof tf === "number" ? tf : st.color);
  }
  const sh = st.shadow ?? null;
  s.textShadow = sh === null ? "" : `${sh.dx}px ${sh.dy}px ${sh.blur}px ${colorToCss(sh.color)}`;
  const ol = st.textStroke;
  s.webkitTextStroke = ol != null ? `${ol.width}px ${colorToCss(ol.color)}` : "";
  s.paintOrder = ol != null ? "stroke fill" : "";
  // capitalize is applied to the text (Chrome decides a word's start across elements); upper and lower are CSS
  run.cap = st.textTransform === "capitalize" || st.textTransform === "capitalizeWords";
  s.textTransform = run.cap ? "none" : st.textTransform ?? "none";
  s.fontVariant = st.smallCaps ? "small-caps" : "normal";
  s.textDecoration = ((st.underline ? "underline " : "") + (st.strike ? "line-through" : "")).trim() || "none";
  s.whiteSpace = st.wrap ? "pre-wrap" : "pre";
  s.textAlign = st.align ?? "left"; s.direction = st.direction ?? "";
  const m = fontMetrics(fontString(st));
  s.lineHeight = (st.lineHeight != null && st.lineHeight > 0 ? Math.round(st.fontSize * st.lineHeight) : m.ascent + m.descent) + "px";
  const clamp = st.maxLines != null && st.maxLines > 0 ? st.maxLines : 0;
  run.rule = clamp > 0 ? { max: clamp, wrap: st.wrap === true, font: fontString(st), letterSpacing: st.letterSpacing, transform: st.textTransform } : null;
  s.overflow = clamp > 0 ? "hidden" : "";
  showInline(e, run);
}
/** An inline run's text as shown: clamped to its rule where it has one, capitalized where it asks. */
function showInline(e: HTMLElement, run: Inline): void {
  const text = run.cap ? transformText(run.raw, "capitalize") : run.raw;
  const last = e.lastElementChild, link = last !== null && last.tagName === "A" ? last : null;
  if (run.rule !== null) renderClamped(e, text, run.rule, (parseFloat(e.style.width) || 0) - (parseFloat(e.style.paddingLeft) || 0) - (parseFloat(e.style.paddingRight) || 0));
  else if (e.textContent !== text) e.textContent = text;
  // (writing the text empties the element: its link, where it has one, goes back over it)
  if (link !== null && link.parentNode !== e) e.appendChild(link);
}

/** The page's DOM renderer: one, whatever boots on the page (an app, its Inspector, a tenant). */
let THE: DomRenderer | null = null;
export function domRenderer(): DomRenderer { return THE ??= makeDomRenderer(); }
function makeDomRenderer(): DomRenderer {
  const B = new DomBackend();
  // (the device's pixel ratio changed — a browser zoom, another display: every drawing paints again
  // at the new density)
  onDprChange(() => true, () => { for (const [h, d] of DRAWN) { const e = d.canvas.parentElement; if (e !== null) paintOrOwe(h, e, d, SEEN_SCALE.get(h) ?? 1); } });
  let listening = false;
  /** each view's element, bare or its surface's; the surfaces of the promoted */
  const el: (ViewEl | undefined)[] = [];
  const OBJ: (DomSurface | undefined)[] = [];
  // (a handle below zero — the host's own, a rich text's run laid out by the host — is a view's
  // element like any other, kept at its negative index)
  const get = (h: Handle): ViewEl | undefined => el[h];
  const objOf = (h: Handle): DomSurface | undefined => OBJ[h];
  /** a bare run's text node */
  const textNode: (Text | undefined)[] = [];
  /** the runs styled on their own element (inlineStyle), with their whole text */
  const INLINE = new Map<number, Inline>();
  /** a bare box's two box-shadow halves (its stroke's rings, its drop shadow) */
  const halves = new Map<number, { stroke: string; shadow: string }>();
  /** what a bare element is to assistive technology, as last written */
  const SEM = new Map<number, { el: HTMLElement; attrs: Readonly<Record<string, string>> }>();
  /** the bare views faded out (opacity 0), told to assistive technology */
  const FADED = new Set<number>();
  const LINK_EL = new Map<number, HTMLAnchorElement>();
  /** the opacity each bare view last wrote; those given a layer for a change */
  const OPAC = new Map<number, number>();
  const LAYERED = new Set<number>();
  /** Views being shown for the first time (made, not yet inserted): what they are written then is
   *  their first look, not a change. */
  const FRESH = new Set<number>();
  /** templates whose views are made as surfaces (one of them needed one while it was first written) */
  const OBJECTS = new WeakSet<object>();
  /** the view being made now, and its template: a promotion while it is first written marks the template */
  let making = -1, makingKey: object | null = null;
  /** each template's recipe: its first view's element as its values left it, and its box's halves */
  const RECIPES = new WeakMap<object, Recipe>();
  /** The same value, as the browser holds it: a length it serializes to six digits ("3.73828px"
   *  for 3.73828125) is the length written. */
  const samePx = (had: string, v: string): boolean =>
    had === v || (had.endsWith("px") && v.endsWith("px") && !had.includes(" ") && !v.includes(" ") && Math.abs(parseFloat(had) - parseFloat(v)) < 1e-4);
  /** A view's element cloned from its template's recipe and not written since: its style is the
   *  recipe's, read from the recipe (once per template), so a value it already has is not written.
   *  Its own `style` is never touched until one is: in Chrome merely reading an element's `style`
   *  gives it its own copy of its inline style (browser memory, per element). */
  const CLONED: (Recipe | undefined)[] = [];
  const recipeVal = (rc: Recipe, prop: string): string => (rc.vals[prop] ??= (rc.e.style as unknown as Record<string, string>)[prop]);
  /** The inline values `setStyle` last wrote on an element, by property: what the element holds, read
   *  without asking it — in Chrome reading an inline style serializes it, and a scrub that moves every
   *  tile each frame paid more for the reads than for the writes. (Only `setStyle`'s properties write
   *  these, and nothing else writes them on a view's element; `isolation`, written directly too, is
   *  not remembered.) */
  const WROTE = new WeakMap<ViewEl, Record<string, string>>();
  /** THE BOX EACH VIEW'S ELEMENT HOLDS — its inline left, top, width and height — as the numbers last
   *  written, a clone's its recipe's (undefined: not written, or not by these): most writes of a box
   *  give a view what it has, and a number tells without spelling a length or asking the element. */
  const LEFT: (number | undefined)[] = [], TOP: (number | undefined)[] = [], WIDTH: (number | undefined)[] = [], HEIGHT: (number | undefined)[] = [];
  /** Write one side of `h`'s box, unless the element holds it. (A surface's element is always written,
   *  as in setStyle: its feature writes some of the same properties.) */
  const setSide = (h: Handle, e: ViewEl, held: (number | undefined)[], prop: "left" | "top" | "width" | "height", v: number): void => {
    if (held[h] === v && OBJ[h] === undefined) return;
    held[h] = v;
    e.style[prop] = v + "px";
  };
  /** `e`'s inline `prop` as it stands (a fresh clone's: its recipe's). */
  const styleOf = (h: Handle, e: ViewEl, prop: string): string => {
    const w = WROTE.get(e)?.[prop];
    if (w !== undefined) return w;
    const rc = CLONED[h]; return rc !== undefined ? recipeVal(rc, prop) : (e.style as unknown as Record<string, string>)[prop];
  };
  /** Set `e`'s inline `prop` to `v`, unless it holds it already. */
  const setStyle = (h: Handle, e: ViewEl, prop: string, v: string): void => {
    let w = WROTE.get(e);
    // (a value it wrote is the string it wrote: the same number spells the same length)
    const had = w?.[prop];
    // (a surface's element is always written: its feature writes some of the same properties — a
    // pinned view's end anchor, the root's size — so what this cache last wrote may not stand)
    if ((had !== undefined ? had === v : samePx(styleOf(h, e, prop), v)) && OBJ[h] === undefined) return;
    CLONED[h] = undefined;
    (e.style as unknown as Record<string, string>)[prop] = v;
    if (prop !== "isolation") { if (w === undefined) WROTE.set(e, (w = {})); w[prop] = v; }
  };
  const lazy = (x: HTMLElement): Sinked | null => { const k = (x as ViewEl).$dk; return k === undefined ? null : R.resolveInput?.(k) ?? null; };

  /** A call this renderer does not carry yet: said once per kind (development builds); the view
   *  stays a bare element. */
  const notCarried = (what: string): void => {
    if (typeof __DECLARE_DEV_SWITCHES__ === "undefined" || !__DECLARE_DEV_SWITCHES__) return;
    sayOnce("dom:" + what, `[Declare engine] the DOM renderer does not carry ${what} yet (engine.md)`, true);
  };

  /** WHERE A VIEW IS, AND ITS TRANSFORM. Its place is `left`/`top`, which the browser snaps to the
   *  pixel grid, so a still view stays crisp at a fractional place (a scaled icon placed by a
   *  layout); its 2D transform is a matrix beside it, the pivot folded in, so the CSS origin is the
   *  corner. A view out of its plane carries its place in the transform with its 3D turn, which is
   *  worked out about where it sits. TRANSFORMS records the live transforms the page's point walk
   *  inverts (page-scroll.ts), with the place where the transform carries it. */
  interface Place { m: Affine | null; px: number; py: number; d3: Spec3D | null }
  /** the views that have a transform, or had one; and where every view was placed */
  const PLACE = new Map<Handle, Place>();
  const AT_X: (number | undefined)[] = [], AT_Y: (number | undefined)[] = [];
  const placeOf = (h: Handle): Place => { let p = PLACE.get(h); if (p === undefined) PLACE.set(h, (p = { m: null, px: 0, py: 0, d3: null })); return p; };
  /** (Only a side the view has been given: first shown, it is given its x and then its y.) */
  const put2D = (h: Handle, e: ViewEl, moved: boolean): void => {
    // (a place that is no number, on a view being shown: 0 — a clone holds its recipe's until written)
    const at = (v: number | undefined): number | undefined => v === undefined || Number.isFinite(v) || !FRESH.has(h) ? v : 0;
    // (an axis a scroll plan moves is the plan's: its place is written as 0)
    const own = OBJ[h]?.planOwned() ?? null;
    const x = own?.has("x") === true ? 0 : at(AT_X[h]), y = own?.has("y") === true ? 0 : at(AT_Y[h]);
    if ((x === undefined || LEFT[h] === x) && (y === undefined || TOP[h] === y) && OBJ[h] === undefined) return;
    // (a move: a box that moves every frame gets a layer while it moves; what a view is given before
    // it is in its parent is its placing, not a move)
    if (moved && (LEFT[h] !== undefined || TOP[h] !== undefined) && !FRESH.has(h)) bare.moved(e);
    if (x !== undefined) setSide(h, e, LEFT, "left", x);
    if (y !== undefined) setSide(h, e, TOP, "top", y);
    anchorEnds(e);
  };
  const place = (h: Handle, e: ViewEl, x: number | undefined, y: number | undefined): void => {
    const moved = (x !== undefined && x !== (AT_X[h] ?? 0)) || (y !== undefined && y !== (AT_Y[h] ?? 0));
    if (x !== undefined) AT_X[h] = x;
    if (y !== undefined) AT_Y[h] = y;
    const p = PLACE.get(h);
    if (p === undefined) { put2D(h, e, moved); return; }
    const atX = AT_X[h] ?? 0, atY = AT_Y[h] ?? 0;
    // (a scroll plan's animation owns what it changes, DomSurface.setScrollPlan: the writes for those
    // stand aside — its place on an axis it moves (put2D), its transform if it scales or turns it)
    const own = OBJ[h]?.planOwned() ?? null;
    const flat = p.m !== null && !isIdentity(p.m) && !(own !== null && (own.has("scale") || own.has("scaleX") || own.has("scaleY") || own.has("rotation")));
    if (p.d3 === null) {
      if (flat) {
        if (!TRANSFORMS.has(e)) TX.live++;
        TRANSFORMS.set(e, { m: p.m!, tx: 0, ty: 0 });
        e.style.transformOrigin = "0 0";
        e.style.transform = cssMatrix(p.m!);
      } else if (TRANSFORMS.delete(e)) { TX.live--; e.style.transform = ""; e.style.transformOrigin = ""; }
      put2D(h, e, moved);
      return;
    }
    if (moved) bare.moved(e);
    setSide(h, e, LEFT, "left", 0); setSide(h, e, TOP, "top", 0);
    const m = p.m ?? IDENTITY_M;
    const t3 = p.d3 === null ? null : domTransform3D(m, atX, atY, p.px, p.py, p.d3);
    if (!TRANSFORMS.has(e)) TX.live++;
    TRANSFORMS.set(e, { m, tx: atX, ty: atY, h: t3?.h });
    e.style.transformOrigin = "0 0";
    e.style.transform = "translate(" + atX + "px," + atY + "px) " + (t3?.css ?? "") + cssMatrix(m);
  };

  /** A surface's scroll plan is placed through this renderer: the view's pivot, and its place and
   *  opacity written again when what the plan owns changes (DomSurface.setScrollPlan). */
  const hostPlans = (h: Handle, s: DomSurface): void => {
    s.planHost = {
      pivot: () => { const p = PLACE.get(h); return { x: p?.px ?? 0, y: p?.py ?? 0 }; },
      replace: () => { const v = el[h]; if (v === undefined) return; place(h, v, undefined, undefined); R.setOpacity(h, OPAC.get(h) ?? 1); },
    };
  };

  /** A view as the DOM backend's full surface, over its own element — the root's, for the page's
   *  wiring, and a view whose feature the host keeps state for (a scroller, an image, an island,
   *  rich text). Everything else the view is stays as this renderer wrote it: the surface adds the
   *  feature. Its input is wired at once (a surface's is never asked for late), and the view is
   *  written once more for what only a surface takes (a pane's padding). */
  function rootSurface(h: Handle): DomSurface {
    const e = el[h]!;
    if (h === making && makingKey !== null) OBJECTS.add(makingKey);
    const got = e.classList.contains("in") ? bare.resolve(e) : null;
    CLONED[h] = undefined;
    const s = B.adoptSurface(e);
    OBJ[h] = s;
    hostPlans(h, s);
    if (got !== null) bare.claim(e, got.sink, got.wants);
    R.rewrite?.(h);
    return s;
  }
  const rowAttr = (h: Handle, attr: string, n: number | null): void => {
    const e = el[h]; if (e === undefined) return;
    if (n !== null && !["grid", "treegrid", "table", "row"].includes(e.getAttribute("role") ?? "")) return;
    if (n === null) e.removeAttribute(attr); else e.setAttribute(attr, String(n));
  };
  const faded = (h: Handle, on: boolean): void => {
    const e = el[h]; if (e === undefined) return;
    if (on) e.setAttribute("aria-hidden", "true");
    else if (SEM.get(h)?.attrs["aria-hidden"] !== "true") e.removeAttribute("aria-hidden");
  };
  const boxShadow = (h: Handle, e: HTMLElement, half: "stroke" | "shadow", css: string): void => {
    const x = halves.get(h) ?? { stroke: "", shadow: "" };
    x[half] = css;
    halves.set(h, x);
    e.style.boxShadow = boxShadowCss(x.shadow, x.stroke);
  };

  const R: DomRenderer & Record<string, unknown> = {
    richBlocks: true,
    annotates: undefined,   // (the runtime's own accessibility rule: carried with the semantics step)
    platformFocus: undefined, platformPress: undefined, resolveInput: undefined, rewrite: undefined,
    make(h: Handle): void {
      FRESH.add(h);
      rules();
      const e = document.createElement("div") as ViewEl;
      e.className = "dk";
      e.$dk = h;
      el[h] = e;
      OBJ[h] = undefined;
    },
    makeSurface(h: Handle): void {
      FRESH.add(h);
      rules();
      const e = document.createElement("div") as ViewEl;
      e.className = "dk";
      e.$dk = h;
      el[h] = e; OBJ[h] = B.adoptSurface(e); hostPlans(h, OBJ[h]!);
    },
    has: (h: Handle): boolean => get(h) !== undefined,
    keepRecipe(h: Handle, key: object): boolean {
      // (the shortcut off: every view makes its own elements — engine/slow.ts)
      if (SLOW.has("recipe")) return false;
      if (RECIPES.has(key)) return true;
      const e = el[h];
      if (e === undefined || h < 0 || OBJ[h] !== undefined) return false;
      const x = halves.get(h);
      // (a recipe is what every view made from it shares — not the transform its first view was placed
      // with, which place() writes for each view and clears only where it wrote one)
      const c = e.cloneNode(false) as ViewEl;
      c.style.transform = ""; c.style.transformOrigin = "";
      RECIPES.set(key, { e: c, stroke: x?.stroke ?? "", shadow: x?.shadow ?? "", vals: {}, left: LEFT[h], top: TOP[h], width: WIDTH[h], height: HEIGHT[h] });
      return true;
    },
    makeFrom(h: Handle, key: object): boolean {
      FRESH.add(h);
      if (h < 0) return false;
      making = h; makingKey = key;
      // a template whose views need a surface: made as one from the start, not promoted
      if (OBJECTS.has(key)) {
        const e = document.createElement("div") as ViewEl;
        e.className = "dk";
        e.$dk = h;
        el[h] = e; OBJ[h] = B.adoptSurface(e); hostPlans(h, OBJ[h]!);
        return false;
      }
      const rc = RECIPES.get(key);
      if (rc === undefined) return false;
      const e = rc.e.cloneNode(false) as ViewEl;
      e.$dk = h;
      el[h] = e;
      OBJ[h] = undefined;
      if (rc.stroke !== "" || rc.shadow !== "") halves.set(h, { stroke: rc.stroke, shadow: rc.shadow });
      CLONED[h] = rc;
      LEFT[h] = rc.left; TOP[h] = rc.top; WIDTH[h] = rc.width; HEIGHT[h] = rc.height;
      return true;
    },
    insert(p: Handle, h: Handle, before: Handle | null): void {
      FRESH.delete(h);
      const away = AWAY.get(h), te = away === undefined ? undefined : get(away), ae = away === undefined ? undefined : get(h);
      if (te !== undefined && ae !== undefined) {
        const home = get(p), s = OBJ[h];
        // (a surface keeps its own way home: put there, and on to where it paints)
        if (s !== undefined) {
          if (home !== undefined && (ae.parentElement !== te || !s.isTraveling())) placeChild(home, ae, before === null ? null : get(before) ?? null);
          s.travelWith({ element: te } as never);
          return;
        }
        if (home !== undefined) HOME.set(h, home);
        if (ae.parentElement !== te) keepingFocus(ae, () => te.appendChild(ae));
        return;
      }
      const pe = get(p), e = get(h);
      if (pe === undefined || e === undefined) return;
      placeChild(pe, e, before === null ? null : get(before) ?? null);
    },
    order(p: Handle, ks: readonly Handle[]): void {
      // the children already in order stay (the longest increasing run); only the rest move —
      // those in the container its children live in (its clip box, where it has one), each moved by
      // placeChild, which knows where: an exempt child, or a pinned child's frame, stays where it is
      const pe = get(p);
      if (pe === undefined) return;
      // (a partitioned view lays its children out around its clip boxes, in this order)
      if (partitioned(pe)) { orderPartition(pe, ks.map((k) => get(k)).filter((e): e is ViewEl => e !== undefined)); return; }
      // (a pinned child — ignoreScroll — stands in its frame, which is what sits among its siblings:
      // ordered by the frame, a child that arrives later still goes before it, as declared)
      const placed = (e: ViewEl): Element => e.parentElement?.dataset.declareScrollframe !== undefined ? e.parentElement : e;
      const at = new Map<Element, number>();
      let box: Element | null = null;
      for (let i = 0; i < ks.length; i++) {
        const v = get(ks[i]);
        if (v === undefined || v.parentElement === null || !pe.contains(v)) continue;
        const e = placed(v);
        if (e.parentElement === null) continue;
        box ??= e.parentElement;
        if (e.parentElement === box) at.set(e, i);
      }
      if (box === null) return;
      const cur: number[] = [];
      for (let c = box.firstElementChild; c !== null; c = c.nextElementSibling) { const i = at.get(c); if (i !== undefined) cur.push(i); }
      const keep = increasingRun(cur);
      let anchor: Handle | null = null;
      for (let i = ks.length - 1; i >= 0; i--) {
        const e = get(ks[i]);
        if (e === undefined || !at.has(placed(e))) continue;
        if (!keep.has(i)) placeChild(pe, e, anchor === null ? null : get(anchor) ?? null);
        anchor = ks[i];
      }
    },
    drop(h: Handle): void {
      const e = el[h];
      if (e === undefined) return;
      const s = OBJ[h];
      LINK_EL.delete(h);
      // (a field's element still reports after it leaves the page — a selection change, a blur: to
      // no one now. Its spec names a view that is gone, whose handle may be another's by then)
      const box = EDIT.get(h);
      if (box !== undefined) box.spec = null;
      forgetStencil(h, e);
      if (s !== undefined) s.destroy();
      else { e.remove(); if (TRANSFORMS.delete(e)) TX.live--; }
      el[h] = undefined; OBJ[h] = undefined; textNode[h] = undefined; INLINE.delete(h);
      // (a host's own handle, below zero, is a property of these arrays, not a slot: it goes)
      LEFT[h] = TOP[h] = WIDTH[h] = HEIGHT[h] = AT_X[h] = AT_Y[h] = undefined;
      if (h < 0) { delete el[h]; delete OBJ[h]; delete textNode[h]; delete CLONED[h]; for (const a of [LEFT, TOP, WIDTH, HEIGHT, AT_X, AT_Y]) delete a[h]; }
      halves.delete(h); SEM.delete(h); FADED.delete(h); OPAC.delete(h); LAYERED.delete(h); FRESH.delete(h); CLONED[h] = undefined; EDIT.delete(h); DRAWN.delete(h); SEEN_SCALE.delete(h); HOME.delete(h); AWAY.delete(h);
      PLACE.delete(h);
    },
    attachRoot(host: HTMLElement, h: Handle): void {
      if (get(h) === undefined) return;
      const s = OBJ[h] ?? rootSurface(h);
      B.attachRoot(host, s);
      if (!A11Y || listening) return;
      listening = true;
      // for the views annotated by the runtime's own rule: a focus a screen reader or the browser
      // moves goes back to the focus service, and a press it makes (a click with no pointer
      // behind it) is the view's
      document.addEventListener("focusin", (ev) => {
        const k = (ev.target as ViewEl | null)?.$dk;
        if (k !== undefined) R.platformFocus?.(k);
      }, true);
      document.addEventListener("click", (ev) => {
        if (ev.detail !== 0) return;
        for (let x = ev.target as Element | null; x !== null; x = x.parentElement) {
          const k = (x as ViewEl).$dk;
          if (k === undefined) continue;
          const did = R.platformPress?.(k) ?? null;
          if (did === null) continue;
          if (did) ev.preventDefault();
          return;
        }
      }, true);
    },
    /** an island's box: its interior owns its hits, it clips its tenant, and it names it (the
     *  page's tools find a program's islands by its slot and its __childApp) */
    setTenant(h: Handle, key: string, app: object | null): void {
      if (el[h] === undefined) return;
      const s = objOf(h);
      if (s === undefined) { notCarried("islands"); return; }
      const box = s.element as HTMLElement & { __childApp?: object | null };
      box.__childApp = app;
      if (key === "") { delete box.dataset.declareSlot; return; }
      box.dataset.declareSlot = key;
      // the island is a viewport: a tenant that does not fit (a fixed-size app) pans in it
      box.style.overflow = "auto";
      box.style.pointerEvents = "var(--pe,auto)";
    },
    elementOf: (h: Handle): HTMLElement | null => get(h) ?? null,
    /** `h` paints in `host`'s frame (its element there: the host's content coordinates, carried by
     *  the platform's own scroll, lifted over the host's own children — the host isolates, so the
     *  lift stays inside it), or at home again (-1) */
    travelWith(h: Handle, host: Handle): void {
      const s = objOf(h);
      // (a surface guest — a drawn focus ring — goes to its host's element whether the host keeps a
      // surface or is a bare element: a surface's travel reads only the host's element)
      if (s !== undefined) {
        const hostEl = host < 0 ? null : get(host) ?? null;
        if (hostEl === null) AWAY.delete(h); else AWAY.set(h, host);
        return s.travelWith?.(hostEl === null ? null : ({ element: hostEl } as never));
      }
      const e = el[h]; if (e === undefined) return;
      if (host < 0) AWAY.delete(h); else AWAY.set(h, host);
      if (host < 0) {
        const home = HOME.get(h);
        if (home !== undefined) { if (e.parentElement !== home) keepingFocus(e, () => home.appendChild(e)); HOME.delete(h); e.style.zIndex = ""; }
        return;
      }
      const target = get(host);
      if (target === undefined || e.parentElement === target) return;
      if (!HOME.has(h) && e.parentElement !== null) HOME.set(h, e.parentElement);
      keepingFocus(e, () => target.appendChild(e));
      target.style.isolation = "isolate";
      e.style.zIndex = "1";
    },
    /** bring `h` into view in whatever scrolls around it (the platform's own scrollers) */
    scrollIntoView(h: Handle, align?: "start" | "nearest", smooth?: boolean, inset?: number): void {
      const s = objOf(h); if (s !== undefined) return s.scrollIntoView(align, smooth, inset);
      const e = el[h]; if (e !== undefined) revealElement(e, align, smooth, inset);
    },

    // ── a drawing (engine/drawing.ts): a canvas behind the view's children ──────────────────
    /** the scale the drawing is seen at: painted again at that density */
    setRasterScale(h: Handle, k: number): void {
      if (k === 1) SEEN_SCALE.delete(h); else SEEN_SCALE.set(h, k);
      const d = DRAWN.get(h), e = el[h];
      if (d !== undefined && e !== undefined) paintOrOwe(h, e, d, k);
    },
    setDrawing(h: Handle, list: DisplayList | null): void {
      const e = el[h]; if (e === undefined) return;
      const was = DRAWN.get(h);
      if (list === null || list.bounds === null) { was?.canvas.remove(); DRAWN.delete(h); if (was !== undefined) stencilRepainted(h); return; }
      let c = was?.canvas ?? null;
      if (c === null) {
        c = drawingElement(false);
        // behind the view's children (and above an Image's own bitmap)
        e.insertBefore(c, objOf(h)?.contentAfterImage() ?? e.firstChild);
      }
      const d: Drawn = { canvas: c, list, live: was?.live, misses: was?.misses, shows: was?.shows };
      DRAWN.set(h, d);
      paintOrOwe(h, e, d, SEEN_SCALE.get(h) ?? 1);
      // (a stencil that paints again: the views it masks take the new paint)
      stencilRepainted(h);
    },
    stencilDrawn(h: Handle): void { stencilRepainted(h); },
    /** `imageRendering = pixelated`: the subtree's resampling, its drawings painted again at one
     *  pixel per view unit (paint) */
    setScaling(h: Handle, mode: string): void {
      const e = get(h); if (e === undefined) return;
      const pixelated = mode === "pixelated";
      e.style.imageRendering = pixelated ? "pixelated" : "";
      if (pixelated) e.dataset.declareScaling = "pixelated"; else delete e.dataset.declareScaling;
      for (const [k, d] of DRAWN) { const ke = el[k]; if (ke !== undefined && e.contains(ke)) paintOrOwe(k, ke, d, SEEN_SCALE.get(k) ?? 1); }
    },
    /** an Image's bitmap (its surface's): a stencil whose bitmap arrives re-exports to what it masks */
    setImage(h: Handle, image: Bitmap | null): void {
      const s = objOf(h) ?? (get(h) !== undefined ? rootSurface(h) : undefined); if (s === undefined) return;
      s.setImage(image);
      stencilRepainted(h);
    },

    // ── a text field (NativeText's): its native element, kept to its spec (editable-dom.ts) ──
    setEditable(h: Handle, spec: EditableSpec | null): void {
      const e = get(h); if (e === undefined) return;
      let box = EDIT.get(h);
      if (box === undefined) {
        if (spec === null) return;
        EDIT.set(h, (box = new EditBox(e, () => MOVING || movingFocus(), () => e.dataset.declarePe === "none")));
      }
      box.set(spec, e.$fill ?? null);
    },
    applyEditableText(h: Handle, text: string): void { EDIT.get(h)?.text(text); },
    setSelection(h: Handle, start: number, end: number): void { EDIT.get(h)?.select(start, end); },
    textOffsetAt(h: Handle, x: number, y: number): number { return EDIT.get(h)?.offsetAt(x, y) ?? -1; },
    activateEditable(h: Handle, on: boolean): void { EDIT.get(h)?.activate(on); },
    objectOf: (h: Handle): object | null => objOf(h) ?? null,

    // ── the basics, written the same way for every view (a surface's feature follows them) ───────
    setX(h: Handle, v: number): void { const e = el[h]; if (e !== undefined) place(h, e, v, undefined); },
    setY(h: Handle, v: number): void { const e = el[h]; if (e !== undefined) place(h, e, undefined, v); },
    setWidth(h: Handle, v: number): void {
      const e = el[h]; if (e === undefined) return;
      const run = INLINE.get(h);
      if (run !== undefined && run.rule !== null) queueMicrotask(() => { if (el[h] === e) showInline(e, run); });
      setSide(h, e, WIDTH, "width", v);
      objOf(h)?.noteSize(v, undefined);
      reclip(h, e);
    },
    setHeight(h: Handle, v: number): void {
      const e = el[h]; if (e === undefined) return;
      setSide(h, e, HEIGHT, "height", v);
      noteGivenHeight(e, v);
      objOf(h)?.noteSize(undefined, v);
      anchorEnds(e);
      reclip(h, e);
    },
    setFill(h: Handle, v: unknown): void {
      const e = el[h]; if (e === undefined) return;
      objOf(h)?.noteFill(v as Fill);
      // (a field's own chrome follows the fill: the element keeps it for a field made later)
      if (v !== null || e.$fill !== undefined) e.$fill = v as Fill;
      EDIT.get(h)?.fill(v as Fill);
      setStyle(h, e, "background", typeof v === "number" ? colorToCss(v) : v !== null && typeof v === "object" ? gradientCss(v as never) : "");
    },
    setCornerRadius(h: Handle, v: unknown): void {
      const e = el[h]; if (e === undefined) return;
      setStyle(h, e, "borderRadius", typeof v === "number" ? (v > 0 ? v + "px" : "") : Array.isArray(v) && v.some((x) => x > 0) ? v.map((x: number) => Math.max(0, x) + "px").join(" ") : "");
    },
    setStroke(h: Handle, v: unknown): void {
      const e = el[h]; if (e !== undefined) boxShadow(h, e, "stroke", strokeCss(v));
    },
    setShadow(h: Handle, v: unknown): void {
      const e = el[h]; if (e !== undefined) boxShadow(h, e, "shadow", shadowCss(v));
    },
    setVisible(h: Handle, v: boolean): void {
      const e = el[h]; if (e === undefined) return;
      setStyle(h, e, "display", v ? "" : "none");
      if (v) bare.shown(e);
      // (a hidden drawing lets go of its pixels; shown, it pays them back)
      const d = DRAWN.get(h);
      if (d !== undefined && (!v || d.owed === true)) paintOrOwe(h, e, d, SEEN_SCALE.get(h) ?? 1);
    },
    setOpacity(h: Handle, v: number): void {
      const e = el[h]; if (e === undefined) return;
      // OPACITY IS PAINT, NOT PRESENCE (ruled): a fully transparent view still takes presses, as CSS
      // opacity does; `visible` and `pointerEvents` are what take a view out. An opacity that
      // changes (a fade, a scrim) gets its own layer: Safari repaints a changed opacity only within
      // the box of whatever moved with it, so a scrim outside its sliding sheet's box dimmed a strip
      // beside it (2026-10-17). A change from what this view last wrote, not from its recipe's
      // (a view shown with its opacity never written is at 1).
      const was = OPAC.get(h) ?? (FRESH.has(h) ? undefined : 1);
      if (was !== undefined && was !== v && !LAYERED.has(h)) { e.style.willChange = "opacity"; LAYERED.add(h); }
      OPAC.set(h, v);
      // (a scroll plan that owns it sets it by its animation)
      setStyle(h, e, "opacity", OBJ[h]?.planOwned()?.has("opacity") === true ? "" : String(v));
      // unseen is unread: a screen reader passes over what has faded out
      if (v === 0) { FADED.add(h); faded(h, true); }
      else if (FADED.delete(h)) faded(h, false);
    },
    setCursor(h: Handle, v: string): void {
      const e = el[h]; if (e === undefined) return;
      setStyle(h, e, "cursor", v);
      // a view's cursor shows while the pointer is over it: it is hit for it (its presses pass on)
      pointerTarget(e);
    },
    // a linked view is a real link (dom-backend setLink): a modified click — a new tab, a window —
    // is the browser's; a plain one stays the program's (engine/input.ts). Inside an embedded box a
    // reference into the program has no anchor: it would name the host page's fragment.
    setLink(h: Handle, href: string, label = ""): void {
      const e = el[h]; if (e === undefined) return;
      let a = LINK_EL.get(h);
      // (an EMBEDDED program — its root inside another program's tree or a page's marked box — keeps
      // no anchor for a fragment ref: one would target the host page's fragment (main's linkBase "");
      // its own root's mark is not that)
      const root = e.closest("[data-declare-app]");
      const embedded = href.startsWith("#") && (root !== null ? root.parentElement?.closest("[data-declare-app], [data-declare-embed]") != null : e.closest("[data-declare-embed]") !== null);
      if (href === "" || refusedRef(href) || embedded) { if (a !== undefined) { a.remove(); LINK_EL.delete(h); } return; }
      if (a === undefined) {
        a = e.ownerDocument.createElement("a");
        a.style.cssText = "position:absolute;left:0;top:0;right:0;bottom:0;z-index:1;color:transparent";
        a.addEventListener("click", (ev) => { if (ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey) ev.preventDefault(); });
        LINK_EL.set(h, a);
        e.appendChild(a);
        // (kept within the view: it never stacks over what paints above the view)
        setStyle(h, e, "isolation", "isolate");
      }
      const loc = e.ownerDocument.location;
      // (a relative address is the program's, as its assets are — App.openURL: made whole against
      // the program's folder, which a page that boots it from another folder does not share)
      a.href = href.startsWith("#") ? loc.pathname + loc.search + href : resolvePath(href, objectOf(rootOf(h)));
      if (label !== "") a.setAttribute("aria-label", label);
    },
    linkElementOf: (h: Handle): HTMLElement | null => LINK_EL.get(h) ?? null,
    setLanguage(h: Handle, lang: string): void {
      const s = objOf(h); if (s !== undefined) { s.setLanguage?.(lang); return; }
      const e = el[h]; if (e === undefined) return;
      if (e.closest("[data-declare-embed], [data-declare-app]") !== null) e.lang = lang; else e.ownerDocument.documentElement.lang = lang;
    },
    hasNativeLink(h: Handle): boolean { return LINK_EL.has(h); },
    setPointerEvents(h: Handle, v: string): void {
      const e = get(h); if (e === undefined) return;
      // the mark (a drag's and a pane's rules read it) and the variable every view below inherits:
      // a "none" switches the subtree off, an "auto" below switches part of it back on
      if (v === "") delete e.dataset.declarePe; else e.dataset.declarePe = v;
      if (v === "none" || v === "auto") e.style.setProperty("--pe", v); else e.style.removeProperty("--pe");
    },
    setText(h: Handle, text: string): void {
      const e = el[h]; if (e === undefined) return;
      const run = INLINE.get(h);
      if (run !== undefined) { run.raw = text; showInline(e, run); return; }
      let tn = textNode[h];
      if (tn === undefined || tn.parentNode !== e) {
        if (!e.classList.contains("t")) e.classList.add("t");
        tn = document.createTextNode(text);
        e.insertBefore(tn, e.firstChild);
        textNode[h] = tn;
        return;
      }
      if (tn.data !== text) tn.data = text;
    },
    setTextStyle(h: Handle, st: TextStyle): void {
      const e = el[h]; if (e === undefined) return;
      // (a run once styled on its own element stays so: what is written there would outlast a class)
      const cls = INLINE.has(h) ? null : styleClass(st);
      if (cls === null) {
        // its look on its own element: its classes and its text node give way to it
        const cl0 = e.classList;
        for (let i = cl0.length - 1; i >= 0; i--) if (cl0[i].startsWith("dks")) cl0.remove(cl0[i]);
        cl0.add("t");
        let run = INLINE.get(h);
        if (run === undefined) { run = { raw: textNode[h]?.data ?? e.textContent ?? "", rule: null, cap: false }; INLINE.set(h, run); textNode[h]?.remove(); textNode[h] = undefined; }
        inlineStyle(e, st, run);
        return;
      }
      const cl = e.classList;
      if (cl.contains(cls)) return;
      for (let i = cl.length - 1; i >= 0; i--) if (cl[i].startsWith("dks")) cl.remove(cl[i]);
      cl.add(cls);
    },
    /** a sink asked for on the first event that reaches the view (the backend's router asks) */
    setInputLater(h: Handle): void {
      const e = el[h]; if (e === undefined) return;
      // (a surface's input is wired at once: a pane's wheel, the root's router)
      if (objOf(h) !== undefined) { const got = R.resolveInput?.(h) ?? null; bare.claim(e, got?.sink ?? null, got?.wants); return; }
      bare.input(e, lazy);
    },
    setInput(h: Handle, sink: InputSink | null, wants?: InputWants): void {
      const e = el[h]; if (e === undefined) return;
      // a sink given at once, with what its handlers claim of the platform (dom-backend's claimInput)
      bare.claim(e, sink, wants);
    },
    setSemantics(h: Handle, attrs: Readonly<Record<string, string>> | null): void {
      if (el[h] === undefined) return;
      // a field says it on its native editable, which is what holds the focus; a linked view, on the
      // <a> that covers it (what is focused and followed) — as main's surface does
      const e = (EDIT.get(h) as unknown as { el?: HTMLElement } | undefined)?.el ?? LINK_EL.get(h) ?? el[h]!;
      const last = SEM.get(h);
      // written to another element last time (a link or a field that arrived since): taken off it
      if (last !== undefined && last.el !== e) for (const k of Object.keys(last.attrs)) last.el.removeAttribute(k);
      const was = last !== undefined && last.el === e ? last.attrs : null;
      if (was !== null) for (const k of Object.keys(was)) if (attrs === null || !(k in attrs)) e.removeAttribute(k);
      if (attrs !== null) for (const k in attrs) if (was?.[k] !== attrs[k]) e.setAttribute(k, attrs[k]);
      // (the ring is Declare's own: the sheet's .dk:focus takes the browser's off a view's own element)
      if (attrs !== null && "tabindex" in attrs && !e.classList.contains("dk")) e.style.outline = "none";
      if (attrs === null) SEM.delete(h); else SEM.set(h, { el: e, attrs });
    },
    setRowCount(h: Handle, n: number | null): void { rowAttr(h, "aria-rowcount", n); },
    setRowIndex(h: Handle, n: number | null): void { rowAttr(h, "aria-rowindex", n); },
    setFaded(h: Handle, on: boolean): void {
      faded(h, on);
    },
    /** its paint transform about its pivot (the pivot is in the matrix: the origin is the corner);
     *  where a point falls in it is read off the page's table of transforms (page-scroll.ts) */
    setTransform(h: Handle, m: Affine, px: number, py: number): void {
      const e = el[h]; if (e === undefined) return;
      const p = placeOf(h); p.m = m; p.px = px; p.py = py;
      place(h, e, undefined, undefined);
    },
    /** out of its plane: its own turn, seen through its parent's eye (null: in its plane) */
    setTransform3D(h: Handle, spec: Spec3D | null): void {
      const e = el[h]; if (e === undefined) return;
      placeOf(h).d3 = spec;
      e.style.backfaceVisibility = spec !== null && spec.backfaceHidden ? "hidden" : "";
      place(h, e, undefined, undefined);
    },
    /** the eye its children are seen through, about its middle (0: none) */
    setPerspective(h: Handle, px: number): void {
      const e = el[h]; if (e === undefined) return;
      e.style.perspective = px > 0 ? `${px}px` : "";
      e.style.perspectiveOrigin = px > 0 ? "50% 50%" : "";
    },
    /** a view pinned at the window's end, anchored there by the platform (dom-backend anchorEnds) */
    setEndAnchor(h: Handle, axis: "x" | "y", on: boolean): void {
      const e = el[h]; if (e === undefined) return;
      setEndAnchor(e, axis, on);
      place(h, e, undefined, undefined);
    },
    setDirection(h: Handle, d: string): void { const e = el[h]; if (e !== undefined) setDirection(e, d); },
    setBlend(h: Handle, mode: string): void { const e = el[h]; if (e !== undefined) setBlend(e, mode); },
    setBackdrop(h: Handle, spec: readonly Filter[] | null): void { const e = el[h]; if (e !== undefined) setBackdrop(e, spec); },
    setFilter(h: Handle, list: readonly Filter[] | null): void { const e = el[h]; if (e !== undefined) setFilter(e, list); },
    setMask(h: Handle, spec: MaskSpec | null): void { const e = el[h]; if (e !== undefined) setMask(e, spec); },
    /** exempt from its parent's clip (dom-backend setIgnoreClip) */
    setIgnoreClip(h: Handle, on: boolean): void { const e = el[h]; if (e !== undefined) setIgnoreClip(e, on); },
    /** its path clip; the clipped-away part of an interactive view falls through */
    setClip(h: Handle, d: string | null): void { const e = el[h]; if (e !== undefined) setClipPath(e, d); },
    setSelectableRegion(h: Handle, on: boolean | undefined): void { const e = el[h]; if (e !== undefined) setSelectableRegion(e, on); },
    /** is a view-local point inside its clip: its path, else its box */
    insideClip(h: Handle, lx: number, ly: number): boolean {
      const e = el[h]; return e !== undefined && insideClipOf(e, lx, ly);
    },
    /** containment: pixels, hits and overflow kept to the box (dom-backend boxClip) */
    setBoxClip(h: Handle, on: boolean): void {
      const e = el[h]; if (e === undefined) return;
      boxClip(e, on);
      // (a drawing held to the box, or let past it: painted again)
      const d = DRAWN.get(h);
      if (d !== undefined) paintOrOwe(h, e, d, SEEN_SCALE.get(h) ?? 1);
    },
    /** a document laid out offscreen for its numbers, on a surface made for the read and let go
     *  (dom-rich.ts lays a flow with no home out in its measuring room) */
    measureRich(nodes: readonly RichNode[], selectable: boolean, width: number) {
      const s = B.createSurface() as DomSurface;
      try {
        const got = s.setRichContent?.(nodes as never, selectable, width, () => {}, () => {});
        const m = (s as unknown as { richMetrics?: () => { firstBaseline: number | null; widest: number } }).richMetrics?.() ?? { firstBaseline: null, widest: 0 };
        return { height: typeof got === "number" && got >= 0 ? got : 0, firstBaseline: m.firstBaseline, widest: m.widest };
      } finally { s.destroy(); }
    },
    /** a bare element's children are placed from its padding by the host */
    setPadding(h: Handle, inset: unknown): void { const s = objOf(h); if (s !== undefined) s.setPadding?.(inset as never); },
  } as unknown as DomRenderer & Record<string, unknown>;

  // a feature's call (a scroll, an image, an island, rich text, the root's page): the view adopts a
  // surface over its own element, which takes the call — unless the call asks for nothing
  const probe = B.createSurface() as unknown as Record<string, unknown>;
  for (let p: object | null = probe; p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p))
    for (const n of Object.getOwnPropertyNames(p)) {
      if (n === "constructor" || n in R || n === "destroy" || typeof probe[n] !== "function") continue;
      R[n] = (h: Handle, a?: unknown, b?: unknown, c?: unknown, d?: unknown, e?: unknown, f?: unknown, g?: unknown): unknown => {
        if (get(h) === undefined) return undefined;
        const s = objOf(h);
        if (s !== undefined) return (s as unknown as Record<string, (...x: unknown[]) => unknown>)[n](a, b, c, d, e, f, g);
        if (n in QUIET) return QUIET[n];
        if (n.startsWith("set") && off(a)) return undefined;
        const made = rootSurface(h) as unknown as Record<string, (...x: unknown[]) => unknown>;
        return made[n](a, b, c, d, e, f, g);
      };
    }
  (probe as unknown as DomSurface).destroy();
  return R;
}
