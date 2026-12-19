// engine/plans — rules shared across the rows of a list.
//
// OFF SINCE 2026-12-18. Sharing was the engine's one mechanism where a value reaches a view by copy,
// and it could not be made sound by patching: it depends on knowing everything a rule's answer hangs
// on, every way a row's value becomes its own, and a leader row's whole life, and each review found
// more of each (docs/system-design/engine-acceptance.md). Every row binds its own rules. What is
// below runs only under the development switch DECLARE_SHARE=on, kept to measure its replacement.
//
// A list's rows come from one template, and most of their rules give every row the same answer: a
// Text's style when the region provides its face, a Control's defaults, a label's measured size when
// its text is a literal. Running each such rule once per row is most of what building a long list
// costs. A PLAN runs it once and hands its answer to every row.
//
// LEADER AND FOLLOWERS. The first row a list builds from a template leads: each of its rules runs as
// any rule does. When a second row asks for the same rule, the plan decides from what the leader's
// rule READ (the kernel's record of its reads): a rule that read nothing that varies by row (see
// `variesByRow`) gives every row its answer. The other instances of that template in the list bind
// no rule for that attribute: each takes the leader's value, and is written again whenever the
// leader's rule lands a new one. A rule that read something of its row stays each row's own.
//
// WHAT VARIES BY ROW. A cell outside the row does not (every row reads the same one; a template's
// constant is read through the template's cell). In the row: its record, its facts and its child
// list do; an attribute its own rule computes does, and one a shared plan computes does not; one
// that holds no value of its own (left at its template's or class's) does not, yet. A shared plan
// keeps the row-relative attributes its leader's rule read (READERS, per list): a WRITE to one of
// them in some row — by script, an animator, a layout sizing what that row holds — takes that row's
// instance off the plan, and it runs the rule itself from then on (`rowWrote`).
//
// FAULTS. A shared rule that later reads its row (a branch now taken) becomes each row's own: every
// follower binds its own rule, at the settle's close. A row whose script writes one of its attributes
// goes its own way: every plan its views follow binds their own rules. A leader discarded hands the
// plan to another instance, which binds the rule; with none left, the plan is dropped, and the next
// row built leads afresh.
//
// THE TABLES (per list, so a long list costs a few arrays, not a record per row per rule):
//   ROW_OF[h]     the row `h` is in (the row's own handle for its root; -1: in no row)
//   LIST_OF[row]  the list a row belongs to
//   HOME_OF[h]    `h`'s slot in its list's row trie (unique per path from row root, shared across rows)
//   PLANS         list → row template → trie of slots ({ instances, plans, children })
//   a plan's `own`  the instances that do not follow it (they run the rule themselves)

import { kernel, table, nulls, touchCell, afterSettle, setSettledHook, untracked } from "../reactive.js";
import { tmplOf, kids, parentOf, cellHandle, cellAttr, onForget, alive, going, type Handle } from "./store.js";
import type { Template } from "./template.js";
import { constCellOf, attrOfCell, sharedExtOf } from "./values.js";
import { putLater, ruleComputing } from "./rules.js";
import { extentRule } from "./extent.js";
import { sizedByRun } from "./stack-pass.js";
import { slotTaken } from "./place-pass.js";
import { membersOf } from "./build.js";
import { RD } from "./host.js";
import { VIEW_EXT_INDEX } from "./describe.js";

export interface Plan {
  /** "pending": the leader has run, nobody has asked yet; "shared"; "own": each instance its own. */
  state: "pending" | "shared" | "own";
  rule: number;
  leader: Handle;
  attr: string;
  /** Instances of the template that run the rule themselves (the leader is not among them). */
  own: Set<Handle>;
  /** Bind this rule for `h` (as its own): the plan's fault, and a new leader. */
  bindOwn: (h: Handle) => number;
  /** The template's entry in its list: its instances, and the plan's key there. */
  home: TemplatePlans;
  key: string;
  /** Its leader was discarded and its hand-on waits for the settle's close (leaderGone): nothing
   *  follows it meanwhile — the leader's handle may be given to another view before then. */
  orphan?: boolean;
}
interface TemplatePlans {
  instances: Handle[];
  plans: Map<string, Plan>;
  children: Map<Template, TemplatePlans>;
  id: number;
}

const ROW_OF: number[] = [];
const LIST_OF: number[] = [];
/** Each handle's slot in its list's row trie (undefined: not in a row). */
const HOME_OF: (TemplatePlans | undefined)[] = [];
/** Each instance's place in its slot's `instances` (a discard swaps the last one into it). */
const INST_AT: number[] = [];
const PLANS = new Map<Handle, Map<Template, TemplatePlans>>();
const PLAN_OF_RULE: (Plan | undefined)[] = [];
let slotIds = 0;
const makeHome = (): TemplatePlans => ({ instances: [], plans: new Map(), children: new Map(), id: ++slotIds });
/** Is `attr` of `h` computed by a rule of its own (a class's, or one no plan holds yet)? */
const computing = (h: Handle, attr: string): boolean => ruleComputing(h, attr) >= 0;
/** …or by the kernel, natively (no write to hear): its size from its children, or its place and size
 *  as its parent's layout gives them. */
function kernelGiven(h: Handle, attr: string): boolean {
  if (attr === "x" || attr === "y") {
    // a place its parent's layout gives it (one its program writes, the layout leaves)
    const p = parentOf[h];
    return p >= 0 && tmplOf[p]?.layout != null && !tmplOf[h]!.written.has(attr);
  }
  if (attr !== "width" && attr !== "height") return false;
  // a size from its children, or one its parent's layout gives it (a run it flexes or shrinks in, a
  // stretch, a place() box)
  return extentRule(h, attr) >= 0 || sizedByRun(h, attr) || slotTaken(h, attr);
}

/** The attributes script wrote, per handle (in a row, they make the row its own). */
const SCRIPT_WROTE: (Set<string> | undefined)[] = [];
/** What each view in a row has been written (values.ts write: a script, a Spring's step, a State):
 *  a value of its own, whenever it was written — before a plan that reads it existed, too. */
const WROTE: (Set<string> | undefined)[] = [];
/** Rows gone their own way (script wrote into them): they follow no plan. */
const OWN_ROW: (true | undefined)[] = [];

// (rules.ts gives these: a block cell's handle, an attribute's cell, a side value's landing, a value)
let ownerOfBlockCell: (cell: number) => Handle = () => -1;
let attrCell: (h: Handle, attr: string) => number = () => -1;
let landSide: (h: Handle, attr: string, v: unknown) => void = () => {};
let valueOf: (h: Handle, attr: string) => unknown = () => undefined;
export function providePlanAccess(owner: typeof ownerOfBlockCell, cell: typeof attrCell, side: typeof landSide, read: typeof valueOf): void {
  ownerOfBlockCell = owner; attrCell = cell; landSide = side; valueOf = read;
}

// ── rows ─────────────────────────────────────────────────────────────────────────────────────

let building: { list: Handle; row: Handle } | null = null;
/** Build one row of `list`: every handle made inside `make` is marked as in that row. */
export function asRow<T>(list: Handle, make: () => T): T {
  const was = building;
  building = { list, row: -1 };
  try { return make(); } finally { building = was; }
}
/** A handle was made (build.ts make): marked as in the row being built, if one is, and counted
 *  among its slot's instances in that list. */
export function noteMade(h: Handle): void {
  if (building === null) { ROW_OF[h] = -1; return; }
  if (building.row < 0) { building.row = h; LIST_OF[h] = building.list; }
  ROW_OF[h] = building.row;
  const t = tmplOf[h]!;
  let home: TemplatePlans;
  if (h === building.row) {
    home = homeOf(building.list, t);
  } else {
    const p = parentOf[h];
    const pHome = p >= 0 && ROW_OF[p] === building.row ? HOME_OF[p] : undefined;
    if (pHome === undefined) {
      home = makeHome();
    } else {
      home = childHomeOf(pHome, t);
      // At most one instance per row in a slot (guards dynamic creation of two views from the
      // same template under one parent during a row's build).
      const prev = home.instances.length > 0 ? home.instances[home.instances.length - 1] : -1;
      if (prev >= 0 && ROW_OF[prev] === building.row) home = makeHome();
    }
  }
  HOME_OF[h] = home;
  INST_AT[h] = home.instances.length;
  home.instances.push(h);
}
/** Is `h` in a row of some list? */
export function inARow(h: Handle): boolean { const r = ROW_OF[h]; return r !== undefined && r >= 0; }

function homeOf(list: Handle, t: Template): TemplatePlans {
  let byT = PLANS.get(list);
  if (byT === undefined) PLANS.set(list, (byT = new Map()));
  let home = byT.get(t);
  if (home === undefined) byT.set(t, (home = makeHome()));
  return home;
}
function childHomeOf(parent: TemplatePlans, t: Template): TemplatePlans {
  let home = parent.children.get(t);
  if (home === undefined) parent.children.set(t, (home = makeHome()));
  return home;
}

/** The rule `h` takes `attr` from, shared by its list's rows (a shared plan it follows), or -1. */
export function sharedRuleOf(h: Handle, attr: string): number {
  if (!inARow(h) || OWN_ROW[ROW_OF[h]] === true) return -1;
  const home = HOME_OF[h];
  if (home === undefined) return -1;
  for (const p of home.plans.values()) if (p.attr === attr && p.state === "shared" && p.orphan !== true && alive(p.leader) && !p.own.has(h)) return p.rule;
  return -1;
}

/** Does `cell` vary from row to row, for the row `row`? A cell outside the row does not (every row
 *  reads the same one; a template's constant is read through the template's cell). A cell of the
 *  row does, unless a rule its rows share computes it: whatever else gives it its value — the row's
 *  own rule, its record, script, an animator, a layout sizing what the row holds — may give each
 *  row its own. */
function variesByRow(cell: number, row: Handle): boolean {
  let h = ownerOfBlockCell(cell), attr: string | undefined;
  if (h >= 0) attr = attrOfCell(h, cell);
  else { h = cellHandle(cell); attr = cellAttr(cell); }
  if (h >= 0) return ROW_OF[h] === row && handleVaries(h, attr, cell);
  // a template's cell (an attribute none of its instances holds its own yet; a shared extension's):
  // check every instance of that template in this row
  const k = constCellOf(cell) ?? sharedExtOf(cell);
  if (k === undefined) return false;
  return forEachTemplateIn(row, k[0], (x) => handleVaries(x, k[1], cell, true));
}
function handleVaries(h: Handle, attr: string | undefined, cell: number, viaTemplate = false): boolean {
  if (attr === undefined || SCRIPT_WROTE[h]?.has(attr) === true || WROTE[h]?.has(attr) === true) return true;
  const t = tmplOf[h]!;
  const i = t.rules.findIndex((r) => r.attr === attr);
  const p = HOME_OF[h]?.plans.get(i >= 0 ? "r" + i : "c:" + attr);
  if (p !== undefined) {
    if (p.state === "pending") decide(p);
    return p.state !== "shared";
  }
  // a rule of its own computes it (one no plan holds), the kernel does (a size from its children; a
  // place, or a size, its parent's layout gives it), or a value of its own is held
  if (computing(h, attr) || kernelGiven(h, attr)) return true;
  // A CELL OF THE ROW'S OWN that no rule computes is alike in every row only when it holds what its
  // template starts every instance with — its literal (`width = 60`) or its class's default — and
  // nothing has written it: a write in a row takes the row off every plan that read it (values.ts
  // rowsHear, every write's one path), and a cell some unheard write changed no longer holds the
  // template's value, so is the row's. A side value is the row's. (A template's one cell, the same in
  // every row, is read alike: `viaTemplate`.)
  // (strict, a switch for developing the runtime: the row's, whatever it holds)
  if (viaTemplate) return false;
  if (STRICT) return true;
  return !(ownerOfBlockCell(cell) >= 0 && !t.rules.some((r) => r.attr === attr) && holdsTemplateValue(t, attr, cell));
}

/** Does `cell` — `attr` of an instance of `t` — hold exactly what the template starts every instance
 *  with (its literal, or its class's default)? One a write nobody heard changed does not, so is never
 *  read as every row's. */
function holdsTemplateValue(t: Template, attr: string, cell: number): boolean {
  const i = t.slots.index[attr];
  if (i !== undefined) return table[cell] === t.init[i] && nulls[cell] === t.initNulls[i];
  const j = t.ext !== null ? VIEW_EXT_INDEX[attr] : undefined;
  return j !== undefined && t.ext !== null && table[cell] === t.ext.init[j] && nulls[cell] === t.ext.initNulls[j];
}

// ── what a shared rule read, and a row writing it ────────────────────────────────────────────

/** Per list: by (slot, attribute) of a row, the shared plans whose leader's rule read it. */
const READERS = new Map<Handle, Map<string, Plan[]>>();
const slotKey = (home: TemplatePlans, attr: string): string => home.id + ":" + attr;
function addReader(m: Map<string, Plan[]>, k: string, p: Plan): void {
  const ps = m.get(k);
  if (ps === undefined) m.set(k, [p]); else if (!ps.includes(p)) ps.push(p);
}

/** A plan shared: what its leader's rule read in its row, so a row writing it can leave. */
function noteReads(p: Plan): void {
  const row = ROW_OF[p.leader], list = LIST_OF[row];
  let m = READERS.get(list);
  if (m === undefined) READERS.set(list, (m = new Map()));
  for (const c of kernel().deps(p.rule)) {
    let h = ownerOfBlockCell(c), attr: string | undefined;
    if (h >= 0) attr = attrOfCell(h, c);
    else { h = cellHandle(c); attr = cellAttr(c); }
    if (h >= 0) {
      if (ROW_OF[h] !== row || attr === undefined) continue;
      const home = HOME_OF[h];
      if (home !== undefined) addReader(m, slotKey(home, attr), p);
      continue;
    }
    const k = constCellOf(c) ?? sharedExtOf(c);
    if (k === undefined) continue;
    forEachTemplateIn(row, k[0], (x) => {
      const home = HOME_OF[x];
      if (home !== undefined) addReader(m, slotKey(home, k[1]), p);
    });
  }
}

/** `h`'s `attr` was written (values.ts: a write, or a rule's landing): in a row, each shared plan whose
 *  rule read it there leaves that row — its instance in the row runs the rule itself. A WRITE in the
 *  LEADER's row (`written`: a script, an animator — not a rule landing, which is every row's answer)
 *  makes what the leader's rule read its own row's: its answer is no longer every row's, so every
 *  row takes a rule of its own (a Spring moving one row's `mag`, the rest still at rest). */
export function rowWrote(h: Handle, attr: string, written = false): void {
  const row = ROW_OF[h];
  if (row === undefined || row < 0) return;
  const home = HOME_OF[h];
  if (home === undefined) return;
  const ps = READERS.get(LIST_OF[row])?.get(slotKey(home, attr));
  if (ps === undefined) return;
  ROW_CHANGED?.(row);
  for (const p of [...ps]) {
    if (p.state !== "shared") continue;
    if (written && ROW_OF[p.leader] === row) { fault(p); continue; }
    const x = instanceIn(row, p.home);
    if (x >= 0 && follows(p, x)) { p.own.add(x); p.bindOwn(x); }
  }
}
/** What a State has built into its view while applied (classes/state.ts): its children are not in
 *  the view's child list, so a walk over a row reaches them through the State. */
// (hoisted: provided while this module may still be loading)
// eslint-disable-next-line no-var
var STATE_BUILT: ((h: Handle) => readonly Handle[]) | undefined;
export function provideStateBuilt(f: (h: Handle) => readonly Handle[]): void { STATE_BUILT = f; }
const NONE_BUILT: readonly Handle[] = [];
const stateBuilt = (h: Handle): readonly Handle[] => STATE_BUILT?.(h) ?? NONE_BUILT;

/** The instance of `home`'s slot in `row` (a row is a few handles: a walk). */
function instanceIn(row: Handle, home: TemplatePlans): Handle {
  const find = (x: Handle): Handle => {
    // (a row discarded earlier in this settle, its check still queued: nothing of it is there)
    if (!alive(x)) return -1;
    if (HOME_OF[x] === home) return x;
    for (const k of kids[x]) if (k >= 0 && ROW_OF[k] === row) { const r = find(k); if (r >= 0) return r; }
    for (const m of membersOf(x)) if (ROW_OF[m] === row) { const r = find(m); if (r >= 0) return r; }
    for (const k of stateBuilt(x)) if (ROW_OF[k] === row) { const r = find(k); if (r >= 0) return r; }
    return -1;
  };
  return find(row);
}
function forEachTemplateIn(row: Handle, t: Template, f: (x: Handle) => boolean | void): boolean {
  const walk = (x: Handle): boolean => {
    if (!alive(x)) return false;
    if (tmplOf[x] === t && f(x) === true) return true;
    for (const k of kids[x]) if (k >= 0 && ROW_OF[k] === row && walk(k)) return true;
    for (const m of membersOf(x)) if (ROW_OF[m] === row && walk(m)) return true;
    for (const k of stateBuilt(x)) if (ROW_OF[k] === row && walk(k)) return true;
    return false;
  };
  return walk(row);
}

// ── plans ────────────────────────────────────────────────────────────────────────────────────

/** The plan for `h`'s rule `key` (a template rule's index, or a class rule's attribute), or null
 *  when there is none yet (`h` will lead). Asking decides a pending plan. `h` must be in a row. */
export function planFor(h: Handle, key: string): Plan | null {
  if (OWN_ROW[ROW_OF[h]] === true) return null;
  const home = HOME_OF[h];
  if (home === undefined) return null;
  const p = home.plans.get(key);
  // (a leader gone before its hand-on — handed on at the settle's close, leaderGone; an exit motion's
  // held row goes when the motion rests, outside any settle — leaves nothing to follow: this instance
  // leads afresh)
  // (an instance built while it waits leads afresh, and stays out of the old plan: the hand-on
  // neither copies into it nor makes it the old plan's leader — unless it is going down with its
  // list, built in the teardown: it follows as it would, and runs nothing on a tree half taken down)
  if (p !== undefined && p.orphan === true && !going(h)) { p.own.add(h); return null; }
  if (p === undefined || !alive(p.leader)) return null;
  if (p.state === "pending") decide(p);
  return p;
}

/** `h` leads the plan for `key` with its rule (pending until another instance asks). */
export function lead(h: Handle, key: string, rule: number, attr: string, bindOwn: (h: Handle) => number): void {
  // ROWS DO NOT SHARE (2026-12-18): every row binds its own rules, as every other view does. Sharing
  // is off in every build — no row leads, so nothing below has a plan to act on — and stays in the
  // source, behind a development switch (DECLARE_SHARE=on), for measuring what replaces it
  // (docs/system-design/engine-acceptance.md).
  if (SHARE_MODE === "off" || OWN_ROW[ROW_OF[h]] === true) return;
  const home = HOME_OF[h];
  if (home === undefined) return;
  const p: Plan = { state: "pending", rule, leader: h, attr, own: new Set(), bindOwn, home, key };
  home.plans.set(key, p);
  PLAN_OF_RULE[rule] = p;
}

/** A pending plan decided by what its leader's rule read. */
function decide(p: Plan): void {
  const row = ROW_OF[p.leader];
  p.state = "shared";   // (provisionally: a rule reading its own attribute through a cycle is not asked twice)
  for (const c of kernel().deps(p.rule)) if (variesByRow(c, row)) { p.state = "own"; PLAN_OF_RULE[p.rule] = undefined; return; }
  noteReads(p);
}

/** `h` follows a shared plan: it takes the leader's value now (and every later one: landedRule). */
/** `h` follows plan `p`: it takes the leader's value (planFor gives no plan whose leader is gone). */
export function follow(h: Handle, p: Plan): void {
  // (its row has gone its own way: a rule of its own, not the leader's value)
  if (OWN_ROW[ROW_OF[h]] === true && h !== p.leader) { p.own.add(h); p.bindOwn(h); return; }
  // (a leader whose rule has not run yet — its view waits to be shown, its formulas with it — runs it
  // now: a follower takes the leader's value, and there is none until it has run)
  if (alive(p.leader)) { RUN_DUE?.(p.rule); copy(p, h); }
}
/** rules.ts: rule `id` run now if its first run is still to come. */
// eslint-disable-next-line no-var
var RUN_DUE: ((id: number) => void) | undefined;
export function provideRunDue(f: (id: number) => void): void { RUN_DUE = f; }

const follows = (p: Plan, f: Handle): boolean => f !== p.leader && !p.own.has(f) && alive(f) && OWN_ROW[ROW_OF[f]] !== true;

/** The leader's value of the plan's attribute, into `f`. */
function copy(p: Plan, f: Handle): void {
  const from = attrCell(p.leader, p.attr), to = attrCell(f, p.attr);
  if (from >= 0 && to >= 0) {
    if (table[to] === table[from] && nulls[to] === nulls[from]) return;
    table[to] = table[from]; nulls[to] = nulls[from];
    touchCell(to);
    putLater(f, p.attr);
    return;
  }
  // a value that is not a number (a Text's style, a padding): the same value, landed as the rule's
  // own landing would land it — read and landed untracked: a copy is the engine's bookkeeping, done
  // inside whatever rule is running (a list's, building this row), and none of its reads is that
  // rule's (a `centerY` read here is the row's height, and a list subscribed to its rows' heights
  // rebuilt them as they landed, without end)
  untracked(() => landSide(f, p.attr, valueOf(p.leader, p.attr)));
}

/** Rule `id` computed `n` (rules.ts; for a block attribute, the number the kernel will store — null
 *  through its body-null byte): a shared plan's followers take it. */
export function landedRule(id: number, n: number): void {
  const p = PLAN_OF_RULE[id];
  if (p === undefined || p.state !== "shared") return;
  const isNull = attrCell(p.leader, p.attr) >= 0 && kernelBodyNull();
  armCheck(p);
  // (while its followers are being built — none on the page yet — it goes to them at once, so they
  // are shown with it; once they are shown it waits for the check, at the settle's close and before any change is reported: a
  // run that now reads something of the leader's own row faults the plan instead, and a follower
  // never shows the leader's value for a moment)
  // (only a follower on the page waits: one not shown — a row being built, which has no value yet
  // and whose own formulas may read this one as they run — takes it now. Should the check fault the
  // plan, each binds its own rule and works its own value out)
  let shownFollower = false;
  for (const f of p.home.instances) if (f !== p.leader && RD !== null && RD.has(f)) { shownFollower = true; break; }
  if (!shownFollower) { copyToFollowers(p, n, isNull); return; }
  copyToFollowers(p, n, isNull, (f) => RD === null || !RD.has(f));
  PENDING.set(p, { n, isNull });
}
/** The value each shared plan's leader last landed, waiting for its check. */
const PENDING = new Map<Plan, { n: number; isNull: boolean }>();
function copyToFollowers(p: Plan, n: number, isNull: boolean, only?: (f: Handle) => boolean): void {
  const block = attrCell(p.leader, p.attr) >= 0;
  for (const f of p.home.instances) {
    if (only !== undefined && !only(f)) continue;
    // (an instance in a row gone its own way that holds no rule of its own yet — made while the row
    // was going, before its walk could reach it: a State's child whose onInit wrote — binds it now)
    if (f !== p.leader && !p.own.has(f) && alive(f) && OWN_ROW[ROW_OF[f]] === true) { p.own.add(f); p.bindOwn(f); continue; }
    if (!follows(p, f)) continue;
    if (!block) { copy(p, f); continue; }
    const to = attrCell(f, p.attr);
    if (to < 0) continue;
    if (table[to] === n && nulls[to] === (isNull ? 1 : 0)) continue;
    table[to] = n; nulls[to] = isNull ? 1 : 0;
    touchCell(to);
    putLater(f, p.attr);   // (the kernel's landing writes the leader's to its host; a follower's, here)
  }
}
/** Whether the running body answered null (the kernel's body-null byte). */
const kernelBodyNull = (): boolean => (kernel() as unknown as { bodyNull?: Uint8Array }).bodyNull?.[0] === 1;
export function planOfRule(id: number): Plan | undefined { return PLAN_OF_RULE[id]; }
/** The rules `h` takes its values from: the shared plans it follows, each led by another row. */
export function followedRules(h: Handle): number[] {
  const home = HOME_OF[h];
  if (home === undefined) return [];
  const out: number[] = [];
  for (const p of home.plans.values()) if (p.state === "shared" && follows(p, h)) out.push(p.rule);
  return out;
}

// ── faults ───────────────────────────────────────────────────────────────────────────────────

const CHECK = new Set<Plan>();
let checkArmed = false;
function armCheck(p: Plan): void {
  CHECK.add(p);
  if (!checkArmed) { checkArmed = true; afterSettle(checkAll); }
}
/** A shared rule that ran this settle and now read something of its row: each instance its own. */
function checkAll(): void {
  checkArmed = false;
  const ps = [...CHECK];
  CHECK.clear();
  for (const p of ps) {
    // (a leader taken down in the settle: its plan is handed on, not checked — leaderGone)
    if (p.state !== "shared" || p.orphan === true || !alive(p.leader)) { PENDING.delete(p); continue; }
    const row = ROW_OF[p.leader];
    let varies = false;
    for (const c of kernel().deps(p.rule)) if (variesByRow(c, row)) { varies = true; break; }
    const pend = PENDING.get(p);
    PENDING.delete(p);
    if (varies) fault(p);
    else { noteReads(p); if (pend !== undefined) copyToFollowers(p, pend.n, pend.isNull); }   // (what it read this time, too)
  }
}
function fault(p: Plan): void {
  p.state = "own";
  PLAN_OF_RULE[p.rule] = undefined;
  for (const f of p.home.instances) if (follows(p, f)) { p.own.add(f); p.bindOwn(f); }
}

/** Has script written `h`'s `attr`? (tooling: what a node holds of its own) */
export const scriptHasWritten = (h: Handle, attr: string): boolean => SCRIPT_WROTE[h]?.has(attr) === true;

/** Script wrote `h`'s `attr` (objects.ts): in a row, the row goes its own way — every plan its views
 *  follow binds their own rules (what they read may now differ from the leader's). */
/** Rows armed for TOUCH (a windowed list's, once built): a script's write anywhere in one after
 *  that is the person's doing — state the record cannot rebuild — and the row is kept, never parked
 *  or let go (main's divergence, materialization.md §2). */
const ARMED_ROW = new Set<Handle>();
const TOUCHED = new Set<Handle>();
onForget((h) => { ARMED_ROW.delete(h); TOUCHED.delete(h); });
/** Arm `row` (afresh: a re-pointed row starts untouched). */
export function armRow(row: Handle): void { ARMED_ROW.add(row); TOUCHED.delete(row); }
export const rowTouched = (row: Handle): boolean => TOUCHED.has(row);

export function scriptWrote(h: Handle, attr: string): void {
  (SCRIPT_WROTE[h] ??= new Set()).add(attr);
  if (ARMED_ROW.size > 0) for (let x = h; x >= 0; x = parentOf[x]) if (ARMED_ROW.has(x)) TOUCHED.add(x);
  const row = ROW_OF[h];
  if (row === undefined || row < 0) return;
  ROW_CHANGED?.(row);
  // (a plan's LEADER written there — a State over it, a script — no longer holds its rule's value:
  // the rows that copy it bind their own)
  const led = HOME_OF[h]?.plans;
  if (led !== undefined) for (const p of led.values()) {
    if (p.leader !== h || p.attr !== attr) continue;
    if (p.state === "shared") fault(p);
    else if (p.state === "pending") { p.state = "own"; PLAN_OF_RULE[p.rule] = undefined; }
  }
  if (OWN_ROW[row] === true) return;
  const each = (x: Handle): void => {
    if (ROW_OF[x] !== row) return;
    const home = HOME_OF[x];
    // (a plan still pending — its leader ran, no second row has asked yet — too: once this row is its
    // own, nothing would copy the leader's value into it, and it would hold no rule either)
    if (home !== undefined) for (const p of home.plans.values()) if ((p.state === "shared" || p.state === "pending") && follows(p, x)) { p.own.add(x); p.bindOwn(x); }
    for (const k of kids[x]) if (k >= 0) each(k);
    for (const m of membersOf(x)) each(m);
    for (const k of stateBuilt(x)) each(k);
  };
  each(row);
  OWN_ROW[row] = true;
}

// ── what others share by a row ───────────────────────────────────────────────────────────────

/** The slot's entry in the list `h` is a row's view of (what a row's views share by), or null:
 *  `h` is in no row. */
export function rowHomeOf(h: Handle): object | null {
  const row = ROW_OF[h];
  return row === undefined || row < 0 ? null : (HOME_OF[h] ?? null);
}
/** The row `h` is in (-1: none). */
export const rowOf = (h: Handle): Handle => ROW_OF[h] ?? -1;
/** Did rule `id`, run for `h`, read nothing of `h`'s own row (every row would answer the same)? */
export function readsNothingOfRow(id: number, h: Handle): boolean {
  const row = ROW_OF[h];
  if (row === undefined || row < 0 || id < 0) return false;
  for (const c of kernel().deps(id)) if (variesByRow(c, row)) return false;
  return true;
}
/** Told when something of a row is written (a script, an animator, a layout's write): what others
 *  share across rows by the plans' own rule is that row's own from then on. */
let ROW_CHANGED: ((row: Handle) => void) | null = null;
export function onRowChanged(f: ((row: Handle) => void) | null): void { ROW_CHANGED = f; }

/** Has script written `h`'s `attr`? */
export function wroteByScript(h: Handle, attr: string): boolean { return SCRIPT_WROTE[h]?.has(attr) === true; }

/** `h` wrote its own `attr` (values.ts write): it no longer follows that attribute's plan. */
export function wroteOwn(h: Handle, attr: string): void {
  if (!inARow(h)) return;
  (WROTE[h] ??= new Set()).add(attr);
  const home = HOME_OF[h];
  if (home === undefined) return;
  for (const p of home.plans.values()) if (p.attr === attr && p.leader !== h) p.own.add(h);
}

/** `h` is going (its discard): out of its slot's instances and every plan's exceptions; a list
 *  going takes its plans. */
onForget((h) => {
  const home = HOME_OF[h];
  if (home !== undefined) {
    const inst = home.instances, i = INST_AT[h];
    if (i !== undefined && inst[i] === h) {
      const last = inst[inst.length - 1];
      inst[i] = last; INST_AT[last] = i;
      inst.pop();
    }
    for (const p of home.plans.values()) p.own.delete(h);
  }
  HOME_OF[h] = undefined;
  ROW_OF[h] = -1;
  SCRIPT_WROTE[h] = undefined; WROTE[h] = undefined;
  OWN_ROW[h] = undefined;
  PLANS.delete(h);
  READERS.delete(h);
});

/** A leader's rule is going with it (rules.ts dropRules): its plan passes to another instance that
 *  follows it, which binds the rule; with none, the plan is dropped (the next row leads afresh). */
export function leaderGone(rule: number): void {
  const p = PLAN_OF_RULE[rule];
  if (p === undefined) return;
  PLAN_OF_RULE[rule] = undefined;
  p.orphan = true;
  // (handed on once the settle is over: a list going down row by row would otherwise bind a rule
  // for each row it is about to take down too; until then the followers keep what they hold)
  ORPHANS.add(p);
  if (!orphansArmed) { orphansArmed = true; afterSettle(handOn); }
}
const ORPHANS = new Set<Plan>();
let orphansArmed = false;
function handOn(): void {
  orphansArmed = false;
  const ps = [...ORPHANS];
  ORPHANS.clear();
  for (const p of ps) handOnPlan(p);
}
function handOnPlan(p: Plan): void {
  const old = p.leader;
  for (const f of p.home.instances) {
    // (a row already taken down — its list going down row by row — is never the new leader: a rule
    // bound to it would outlive it, and run as whatever view is given its handle next)
    // (nor one going down with it: its rule would run against a tree half taken down)
    if (f === old || !alive(f) || going(f) || !follows(p, f)) continue;
    p.leader = f;
    p.orphan = false;
    p.rule = p.bindOwn(f);
    PLAN_OF_RULE[p.rule] = p;
    // (its first run landed before the plan knew it: the followers take its value now)
    for (const g of p.home.instances) if (alive(g) && follows(p, g)) copy(p, g);
    return;
  }
  // (an instance built meanwhile may lead a new plan under the same key: that one stays)
  if (p.home.plans.get(p.key) === p) p.home.plans.delete(p.key);
}


// ── checking what rows share (a test's switch) ──────────────────────────────────────────────
// DECLARE_SHARE (Node) or `globalThis.__declareShare` (a page, set before the runtime loads):
//   "off" (the default, and every shipping build) — no plan: every row binds its own rules;
//   "on" — rows share a rule while what it reads is the same in each (for measuring: not shipped);
//   "audit" — shared, and at the close of every settle each shared rule is worked out again for every
//     row that follows it and compared with what that row was given. A difference is a row showing
//     another row's answer: said, and kept in `globalThis.__declareShareAudit`.
// (a switch for developing the runtime: in a plain `tsc` build — the tests' — and a `--marks` build;
// every shipping bundle defines the flag false, and it, the audit and its strings leave: build-flags.d.ts)
const SHARE_MODE: string = (typeof __DECLARE_DEV_SWITCHES__ === "undefined" || __DECLARE_DEV_SWITCHES__)
  ? (globalThis as { __declareShare?: string }).__declareShare
    ?? (typeof process !== "undefined" ? (process as { env?: Record<string, string | undefined> }).env?.DECLARE_SHARE : undefined) ?? "off"
  : "off";
const STRICT: boolean = (typeof __DECLARE_DEV_SWITCHES__ === "undefined" || __DECLARE_DEV_SWITCHES__) && (SHARE_MODE === "strict" || SHARE_MODE === "strict-audit");
/** rules.ts: rule `rule`'s answer for `h` (its plan's key), worked out now, read untracked. */
// eslint-disable-next-line no-var
var ANSWER_FOR: ((rule: number, key: string, h: Handle) => unknown) | undefined;
// eslint-disable-next-line no-var
var LABEL_OF: ((h: Handle) => string) | undefined;
export function provideShareAudit(answer: (rule: number, key: string, h: Handle) => unknown, label: (h: Handle) => string): void {
  ANSWER_FOR = answer; LABEL_OF = label;
}
const sameAnswer = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-9;
  if (typeof a === "boolean" || typeof b === "boolean") return Number(a) === Number(b);
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
};
function auditShared(): void {
  const found = ((globalThis as { __declareShareAudit?: string[] }).__declareShareAudit ??= []);
  const seen = new Set<Plan>();
  for (const p of PLAN_OF_RULE) {
    if (p === undefined || seen.has(p) || p.state !== "shared" || p.orphan === true || !alive(p.leader)) continue;
    seen.add(p);
    for (const f of p.home.instances) {
      if (!follows(p, f) || going(f)) continue;
      let want: unknown;
      try { want = untracked(() => ANSWER_FOR!(p.rule, p.key, f)); } catch { continue; }
      const has = valueOf(f, p.attr);
      if (sameAnswer(want, has)) continue;
      const msg = `${LABEL_OF?.(f) ?? f}.${p.attr} shows ${JSON.stringify(has)} from its list's shared rule; its own rule answers ${JSON.stringify(want)} (leader ${LABEL_OF?.(p.leader) ?? p.leader})`;
      if (!found.includes(msg)) { found.push(msg); console.error(`[Declare] row sharing: ${msg}`); }
    }
  }
}
if ((typeof __DECLARE_DEV_SWITCHES__ === "undefined" || __DECLARE_DEV_SWITCHES__) && (SHARE_MODE === "audit" || SHARE_MODE === "strict-audit")) {
  setSettledHook(() => { if (ANSWER_FOR !== undefined) auditShared(); });
  // (a test run's findings, gathered across its processes: DECLARE_SHARE_OUT names a file to add them to)
  const out = typeof process !== "undefined" ? (process as { env?: Record<string, string | undefined> }).env?.DECLARE_SHARE_OUT : undefined;
  if (out !== undefined && typeof (process as { on?: unknown }).on === "function") {
    (process as unknown as { on(e: string, f: () => void): void }).on("exit", () => {
      const found = (globalThis as { __declareShareAudit?: string[] }).__declareShareAudit ?? [];
      const fs = (process as unknown as { getBuiltinModule?(m: string): { appendFileSync(p: string, s: string): void } }).getBuiltinModule?.("node:fs");
      if (found.length > 0 && fs !== undefined) fs.appendFileSync(out, found.map((m) => m + "\t" + (process.argv[1] ?? "")).join("\n") + "\n");
    });
  }
}
