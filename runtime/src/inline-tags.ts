// inline-tags — a rich text's inline views (`tagViews`), the part both runtimes share: whether a
// tag builds a view, and a tag's attributes read as the literals their slots' declared types expect,
// vetted with the refusals a tag can earn. Each runtime's rich text builds and places the views.

import { coerce, isAlign, isAuthoredUnion, type AttrType } from "./value.js";
import type { Attr, Literal } from "./parser.js";
import type { Style } from "./prose.js";

/** What a rich text knows of its program's classes (its runtime answers). */
export interface TagClasses {
  /** Is `name` a VIEW class this program declares (never a built-in tag)? */
  declares(name: string): boolean;
  /** The name of the program class `value` is (a class written as a value), or null. */
  nameOf(value: unknown): string | null;
  /** The declared type of `cls.name`, or null when the class has no such attribute. */
  attrType(cls: string, name: string): AttrType | null;
  /** Is `cls.name` read-only (computed, never assignable)? */
  readOnly(cls: string, name: string): boolean;
}

/** The class a tag builds: the one the rich text's `tagViews` map names for it, when that is one of
 *  the program's view classes. The ONE gate that turns a tag into a view — no entry, no view, and the
 *  tag stays the text it is. A tag spelled as one of your classes with no entry is `note`d (said
 *  once, never thrown); an entry naming something else is `refuse`d. */
export function classOfTag(tag: string, map: Readonly<Record<string, unknown>> | null | undefined, host: TagClasses, note: (m: string) => void, refuse: (m: string) => void): string | null {
  if (map === null || map === undefined || !Object.hasOwn(map, tag)) {
    if (host.declares(tag)) note(`<${tag}/> names your class ${tag}, but no tagViews entry maps it, so it stays text — to build it, set tagViews = { { ${tag}: ${tag} } } here or on a view above`);
    return null;
  }
  const cls = host.nameOf(map[tag]);
  if (cls === null || !host.declares(cls)) {
    refuse(`tagViews.${tag} is not one of your view classes — the map's values are classes, written as names: { ${tag}: ${/^[A-Za-z_$][\w$]*$/.test(String(map[tag])) ? String(map[tag]) : "Chip"} }`);
    return null;
  }
  return cls;
}

/** A tag's attributes as THE USE SITE of the class's attribute merge: each read as the literal its
 *  slot's declared type expects, vetted first (a refusal under `error` must throw before anything is
 *  built, and nothing a tag says may be quietly dropped). `values`: the plain values that landed (a
 *  percent is absent: it lands as a standing rule); `shape`: which slots the tag claims. */
export function vetTagAttrs(tag: string, cls: string, given: Readonly<Record<string, string | true>>, host: TagClasses, refuse: (m: string) => void): { attrs: Attr[]; values: Map<string, unknown>; shape: string } {
  const node = { attrs: given };
  const attrs: Attr[] = [];
  // The plain values that landed, for the rewrite comparison below. A percent
  // is deliberately absent: it lands as a standing constraint, not a value,
  // and `shape` is what decides whether it is still the same one.
  const values = new Map<string, unknown>();
  for (const [name, raw] of Object.entries(node.attrs)) {
    // The flow owns placement, exactly as a layout owns its children's.
    if (name === "x" || name === "y") {
      refuse(`<${tag} ${name}='…'/>: the text flow places an inline view — '${name}' is not yours to set here`);
      continue;
    }
    const type = host.attrType(cls, name);
    if (type === null) {
      refuse(`<${tag} ${name}='…'/>: ${cls} has no attribute '${name}'`);
      continue;
    }
    // A computed slot (View's `hovered`, `contentWidth`, a class's own
    // `readonly`) refuses assignment from anywhere; through a tag that would
    // throw out of the render, so it is a refusal like any other.
    if (host.readOnly(cls, name)) {
      refuse(`<${tag} ${name}='…'/>: ${cls}.${name} is read-only — it is computed from its declaration and cannot be set`);
      continue;
    }
    const lit = literalFor(type, raw);
    const c = coerce(type, lit);
    if (!c.ok) {
      refuse(`<${tag} ${name}='${raw === true ? "" : raw}'/>: ${name} expects ${c.expected}${c.found === undefined ? "" : ` — found ${c.found}`}`);
      continue;
    }
    // A percent resolves against the parent's extent on its own axis, like
    // any child's — the parent here is the rich text, so `width='50%'` is half
    // the content width. A slot with no axis to resolve against is refused
    // rather than bound (bindPercent would throw mid-render).
    if (lit.kind === "percent" && percentAxis(name) === null) {
      refuse(`<${tag} ${name}='${String(raw)}'/>: no axis to resolve a percent against — ${name} is not a width or a height`);
      continue;
    }
    // `center` / `end` align a view against its parent's box; the flow places
    // an inline view, and x/y are refused above, so an align literal has no
    // reading here (it would silently bind the wrong axis).
    if (isAlign(c.value)) {
      refuse(`<${tag} ${name}='${String(raw)}'/>: the text flow places an inline view — center and end have no meaning on ${name}`);
      continue;
    }
    attrs.push({ name, value: lit, pos: NOPOS });
    if (lit.kind !== "percent") values.set(name, c.value);
  }
  // Which slots this tag claims (a percent's number included — see Slot).
  const shape = attrs.map((a) => a.name + (a.value.kind === "percent" ? `=${a.value.value}%` : "")).sort().join(" ");
  return { attrs, values, shape };
}

/** Where a percent resolves (its parent's extent on its own axis); null: a slot with none. */
const PERCENT_AXIS: Readonly<Record<string, "width" | "height">> = { x: "width", y: "height", width: "width", height: "height" };
const percentAxis = (name: string): "width" | "height" | null => (Object.hasOwn(PERCENT_AXIS, name) ? PERCENT_AXIS[name] : null);

const NUMERIC = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const HEXCOLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const HEXNUM = /^0[xX][0-9a-fA-F]+$/;
const PERCENT = /^[+-]?(?:\d+\.?\d*|\.\d+)%$/;
const TOKEN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NOPOS = { line: 0, col: 0, offset: 0 };

/** A tag attribute's string as THE LITERAL ITS DECLARED TYPE EXPECTS, so the one
 *  coercion (value.ts `coerce`) converts it exactly as it converts a literal
 *  written in source — no second vocabulary. Type-directed because the same text
 *  means different things in different slots: `text='142'` is the string "142"
 *  while `id='142'` is the number 142, and a bare token is an enum member in an
 *  enum slot and a named color in a Color one. A bare attribute (`<Chip loud/>`)
 *  is `true`. */
function literalFor(type: AttrType, raw: string | true): Literal {
  if (raw === true) return { kind: "ident", name: "true", pos: NOPOS };
  const t = raw.trim();
  // A string slot takes the text AS WRITTEN (untrimmed) — it is the value.
  if (type.kind === "string" || type.kind === "font" || type.kind === "faceSource") return { kind: "string", value: raw, pos: NOPOS };
  if (type.kind === "enum") {
    // A declaration's own spelling (the ruling): a built-in vocabulary declares
    // bare tokens, an authored literal union declares quoted members.
    if (isAuthoredUnion(type.name)) return { kind: "string", value: t, pos: NOPOS };
    if (type.numeric !== undefined && NUMERIC.test(t)) return { kind: "number", value: parseFloat(t), hex: false, pos: NOPOS };
    return { kind: "ident", name: t, pos: NOPOS };
  }
  if (HEXCOLOR.test(t)) return { kind: "hexColor", raw: t, pos: NOPOS };
  if (HEXNUM.test(t)) return { kind: "number", value: parseInt(t.slice(2), 16), hex: true, hexLen: t.length - 2, pos: NOPOS };
  if (PERCENT.test(t)) return { kind: "percent", value: parseFloat(t), pos: NOPOS };
  if (NUMERIC.test(t)) return { kind: "number", value: parseFloat(t), hex: false, pos: NOPOS };
  return TOKEN.test(t) ? { kind: "ident", name: t, pos: NOPOS } : { kind: "string", value: raw, pos: NOPOS };
}

/** The five provided face names an inline view inherits from the run it sits in
 *  — so a chip in a heading is heading-sized unless it sets its own size, and
 *  `providedTextStyle()` inside the view answers the run's style. */
export function runFace(s: Style, family: string): Record<string, unknown> {
  return {
    fontSize: s.size,
    fontFamily: s.family ?? family,
    fontWeight: s.weight,
    textColor: s.color,
    letterSpacing: s.tracking,
  };
}

