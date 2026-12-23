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
import { tmplOf, parentOf, onForget, type Handle } from "../engine/store.js";
import { value, read } from "../engine/values.js";
import { addClassRule, rulesOf } from "../engine/rules.js";
import { sizedByRunForGood, sizedByRun } from "../engine/stack-pass.js";
import { slotTaken } from "../engine/place-pass.js";
import { programSet, onSetterMoved } from "../engine/setter.js";
import { kernel } from "../reactive.js";
import { fontString, fontMetrics, textWidth, wrapLines, transformText, capHeight, xHeight, type TextStyle, type FontWeight } from "../measure.js";
import { insetSides, shadowEqual, type Inset } from "../value.js";
import { familyCss, heldFamily, firstLookWaits } from "../font-value.js";
import { familiesGeneration } from "../face-table.js";
import { View, directsItself, trackDirections } from "./view.js";
import { physicalAlign, runDirection } from "../text-direction.js";
import { maySet } from "../engine/template.js";

// ── reading a run ────────────────────────────────────────────────────────────────────────────

/** The family `h` measures and paints in (tracked): a Font still inside its wait leaves the run in
 *  the family it had, so the text does not flash a fallback (font-value.ts heldFamily); a family
 *  written as a name, or a list of them, is itself. */
const HOLD_KEY: (object | undefined)[] = [];
onForget((h) => { HOLD_KEY[h] = undefined; });
/** Is the run's font still inside its wait, the run not yet shown in any family? Then it is not
 *  measured until the font settles (font-value.ts firstLookWaits): its size is 0 meanwhile. */
function waitsForFace(h: Handle): boolean {
  const v = read(h, "fontFamily");
  return v !== null && typeof v === "object" && firstLookWaits(HOLD_KEY[h] ??= {}, "fontFamily", v);
}
function familyOfRun(h: Handle): string {
  const v = read(h, "fontFamily");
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
    ...(setsFigures(tmplOf[h]!) ? { numeralStyle: read(h, "numeralStyle"), numeralWidth: read(h, "numeralWidth"), slashedZero: read(h, "slashedZero") } : {}) } as never);
}

function padOf(h: Handle): { top: number; right: number; bottom: number; left: number } {
  const p = read(h, "padding") as Inset | null;
  const [top, right, bottom, left] = p == null ? [0, 0, 0, 0] : insetSides(p);
  return { top, right, bottom, left };
}

/** The text as shown: in its case transform. */
function shownText(h: Handle): string {
  const tf = read(h, "textTransform") as string;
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

// ── its size, where nothing sets it ──────────────────────────────────────────────────────────

/** Its width from its text: its widest line (wrapped at `wrapWidth` when it has one), plus padding. */
function measuredWidth(h: Handle): number {
  if (!rendererPresent() || waitsForFace(h)) return 0;
  const font = fontOf(h), text = shownText(h), ls = Number(read(h, "letterSpacing")) || 0, pd = padOf(h);
  const ww = Number(read(h, "wrapWidth")) || 0;
  const lines = ww > 0 ? wrapLines(text, font, Math.max(1, ww - pd.left - pd.right), ls) : text.split("\n");
  return Math.ceil(lines.reduce((w, line) => Math.max(w, textWidth(line, font, ls)), 0)) + pd.left + pd.right;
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
function bounded(h: Handle): boolean {
  const ww = Number(read(h, "wrapWidth")) || 0;
  if (ww <= 0 && ownWidth(h) && !sizedByRun(h, "width")) return false;
  return (Number(read(h, "width")) || 0) > 0;
}
/** Its lines: wrapped at its content box when it is bounded and wraps; else its hard lines. */
function linesOf(h: Handle, font: string, text: string, pd = padOf(h)): string[] {
  if (bounded(h) && read(h, "wrap") !== false) {
    return wrapLines(text, font, Math.max(1, (Number(read(h, "width")) || 0) - pd.left - pd.right), Number(read(h, "letterSpacing")) || 0);
  }
  return text.split("\n");
}

/** `truncated` (a Text that clamps — its template sets `maxLines`): whether the clamp cuts the run
 *  short, by the clamp's own rule — lines dropped past it, or the last kept line wider than the box,
 *  which ends in an ellipsis (one line that does not wrap, or a word too long to). */
function truncatedOf(h: Handle): boolean {
  const max = Number(read(h, "maxLines")) || 0;
  if (max <= 0 || !rendererPresent() || waitsForFace(h)) return false;
  const font = fontOf(h);
  const lines = linesOf(h, font, shownText(h));
  if (lines.length > max) return true;
  if (!bounded(h) || lines.length === 0) return false;
  const pd = padOf(h);
  return textWidth(lines[lines.length - 1], font, Number(read(h, "letterSpacing")) || 0) > (Number(read(h, "width")) || 0) - pd.left - pd.right + 0.5;
}

/** Its height from its text: its lines (wrapped at its box when it is bounded and wraps), at most
 *  `maxLines`, at their advance, plus padding. */
function measuredHeight(h: Handle): number {
  if (!rendererPresent() || waitsForFace(h)) return 0;
  const font = fontOf(h), text = shownText(h), pd = padOf(h);
  let lines = linesOf(h, font, text, pd).length;
  const max = Number(read(h, "maxLines")) || 0;
  if (max > 0 && lines > max) lines = max;
  return Math.ceil(lineAdvance(h, font) * Math.max(1, lines)) + pd.top + pd.bottom;
}

// ── its style, for the host ──────────────────────────────────────────────────────────────────

/** The direction `h`'s run reads in (tracked: an ancestor's `direction` changing restyles it). */
function dirOf(h: Handle): "ltr" | "rtl" {
  // (only views that can hold a direction are read: classes/view.ts directsItself)
  trackDirections();
  let d = "inherit";
  for (let x = h; x >= 0 && d === "inherit"; x = parentOf[x]) if (directsItself(x)) d = String(read(x, "direction") ?? "inherit");
  return runDirection({ direction: d, text: d === "auto" ? shownText(h) : "" });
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
  const pd = padOf(h), dir = dirOf(h);
  const align = String(read(h, "textAlign") ?? "start");
  const family = familyOfRun(h);
  return {
    fontFamily: family, fontSize: Number(read(h, "fontSize")) || 16,
    // (the faces of its family landed so far: a face landing is a new style, and pushing it is what
    // makes a renderer that measures and paints its own text — the canvas — use the real face)
    faces: familiesGeneration([family]),
    fontWeight: read(h, "fontWeight"), letterSpacing: Number(read(h, "letterSpacing")) || 0, color: read(h, "textColor"),
    shadow: read(h, "textShadow"), wrap: read(h, "wrap") !== false && bounded(h), maxLines: read(h, "maxLines"),
    // start and end follow the run's direction (its own, else the nearest ancestor's; `auto`: its first
    // strong letter); left and right are the page's own sides
    align: physicalAlign(align, dir), direction: dir,
    italic: read(h, "italic"), textFill: read(h, "textFill"), textStroke: read(h, "textStroke"), textTransform: read(h, "textTransform"),
    smallCaps: read(h, "smallCaps"), numeralStyle: read(h, "numeralStyle"), numeralWidth: read(h, "numeralWidth"), slashedZero: read(h, "slashedZero"),
    underline: read(h, "underline"), strike: read(h, "strike"), selectable: read(h, "selectable"), lineHeight: read(h, "lineHeight"),
    padTop: pd.top, padRight: pd.right, padBottom: pd.bottom, padLeft: pd.left,
  } as unknown as TextStyle;
}
/** Two styles with the same fields, each the same value. */
function sameStyle(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  for (const k in a as object) if ((a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]) return false;
  return true;
}

const face = (def: unknown) => ({ def, kind: "value" as const, provided: true as const });

export const Text = defineClass("Text", View, {
  attrs: {
    // ── the face, provided by the region unless the run says its own ──────────────────────────
    textColor: face(0x000000),
    fontSize: face(16),
    fontFamily: face("sans-serif"),
    fontWeight: face("normal"),
    letterSpacing: face(0),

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
    textFill: { def: null, kind: "value" },
    textStroke: { def: null, kind: "value" },
    numeralStyle: { def: "normal", kind: "value" },
    numeralWidth: { def: "normal", kind: "value" },
    slashedZero: { def: false, kind: "boolean" },
    underline: { def: false, kind: "boolean" },
    strike: { def: false, kind: "boolean" },
    selectable: { def: false, kind: "value" },
    truncated: { def: false, kind: "boolean", readOnly: true },
    // what it holds: its text, measured (a run that sizes it reads this, not its box)
    contentWidth: { def: 0, kind: "value", readOnly: true, get: measuredWidth },
    contentHeight: { def: 0, kind: "value", readOnly: true, get: measuredHeight },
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

    // what the host draws the run with (the class's own rule computes it)
    $style: { def: null, kind: "value", equal: sameStyle, put: (h) => { if (shown(h)) RD.setTextStyle(h, value(h, "$style") as TextStyle); } },
  },
  ruleAttrs: ["$style", "width", "height", "truncated"],
  rules: [
    // (a size its parent's run gives it — it flexes or shrinks there — is the run's, not its text's)
    // (its measure, unless the run sizes it for good: one that may stop flexing is its words' width
    // again — the run suspends the measure while it flexes)
    // (its width first: its height and the style the host draws it with read it — whether the run
    // wraps at its box — and would otherwise run again once it lands)
    (h) => { if (!tmplOf[h]!.written.has("width") && !sizedByRunForGood(h, "width")) addClassRule(h, "width", measuredWidth); },
    (h) => { if (!tmplOf[h]!.written.has("height") && !sizedByRunForGood(h, "height")) addClassRule(h, "height", measuredHeight); },
    (h) => addClassRule(h, "$style", styleOf, false),
    (h) => { const t = tmplOf[h]!; if (t.written.has("maxLines") || t.rules.some((r) => r.attr === "maxLines")) addClassRule(h, "truncated", truncatedOf, false); },
  ],
  // what a Text is to assistive technology (semantics.ts): a run of words its container is named by
  methods: { $leafRole: (() => "text") as never },
});
