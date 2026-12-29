// classes/text — Text: a run of text, in a face its region provides unless it says its own.
//
// FACE. `textColor`, `fontSize`, `fontFamily`, `fontWeight` and `letterSpacing` are provided values
// (provide.ts): a Text that sets none of them reads its region's, so a theme or an App's
// `textColor` styles every run beneath it.
//
// STYLE. Everything the host needs to draw the run — the face, its colour, wrapping, alignment,
// decoration, the box's padding — is one value, `$style`, computed by a rule of the class's own and
// written to the host whole (`setTextStyle`); the text itself is written apart (`setText`).
//
// SIZE. A Text whose width or height the program leaves alone is as large as its text: its widest
// line wide, its lines at their advance tall — wrapped to its width when it has one (`wrap`) or to
// `wrapWidth`, clamped to `maxLines` — plus its padding. These are rules of the class's own that
// yield to anything that sets the size.

import { defineClass, descends } from "../engine/describe.js";
import { RD, shown, rendererPresent } from "../engine/host.js";
import { tmplOf, forgetAt, type Handle } from "../engine/store.js";
import { value, read, answersItself } from "../engine/values.js";
import { addClassRule, rulesOf } from "../engine/rules.js";
import { sizedByRunForGood, sizedByRun } from "../engine/stack-pass.js";
import { slotTaken } from "../engine/place-pass.js";
import { programSet, onSetterMoved } from "../engine/setter.js";
import { kernel } from "../reactive.js";
import { fontString, effectiveFamily, fontMetrics, textWidth, wrapLines, transformText, capHeight, xHeight, type TextStyle, type FontWeight } from "../measure.js";
import { insetSides, shadowEqual, type Inset } from "../value.js";
import { familyCss, heldFamily, firstLookWaits } from "../font-value.js";
import { familiesGeneration } from "../face-table.js";
import { View } from "./view.js";
import { physicalAlign, runDirection, cssDirection } from "../text-direction.js";
import { maySet } from "../engine/template.js";
import { themeFace, oneTheme } from "../engine/theme-face.js";

// ── reading a run ────────────────────────────────────────────────────────────────────────────

/** The family `h` measures and paints in (tracked): a Font still inside its wait leaves the run in
 *  the family it had, so the text does not flash a fallback (font-value.ts heldFamily); a family
 *  written as a name, or a list of them, is itself. */
const HOLD_KEY: (object | undefined)[] = [];
forgetAt(HOLD_KEY);
/** Is the run's font still inside its wait, the run not yet shown in any family? Then it is not
 *  measured until the font settles (font-value.ts firstLookWaits): its size is 0 meanwhile. */
function waitsForFace(h: Handle, v: unknown): boolean {
  return v !== null && typeof v === "object" && firstLookWaits(HOLD_KEY[h] ??= {}, "fontFamily", v);
}
function familyOfRun(h: Handle, v: unknown = read(h, "fontFamily")): string {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return familyCss(v) || "sans-serif";
  return heldFamily(HOLD_KEY[h] ??= {}, "fontFamily", v) || "sans-serif";
}

/** Does a template set a run's OpenType figures (written, by a rule, or by a State of its own)? A
 *  run that does not measures in its plain family, and reads none of them. */
const FIGURES = ["numeralStyle", "numeralWidth", "slashedZero"];
const SETS_FIGURES = new WeakMap<object, boolean>();
function setsFigures(t: NonNullable<(typeof tmplOf)[number]>): boolean {
  let v = SETS_FIGURES.get(t);
  if (v === undefined) SETS_FIGURES.set(t, (v = FIGURES.some((n) => maySet(t, n))));
  return v;
}

/** The CSS font of `h`'s face (tracked). */
export function fontOf(h: Handle): string {
  const italic = read(h, "italic") === true, caps = read(h, "smallCaps") === true;
  // (its figures too: the features ride the family it measures in, as the one it paints in —
  // measure.ts effectiveFamily)
  return fontString({ fontFamily: familyOfRun(h), fontSize: Number(read(h, "fontSize")) || 16,
    fontWeight: (read(h, "fontWeight") ?? "normal") as FontWeight, italic, smallCaps: caps,
    ...figuresOf(h) } as never);
}

function padOf(h: Handle): { top: number; right: number; bottom: number; left: number } {
  const p = read(h, "padding") as Inset | null;
  const [top, right, bottom, left] = p == null ? [0, 0, 0, 0] : insetSides(p);
  return { top, right, bottom, left };
}

/** HOW A RUN IS SET: everything its measures and its style both need, worked out once (`$type`, the class's
 *  first rule) and read whole by each of them — its face from the region or the theme, its font, its
 *  padding, how it wraps and clamps. Not its words, its width, or its paint: a color changing measures
 *  nothing again. Runs of one template mostly come to the same one, and hold the one object. */
interface Type { waits: boolean; family: string; size: number; weight: unknown; italic: boolean; caps: boolean; font: string; ls: number;
  top: number; right: number; bottom: number; left: number; tf: string; lh: number; max: number; ww: number; wrap: boolean;
  /** the faces of its family landed so far (a face landing is a new measure, and a new style: pushing it is
   *  what makes a renderer that measures and paints its own text — the canvas — use the real face) */
  faces: unknown }
function typeNow(h: Handle): Type {
  const given = read(h, "fontFamily"), waits = waitsForFace(h, given), family = familyOfRun(h, given), size = Number(read(h, "fontSize")) || 16, weight = read(h, "fontWeight");
  const italic = read(h, "italic") === true, caps = read(h, "smallCaps") === true, pd = padOf(h);
  // (its figures too: the features ride the family it measures in, as the one it paints in — and that
  // family's faces are the ones whose landing measures it again)
  const face = { fontFamily: family, fontSize: size, fontWeight: (weight ?? "normal") as FontWeight, italic, smallCaps: caps, ...figuresOf(h) } as never;
  return { waits, family, size, weight, italic, caps,
    font: fontString(face),
    ls: Number(read(h, "letterSpacing")) || 0, top: pd.top, right: pd.right, bottom: pd.bottom, left: pd.left,
    tf: read(h, "textTransform") as string, lh: Number(read(h, "lineHeight")) || 0, max: Number(read(h, "maxLines")) || 0,
    ww: Number(read(h, "wrapWidth")) || 0, wrap: read(h, "wrap") !== false, faces: familiesGeneration([effectiveFamily(face)]) };
}
const figuresOf = (h: Handle): object | null => setsFigures(tmplOf[h]!) ? { numeralStyle: read(h, "numeralStyle"), numeralWidth: read(h, "numeralWidth"), slashedZero: read(h, "slashedZero") } : null;
/** The attribute holds the type's number, in the run's block, and TYPES the type: a run keeps no cell of its
 *  own for it. */
const TYPES: (Type | undefined)[] = [];
forgetAt(TYPES);
const LAST_TYPE = new WeakMap<object, { y: Type; n: number }>();
let NUMBERED = 0;
function typeOf(h: Handle): number {
  const y = oneTheme(h, typeNow), t = tmplOf[h]!;
  let last = LAST_TYPE.get(t);
  if (last === undefined || !sameStyle(last.y, y)) LAST_TYPE.set(t, (last = { y, n: ++NUMBERED }));
  TYPES[h] = last.y;
  return last.n;
}
/** `$type`, for the class's own rules. (A program's read — `contentWidth` in a handler, after it wrote
 *  `fontSize` — works it out from the values as they are: `typeNow`.) */
const typed = (h: Handle): Type => { read(h, "$type"); return TYPES[h] ?? typeNow(h); };

/** The text as shown: in its case transform. */
function shownText(h: Handle, tf = read(h, "textTransform") as string): string {
  return transformText(String(read(h, "text") ?? ""), tf === "none" ? undefined : tf as never);
}

/** Its face's measurements — none until there is a renderer to measure with (rendererPresent). */
const NO_METRICS = Object.freeze({ ascent: 0, descent: 0 });
const metricsOf = (h: Handle, font?: string): { ascent: number; descent: number } => (rendererPresent() ? fontMetrics(font ?? fontOf(h)) : NO_METRICS);

/** How far apart its lines are: its `lineHeight` (a multiple of its size), else its font's. */
export function lineAdvance(h: Handle, font?: string): number {
  const lh = Number(read(h, "lineHeight")) || 0, fs = Number(read(h, "fontSize")) || 16;
  if (lh > 0) return Math.round(fs * lh);
  const m = metricsOf(h, font);
  return m.ascent + m.descent;
}

/** …of a run already worked out. */
function advanceOf(y: Type): number {
  if (y.lh > 0) return Math.round(y.size * y.lh);
  const m = rendererPresent() ? fontMetrics(y.font) : NO_METRICS;
  return m.ascent + m.descent;
}

// ── its size, where nothing sets it ──────────────────────────────────────────────────────────

/** Its width from its text: its widest line (wrapped at `wrapWidth` when it has one), plus padding. */
function measuredWidth(h: Handle, y: Type): number {
  if (!rendererPresent() || y.waits) return 0;
  const text = shownText(h, y.tf);
  const lines = y.ww > 0 ? wrapLines(text, y.font, Math.max(1, y.ww - y.left - y.right), y.ls) : text.split("\n");
  return Math.ceil(lines.reduce((w, line) => Math.max(w, textWidth(line, y.font, y.ls)), 0)) + y.left + y.right;
}

/** Does the run size its own width — nothing written, computed, given by its parent's run or a
 *  layout, or set by script? */
function ownWidth(h: Handle): boolean {
  return !templateGivesWidth(tmplOf[h]!) && !slotTaken(h, "width") && !programSet(h, "width");
}
/** Does the template give its runs a width (written, a rule of its own, or a run that flexes it)? */
const GIVES_WIDTH = new WeakMap<object, boolean>();
function templateGivesWidth(t: NonNullable<(typeof tmplOf)[number]>): boolean {
  let v = GIVES_WIDTH.get(t);
  if (v === undefined) GIVES_WIDTH.set(t, (v = t.written.has("width") || t.rules.some((r) => r.attr === "width") || t.written.has("flexes") || t.written.has("shrinks")));
  return v;
}
// (a run sizing its own width reads none, so its other measures are asked again as its width changes hands)
onSetterMoved((h, attr) => {
  if (attr !== "width" || !descends(tmplOf[h]!.cls, "Text")) return;
  for (const a of ["height", "$style", "truncated"]) for (const id of rulesOf(h, a)) kernel().invalidate(id);
});
/** Does the run wrap at its box: a width given it, or one taken from a `wrapWidth` (main's
 *  $bounded)? A run sizing its own width, with no `wrapWidth`, is not — and reads no width (most
 *  labels: a rule that read it would run again as the width landed). One given its width reads it:
 *  a layout taking the width over (a flexing run built after boot) brings the question back. */
function bounded(h: Handle, ww: number): boolean {
  if (ww <= 0 && ownWidth(h) && !sizedByRun(h, "width")) return false;
  return (Number(read(h, "width")) || 0) > 0;
}
/** Its lines: wrapped at its content box when it is bounded and wraps; else its hard lines. */
function linesOf(h: Handle, y: Type): string[] {
  const text = shownText(h, y.tf);
  if (bounded(h, y.ww) && y.wrap) {
    return wrapLines(text, y.font, Math.max(1, (Number(read(h, "width")) || 0) - y.left - y.right), y.ls);
  }
  return text.split("\n");
}

/** `truncated` (a Text that clamps — its template sets `maxLines`): whether the clamp cuts the run
 *  short, by the clamp's own rule — lines dropped past it, or the last kept line wider than the box,
 *  which ends in an ellipsis (one line that does not wrap, or a word too long to). */
function truncatedOf(h: Handle): boolean {
  const y = typed(h);
  if (y.max <= 0 || !rendererPresent() || y.waits) return false;
  const lines = linesOf(h, y);
  if (lines.length > y.max) return true;
  if (!bounded(h, y.ww) || lines.length === 0) return false;
  return textWidth(lines[lines.length - 1], y.font, y.ls) > (Number(read(h, "width")) || 0) - y.left - y.right + 0.5;
}

/** Its height from its text: its lines (wrapped at its box when it is bounded and wraps), at most
 *  `maxLines`, at their advance, plus padding. */
function measuredHeight(h: Handle, y: Type): number {
  if (!rendererPresent() || y.waits) return 0;
  let lines = linesOf(h, y).length;
  if (y.max > 0 && lines > y.max) lines = y.max;
  return Math.ceil(advanceOf(y) * Math.max(1, lines)) + y.top + y.bottom;
}

// ── its style, for the host ──────────────────────────────────────────────────────────────────

/** The direction `h`'s run reads in (tracked: an ancestor's `direction` changing restyles it). */
function dirOf(h: Handle): "ltr" | "rtl" {
  const d = cssDirection(read(h, "direction"));
  return d === "auto" ? runDirection({ direction: d, text: shownText(h) }) : d === "rtl" ? "rtl" : "ltr";
}

/** What the host draws the run with: one value, rewritten whole when any part changes. Runs of one
 *  template mostly come to the same style, field for field: each is then given the one object (the
 *  template's last, when the new one equals it), so ten thousand rows hold one style, not a copy each. */
const LAST_STYLE = new WeakMap<object, TextStyle>();
function styleOf(h: Handle): TextStyle {
  const s = styleNow(h), t = tmplOf[h]!, last = LAST_STYLE.get(t);
  if (last !== undefined && sameStyle(last, s)) return last;
  LAST_STYLE.set(t, s);
  return s;
}
function styleNow(h: Handle): TextStyle {
  const y = typed(h), dir = dirOf(h);
  const align = String(read(h, "textAlign") ?? "start");
  return {
    fontFamily: y.family, fontSize: y.size,
    faces: y.faces,
    fontWeight: y.weight, letterSpacing: y.ls, color: read(h, "textColor"),
    shadow: read(h, "textShadow"), wrap: y.wrap && bounded(h, y.ww), maxLines: y.max,
    // start and end follow the run's direction (its own, else the nearest ancestor's; `auto`: its first
    // strong letter); left and right are the page's own sides
    align: physicalAlign(align, dir), direction: dir,
    italic: y.italic, textFill: read(h, "textFill"), textStroke: read(h, "textStroke"), textTransform: y.tf,
    smallCaps: y.caps, numeralStyle: read(h, "numeralStyle"), numeralWidth: read(h, "numeralWidth"), slashedZero: read(h, "slashedZero"),
    underline: read(h, "underline"), strike: read(h, "strike"), lineHeight: y.lh,
    // (asked only for a host that is told run by run: on a page, it is inherited)
    selectable: RD !== null && RD.tellsSelectable === true ? read(h, "selectable") : undefined,
    padTop: y.top, padRight: y.right, padBottom: y.bottom, padLeft: y.left,
  } as unknown as TextStyle;
}
/** Two styles with the same fields, each the same value. */
function sameStyle(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  for (const k in a as object) if ((a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]) return false;
  return true;
}

// a face attribute: the region's, or else the theme's for the run's text role
const face = (def: unknown, name: string) => ({ def, kind: "value" as const, provided: true as const,
  derive: (h: Handle) => themeFace(h, name, true) });

export const Text = defineClass("Text", View, {
  attrs: {
    // ── the face, provided by the region unless the run says its own ──────────────────────────
    textColor: { ...face(0x000000, "textColor"), color: true },
    fontSize: face(16, "fontSize"),
    fontFamily: face("sans-serif", "fontFamily"),
    fontWeight: face("regular", "fontWeight"),
    letterSpacing: face(0, "letterSpacing"),
    // which kind of text this is, for the theme's type: its size and weight where the region
    // provides none (body, title, heading, label, caption)
    textRole: { def: "body", kind: "value" },

    // ── what it says, and how ─────────────────────────────────────────────────────────────────
    text: { def: "", kind: "value", put: (h) => { if (shown(h)) RD.setText(h, String(value(h, "text") ?? "")); } },
    textAlign: { def: "start", kind: "value" },
    wrap: { def: true, kind: "boolean" },
    wrapWidth: { def: 0, kind: "number" },
    maxLines: { def: 0, kind: "number" },
    lineHeight: { def: 0, kind: "number" },
    italic: { def: false, kind: "boolean" },
    smallCaps: { def: false, kind: "boolean" },
    textTransform: { def: "none", kind: "value" },
    textShadow: { def: null, kind: "value", equal: (a, b) => shadowEqual(a as never, b as never) },
    textFill: { def: null, kind: "value", color: true },
    textStroke: { def: null, kind: "value" },
    numeralStyle: { def: "normal", kind: "value" },
    numeralWidth: { def: "normal", kind: "value" },
    slashedZero: { def: false, kind: "boolean" },
    underline: { def: false, kind: "boolean" },
    strike: { def: false, kind: "boolean" },
    // (what a container says, as the face is: `selectable = true` on a page makes its text selectable)
    selectable: { def: false, kind: "value", provided: true, put: (h) => { if (shown(h)) RD.setSelectableRegion?.(h, answersItself(h, "selectable") ? value(h, "selectable") === true : undefined); } },
    truncated: { def: false, kind: "boolean", readOnly: true },
    // what it holds: its text, measured (a run that sizes it reads this, not its box)
    contentWidth: { def: 0, kind: "value", readOnly: true, get: (h) => measuredWidth(h, typeNow(h)) },
    contentHeight: { def: 0, kind: "value", readOnly: true, get: (h) => measuredHeight(h, typeNow(h)) },
    // the face's measurements, for a program aligning to them
    ascent: { def: 0, kind: "value", readOnly: true, get: (h) => metricsOf(h).ascent },
    descent: { def: 0, kind: "value", readOnly: true, get: (h) => metricsOf(h).descent },
    capHeight: { def: 0, kind: "value", readOnly: true, get: (h) => (rendererPresent() ? capHeight(fontOf(h)) : 0) },
    xHeight: { def: 0, kind: "value", readOnly: true, get: (h) => (rendererPresent() ? xHeight(fontOf(h)) : 0) },
    // its first line's baseline from the top of its box: the padding, the face's ascent, and half the
    // difference between its line advance and the face's own height (as the DOM's line-height places it)
    baseline: { def: 0, kind: "value", readOnly: true, get: (h) => {
      const f = rendererPresent() ? fontOf(h) : undefined, m = metricsOf(h, f);
      return padOf(h).top + m.ascent + Math.floor((lineAdvance(h, f) - (m.ascent + m.descent)) / 2);
    } },

    // how it is set, for its measures and its style (typeOf)
    $type: { def: 0, kind: "number" },
    // what the host draws the run with (the class's own rule computes it)
    $style: { def: null, kind: "value", equal: sameStyle, put: (h) => { if (shown(h)) RD.setTextStyle(h, value(h, "$style") as TextStyle); } },
  },
  ruleAttrs: ["$type", "$style", "width", "height", "truncated"],
  rules: [
    (h) => addClassRule(h, "$type", typeOf, false),
    // (a size its parent's run gives it — it flexes or shrinks there — is the run's, not its text's)
    // (its measure, unless the run sizes it for good: one that may stop flexing is its words' width
    // again — the run suspends the measure while it flexes)
    // (its width first: its height and the style the host draws it with read it — whether the run
    // wraps at its box — and would otherwise run again once it lands)
    (h) => { if (!tmplOf[h]!.written.has("width") && !sizedByRunForGood(h, "width")) addClassRule(h, "width", (h) => measuredWidth(h, typed(h))); },
    (h) => { if (!tmplOf[h]!.written.has("height") && !sizedByRunForGood(h, "height")) addClassRule(h, "height", (h) => measuredHeight(h, typed(h))); },
    (h) => addClassRule(h, "$style", styleOf, false),
    (h) => { const t = tmplOf[h]!; if (t.written.has("maxLines") || t.rules.some((r) => r.attr === "maxLines")) addClassRule(h, "truncated", truncatedOf, false); },
  ],
  // what a Text is to assistive technology (semantics.ts): a run of words its container is named by
  methods: { $leafRole: (() => "text") as never },
});
