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
import { kernel, table, nulls, trackCell, touchCell, isTracking, isSettling, settlePending, bumpWrites, noteEffect } from "../reactive.js";
import { tmplOf, base, side, setSideValue, ownCell, disownCell, EXT_MOVED, STACKS, RESTACK, EARLY, type Handle } from "./store.js";
import { VIEW_EXT_INDEX, viewExt, type AttrSpec } from "./describe.js";
import type { Template } from "./template.js";
import { providedAbove } from "./provide.js";
import { wroteOwn, rowWrote } from "./plans.js";
import { runDue, CLASS_RULE_ATTRS } from "./rules.js";
import { BUILTIN_COLOR_ATTRS } from "../color-attrs.js";
import { toColor } from "../value.js";
import { labelOf } from "./facts.js";
import { shown } from "./host.js";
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
// cells reads again. A reader of a shared cell, in a row, reads the row's own instance's (plans.ts,
// as a template constant's cell).

const EXT_N = (): number => viewExt().length;
/** Each shared extension cell's template and attribute. */
const SHARED_EXT = new Map<number, [Template, string]>();
/** What re-links a view whose extension moved: its parent's layout and extent (layout.ts, extent.ts;
 *  the list is store.ts's, which every module loads first). */
export function onExtensionMoved(f: (h: Handle) => void): void { EXT_MOVED.push(f); }

/** Where `h`'s extension is, and whether it is its template's shared one. */
function extOf(h: Handle): { at: number; shared: boolean } {
  const v = table[base[h] + tmplOf[h]!.slots.index.$xbase!];
  return v < 0 ? { at: -v - 1, shared: true } : { at: v, shared: false };
}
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
    const at = kernel().addCells(EXT_N());
    table.set(e.init, at); nulls.set(e.initNulls, at);
    viewExt().forEach((n, j) => { SHARED_EXT.set(at + j, [t, n]); });
    e.shared = at;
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
/** The template and attribute a shared extension cell stands for. */
export const sharedExtOf = (cell: number): [Template, string] | undefined => SHARED_EXT.get(cell);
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

// ── a template's constants ───────────────────────────────────────────────────────────────────
//
// A block attribute the template leaves out of its instances' blocks (template.ts `consts`) is read
// from the template, and a rule reading it subscribes to ONE cell for the whole template. Script
// writing it on an instance gives that instance its own value (a side value, with its own cell); the
// template's cell is touched, so a rule that read the constant reads again and finds the instance's.

const CONST_CELLS = new WeakMap<Template, Map<string, number>>();
/** Each template cell's template and attribute: a row plan reads it as its own row's (plans.ts). */
const CONST_OF = new Map<number, [Template, string]>();
function constCell(t: Template, name: string): number {
  let m = CONST_CELLS.get(t);
  if (m === undefined) CONST_CELLS.set(t, (m = new Map()));
  let c = m.get(name);
  if (c === undefined) { m.set(name, (c = kernel().addCell(0, false))); CONST_OF.set(c, [t, name]); }
  return c;
}
/** The template and attribute `cell` stands for, if it is a template's cell. */
export const constCellOf = (cell: number): [Template, string] | undefined => CONST_OF.get(cell);
/** Has `h` its own value of `name` (not its template's)? */
const ownsConst = (h: Handle, name: string): boolean => { const s = side[h]; return s !== null && name in s; };

function specOf(h: Handle, name: string): AttrSpec | undefined { return tmplOf[h]!.cls.attrs[name]; }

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
/** A read now, in a handler whose writes are not settled yet? */
export const readAfterWrites = (): boolean => PUTTING === 0 && BUILDING.depth === 0 && settlePending() && !isTracking() && !isSettling() && PULL_HOOK != null;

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
  const i = t.slots.index[name];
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
  if (name in t.consts) { const s = side[h]; return s !== null && name in s ? s[name] : t.consts[name]; }
  const spec = t.cls.attrs[name];
  if (spec?.get !== undefined) return spec.get(h);
  const s = side[h];
  if (s !== null && name in s) return s[name];
  if (name in t.values) return t.values[name];
  // inherited from the nearest provider above, while the instance sets nothing itself
  if (spec?.provided === true) return providedAbove(h, name, spec.def);
  if (spec?.derive !== undefined) return spec.derive(h);
  return spec?.def;
}

/** `h`'s value of `name` as a number (`dflt` when it is not one). */
export function num(h: Handle, name: string, dflt = 0): number {
  const v = value(h, name);
  return typeof v === "number" ? v : dflt;
}

/** The names of the record slots any program declares (lower.ts): a read checks its spec only
 *  for these — most programs declare none, and a read is the hottest path there is. */
export const RECORD_SLOTS = new Set<string>();

/** `h`'s value of `name`, subscribing the running rule to it. */
export function read(h: Handle, name: string): unknown {
  if (isTracking()) {
    const c = cellOf(h, name);
    if (c >= 0) trackCell(c);
    else if (tmplOf[h]!.cls.attrs[name]?.get !== undefined) { /* (a computed value subscribes itself) */ }
    // (one the instance holds itself: its own cell; else the template's one cell, which its
    // first own value touches — a Text's font, read by every row's measure, costs no cell per row)
    else trackCell(ownsConst(h, name) ? sideCell(h, name) : constCell(tmplOf[h]!, name));
    // (a record slot: a record a dataset holds reads as its tracked view — its edits wake this reader)
    if (RECORD_SLOTS.has(name) && tmplOf[h]!.cls.attrs[name]?.record === true) { const v = value(h, name); return inDataset(v) ? trackedView(v) : v; }
  }
  return value(h, name);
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
/** A scroller's offset moved (the hit walk's reach is stale: interaction.ts markGeometry, given by
 *  facts.ts, which wires the walk). */
// (hoisted: facts.ts, in the import cycle, provides it while this module is still loading)
// eslint-disable-next-line no-var
var GEOMETRY_MARK: ((v: null) => void) | null | undefined;
export function provideGeometryMark(f: (v: null) => void): void { GEOMETRY_MARK = f; }
let WRITE_NOTER: ((h: Handle, name: string, from: unknown, to: unknown) => void) | null = null;
export function setWriteNoter(f: typeof WRITE_NOTER): void { WRITE_NOTER = f; }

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
  if (first) { const cc = CONST_CELLS.get(tmplOf[h]!)?.get(name); if (cc !== undefined) touchCell(cc); }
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
  if (typeof v === "string" && (spec?.color === true || BUILTIN_COLOR_ATTRS.has(name))) v = toColor(v, () => `${labelOf(h)}.${name}`);
  if (spec?.set !== undefined) { spec.set(h, v); rowsHear(h, name); return; }
  // (a record slot holds the raw record: a tracked view written in is the same record)
  if (spec?.record === true) v = unwrapValue(v);
  const was = value(h, name, false);
  if (same(spec, was, v)) return;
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
  if (sv !== undefined && (name === "axis" || name === "align")) for (const f of RESTACK) f(sv, h);
  rowsHear(h, name);
  if (name === "scrollY" || name === "scrollX") GEOMETRY_MARK?.(null);
  // (a host write, inside the write: what it reads is not a read of the program's — no settle)
  if (spec?.put !== undefined) { PUTTING++; try { spec.put(h); } finally { PUTTING--; } }
}
/** EVERY WRITE IN A ROW, HEARD ONCE (plans.ts): the view's own value from now on (it no longer takes
 *  that attribute from its list's shared rule), and each shared rule that read it there leaves that
 *  row. Whatever path a write takes — a cell, a side value, a class's own setter — it comes here. */
export function rowsHear(h: Handle, name: string): void { wroteOwn(h, name); rowWrote(h, name, true); }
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

/** The kernel landed rule values in these cells (its push hook, after a settle): each changed
 *  attribute's host write. */
export function landed(cells: Uint32Array): void {
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i], h = ownerOfCell(c);
    if (h < 0) continue;
    const t = tmplOf[h];
    if (t === undefined) continue;
    const name = attrOfCell(h, c);
    if (name === undefined) continue;
    rowWrote(h, name);   // (a value a rule of its own landed: in a row, the row's own)
    t.cls.attrs[name]?.put?.(h);
  }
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
