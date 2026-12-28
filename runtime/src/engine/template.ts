// engine/template — what one use site of a class makes, shared by every instance made there.
//
// A template is a class description (describe.ts) plus everything the class bodies and the use
// site write: the block's initial values, the values that are not numbers, the attributes bound
// by a rule (`{ }` bodies, `:` paths, percentages), the methods and handlers, the children and
// members it builds, and — for a list — the row template and the path its rows come from.
//
// Templates are made once per use site, at load (from the program's elements, which the compiler
// has already lowered: literals arrive as values). Every instance made there copies `init` into
// its block and binds `rules` (rules.ts), so ten thousand rows share one template.
//
// SOURCES. A use site's attributes come from its class's bodies, base first, then the use site
// itself: a later source replaces an earlier one's attribute. A class body's rules bind in the
// class's own scope (`classroot` is the instance); the use site's bind outward (`classroot` is
// the instance whose body the use site is written in).

import type { Element } from "../parser.js";
import type { PathSeg } from "../path-plan.js";
import type { Pos } from "../errors.js";
import type { AttrType } from "../value.js";
import type { ClassDesc, SlotLayout } from "./describe.js";

/** A compiled `{ }` body or method: called with `this` as the view's script-facing object. */
export type Body = (this: unknown, parent: unknown, classroot: unknown, ...args: unknown[]) => unknown;

/** An attribute something other than a literal decides. `outer`: written at the use site (its
 *  body binds outward) rather than in a class body (binds in the class's scope). `yielding`: a
 *  class's own geometry — a default a parent's layout may take over, as a literal is. */
export type RuleSpec =
  | { kind: "body"; attr: string; fn: Body; outer: boolean; yielding: boolean; pos: Pos; fromParent?: true; branches?: true; src?: string; deps?: readonly string[]; readsContents?: true; contentSize?: true }
  /** `name = :field` — a field of the record this instance shows, converted to the slot's type */
  | { kind: "path"; attr: string; path: string; plan?: readonly PathSeg[]; type: AttrType | null; pos: Pos }
  /** `width = 50%` — a share of the parent's size along the attribute's axis */
  | { kind: "percent"; attr: string; percent: number; yielding: boolean; pos: Pos }
  /** `x = center` — a place in the parent along the attribute's axis */
  | { kind: "align"; attr: string; align: string; yielding: boolean; pos: Pos }
  /** a declared attribute's `{ }` default: stands only where nothing set or bound the slot */
  | { kind: "default"; attr: string; fn: Body; outer: boolean; pos: Pos; src?: string; deps?: readonly string[]; branches?: true; readsContents?: true; contentSize?: true };

/** A value this instance provides to everything below it (`textColor = white`). */
export interface ProvisionSpec { name: string; value?: unknown; fn?: Body; outer: boolean }

/** A method or handler, from whichever source wrote it last. */
/** A method or handler: its compiled body, and — when its source says `super` — what was
 *  installed before that source (its `$base`: the earlier sources' methods by name; beneath them,
 *  the runtime class's own). */
export interface MethodSpec { fn: Body; outer: boolean; name: string; base: ReadonlyMap<string, MethodSpec> | null }

/** A child or member this template builds: one instance, or — `rows` — one per record of a list
 *  (`Row [ datapath = :items[] ]`), each from `t`. */
export interface ChildSpec {
  name: string | null;
  /** Its template (lowered the first time it is read: lower.ts Child). */
  readonly t: Template;
  /** Its class's family, known without lowering it. */
  readonly family: ClassDesc["family"];
  /** Written at the use site (named in the enclosing scope) rather than in a class body (named in
   *  the instance's own). */
  outer: boolean;
  rows?: RowsSpec;
  /** `classFor = { … }` on one child (not a list's rows): the class it is built as, read by a rule on
   *  its parent; when the answer changes it is built again as the new class. */
  oneOf?: { classFor: Body; variant: (cls: string) => Template };
  /** A State's place among its view's children: the children it builds while applied go here (the
   *  State's template, whose `children` they are). Built empty. */
  stateSlot?: Template;
  /** A view a later source wrote, moved into a class's default placement: its scope is its own
   *  source's — a use site's (`site`: the scope the instance was used in) or a class body's (`body`:
   *  the instance) — not the placement child's. */
  placed?: "site" | "body";
}

/** One override a State makes on its view while applied (`width = 400`, `fill = { … }`): a literal,
 *  a body (run as the view's, its classroot the scope the override was written in), or a
 *  percentage or alignment, as the same attribute written on the view would be. */
export type OverrideSpec =
  | { attr: string; kind: "value"; value: unknown }
  | Extract<RuleSpec, { kind: "body" | "percent" | "align" }>;

/** What a State of `t`'s overrides, as `t`'s views take it: on a view that names an exit animation
 *  (`goes`), its `visible` is given to `$wantVisible`. (A class's State is one template for every use
 *  of the class, so the State is left as it is.) */
export function overridesOn(t: Template, state: Template): readonly OverrideSpec[] {
  if (t.goes !== true || !state.overrides.some((o) => o.attr === "visible")) return state.overrides;
  let mine = GOING.get(state);
  if (mine === undefined) GOING.set(state, (mine = state.overrides.map((o) => (o.attr === "visible" ? { ...o, attr: "$wantVisible" } : o))));
  return mine;
}
const GOING = new WeakMap<Template, readonly OverrideSpec[]>();

/** A replicated child: where its records are, how one is told from another, whether only the
 *  rows near the screen are built. */
export interface RowsSpec {
  /** The list's path below the parent's records (`items` for `:items[]`). */
  path: string;
  plan?: readonly PathSeg[];
  /** `identityKey = :id`: rows follow records by this field rather than by object identity. */
  keyPath: string | null;
  /** `identityKey = { … }`: the identity read from each record by an expression of its fields. */
  keyFn?: Body;
  /** `virtualize`: a literal, or a body the list re-reads (its `this` is the list's view). */
  virtualize: boolean | { fn: Body };
  /** `classFor = { … }`: the class each record is built as — the body answers a class (its name),
   *  read with `this` a stand-in on the record (it reads `:fields`); an empty answer is the element's
   *  own. Absent: every record is the element's class. */
  classFor?: Body;
  /** The row template for a class `classFor` named (lowered from the same element, on first use). */
  variant?: (cls: string) => Template;
}

export interface Template {
  tag: string;
  cls: ClassDesc;
  /** The element this template was lowered from (its use site) — a build's lowering has it; a
   *  pre-lowered template (engine/lowered.ts) does not carry it. */
  el?: Element;
  /** where it was written, and the name it was given there (for messages) */
  pos: Pos;
  name: string | null;
  /** its `{ … }` JSON body, as written (a Dataset's data) */
  raw?: { src: string; pos: Pos };
  /** a SimpleLayout with nothing of its own (no methods, declarations or members): the kernel's stack */
  plainLayout: boolean;
  /** THE BLOCK of every instance made here (compact): the kernel's view fields, then only what can
   *  differ from instance to instance — the attributes a rule computes (the template's or its class's),
   *  the ones the runtime writes (a fact, an animated attribute), a layout's settings. */
  slots: SlotLayout;
  /** A new instance's block: its class defaults with every literal this site writes laid in. */
  init: Float64Array;
  initNulls: Uint8Array;
  /** The block attributes left out of the block: the same in every instance, held here (an instance
   *  that script writes one of holds its own value: values.ts). */
  consts: Record<string, unknown>;
  /** A view's EXTENSION (engine/values.ts): the kernel's transform, scroll and visibility fields,
   *  outside its block. `own`: each instance has a block of its own for them (the template rules,
   *  animates, overrides or scrolls one); else they share `shared` (allocated with the first
   *  instance, -1 until then) until an instance writes one. Null: not a view. */
  /** Its `keyBindings` tables, one per source that wrote one: the use site's first, then each class
   *  body's from the leaf down; `outer`: written at the use site (its classroot the scope's). */
  keyLayers: { fn: Body; outer: boolean }[] | null;
  ext: { own: boolean; init: Float64Array; initNulls: Uint8Array; kinds: ("n" | "b")[]; nullable: boolean[]; shared: number } | null;
  /** Literal values that are not numbers, by attribute. */
  values: Record<string, unknown>;
  rules: RuleSpec[];
  provisions: ProvisionSpec[];
  methods: Map<string, MethodSpec>;
  handlers: Map<string, MethodSpec>;
  children: ChildSpec[];
  members: ChildSpec[];
  /** This instance's own records (`datapath = { … }` or `datapath = :field`), or null to share
   *  its parent's. */
  datapath: { fn: Body; outer: boolean } | { path: string; plan?: readonly unknown[] } | null;
  /** Its layout (`layout: SimpleLayout [ … ]`): the layout member's template, and whether it is
   *  written at the use site (its bodies bind outward). */
  layout: { t: Template; outer: boolean } | null;
  /** The instances written in place that fill a class-typed attribute of its own (`layout:
   *  SimpleLayout [ … ]`, `theme: Paper [ … ]`): each the attribute's name, the instance's template,
   *  and whether it was written outward. `layout` above is the one among them whose class is a
   *  layout, kept for the layout pass. */
  filled: { name: string; t: Template; outer: boolean }[];
  /** The names written in its own brackets — its class bodies' and its use site's, each one level
   *  down — wherever a placement put the element (`defaultPlacement`): its members, as the language
   *  reaches them (declare.md §3, each bracket steps one level). */
  ownNames: readonly string[];
  /** The navigable target the compiler found in an activation handler's `openURL(to)` (parser.ts
   *  LinkTarget: capabilities.md §6) — for the static extractor; no Declare source names it. */
  navLink?: import("../parser.js").LinkTarget;
  /** Every attribute its sources write (a literal, a rule, a path): what its class asks to tell an
   *  attribute set to its default from one left alone (a Text measures only a size nobody set). */
  written: ReadonlySet<string>;
  /** A view that names an exit animation: what its `visible` is given is its wish to be shown
   *  (`$wantVisible`), and `visible` follows it once it has gone (classes/view.ts bindGoing). */
  goes?: true;
  /** What its use site writes itself (a class body's values are the class's defaults: a layout
   *  places a child its class body positions; the use site's own position is the program's word). */
  atSite: ReadonlySet<string>;
  /** A State's overrides of its view (empty for any other class). */
  overrides: OverrideSpec[];
  /** The attributes something decides instance by instance: a rule of the template's or its class's,
   *  an animator of its own, a State's override — and, from the first time an instance is given a
   *  value of one, an attribute instances are given values of (values.ts landOwn). Each instance's
   *  value has a cell of its own from the first read (values.ts read); any other value held outside
   *  the table is the template's until the instance is given one, and is read through the template's
   *  one cell for it. */
  perInstance: Set<string>;
  /** Where each attribute of an instance is read from, by name: worked out on the first read of the
   *  name on any instance made here, and the same for all of them (values.ts planOf). */
  reads: Record<string, ReadPlan | undefined>;
}

/** WHERE AN ATTRIBUTE IS READ FROM, for every instance of one template (values.ts): a slot of its
 *  block or of a view's extension (`at`), a value its class computes (`get`), a constant of the
 *  template's, or a value held outside the table — the instance's own if it has one, else the
 *  template's literal (`literal`, `v`), else what its region provides, its class derives, or its
 *  class's default (`v`). Facts of the template and its class, which do not change once it is lowered. */
export interface ReadPlan {
  where: 0 | 1 | 2 | 3 | 4;   // READ_SLOT, READ_EXT, READ_CONST, READ_GET, READ_SIDE (values.ts)
  at: number;
  nullable: boolean;
  bool: boolean;
  /** the template's constant or literal, else the class's default */
  v: unknown;
  literal: boolean;
  provided: boolean;
  get: ((h: number) => unknown) | undefined;
  derive: ((h: number) => unknown) | undefined;
  /** a record slot (describe.ts AttrSpec.record) */
  record: boolean;
  /** each instance's value has a cell of its own from the first read (Template.perInstance) */
  own: boolean;
  /** the template's one cell for the attribute, made on the first tracked read (-1: none yet) */
  cell: number;
}

/** The names a State's children carry, program-wide: a name that comes and goes as its State is
 *  applied and removed, so reading it subscribes (objects.ts). */
export const STATE_CHILD_NAMES = new Set<string>();

/** Every attribute a view of `t` can ever be given by its program, beyond its class's default: what
 *  its sources write (a literal, a rule, a path — `written`), what a State of its own overrides while
 *  applied, and what an animator of its own drives. One answer per template, worked out on the first
 *  ask (its States are lowered by then). A script's write at run time is the instance's own, asked
 *  of the instance (values.ts side values, wrote.ts wroteByScript). */
const MAY = new WeakMap<Template, ReadonlySet<string>>();
export function maySet(t: Template, attr: string): boolean {
  let s = MAY.get(t);
  if (s === undefined) {
    const all = new Set<string>(t.written);
    for (const c of [...t.children, ...t.members]) {
      if (c.family === "state") for (const o of c.t.overrides) all.add(o.attr);
      if (c.family === "animator" && typeof c.t.values.attribute === "string") all.add(c.t.values.attribute);
    }
    MAY.set(t, (s = all));
  }
  return s.has(attr);
}
