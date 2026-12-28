// engine/describe — what a class is, as data the engine runs.
//
// A class description says, for each attribute: its default, whether it is a number (a cell in
// the view's block), a boolean (a cell holding 0 or 1) or another value (the store's side
// table), how two values compare, and what happens when it changes (`put`: the write to the
// host, by handle). It also names the class's methods — the functions script code and Declare
// code may call — and the internal rules each instance runs.
//
// Built-in classes describe themselves with `defineClass` (runtime/src/classes/*). A Declare
// class (the library's, or a program's) is described from its declaration by `describeDeclared`,
// on top of its base class's description: its declared attributes add slots, its methods add
// methods. What a class body WRITES (`width = 100`, `fill = { … }`) is not part of the
// description: it is a source of the class's templates (template.ts), as a use site's writes are.
//
// SLOT LAYOUT. A description lays out its base's slots first, in the same order, and appends its
// own. So an attribute keeps one offset in every subclass, and View's geometry (x, y, width,
// height, visible, the transform) sits at the offsets the kernel was told once
// (kernel_view_layout) for every view, whatever its class.

import type { Handle } from "./store.js";
import type { Template } from "./template.js";

/** How an attribute's value is held. */
export type SlotKind = "number" | "boolean" | "value";

export interface AttrSpec {
  /** Its value when nothing sets it. */
  def: unknown;
  /** A color (or a fill): text written to it at run time (from data, a hex or a name) is read as
   *  its color. Set by its declared type — a program's `Color` attribute, and each built-in one
   *  (`fill`, `textColor`, `tint`…) on its own class; never by name. */
  color?: boolean;
  /** A record slot (its declared type a schema: `sel: Task?`): LIVE past its identity — a tracked
   *  read of a record a dataset holds answers its tracked view, so a later edit of the record wakes
   *  the reader; a tracked view written in is held as the raw record. */
  record?: boolean;
  /** How it is held; inferred from `def` when absent (a number or null → number, a boolean →
   *  boolean, anything else → value). */
  kind?: SlotKind;
  /** A number that may also be null (`number | null`): the kernel's null flag says which. */
  nullable?: boolean;
  /** Two values that count as the same (no change, no write): `===` when absent. */
  equal?: (a: unknown, b: unknown) => boolean;
  /** What a change does: the write to the host (DOM element, canvas node, op stream), by handle.
   *  It reads the value it shows itself (values.ts), as it may read others with it (`x` adds its
   *  parent's padding). Called once the value has landed — at once for a write from script, after
   *  the settle for a rule's — and never during a rule's run. */
  put?: (h: Handle) => void;
  /** Other attributes its value decides (padding → its axis totals, which the kernel reads): set
   *  with it — into the template's block for a literal, and on every write or landing after. */
  alsoSets?: (v: unknown) => Record<string, unknown>;
  /** Computed, never stored (`hovered`, `contentWidth`, `childViews`): its value is this. A
   *  tracked read is its own to make (it subscribes to what it reads). */
  get?: (h: Handle) => unknown;
  /** Held elsewhere (a Dataset's value, in its store): a write or a rule's landing goes here, and
   *  `get` reads it back. */
  set?: (h: Handle, v: unknown) => void;
  /** Where a program's assignment goes in a view that names an exit animation (Template.goes): its
   *  `visible` is given to `$wantVisible`, where its formula and its States' overrides are too. */
  wish?: string;
  /** A default computed from the instance itself while nothing sets it (View's `centerY`: half
   *  its height). Read live; a rule or a write replaces it. */
  derive?: (h: Handle) => unknown;
  /** Declared with a `{ }` default: the formula is its value, and `def` only the block's empty
   *  one. A read inside that formula that finds nothing above has no default to end on. */
  byFormula?: boolean;
  /** Read only for programs: the runtime writes it (a measured size, `hovered`). */
  readOnly?: boolean;
  /** Fixed for the instance's life: written where it is declared or created (createView's
   *  props), never by script afterwards — the message says why (a view's accessibilityRole). */
  fixed?: string;
  /** Inherited down the tree when not set (`textColor`, `fontSize`): read from the nearest
   *  ancestor that sets it (provide.ts). */
  provided?: boolean;
}

export interface SlotLayout {
  /** Slot offset of each block attribute (numbers and booleans) in the view's block. */
  index: Readonly<Record<string, number | undefined>>;
  names: readonly string[];
  kinds: readonly ("n" | "b")[];
  nullable: readonly boolean[];
  /** A fresh instance's block, as its class leaves it (a template copies and overwrites it). */
  defaults: Float64Array;
  defaultNulls: Uint8Array;
}

export type Family = "view" | "node" | "data" | "layout" | "animator" | "state";

export interface ClassDesc {
  name: string;
  base: ClassDesc | null;
  family: Family;
  /** Every attribute, its own and its bases' (a subclass's spec of the same name replaces the
   *  base's, keeping the base's slot). */
  attrs: Readonly<Record<string, AttrSpec>>;
  slots: SlotLayout;
  /** What script and Declare code may call on an instance: each takes the handle first. */
  methods: Readonly<Record<string, (h: Handle, ...args: never[]) => unknown>>;
  /** Rules every instance runs (a measured text size, a content extent): installed by build.ts
   *  as the instance is made, in this order, base classes first. */
  rules: readonly ((h: Handle) => void)[];
  /** A Declare class: its declaration's name in the program (null for a built-in). */
  declared: boolean;
  /** A class whose instances hold state of their own beyond attributes (a Dataset's store): made
   *  as the instance is built, from its template. */
  make: ((h: Handle, t: Template) => void) | null;
  /** The attributes its rules may compute (Text: its size): each instance holds a cell for them. */
  ruleAttrs: readonly string[];
  /** A member's: the view it is a member of was shown (a field's native element can be made). */
  shown: ((h: Handle) => void) | null;
  /** What its instances answer to by symbol (a Font to the text machinery: font-value.ts), each a
   *  getter by handle. */
  symbols: readonly (readonly [symbol, (h: Handle) => unknown])[];
  /** Its views need a full surface of the renderer's (a picture, a flow, a player, an island's box),
   *  not a bare element: its own word, or a base's. */
  fullSurface: boolean;
}

export interface ClassDef {
  family?: Family;
  make?: (h: Handle, t: Template) => void;
  attrs?: Record<string, AttrSpec>;
  methods?: Record<string, (h: Handle, ...args: never[]) => unknown>;
  rules?: ((h: Handle) => void)[];
  /** Its rules REPLACE its base's rather than adding to them (App's size follows its host, not its
   *  children as View's does). */
  replacesRules?: boolean;
  /** The attributes its rules may compute (an instance holds a cell for each: template.ts). */
  ruleAttrs?: readonly string[];
  /** A member's: the view it is a member of was shown. */
  shown?: (h: Handle) => void;
  /** What its instances answer to by symbol, each a getter by handle. */
  symbols?: readonly (readonly [symbol, (h: Handle) => unknown])[];
  /** Its views need a full surface (ClassDesc.fullSurface). */
  fullSurface?: boolean;
}

/** THE KERNEL'S VIEW FIELDS: the attributes the kernel reads at fixed offsets in every view's block
 *  (its native layouts, extents and visibility). Every view's block starts with the FIXED ones, in
 *  this order; the EXTENSION ones are at fixed offsets in a block of their own (engine/values.ts).
 *  classes/view.ts sets them. */
let VIEW_FIXED: readonly string[] = [];
let VIEW_EXT: readonly string[] = [];
export const VIEW_EXT_INDEX: Record<string, number> = Object.create(null);
export function setViewFixed(names: readonly string[], ext: readonly string[]): void {
  VIEW_FIXED = names; VIEW_EXT = ext;
  ext.forEach((n, i) => { VIEW_EXT_INDEX[n] = i; });
}
export function viewFixed(): readonly string[] { return VIEW_FIXED; }
export function viewExt(): readonly string[] { return VIEW_EXT; }

const BUILT_IN = new Map<string, ClassDesc>();

/** A built-in class: its attributes, methods and rules on top of `base`'s. */
export function defineClass(name: string, base: ClassDesc | null, def: ClassDef): ClassDesc {
  const d = derive(name, base, def, false);
  BUILT_IN.set(name, d);
  return d;
}

/** The built-in class of that name, if there is one. */
export function builtIn(name: string): ClassDesc | undefined { return BUILT_IN.get(name); }
/** Every built-in class's name (engine/all-classes.ts defines them). */
export function builtInNames(): string[] { return [...BUILT_IN.keys()]; }

/** A Declare class's description: its base's, plus its declared attributes and methods. */
export function describeDeclared(name: string, base: ClassDesc, def: ClassDef): ClassDesc {
  return derive(name, base, def, true);
}

function kindOf(spec: AttrSpec): SlotKind {
  if (spec.kind !== undefined) return spec.kind;
  if (spec.get !== undefined) return "value";
  if (typeof spec.def === "boolean") return "boolean";
  if (typeof spec.def === "number" || (spec.def === null && spec.nullable === true)) return "number";
  return "value";
}

function derive(name: string, base: ClassDesc | null, def: ClassDef, declared: boolean): ClassDesc {
  const attrs: Record<string, AttrSpec> = Object.assign(Object.create(null), base?.attrs);
  // the base's block first, as laid out; then each new block attribute in declaration order
  const index: Record<string, number | undefined> = Object.assign(Object.create(null), base?.slots.index);
  const names = [...(base?.slots.names ?? [])];
  const kinds = [...(base?.slots.kinds ?? [])];
  const nullable = [...(base?.slots.nullable ?? [])];
  for (const [attr, spec] of Object.entries(def.attrs ?? {})) {
    attrs[attr] = spec;
    const kind = kindOf(spec);
    if (kind === "value") { index[attr] = undefined; continue; }   // (redeclared as a value: off the block)
    if (index[attr] !== undefined) { nullable[index[attr]!] = spec.nullable === true; continue; }   // keeps its slot
    index[attr] = names.length;
    names.push(attr);
    kinds.push(kind === "boolean" ? "b" : "n");
    nullable.push(spec.nullable === true);
  }
  const defaults = new Float64Array(names.length), defaultNulls = new Uint8Array(names.length);
  names.forEach((attr, i) => {
    const v = attrs[attr].def;
    if (v === null || v === undefined) defaultNulls[i] = nullable[i] ? 1 : 0;
    else defaults[i] = kinds[i] === "b" ? (v ? 1 : 0) : (v as number);
  });
  return {
    name, base, family: def.family ?? base?.family ?? "node", declared,
    attrs,
    slots: { index, names, kinds, nullable, defaults, defaultNulls },
    methods: Object.assign(Object.create(null), base?.methods, def.methods),
    rules: def.replacesRules === true ? [...(def.rules ?? [])] : [...(base?.rules ?? []), ...(def.rules ?? [])],
    make: def.make ?? base?.make ?? null,
    ruleAttrs: [...(base?.ruleAttrs ?? []), ...(def.ruleAttrs ?? [])],
    shown: def.shown ?? base?.shown ?? null,
    symbols: [...(base?.symbols ?? []), ...(def.symbols ?? [])],
    fullSurface: def.fullSurface ?? base?.fullSurface ?? false,
  };
}

/** Is `d` the class named `name`, or one descending from it? */
export function descends(d: ClassDesc | null, name: string): boolean {
  for (let c = d; c !== null; c = c.base) if (c.name === name) return true;
  return false;
}
