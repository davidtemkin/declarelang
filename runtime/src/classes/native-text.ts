// classes/native-text — NativeText: the platform's own text field inside a view. A member of a
// view (the library's TextInput), it makes that view a native editable field: a real <input> or
// <textarea> on the DOM (editable-dom.ts), so the caret, selection, composition, the clipboard,
// undo and accessibility are the platform's. The view stays the focused one: focus, `focused`, and
// its own `onFocus`, `onBlur` and `onKeyDown` are the view's.
//
// What the field means — its value, what it shows while the person edits, `admit` and `commit` —
// is the library's ValueControl. This class only carries text across in both directions:
//   DOWN: what the field shows (`text`, which the field's own rule gives) and how — its face,
//         placeholder, purpose, padding, whether it is disabled — written to the element as ONE
//         spec whenever any of it changes (at the settle's close: a host write never happens
//         during a rule);
//   UP:   each change the person makes is put to the field's `admit(t)` before it lands where the
//         platform says beforehand, and reported once it has landed to the field's `_typed(t)` —
//         judged first, when `admit` could not see it before (a composition, autofill, undo).
// The field (its view) answers to `admit(t)`, `_typed(t)`, `endEdit()`, `onEnter()`, `disabled`,
// `padding` and `form`.
//
// SIZE. A field with no height of its own is as tall as its text — its lines at its face, wrapped
// to its width when it is multi-line — plus its padding (`textHeight` is that text height alone).
//
//   FIELD[h]   a NativeText's own state: what the field last took, a selection waiting for focus

import { cssDirection, physicalAlign, runDirection } from "../text-direction.js";
import { themeFace } from "../engine/theme-face.js";
import { defineClass, type AttrSpec } from "../engine/describe.js";
import { afterSettle, settleIfIdle } from "../reactive.js";
import { tmplOf, parentOf, alive, forgetAt, type Handle } from "../engine/store.js";
import { read, value, write } from "../engine/values.js";
import { ownHeight } from "../engine/extent.js";
import { addInternalRule } from "../engine/rules.js";
import { objectOf } from "../engine/objects.js";
import { RD, shown, rendererPresent } from "../engine/host.js";
import { focusedOf } from "../engine/facts.js";
import { Focus } from "../focus.js";
import { fontMetrics, fontString, wrapEditable, type TextStyle } from "../measure.js";
import { insetSides, type Inset } from "../value.js";
import { hintsOf } from "../purpose.js";
import { familyCss } from "../font-value.js";
import type { EditableSpec } from "../backend.js";
import type { View } from "../view-types.js";
import { Node } from "./node.js";
import { provideLeafRole } from "./view.js";
import { membersOf } from "../engine/build.js";

interface Field { admitted: string; pendingSel: { at: number | "start" | "end" | "all"; end?: number } | null; inInput: boolean; due: boolean }
const FIELD: (Field | undefined)[] = [];
forgetAt(FIELD);

/** What the field (the view this is a member of) answers to. */
interface FieldObject {
  admit?: (t: string) => string | null;
  _typed?: (t: string) => void;
  endEdit?: () => void;
  onEnter?: () => void;
  form?: { _enterHint?: (c: unknown) => string } | null;
}
const fieldOf = (n: Handle): Handle => parentOf[n];
const fieldObject = (n: Handle): FieldObject => objectOf(fieldOf(n)) as unknown as FieldObject;

/** Run what the person did, then settle (a change from the element arrives outside any settle). */
function andSettle(fn: () => void): void { fn(); settleIfIdle(); }

// ── down: the spec ───────────────────────────────────────────────────────────────────────────

/** Its face, as the element draws the text (tracked). */
function editStyle(n: Handle): TextStyle {
  const align = String(read(n, "textAlign") ?? "start");
  const nw = read(n, "numeralWidth");
  // it types from its side of the box: its field's direction, or — `auto` — its text's
  const d = cssDirection(read(fieldOf(n), "direction"));
  const dir = d === "auto" ? runDirection({ direction: d, text: String(read(n, "text") ?? "") }) : d === "rtl" ? "rtl" : "ltr";
  return {
    fontFamily: (familyCss(read(n, "fontFamily")) || "sans-serif"), fontSize: Number(read(n, "fontSize")) || 16,
    fontWeight: read(n, "fontWeight"), letterSpacing: Number(read(n, "letterSpacing")) || 0, color: read(n, "textColor"), shadow: null,
    ...(nw !== "normal" && nw != null ? { numeralWidth: nw } : {}),
    align: physicalAlign(align, dir), direction: dir, italic: read(n, "italic") === true,
  } as unknown as TextStyle;
}

/** The text's lines at its face, wrapped to the field's width inside its padding when it wraps. */
function lines(n: Handle): number {
  if (read(n, "multiline") !== true) return 1;
  const f = fieldOf(n), text = String(read(n, "text") ?? "");
  const [, r, , l] = insetSides((read(f, "padding") ?? 0) as Inset);
  const inner = (Number(read(f, "width")) || 0) - l - r;
  return read(n, "wrap") !== false && inner > 0 ? wrapEditable(text, fontString(editStyle(n)), inner, Number(read(n, "letterSpacing")) || 0).length : text.split("\n").length;
}
/** `textHeight`: its lines at its face's height, no padding. */
function textHeight(n: Handle): number {
  if (!rendererPresent()) return 0;                     // (nothing measures before there is a renderer)
  const m = fontMetrics(fontString(editStyle(n)));
  return Math.ceil(lines(n) * (m.ascent + m.descent));
}

/** The whole spec, written to the field's element (when the field is shown). */
function sync(n: Handle): void {
  const f = fieldOf(n);
  if (!alive(n) || f < 0 || !shown(f) || RD.setEditable === undefined) return;
  const F = FIELD[n]!, fo = fieldObject(n);
  const spec: EditableSpec = {
    value: String(value(n, "text") ?? ""),
    multiline: value(n, "multiline") === true,
    spellcheck: value(n, "spellcheck") !== false,
    purpose: String(value(n, "purpose") ?? "text") as never,
    concealed: value(n, "concealed") === true,
    caret: value(n, "showsCaret") !== false,
    wrap: value(n, "wrap") !== false,
    padding: (value(f, "padding") ?? 0) as Inset,
    placeholder: String(value(n, "placeholder") ?? ""),
    placeholderColor: value(n, "placeholderColor") as number | null,
    style: editStyle(n),
    enterSubmits: value(n, "enterSubmits") === true,
    // in a form, Return moves to the next field or submits; in a search field, it searches
    enterHint: value(n, "multiline") === true ? "" : fo.form != null ? String(fo.form._enterHint?.(fo) ?? "")
      : value(f, "accessibilityRole") === "searchBox" ? "search" : "",
    disabled: value(f, "disabled") === true,
    admit: typeof fo.admit === "function" ? (t) => fo.admit!(t) : undefined,
    onInput: (v, checked) => andSettle(() => typed(n, v, checked === true)),
    // the element echoes focus the runtime just gave it; only a first focus from the element (a
    // click into it) claims it
    onFocus: () => andSettle(() => { if (Focus.getFocus() !== (fo as unknown as View)) Focus.focus(fo as unknown as View); }),
    // (no settle here, as on main: the write settles on its microtask, so a focus that follows the
    // blur in the same task — a field focused from code — lands first, and what reads the focus
    // after the settle sees where it went, not nothing)
    onBlur: () => { if (Focus.getFocus() === (fo as unknown as View) && Focus.reaches(fo as unknown as View)) Focus.blur(); },
    // Return ends the edit, then is the field's: its form's by default, unless it says otherwise
    onEnter: () => andSettle(() => { fo.endEdit?.(); fo.onEnter?.(); }),
    onSelect: (start, end) => andSettle(() => { write(n, "selectionStart", start); write(n, "selectionEnd", end); }),
  };
  F.admitted = spec.value;
  RD.setEditable(f, spec);
}

/** Once, at the settle's close: the spec again (what it shows changed). */
function due(n: Handle): void {
  const F = FIELD[n];
  if (F === undefined || F.due) return;
  F.due = true;
  afterSettle(() => { F.due = false; sync(n); });
}

// ── up: what the person typed ────────────────────────────────────────────────────────────────

/** A change has landed. Judged now if `admit` could not see it before: refused, the text the field
 *  last took goes back; rewritten, the rewrite applies — each as an undoable edit. Then the field
 *  hears it. */
function typed(n: Handle, v: string, checked: boolean): void {
  const f = fieldOf(n), F = FIELD[n];
  if (F === undefined || !alive(f)) return;
  if (value(f, "disabled") === true) { sync(n); return; }
  const fo = fieldObject(n);
  if (!checked && typeof fo.admit === "function") {
    const r = fo.admit(v);
    const back = r === null ? F.admitted : r;
    if (back !== v) { RD?.applyEditableText?.(f, back, v); return; }
  }
  F.admitted = v;
  F.inInput = true;
  try { fo._typed?.(v); } finally { F.inInput = false; }
  applySelection(n, v.length);
}

/** Place the caret or a selection (`select(7)`, `select(3, 9)`, `select("all")`): at once while
 *  the field holds focus, else at its next focus. */
function select(n: Handle, at: number | "start" | "end" | "all", end?: number): void {
  const F = FIELD[n];
  if (F === undefined) return;
  F.pendingSel = { at, end };
  if (focusedOf(fieldOf(n)) && !F.inInput) applySelection(n);
}
function applySelection(n: Handle, len = String(value(n, "text") ?? "").length): void {
  const F = FIELD[n];
  const p = F?.pendingSel ?? null;
  if (F === undefined || p === null) return;
  F.pendingSel = null;
  const clamp = (x: number): number => Math.max(0, Math.min(len, Math.floor(x)));
  const [s, e] = p.at === "start" ? [0, 0] : p.at === "end" ? [len, len] : p.at === "all" ? [0, len] : [clamp(p.at), clamp(p.end ?? p.at)];
  RD?.setSelection?.(fieldOf(n), Math.min(s, e), Math.max(s, e));
}

// ── the class ────────────────────────────────────────────────────────────────────────────────

const face = (def: unknown): AttrSpec => ({ def, kind: "value", provided: true });
// the run's own face where its region provides none: the theme's body text (theme-face.ts)
const themedFace = (def: unknown, name: string): AttrSpec => ({ def, kind: "value", provided: true, derive: (h: Handle) => themeFace(h, name) });
const setting = (def: unknown): AttrSpec => ({ def, kind: "value" });

export const NativeText = defineClass("NativeText", Node, {
  attrs: {
    textColor: { ...themedFace(0x000000, "textColor"), color: true }, fontSize: themedFace(16, "fontSize"), fontFamily: themedFace("sans-serif", "fontFamily"), fontWeight: themedFace("regular", "fontWeight"), letterSpacing: face(0),
    text: setting(""), placeholder: setting(""), placeholderColor: { ...setting(null), color: true }, multiline: setting(false), wrap: setting(true), enterSubmits: setting(false),
    spellcheck: setting(true), showsCaret: setting(true), purpose: setting("text"),
    // a password is hidden unless the field shows it (a reveal sets it)
    concealed: { def: false, kind: "value", derive: (h) => hintsOf(String(value(h, "purpose") ?? "text")).concealed },
    numeralWidth: setting("normal"), textAlign: setting("start"), italic: setting(false),
    // the person's selection, as they move it (each field's own: its TextInput reads it, and a
    // caret that moves in one field wakes that field's readers, not every field's)
    selectionStart: { def: 0, kind: "value", readOnly: true },
    selectionEnd: { def: 0, kind: "value", readOnly: true },
    textHeight: { def: 0, kind: "value", readOnly: true, get: textHeight },
  },
  methods: {
    select: (h, at: number | "start" | "end" | "all", end?: number) => select(h, at, end),
    // the character offset in the text at a point in the field's own frame (-1: none the platform can say)
    offsetAt: (h, x: number, y: number) => RD?.textOffsetAt?.(fieldOf(h), x, y) ?? -1,
  },
  rules: [
    (n) => {
      const mine: Field = FIELD[n] = { admitted: "", pendingSel: null, inInput: false, due: false };
      const f = fieldOf(n);
      // everything the spec shows: a change writes it again
      addInternalRule(n, () => {
        for (const a of ["text", "placeholder", "placeholderColor", "multiline", "wrap", "enterSubmits", "spellcheck", "showsCaret", "purpose", "concealed"]) read(n, a);
        editStyle(n); read(f, "padding"); read(f, "disabled");
        due(n);
      });
      // the platform's caret follows the field's focus
      let was = false;
      addInternalRule(n, () => {
        const on = focusedOf(f);
        if (on === was) return;
        was = on;
        afterSettle(() => {
          // (still this field: not one taken down meanwhile, its handle given to another view)
          if (FIELD[n] !== mine || fieldOf(n) !== f || !shown(f)) return;
          if (on && fieldObject(n).form != null) sync(n);   // (the Return key's word depends on the form)
          RD?.activateEditable?.(f, on);
          if (on) applySelection(n);
        });
      });
      // a field with no height of its own and nothing in it: its text's, and its padding
      const t = tmplOf[f]!;
      if (!t.written.has("height")) {
        // (with views in it, as tall as they are: extent.ts ownHeight)
        ownHeight(f, (x) => {
          const [top, , bottom] = insetSides((read(x, "padding") ?? 0) as Inset);
          const text = membersOf(x).find((m) => FIELD[m] !== undefined);
          return (text === undefined ? 0 : textHeight(text)) + top + bottom;
        });
      }
    },
  ],
  // the field is shown: its element is made, written whole
  shown: sync,
});

// a view holding a native field is a text field (to assistive technology, and to the focus service,
// which then leaves the platform's focus to the field's own element)
provideLeafRole((h) => (membersOf(h).some((m) => tmplOf[m]?.cls === NativeText) ? "textField" : undefined));
