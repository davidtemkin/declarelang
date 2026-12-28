// First-class drawing, per the ruled rendering model (HANDOFF "The rendering
// model"): a view's draw method runs on *invalidation* — never per frame —
// and records into a **display list** of plain-data ops. Never live pixels,
// never a stored Path2D: every op is structured-cloneable by construction, so
// a recording can cross a worker boundary later. Bounds are a first-class
// product of recording (conservative unions of op geometry, stroke-expanded).
//
// Both backends replay the same list — the Canvas backend straight into the
// shared ctx during the composite walk, the DOM backend rasterized into that
// view's own <canvas> — which is what makes a recording substrate-independent
// and lets the runtime re-host a view without re-entering user code.
//
// The vocabulary is Canvas2D, and completeness is the goal: a developer who
// knows Canvas should find Canvas. The only things left out are the ones the
// recording model genuinely cannot honor —
//   • READS (measureText, getImageData, isPointInPath/Stroke, every getter):
//     the body records ops possibly detached from any live context, so it
//     cannot answer a synchronous read.
//   • createPattern(image) and putImageData: not yet — they follow the same
//     handle model `drawImage` uses (below) when something needs them.
// Everything else — text, gradients, shadow/blur, filter, compositing,
// clipping, transforms, the full path and rect set, and `drawImage` — is here.
//
// drawImage (graphics-pass.md §7a, built 2026-09-12): the source is an `Image`
// VIEW, not a live element — the view already owns loading, natural size and
// `loaded`, and on the Mac the bridge handle. The op carries an integer HANDLE
// (the Mac bridge's own number there; a registry id on the web), so the
// recording stays plain data: the main thread resolves the handle to the
// element the view loaded, the raster worker to an ImageBitmap the client
// sent it once (raster-client.ts), the Mac to `Bridge.image(h)`. Reading the
// view's `loaded` inside the body is what re-records when the bitmap lands;
// an unloaded source records nothing.

import { DeclareError } from "./errors.js";
import { applyFilterFallback, ctxFilterSupported, isIdentity, parseFilter, type FilterSpec } from "./canvas-filter.js";
import { fontMetrics, textWidth, measuresForReal, type FontWeight, type TextTransform } from "./measure.js";
import { drawImageBitmap, drawImageOp } from "./draw-image.js";
import { nineSlice, slicesOf } from "./nine-slice.js";
import { styledRun } from "./draw-text.js";
import { colorToCss, type Color, type Gradient, type Shadow } from "./value.js";
import { resolveStopOffsets } from "./boxpaint.js";
import type { NumeralStyle, NumeralWidth } from "./font-features.js";

/** The style of one drawn run — a `style` bundle or an inline record of `Text`
 *  attribute names (text-measure.ts takes the same). A field left out takes its
 *  plain default, never an inherited value. */
export interface DrawTextStyle {
  fontFamily?: unknown; fontSize?: number; fontWeight?: FontWeight; italic?: boolean;
  letterSpacing?: number; textColor?: Color | null; textShadow?: Shadow | null;
  textTransform?: TextTransform; smallCaps?: boolean;
  numeralStyle?: NumeralStyle; numeralWidth?: NumeralWidth; slashedZero?: boolean;
  textFill?: unknown; textStroke?: unknown; underline?: boolean; strike?: boolean;
}

/** A style value may be a CSS string or a Declare `Color` (a number) — draw() is
 *  first-class with the language's Color type, so `d.fillStyle = #BCC4E2`
 *  reads like the `fill` attribute, not `"#bcc4e2"`. Strings still pass
 *  through, so the Canvas2D shape is intact. */
const cssOf = (v: string | Color): string => (typeof v === "string" ? v : colorToCss(v));

/** An axis-aligned rectangle in the recording's local coordinates. */
export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A recorded gradient — the plain-data form of a CanvasGradient. `coords` is
 *  the constructor's arguments (linear: x0,y0,x1,y1 · radial: x0,y0,r0,x1,y1,r1
 *  · conic: startAngle,x,y); `stops` is the addColorStop list. Reconstructed
 *  into a real gradient at replay. */
export interface GradientRec {
  readonly kind: "linear" | "radial" | "conic";
  readonly coords: readonly number[];
  readonly stops: ReadonlyArray<readonly [number, string]>;
}

/** The handle `createLinearGradient`/… returns — Canvas2D's exact shape
 *  (build, `addColorStop`, then assign to fillStyle/strokeStyle), but a plain
 *  accumulator so nothing live crosses the recording boundary. */
export class DrawGradient {
  /** @internal the recorded form the style setter reads. */
  readonly rec: { kind: GradientRec["kind"]; coords: number[]; stops: [number, string][] };
  constructor(kind: GradientRec["kind"], coords: number[]) {
    this.rec = { kind, coords, stops: [] };
  }
  addColorStop(offset: number, color: string | Color): void {
    this.rec.stops.push([offset, cssOf(color)]);
  }
}
const isGradient = (v: unknown): v is DrawGradient => v instanceof DrawGradient;
/** A `Gradient` value (what `fill` takes: `Gradient.linear(…)`), as a plain object with stops. */
const isGradientValue = (v: unknown): v is Gradient => typeof v === "object" && v !== null && !(v instanceof DrawGradient) && Array.isArray((v as Gradient).stops);
/** A `Gradient` value laid over a box `w` × `h`, as a box's `fill` lays it (boxpaint.ts). */
function gradientRec(g: Gradient, w: number, h: number): GradientRec {
  let kind: GradientRec["kind"] = "linear", coords: number[];
  if (g.kind === "radial") {
    const px = (g.cx ?? 0.5) * w, py = (g.cy ?? 0.5) * h;
    const far = Math.hypot(Math.max(px, w - px), Math.max(py, h - py));
    kind = "radial"; coords = [px, py, 0, px, py, Math.max(0.001, far * (g.r ?? 1))];
  } else if (g.kind === "conic") {
    kind = "conic"; coords = [((g.angle - 90) * Math.PI) / 180, (g.cx ?? 0.5) * w, (g.cy ?? 0.5) * h];
  } else {
    const rad = (g.angle * Math.PI) / 180, dx = Math.sin(rad), dy = -Math.cos(rad);
    const len = Math.abs(w * dx) + Math.abs(h * dy);
    coords = [w / 2 - (dx * len) / 2, h / 2 - (dy * len) / 2, w / 2 + (dx * len) / 2, h / 2 + (dy * len) / 2];
  }
  const offs = resolveStopOffsets(g);
  return { kind, coords, stops: g.stops.map((s, i) => [offs[i], colorToCss(s.color)] as const) };
}

/** Scalar context state set by simple assignment — recorded uniformly. */
type SetKey =
  | "lineWidth" | "lineCap" | "lineJoin" | "miterLimit" | "lineDashOffset"
  | "globalAlpha" | "globalCompositeOperation"
  | "shadowBlur" | "shadowColor" | "shadowOffsetX" | "shadowOffsetY"
  | "filter" | "font" | "textAlign" | "textBaseline" | "direction"
  | "letterSpacing" | "wordSpacing" | "fontKerning"
  | "imageSmoothingEnabled" | "imageSmoothingQuality";

/** One recorded draw command — plain data mirroring the Canvas2D call. */
export type DrawOp =
  // styles
  | { readonly op: "fillStyle"; readonly v?: string; readonly grad?: GradientRec }
  | { readonly op: "strokeStyle"; readonly v?: string; readonly grad?: GradientRec }
  | { readonly op: "set"; readonly k: SetKey; readonly v: string | number | boolean }
  | { readonly op: "setLineDash"; readonly segments: readonly number[] }
  // rects
  | { readonly op: "fillRect"; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  | { readonly op: "strokeRect"; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  | { readonly op: "clearRect"; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  // path building
  | { readonly op: "beginPath" }
  | { readonly op: "moveTo"; readonly x: number; readonly y: number }
  | { readonly op: "lineTo"; readonly x: number; readonly y: number }
  | { readonly op: "arc"; readonly x: number; readonly y: number; readonly r: number; readonly a0: number; readonly a1: number; readonly ccw: boolean }
  | { readonly op: "arcTo"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly r: number }
  | { readonly op: "ellipse"; readonly x: number; readonly y: number; readonly rx: number; readonly ry: number; readonly rot: number; readonly a0: number; readonly a1: number; readonly ccw: boolean }
  | { readonly op: "rect"; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  | { readonly op: "roundRect"; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly radii: number | readonly number[] }
  | { readonly op: "quadraticCurveTo"; readonly cpx: number; readonly cpy: number; readonly x: number; readonly y: number }
  | { readonly op: "bezierCurveTo"; readonly cp1x: number; readonly cp1y: number; readonly cp2x: number; readonly cp2y: number; readonly x: number; readonly y: number }
  | { readonly op: "closePath" }
  // paint
  | { readonly op: "fill"; readonly rule?: CanvasFillRule }
  | { readonly op: "stroke" }
  | { readonly op: "clip"; readonly rule?: CanvasFillRule }
  | { readonly op: "fillText"; readonly text: string; readonly x: number; readonly y: number; readonly maxWidth?: number }
  | { readonly op: "strokeText"; readonly text: string; readonly x: number; readonly y: number; readonly maxWidth?: number }
  // images — always the 9-argument shape (the recorder resolves the shorter ones)
  | { readonly op: "drawImage"; readonly h: number; readonly sx: number; readonly sy: number; readonly sw: number; readonly sh: number; readonly dx: number; readonly dy: number; readonly dw: number; readonly dh: number }
  // state + transform
  | { readonly op: "save" }
  | { readonly op: "restore" }
  | { readonly op: "translate"; readonly x: number; readonly y: number }
  | { readonly op: "rotate"; readonly angle: number }
  | { readonly op: "scale"; readonly x: number; readonly y: number }
  | { readonly op: "transform"; readonly m: readonly [number, number, number, number, number, number] }
  | { readonly op: "setTransform"; readonly m: readonly [number, number, number, number, number, number] }
  | { readonly op: "resetTransform" };

/** A finished recording: the ops, their conservative bounds (null when the
 *  recording paints nothing), and whether those bounds are EXACT. Text,
 *  transforms, and blur/filter make the painted extent uncomputable in the
 *  recorder (no measurement, no device space), so `exact` goes false and a
 *  future dirty-region culler must treat the recording as whole-view. */
export interface DisplayList {
  readonly ops: readonly DrawOp[];
  readonly bounds: Bounds | null;
  readonly exact: boolean;
  /** PER-OP painted extent, parallel to `ops` — the box each PAINT op inked,
   *  in the recording's local space (the same space as `bounds`), or null for
   *  an op that paints nothing (state, path building, transforms). This is
   *  what a replay CULLS against and what a cost model SUMS: the recorder
   *  already maps every painted extent through the live CTM before unioning
   *  it into `bounds`, so keeping each one costs an array slot and nothing
   *  else. Blur/shadow bleed is NOT in these (see `rasterPad`), exactly as it
   *  is not in `bounds`. */
  readonly extents: ReadonlyArray<Bounds | null>;
}

/** The write-only, Canvas2D-shaped context a draw method records into.
 *
 *  Write-only is a semantic, not a convenience (rendering model rule 4):
 *  reads would break replayability, worker transfer, and substrate
 *  independence, so the style properties throw on read. Inputs reach a draw
 *  method through the view's attributes; at R4, reading a constrained
 *  attribute inside draw is what re-triggers recording. */
/** What `drawImage` takes: an `Image` view (structurally — the runtime's
 *  Image class is not imported here, so this module stays a leaf). `$bitmap`
 *  is the element the view loaded (the runtime's, so `$`-named); `loaded` is the reactive fact whose read
 *  re-records the drawing when the bitmap lands. */
export interface DrawImageSource {
  readonly loaded: boolean;
  readonly $bitmap: unknown;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
}

// The image handle store (register / resolve / list a recording's handles) is
// draw-image.ts — carried by a production build only when a program calls drawImage.

export class DrawContext {
  private readonly ops: DrawOp[] = [];
  /** parallel to `ops` — see DisplayList.extents */
  private readonly extents: (Bounds | null)[] = [];
  private push(op: DrawOp): void { this.ops.push(op); this.extents.push(null); }

  /** THE VIEW'S OWN SIZE, for a drawing that sizes itself — `d.w` / `d.h`.
   *
   *  The scaffold has typed these since draw() was typed at all, so arithmetic
   *  on them compiled; the runtime never supplied them, so they read `undefined`,
   *  the arithmetic went NaN, the recording bounded to nothing and the drawing
   *  silently vanished. Typechecked, documented, and absent — found by a cold
   *  agent run, 2026-08-05.
   *
   *  GETTERS, not fields, and that is the whole design. `record()` runs inside a
   *  tracked computation, so reading the view's width here registers a dependency
   *  — meaning a plain field would make EVERY drawing re-record on resize, which
   *  is exactly the size-dependent recording the icon guidance warns costs a
   *  reallocation per frame. A getter is read only if the body reads it, so the
   *  dependency is pay-per-use: `d.w` opts a drawing into re-recording on resize,
   *  and a drawing that never mentions it never pays. */
  private readonly boxW: () => number;
  private readonly boxH: () => number;
  get w(): number { return this.boxW(); }
  get h(): number { return this.boxH(); }

  /** Who is drawing, for a warning to name: asked only when one is said. */
  private readonly who: () => string;

  constructor(boxW: () => number = () => 0, boxH: () => number = () => 0, who: () => string = () => "") {
    this.boxW = boxW;
    this.boxH = boxH;
    this.who = who;
  }

  // ── bounds bookkeeping (recording-internal, never exposed) ──
  /** Everything painted so far; null until the first paint op. */
  private ink: Bounds | null = null;
  /** Extent of the current path; reset by beginPath, kept by fill/stroke
   *  (mirroring Canvas2D, where filling does not clear the path). */
  private path: Bounds | null = null;
  /** Mirror of the recorded lineWidth, for stroke expansion. */
  private strokeHalf = 0.5;

  /** Cleared once an op paints an extent the recorder can't bound locally. */
  private exactBounds = true;
  /** Mirror of the recorded text state, for bounding a run — the same
   *  pattern as `strokeHalf` for stroke expansion. Canvas2D's defaults. */
  /** package-private: styledRun (draw-text.ts) saves and restores these */
  tFont = "10px sans-serif";
  private tAlign = "start";
  private tBaseline = "alphabetic";
  tLetter = 0;
  tWord = 0;
  /** The live transform matrix [a,b,c,d,e,f] and its save/restore stack. Every
   *  painted extent is mapped through it before it grows the ink box, so the
   *  recording's bounds land in the VIEW's local space even under scale/rotate/
   *  translate — the per-view raster canvas is then sized to what actually
   *  paints, not to the pre-transform authoring coordinates (without this a
   *  scaled illustration is sized to its unscaled box and detaches from the
   *  view as it grows). */
  private ctm: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  private ctmStack: [number, number, number, number, number, number][] = [];

  // ── styles ──
  // (a Gradient value, as `fill` takes, lays its ramp over the drawing's own box)
  set fillStyle(v: string | Color | DrawGradient | Gradient) {
    this.push(isGradient(v) ? { op: "fillStyle", grad: v.rec } : isGradientValue(v) ? { op: "fillStyle", grad: gradientRec(v, this.w, this.h) } : { op: "fillStyle", v: cssOf(v) });
  }
  get fillStyle(): string { return this.readOnly("fillStyle"); }

  set strokeStyle(v: string | Color | DrawGradient | Gradient) {
    this.push(isGradient(v) ? { op: "strokeStyle", grad: v.rec } : isGradientValue(v) ? { op: "strokeStyle", grad: gradientRec(v, this.w, this.h) } : { op: "strokeStyle", v: cssOf(v) });
  }
  get strokeStyle(): string { return this.readOnly("strokeStyle"); }

  // A canvas ignores a width that is not a positive finite number and keeps the one it
  // had; so does the recorder (an icon at zero size divides its weight by a zero unit)
  set lineWidth(v: number) { if (!(Number.isFinite(v) && v > 0)) return; this.strokeHalf = v / 2; this.push({ op: "set", k: "lineWidth", v }); }
  get lineWidth(): number { return this.readOnly("lineWidth"); }

  set lineCap(v: string) { this.push({ op: "set", k: "lineCap", v }); }
  get lineCap(): string { return this.readOnly("lineCap"); }

  set lineJoin(v: string) { this.push({ op: "set", k: "lineJoin", v }); }
  get lineJoin(): string { return this.readOnly("lineJoin"); }

  set miterLimit(v: number) { this.push({ op: "set", k: "miterLimit", v }); }
  get miterLimit(): number { return this.readOnly("miterLimit"); }

  set lineDashOffset(v: number) { this.push({ op: "set", k: "lineDashOffset", v }); }
  get lineDashOffset(): number { return this.readOnly("lineDashOffset"); }

  setLineDash(segments: number[]): void { this.push({ op: "setLineDash", segments: segments.slice() }); }

  set globalAlpha(v: number) { this.push({ op: "set", k: "globalAlpha", v }); }
  get globalAlpha(): number { return this.readOnly("globalAlpha"); }

  set globalCompositeOperation(v: string) { this.push({ op: "set", k: "globalCompositeOperation", v }); }
  get globalCompositeOperation(): string { return this.readOnly("globalCompositeOperation"); }

  // shadow/blur: the extent grows unpredictably past the shape, so bounds go loose
  set shadowBlur(v: number) { this.exactBounds = false; this.push({ op: "set", k: "shadowBlur", v }); }
  get shadowBlur(): number { return this.readOnly("shadowBlur"); }
  set shadowColor(v: string | Color) { this.push({ op: "set", k: "shadowColor", v: cssOf(v) }); }
  get shadowColor(): string { return this.readOnly("shadowColor"); }
  set shadowOffsetX(v: number) { this.exactBounds = false; this.push({ op: "set", k: "shadowOffsetX", v }); }
  get shadowOffsetX(): number { return this.readOnly("shadowOffsetX"); }
  set shadowOffsetY(v: number) { this.exactBounds = false; this.push({ op: "set", k: "shadowOffsetY", v }); }
  get shadowOffsetY(): number { return this.readOnly("shadowOffsetY"); }

  set filter(v: string) { this.exactBounds = false; this.push({ op: "set", k: "filter", v }); }
  get filter(): string { return this.readOnly("filter"); }

  set imageSmoothingEnabled(v: boolean) { this.push({ op: "set", k: "imageSmoothingEnabled", v }); }
  get imageSmoothingEnabled(): boolean { return this.readOnly("imageSmoothingEnabled"); }
  set imageSmoothingQuality(v: string) { this.push({ op: "set", k: "imageSmoothingQuality", v }); }
  get imageSmoothingQuality(): string { return this.readOnly("imageSmoothingQuality"); }

  // text state
  set font(v: string) { this.tFont = v; this.push({ op: "set", k: "font", v }); }
  get font(): string { return this.readOnly("font"); }
  set textAlign(v: string) { this.tAlign = v; this.push({ op: "set", k: "textAlign", v }); }
  get textAlign(): string { return this.readOnly("textAlign"); }
  set textBaseline(v: string) { this.tBaseline = v; this.push({ op: "set", k: "textBaseline", v }); }
  get textBaseline(): string { return this.readOnly("textBaseline"); }
  set direction(v: string) { this.push({ op: "set", k: "direction", v }); }
  get direction(): string { return this.readOnly("direction"); }
  set letterSpacing(v: string) { this.tLetter = parseFloat(v) || 0; this.push({ op: "set", k: "letterSpacing", v }); }
  get letterSpacing(): string { return this.readOnly("letterSpacing"); }
  set wordSpacing(v: string) { this.tWord = parseFloat(v) || 0; this.push({ op: "set", k: "wordSpacing", v }); }
  get wordSpacing(): string { return this.readOnly("wordSpacing"); }
  set fontKerning(v: string) { this.push({ op: "set", k: "fontKerning", v }); }
  get fontKerning(): string { return this.readOnly("fontKerning"); }

  // ── gradients (recordable handles — Canvas2D shape, plain-data payload) ──
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): DrawGradient {
    return new DrawGradient("linear", [x0, y0, x1, y1]);
  }
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): DrawGradient {
    return new DrawGradient("radial", [x0, y0, r0, x1, y1, r1]);
  }
  createConicGradient(startAngle: number, x: number, y: number): DrawGradient {
    return new DrawGradient("conic", [startAngle, x, y]);
  }

  // ── rects ──
  fillRect(x: number, y: number, w: number, h: number): void {
    this.push({ op: "fillRect", x, y, w, h });
    this.mark(x, y, x + w, y + h);
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.push({ op: "strokeRect", x, y, w, h });
    const e = this.strokeHalf;
    this.mark(x - e, y - e, x + w + e, y + h + e);
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.push({ op: "clearRect", x, y, w, h });
    this.mark(x, y, x + w, y + h);
  }

  // ── path building ──
  beginPath(): void { this.push({ op: "beginPath" }); this.path = null; }

  moveTo(x: number, y: number): void { this.push({ op: "moveTo", x, y }); this.extend(x, y, x, y); }
  lineTo(x: number, y: number): void { this.push({ op: "lineTo", x, y }); this.extend(x, y, x, y); }

  /** Bounds are the arc's own: its two ends, and each of the circle's four
   *  extremes the sweep passes — a shallow arc of a large circle is a thin
   *  box, not the circle's (a row of seats on a 900-unit radius). */
  arc(x: number, y: number, r: number, a0: number, a1: number, ccw = false): void {
    if (r < 0) { this.refused("arc", `a negative radius (${r})`); return; }
    this.push({ op: "arc", x, y, r, a0, a1, ccw });
    const TAU = Math.PI * 2;
    // the sweep as the canvas draws it: from `from`, increasing, by `sweep`
    const span = ccw ? a0 - a1 : a1 - a0;
    // a whole circle passes all four extremes: its box, with no trig
    if (span >= TAU) { this.extend(x - Math.abs(r), y - Math.abs(r), x + Math.abs(r), y + Math.abs(r)); return; }
    const sweep = ((span % TAU) + TAU) % TAU;
    const from = ccw ? a1 : a0;
    const at = (t: number): void => { const px = x + r * Math.cos(t), py = y + r * Math.sin(t); this.extend(px, py, px, py); };
    at(from);
    at(from + sweep);
    for (let k = Math.ceil(from / (Math.PI / 2)); k * (Math.PI / 2) <= from + sweep; k++) at(k * (Math.PI / 2));
  }

  /** The tangent arc's box is bounded by its two guide points (conservative:
   *  the curve stays within their span plus the corner it rounds). */
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    if (r < 0) { this.refused("arcTo", `a negative radius (${r})`); return; }
    this.push({ op: "arcTo", x1, y1, x2, y2, r });
    this.extend(x1, y1, x1, y1);
    this.extend(x2, y2, x2, y2);
  }

  ellipse(x: number, y: number, rx: number, ry: number, rot: number, a0: number, a1: number, ccw = false): void {
    if (rx < 0 || ry < 0) { this.refused("ellipse", `a negative radius (${rx < 0 ? rx : ry})`); return; }
    this.push({ op: "ellipse", x, y, rx, ry, rot, a0, a1, ccw });
    // conservative: the rotated ellipse fits in a circle of its larger radius
    const r = Math.max(Math.abs(rx), Math.abs(ry));
    this.extend(x - r, y - r, x + r, y + r);
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.push({ op: "rect", x, y, w, h });
    this.extend(x, y, x + w, y + h);
  }

  roundRect(x: number, y: number, w: number, h: number, radii: number | number[] = 0): void {
    const neg = (Array.isArray(radii) ? radii : [radii]).find((q) => q < 0);
    if (neg !== undefined) { this.refused("roundRect", `a negative radius (${neg})`); return; }
    this.push({ op: "roundRect", x, y, w, h, radii: Array.isArray(radii) ? radii.slice() : radii });
    this.extend(x, y, x + w, y + h);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.push({ op: "quadraticCurveTo", cpx, cpy, x, y });
    this.extend(cpx, cpy, cpx, cpy);
    this.extend(x, y, x, y);
  }

  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
    this.push({ op: "bezierCurveTo", cp1x, cp1y, cp2x, cp2y, x, y });
    this.extend(cp1x, cp1y, cp1x, cp1y);
    this.extend(cp2x, cp2y, cp2x, cp2y);
    this.extend(x, y, x, y);
  }

  closePath(): void { this.push({ op: "closePath" }); }


  // ── paint ──
  fill(rule?: CanvasFillRule): void {
    this.push({ op: "fill", rule });
    if (this.path) { this.mark(this.path.x, this.path.y, this.path.x + this.path.w, this.path.y + this.path.h); }
  }

  /** Stroke ink extends half the line width beyond the path box. (A sharp
   *  miter join can poke further; bounds stay advisory until dirty-region
   *  culling consumes them — the rung that lands culling owns tightening.) */
  stroke(): void {
    this.push({ op: "stroke" });
    if (this.path) {
      const e = this.strokeHalf;
      this.mark(this.path.x - e, this.path.y - e, this.path.x + this.path.w + e, this.path.y + this.path.h + e);
    }
  }

  /** Clip narrows subsequent painting to the current path — no ink of its own,
   *  scoped by save/restore. */
  clip(rule?: CanvasFillRule): void { this.push({ op: "clip", rule }); }

  // Text: the recorder has no context to measure with, so it asks the SHARED
  // measurer (measure.ts — the one both backends and Text layout already use)
  // for the run's advance and the font's ascent/descent, and bounds the run
  // from those. `exact` still goes false: the box is the FONT's bounding box
  // around the run, padded, not the glyphs' ink — enough to size a raster,
  // not enough to cull against a dirty region.
  //
  // Found by asking "is the size always known?" (DT, 2026-08-25): it was not.
  // fillText marked only its ANCHOR POINT, so a draw() whose only ink was text
  // bounded to a degenerate box, and the DOM backend — which sizes a per-view
  // canvas to the bounds — allocated a 1x1 canvas and rendered NOTHING.
  // Measured on test/probe/textbounds.declare: 0 white pixels on DOM against
  // 3597 on the canvas backend, whose bounds only gate the memo.
  // A run with a text style goes through draw-text.ts (styledRun); a plain run
  // never reaches it.
  fillText(text: string, x: number, y: number, styleOrMax?: number | DrawTextStyle, maxWidth?: number): void {
    const style = typeof styleOrMax === "object" && styleOrMax !== null ? styleOrMax : null;
    const max = style !== null ? maxWidth : (styleOrMax as number | undefined);
    const emit = (shown: string): void => {
      this.push({ op: "fillText", text: shown, x, y, maxWidth: max });
      this.exactBounds = false;
      this.textExtent(shown, x, y, max, 0);
    };
    if (style === null) emit(String(text)); else styledRun(this, style, "fill", String(text), emit);
  }
  strokeText(text: string, x: number, y: number, styleOrMax?: number | DrawTextStyle, maxWidth?: number): void {
    const style = typeof styleOrMax === "object" && styleOrMax !== null ? styleOrMax : null;
    const max = style !== null ? maxWidth : (styleOrMax as number | undefined);
    const emit = (shown: string): void => {
      this.push({ op: "strokeText", text: shown, x, y, maxWidth: max });
      this.exactBounds = false;
      this.textExtent(shown, x, y, max, this.strokeHalf);
    };
    if (style === null) emit(String(text)); else styledRun(this, style, "stroke", String(text), emit);
  }

  /** An `Image` view drawn nine-slice into a box (nine-slice.ts): cut at `slice` (one number, or
   *  [top, right, bottom, left], in the image's own pixels), corners at their own size and the rest
   *  stretched. Nine drawImage calls, so every renderer that replays a drawing draws it. */
  drawSlices(image: DrawImageSource, slice: number | readonly number[], dx: number, dy: number, dw: number, dh: number): void {
    const cut = slicesOf(slice);
    if (cut === null) { this.drawImage(image, dx, dy, dw, dh); return; }
    nineSlice(image.naturalWidth, image.naturalHeight, cut, dx, dy, dw, dh, (s, d) => this.drawImage(image, s[0], s[1], s[2], s[3], d[0], d[1], d[2], d[3]));
  }
  /** Canvas2D's three shapes over an `Image` view (draw-image.ts builds the op). */
  drawImage(image: DrawImageSource, ...a: number[]): void {
    const op = drawImageOp(image, a);
    if (op === null) return;
    this.push(op);
    this.mark(op.dx, op.dy, op.dx + op.dw, op.dy + op.dh);
  }
  /** The run's box from the mirrored text state. With no measurer at all (a
   *  bare Node test constructing a DrawContext — headless verify provides one) this
   *  falls back to the anchor point, which is what every call did before. */
  private textExtent(text: string, x: number, y: number, maxWidth: number | undefined, pen: number): void {
    let w: number, asc: number, desc: number;
    if (!measuresForReal()) { this.mark(x, y, x, y); return; }
    try {
      w = textWidth(text, this.tFont, this.tLetter);
      if (this.tWord !== 0) w += this.tWord * (text.match(/ /g)?.length ?? 0);
      const m = fontMetrics(this.tFont);
      asc = m.ascent; desc = m.descent;
    } catch {
      this.mark(x, y, x, y);
      return;
    }
    if (maxWidth !== undefined && maxWidth >= 0 && w > maxWidth) w = maxWidth;
    // the measurer is Skia's or an approximation; the renderer may be Core
    // Text. Glyph overhang, italics and metric disagreement all live in this
    // margin — 8% of the advance plus a couple of pixels each way, plus the pen
    const px = w * 0.08 + 2 + pen, py = 2 + pen;
    let x0: number;
    switch (this.tAlign) {
      case "center": x0 = x - w / 2; break;
      case "right": case "end": x0 = x - w; break;
      default: x0 = x; break;                       // left, start
    }
    const lh = asc + desc;
    let y0: number;
    switch (this.tBaseline) {
      case "top": case "hanging": y0 = y; break;
      case "middle": y0 = y - lh / 2; break;
      case "bottom": case "ideographic": y0 = y - lh; break;
      default: y0 = y - asc; break;                 // alphabetic
    }
    this.mark(x0 - px, y0 - py, x0 + w + px, y0 + lh + py);
  }

  // ── state + transform ──
  // The recorder tracks the transform matrix, so bounds stay EXACT under any
  // affine transform (the mapped corners give the local-space extent); only
  // blur/filter/text leave bounds inexact.
  save(): void { this.ctmStack.push([...this.ctm]); this.push({ op: "save" }); }
  restore(): void { const m = this.ctmStack.pop(); if (m) this.ctm = m; this.push({ op: "restore" }); }

  translate(x: number, y: number): void {
    const [a, b, c, d, e, f] = this.ctm;
    this.ctm = [a, b, c, d, a * x + c * y + e, b * x + d * y + f];
    this.push({ op: "translate", x, y });
  }
  rotate(angle: number): void {
    const s = Math.sin(angle), co = Math.cos(angle);
    this.ctm = matMul(this.ctm, [co, s, -s, co, 0, 0]);
    this.push({ op: "rotate", angle });
  }
  scale(x: number, y: number): void {
    const [a, b, c, d, e, f] = this.ctm;
    this.ctm = [a * x, b * x, c * y, d * y, e, f];
    this.push({ op: "scale", x, y });
  }
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.ctm = matMul(this.ctm, [a, b, c, d, e, f]);
    this.push({ op: "transform", m: [a, b, c, d, e, f] });
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.ctm = [a, b, c, d, e, f];
    this.push({ op: "setTransform", m: [a, b, c, d, e, f] });
  }
  resetTransform(): void { this.ctm = [1, 0, 0, 1, 0, 0]; this.push({ op: "resetTransform" }); }

  /** The finished recording. Called by record(); a DrawContext is single-use. */
  list(): DisplayList {
    return { ops: this.ops, bounds: this.ink === null ? null : { ...this.ink }, exact: this.exactBounds, extents: this.extents };
  }

  private readOnly(what: string): never {
    throw new DeclareError(
      `the draw context is write-only — ${what} cannot be read back; inputs come in through attributes (rendering model)`
    );
  }

  private extend(x0: number, y0: number, x1: number, y1: number): void {
    if (!finite4(x0, y0, x1, y1)) { this.nonFinite(); return; }
    this.path = union(this.path, x0, y0, x1, y1);
  }

  /** A mark the canvas would refuse with an exception (a negative radius): it is
   *  not recorded — a canvas throws on it, and the throw would end the drawing, or the
   *  program booting it — and is said once, naming the view. */
  private refused(op: string, what: string): void {
    const who = this.who();
    const key = `${who} ${op} refused`;
    if (NON_FINITE_SAID.has(key)) return;
    NON_FINITE_SAID.add(key);
    console.warn(`[Declare] ${who === "" ? "" : who + "."}draw(): ${op} was given ${what} — a canvas refuses it, so that mark is skipped; the rest of the drawing stands`);
  }

  /** A coordinate that is not a finite number. A canvas skips the call that
   *  carries one, so the op replays as nothing; it must not reach the ink box
   *  either, where one NaN (or ±Infinity) makes the whole drawing's raster
   *  impossible and every mark in it vanishes with it. Said once, since the
   *  drawing is otherwise silently missing a mark. */
  private nonFinite(): void {
    const op = this.ops[this.ops.length - 1]?.op ?? "a path";
    const who = this.who();
    const key = `${who} ${op}`;
    if (NON_FINITE_SAID.has(key)) return;
    NON_FINITE_SAID.add(key);
    console.warn(`[Declare] ${who === "" ? "" : who + "."}draw(): ${op} was given a coordinate that is not a finite number (NaN or Infinity) — that mark is skipped, as a canvas skips it; the rest of the drawing stands`);
  }

  /** Grow the ink box by a painted extent, mapping its four corners through
   *  the live transform first (a rotate makes the axis-aligned span of the
   *  mapped corners the tight local box). Callers pass authoring coordinates;
   *  `extend` keeps the current PATH in those same coordinates, and the
   *  transform is applied here, once, when the path/rect is committed to ink. */
  private mark(x0: number, y0: number, x1: number, y1: number): void {
    if (!finite4(x0, y0, x1, y1)) { this.nonFinite(); return; }
    const [a, b, c, d, e, f] = this.ctm;
    let mx0 = x0, my0 = y0, mx1 = x1, my1 = y1;
    if (!(a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0)) {
      const xa = a * x0 + c * y0 + e, xb = a * x1 + c * y0 + e, xc = a * x0 + c * y1 + e, xd = a * x1 + c * y1 + e;
      const ya = b * x0 + d * y0 + f, yb = b * x1 + d * y0 + f, yc = b * x0 + d * y1 + f, yd = b * x1 + d * y1 + f;
      mx0 = Math.min(xa, xb, xc, xd); my0 = Math.min(ya, yb, yc, yd);
      mx1 = Math.max(xa, xb, xc, xd); my1 = Math.max(ya, yb, yc, yd);
    }
    this.ink = union(this.ink, mx0, my0, mx1, my1);
    // the op this extent belongs to is the one just pushed — every paint op
    // pushes, then marks, and nothing marks without pushing first
    const i = this.extents.length - 1;
    if (i >= 0) this.extents[i] = union(this.extents[i], mx0, my0, mx1, my1);
  }
}

/** 2D affine compose, m·n (both [a,b,c,d,e,f]) — the CTM after `ctx.transform`
 *  or `ctx.rotate` applies n in m's current frame. */
function matMul(m: readonly number[], n: readonly number[]): [number, number, number, number, number, number] {
  const [a, b, c, d, e, f] = m;
  const [a2, b2, c2, d2, e2, f2] = n;
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}

const NON_FINITE_SAID = new Set<string>();
/** A mark the canvas threw on at replay: skipped, said once per kind. */
function refusedAtReplay(op: string, e: unknown): void {
  const key = `replay ${op}`;
  if (NON_FINITE_SAID.has(key)) return;
  NON_FINITE_SAID.add(key);
  console.warn(`[Declare] draw(): the canvas refused a ${op} (${e instanceof Error ? e.message : String(e)}) — that mark is skipped; the rest of the drawing stands`);
}
const finite4 = (a: number, b: number, c: number, d: number): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d);

/** Grow `b` to take in a box, in place (recording-internal boxes only: a
 *  path's, the ink's, an op's extent): a new object only for the first. */
function union(b: Bounds | null, x0: number, y0: number, x1: number, y1: number): Bounds {
  if (b === null) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const nx = Math.min(b.x, x0), ny = Math.min(b.y, y0);
  b.w = Math.max(b.x + b.w, x1) - nx; b.h = Math.max(b.y + b.h, y1) - ny;
  b.x = nx; b.y = ny;
  return b;
}

/** Run a draw method against a fresh recorder and return its display list. */
export function record(fn: (d: DrawContext) => void, boxW?: () => number, boxH?: () => number, who?: () => string): DisplayList {
  const d = new DrawContext(boxW, boxH, who);
  fn(d);
  return d.list();
}

/** Build a real CanvasGradient from a recorded one, against the replay ctx. */
function buildGradient(ctx: CanvasRenderingContext2D, g: GradientRec): CanvasGradient {
  const c = g.coords;
  const grad = g.kind === "linear" ? ctx.createLinearGradient(c[0], c[1], c[2], c[3])
    : g.kind === "radial" ? ctx.createRadialGradient(c[0], c[1], c[2], c[3], c[4], c[5])
    : ctx.createConicGradient(c[0], c[1], c[2]);
  for (const [o, col] of g.stops) grad.addColorStop(o, col);
  return grad;
}

/** Replay a recording into a real 2D context — the one interpreter both
 *  backends share, so a recording renders identically wherever it lands.
 *  Style state is saved/restored; the path is cleared on both sides (save/
 *  restore does not cover the current path in Canvas2D). */
/** Classify a recording's REPLAY expense — the shared half of the adaptive
 *  draw cache (rendering model): a backend may memoize the raster of an
 *  "expensive" list and blit it while (list, scale, dpr) are unchanged. Pure
 *  over the recording, so every backend gates identically. `filter` (blur is
 *  the canonical case — measured ~24ms/flush for one full-screen mesh on
 *  WebKit's deferred CPU raster) is expensive outright; otherwise expense is
 *  op volume, with gradient paints weighted (each builds a ramp at replay). */
/** The raster-policy caps — OUR frugality rules, not platform truth (the web
 *  exposes no raster budget, and its limits are uncharacterized; these keep a
 *  compliant distance from the one documented hard edge, Safari's per-canvas
 *  caps, and scale the total in VIEWPORTS because backdrop-class rasters
 *  scale with the screen). Shared so every backend prices identically. */
/** The BLEED PAD for a recording whose bounds are not exact: blur and shadow
 *  paint past the recorded shapes by amounts the recorder cannot fold into
 *  bounds — but the ops carry the radii, so a sound overscan is computable
 *  after the fact. CSS/canvas `blur(r)` is Gaussian with σ = r/2; visible
 *  support ends by ~3σ, padded here to 2.5·r for margin. Shadows add their
 *  own blur (same law) plus their offset. Shared, so a backend that rasters
 *  a recording (the memo here; the DOM's per-view canvas in its turn) covers
 *  the same painted extent everywhere. */
export function rasterPad(list: DisplayList): number {
  if (list.exact) return 0;
  // the lengths are in the drawing's units where they are set (DrawingLengths),
  // so each is carried through the transforms in force to the recording's units
  let blur = 0, shadowBlur = 0, shadowOff = 0, mag = 1;
  const saved: number[] = [];
  for (const o of list.ops) {
    switch (o.op) {
      case "save": saved.push(mag); break;
      case "restore": mag = saved.pop() ?? 1; break;
      case "scale": mag *= Math.sqrt(Math.abs(o.x * o.y)); break;
      case "transform": mag *= Math.sqrt(Math.abs(o.m[0] * o.m[3] - o.m[1] * o.m[2])); break;
      case "setTransform": mag = Math.sqrt(Math.abs(o.m[0] * o.m[3] - o.m[1] * o.m[2])); break;
      case "resetTransform": mag = 1; break;
      case "set":
        if (o.k === "filter" && typeof o.v === "string") {
          for (const m of (o.v as string).matchAll(/blur\((\d+(?:\.\d+)?)px\)/g)) blur = Math.max(blur, Number(m[1]) * mag);
        } else if (o.k === "shadowBlur" && typeof o.v === "number") shadowBlur = Math.max(shadowBlur, o.v * mag);
        else if ((o.k === "shadowOffsetX" || o.k === "shadowOffsetY") && typeof o.v === "number") shadowOff = Math.max(shadowOff, Math.abs(o.v) * mag);
        break;
    }
  }
  // clamped: a giant blur's far tail is invisible, and an unbounded pad can
  // balloon a viewport-class backdrop past the entry cap at high dpr
  return Math.min(128, Math.ceil(2.5 * blur + 2.5 * shadowBlur + shadowOff));
}

/** The STRETCH GRACE (DT's rule, 2026-08-20): a drawn view whose scale just
 *  changed may render as its stretched prior raster for up to this long;
 *  once the scale has been quiet for the beat, the next frame is exact.
 *  Time-based by CHOICE, not heuristic — "animation done" is undetectable in
 *  this language (a spring, a pointer constraint, and a stream are all just
 *  writers), so the tolerance is declared instead: transitional frames may
 *  stretch, resting content is always crisp within a beat. The constant
 *  matches the visibility facts' at-rest flush — one platform notion of
 *  "quiet for a beat". */
export const RASTER_GRACE_MS = 120;

export const RASTER_MAX_DIM = 8192;         // Safari's per-canvas dimension cap (iOS 18 tier)
export const RASTER_MAX_AREA = 16_777_216;  // …and the old area cap (iOS < 18) — the safe floor
export function rasterEntryCap(viewportBytes: number): number {
  // 3 viewports: a full-viewport backdrop plus its bleed pad at high dpr
  // must fit — 2 refused exactly the raster the cache exists for
  return Math.min(RASTER_MAX_AREA * 4, 3 * viewportBytes);
}
export function rasterTotalCap(viewportBytes: number): number {
  return Math.min(96 << 20, Math.max(32 << 20, 4 * viewportBytes));
}

/** One scan per recording, cached by identity — what the raster policy and
 *  the culling replay both need to know about a list. */
interface ListInfo {
  /** Covered area in RECORDING units², summed over every paint op's extent
   *  (so overdraw counts — Mesa and our own tracing agree it is what costs),
   *  gradient paints weighted; Infinity when a filter is live anywhere, since a
   *  convolution is superlinear in radius and not area-driven at all. The
   *  QUANTITY is a property of the recording and lives here; the THRESHOLD a
   *  backend compares it to is a property of that backend and lives there. */
  area: number;
  /** false when a composite operator whose effect reaches PAST the source's
   *  own extent is used anywhere — copy, source-in/out, destination-in/out/
   *  atop clear or keep pixels outside the drawn shape, so skipping an
   *  off-screen op under one would change on-screen pixels. */
  cullable: boolean;
  /** true when any composite operator other than source-over is used: the
   *  operator then acts on the recording's own pixels only, as it does on a
   *  canvas of its own, so a replay onto a shared scene isolates it. */
  isolated: boolean;
}
const infoCache = new WeakMap<DisplayList, ListInfo>();
const UNCULLABLE = new Set(["copy", "source-in", "source-out", "destination-in", "destination-out", "destination-atop"]);
/** Per-kind weights on COVERED AREA, relative to a solid fill — MEASURED
 *  2026-08-25 under Chrome tracing at two mark sizes (tools/rasterfit.mjs,
 *  rows in the raster tracking doc §C.3). Per-pixel cost in ms/Mpx on the
 *  DOM renderer: fill 0.10, stroke 0.06, shadow 0.43, text 0.85, gradient
 *  3.01; the ratios are identical on the canvas renderer at ~0.5× the base,
 *  which is why the WEIGHTS are shared here and the BASE lives in each
 *  backend. Two placeholders these replaced were each an order of magnitude
 *  off: a gradient's shading is 30× a fill's, not 3×, and the per-op floor
 *  is 1–3 µs, not 20. `shadow` applies while shadowBlur > 0 is live at the
 *  paint — the probe's radius scaled with its mark, so this is a flat weight
 *  standing in for a radius-dependent cost, and says so. */
const KIND_WEIGHT = { fill: 1, stroke: 0.6, shadow: 4.3, text: 8.5, gradient: 30, image: 1.2 } as const;

function listInfo(list: DisplayList): ListInfo {
  const hit = infoCache.get(list);
  if (hit !== undefined) return hit;
  const ext = list.extents ?? [];
  let area = 0, fillGrad = false, strokeGrad = false, shadow = false, filtered = false, cullable = true, isolated = false;
  const w = (base: number): number => base * (shadow ? KIND_WEIGHT.shadow : 1);
  for (let i = 0; i < list.ops.length; i++) {
    const o = list.ops[i];
    switch (o.op) {
      case "fillStyle": fillGrad = o.grad !== undefined; break;
      case "strokeStyle": strokeGrad = o.grad !== undefined; break;
      case "set":
        if (o.k === "filter" && o.v !== "none" && o.v !== "") filtered = true;
        else if (o.k === "globalCompositeOperation") {
          if (o.v !== "source-over") isolated = true;
          if (UNCULLABLE.has(String(o.v))) cullable = false;
        }
        else if (o.k === "shadowBlur") shadow = typeof o.v === "number" && o.v > 0;
        break;
      case "fillRect": case "fill": {
        const e = ext[i]; if (e) area += e.w * e.h * w(fillGrad ? KIND_WEIGHT.gradient : KIND_WEIGHT.fill); break;
      }
      case "strokeRect": case "stroke": {
        const e = ext[i]; if (e) area += e.w * e.h * w(strokeGrad ? KIND_WEIGHT.gradient : KIND_WEIGHT.stroke); break;
      }
      case "fillText": case "strokeText": {
        const e = ext[i]; if (e) area += e.w * e.h * w(KIND_WEIGHT.text); break;
      }
      case "clearRect": { const e = ext[i]; if (e) area += e.w * e.h; break; }
      case "drawImage": { const e = ext[i]; if (e) area += e.w * e.h * w(KIND_WEIGHT.image); break; }
    }
  }
  const info = { area: filtered ? Infinity : area, cullable, isolated };
  infoCache.set(list, info);
  return info;
}

/** A canvas-shaped surface this module can draw into: an HTMLCanvasElement on
 *  the page, an OffscreenCanvas in the raster worker (the same 2D API). */
export interface CanvasLike {
  width: number; height: number;
  getContext(kind: "2d"): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
}
/** A scratch canvas wherever this module runs: the DOM's element on a page, an
 *  OffscreenCanvas in a worker (raster-worker.ts) where there is no document. */
export function makeCanvas(w: number, h: number): CanvasLike {
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    return c as CanvasLike;
  }
  return new OffscreenCanvas(Math.max(1, w), Math.max(1, h)) as unknown as CanvasLike;
}

/** The recording's covered area — see ListInfo.area. Pure over the recording,
 *  so every backend prices the same quantity; each applies its own scale² and
 *  its own threshold. This REPLACES the op-counting classifier: measured under
 *  Chrome tracing (2026-08-24), two lists of identical op count differed 205x
 *  in paint cost by covered area alone, and the op count called both
 *  "expensive". Op count is still a term — a stroke has real per-op setup
 *  cost — but it is the backend's term to weigh, from `list.ops.length`. */
export function replayArea(list: DisplayList): number {
  return listInfo(list).area;
}

/** Is this paint op entirely outside `cull`? Ops without an extent (state,
 *  paths, transforms — and a paint op the recorder could not bound) never
 *  skip. `cull` is in the recording's local space, already padded by
 *  `rasterPad` so a bleed from just outside still lands. */
function culled(list: DisplayList, i: number, cull: Bounds | null): boolean {
  if (cull === null) return false;
  const e = list.extents?.[i];
  if (!e) return false;
  return e.x + e.w < cull.x || e.x > cull.x + cull.w || e.y + e.h < cull.y || e.y > cull.y + cull.h;
}

/** Replay a recording into a real 2D context. `clip`, when given, is the
 *  region (recording-local) the replay can be SEEN in: paint ops entirely
 *  outside it are skipped. BYTE-IDENTICAL where visible — a skipped op painted
 *  nothing inside the clip, and a list using a composite operator that reaches
 *  outside its source is never culled (ListInfo.cullable). This is the cheapest
 *  lever there is against the cost that was measured: what reaches the
 *  compositor is what costs, and an off-screen op reaching it costs the same as
 *  an on-screen one. `__declareNoCull` disables it for an A/B. */
export function replay(ctx: CanvasRenderingContext2D, list: DisplayList, clip?: Bounds): void {
  const info = listInfo(list);
  let cull: Bounds | null = null;
  if (clip !== undefined && info.cullable && (globalThis as { __declareNoCull?: boolean }).__declareNoCull !== true) {
    const pad = rasterPad(list);
    cull = pad === 0 ? clip : { x: clip.x - pad, y: clip.y - pad, w: clip.w + 2 * pad, h: clip.h + 2 * pad };
  }
  // WebKit accepts ctx.filter and paints unfiltered (canvas-filter.ts), so a
  // recording that sets one has to be interpreted rather than handed over.
  if (info.area === Infinity && !ctxFilterSupported()) { replayFiltered(ctx, list, cull); return; }
  replayDirect(ctx, list, cull);
}

/** Does this recording composite with anything but source-over? Such a
 *  recording must act on its own marks only — which it does on the DOM, where
 *  every drawing has a canvas of its own; the canvas renderer, which replays
 *  onto one shared scene, isolates it (canvas-backend replayOnScene). */
export function listIsolated(list: DisplayList): boolean {
  return listInfo(list).isolated;
}

/** `base × m`: a recording's absolute transform, placed at the drawing's origin. */
function setRelative(c: CanvasRenderingContext2D, base: DOMMatrix, m: readonly number[]): void {
  c.setTransform(base.a * m[0] + base.c * m[1], base.b * m[0] + base.d * m[1],
    base.a * m[2] + base.c * m[3], base.b * m[2] + base.d * m[3],
    base.a * m[4] + base.c * m[5] + base.e, base.b * m[4] + base.d * m[5] + base.f);
}

/** The lengths Canvas2D measures in DEVICE pixels — shadow blur and offsets, and
 *  the lengths inside a filter (`blur()`, `drop-shadow()`) — are the drawing's own
 *  units in Declare, like a line's width: each is resolved through the transform in
 *  force when a mark is painted. A drawing is the same picture at any size, density
 *  or magnification — a glow grows with the icon it surrounds. This holds the values
 *  as the drawing set them (saved and restored with the context) and writes their
 *  device equivalents just before each paint. */
class DrawingLengths {
  private blur = 0; private ox = 0; private oy = 0; private filter = "none";
  private stack: [number, number, number, string][] = [];
  private applied = false;
  /** Something the device lengths follow has changed since they were written:
   *  a length, a restore, the transform. Until then they stand, so a run of
   *  marks under one shadow pays for them once, not mark by mark. */
  private stale = true;
  constructor(private readonly ctxs: CanvasRenderingContext2D[], private readonly withFilter: boolean) {}
  /** Take a `set` the drawing made; false when it is not one of these lengths. */
  set(k: string, v: unknown): boolean {
    switch (k) {
      case "shadowBlur": this.blur = Number(v) || 0; this.stale = true; return true;
      case "shadowOffsetX": this.ox = Number(v) || 0; this.stale = true; return true;
      case "shadowOffsetY": this.oy = Number(v) || 0; this.stale = true; return true;
      case "filter": if (!this.withFilter) return false; this.filter = String(v); this.stale = true; return true;
    }
    return false;
  }
  save(): void { this.stack.push([this.blur, this.ox, this.oy, this.filter]); }
  restore(): void { const t = this.stack.pop(); if (t !== undefined) [this.blur, this.ox, this.oy, this.filter] = t; this.stale = true; }
  /** The transform changed: the device lengths are resolved through it. */
  moved(): void { this.stale = true; }
  get filterCss(): string { return this.filter; }
  /** Write the device lengths for the mark about to be painted. */
  apply(): void {
    if (!this.stale) return;
    this.stale = false;
    const live = this.blur !== 0 || this.ox !== 0 || this.oy !== 0 || (this.filter !== "none" && this.filter !== "");
    if (!live && !this.applied) return;
    this.applied = live;
    const m = this.ctxs[0].getTransform();
    const s = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
    for (const c of this.ctxs) {
      c.shadowBlur = this.blur * s;
      c.shadowOffsetX = m.a * this.ox + m.c * this.oy;
      c.shadowOffsetY = m.b * this.ox + m.d * this.oy;
      if (this.withFilter) c.filter = deviceFilter(this.filter, m);
    }
  }
}

/** A filter string with its lengths resolved through `m`: blur radii scaled by its
 *  magnitude, a drop-shadow's offset carried through it like a vector. */
export function deviceFilter(css: string, m: { a: number; b: number; c: number; d: number }): string {
  if (css === "none" || css === "") return "none";
  const s = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  if (s === 1 && m.b === 0 && m.c === 0) return css;
  let out = "", i = 0;
  while (i < css.length) {
    const open = css.indexOf("(", i);
    if (open < 0) { out += css.slice(i); break; }
    let depth = 1, j = open + 1;
    while (j < css.length && depth > 0) { if (css[j] === "(") depth++; else if (css[j] === ")") depth--; j++; }
    const name = css.slice(i, open), args = css.slice(open + 1, j - 1), fn = name.trim().toLowerCase();
    if (fn === "blur") out += `${name}(${args.replace(/(-?\d*\.?\d+)px/g, (_, n) => `${Number(n) * s}px`)})`;
    else if (fn === "drop-shadow") {
      const lens: number[] = [];
      const rest = args.replace(/(-?\d*\.?\d+)px/g, (_, n) => { lens.push(Number(n)); return "\u0000"; });
      const [dx = 0, dy = 0, r = 0] = lens;
      const dev = [m.a * dx + m.c * dy, m.b * dx + m.d * dy, r * s];
      let k = 0;
      out += `${name}(${rest.replace(/\u0000/g, () => `${dev[k++] ?? 0}px`)})`;
    }
    else out += css.slice(i, j);
    i = j;
  }
  return out;
}

function replayDirect(ctx: CanvasRenderingContext2D, list: DisplayList, cull: Bounds | null): void {
  ctx.save();
  // A recording replays as onto a FRESH context: the canvas defaults, not
  // whatever paint/text state the caller last left on the shared scene ctx.
  // (Field report 2026-08-21 fallout: on the canvas backend a draw() that set
  // no fillStyle inherited the compositor's last fill — text painted in the
  // background's color, i.e. invisible. The DOM path was only accidentally
  // right, replaying into its own fresh raster canvas.) Transform is NOT
  // reset — the caller's CTM is where the drawing goes.
  ctx.fillStyle = "#000000";
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1;
  ctx.lineCap = "butt";
  ctx.lineJoin = "miter";
  ctx.miterLimit = 10;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.font = "10px sans-serif";
  ctx.textAlign = "start";
  ctx.textBaseline = "alphabetic";
  ctx.shadowBlur = 0;
  ctx.shadowColor = "rgba(0, 0, 0, 0)";
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;
  ctx.beginPath();
  // the drawing's own origin: where the backend placed it (offset × density);
  // a recording's setTransform / resetTransform are relative to it, as they
  // are on the canvas of its own a drawing has on the DOM
  const base = ctx.getTransform();
  const lengths = new DrawingLengths([ctx], true);
  for (let i = 0; i < list.ops.length; i++) {
    const o = list.ops[i];
    if (culled(list, i, cull)) continue;
    // A mark the canvas throws on is that mark lost, never the drawing (and with it
    // the program: an arc's negative radius took Venue run 21's whole app down at boot)
    try {
    switch (o.op) {
      case "fillStyle": ctx.fillStyle = o.grad ? buildGradient(ctx, o.grad) : o.v!; break;
      case "strokeStyle": ctx.strokeStyle = o.grad ? buildGradient(ctx, o.grad) : o.v!; break;
      case "set": if (!lengths.set(o.k, o.v)) (ctx as unknown as Record<string, unknown>)[o.k] = o.v; break;
      case "setLineDash": ctx.setLineDash(o.segments as number[]); break;
      case "fillRect": lengths.apply(); ctx.fillRect(o.x, o.y, o.w, o.h); break;
      case "strokeRect": lengths.apply(); ctx.strokeRect(o.x, o.y, o.w, o.h); break;
      case "clearRect": ctx.clearRect(o.x, o.y, o.w, o.h); break;
      case "drawImage": { const im = drawImageBitmap(o.h); if (im !== undefined) { lengths.apply(); ctx.drawImage(im, o.sx, o.sy, o.sw, o.sh, o.dx, o.dy, o.dw, o.dh); } break; }
      case "beginPath": ctx.beginPath(); break;
      case "moveTo": ctx.moveTo(o.x, o.y); break;
      case "lineTo": ctx.lineTo(o.x, o.y); break;
      case "arc": ctx.arc(o.x, o.y, o.r, o.a0, o.a1, o.ccw); break;
      case "arcTo": ctx.arcTo(o.x1, o.y1, o.x2, o.y2, o.r); break;
      case "ellipse": ctx.ellipse(o.x, o.y, o.rx, o.ry, o.rot, o.a0, o.a1, o.ccw); break;
      case "rect": ctx.rect(o.x, o.y, o.w, o.h); break;
      case "roundRect": ctx.roundRect(o.x, o.y, o.w, o.h, o.radii as number | number[]); break;
      case "quadraticCurveTo": ctx.quadraticCurveTo(o.cpx, o.cpy, o.x, o.y); break;
      case "bezierCurveTo": ctx.bezierCurveTo(o.cp1x, o.cp1y, o.cp2x, o.cp2y, o.x, o.y); break;
      case "closePath": ctx.closePath(); break;
      case "fill": lengths.apply(); o.rule ? ctx.fill(o.rule) : ctx.fill(); break;
      case "stroke": lengths.apply(); ctx.stroke(); break;
      case "clip": o.rule ? ctx.clip(o.rule) : ctx.clip(); break;
      case "fillText": lengths.apply(); ctx.fillText(o.text, o.x, o.y, o.maxWidth); break;
      case "strokeText": lengths.apply(); ctx.strokeText(o.text, o.x, o.y, o.maxWidth); break;
      case "save": ctx.save(); lengths.save(); break;
      case "restore": ctx.restore(); lengths.restore(); break;
      case "translate": ctx.translate(o.x, o.y); lengths.moved(); break;
      case "rotate": ctx.rotate(o.angle); lengths.moved(); break;
      case "scale": ctx.scale(o.x, o.y); lengths.moved(); break;
      case "transform": ctx.transform(o.m[0], o.m[1], o.m[2], o.m[3], o.m[4], o.m[5]); lengths.moved(); break;
      case "setTransform": setRelative(ctx, base, o.m); lengths.moved(); break;
      case "resetTransform": ctx.setTransform(base); lengths.moved(); break;
    }
    } catch (e) { refusedAtReplay(o.op, e); }
  }
  ctx.beginPath();
  ctx.restore();
}

/** A filter string as parsed device lengths, resolved through `m` (deviceFilter);
 *  cached by the resolved string, since a drawing repaints under one transform. */
const deviceSpecs = new Map<string, FilterSpec>();
function deviceSpec(css: string, m: DOMMatrix): FilterSpec {
  const dev = deviceFilter(css, m);
  let f = deviceSpecs.get(dev);
  if (f === undefined) {
    f = parseFilter(dev);
    if (deviceSpecs.size > 256) deviceSpecs.clear();
    deviceSpecs.set(dev, f);
  }
  return f;
}

/** The device-pixel rectangle a filtered op can change: its recorded extent
 *  through the context's transform, grown by the filter's reach (a blur's
 *  kernel support plus the resampling around it; a colour function is
 *  per-pixel and reaches nothing), then clipped to the visible region and the
 *  canvas. `null` = process the whole canvas (no extent recorded, a
 *  drop-shadow, or a region so large the bookkeeping saves nothing);
 *  `undefined` = the op reaches nothing visible, so there is nothing to draw. */
function filterRegion(e: Bounds | null, cull: Bounds | null, m: DOMMatrix, spec: FilterSpec, W: number, H: number): { x: number; y: number; w: number; h: number } | null | undefined {
  if (e === null || spec.shadows.length > 0) return null;
  // the A/B lever (profiling and marks builds): the whole canvas, as before
  if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && (globalThis as { __declareNoFilterRegion?: boolean }).__declareNoFilterRegion === true) return null;
  let b: Bounds = e;
  if (cull !== null) {
    const x0 = Math.max(b.x, cull.x), y0 = Math.max(b.y, cull.y), x1 = Math.min(b.x + b.w, cull.x + cull.w), y1 = Math.min(b.y + b.h, cull.y + cull.h);
    // the blur reaches past the visible edge INTO it too: keep the op's pixels
    // beyond the cull within the blur's reach (grown below, in device space)
    if (spec.blur <= 0.5) { if (x1 <= x0 || y1 <= y0) return undefined; b = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; }
  }
  const xs = [b.x, b.x + b.w, b.x, b.x + b.w], ys = [b.y, b.y, b.y + b.h, b.y + b.h];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < 4; i++) {
    const X = m.a * xs[i] + m.c * ys[i] + m.e, Y = m.b * xs[i] + m.d * ys[i] + m.f;
    if (X < minX) minX = X; if (X > maxX) maxX = X; if (Y < minY) minY = Y; if (Y > maxY) maxY = Y;
  }
  // three box passes of radius ≈ σ reach 3σ; the downsample either side adds a
  // few source pixels; +2 for rounding and the antialiased edge of the op
  const f = Math.max(1, Math.min(8, Math.round(spec.blur / 6)));
  const reach = spec.blur > 0.5 ? Math.ceil(3.5 * spec.blur) + 2 * f + 2 : 2;
  const x0 = Math.max(0, Math.floor(minX) - reach), y0 = Math.max(0, Math.floor(minY) - reach);
  const x1 = Math.min(W, Math.ceil(maxX) + reach), y1 = Math.min(H, Math.ceil(maxY) + reach);
  if (x1 <= x0 || y1 <= y0) return undefined;
  if ((x1 - x0) * (y1 - y0) > 0.6 * W * H) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Replay with `filter` INTERPRETED — for engines that accept the property and
 *  ignore it.
 *
 *  PER OPERATION, not per group. Canvas2D filters each drawing operation's own
 *  source before compositing it, so two adjacent rects under one blur show a
 *  seam where their union would be solid. Measured on Chrome, which is the
 *  conformance reference: seam alpha 191 against a unioned 255. (⚠ The Mac
 *  host's DrawReplay builds a GROUP layer instead — everything under the filter
 *  into one side context — which is a different picture wherever filtered marks
 *  overlap. Noted, not fixed here.)
 *
 *  The mechanism is two contexts in lockstep. Every state, path and transform
 *  op goes to both; a paint op with a filter live is drawn on the SCRATCH,
 *  filtered, and composited back. Three things deliberately do not mirror,
 *  because the spec applies them after the filter rather than to its source:
 *  `globalAlpha`, `globalCompositeOperation`, and `clip`. They stay on the
 *  target, where compositing the filtered result honours them for free. */
function replayFiltered(ctx: CanvasRenderingContext2D, list: DisplayList, cull: Bounds | null): void {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  const scratch = makeCanvas(W, H);
  const sx = scratch.getContext("2d") as CanvasRenderingContext2D | null;
  if (sx === null) { replayDirect(ctx, list, cull); return; }
  // ⚠ INHERIT THE AMBIENT TRANSFORM. replay() is handed a context the backend
  // has already positioned and scaled (the view's offset, times dpr); the
  // recording's coordinates are relative to THAT, not to the canvas. A scratch
  // starting at identity draws the same marks at 1x in the wrong corner — which
  // is exactly what it did: a 200..600 device-px bar landed at 100..300.
  sx.setTransform(ctx.getTransform());

  let spec: FilterSpec | null = null;
  let filterCss = "none";
  const saved: [FilterSpec | null, string][] = [];      // `filter` is part of the gstate
  const lengths = new DrawingLengths([ctx, sx], false);

  const both = (fn: (c: CanvasRenderingContext2D) => void): void => { fn(ctx); fn(sx); };
  /** Draw one mark through the filter: onto the scratch at full opacity and
   *  source-over (alpha and blend belong to the composite), filter it, lay it
   *  down under the target's own transform-free identity, then wipe. */
  // the op being replayed — its extent bounds what a filter has to process
  let opIndex = -1;
  const filtered = (paint: (c: CanvasRenderingContext2D) => void): void => {
    sx.save();
    sx.globalAlpha = 1;
    sx.globalCompositeOperation = "source-over";
    paint(sx);
    sx.restore();
    // the filter's lengths are the drawing's units (DrawingLengths): resolved
    // through the transform this mark is painted under, into device pixels
    const dev = deviceSpec(filterCss, ctx.getTransform());
    // only what this op can reach: its extent in device pixels, grown by the
    // filter's own reach, within the visible region — null = the whole canvas
    const region = filterRegion(list.extents?.[opIndex] ?? null, cull, ctx.getTransform(), dev, W, H);
    if (region !== undefined) {
      const out = applyFilterFallback(scratch as HTMLCanvasElement, dev, false, region);   // an OffscreenCanvas in the worker: the same 2D surface
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(out, region?.x ?? 0, region?.y ?? 0);
      ctx.restore();
    }
    sx.save();
    sx.setTransform(1, 0, 0, 1, 0, 0);
    sx.clearRect(0, 0, W, H);
    sx.restore();
  };
  const paint = (fn: (c: CanvasRenderingContext2D) => void): void => {
    lengths.apply();
    if (spec === null) fn(ctx); else filtered(fn);
  };

  ctx.save(); ctx.beginPath();
  sx.save(); sx.beginPath();
  const base = ctx.getTransform();
  for (let i = 0; i < list.ops.length; i++) {
    const o = list.ops[i];
    if (culled(list, i, cull)) continue;
    opIndex = i;
    try {
    switch (o.op) {
      case "fillStyle": both((c) => { c.fillStyle = o.grad ? buildGradient(c, o.grad) : o.v!; }); break;
      case "strokeStyle": both((c) => { c.strokeStyle = o.grad ? buildGradient(c, o.grad) : o.v!; }); break;
      case "set":
        if (o.k === "filter") {
          const css = String(o.v);
          const f = css === "none" || css === "" ? null : parseFilter(css);
          spec = f !== null && !isIdentity(f) ? f : null;
          filterCss = spec === null ? "none" : css;
        } else if (lengths.set(o.k, o.v)) {
          // a shadow length: written per mark, in device pixels
        } else if (o.k === "globalAlpha" || o.k === "globalCompositeOperation") {
          (ctx as unknown as Record<string, unknown>)[o.k] = o.v;     // composite-time, target only
        } else {
          both((c) => { (c as unknown as Record<string, unknown>)[o.k] = o.v; });
        }
        break;
      case "setLineDash": both((c) => c.setLineDash(o.segments as number[])); break;
      case "fillRect": paint((c) => c.fillRect(o.x, o.y, o.w, o.h)); break;
      case "strokeRect": paint((c) => c.strokeRect(o.x, o.y, o.w, o.h)); break;
      case "clearRect": ctx.clearRect(o.x, o.y, o.w, o.h); break;   // not a drawing op — never filtered
      case "drawImage": { const im = drawImageBitmap(o.h); if (im !== undefined) paint((c) => c.drawImage(im, o.sx, o.sy, o.sw, o.sh, o.dx, o.dy, o.dw, o.dh)); break; }
      case "beginPath": both((c) => c.beginPath()); break;
      case "moveTo": both((c) => c.moveTo(o.x, o.y)); break;
      case "lineTo": both((c) => c.lineTo(o.x, o.y)); break;
      case "arc": both((c) => c.arc(o.x, o.y, o.r, o.a0, o.a1, o.ccw)); break;
      case "arcTo": both((c) => c.arcTo(o.x1, o.y1, o.x2, o.y2, o.r)); break;
      case "ellipse": both((c) => c.ellipse(o.x, o.y, o.rx, o.ry, o.rot, o.a0, o.a1, o.ccw)); break;
      case "rect": both((c) => c.rect(o.x, o.y, o.w, o.h)); break;
      case "roundRect": both((c) => c.roundRect(o.x, o.y, o.w, o.h, o.radii as number | number[])); break;
      case "quadraticCurveTo": both((c) => c.quadraticCurveTo(o.cpx, o.cpy, o.x, o.y)); break;
      case "bezierCurveTo": both((c) => c.bezierCurveTo(o.cp1x, o.cp1y, o.cp2x, o.cp2y, o.x, o.y)); break;
      case "closePath": both((c) => c.closePath()); break;
      case "fill": paint((c) => (o.rule ? c.fill(o.rule) : c.fill())); break;
      case "stroke": paint((c) => c.stroke()); break;
      case "clip": o.rule ? ctx.clip(o.rule) : ctx.clip(); break;    // applies AFTER the filter
      case "fillText": paint((c) => c.fillText(o.text, o.x, o.y, o.maxWidth)); break;
      case "strokeText": paint((c) => c.strokeText(o.text, o.x, o.y, o.maxWidth)); break;
      case "save": saved.push([spec, filterCss]); lengths.save(); both((c) => c.save()); break;
      case "restore": [spec, filterCss] = saved.length ? saved.pop()! : [null, "none"]; lengths.restore(); both((c) => c.restore()); break;
      case "translate": both((c) => c.translate(o.x, o.y)); lengths.moved(); break;
      case "rotate": both((c) => c.rotate(o.angle)); lengths.moved(); break;
      case "scale": both((c) => c.scale(o.x, o.y)); lengths.moved(); break;
      case "transform": both((c) => c.transform(o.m[0], o.m[1], o.m[2], o.m[3], o.m[4], o.m[5])); lengths.moved(); break;
      case "setTransform": setRelative(ctx, base, o.m); setRelative(sx, base, o.m); lengths.moved(); break;
      case "resetTransform": ctx.setTransform(base); sx.setTransform(base); lengths.moved(); break;
    }
    } catch (e) { refusedAtReplay(o.op, e); }
  }
  ctx.beginPath();
  ctx.restore();
}
