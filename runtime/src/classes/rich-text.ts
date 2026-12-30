// classes/rich-text — RichText, the class its two formats share: Markdown (`text`, classes/markdown.ts)
// and HTMLText (`html`, classes/html-text.ts), each in a module of its own that carries only its own
// reader. Each reads its source into the one block tree (md.ts, html.ts); the house prose style (prose.ts), on
// the provided theme and face, turns that into one document (rich-doc.ts docNodes), which the
// renderer lays out whole: it wraps, measures and reports the flowed height (`richBlocks`).
//
// THE RENDER is one rule of the view's: it reads the source, every style attribute, the theme's
// palette and the faces its families use, so a change to any renders again. It hands the document
// to the renderer when the view is shown (and on every render after).
//
// SIZE. Its height is the flowed height the renderer reports — at once, and again whenever the
// flow settles (a font arriving). With no width of its own (none set, computed or given by a
// layout) it is as wide as its text: laid out at `wrapWidth`, then narrowed to its widest line
// when the document is running text (a list, table, quote or code keeps the measure). `baseline`
// is the first line's, when the document opens with prose.
//
// LINKS go to the view's `onLink(href)`, else the App's followLink.
//
// A RENDERER THAT LAYS OUT NO DOCUMENT (the canvas, the GPU; a headless run) is
// given the document as views instead — its runs, rules, boxes and the code's scroller, laid out
// here (engine/rich-views.ts, main's view path) and made the rich text's own children, replaced
// whole on each render; `maxLines` is a line budget spent across the document as it is laid out.
//
// INLINE VIEWS (`tagViews`): a tag the map names one of the program's view classes is a real view of
// that class, made by the rich text and kept across renders by its key; the tag is its use site
// (inline-tags.ts: the shared gate and vetting), it wears the run's face, its own size and claimed
// baseline reserve its place in the line, and it is placed at the box the flow reports.
//
// NOT YET (engine.md): an inline image on the view path shows its alt text; on the DOM, `maxLines`
// is a clamp of the whole flow (setRichClamp).
//
//   RICH[h]   a rich text's last render: its document, the families it used, what it measured

import { cssDirection, physicalAlign, runDirection } from "../text-direction.js";
import { themeFace } from "../engine/theme-face.js";
import { styleInReach } from "../engine/tree-styles.js";
import { defineClass, type ClassDesc } from "../engine/describe.js";
import { tmplOf, rootOf, alive, forgetIn, forgetAt, kids, type Handle } from "../engine/store.js";
import { read, value, write } from "../engine/values.js";
import { addClassRule, addInternalRule, ruleComputing } from "../engine/rules.js";
import { RD, shown, whenShown } from "../engine/host.js";
import { slotTaken } from "../engine/place-pass.js";
import { providedAt, providedAbove } from "../engine/provide.js";
import { objectOf, handleOf } from "../engine/objects.js";
import { labelOf } from "../engine/facts.js";
import { untracked, settleIfIdle } from "../reactive.js";
import { DeclareError } from "../errors.js";
import { layoutDoc, type ViewDesc } from "../engine/rich-views.js";
import { discard } from "../engine/build.js";
import { followThrough } from "../engine/input.js";
import { isStructural, type RichNode, type SlotBox } from "../backend.js";
import { beginProse, endProse, PROSE, FALLBACK_FAMILY, type Ctx, type Palette, type RunStyle, type Style, type TagKind } from "../prose.js";
import { docNodes } from "../rich-doc.js";
import type { Block, Inline, ReadOptions } from "../md.js";
import { collectFamilies, faceGeneration, familiesGeneration } from "../face-table.js";
import { heldFamily } from "../font-value.js";
import { resolvePath, assetBaseFor } from "../asset-base.js";
import { View, createView, createInline, tagClassesFor } from "./view.js";
import { classOfTag, vetTagAttrs, runFace } from "../inline-tags.js";
import { provide } from "../engine/provide.js";
// (its view path makes Text views: their class ships with it, whatever the program names)
import "./text.js";

/** Where a rich text with no width of its own wraps, when `wrapWidth` says nothing usable. */
const READING_MEASURE = 640;
const EMPTY = Object.freeze({});

interface Rich {
  nodes: RichNode[];
  /** it reads right to left */
  rtl: boolean;
  /** on the view path: the views it made, and what its layout measured */
  views: Handle[];
  laid: { widest: number; firstBaseline: number | null; anchors: Map<string, number> } | null;
  families: string[] | null;
  /** the width it was last laid out at, and whether that is its own (fitted to its text) */
  width: number;
  /** its widest line still to read: the renderer had not laid it out yet */
  fitWaiting: boolean;
  /** what held families are kept against (font-value.ts heldFamily) */
  key: object;
  said: Set<string>;
  /** INLINE VIEWS: the views its tags built, by slot key (kept across renders); the keys this
   *  render named; each class's count of unkeyed tags; the policy a refusal follows; their boxes */
  slots: Map<string, Slot>;
  used: Set<string>;
  seq: Map<string, number>;
  policy: string;
  boxes: Record<string, SlotBox>;
}
/** An inline view: its class, its handle, the slots its tag claims, the plain values the tag gave. */
interface Slot { cls: string; view: Handle; shape: string; values: Map<string, unknown> }
const RICH: (Rich | undefined)[] = [];
forgetAt(RICH);
/** A document's words, for the first letter that says which way it reads. */
function wordsOf(b: unknown): string {
  if (Array.isArray(b)) return b.map(wordsOf).join(" ");
  if (typeof b !== "object" || b === null) return "";
  const n = b as Record<string, unknown>;
  return [n.value, n.text].filter((t) => typeof t === "string").join(" ") + [n.inline, n.blocks, n.items, n.header, n.rows].map(wordsOf).join(" ");
}
const richOf = (h: Handle): Rich => (RICH[h] ??= { nodes: [], rtl: false, views: [], laid: null, families: null, width: 0, fitWaiting: false, key: {}, said: new Set(), slots: new Map(), used: new Set(), seq: new Map(), policy: "strip", boxes: {} });

/** Does something other than its text give it its width (set, computed, or a layout's)? */
function widthGiven(h: Handle): boolean {
  return tmplOf[h]!.written.has("width") || slotTaken(h, "width") || (ruleComputing(h, "width") >= 0 && !CLASS_WIDTH.has(h));
}
/** (the rich texts whose width is their own text's: its class rule computes it) */
const CLASS_WIDTH = new Set<Handle>();
forgetIn(CLASS_WIDTH);
const wrapAt = (h: Handle): number => { const w = Number(read(h, "wrapWidth")); return w > 0 ? w : READING_MEASURE; };

/** How much the theme's text size grows the flow's type: the person's text size times the app's
 *  (`textScale`, `textSize`), on the curve the theme's `scaledLength` uses for body text; 1 at
 *  the default sizes. A rich text's own `fontScale` multiplies on top. */
function themeTextFactor(h: Handle): number {
  const t = (providedAt(h, "theme", undefined) ?? {}) as Record<string, unknown>;
  const k = (typeof t.textScale === "number" ? t.textScale : 1) * (typeof t.textSize === "number" ? t.textSize : 1);
  return k === 1 ? 1 : Math.pow(k, 1.275);
}

/** The house palette: the text's ink for body and headings (its own `textColor`, else the nearest
 *  provided one, else the theme's `colorText`), the theme's tokens for the rest. */
function paletteOf(h: Handle): Palette {
  const t = (providedAt(h, "theme", undefined) ?? {}) as Record<string, unknown>;
  const tok = (name: string, fallback: number): number => (typeof t[name] === "number" ? (t[name] as number) : fallback);
  const said = tmplOf[h]!.written.has("textColor") ? read(h, "textColor") : providedAbove(h, "textColor", undefined);
  const ink = typeof said === "number" ? said : tok("colorText", 0x1b2733);
  return {
    headingColor: ink, bodyColor: ink, code: ink, codeFg: ink,
    codeBg: tok("colorControl", 0xe7ebf1),
    rule: tok("colorLine", 0xdbe1e9), link: tok("colorLink", tok("colorAccent", 0x2062d6)),
    quoteRule: tok("colorLine", 0xdbe1e9), quoteColor: tok("colorTextMuted", 0x596570),
  };
}

/** How a format reads its source into blocks: each format's module registers its own reader (so a
 *  build carries only the readers of the formats its program uses). */
export type RichReader = (h: Handle, opts: ReadOptions, refuseAs: (h: Handle) => string) => Block[];
const READERS = new Map<string, RichReader>();
export function provideRichReader(cls: string, read: RichReader): void { READERS.set(cls, read); }
/** How the format treats what it cannot show (`unsupported`: HTMLText's; a refusal is an error under "error"). */
const POLICY = new Map<string, (h: Handle) => string>();
export function provideRichPolicy(cls: string, policy: (h: Handle) => string): void { POLICY.set(cls, policy); }

/** The source, read into blocks (the class's format). */
function blocksOf(h: Handle, r: Rich): Block[] {
  let reader: RichReader | undefined, policyOf: ((h: Handle) => string) | undefined;
  for (let c: ClassDesc | null = tmplOf[h]!.cls; c !== null && (reader === undefined || policyOf === undefined); c = c.base) {
    reader ??= READERS.get(c.name); policyOf ??= POLICY.get(c.name);
  }
  const policy = policyOf?.(h) ?? "strip";
  r.policy = policy;
  const opts: ReadOptions = {
    // a `<Name/>` the rich text's `tagViews` maps to one of the program's view classes is a view
    isClass: (n) => classOf(h, r, n) !== null,
    refuse: refuser(h, r),
  };
  return reader === undefined ? [] : reader(h, opts, () => policy);
}

// ── inline views (`tagViews`; the shared half: inline-tags.ts) ─────────────────────────────────

/** Said once and never thrown: a fact about the content, not a refusal of it. */
function noteOnce(h: Handle, r: Rich, m: string): void {
  if (r.said.has(m)) return;
  r.said.add(m);
  console.error(`[Declare] ${labelOf(h)}: ${m}`);
}
/** Refused, by the class's own `unsupported` policy: `error` throws naming the offence; `strip`
 *  drops it, goes on, and says so once. */
const refuser = (h: Handle, r: Rich) => (m: string): void => { if (r.policy === "error") throw new DeclareError(m); noteOnce(h, r, m); };
/** The class a tag builds here, or null (it stays text). */
function classOf(h: Handle, r: Rich, tag: string): string | null {
  const host = tagClassesFor(h);
  if (host === null) return null;
  return classOfTag(tag, read(h, "tagViews") as Readonly<Record<string, unknown>> | null, host, (m) => noteOnce(h, r, m), refuser(h, r));
}
/** One inline-view tag, as a view: matched by its key (a `key` attribute, else its class and its
 *  ordinal among that class's unkeyed tags), else made; only what the tag changed is written to a
 *  matched one. Returns the slot key its run carries, or null (refused whole). */
function resolveSlot(h: Handle, r: Rich, node: Extract<Inline, { t: "view" }>, style: Style, family: string): string | null {
  const host = tagClassesFor(h);
  if (host === null) return null;
  const tag = node.name;
  const cls = classOf(h, r, tag);
  if (cls === null) return null;
  let key = node.key;
  if (key === undefined || r.used.has(key)) {
    if (key !== undefined) refuser(h, r)(`two inline views share key='${key}' — a key is an identity, and identities are unique`);
    const n = r.seq.get(cls) ?? 0;
    r.seq.set(cls, n + 1);
    key = cls + "#" + n;
  }
  const { attrs, values, shape } = vetTagAttrs(tag, cls, node.attrs, host, refuser(h, r));
  // the run's face, and `selectable = false`: an inline view is a view, not text
  const provides = { ...runFace(style, family), selectable: false };
  let slot = r.slots.get(key);
  // a key reused for another class, or a tag claiming other slots, is another view
  if (slot !== undefined && (slot.cls !== cls || slot.shape !== shape)) { if (alive(slot.view)) discard(slot.view); r.slots.delete(key); slot = undefined; }
  if (slot === undefined || !alive(slot.view)) {
    // (the tag's attributes as the values the vetting converted them to — a routed use site; a
    // percent stays a percent, bound against the rich text's extent like any child's)
    const routed = attrs.map((a) => {
      const v = a.value.kind === "percent" ? { percent: (a.value as { value: number }).value } : values.get(a.name);
      return a.value.kind !== "percent" && !values.has(a.name) ? a : { ...a, value: { kind: "value", value: v, pos: a.value.pos } } as typeof a;
    });
    slot = { cls, view: untracked(() => createInline(h, cls, routed, provides)), shape, values };
    r.slots.set(key, slot);
  } else {
    const o = objectOf(slot.view) as unknown as Record<string, unknown>;
    untracked(() => {
      for (const [name, v] of values) { if (slot!.values.get(name) === v) continue; o[name] = v; slot!.values.set(name, v); }
      for (const [name, v] of Object.entries(provides)) provide(slot!.view, name, v);
    });
  }
  r.used.add(key);
  return key;
}
/** The views the content no longer names, discarded. */
function endSlots(r: Rich): void {
  for (const [key, s] of [...r.slots]) {
    if (r.used.has(key)) continue;
    if (alive(s.view)) discard(s.view);
    r.slots.delete(key);
  }
}
/** Each inline view's own size and claimed baseline, stamped into its run: the flow reserves that
 *  room and sits it on the line by that baseline. Tracked: a view changing size flows again. */
function stampSlots(r: Rich): void {
  if (r.slots.size === 0) return;
  const each = (ns: readonly RichNode[]): void => {
    for (const n of ns) {
      if (!isStructural(n)) {
        for (const run of n.runs) {
          if (!("view" in run)) continue;
          const s = r.slots.get(run.view.slot);
          if (s === undefined || !alive(s.view)) continue;
          run.view.width = Number(read(s.view, "width")) || 0;
          run.view.height = Number(read(s.view, "height")) || 0;
          const bl = claimedBaseline(s.view);
          if (bl === null) delete run.view.baseline; else run.view.baseline = bl;
        }
        continue;
      }
      switch (n.tag) {
        case "quote": each(n.blocks); break;
        case "list": for (const it of n.items) each(it.blocks); break;
        case "code": each([n.block]); break;
        case "table": each(n.header); for (const row of n.rows) each(row); break;
      }
    }
  };
  each(r.nodes);
}
/** The baseline a view sits on the line by: its own, if it claims one, else the first claimed under
 *  it in paint order, carried into its coordinates; none — its bottom sits on the line. */
function claimedBaseline(v: Handle): number | null {
  const own = tmplOf[v]!.cls.attrs.baseline !== undefined ? read(v, "baseline") : null;
  return typeof own === "number" ? own : descendantBaseline(v, 0);
}
function descendantBaseline(v: Handle, dy: number): number | null {
  for (const c of kids[v]) {
    if (c < 0 || tmplOf[c]?.cls.family !== "view" || read(c, "visible") === false) continue;
    const y = dy + (Number(read(c, "y")) || 0);
    const b = tmplOf[c]!.cls.attrs.baseline !== undefined ? read(c, "baseline") : null;
    if (typeof b === "number") return y + b;
    const d = descendantBaseline(c, y);
    if (d !== null) return d;
  }
  return null;
}
/** The flow placed the inline views: each at its box (a slot on a line the clamp hid has none). */
function placeSlots(h: Handle, boxes: Record<string, SlotBox>): void {
  if (!alive(h)) return;
  const r = richOf(h);
  r.boxes = boxes;
  for (const [key, s] of r.slots) {
    const b = boxes[key];
    if (b === undefined || !alive(s.view)) continue;
    write(s.view, "x", b.x);
    write(s.view, "y", b.y);
  }
}

/** A link activated: the view's own `onLink`, else the App's followLink. */
function followLink(h: Handle, href: string): void {
  const m = tmplOf[h]?.handlers.get("onLink");
  if (m !== undefined) { (objectOf(h) as unknown as { onLink(href: string): void }).onLink(href); return; }
  const app = objectOf(rootOf(h)) as unknown as { followLink?: (ref: string) => void; openURL?: (to: string) => void };
  if (typeof app.followLink === "function") app.followLink(href);
  else app.openURL?.(href);
}

/** RENDER: the document, from everything it reads; handed to the renderer when shown. */
function render(h: Handle): void {
  const r = richOf(h);
  const palette = paletteOf(h);
  const family = heldFamily(r.key, "fontFamily", read(h, "fontFamily")) || FALLBACK_FAMILY;
  const ctx: Ctx = { family, lead: Number(read(h, "lineHeight")) || 1, onLink: (href) => followLink(h, href) };
  const bodyColor = read(h, "bodyColor");
  const num = (n: string): number => Number(read(h, n)) || 0;
  const color = (n: string, fallback: number): number => { const v = read(h, n); return typeof v === "number" ? v : fallback; };
  const align = String(read(h, "textAlign") ?? "start");
  const own = (read(h, "textStyles") ?? EMPTY) as Record<string, unknown>;
  // (its direction: under `auto`, by the first letter that has one)
  const d = cssDirection(read(h, "direction"));
  r.rtl = d === "rtl" || (d === "auto" && runDirection({ direction: d, text: wordsOf(blocksOf(h, r)) }) === "rtl");
  r.families = collectFamilies(() => {
    beginProse({
      palette, scale: (num("fontScale") || 1) * themeTextFactor(h),
      // (a span's named style: the rich text's own `textStyles` first, then the styles in reach)
      styles: (name: string) => (own[name] ?? styleInReach(h, name)) as RunStyle | undefined, tags: (read(h, "tagStyles") ?? EMPTY) as Partial<Record<TagKind, string>>,
      align: physicalAlign(align, r.rtl ? "rtl" : "ltr"),
      body: { size: num("fontSize") || PROSE.body, weight: (read(h, "fontWeight") as never) || "normal", tracking: num("letterSpacing") },
      headingWeight: (read(h, "headingWeight") as never) || "bold", headingColor: color("headingColor", palette.headingColor),
      linkColor: color("linkColor", palette.link), linkUnderline: read(h, "linkUnderline") === true, codeColor: color("codeColor", palette.code),
      codeSize: num("codeSize") || PROSE.codeSize, codeFamily: heldFamily(r.key, "codeFamily", read(h, "codeFamily")) || PROSE.mono,
      codeBackground: read(h, "codeBackground") as number | null, codeRule: read(h, "codeRule") as number | null,
      layout: (read(h, "richTextLayout") ?? EMPTY) as never,
      resolveSrc: (src) => resolvePath(src, objectOf(rootOf(h))), inlineViews: { resolve: (node, style, fam) => resolveSlot(h, r, node, style, fam) },
    });
    r.used = new Set(); r.seq = new Map();
    try { r.nodes = docNodes(blocksOf(h, r), typeof bodyColor === "number" ? bodyColor : palette.bodyColor, ctx); } finally { endProse(); }
    endSlots(r);
    stampSlots(r);
    // (what the renderer measures with is collected too: the families it lays out in)
    if (shown(h)) untracked(() => present(h));
    else if (RD === null) MEASURE_LATER.add(h);
    else untracked(() => measureHidden(h));
  });
  // the faces of the families it measured in: one landing renders it again (none measured yet — a
  // render before it was shown — any face landing does)
  if (r.families.length === 0) faceGeneration(); else familiesGeneration(r.families);
  read(h, "maxLines");
  // (the renderer is told as the document is given to it)
  providedAt(h, "selectable", true);
}

/** The rich texts laid out right to left. */
const RIGHT = new Set<Handle>();
forgetIn(RIGHT);
/** The document to the renderer, at its width: its height, its baseline, its fit. */
function present(h: Handle): void {
  if (!RD.richBlocks) { presentAsViews(h); return; }
  const r = richOf(h);
  const own = !widthGiven(h);
  r.width = own ? wrapAt(h) : Math.max(0, Number(value(h, "width")) || 0);
  const selectable = providedAt(h, "selectable", true) !== false;
  // (a right-to-left document says so on its own flow: the page around it may not be there yet to ask)
  if (r.rtl || RIGHT.has(h)) { RD.setDirection?.(h, r.rtl ? "rtl" : cssDirection(value(h, "direction")) === "auto" ? "ltr" : cssDirection(value(h, "direction"))); if (r.rtl) RIGHT.add(h); else RIGHT.delete(h); }
  const got = (RD.setRichContent as unknown as (...a: unknown[]) => unknown)(h, r.nodes, selectable, r.width, (nh: number) => measured(h, nh), (href: string) => followLink(h, href),
    r.slots.size > 0 ? (boxes: Record<string, SlotBox>) => placeSlots(h, boxes) : undefined, assetBaseFor(objectOf(rootOf(h))));
  if (typeof got === "number" && got >= 0) write(h, "$richHeight", clamp(h, got));
  fit(h);
  claimBaseline(h);
  // (the flow's height and baseline land in the settle this render is part of)
}

/** A HIDDEN FLOW STILL HAS A HEIGHT: a constraint may size something from a rich text that is not
 *  shown, and it has no element yet (none is made for a subtree nobody has seen). The renderer lays
 *  the document out offscreen for the numbers — its height, baseline and widest line — and keeps
 *  nothing (one given views instead: the layout they would be made from); shown, it is presented for
 *  real. */
/** Rich texts rendered before there was a renderer to measure with (a program built, then mounted):
 *  measured once the first view is shown, if they are not shown themselves. */
const MEASURE_LATER = new Set<Handle>();
whenShown(() => {
  if (MEASURE_LATER.size === 0) return;
  const later = [...MEASURE_LATER];
  MEASURE_LATER.clear();
  for (const h of later) if (alive(h) && !shown(h) && RICH[h] !== undefined) untracked(() => measureHidden(h));
});
function measureHidden(h: Handle): void {
  const r = richOf(h);
  const own = !widthGiven(h);
  const selectable = providedAt(h, "selectable", true) !== false;
  r.width = own ? wrapAt(h) : Math.max(0, Number(value(h, "width")) || 0);
  // (no width yet — its page has none: nothing to lay out until it comes, `rewidth`)
  if (!own && r.width <= 0) { r.laid = null; write(h, "$richHeight", 0); return; }
  const keep = Number(value(h, "maxLines")) || 0, whole = RD.richBlocks && RD.measureRich !== undefined;
  const lay = (w: number): { height: number; firstBaseline: number | null; widest: number; cut?: boolean } => (whole ? RD.measureRich!(r.nodes, selectable, w) : layoutDoc(r.nodes, w, keep, r.rtl));
  let m = lay(r.width);
  if (own && !r.nodes.some((b) => isStructural(b) || (b as { pre?: boolean }).pre === true) && m.widest > 0) {
    const natural = Math.min(r.width, Math.ceil(m.widest + 2));
    if (natural !== r.width) { r.width = natural; m = lay(natural); }
  }
  r.laid = { widest: m.widest, firstBaseline: m.firstBaseline, anchors: new Map() };
  if (whole) write(h, "$richHeight", clamp(h, m.height)); else { write(h, "$richHeight", m.height); write(h, "truncated", m.cut === true); }
  write(h, "$richWidth", r.width);
  claimBaseline(h);
}

/** THE VIEW PATH: the document laid out at its width (narrowed to its widest line when it is its
 *  own running text), and shown as views of its own. */
function presentAsViews(h: Handle): void {
  const r = richOf(h);
  const own = !widthGiven(h);
  const keep = Number(value(h, "maxLines")) || 0;
  r.width = own ? wrapAt(h) : Math.max(0, Number(value(h, "width")) || 0);
  let laid = layoutDoc(r.nodes, r.width, keep, r.rtl);
  if (own && !r.nodes.some((b) => isStructural(b) || (b as { pre?: boolean }).pre === true)) {
    const natural = Math.min(r.width, Math.ceil(laid.widest + 2));
    if (natural !== r.width) { r.width = natural; laid = layoutDoc(r.nodes, natural, keep, r.rtl); }
  }
  r.laid = { widest: laid.widest, firstBaseline: laid.firstBaseline, anchors: laid.anchors };
  showViews(h, r, laid.views);
  if (r.slots.size > 0) placeSlots(h, laid.slots);
  write(h, "$richHeight", laid.height);
  write(h, "truncated", laid.cut);
  write(h, "$richWidth", r.width);
  claimBaseline(h);
}

/** The views the layout describes, made the rich text's own (the last render's discarded). */
function showViews(h: Handle, r: Rich, views: readonly ViewDesc[]): void {
  for (const k of r.views.splice(0)) if (alive(k)) discard(k);
  const make = (parent: Handle, d: ViewDesc, top: boolean): void => {
    const props = d.href !== undefined ? { ...d.props, link: d.href } : d.props;
    const k = handleOf(createView(parent, d.tag, props));
    if (top) r.views.push(k);
    if (d.href !== undefined) followThrough(k, (href) => followLink(h, href));
    for (const c of d.kids ?? []) make(k, c, false);
  };
  for (const d of views) make(h, d, true);
}

/** The rich texts whose flow the renderer holds clamped. */
const CLAMPED = new Set<Handle>();
forgetIn(CLAMPED);
/** `maxLines`: the flow clamped to that many lines (its height then), and `truncated`. */
function clamp(h: Handle, full: number): number {
  const n = Number(value(h, "maxLines")) || 0;
  if (n <= 0) {
    write(h, "truncated", false);
    // (a clamp it had is lifted, and what was measured under it measured again)
    if (!CLAMPED.delete(h)) return full;
    const whole = RD.setRichClamp?.(h, 0) ?? -1;
    return whole >= 0 ? whole : full;
  }
  CLAMPED.add(h);
  // (the flow's own height, unclamped: what the renderer measured may already be the clamp's)
  const natural = RD.setRichClamp?.(h, 0) ?? -1;
  const c = RD.setRichClamp?.(h, n) ?? -1;
  write(h, "truncated", c >= 0 && c < Math.max(full, natural));
  return c >= 0 ? c : full;
}

/** As wide as its text: narrowed to the widest line (plus a 2px guard), when it is running text. */
function fit(h: Handle): void {
  const r = richOf(h);
  r.fitWaiting = false;
  if (widthGiven(h)) return;
  let natural = r.width;
  if (!r.nodes.some((b) => isStructural(b) || (b as { pre?: boolean }).pre === true)) {
    const m = metricsOf(h);
    if (m !== null && m.widest <= 0 && r.nodes.length > 0) { r.fitWaiting = true; }
    else if (m !== null) natural = Math.min(r.width, Math.ceil(m.widest + 2));
  }
  if (natural !== r.width) {
    r.width = natural;
    const nh = RD.setRichWidth?.(h, natural);
    if (typeof nh === "number" && nh >= 0) write(h, "$richHeight", clamp(h, nh));
  }
  write(h, "$richWidth", r.width);
}

/** The headings' slugs, in document order (through lists and quotes). */
function slugsOf(nodes: readonly RichNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: readonly RichNode[]): void => {
    for (const n of ns) {
      if (!isStructural(n)) { if (n.anchor !== undefined) out.push(n.anchor); continue; }
      if (n.tag === "quote") walk(n.blocks);
      else if (n.tag === "list") for (const it of n.items) walk(it.blocks);
    }
  };
  walk(nodes);
  return out;
}

/** What the flow measured: the renderer's, else the view path's own layout. */
const metricsOf = (h: Handle): { widest: number; firstBaseline: number | null } | null => RD.richMetrics?.(h) ?? richOf(h).laid;

/** `baseline`: the first line's, when the document opens with prose. */
function claimBaseline(h: Handle): void {
  const first = richOf(h).nodes[0];
  const m = metricsOf(h);
  write(h, "baseline", first === undefined || isStructural(first) || m === null ? null : m.firstBaseline);
}

/** The renderer measured the flow again (it settled: a font arrived, it was shown). */
function measured(h: Handle, nh: number): void {
  if (!alive(h)) return;
  if (nh >= 0) write(h, "$richHeight", clamp(h, nh));
  if (richOf(h).fitWaiting) fit(h);
  claimBaseline(h);
  settleIfIdle();
}

/** REWIDTH: a width given from outside changed — the flow re-wraps at it (nothing re-renders). */
function rewidth(h: Handle): void {
  const w = Number(read(h, "width")) || 0;
  untracked(() => {
    const r = RICH[h];
    if (r === undefined || !widthGiven(h) || w === r.width) return;
    // (one not shown is measured at the first width it has, and not again until it is shown: laid out
    // and let go each time, it costs several times what a shown one does, at every step of a resize. Its
    // height until then is that first width's)
    if (!shown(h)) { if (r.laid === null && RD !== null && r.nodes.length > 0) measureHidden(h); return; }
    if (!RD.richBlocks) { presentAsViews(h); return; }
    r.width = w;
    const nh = RD.setRichWidth?.(h, w);
    if (typeof nh === "number" && nh >= 0) write(h, "$richHeight", clamp(h, nh));
    claimBaseline(h);
  });
}

whenShown((h) => { if (RICH[h] !== undefined) present(h); });

const face = (def: unknown) => ({ def, kind: "value" as const, provided: true as const });
// the run's own face where its region provides none: the theme's body text (theme-face.ts)
const themedFace = (def: unknown, name: string) => ({ def, kind: "value" as const, provided: true as const,
  derive: (h: Handle) => themeFace(h, name) });

export const RichText = defineClass("RichText", View, {
  // (its views are a full surface of the renderer's, not a bare element)
  fullSurface: true,
  attrs: {
    textStyles: face(EMPTY), tagStyles: face(EMPTY), tagViews: face(EMPTY),
    textAlign: { def: "start", kind: "value" },
    wrapWidth: { def: READING_MEASURE, kind: "number" },
    textColor: { ...themedFace(0x000000, "textColor"), color: true }, fontSize: themedFace(16, "fontSize"), fontFamily: themedFace("sans-serif", "fontFamily"), fontWeight: themedFace("regular", "fontWeight"), letterSpacing: face(0),
    headingColor: { ...face(null), color: true }, headingWeight: face("bold"), linkColor: { ...face(null), color: true }, linkUnderline: face(true),
    codeColor: { ...face(null), color: true }, codeSize: face(0), codeFamily: face(""), codeBackground: { ...face(null), color: true }, codeRule: { ...face(null), color: true },
    richTextLayout: face(null),
    lineHeight: { def: 1, kind: "number" }, bodyColor: { def: null, kind: "value", color: true }, fontScale: { def: 1, kind: "number" },
    maxLines: { def: 0, kind: "number" },
    baseline: { def: null, kind: "number", nullable: true, readOnly: true },
    truncated: { def: false, kind: "boolean", readOnly: true },
    // what the renderer measured: the flowed height, and the width it fitted to
    $richHeight: { def: 0, kind: "number" },
    $richWidth: { def: 0, kind: "number" },
  },
  methods: {
    // what it is to assistive technology, and its blocks, read as its renderer reads them (the
    // semantic tree's headings, paragraphs, lists and links: semantics.ts)
    $leafRole: (() => "document") as never,
    $parseSource: ((h: Handle) => blocksOf(h, richOf(h))) as never,
    // is `c` one of the views its own text is shown by (the view path), not one its tags placed?
    $showsText: ((h: Handle, c: object) => richOf(h).views.includes(handleOf(c))) as never,
    // where its inline views sit, by slot key (the flow's geometry fact, in its own coordinates)
    $inlineSlots: ((h: Handle) => ({ ...richOf(h).boxes })) as never,
    // its headings as a `@name` reveal finds them (reveal.ts): their slugs in document order, and
    // a slug revealed — the renderer scrolls to it (on the view path, at the offset it was laid out at)
    // a link of it followed with no pointer on it (a screen reader's press on the Mac)
    $followLink: ((h: Handle, href: string) => followLink(h, href)) as never,
    $anchorSlugs: ((h: Handle) => slugsOf(richOf(h).nodes)) as never,
    $revealAnchor: ((h: Handle, slug: string, inset = 0) => RD.revealRichAnchor?.(h, slug, richOf(h).laid?.anchors.get(slug) ?? -1, inset) === true) as never,
  },
  ruleAttrs: ["width", "height"],
  rules: [
    (h) => { richOf(h); addInternalRule(h, () => render(h)); },
    (h) => addInternalRule(h, () => rewidth(h)),
    (h) => { if (!tmplOf[h]!.written.has("height")) addClassRule(h, "height", (x) => read(x, "$richHeight")); },
    (h) => {
      if (tmplOf[h]!.written.has("width")) return;
      CLASS_WIDTH.add(h);
      addClassRule(h, "width", (x) => read(x, "$richWidth"));
    },
  ],
});
