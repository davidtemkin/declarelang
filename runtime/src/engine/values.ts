// engine/values — an instance's attribute values, read and written by handle.
//
// A block attribute (a number or boolean) is a kernel cell: `base[h] + slot`. Its value is the
// kernel's table (`table[cell]`, with the null flag beside it for a nullable number). Any other
// attribute is the store's side value (store.ts), or — while nothing has set it — its class's
// default, or its `derive` (View's `centerY`: half its height), or its `get` (computed, never
// stored).
//
// READS: `value` reads without subscribing (a handler, a host write); `read` subscribes the rule
// that is running, as a `{ }` body's read does (a side value subscribes through its cell, made
// on first tracked read: `sideCell`).
//
// WRITES: `write` is a write from script or the runtime. It stores the value, wakes what reads
// it, and runs the attribute's `put` (its host write) at once. A rule's value lands in the kernel
// instead, and its `put` runs from `landed`, which the kernel's push hook calls after the settle.
//
// BLOCKS: each instance's block is taken from the kernel (`addCells`) or from a pool of freed
// blocks of the same size; `CELL_OWNER` maps a cell back to its handle, for `landed`.

import { provideFormulaCheck } from "../data.js";
import { kernel, table, nulls, trackCell, touchCell, isTracking, isSettling, settlePending, roundPending, bumpWrites, noteEffect } from "../reactive.js";
import { tmplOf, base, side, setSideValue, ownCell, disownCell, EXT_MOVED, STACKS, RESTACK, EARLY, forgetIn, parentOf, type Handle } from "./store.js";
import { VIEW_EXT_INDEX, viewExt, type AttrSpec } from "./describe.js";
import type { Template, ReadPlan } from "./template.js";
import { providedAbove, faceDefault } from "./provide.js";
import { runDue, CLASS_RULE_ATTRS } from "./rules.js";
import { METHOD_DEPTH } from "./data.js";
import { toColor } from "../value.js";
import { labelOf } from "./facts.js";
import { shown } from "./host.js";
import { SLOW } from "./slow.js";
import { inDataset, trackedView, unwrapValue } from "../data.js";

// ── blocks ───────────────────────────────────────────────────────────────────────────────────

/** Freed blocks by size, for reuse. */
const POOL = new Map<number, number[]>();
/** The handle whose block holds each cell (-1: none). Grown as the kernel's table grows. */
let CELL_OWNER = new Int32Array(1024).fill(-1);

/** A block of `n` cells for `h`. */
export function takeBlock(h: Handle, n: number): number {
  if (n === 0) return -1;
  const pooled = POOL.get(n);
  const at = pooled !== undefined && pooled.length > 0 ? pooled.pop()! : kernel().addCells(n);
  if (at + n > CELL_OWNER.length) {
    const grown = new Int32Array(Math.max(at + n, CELL_OWNER.length * 2)).fill(-1);
    grown.set(CELL_OWNER);
    CELL_OWNER = grown;
  }
  CELL_OWNER.fill(h, at, at + n);
  return at;
}

/** Give back `h`'s block of `n` cells, cleared, for the next instance of that size. */
export function freeBlock(at: number, n: number): void {
  if (n === 0 || at < 0) return;
  kernel().clearCells(at, n);
  CELL_OWNER.fill(-1, at, at + n);
  let pooled = POOL.get(n);
  if (pooled === undefined) POOL.set(n, (pooled = []));
  pooled.push(at);
}

/** The handle whose block holds `cell`, or -1. */
export function ownerOfCell(cell: number): Handle { return cell < CELL_OWNER.length ? CELL_OWNER[cell] : -1; }

// ── a view's extension ───────────────────────────────────────────────────────────────────────
//
// THE EXTENSION (classes/view.ts EXT_FIELDS): a view's transform, scroll and visibility fields,
// which the kernel reads at fixed offsets but most views never move. They are not in its block:
// its `$xbase` slot names where they are — >= 0 a block of its own, < 0 its template's shared block
// at -(v + 1), which holds the template's values and never changes (the kernel links nothing
// there: declare_kernel.h dk_view_layout.xbase). An instance of a template that moves one has its
// own from the start (lower.ts compactBlock); any other takes its own the first time one is
// written (ownExtension): its parent's layout and extent rules re-link it, and what read the shared
// cells reads again.

const EXT_N = (): number => viewExt().length;
/** What re-links a view whose extension moved: its parent's layout and extent (layout.ts, extent.ts;
 *  the list is store.ts's, which every module loads first). */
export function onExtensionMoved(f: (h: Handle) => void): void { EXT_MOVED.push(f); }

/** Where `h`'s extension is, and whether it is its template's shared one. */
function extOf(h: Handle): { at: number; shared: boolean } {
  const v = table[base[h] + tmplOf[h]!.slots.index.$xbase!];
  return v < 0 ? { at: -v - 1, shared: true } : { at: v, shared: false };
}
/** Does `h` share its template's extension (it holds the template's values there)? */
export const sharesExtension = (h: Handle): boolean => tmplOf[h]!.ext !== null && table[base[h] + tmplOf[h]!.slots.index.$xbase!] < 0;
const xbaseOf = (h: Handle): number => { const v = table[base[h] + tmplOf[h]!.slots.index.$xbase!]; return v < 0 ? -v - 1 : v; };

/** Give a new view of `t` its extension (build.ts make). */
export function placeExtension(h: Handle, t: Template): void {
  const e = t.ext;
  if (e === null) return;
  const slot = base[h] + t.slots.index.$xbase!;
  if (e.own) {
    const at = takeBlock(h, EXT_N());
    table.set(e.init, at); nulls.set(e.initNulls, at);
    table[slot] = at;
    return;
  }
  if (e.shared < 0) {
    const at = takeBlock(-1, EXT_N());   // (no instance's)
    table.set(e.init, at); nulls.set(e.initNulls, at);
    e.shared = at;
    madeFor(t).blocks.push(at);
  }
  table[slot] = -(e.shared + 1);
}
/** `h`'s own extension, from its template's shared one: re-linked, and the shared cells' readers woken. */
function ownExtension(h: Handle): void {
  const t = tmplOf[h]!, shared = xbaseOf(h), n = EXT_N();
  const at = takeBlock(h, n);
  for (let j = 0; j < n; j++) { table[at + j] = table[shared + j]; nulls[at + j] = nulls[shared + j]; }
  table[base[h] + t.slots.index.$xbase!] = at;
  for (const f of EXT_MOVED) f(h);
  for (let j = 0; j < n; j++) touchCell(shared + j);
}
/** `h` holds its own extension from now on (a view whose kernel visibility rule writes there). */
export function ownExtensionNow(h: Handle): void { if (tmplOf[h]?.ext != null && extOf(h).shared) ownExtension(h); }

/** Give back `h`'s own extension (its discard). */
export function freeExtension(h: Handle): void {
  if (tmplOf[h]?.ext == null) return;
  const x = extOf(h);
  if (!x.shared) freeBlock(x.at, EXT_N());
}
/** The attribute `h`'s cell `c` holds: in its block, or its own extension. */
export function attrOfCell(h: Handle, c: number): string | undefined {
  const t = tmplOf[h];
  if (t === undefined) return undefined;
  const i = c - base[h];
  if (i >= 0 && i < t.slots.names.length) return t.slots.names[i];
  if (t.ext === null) return undefined;
  const j = c - xbaseOf(h);
  return j >= 0 && j < EXT_N() ? viewExt()[j] : undefined;
}

// ── reading ──────────────────────────────────────────────────────────────────────────────────

/** `h`'s cell for block attribute `name`, or -1 (not in its block: not a block attribute of its
 *  class, or one its template holds as a constant). */
export function cellOf(h: Handle, name: string): number {
  const t = tmplOf[h]!, i = t.slots.index[name];
  if (i !== undefined) return base[h] + i;
  if (t.ext === null) return -1;
  const j = VIEW_EXT_INDEX[name];
  return j === undefined ? -1 : xbaseOf(h) + j;
}

// ── the values an instance takes from its template ───────────────────────────────────────────
//
// A block attribute the template leaves out of its instances' blocks (template.ts `consts`), and a
// value held outside the table that nothing decides instance by instance, is the template's while
// the instance has none of its own, and a rule reading it subscribes to ONE cell for the whole
// template and that attribute (a Text's font, read by every row's measure, costs no cell per row).
// Script writing it on an instance gives that instance its own value (a side value, with its own
// cell); the template's cell is touched, so a rule that read the template's value reads again and
// finds the instance's. The cell is per attribute: a rule is woken only by a write to an attribute
// it read. (One cell per instance for all such attributes was tried and taken out: a field's first
// selection woke the rule that writes its text to the page, in the middle of a keystroke.)
//
// That first write wakes the attribute's readers on every instance of the template, once: from then
// on the attribute is one instances are given values of, and each instance's readers hold its own
// cell (`landOwn`). A list whose rows are toggled, selected or loaded one by one pays for the whole
// list at the first of them and for one row at each one after.

/** The template's one cell for `name` (kept in its read plan), made when first asked for. */
function constCell(t: Template, name: string, p: ReadPlan): number {
  if (p.cell < 0) {
    // (the plan shortcut off, no plan is kept: the cell is kept apart — engine/slow.ts)
    const kept = UNPLANNED?.get(t)?.get(name);
    p.cell = kept ?? kernel().addCell(0, false);
    if (kept === undefined) {
      const made = madeFor(t);
      made.cells.push(p.cell);
      CONST_OF.set(p.cell, [made.ref, name]);
      if (UNPLANNED !== null) { let m = UNPLANNED.get(t); if (m === undefined) UNPLANNED.set(t, (m = new Map())); m.set(name, p.cell); }
    }
  }
  return p.cell;
}
/** The template's cell for `name`, if it has one yet. */
const constCellIfAny = (t: Template, name: string): number => (UNPLANNED !== null ? UNPLANNED.get(t)?.get(name) : t.reads[name]?.cell) ?? -1;
/** With the plan shortcut off (engine/slow.ts), where each template's cells are kept; else null. */
const UNPLANNED: WeakMap<Template, Map<string, number>> | null = SLOW.has("plan") ? new WeakMap() : null;
/** Each template cell's template and attribute (the tools name a cell by them: bridge.ts). */
const CONST_OF = new Map<number, [WeakRef<Template>, string]>();
/** The template and attribute `cell` stands for, if it is a template's cell. */
export const constCellOf = (cell: number): [Template, string] | undefined => { const c = CONST_OF.get(cell), t = c?.[0].deref(); return t === undefined ? undefined : [t, c![1]]; };
/** What the kernel gave each template (a cell for an attribute its instances share, the block of its
 *  shared extension), returned once the template is collected: a program opened in an island makes its
 *  templates, and they go when it has closed. (No rule reads one by then: a rule belongs to an
 *  instance, and an instance holds its template.) */
interface Made { cells: number[]; blocks: number[] }
const MADE_FOR = new WeakMap<Template, Made & { ref: WeakRef<Template> }>();
const TEMPLATE_GONE = new FinalizationRegistry<Made>((m) => {
  for (const c of m.cells) { CONST_OF.delete(c); kernel().freeCell(c); }
  for (const at of m.blocks) freeBlock(at, EXT_N());
});
function madeFor(t: Template): Made & { ref: WeakRef<Template> } {
  let m = MADE_FOR.get(t);
  if (m === undefined) {
    const held: Made = { cells: [], blocks: [] };
    MADE_FOR.set(t, (m = { ...held, ref: new WeakRef(t) }));
    TEMPLATE_GONE.register(t, held);
  }
  return m;
}
/** Has `h` its own value of `name` (not its template's)? */
const ownsConst = (h: Handle, name: string): boolean => { const s = side[h]; return s !== null && name in s; };
/** Has `h` its own value of side value `name` (not one it inherits, derives or takes from its template)? */
export const ownsSide = ownsConst;
/** Would `value(h, name)` answer from `h` itself (a slot, a constant, a getter, a value landed on it,
 *  a literal, or a non-provided attribute's default) rather than from above? value()'s own cases. */
export function answersItself(h: Handle, name: string): boolean {
  // (a rule of its own not yet run runs first, as value() runs it before answering)
  runDue(h, name);
  const t = tmplOf[h]!, p = t.reads[name] ?? planOf(t, name);
  if (p.where !== READ_SIDE) return true;
  const s = side[h];
  return (s !== null && name in s) || p.literal || !p.provided;
}
/** Subscribe to `h`'s own value of `name` appearing (a reader that passed `h` by): as any read of a
 *  value the view does not hold subscribes — its own cell if it has one, else its template's one
 *  cell, which the first value of its own rings. */
export function trackOwnValue(h: Handle, name: string): void {
  if (!isTracking()) return;
  const t = tmplOf[h]!, p = t.reads[name] ?? planOf(t, name);
  trackCell(p.own || ownsConst(h, name) ? sideCell(h, name) : constCell(t, name, p));
}

/** Does no view of `t` hold the provided `name` itself (no literal, no rule of its own, and no instance
 *  given one so far)? A walk up for `name` passes such a view without asking it, and subscribes once,
 *  however many it passed (`trackGiven`). */
export function passesBy(t: Template, name: string): boolean {
  const p = t.reads[name] ?? planOf(t, name);
  return p.where === READ_SIDE && p.provided && !p.literal && !p.own;
}
/** Per provided name, the cell written as the first instance of a template is given one: a walk that
 *  passed that template's views asks them from then on. */
const GIVEN_CELL = new Map<string, number>();
/** Subscribe to that. */
export function trackGiven(name: string): void {
  if (!isTracking()) return;
  let c = GIVEN_CELL.get(name);
  if (c === undefined) GIVEN_CELL.set(name, (c = kernel().addCell(0, false)));
  trackCell(c);
}

function specOf(h: Handle, name: string): AttrSpec | undefined { return tmplOf[h]!.cls.attrs[name]; }

// ── where an attribute is read from ──────────────────────────────────────────────────────────
//
// A read finds its attribute the same way for every instance of a template: a slot of the block, a
// slot of a view's extension, a value the class computes, a constant of the template's, or a value
// held outside the table. `planOf` works that out once per template and name (template.ts ReadPlan),
// from the template and its class as they were lowered — nothing an instance does changes it — so a
// read is one lookup and a switch, whatever the attribute.

const READ_SLOT = 0, READ_EXT = 1, READ_CONST = 2, READ_GET = 3, READ_SIDE = 4;
function planOf(t: Template, name: string): ReadPlan {
  const spec = t.cls.attrs[name];
  const p: ReadPlan = { where: READ_SIDE, at: -1, nullable: false, bool: false, v: spec?.def, literal: false, provided: spec?.provided === true,
    get: undefined, derive: spec?.derive, record: spec?.record === true, own: t.perInstance.has(name), cell: -1 };
  const i = t.slots.index[name], j = t.ext !== null ? VIEW_EXT_INDEX[name] : undefined;
  if (i !== undefined) { p.where = READ_SLOT; p.at = i; p.nullable = t.slots.nullable[i]; p.bool = t.slots.kinds[i] === "b"; }
  else if (j !== undefined) { p.where = READ_EXT; p.at = j; p.nullable = t.ext!.nullable[j]; p.bool = t.ext!.kinds[j] === "b"; }
  else if (name in t.consts) { p.where = READ_CONST; p.v = t.consts[name]; }
  else if (spec?.get !== undefined) { p.where = READ_GET; p.get = spec.get; }
  else if (name in t.values) { p.literal = true; p.v = t.values[name]; }
  // (the shortcut off: worked out at every read — engine/slow.ts)
  if (UNPLANNED === null) t.reads[name] = p;
  return p;
}

// ── a handler's read after its writes ────────────────────────────────────────────────────────
//
// declare.md §5: while a handler runs, the program's values are current — what it assigned, and
// every formula computed from it — and what the platform works out (a layout's places, a size from
// content, a scroll, the views data has made, focus) is as it was last worked out. So a read made
// while the handler's writes wait for their settle asks rules.ts `pull`: a formula of the program's
// is worked out for the read, on the values as they stand, and nothing lands; anything else is read
// as stored. (Not while a rule runs — its reads are its dependencies — nor in a write's host side.)

/** Not worked out for the read: the stored value is the answer. */
export const NOT_PULLED: unique symbol = Symbol("not pulled");
/** How deep in working out values for a read (a formula that reads another's): a write meanwhile is
 *  a formula writing, refused (`write`). */
export const PULL = { depth: 0 };
type PullHook = (h: Handle, name: string, computed: boolean) => unknown;
// eslint-disable-next-line no-var
var PULL_HOOK: PullHook | null | undefined;
export function providePull(f: PullHook): void { PULL_HOOK = f; }
/** Building a subtree (build.ts: making it, binding and first running its rules — not its `onInit`):
 *  the runtime's reads then are its own, of what it is making, and read as stored. */
export const BUILDING = { depth: 0 };
/** Has a handler written what is not settled yet: outside a settle, one is on its way; in a handler
 *  that runs as one closes (onReady, onChange, a program's afterSettle), its writes wait for the next
 *  round — for it, and for a formula worked out for its read. (The runtime's own steps at the close
 *  read what is stored.) */
export const writesWait = (): boolean => (isSettling() ? (METHOD_DEPTH > 0 || PULL.depth > 0) && roundPending() : settlePending());
/** A read now, in a handler whose writes are not settled yet? */
export const readAfterWrites = (): boolean => PUTTING === 0 && BUILDING.depth === 0 && writesWait() && !isTracking() && PULL_HOOK != null;

/** A program's formula running (rules.ts runRuleNow): what it computes is its value, and a write
 *  meanwhile — from the formula, or a method or script it calls — is refused (`write`), wherever
 *  the formula runs: in a settle, at its first run, or worked out for a handler's read. */
export const FORMULA = { depth: 0 };
/** Something other than an attribute write — a data write, a view made or taken down — asked for
 *  while a program's formula runs (or one is worked out for a handler's read): refused, and said
 *  once per kind (true: refused). The compiler refuses what it can see (dep-extract.ts noteEffects);
 *  this is what it cannot, script among it. */
const REFUSED_IN_FORMULA = new Set<string>();
export function formulaRefuses(what: string): boolean {
  if (FORMULA.depth === 0 && PULL.depth === 0) return false;
  if (!REFUSED_IN_FORMULA.has(what)) {
    REFUSED_IN_FORMULA.add(what);
    console.error(`[Declare] ${what} was asked for while a formula ran. A formula computes a value and changes nothing; it is not done. Do it in a handler.`);
  }
  return true;
}
provideFormulaCheck(formulaRefuses);
/** A write while a formula ran. Refused, and said once. */
const WROTE_IN_PULL = new Set<string>();
function refuseInPull(h: Handle, name: string): void {
  const k = `${tmplOf[h]!.cls.name}.${name}`;
  if (WROTE_IN_PULL.has(k)) return;
  WROTE_IN_PULL.add(k);
  console.error(`[Declare] ${k} was assigned while a formula ran. A formula computes a value and changes nothing; the assignment is dropped. Assign it in a handler.`);
}

/** Does a rule of `t`'s compute `name` (one of its own, or its class's)? */
const COMPUTED = new WeakMap<Template, Set<string>>();
function computedHere(t: Template, name: string): boolean {
  let s = COMPUTED.get(t);
  if (s === undefined) COMPUTED.set(t, (s = new Set([...t.rules.map((r) => r.attr), ...t.cls.ruleAttrs])));
  return s.has(name) || (CLASS_RULE_ATTRS.get(t)?.has(name) ?? false);
}

/** `h`'s value of `name`, without subscribing. */
/** A reader for `name` on `t`'s instances when the table holds it — a slot of its block, or of a
 *  view's extension — made once per template: `read(h, name)` with the slot already found (an
 *  object's attribute getter, read wherever script and the tools read a view — a hit walk reads a
 *  dozen a view). Null: `read` itself answers (a computed value, a record, a side value). */
export function slotReader(t: Template, name: string): ((h: Handle) => unknown) | null {
  const spec = t.cls.attrs[name];
  if (spec === undefined || spec.get !== undefined || spec.record === true) return null;
  const i = t.slots.index[name];
  const finish = (h: Handle, c: number, nullable: boolean, bool: boolean): unknown => {
    runDue(h, name);
    // (a handler's read after its writes, as value())
    if (readAfterWrites()) { const v = PULL_HOOK!(h, name, computedHere(t, name)); if (v !== NOT_PULLED) return v; }
    if (nullable && nulls[c] === 1) return null;
    return bool ? table[c] !== 0 : table[c];
  };
  if (i !== undefined) {
    const nullable = t.slots.nullable[i], bool = t.slots.kinds[i] === "b";
    return (h) => { const c = base[h] + i; if (isTracking()) trackCell(c); return finish(h, c, nullable, bool); };
  }
  const j = t.ext !== null ? VIEW_EXT_INDEX[name] : undefined;
  if (j === undefined) return null;
  const nullable = t.ext!.nullable[j], bool = t.ext!.kinds[j] === "b";
  // (the extension's cell: the instance's own, or its template's shared one — xbaseOf follows it)
  return (h) => { const c = xbaseOf(h) + j; if (isTracking()) trackCell(c); return finish(h, c, nullable, bool); };
}


/** `h`'s `name` as the table holds it, for a reader that runs once the settle is done (every rule has
 *  run: nothing is due, nothing to settle first) and asks often — a walk over many views (the scroll
 *  anchor's pick, on every scroll event). A value the table does not hold is `value`'s answer. */
export function settledValue(h: Handle, name: string): unknown {
  const t = tmplOf[h]!, i = t.slots.index[name];
  if (i !== undefined) {
    const c = base[h] + i;
    if (t.slots.nullable[i] && nulls[c] === 1) return null;
    return t.slots.kinds[i] === "b" ? table[c] !== 0 : table[c];
  }
  if (t.ext !== null) {
    const j = VIEW_EXT_INDEX[name];
    if (j !== undefined) {
      const c = xbaseOf(h) + j;
      if (t.ext.nullable[j] && nulls[c] === 1) return null;
      return t.ext.kinds[j] === "b" ? table[c] !== 0 : table[c];
    }
  }
  return value(h, name, false);
}

export function value(h: Handle, name: string, settleFirst = true): unknown {
  runDue(h, name);
  const t = tmplOf[h]!;
  // a handler's read after its writes (above): a formula of the program's worked out for the read.
  // (Not a write's own look at what is there: `settleFirst` false.)
  if (settleFirst && readAfterWrites()) { const v = PULL_HOOK!(h, name, computedHere(t, name)); if (v !== NOT_PULLED) return v; }
  const p = t.reads[name] ?? planOf(t, name);
  switch (p.where) {
    case READ_SLOT: { const c = base[h] + p.at; return p.nullable && nulls[c] === 1 ? null : p.bool ? table[c] !== 0 : table[c]; }
    case READ_EXT: { const c = xbaseOf(h) + p.at; return p.nullable && nulls[c] === 1 ? null : p.bool ? table[c] !== 0 : table[c]; }
    case READ_CONST: { const s = side[h]; return s !== null && name in s ? s[name] : p.v; }
    case READ_GET: return p.get!(h);
  }
  const s = side[h];
  if (s !== null && name in s) return s[name];
  if (p.literal) return p.v;
  // inherited from the nearest provider above, while the instance sets nothing itself
  if (p.provided) {
    // (with nothing above providing it, its default: computed from the instance where the class says
    // how — the text face's, from the theme in force — as an attribute's `derive` is)
    if (p.derive === undefined) return providedAbove(h, name, p.v);
    const v = providedAbove(h, name, NOT_PROVIDED);
    return v !== NOT_PROVIDED ? v : defaultOf(h, name);
  }
  return p.derive !== undefined ? p.derive(h) : p.v;
}

const NOT_PROVIDED: unique symbol = Symbol("not provided");

/** The default instances views hold for class-typed attributes they set themselves (build.ts: an
 *  instance written in place beside the view's own setting of that attribute is its default, not
 *  its value). */
const DEFAULT_FILLS = new Map<Handle, Record<string, unknown>>();
forgetIn(DEFAULT_FILLS);
export function recordDefaultFill(h: Handle, name: string, v: unknown): void {
  let r = DEFAULT_FILLS.get(h);
  if (r === undefined) DEFAULT_FILLS.set(h, (r = {}));
  r[name] = v;
}

/** `name`'s default at `h`, the value the walk ends on when nothing above answers: the default
 *  instance `h` holds for it, else its class's (the attribute's derive, else its declared default).
 *  A reader whose class does not declare the name (a layout reading `@direction`) takes the
 *  default of the nearest view above it whose class does. A View provides the text face without
 *  declaring it, so for a face name nothing declares, the default is what a run of text there
 *  would take (faceDefault); any other name has none: undefined, as before. */
export function defaultOf(h: Handle, name: string): unknown {
  const fill = DEFAULT_FILLS.size > 0 ? DEFAULT_FILLS.get(h)?.[name] : undefined;
  if (fill !== undefined) return fill;
  const t = tmplOf[h]!;
  if (t.cls.attrs[name] === undefined) {
    for (let x = parentOf[h]; x >= 0 && tmplOf[x] !== undefined; x = parentOf[x]) if (tmplOf[x]!.cls.attrs[name] !== undefined) return defaultOf(x, name);
    return faceDefault(h, name);
  }
  // (`density: number = { @density ?? 2 }`: with nothing above, the read is undefined, so `??` answers)
  if (t.cls.attrs[name]!.byFormula === true) return undefined;
  const p = t.reads[name] ?? planOf(t, name);
  return p.derive !== undefined ? (p.derive(h) ?? p.v) : p.v;
}

/** `name` read from above `h` (`@name` in its own definition): the nearest provider above, else
 *  `h`'s default. */
export function aboveOrDefault(h: Handle, name: string): unknown {
  const v = providedAbove(h, name, NOT_PROVIDED);
  return v !== NOT_PROVIDED ? v : defaultOf(h, name);
}

/** `h`'s value of `name` as a number (`dflt` when it is not one). */
export function num(h: Handle, name: string, dflt = 0): number {
  const v = value(h, name);
  return typeof v === "number" ? v : dflt;
}

/** `h`'s value of `name`, subscribing the running rule to it. */
export function read(h: Handle, name: string): unknown {
  if (isTracking()) {
    const t = tmplOf[h]!, p = t.reads[name] ?? planOf(t, name);
    if (p.where === READ_SLOT) trackCell(base[h] + p.at);
    else if (p.where === READ_EXT) trackCell(xbaseOf(h) + p.at);
    else if (p.where !== READ_GET) {
      // (a computed value subscribes itself. Any other is held outside the table: one a rule
      // decides for each instance has its own cell from the first read, so that rule's landing wakes
      // its readers alone; one the instance holds itself has its own; else the template's one cell)
      trackCell(p.own || ownsConst(h, name) ? sideCell(h, name) : constCell(t, name, p));
    }
    // (a record slot: a record a dataset holds reads as its tracked view — its edits wake this reader)
    if (p.record) { const v = value(h, name); return inDataset(v) ? trackedView(v) : v; }
  }
  return value(h, name);
}

/** The cells a tracked read of `h`'s `name` subscribes to: its block cell, or — for a value the
 *  template holds (a fact the runtime writes, until it is written) — the template's cell and the
 *  instance's own. (A rule that read it may have subscribed to either.) */
export function readCellsOf(h: Handle, name: string): number[] {
  const c = cellOf(h, name);
  if (c >= 0) return [c];
  if (tmplOf[h]?.cls.attrs[name]?.get !== undefined) return [];
  // (the template's cell only if a read has made it: a plan's cell is made by its first read)
  const cc = constCellIfAny(tmplOf[h]!, name);
  return cc >= 0 ? [cc, sideCell(h, name)] : [sideCell(h, name)];
}

/** The cell a side value is watched by: made on its first tracked read, written (`touchCell`)
 *  whenever the value changes. One map per attribute name, by handle (a map per handle would cost
 *  each instance a table); HAS_SIDE_CELL marks the handles that have any, for their discard. */
const SIDE_CELLS = new Map<string, Map<Handle, number>>();
const HAS_SIDE_CELL: (true | undefined)[] = [];
function sideCell(h: Handle, name: string): number {
  let m = SIDE_CELLS.get(name);
  if (m === undefined) SIDE_CELLS.set(name, (m = new Map()));
  let c = m.get(h);
  if (c === undefined) {
    m.set(h, (c = ownCell(kernel().addCell(0, false), h, name))); HAS_SIDE_CELL[h] = true;
    // (its writer, when a rule computes the value: the kernel's pull runs that rule before a reader)
    const w = SIDE_WRITER?.(h, name) ?? -1;
    if (w >= 0) kernel().setWriter(c, w);
  }
  return c;
}
/** rules.ts: the rule computing `h`'s `name`, or -1. */
// eslint-disable-next-line no-var
var SIDE_WRITER: ((h: Handle, name: string) => number) | undefined;
export function provideSideWriter(f: (h: Handle, name: string) => number): void { SIDE_WRITER = f; }
/** A rule now computes `h`'s side value `name`: its cell, if it has one yet, names it as its writer. */
export function sideWriterIs(h: Handle, name: string, rule: number): void {
  const c = SIDE_CELLS.get(name)?.get(h);
  if (c !== undefined) kernel().setWriter(c, rule);
}

/** `h`'s own value of side value `name`, stored, and its readers woken: its own cell's — and, its
 *  first, the template's (what read the template's value reads again, and finds `h`'s). */
/** A tool recording writes (the wake trace): each value held outside the table, as it changes —
 *  set by the bridge while a trace records, null otherwise. */
/** A scroller's offset moved (no view's reach changed — a scroller's reach is its frame — but the hit
 *  walk's answer may have: interaction.ts geometryMoved, given by facts.ts, which wires the walk). */
// (hoisted: facts.ts, in the import cycle, provides it while this module is still loading)
// eslint-disable-next-line no-var
var GEOMETRY_MARK: (() => void) | null | undefined;
export function provideGeometryMark(f: () => void): void { GEOMETRY_MARK = f; }
let WRITE_NOTER: ((h: Handle, name: string, from: unknown, to: unknown) => void) | null = null;
export function setWriteNoter(f: typeof WRITE_NOTER): void { WRITE_NOTER = f; }

/** `h` holds its own value of side value `name` no longer (a State's override lifted from a provided
 *  attribute the view had never been given): it reads as it did before — from above, else its
 *  default — and its readers are woken. */
export function dropOwn(h: Handle, name: string): void {
  if (PULL.depth > 0) { refuseInPull(h, name); return; }
  const s = side[h];
  if (s === null || !(name in s)) return;
  bumpWrites();
  noteEffect();
  if (WRITE_NOTER !== null) WRITE_NOTER(h, name, s[name], undefined);
  delete s[name];
  const k = SIDE_CELLS.get(name)?.get(h);
  if (k !== undefined) touchCell(k);
  // (what it holds now is what it inherits, and its surface is told, as of any value)
  const put = specOf(h, name)?.put;
  if (put !== undefined) { PUTTING++; try { put(h); } finally { PUTTING--; } }
}

export function landOwn(h: Handle, name: string, v: unknown): void {
  if (PULL.depth > 0) { refuseInPull(h, name); return; }
  bumpWrites();
  // (a value held outside the table changed: a change, as a cell's write counts one — a Text's
  // style, which no rule reads but its host write, counted "0 changed" in a profile without it)
  noteEffect();
  const first = !ownsConst(h, name);
  if (WRITE_NOTER !== null) WRITE_NOTER(h, name, value(h, name, false), v);
  setSideValue(h, name, v);
  const k = SIDE_CELLS.get(name)?.get(h);
  if (k !== undefined) touchCell(k);
  if (first) {
    // (its first own value: what read the template's value reads again, and finds `h`'s)
    const t = tmplOf[h]!, cc = constCellIfAny(t, name);
    if (cc >= 0) touchCell(cc);
    // AN ATTRIBUTE INSTANCES ARE GIVEN VALUES OF: from the first one, each instance's value has its
    // own cell from its first read, as one a rule decides has (template.ts perInstance) — so the
    // next instance's first value wakes that instance's readers, not every instance's. (Which cell a
    // reader takes is a matter of cost: a write touches both, whichever its readers hold.)
    if (!t.perInstance.has(name)) { t.perInstance.add(name); const p = t.reads[name]; if (p !== undefined) p.own = true; const g = GIVEN_CELL.get(name); if (g !== undefined) touchCell(g); }
  }
}


// ── writing ──────────────────────────────────────────────────────────────────────────────────

const same = (spec: AttrSpec | undefined, a: unknown, b: unknown): boolean => (spec?.equal !== undefined ? spec.equal(a, b) : a === b);

/** Write `name` on `h` from script or the runtime: stored, its readers woken, its host write made. */
const GEOM = new Set(["x", "y", "width", "height"]);
export function write(h: Handle, name: string, v: unknown): void {
  if (PULL.depth > 0 || FORMULA.depth > 0) { refuseInPull(h, name); return; }
  bumpWrites();
  const spec = specOf(h, name);
  // (text reaching a color — from data, at run time — is read as its color, as main's write reads it)
  if (typeof v === "string" && spec?.color === true) v = toColor(v, () => `${labelOf(h)}.${name}`);
  if (spec?.set !== undefined) { spec.set(h, v); return; }
  // (a record slot holds the raw record: a tracked view written in is the same record)
  if (spec?.record === true) v = unwrapValue(v);
  const was = value(h, name, false);
  // (a provided value the view does not hold yet is taken even when it matches what it inherits:
  // what it inherits may change, and what the view was given must stay — rules.ts landSide)
  if (same(spec, was, v) && (spec?.provided !== true || ownsSide(h, name))) return;
  let c = cellOf(h, name);
  if (c >= 0) {
    const t = tmplOf[h]!;
    // (its extension's field, while it shares its template's: its own extension first)
    const j = t.ext !== null ? VIEW_EXT_INDEX[name] : undefined;
    if (j !== undefined && extOf(h).shared) { ownExtension(h); c = cellOf(h, name); }
    const nullable = j !== undefined ? t.ext!.nullable[j] : t.slots.nullable[c - base[h]];
    if (v === null && nullable) { nulls[c] = 1; table[c] = 0; }
    else { nulls[c] = 0; table[c] = typeof v === "boolean" ? (v ? 1 : 0) : (v as number); }
    touchCell(c);
    // (given before it is shown, and none of what its show writes of itself: kept for its show)
    if (spec?.put !== undefined && !GEOM.has(name) && !t.written.has(name) && !shown(h)) (EARLY[h] ??= new Set()).add(name);
  } else {
    landOwn(h, name, v);
  }
  if (spec?.alsoSets !== undefined) for (const [n, w] of Object.entries(spec.alsoSets(v))) write(h, n, w);
  // (a kernel stack's axis or alignment: its view is arranged again — store.ts STACKS)
  const sv = STACKS[h];
  if (sv !== undefined && (name === "axis" || name === "align" || name === "reversed")) for (const f of RESTACK) f(sv, h, name);
  if (name === "scrollY" || name === "scrollX") GEOMETRY_MARK?.();
  // (a host write, inside the write: what it reads is not a read of the program's — no settle)
  if (spec?.put !== undefined) { PUTTING++; try { spec.put(h); } finally { PUTTING--; } }
}
/** A rule bound at run time (a State's override) landed `name` on `h` before `h` was shown: kept for
 *  its first show, as a write's value is (build.ts realize pushes EARLY). */
export function landedBeforeShown(h: Handle, name: string): void {
  const t = tmplOf[h];
  if (t === undefined || shown(h) || GEOM.has(name) || t.written.has(name) || t.cls.attrs[name]?.put === undefined) return;
  (EARLY[h] ??= new Set()).add(name);
}
/** Inside a write's host write (its `put`): reads there settle nothing — a burst of writes settles
 *  once, after them. */
// (hoisted: a module in the import cycle may read a value while this one is still loading)
// eslint-disable-next-line no-var
var PUTTING = 0;

/** Is `landed` making its puts: what a put hears of was computed by a rule, not assigned? */
export const LANDING = { depth: 0 };
/** The kernel landed rule values in these cells (its push hook, after a settle): each changed
 *  attribute's host write. */
export function landed(cells: Uint32Array): void {
  // (a formula's read can bring this on: the first `pressed` read makes a rule, whose run hands over
  // what landed before it. What a put writes then is the runtime's, not that formula's)
  const f = FORMULA.depth, pd = PULL.depth;
  FORMULA.depth = 0; PULL.depth = 0; LANDING.depth++;
  try {
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i], h = ownerOfCell(c);
      if (h < 0) continue;
      const t = tmplOf[h];
      if (t === undefined) continue;
      const name = attrOfCell(h, c);
      if (name === undefined) continue;
      t.cls.attrs[name]?.put?.(h);
    }
  } finally { FORMULA.depth = f; PULL.depth = pd; LANDING.depth--; }
}

/** Forget `h`'s side cells (its discard). */
export function forgetValues(h: Handle): void {
  if (HAS_SIDE_CELL[h] !== true) return;
  HAS_SIDE_CELL[h] = undefined;
  for (const m of SIDE_CELLS.values()) {
    const c = m.get(h);
    if (c === undefined) continue;
    disownCell(c); kernel().freeCell(c);
    m.delete(h);
  }
}
