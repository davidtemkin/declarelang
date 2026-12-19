// engine/rules — an instance's rules: what a template's rule specs become on one instance.
//
// Each rule spec (template.ts) becomes one kernel rule over the instance's cell for that attribute.
// The kernel decides when it runs (a read it made changed); its body is run here, by rule id,
// through one dispatcher (`runRule`, registered with reactive.ts setEngineBody):
//
//   body     — the template's `{ }`, run as the instance's (objects.ts callBody)
//   default  — a declared attribute's `{ }` default, the same way, yielding to anything that sets it
//   path     — `:field` of the record the instance shows (data.ts), converted to the slot's kind
//   percent  — a share of the parent's content box along the attribute's axis
//   align    — `center` or `end` in the parent's content box (`start` is a literal 0)
//
// LANDING. A block attribute's result lands in its cell: the kernel stores what the body returns
// (a number; a boolean as 1 or 0; null through the kernel's null byte) and its host write runs
// from the push after the settle (values.ts landed). Any other attribute's result is stored as a
// side value by the rule itself, and its host write is queued for the settle's close (a host
// write never happens during a rule's run).
//
//   RULE_H[id], RULE_SPEC[id]   whose rule it is, and which spec
//   FIRST_RULE[h], NEXT_RULE[id]  every rule an instance has (a list through the rule ids), for its discard

import { BUILTIN_COLOR_ATTRS } from "../color-attrs.js";
import { KERNEL_STATE } from "../kernel-loader.js";
import { toColor } from "../value.js";
import { coerceData } from "../data.js";
import { forgetHolds } from "./holds.js";
import { addEngineRule, runEngineRule, containRuleError, disposeEngineRule, landNull, setEngineBody, setEngineCycle, afterSettle, kernel, setEngineRuleNaming, touchCell, writesSoFar, settlePending, isSettling, isTracking, untracked } from "../reactive.js";
import { labelOf } from "./facts.js";
import { tmplOf, parentOf, cellHandle, cellAttr, onForget, provideCellWriter, type Handle } from "./store.js";
import { cellOf, read, value, write, landOwn, ownerOfCell, attrOfCell, NOT_PULLED, PULL, FORMULA, providePull, provideSideWriter, sideWriterIs, landedBeforeShown, readAfterWrites } from "./values.js";
import { callBody, callBodyIn, usesIdentity } from "./objects.js";
import { readData, readPlan } from "./data.js";
import type { OverrideSpec, RuleSpec, Template } from "./template.js";
import { inARow, planFor, follow, lead, landedRule, leaderGone, planOfRule, followedRules, provideRunDue, providePlanAccess, provideShareAudit, rowWrote, wroteByScript, sharedRuleOf } from "./plans.js";
import { contentBox, footprintOf } from "../classes/view.js";
import { slotTaker, slotTaken, holdIfTaken } from "./place-pass.js";
import { METHOD_DEPTH, outsideMethods } from "./data.js";

const RULE_H: Handle[] = [];
const RULE_SPEC: (RuleSpec | undefined)[] = [];
const FIRST_RULE: number[] = [];
const NEXT_RULE: number[] = [];
/** Rule `id` is `h`'s (onto the front of its list). */
function owns(h: Handle, id: number): void { const f = FIRST_RULE[h]; NEXT_RULE[id] = f === undefined ? -1 : f; FIRST_RULE[h] = id; }

/** One rule spec bound on `h` (not run yet). */
function specRule(h: Handle, spec: RuleSpec): number {
  const yielding = spec.kind === "default" || ((spec.kind === "body" || spec.kind === "percent" || spec.kind === "align") && spec.yielding);
  // (a size from the parent's — a percent, an alignment, a `{ }` reading the parent's size — is left
  // out of the parent's size from its children)
  const fromParent = spec.kind === "percent" || spec.kind === "align" || (spec.kind === "body" && spec.fromParent === true);
  const cell = cellOf(h, spec.attr);
  const id = addEngineRule(cell, yielding, fromParent);
  // (the kernel finds that mark through the rule that owns the cell — engine rules own none
  // otherwise: a write lands through the table, not the kernel's owner check)
  if (fromParent && cell >= 0 && kernel().owner(cell) === -1) kernel().own(cell, id);
  RULE_H[id] = h; RULE_SPEC[id] = spec; YIELDS[id] = yielding;
  owns(h, id);
  // (a value held outside the table — an array, a string, a record — is watched by a cell of its own,
  // which this rule writes: values.ts sideCell)
  if (cell < 0) sideWriterIs(h, spec.attr, id);
  // (one its store holds — a dataset's `contents`: a read after a write lands it first, pull)
  if (tmplOf[h]!.cls.attrs[spec.attr]?.set !== undefined) HELD_RULES.add(id);
  return id;
}

// ── a rule's first run: in order, and on demand ─────────────────────────────────────────────
//
// A build binds every rule of what it made first, then runs them once each, in order (bindAll:
// parents before children, an instance's rules as written). A rule that reads an attribute whose
// rule is bound but has not run yet — of its own instance (`dateW` reading `mode`, declared after
// it) or another made in the same build (a grid reading its member dataset's value) — runs that one
// first: the attribute has no answer until its rule gives one. FIRST_DUE marks those rules, by id.

const FIRST_DUE: (true | undefined)[] = [];
let dueCount = 0;
/** Per view, its rules still due (a view that waits to be built keeps its own until it is shown). */
const DUE_ON: (number | undefined)[] = [];
/** A read of `h`'s `attr` (values.ts): its rule's first run, if it is still due. */
export function runDue(h: Handle, attr: string): void {
  if (dueCount === 0 || DUE_ON[h] === undefined) return;
  for (let id = FIRST_RULE[h] ?? -1; id >= 0; id = NEXT_RULE[id]) {
    if (FIRST_DUE[id] !== true || RULE_SPEC[id]?.attr !== attr) continue;
    undue(h, id);
    firstRun(id);
    return;
  }
}
function undue(h: Handle, id: number): void {
  FIRST_DUE[id] = undefined; dueCount--;
  const n = DUE_ON[h]! - 1;
  DUE_ON[h] = n > 0 ? n : undefined;
}
/** A waiting view shown for the first time: its own rules nothing has read yet run now. */
export function runDueOf(h: Handle): void {
  // (a row that takes a value from its list's shared rule, shown before the row leading that rule —
  // which waits, hidden, its rules unrun: the leader's runs now, and its value comes to this row)
  if (dueCount > 0) for (const r of followedRules(h)) {
    const lh = RULE_H[r];
    if (FIRST_DUE[r] === true && lh !== undefined) { undue(lh, r); firstRun(r); }
  }
  if (DUE_ON[h] === undefined) return;
  for (let id = FIRST_RULE[h] ?? -1; id >= 0; id = NEXT_RULE[id]) {
    if (FIRST_DUE[id] !== true) continue;
    undue(h, id);
    firstRun(id);
  }
}

/** A program's formula, run for the first time as its view is built (not inside a settle): a throw
 *  is contained as a settle contains it — the attribute keeps its value, the build goes on. */
function firstRun(id: number): void {
  // (a rule held meanwhile — a measure whose slot a layout took while the view waited to be shown —
  // does not run: it gives way, and runs when it is let go, against current values: holds.ts)
  if ((kernel().stateOf(id) & KERNEL_STATE.SUSPENDED) !== 0) return;
  try { runEngineRule(id); } catch (e) { containRuleError(id, e); }
}

/** Bind `t`'s rule specs on `h` (not run: bindAll runs them). In a list's row, a rule its plan
 *  shares (plans.ts) is not bound: the row follows the leader's. Returns the rules bound. */
function bindRules(h: Handle, out: number[]): void {
  const specs = tmplOf[h]!.rules;
  if (specs.length === 0) return;
  const row = inARow(h);
  const attrs = tmplOf[h]!.cls.attrs;
  specs.forEach((spec, i) => {
    // (a formula reading what the view holds, on a view that waits to build it: bound once it is
    // built — bindHeldRules — and until then the attribute keeps its default)
    if ((spec as { readsContents?: true }).readsContents === true && WAITS?.(h) === true) { (HELD_SPECS[h] ??= []).push(spec); return; }
    // (an attribute held elsewhere — a Dataset's `contents`, loaded into its store by `set` — is each
    // row's own: shared, every row's dataset would hold the one answer, and a copy would skip the load)
    // (…and a rule that uses its view as a value — `chosen == this` — answers each row differently
    // though every cell it reads is the same: each row's own)
    if (!row || attrs[spec.attr]?.set !== undefined || ("fn" in spec && usesIdentity(spec.fn))) { out.push(specRule(h, spec)); return; }
    const key = "r" + i, p = planFor(h, key);
    // (a row the plan already counts its own — bound its own rule, or holds a value of its own —
    // neither follows it nor binds again)
    if (p !== null && p.state === "shared") { if (!p.own.has(h)) follow(h, p); return; }
    const id = specRule(h, spec);
    out.push(id);
    if (p === null) lead(h, key, id, spec.attr, (f) => { const r = specRule(f, spec); firstRun(r); return r; });
  });
}

/** A view that waits to be built (build.ts): its formulas that read what it holds are held till then. */
// eslint-disable-next-line no-var
var WAITS: ((h: Handle) => boolean) | null | undefined;
export function provideWaits(f: (h: Handle) => boolean): void { WAITS = f; }
const HELD_SPECS: (RuleSpec[] | undefined)[] = [];
/** `h` is built: its held formulas bound and run, now that what they read is there. */
export function bindHeldRules(h: Handle): void {
  const specs = HELD_SPECS[h];
  if (specs === undefined) return;
  HELD_SPECS[h] = undefined;
  for (const spec of specs) firstRun(specRule(h, spec));
}

/** Bind the rules of every instance a build made, then run each once, in order — unless a read ran
 *  it first (runDue). */
export function bindAll(made: readonly Handle[], first?: () => void): void {
  const ids: number[] = [];
  for (const x of made) bindRules(x, ids);
  for (const id of ids) { FIRST_DUE[id] = true; dueCount++; const h = RULE_H[id]; DUE_ON[h] = (DUE_ON[h] ?? 0) + 1; }
  // (what runs before them — the instances' provisions — may pull any of them)
  first?.();
  for (const id of ids) {
    if (FIRST_DUE[id] !== true) continue;
    // (a view that waits to be built and is not shown yet: its own rules run when something reads
    // them, or when it is first shown — runDueOf. `visible` runs now: it says when that is)
    const h = RULE_H[id];
    if (WAITS?.(h) === true && RULE_SPEC[id]?.attr !== "visible" && value(h, "visible") === false) continue;
    undue(h, id);
    firstRun(id);
  }
}

/** An engine rule of the runtime's own on `h` (a list's reconcile, a datapath's record): `run` is
 *  called whenever what it read changes, and lands nothing (it writes what it computes itself).
 *  Run once now. Dropped with `h`'s other rules. `what`: what the tools call it, after its owner's
 *  class (`View.datapath`). */
export function addInternalRule(h: Handle, run: () => void, now = true, what?: string): number {
  const id = addEngineRule(-1, false);
  RULE_H[id] = h; INTERNAL[id] = run;
  if (what !== undefined) INTERNAL_WHAT[id] = what;
  owns(h, id);
  if (now) runEngineRule(id);
  return id;
}
const INTERNAL: ((() => void) | undefined)[] = [];
const INTERNAL_WHAT: (string | undefined)[] = [];

/** A class's own rule for `attr` on `h` (a Text's measured width): `compute(h)` lands in the
 *  attribute as a template's rule does. `yielding`: a default anything else that sets the
 *  attribute replaces. Run once now. */
/** Per template, the attributes its class's rules compute (what a first show must write: build.ts). */
export const CLASS_RULE_ATTRS = new WeakMap<object, Set<string>>();

export function addClassRule(h: Handle, attr: string, compute: (h: Handle) => unknown, yielding = true): number {
  // ONE COMPUTE FOR THE TEMPLATE: in a list's rows the rule is shared, and bound again for a row that
  // goes its own way or takes the plan over — with that row's handle. A compute that reads its own
  // instance from a closure, not from `x`, answers for the first row built (and reads it once gone).
  // One that takes no parameter cannot be reading the row it is given: said, while developing.
  if ((typeof __DECLARE_DEV_SWITCHES__ === "undefined" || __DECLARE_DEV_SWITCHES__) && compute.length === 0 && inARow(h))
    console.error(`[Declare] internal: ${tmplOf[h]!.cls.name}.${attr}'s class rule takes no handle — in a list's rows it would answer for the first row built (rules.ts addClassRule)`);
  const t = tmplOf[h]!;
  let ca = CLASS_RULE_ATTRS.get(t);
  if (ca === undefined) CLASS_RULE_ATTRS.set(t, (ca = new Set()));
  ca.add(attr);
  const make = (x: Handle): number => {
    const id = addEngineRule(cellOf(x, attr), yielding);
    RULE_H[id] = x; COMPUTED[id] = compute; COMPUTED_ATTR[id] = attr; YIELDS[id] = yielding; OVERRIDE_BODY[id] = undefined;
    owns(x, id);
    // (a layout that took the slot before this measure was made keeps it: holdIfTaken)
    if (!holdIfTaken(x, attr, id)) runEngineRule(id);
    return id;
  };
  // (in a list's row, as its plan says: plans.ts)
  if (!inARow(h)) return make(h);
  const key = "c:" + attr, p = planFor(h, key);
  if (p !== null && p.state === "shared") { if (!p.own.has(h)) follow(h, p); return -1; }
  const id = make(h);
  if (p === null) lead(h, key, id, attr, make);
  return id;
}
const COMPUTED: (((h: Handle) => unknown) | undefined)[] = [];
/** Whether a rule yields: a default (a class's measure, a declared default) that anything setting
 *  the attribute replaces — a layout's size among them. */
const YIELDS: boolean[] = [];
export function ruleYields(id: number): boolean { return YIELDS[id] === true; }
/** Is rule `id` a place or size taken from the parent's (the kernel's percent mark: left out of the
 *  parent's size from its children)? */
export function rulePercent(id: number): boolean {
  const spec = RULE_SPEC[id];
  return spec != null && (spec.kind === "percent" || spec.kind === "align" || (spec.kind === "body" && spec.fromParent === true));
}
const COMPUTED_ATTR: string[] = [];
/** A COMPUTED rule that is a State's override body: a formula of the program's (a class's own rule —
 *  a Text's measure — is the platform's: pull, below). */
const OVERRIDE_BODY: (true | undefined)[] = [];

// ── one rule at a time (a State's overrides) ─────────────────────────────────────────────────

/** Bind a State's override on `h` and run it: a body as `h`'s with `scope` its classroot, or a
 *  percentage or alignment as `h`'s own would be. */
export function bindOverride(h: Handle, o: OverrideSpec, scope: Handle): number {
  let id: number;
  if (o.kind === "body") {
    id = addEngineRule(cellOf(h, o.attr), false);
    RULE_H[id] = h; COMPUTED[id] = (x) => callBodyIn(o.fn, x, scope); COMPUTED_ATTR[id] = o.attr; OVERRIDE_BODY[id] = true;
  } else if (o.kind === "percent" || o.kind === "align") {
    const spec: RuleSpec = o.kind === "percent"
      ? { kind: "percent", attr: o.attr, percent: o.percent, yielding: false, pos: o.pos }
      : { kind: "align", attr: o.attr, align: o.align, yielding: false, pos: o.pos };
    id = addEngineRule(cellOf(h, o.attr), false, true);
    RULE_H[id] = h; RULE_SPEC[id] = spec;
  } else throw new Error("a literal override is written, not bound");
  owns(h, id);
  firstRun(id);
  // (a view not shown yet pushes, at its first show, what its template writes and what was given it
  // early: a State applied as it is built computes this attribute by neither — kept for that show)
  landedBeforeShown(h, o.attr);
  return id;
}

/** The rule of `h`'s that computes `attr` (a template's or its class's), or -1. */
export function ruleComputing(h: Handle, attr: string): number {
  for (let id = FIRST_RULE[h] ?? -1; id >= 0; id = NEXT_RULE[id]) {
    if (RULE_SPEC[id]?.attr === attr || (COMPUTED[id] !== undefined && COMPUTED_ATTR[id] === attr)) return id;
  }
  return -1;
}

/** EVERYTHING KEPT BY A RULE'S ID GOES WITH THE RULE — here, the one place a rule ends: the kernel
 *  hands its id to the next rule made, and a table that still named it would then name that one (a
 *  held value's id left in HELD_RULES ran an unrelated rule on a handler's read). */
function forgetRule(id: number): void {
  leaderGone(id); forgetHolds(id); disposeEngineRule(id);
  RULE_SPEC[id] = undefined; INTERNAL[id] = undefined; INTERNAL_WHAT[id] = undefined; NAMED[id] = undefined; COMPUTED[id] = undefined; OVERRIDE_BODY[id] = undefined;
  if (HELD_RULES.size > 0) HELD_RULES.delete(id);
  if (LIVE_RULE !== undefined && LIVE_RULE.size > 0) LIVE_RULE.delete(id);
}

/** Retire one rule of its instance's: disposed, and out of the instance's list (the kernel may hand
 *  its id to another rule). */
export function retireRule(id: number): void {
  const h = RULE_H[id];
  let prev = -1;
  for (let x = FIRST_RULE[h] ?? -1; x >= 0; prev = x, x = NEXT_RULE[x]) {
    if (x !== id) continue;
    if (prev < 0) FIRST_RULE[h] = NEXT_RULE[x]; else NEXT_RULE[prev] = NEXT_RULE[x];
    forgetRule(id);
    return;
  }
}

/** Drop `h`'s rules (its discard). */
export function dropRules(h: Handle): void {
  const first = FIRST_RULE[h];
  if (first === undefined || first < 0) return;
  if (DUE_ON[h] !== undefined) { for (let id = first; id >= 0; id = NEXT_RULE[id]) if (FIRST_DUE[id] === true) undue(h, id); }
  for (let id = first; id >= 0; id = NEXT_RULE[id]) forgetRule(id);
  FIRST_RULE[h] = -1;
}

/** A view's own size rule, read as it runs: did it read the view's content size (contentWidth /
 *  contentHeight) on its last run? A rule that does so only in some branches turns as the branch
 *  does, and what asks it (Layout.sizedByChildren: a layout aligning within that size) subscribes to
 *  the turn through the view's branch cell. */
let READING = -1, READ_NOW = false;
const READ_CONTENT: (boolean | undefined)[] = [];
const BRANCH_CELL: number[] = [];
onForget((h) => {
  const c = BRANCH_CELL[h]; if (c !== undefined && c >= 0) { BRANCH_CELL[h] = -1; kernel().freeCell(c); }
  if (HELD_SPECS[h] !== undefined) HELD_SPECS[h] = undefined;
});
/** `h`'s content size `size` was read: by its own size rule, that rule now reads its content. */
export function noteContentRead(h: Handle, size: string): void {
  if (READING >= 0 && RULE_H[READING] === h && RULE_SPEC[READING]?.attr === size) READ_NOW = true;
}
/** The cell `h`'s size rules' branch turns touch (tracked by what asks which way they went). */
export function sizeBranchCell(h: Handle): number {
  let c = BRANCH_CELL[h];
  if (c === undefined || c < 0) BRANCH_CELL[h] = c = kernel().addCell(0, false);
  return c;
}

/** The kernel runs rule `id`: compute its value as its instance's, and land it. */
/** The runtime's own rule running now (-1: none): what a layout's take is recorded against. */
let RUNNING = -1;
export const runningRule = (): number => RUNNING;
/** ROWS BUILT LATE (a list's records changing after its first run), this settle: a throw from a rule
 *  inside one costs that row alone — reported with its path, its siblings and the rest of the settle
 *  unharmed (main's reconcile containment). A throw as the program boots stays loud and fatal. */
const LATE = new Set<Handle>();
export function noteLateRow(row: Handle): void {
  if (LATE.size === 0) afterSettle(() => LATE.clear());
  LATE.add(row);
}
function runRule(id: number): number {
  if (METHOD_DEPTH !== 0) return outsideMethods(() => runRule(id));
  if (LATE.size === 0) return runRuleNow(id);
  try { return runRuleNow(id); } catch (e) {
    const h = RULE_H[id];
    let row = -1;
    if (h !== undefined) for (let x = h; x >= 0; x = parentOf[x]) if (LATE.has(x)) { row = x; break; }
    if (row < 0) throw e;
    console.error(`[Declare] building a replicated ${tmplOf[row]!.cls.name} instance (${labelOf(row)}) threw: ${(e as Error)?.message ?? e}`, e);
    return 0;
  }
}
function runRuleNow(id: number): number {
  // (a rule run inside a formula's read — a runtime rule worked out for it — is not that formula:
  // only a formula's own body is held to changing nothing)
  const f = FORMULA.depth;
  if (f === 0) return runRuleOnce(id);
  FORMULA.depth = 0;
  try { return runRuleOnce(id); } finally { FORMULA.depth = f; }
}
function runRuleOnce(id: number): number {
  const internal = INTERNAL[id];
  if (internal !== undefined) { const was = RUNNING; RUNNING = id; try { internal(); } finally { RUNNING = was; } return 0; }
  const computed = COMPUTED[id];
  const h = RULE_H[id];
  let n: number;
  if (computed !== undefined) {
    // (a State's override is the program's formula; a class's own rule is the runtime's)
    let v: unknown;
    if (OVERRIDE_BODY[id] === true) { const f = FORMULA.depth; FORMULA.depth = 1; try { v = computed(h); } finally { FORMULA.depth = f; } }
    else v = computed(h);
    n = land(h, COMPUTED_ATTR[id], v);
  }
  else {
    const spec = RULE_SPEC[id];
    if (spec === undefined) return 0;
    // (a size rule that reads its own view's content in some branch: which way it went this run —
    // contentRead — so a layout aligning within that size hears the branch turn: sizeBranchCell)
    const watch = (spec.kind === "body" || spec.kind === "default") && (spec.attr === "width" || spec.attr === "height");
    const was = READING, wasRead = READ_NOW;
    if (watch) { READING = id; READ_NOW = false; }
    let v: unknown;
    // (the program's formula — a body, or a class's default — changes nothing while it runs: FORMULA)
    const formula = spec.kind === "body" || spec.kind === "default", f = FORMULA.depth;
    if (formula) FORMULA.depth = 1;
    try { v = compute(h, spec); }
    finally {
      if (formula) FORMULA.depth = f;
      if (watch) {
        const read = READ_NOW;
        READING = was; READ_NOW = wasRead;
        if (READ_CONTENT[id] !== read) {
          const first = READ_CONTENT[id] === undefined;
          READ_CONTENT[id] = read;
          if (!first) { const c = BRANCH_CELL[h]; if (c !== undefined && c >= 0) touchCell(c); }
        }
      }
    }
    n = land(h, spec.attr, v);
  }
  // a rule its list's rows share: they take what it computed (the kernel stores the leader's after
  // this returns, so its followers are given the number itself)
  if (planOfRule(id) !== undefined) landedRule(id, n);
  return n;
}
setEngineBody(runRule);
// a rule that throws is named where it was written, and keeps its cell's value (reactive.ts)
setEngineRuleNaming((id) => {
  const h = RULE_H[id], spec = RULE_SPEC[id], attr = spec?.attr ?? COMPUTED_ATTR[id];
  // (by its class, as main names a constraint: where it is follows in the message, by path)
  const who = h !== undefined && tmplOf[h] !== undefined ? tmplOf[h]!.cls.name : "a view";
  const p = spec?.pos as { line?: number; col?: number; file?: string } | undefined;
  const where = p?.line !== undefined ? ` (${p.file !== undefined ? `${p.file}, ` : ""}line ${p.line}${p.col !== undefined ? `, col ${p.col}` : ""})` : "";
  return `${who}.${attr ?? "(runtime)"}${where}`;
}, (id) => {
  const h = RULE_H[id], attr = RULE_SPEC[id]?.attr ?? COMPUTED_ATTR[id];
  return h !== undefined && tmplOf[h] !== undefined && attr !== undefined ? cellOf(h, attr) : -1;
});

// ── a cycle, named ───────────────────────────────────────────────────────────────────────────

/** A rule's name for a message: where its instance is, and what it computes. */
/** A kernel-native rule of the runtime's (a size from children, a stack), named for diagnostics:
 *  the view it serves and what it computes. */
const NATIVE_WHAT: (string | undefined)[] = [];
export function nameNativeRule(id: number, h: Handle, what: string): void { RULE_H[id] = h; NATIVE_WHAT[id] = what; }
/** A rule of the runtime's named whole, as main names it (a layout pass: `View's SimpleLayout[y]`),
 *  asked when a message needs it. */
const NAMED: ((() => string) | undefined)[] = [];
export function nameRule(id: number, name: () => string): void { NAMED[id] = name; }

function ruleLabel(id: number): string {
  const h = RULE_H[id];
  if (h === undefined || tmplOf[h] === undefined) return `rule ${id}`;
  if (NAMED[id] !== undefined) return NAMED[id]!();
  const attr = RULE_SPEC[id]?.attr ?? NATIVE_WHAT[id] ?? (COMPUTED[id] !== undefined ? COMPUTED_ATTR[id] : INTERNAL[id] !== undefined ? INTERNAL_WHAT[id] ?? "(the runtime's own)" : "?");
  return `${labelOf(h)}.${attr}`;
}
/** A rule as main names a constraint: its view's class and what it computes (`View.x`). */
function classLabel(id: number): string {
  const h = RULE_H[id];
  if (h === undefined || tmplOf[h] === undefined) return `rule ${id}`;
  if (NAMED[id] !== undefined) return NAMED[id]!();
  const attr = RULE_SPEC[id]?.attr ?? NATIVE_WHAT[id] ?? (COMPUTED[id] !== undefined ? COMPUTED_ATTR[id] : "(the runtime's own)");
  return `${tmplOf[h]!.cls.name}.${attr}`;
}
/** A rule's name for diagnostics (the view and what it computes). */
export const describeRule = (id: number): string => ruleLabel(id);
/** The rule that computes `cell` (an attribute's: a block cell's, or a side value's watcher). */
function writerOf(cell: number): number {
  let h = ownerOfCell(cell), attr: string | undefined;
  if (h >= 0) attr = attrOfCell(h, cell);
  else { h = cellHandle(cell); attr = cellAttr(cell); }
  // (a cell written for a rule that does not own it — a provision, a derived dataset's data — names
  // its writer in the kernel)
  if (h < 0 || attr === undefined) return kernel().writer(cell);
  const own = ruleComputing(h, attr);
  return own >= 0 ? own : slotTaker(h, attr)?.rule ?? kernel().writer(cell);
}
setEngineCycle((rule) => {
  // THE LOOP: the rules that kept running feed one another — a walk from the rule through what each
  // read, to the first rule met again on the way (the rule itself, or a loop the rule only reads
  // from: a size from children over two siblings sized from each other). Each step named as main
  // names it: its class and attribute, where it is; a layout's pass by its own name; a slot a layout
  // holds as the size it stretches or gives.
  const K = kernel(), seen = new Set<number>();
  const path: { rule: number; label: string }[] = [];
  const named = (r: number): string => {
    if (NAMED[r] !== undefined) return NAMED[r]!();
    const h = RULE_H[r];
    return h !== undefined && tmplOf[h] !== undefined ? `${classLabel(r)} (at ${labelOf(h)})` : ruleLabel(r);
  };
  const via = (c: number, w: number): string | null => {
    let h = ownerOfCell(c), attr: string | undefined;
    if (h >= 0) attr = attrOfCell(h, c); else { h = cellHandle(c); attr = cellAttr(c); }
    if (h < 0 || attr === undefined || ruleComputing(h, attr) >= 0) return null;
    const by = slotTaker(h, attr);
    return by === undefined || by.rule !== w ? null : `${tmplOf[h]!.cls.name}.${attr} (${by.how} by ${classLabel(w)}) (at ${labelOf(h)})`;
  };
  const stretched = (c: number): boolean => { const h = ownerOfCell(c); const a = h >= 0 ? attrOfCell(h, c) : undefined; return a !== undefined && slotTaker(h, a)?.how === "stretched"; };
  let loop: string | null = null;
  const visit = (r: number): boolean => {
    seen.add(r); path.push({ rule: r, label: named(r) });
    // (a size a layout stretches is tried first: the cross size read back through its content is
    // the loop a layout most often closes — layout-ownership.md §4)
    const deps = [...K.deps(r)].sort((a, b) => Number(stretched(b)) - Number(stretched(a)));
    for (const c of deps) {
      const w = writerOf(c);
      if (w < 0) continue;
      const slot = via(c, w);
      if (slot !== null) path.push({ rule: -1, label: slot });
      const at = path.findIndex((p) => p.rule === w);
      if (at >= 0) { loop = [...path.slice(at), { rule: w, label: named(w) }].map((p) => p.label).join(" → "); return true; }
      if (!seen.has(w) && seen.size < 2000 && K.runs(w) >= 20 && visit(w)) return true;
      if (slot !== null) path.pop();
    }
    path.pop();
    return false;
  };
  visit(rule);
  // (none through the rule that reached the limit — it can be downstream of the loop, reading what
  // the loop keeps changing, and which rule reaches the limit first depends on the settle's order):
  // the rules that ran most this settle, hottest first, are where the loop is
  if (loop === null) {
    const hot: number[] = [];
    for (let id = 0; id < RULE_H.length; id++) if (id !== rule && RULE_H[id] !== undefined && K.runs(id) >= 50) hot.push(id);
    hot.sort((a, b) => K.runs(b) - K.runs(a));
    for (const id of hot.slice(0, 32)) { seen.clear(); path.length = 0; if (visit(id)) break; }
  }
  const h = RULE_H[rule];
  return { label: h !== undefined && tmplOf[h] !== undefined ? `${classLabel(rule)} (at ${labelOf(h)})` : ruleLabel(rule), loop };
});
// (a plan's copy reads the leader's value as stored: never brought current first — engine bookkeeping)
providePlanAccess(ownerOfCell, cellOf, landSide, (h, a) => value(h, a, false));
// (a derived dataset's data is written as its `contents` rule lands: that rule is the data cells'
// writer, so a settle runs it before a reader of them — never a reader on half the change)
provideSideWriter((h, name) => ruleComputing(h, name));
provideRunDue((id) => { const h = RULE_H[id]; if (FIRST_DUE[id] === true && h !== undefined) { undue(h, id); firstRun(id); } });
provideCellWriter((cell, h) => { const r = ruleComputing(h, "contents"); if (r >= 0) kernel().setWriter(cell, r); });
// (a test's audit of what rows share: a rule's answer for one row, as its own rule would land it)
provideShareAudit((rule, key, h) => {
  if (key.startsWith("r")) { const spec = tmplOf[h]!.rules[Number(key.slice(1))]; return spec === undefined ? undefined : compute(h, spec); }
  const c = COMPUTED[rule];
  return c === undefined ? undefined : c(h);
}, labelOf);

function compute(h: Handle, spec: RuleSpec): unknown {
  switch (spec.kind) {
    case "body": case "default": return callBody(spec.fn, h, spec.outer);
    case "path": {
      // (coerced to the attribute's type; unresolved, or the wrong shape: the class's default)
      const v = spec.plan !== undefined ? readPlan(h, spec.plan) : readData(h, spec.path.split("."));
      const def = tmplOf[h]!.cls.attrs[spec.attr]?.def ?? null;
      return spec.type !== null ? coerceData(spec.type, v, def) : (v ?? def);
    }
    case "percent": {
      const p = parentOf[h];
      // (of the parent's room, which is never below 0: a box smaller than its padding has none)
      return p < 0 ? 0 : Math.max(0, contentBox(p, axisOf(spec.attr))) * (spec.percent / 100);
    }
    case "align": return aligned(h, spec.attr, spec.align);
  }
}

/** Can a template's views be transformed: a transform attribute it sets, computes, overrides in a
 *  State, or animates (main's mayTransform)? */
const TRANSFORM_ATTRS = ["scale", "scaleX", "scaleY", "rotation", "skewX", "skewY"];
const MAY_TRANSFORM = new WeakMap<Template, boolean>();
function mayTransform(t: Template): boolean {
  let v = MAY_TRANSFORM.get(t);
  if (v === undefined) {
    const named = (n: unknown): boolean => typeof n === "string" && TRANSFORM_ATTRS.includes(n);
    v = TRANSFORM_ATTRS.some((n) => t.written.has(n)) || t.rules.some((r) => named(r.attr))
      || t.members.some((m) => (m.family === "animator" && named(m.t.values.attribute)) || (m.family === "state" && m.t.overrides.some((o) => named(o.attr))));
    MAY_TRANSFORM.set(t, v);
  }
  return v;
}

/** The axis a geometry attribute is measured along. */
function axisOf(attr: string): "width" | "height" {
  return attr === "x" || attr === "width" || attr === "minWidth" || attr === "maxWidth" ? "width" : "height";
}

/** `x = center` / `x = end` (bind.ts alignRule): in the parent's content box, or — pinned to the
 *  page's frame (`ignoreScroll` on the App's child) — in the window, above its home band. */
function aligned(h: Handle, attr: string, align: string): number {
  const p = parentOf[h];
  if (p < 0) return 0;
  const size = axisOf(attr);
  const pinned = parentOf[p] < 0 && read(h, "ignoreScroll") === true;
  const host = pinned ? read(p, size === "width" ? "hostWidth" : "hostHeight") : undefined;
  const band = pinned && size === "height" ? Number(read(p, "safeBottom") ?? 0) : 0;
  const room = typeof host === "number" && host > 0 ? host - band : contentBox(p, size);
  if (align === "start") return 0;
  // a transformed view is placed by the box it visibly covers (its footprint), as a layout places it
  if (mayTransform(tmplOf[h]!)) {
    const f = footprintOf(h), axis = attr as "x" | "y";
    if (f.x !== 0 || f.y !== 0 || f.width !== read(h, "width") || f.height !== read(h, "height")) {
      return align === "end" ? room - (f[axis] + f[size]) : (room - f[size]) / 2 - f[axis];
    }
  }
  if (align === "end") return room - (read(h, size) as number);
  return room / 2 - (read(h, size === "width" ? "centerX" : "centerY") as number);
}

/** Land `v` as `h`'s `attr`: into its cell (the kernel stores the returned number), or — not a
 *  block attribute — as its side value, its host write queued for the settle's close. */
function land(h: Handle, attr: string, v: unknown): number {
  const cell = cellOf(h, attr);
  if (cell >= 0) {
    if (v === null || v === undefined) {
      const t = tmplOf[h]!, i = t.slots.index[attr]!;
      if (t.slots.nullable[i]) { landNull(); return 0; }
      return 0;
    }
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "number") return v;
    const n = Number(v);
    return Number.isNaN(n) ? 0 : n;
  }
  const spec = tmplOf[h]!.cls.attrs[attr];
  // (held elsewhere — a Dataset's `contents`, a DataSource's `url`: it takes the value, and wakes
  // its own readers)
  if (spec?.set !== undefined) { spec.set(h, v); return 0; }
  landSide(h, attr, v);
  return 0;
}

/** A side value landed (a rule's, or a row plan's copy of its leader's): stored, what it decides
 *  with it set (a padding's totals), its readers woken, its host write queued. */
export function landSide(h: Handle, attr: string, v: unknown): void {
  const spec = tmplOf[h]!.cls.attrs[attr];
  // (a colour a rule gives as text — `fill = { :tone }` over "#0A84FF" — is a colour, as a write's is)
  if (typeof v === "string" && (spec?.color === true || BUILTIN_COLOR_ATTRS.has(attr))) v = toColor(v, () => `${tmplOf[h]!.cls.name}.${attr}`);
  // (what it holds now, for the comparison: as stored — no rule's read, so untracked (an attribute
  // worked out from others, `centerY`, would subscribe whatever rule is running to them), and not
  // brought current first, as a handler's read is (that runs rules, which land, which compare…)
  const was = untracked(() => value(h, attr, false));
  if (spec?.equal !== undefined ? spec.equal(was, v) : was === v) return;
  landOwn(h, attr, v);
  if (spec?.alsoSets !== undefined) for (const [n, w] of Object.entries(spec.alsoSets(v))) write(h, n, w);
  putLater(h, attr);
  rowWrote(h, attr);   // (in a row, its own value: a shared rule that read it leaves this row)
}

const DUE = new Map<Handle, Set<string>>();
let flushArmed = false;
/** `h`'s `attr` changed outside the kernel's landing (a side value; a row plan's copy into a
 *  follower's cell): its host write at the settle's close. */
export function putLater(h: Handle, attr: string): void {
  let s = DUE.get(h);
  if (s === undefined) DUE.set(h, (s = new Set()));
  s.add(attr);
  if (!flushArmed) { flushArmed = true; afterSettle(flushSide); }
}
function flushSide(): void {
  flushArmed = false;
  const due = [...DUE];
  DUE.clear();
  for (const [h, names] of due) {
    const t = tmplOf[h];
    if (t === undefined) continue;
    for (const n of names) t.cls.attrs[n]?.put?.(h);
  }
}

/** What computes rule `id` (tooling: explain): its spec where a template's, else the attribute a
 *  class's own rule computes (`classRule`), and whether it was bound at run time (`live`). */
export function ruleInfo(id: number): { spec: RuleSpec | null; classRule: string | null; live: boolean; h: Handle; internal: boolean; what: string | null; label: string | null } {
  return { spec: RULE_SPEC[id] ?? null, classRule: COMPUTED[id] !== undefined ? COMPUTED_ATTR[id] ?? null : null, live: LIVE_RULE?.has(id) === true, h: RULE_H[id], internal: INTERNAL[id] !== undefined, what: INTERNAL_WHAT[id] ?? null, label: NAMED[id]?.() ?? null };
}
/** Rules bound at run time (an evaluator's `attr = { … }`): explain says they will not survive a reload. */
// (hoisted: a rule retired while the modules load, through the import cycle, finds it undefined)
// eslint-disable-next-line no-var
var LIVE_RULE: Set<number> | undefined;
LIVE_RULE ??= new Set<number>();
export function markLive(id: number): void { (LIVE_RULE ??= new Set<number>()).add(id); }

// ── a handler's read after its writes ────────────────────────────────────────────────────────
//
// declare.md §5: while a handler runs, the program's values are current — what it assigned, and
// every formula computed from it — and what the platform works out is as it was last worked out.
// values.ts asks `pull` for a read made while the handler's writes wait for their settle:
//
//   THE PROGRAM'S   a formula the program wrote — a `{ }` body, a declared default, a `:field`, a
//                   percentage or an alignment; a State's override, the State that will apply
//                   chosen by its `applied` as it stands; a row's formula that its list's rows
//                   share, run for this row — is worked out now, on the values as they stand (the
//                   formulas it reads worked out the same way), and nothing lands. Worked out once
//                   until the next write.
//   HELD ELSEWHERE  a dataset's `contents`, a source's address: the store takes the value now (a
//                   dataset keeps its records' identity only through its merge), and is read.
//   THE PLATFORM'S  a slot a layout or a Spring has taken; a class's own rule (a Text's measure, a
//                   size from children); the runtime's rules; a place a layout writes: as stored.
//
// A formula that assigns while it is worked out is refused (values.ts write).

type Driver = { kind: "spec"; spec: RuleSpec } | { kind: "fn"; f: (h: Handle) => unknown } | { kind: "value"; v: unknown };
type Overrides = (view: Handle, attr: string, applied: (s: Handle) => boolean) =>
  { kind: "override"; o: OverrideSpec; scope: Handle } | { kind: "base"; rule: number; value: unknown } | undefined;
// eslint-disable-next-line no-var
var OVERRIDES: Overrides | null | undefined;
/** classes/state.ts: what its States will make of an attribute. */
export function provideOverrides(f: Overrides): void { OVERRIDES = f; }

const PULLED = new Map<Handle, Map<string, unknown>>();
let PULLED_AT = -1;
/** Worked out now (a handle and attribute): a formula reading itself back reads what is stored. */
const IN_PULL = new Set<string>();
const PULL_LIMIT = 256;

/** Does a State of `t`'s override `attr`? */
const OVERRIDABLE = new WeakMap<Template, Set<string>>();
function overridable(t: Template, attr: string): boolean {
  let s = OVERRIDABLE.get(t);
  if (s === undefined) {
    OVERRIDABLE.set(t, (s = new Set()));
    for (const m of t.members) for (const o of m.t.overrides) s.add(o.attr);
  }
  return s.has(attr);
}

/** Rule `id` as the program's formula, or null (the platform's). */
function programDriver(id: number): Driver | null {
  const spec = RULE_SPEC[id];
  if (spec !== undefined) return { kind: "spec", spec };
  const f = COMPUTED[id];
  return f !== undefined && OVERRIDE_BODY[id] === true ? { kind: "fn", f } : null;
}

/** BEHIND: would rule `id` compute something new — a write since it ran reached what it read, or
 *  the rule computing what it read is behind? (A rule that is not behind is read as stored: what it
 *  last computed, an object default keeping its identity.) The kernel marks a rule queued when a
 *  write it read reaches it; the walk carries that through the rules between. */
const BEHIND = new Map<number, boolean>();
let BEHIND_AT = -1;
function behind(id: number, depth = 0): boolean {
  if (BEHIND_AT !== writesSoFar()) { BEHIND.clear(); BEHIND_AT = writesSoFar(); kernel().flush(); }
  const known = BEHIND.get(id);
  if (known !== undefined) return known;
  BEHIND.set(id, false);   // (a loop through itself is not behind on its own account)
  const st = kernel().stateOf(id);
  let b = (st & (KERNEL_STATE.DEAD | KERNEL_STATE.SUSPENDED)) === 0 && (st & (KERNEL_STATE.QUEUED | KERNEL_STATE.UNLANDED)) !== 0;
  if (!b && (st & (KERNEL_STATE.DEAD | KERNEL_STATE.SUSPENDED)) === 0) {
    if (depth > 64) b = true;
    else for (const cell of kernel().deps(id)) { const w = writerOf(cell); if (w >= 0 && w !== id && behind(w, depth + 1)) { b = true; break; } }
  }
  BEHIND.set(id, b);
  return b;
}

/** Rules whose value a store holds (a dataset's `contents`). */
const HELD_RULES = new Set<number>();
let HELD_LANDED_AT = -1;
/** The derived datasets behind, landed (each store merging, as at the settle): what reads their
 *  records is then queued as a write to them queues it, and `behind` finds it. */
function landHeldBehind(): void {
  if (HELD_LANDED_AT === writesSoFar()) return;
  HELD_LANDED_AT = writesSoFar();
  for (const id of [...HELD_RULES]) {
    if (RULE_SPEC[id] === undefined) { HELD_RULES.delete(id); continue; }
    if (behind(id)) freshen(id);
  }
  HELD_LANDED_AT = writesSoFar();
}

/** What will decide `h`'s `attr` once the handler's writes land, if the program decides it and it
 *  would decide something new (else null: the stored value is the answer). */
function driverOf(h: Handle, attr: string): Driver | null {
  if (slotTaken(h, attr)) return null;
  const st = OVERRIDES?.(h, attr, (s) => value(s, "applied") === true);
  if (st !== undefined) {
    if (st.kind === "base") return st.rule >= 0 ? programDriver(st.rule) : { kind: "value", v: st.value };
    const o = st.o, scope = st.scope;
    if (o.kind === "value") return { kind: "value", v: o.value };
    if (o.kind === "body") return { kind: "fn", f: (x) => callBodyIn(o.fn, x, scope) };
    return { kind: "spec", spec: o.kind === "percent"
      ? { kind: "percent", attr: o.attr, percent: o.percent, yielding: false, pos: o.pos }
      : { kind: "align", attr: o.attr, align: o.align, yielding: false, pos: o.pos } };
  }
  const id = ruleComputing(h, attr);
  if (id >= 0) return behind(id) ? programDriver(id) : null;
  // a row that takes its value from its list's shared rule: the formula, run for this row
  if (inARow(h) && !wroteByScript(h, attr)) {
    const shared = sharedRuleOf(h, attr);
    const spec = shared >= 0 ? RULE_SPEC[shared] : undefined;
    if (spec !== undefined && behind(shared)) return { kind: "spec", spec };
  }
  return null;
}

/** A value as the read of a stored one gives it (rules.ts land, values.ts value). */
function asRead(h: Handle, attr: string, v: unknown): unknown {
  const t = tmplOf[h]!;
  if (cellOf(h, attr) >= 0) {
    const i = t.slots.index[attr];
    const nullable = i !== undefined ? t.slots.nullable[i] : true;
    const bool = i !== undefined ? t.slots.kinds[i] === "b" : typeof v === "boolean";
    if (v === null || v === undefined) return nullable ? null : bool ? false : 0;
    const n = typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "number" ? v : Number(v);
    const num = Number.isNaN(n) ? 0 : n;
    return bool ? num !== 0 : num;
  }
  const spec = t.cls.attrs[attr];
  if (typeof v === "string" && (spec?.color === true || BUILTIN_COLOR_ATTRS.has(attr))) return toColor(v, () => `${t.cls.name}.${attr}`);
  return v;
}

/** Work a driver out for `h`, landing nothing. */
function workOut(h: Handle, attr: string, d: Driver): unknown {
  if (d.kind === "value") return d.v;
  const key = h + ":" + attr;
  if (IN_PULL.has(key) || PULL.depth >= PULL_LIMIT) return NOT_PULLED;
  IN_PULL.add(key); PULL.depth++;
  try { return outsideMethods(() => d.kind === "fn" ? d.f(h) : compute(h, d.spec)); }
  finally { PULL.depth--; IN_PULL.delete(key); }
}

/** HELD ELSEWHERE: a value a store holds (a dataset's `contents`, a source's address) is run and
 *  landed now, through the kernel — the store merging as at the settle, and the rule no longer
 *  behind — after the program's formulas it reads that are behind, the same way. */
function freshen(id: number, depth = 0): void {
  if (depth < 64) for (const cell of kernel().deps(id)) {
    const w = writerOf(cell);
    if (w >= 0 && w !== id && programDriver(w) !== null && behind(w)) freshen(w, depth + 1);
  }
  // (the store's own landing, while the formulas reading it are worked out: not theirs)
  const was = PULL.depth;
  PULL.depth = 0;
  try { runEngineRule(id); } finally { PULL.depth = was; }
}
/** `h`'s held values that are behind, landed. */
function pullHeld(h: Handle): void {
  for (let id = FIRST_RULE[h] ?? -1; id >= 0; id = NEXT_RULE[id]) if (HELD_RULES.has(id) && behind(id)) freshen(id);
}
/** A request about to be sent (data.ts fetch): its address and body as the handler's writes make them. */
export function pullHeldNow(h: Handle): void {
  if (settlePending() && !isSettling() && !isTracking()) pullHeld(h);
}

function pull(h: Handle, attr: string, computed: boolean): unknown {
  if (writesSoFar() !== PULLED_AT) { PULLED.clear(); PULLED_AT = writesSoFar(); }
  const memo = PULLED.get(h);
  if (memo !== undefined && memo.has(attr)) return memo.get(attr);
  const t = tmplOf[h]!;
  // (the datasets first — for a read of a formula, or of a dataset itself)
  if (HELD_RULES.size > 0 && (computed || t.cls.family === "data")) landHeldBehind();
  // (a value nothing computes reads as stored — unless a State of its view's may override it)
  if (!computed && !overridable(t, attr)) { if (typeof __DECLARE_PRODUCTION__ === "undefined" || !__DECLARE_PRODUCTION__) notePlatform(h, attr); return NOT_PULLED; }
  if (t.cls.attrs[attr]?.set !== undefined) return NOT_PULLED;
  const d = driverOf(h, attr);
  if (d === null) { if (typeof __DECLARE_PRODUCTION__ === "undefined" || !__DECLARE_PRODUCTION__) notePlatform(h, attr); return NOT_PULLED; }
  const v = workOut(h, attr, d);
  if (v === NOT_PULLED) return v;
  const out = asRead(h, attr, v);
  if (writesSoFar() !== PULLED_AT) { PULLED.clear(); PULLED_AT = writesSoFar(); }
  let m = PULLED.get(h);
  if (m === undefined) PULLED.set(h, (m = new Map()));
  m.set(attr, out);
  return out;
}
providePull(pull);
/** A provided value read in a handler after its writes: its provider's rule, when behind, now
 *  (build.ts hands this to provide.ts). */
export function freshenForRead(id: number): void { if (readAfterWrites() && behind(id)) freshen(id); }

// THE WARNING (a development build): a handler that reads what the platform decides after writing
// what changes it reads the last answer — as §5 says — and a program that meant the new one finds
// out here: each such read is kept, and after the settle one that moved is named, once.
// (the reads are noted only there: each call is gated on the build, so a production build drops it)
/** What a layout or a view's content decides when its own template neither sets nor computes it. */
const PLATFORM_NAMES = new Set(["x", "y", "width", "height", "contentWidth", "contentHeight"]);
const NOTED: { h: Handle; attr: string; v: unknown }[] = [];
const NOTED_KEYS = new Set<string>();
const WARNED = new Set<string>();
function notePlatform(h: Handle, attr: string): void {
  if (METHOD_DEPTH === 0 || NOTED.length >= 256) return;
  const t = tmplOf[h]!;
  if (t.cls.family !== "view") return;
  // the platform's: a slot taken, a rule not the program's, or a place or size its view leaves to
  // its layout or its content
  const id = ruleComputing(h, attr);
  const platform = slotTaken(h, attr) || (id >= 0 ? programDriver(id) === null : PLATFORM_NAMES.has(attr) && !t.written.has(attr) && !wroteByScript(h, attr));
  if (!platform) return;
  const key = h + ":" + attr;
  if (NOTED_KEYS.has(key)) return;
  NOTED_KEYS.add(key);
  if (NOTED.length === 0) afterSettle(checkNoted);
  NOTED.push({ h, attr, v: value(h, attr, false) });
}
function checkNoted(): void {
  const noted = NOTED.splice(0);
  NOTED_KEYS.clear();
  for (const { h, attr, v } of noted) {
    if (tmplOf[h] === undefined) continue;
    const now = value(h, attr, false);
    if (now === v || (typeof now === "number" && typeof v === "number" && Math.abs(now - v) < 0.5)) continue;
    const k = `${tmplOf[h]!.cls.name}.${attr}`;
    if (WARNED.has(k)) continue;
    WARNED.add(k);
    console.warn(`[Declare] a handler read ${labelOf(h)}.${attr} after its writes and got ${String(v)}, the platform's last answer; once the writes landed it was ${String(now)}. To act on where things ended up, read it in afterSettle (declare.md §5).`);
  }
}
