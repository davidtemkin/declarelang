// prose — the shared machinery of rich text (Markdown, HTMLText): the house style map, the named
// and per-tag run styles, a block tree's inline runs and its prose, code and table blocks, in the
// renderer's RichBlock/RichNode shapes. Used by both runtimes' RichText (rich-text.ts, and the
// engine's classes/rich-text.ts); nothing here knows a view.
//
// THE RENDER'S SETTINGS — the palette, the type sizes and weights, the named styles, the block
// geometry, the inline-view resolver — are module state, set once at the top of each render
// (beginProse) and read by everything below while that render runs.

import type { RichBlock, RichRun } from "./backend.js";
import type { Fill, Shadow, Stroke } from "./value.js";
import { fontMetrics, fontString, type FontWeight, type TextTransform } from "./measure.js";
import { featureFamily, featureTags, type NumeralStyle, type NumeralWidth } from "./font-features.js";
import { familyCss, isFontValue } from "./font-value.js";
import type { Block, Inline } from "./md.js";
import { headingSlug } from "./slug.js";
import type { Literal } from "./parser.js";
import { styleBundles, bundleRecord } from "./style-bundles.js";

// ── prose style map ──────────────────────────────────────────────────────────
// The role → style map that makes rendered Markdown look good with zero author
// effort, on the theme tokens. A design artifact, deliberately data (not code).
export const PROSE = {
  heading: [32, 24, 20, 18, 16, 15], // px by level 1..6
  headingGap: [40, 38, 30, 24, 20, 18], // space ABOVE a heading (not first), by level
  headingBelow: 10,                    // space below a heading, before its content
  body: 16,
  codeSize: 13,   // the house code rendition size — shared by inline, fenced, and <pre> code
  codeRadius: 8,
  codePad: 14,
  codeRuleWidth: 2,   // the `codeRule` left accent bar's thickness
  codeRuleGap: 12,    // extra left padding for code text when a `codeRule` bar is present
  mono: "ui-monospace, SFMono-Regular, monospace",
  blockGap: 16,
  itemGap: 6,
  indent: 28,     // list item body's hanging indent (text left)
  markerGap: 7,   // gap between the marker's right edge and the item text
  quoteIndent: 20,
  cellGap: 18,
};

// The rich-element colors, resolved per rebuild (RichText.palette): body and
// headings take the text's ink (`textColor`, inherited like every text's), and
// links, code, quotes and rules take the provided theme's tokens — so a document
// wears the scheme its app provides, light or dark, with nothing else to set.
// The explicit slots (`bodyColor`, `headingColor`, `linkColor`, `codeColor`,
// `codeBackground`) override their part.
export interface Palette { headingColor: number; bodyColor: number; code: number; codeFg: number; codeBg: number; rule: number; link: number; quoteRule: number; quoteColor: number }
export let C: Palette = { headingColor: 0, bodyColor: 0, code: 0, codeFg: 0, codeBg: 0, rule: 0, link: 0, quoteRule: 0, quoteColor: 0 };   // set at the top of each rebuild
let SCALE = 1;                                   // font-size multiplier (the `fontScale` attr), set per rebuild
// A named style a `<span class="…">` selects: a bundle of TEXT'S OWN style
// attributes, named exactly as on `Text` (no terse parallel vocabulary — the skin
// pattern), applied to the run. All optional; absent = inherit. `accents` retired
// into this (a fill is just `textFill`, one field among many).
export interface RunStyle {
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: FontWeight;
  italic?: boolean;
  textColor?: number;
  textFill?: Fill;
  letterSpacing?: number;
  // typographical treatments (paint/decoration; a run wears them like any Text)
  textShadow?: Shadow | null;
  textStroke?: Stroke | null;
  textTransform?: TextTransform;
  smallCaps?: boolean;
  numeralStyle?: NumeralStyle;
  numeralWidth?: NumeralWidth;
  slashedZero?: boolean;
  underline?: boolean;
  strike?: boolean;
}

let STYLES: Record<string, RunStyle> = {};       // named styles (HTMLText local `textStyles`), set per rebuild
/** The kinds of element rich text styles, each of which may wear a named style (`tagStyles`). */
export type TagKind = "strong" | "em" | "strike" | "code" | "link" | "quote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
let TAGS: Partial<Record<TagKind, string>> = {};  // `tagStyles` for this render, set per rebuild
/** How many quotes enclose the block being built: what is inside one wears `tagStyles.quote`. */
export let QUOTED = 0;
export const enterQuote = (d: 1 | -1): void => { QUOTED += d; };

// A `<span class>` resolves the by-name cascade: LOCAL inline `textStyles` first,
// then a global `style` bundle (from style-bundles.js) — so `style hero [ … ]`
// serves a `<span class='hero'>` anywhere in the program with no palette. A field is read
// into the run from the bundle's record (style-bundles.ts) — plain literal values,
// like a theme's tokens — so a run style is read once per Element (a WeakMap,
// collected with it).
type BundleEl = { attrs: readonly { name: string; value: Literal }[] };
const bundleCache = new WeakMap<object, RunStyle>();

/** A palette record as a key: a Font in it stands for its family, since a font is
 *  a live object (circular — it holds its faces) and no part of a style's identity. */
export function textStylesKey(styles: unknown): string {
  return JSON.stringify(styles ?? {}, (_k, v) => (isFontValue(v) ? familyCss(v) : v));
}

/** Set one RunStyle field from a runtime value (shared by static + dynamic). */
function assignRunField(rs: RunStyle, name: string, val: unknown): void {
  switch (name) {
    case "fontSize": if (typeof val === "number") rs.fontSize = val; break;
    case "letterSpacing": if (typeof val === "number") rs.letterSpacing = val; break;
    // a family as a view takes one: a name, a Font, or a list of either (familyCss)
    case "fontFamily": { const f = familyCss(val); if (f !== "") rs.fontFamily = f; break; }
    case "fontWeight": if (typeof val === "string" || typeof val === "number") rs.fontWeight = val as FontWeight; break;
    case "italic": rs.italic = val === true; break;
    case "smallCaps": rs.smallCaps = val === true; break;
    case "numeralStyle": if (typeof val === "string") rs.numeralStyle = val as NumeralStyle; break;
    case "numeralWidth": if (typeof val === "string") rs.numeralWidth = val as NumeralWidth; break;
    case "slashedZero": rs.slashedZero = val === true; break;
    case "underline": rs.underline = val === true; break;
    case "strike": rs.strike = val === true; break;
    case "textColor": if (typeof val === "number" || val === null) rs.textColor = val as number; break;
    case "textFill": rs.textFill = val as Fill; break;
    case "textShadow": rs.textShadow = val as Shadow | null; break;
    case "textStroke": rs.textStroke = val as Stroke | null; break;
    case "textTransform": if (typeof val === "string") rs.textTransform = val as TextTransform; break;
  }
}

const TEXT_ATTR = new Set(["fontSize", "fontFamily", "fontWeight", "italic", "textColor", "textFill", "letterSpacing",
  "textShadow", "textStroke", "textTransform", "smallCaps", "numeralStyle", "numeralWidth", "slashedZero",
  "underline", "strike"]);
/** A `style` bundle's text attributes read into a RunStyle — from the bundle's
 *  record (style-bundles.ts), the same values a drawing or a body reads by name. */
function bundleToRunStyle(el: BundleEl): RunStyle {
  const rs: RunStyle = {};
  const rec = bundleRecord(el as unknown as Parameters<typeof bundleRecord>[0]);
  for (const [name, val] of Object.entries(rec)) if (TEXT_ATTR.has(name)) assignRunField(rs, name, val);
  return rs;
}
// The running-text style pulled from the provided text slots (fontSize/
// fontWeight/letterSpacing), set per rebuild — so ALL prose body (paragraphs
// AND list/quote/table text) obeys the ambient text style, like a `Text`.
export let BODY: { size: number; weight: FontWeight; tracking: number } = { size: 16, weight: "normal", tracking: 0 };
// The rich-text STRUCTURE style, resolved per rebuild from the provided
// structural slots (headingColor/headingWeight/linkColor/codeColor) with the
// theme-aware house token as the fallback — so headings/links/inline-code obey
// an app-wide override but look right with zero config.
export let HEADINGW: FontWeight = "bold";
export let HEADINGC = 0, LINKC = 0, CODEC = 0;
/** How prose lines sit across the width for this render (`textAlign`, made physical). */
let ALIGN: "left" | "center" | "right" = "left";
let LINKU = true;                                // underline links (schema `linkUnderline`)
// Code face + size — resolved per rebuild from the provided codeSize/codeFamily
// slots, with the house code style (PROSE.codeSize / PROSE.mono) as the fallback.
// One value drives every monospace region: inline code, fenced blocks, and the
// `<pre>` HTMLText path — so the reader view and fenced code share one rendition.
export let CODESIZE = 0, CODEFAM = "";
// Code-block box paint, resolved per rebuild from the provided codeBackground/
// codeRule slots (null = the house look). CODEBG null ⇒ fenced code keeps its
// themed tint and a `<pre>` stays bare; CODERULE null ⇒ no left bar on either.
export let CODEBG: number | null = null, CODERULE: number | null = null;
// Resolve an inline image's `src` against the document's asset base (the same
// rebase an `Image [ source ]` gets), set per rebuild from the class's root.
// Absolute/protocol-relative/root-relative/data: srcs pass through untouched.
let RESOLVE_SRC: (src: string) => string = (s) => s;
// Per-block-type layout geometry (the richTextLayout map), set per rebuild — an
// empty map means every block flows full-width and left-aligned, exactly as before.
export type BlockGeo = { maxWidth?: number; margin?: readonly [number, number]; align?: "left" | "center" | "right" };
let LAYOUT: Readonly<Record<string, BlockGeo>> = {};

/** Resolve a block type's geometry from the map: its own entry, then `default`,
 *  field by field (a `pre` with no own entry shares `code`). Zero maxWidth = the
 *  full track; the house result for an empty map is full-width, left, no margin. */
export function geoFor(t: string): { maxWidth: number; ml: number; mr: number; align: "left" | "center" | "right" } {
  const d = LAYOUT.default ?? {};
  const own = LAYOUT[t] ?? (t === "pre" ? LAYOUT.code : undefined) ?? {};
  const margin = own.margin ?? d.margin ?? [0, 0];
  return {
    maxWidth: own.maxWidth ?? d.maxWidth ?? 0,
    ml: margin[0] ?? 0,
    mr: margin[1] ?? 0,
    align: own.align ?? d.align ?? "left",
  };
}

/** Place a built block-view in its track: given the column `width` and the block
 *  type's geometry, size it to the (possibly measure-capped) content width and set
 *  its x by the alignment. `apply(width, geo)` returns the content width the block
 *  should be BUILT at; then `pos` offsets the finished view. One helper so the flow
 *  group and every structural block share identical geometry. */
export function contentWidth(width: number, g: ReturnType<typeof geoFor>): number {
  const track = Math.max(0, width - g.ml - g.mr);
  return g.maxWidth > 0 ? Math.min(track, g.maxWidth) : track;
}
export function placeX(width: number, cw: number, g: ReturnType<typeof geoFor>): number {
  if (g.align === "center") return g.ml + (width - g.ml - g.mr - cw) / 2;
  if (g.align === "right") return width - g.mr - cw;
  return g.ml;
}
/** The geometry of a whole-document flow: the full width (its blocks carry their own). */
export const WHOLE: ReturnType<typeof geoFor> = { maxWidth: 0, ml: 0, mr: 0, align: "left" };
export const geoEqual = (a: ReturnType<typeof geoFor>, b: ReturnType<typeof geoFor>): boolean =>
  a.maxWidth === b.maxWidth && a.ml === b.ml && a.mr === b.mr && a.align === b.align;

/** Resolve a `<span class="…">` name through the by-name cascade — local inline
 *  `textStyles` first, then a global `style` bundle — the whole class, else its
 *  first matching token (`"hero big"`); no match ⇒ undefined (plain text). */
function resolveStyle(name: string): RunStyle | undefined {
  const bundles = styleBundles();
  for (const tok of [name, ...name.split(/\s+/)]) {
    if (tok in STYLES) return STYLES[tok];               // local inline (nearest)
    const b = bundles.get(tok);
    if (b !== undefined) {                               // global `style` bundle
      // A bundle is a record of literals: its run style is read once per Element.
      let rs = bundleCache.get(b as object);
      if (rs === undefined) { rs = bundleToRunStyle(b as BundleEl); bundleCache.set(b as object, rs); }
      return rs;
    }
  }
  return undefined;
}
export const sz = (n: number) => Math.round(n * SCALE); // scale a prose size, keeping whole pixels

/** The face rich text uses when nothing provides one — the same generic a plain
 *  Text defaults to, so an app that names no font draws its labels and its prose
 *  in one face. The language imposes no face of its own on a bare view. */
export const FALLBACK_FAMILY = "sans-serif";

// ── inline tier ────────────────────────────────────────────────────────────
// A run's resolved style, flattened from the inline tree for the seam.
export interface Style { size: number; weight: FontWeight; italic: boolean; mono: boolean; strike: boolean; color: number; tracking: number; link?: string; fill?: Fill; family?: string; shadow?: Shadow | null; outline?: Stroke | null; transform?: TextTransform; smallCaps?: boolean; numeralStyle?: NumeralStyle; numeralWidth?: NumeralWidth; slashedZero?: boolean; underline?: boolean }
export function base(size: number, weight: FontWeight, color: number, tracking = 0): Style {
  return { size: sz(size), weight, italic: false, mono: false, strike: false, color, tracking };
}

/** Apply a named `RunStyle` (Text's own attribute names) onto the ambient
 *  style. Each field maps to its internal Style twin; a size is SCALE-multiplied
 *  like every prose size so the `fontScale` attr still governs. */
function applyStyle(style: Style, rs: RunStyle): Style {
  const s: Style = { ...style };
  // a family named for code replaces the code face
  if (rs.fontFamily !== undefined) s.mono = false;
  if (rs.fontSize !== undefined) s.size = sz(rs.fontSize);
  // a style record's family may be a Font or a list, as a view's is (`textStyles`
  // reaches here unread): its CSS family, which also asks the font to load
  if (rs.fontFamily !== undefined) { const f = familyCss(rs.fontFamily); if (f !== "") s.family = f; }
  if (rs.fontWeight !== undefined) s.weight = rs.fontWeight;
  if (rs.italic !== undefined) s.italic = rs.italic;
  if (rs.textColor !== undefined) s.color = rs.textColor;
  if (rs.textFill !== undefined) s.fill = rs.textFill;
  if (rs.letterSpacing !== undefined) s.tracking = rs.letterSpacing;
  if (rs.textShadow !== undefined) s.shadow = rs.textShadow;
  if (rs.textStroke !== undefined) s.outline = rs.textStroke;
  if (rs.textTransform !== undefined) s.transform = rs.textTransform;
  if (rs.smallCaps !== undefined) s.smallCaps = rs.smallCaps;
  if (rs.numeralStyle !== undefined) s.numeralStyle = rs.numeralStyle;
  if (rs.numeralWidth !== undefined) s.numeralWidth = rs.numeralWidth;
  if (rs.slashedZero !== undefined) s.slashedZero = rs.slashedZero;
  if (rs.underline !== undefined) s.underline = rs.underline;
  if (rs.strike !== undefined) s.strike = rs.strike;
  return s;
}

type Atom = { text: string; style: Style } | { br: true } | { img: { src: string; alt: string; title?: string; href?: string } }
  // An inline view's SLOT — resolved to a live view as the tree is walked (the
  // run that reaches the renderer carries only the slot's identity and size).
  | { slot: string };
/** An element's style with the named style its kind wears (`tagStyles`) laid
 *  over it — after the element's own effect (bold, italic, the link colour), so a
 *  named style adds to what the element does, and nesting composes outside in:
 *  `<b><i>…</i></b>` is the strong style, then the em style over it. */
export function tagged(kind: TagKind, style: Style): Style {
  const name = TAGS[kind];
  if (name === undefined || name === "") return style;
  const rs = resolveStyle(name);
  return rs !== undefined ? applyStyle(style, rs) : style;
}

/** Walk the inline tree, resolving each leaf's effective style. */
function flatten(ns: Inline[], style: Style, out: Atom[], family: string): void {
  for (const n of ns) {
    switch (n.t) {
      case "text": out.push({ text: n.value, style }); break;
      case "code": out.push({ text: n.value, style: tagged("code", { ...style, mono: true, color: CODEC }) }); break;
      case "br": out.push({ br: true }); break;
      case "strong": flatten(n.inline, tagged("strong", { ...style, weight: "bold" }), out, family); break;
      case "em": flatten(n.inline, tagged("em", { ...style, italic: true }), out, family); break;
      case "strike": flatten(n.inline, tagged("strike", { ...style, strike: true }), out, family); break;
      case "link": flatten(n.inline, tagged("link", { ...style, color: LINKC, link: n.href }), out, family); break;
      // An inline image is an atomic box, not styled text; it carries the ambient
      // link (an image that is a link's content) so the box is clickable.
      case "image": out.push({ img: { src: RESOLVE_SRC(n.src), alt: n.alt, title: n.title, href: style.link } }); break;
      // An inline VIEW is an atomic box too, and not styled text at all: the tag
      // becomes one real view of that class, which sees THIS run's face as its
      // provided values. A refused tag yields nothing and the text flows on.
      case "view": { const key = SLOTS?.resolve(n, style, family) ?? null; if (key !== null) out.push({ slot: key }); break; }
      case "styled": { const rs = resolveStyle(n.name); flatten(n.inline, rs !== undefined ? applyStyle(style, rs) : style, out, family); break; }
    }
  }
}

// ── rich text: native flow ───────────────────────────────────────────────────
// A flowing run of styled text — the read-only sibling of the editable field.
// The DOM backend realizes it as real flowing HTML, so selection, copy, find,
// a11y and baselines are the browser's own; where that is unavailable (canvas)
// RichText lays the same runs out as child views itself. EVERY text region is one
// of these — a paragraph/heading group, but also each list item, table cell and
// quote line — which is what makes prose selection contiguous per region instead
// of word-by-word. Only the STRUCTURE around them (markers, rules, the code box)
// is plain views.

/** Flatten an inline tree to fully-resolved runs for the seam — the effective
 *  font, color, and (for `code`) chip are baked in so a backend just realizes
 *  what it is told. Mirrors `flatten`, then bakes the per-run family. */
export function richRunsOf(inline: Inline[], style: Style, family: string): RichRun[] {
  const atoms: Atom[] = [];
  flatten(inline, style, atoms, family);
  return atoms.map((a): RichRun => {
    if ("br" in a) return { br: true };
    if ("img" in a) return { img: a.img };
    // The size is stamped from the live view on every render (TextFlow.render):
    // the flow needs a box to reserve, and the view owns how big it is.
    if ("slot" in a) return { view: { slot: a.slot, width: 0, height: 0 } };
    const s = a.style;
    const run: RichRun = {
      text: a.text, size: s.size, weight: s.weight, italic: s.italic,
      // THE FEATURES RIDE THE FAMILY NAME (font-features.ts), so deriving it
      // once here is all the plumbing there is: every fontString in the flow,
      // the DOM run block and the Mac payload all read `run.family`.
      family: featureFamily(s.mono ? CODEFAM : (s.family ?? family), featureTags(s)),
      strike: s.strike, color: s.color, tracking: s.tracking,
    };
    // inline code reads as a colored mono word, not a filled chip/button
    // a link's underline is `linkUnderline`'s unless its named style says otherwise
    if (s.link !== undefined) { run.href = s.link; if (LINKU && s.underline !== false) run.underline = true; }
    if (s.fill !== undefined) run.fill = s.fill;   // a themed accent fill (gradient/solid) overrides `color`
    // typographical treatments carried through to the backend (paint/decoration)
    if (s.underline) run.underline = true;
    if (s.shadow != null) run.shadow = s.shadow;
    if (s.outline != null) run.outline = s.outline;
    if (s.transform !== undefined && s.transform !== "none") run.transform = s.transform;
    if (s.smallCaps) run.smallCaps = true;
    return run;
  });
}

// ── block → reactive view ─────────────────────────────────────────────────────
// Each structural block becomes its OWN sub-view, stacked in a reactive `yStack`
// so a TextFlow measuring late (font load, becoming visible) re-flows the blocks
// below it and grows its container through auto-extent — no synchronous height
// guess. Every text region (paragraph, list item, table cell, quote body) is a
// native TextFlow: one contiguous, selectable run, not a word-per-view scatter.
// Style globals (C/BODY/HEADING/SCALE) are set per rebuild and read directly; the
// per-render family, body line-height, and link dispatcher ride this Ctx.
export interface Ctx { family: string; lead: number; onLink: (href: string) => void }
/** The plain text of an inline sequence — for a heading's anchor slug. Drops
 *  emphasis/link wrappers and keeps the readable characters (matches what a
 *  reader sees, so the slug reads like the heading). */
function inlineText(inline: Inline[]): string {
  let s = "";
  for (const n of inline) {
    if (n.t === "text" || n.t === "code") s += n.value;
    else if (n.t === "br") s += " ";
    else if (n.t === "image") s += n.alt;
    // An inline view contributes no text to a heading's slug: it is a view.
    else if ("inline" in n) s += inlineText(n.inline);
  }
  return s;
}

/** One paragraph or heading resolved to the seam's RichBlock shape. A heading
 *  also carries its `anchor` — the deterministic slug of its text (location.md §6:
 *  a heading IS its anchor) — so a fragment `@name` can bring it into view. */
export function proseBlock(b: Extract<Block, { t: "paragraph" }> | Extract<Block, { t: "heading" }>, gapBefore: number, bodyColor: number, ctx: Ctx): RichBlock {
  if (b.t === "heading") {
    const size = PROSE.heading[b.level - 1];
    return { tag: `h${b.level}`, runs: richRunsOf(b.inline, tagged(`h${b.level}` as TagKind, base(size, HEADINGW, HEADINGC)), ctx.family), gapBefore, lineHeight: 1.2, fontSize: sz(size), family: ctx.family, weight: HEADINGW, anchor: headingSlug(inlineText(b.inline)) || undefined, ...(ALIGN !== "left" ? { align: ALIGN } : {}) };
  }
  const body = base(BODY.size, BODY.weight, bodyColor, BODY.tracking);
  return { ...(ALIGN !== "left" ? { align: ALIGN } : {}), tag: "p", runs: richRunsOf(b.inline, QUOTED > 0 ? tagged("quote", body) : body, ctx.family), gapBefore, lineHeight: ctx.lead, fontSize: sz(BODY.size), family: ctx.family, weight: BODY.weight };
}

// The code text's left indent inside a box: the base pad, plus room for the
// `codeRule` bar when one is drawn.
const codePadLeft = (bar: boolean): number => PROSE.codePad + (bar ? PROSE.codeRuleWidth + PROSE.codeRuleGap : 0);

/** The code box's chrome — tint (`codeBackground`, else the themed house
 *  tint), rounding, padding and the optional `codeRule` bar — shared by a
 *  fenced block and a highlighted `<pre>`, and by both flows. */
export function codeChrome(): { fill: number; radius: number; pad: number; padLeft: number; bar: { width: number; color: number } | null } {
  const bar = CODERULE !== null ? { width: PROSE.codeRuleWidth, color: CODERULE } : null;
  return { fill: CODEBG ?? C.codeBg, radius: PROSE.codeRadius, pad: PROSE.codePad, padLeft: codePadLeft(bar !== null), bar };
}

/** Code as a `pre` block: whitespace kept, the runs' own `\n`s the line breaks,
 *  set at the code face's natural line box (ascent + descent), not the prose
 *  lead. The runs carry the code family and each token's color. */
export function codeBlock(runs: RichRun[]): RichBlock {
  const fm = fontMetrics(fontString({ fontFamily: CODEFAM, fontSize: sz(CODESIZE), fontWeight: "normal" }));
  return { tag: "pre", runs, gapBefore: 0, lineHeight: (fm.ascent + fm.descent) / sz(CODESIZE), fontSize: sz(CODESIZE), pre: true };
}

/** An item's marker: its number in an ordered list, else a bullet, or a task box. */
export function listMarker(b: Extract<Block, { t: "list" }>, it: Extract<Block, { t: "list" }>["items"][number], i: number): string {
  return b.ordered ? `${b.start + i}.` : it.task === null ? "•" : it.task ? "☑" : "☐";
}

/** One table row's cells as blocks, each in its column's GFM alignment. */
export function tableCells(b: Extract<Block, { t: "table" }>, cells: Inline[][], weight: FontWeight, color: number, ctx: Ctx): RichBlock[] {
  const out: RichBlock[] = [];
  for (let c = 0; c < b.header.length; c++) {
    const al = b.align[c];
    out.push({
      tag: "p", runs: richRunsOf(cells[c] ?? [], base(BODY.size, weight, color, BODY.tracking), ctx.family),
      gapBefore: 0, lineHeight: ctx.lead, fontSize: sz(BODY.size), family: ctx.family, weight,
      align: al === "center" || al === "right" ? al : undefined,
    });
  }
  return out;
}


// ── the render's settings ──────────────────────────────────────────────────

/** What turns an inline `<Name …/>` into a view's slot (a rich text's inline views): its slot key,
 *  or null — it stays text. */
export interface InlineViews { resolve(node: Extract<Inline, { t: "view" }>, style: Style, family: string): string | null }
let SLOTS: InlineViews | null = null;

export interface ProseSettings {
  palette: Palette; scale: number; styles: Record<string, RunStyle>; tags: Partial<Record<TagKind, string>>;
  align: "left" | "center" | "right"; body: { size: number; weight: FontWeight; tracking: number };
  headingWeight: FontWeight; headingColor: number; linkColor: number; linkUnderline: boolean; codeColor: number;
  codeSize: number; codeFamily: string; codeBackground: number | null; codeRule: number | null;
  layout: Readonly<Record<string, BlockGeo>>; resolveSrc: (src: string) => string; inlineViews: InlineViews | null;
}
/** A render begins: its settings, for everything here to read until the next. */
export function beginProse(s: ProseSettings): void {
  C = s.palette; SCALE = s.scale; STYLES = s.styles; TAGS = s.tags; ALIGN = s.align; QUOTED = 0;
  BODY = s.body; HEADINGW = s.headingWeight; HEADINGC = s.headingColor; LINKC = s.linkColor; LINKU = s.linkUnderline;
  CODEC = s.codeColor; CODESIZE = s.codeSize; CODEFAM = s.codeFamily; CODEBG = s.codeBackground; CODERULE = s.codeRule;
  LAYOUT = s.layout; RESOLVE_SRC = s.resolveSrc; SLOTS = s.inlineViews;
}
/** The render's inline views (flowView binds its slots to the flow it makes). */
export const inlineViewsNow = (): InlineViews | null => SLOTS;
/** The render's inline views let go (the render is over). */
export function endProse(): void { SLOTS = null; }
