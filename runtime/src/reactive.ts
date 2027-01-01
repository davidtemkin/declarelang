// The reactive core — what a `{ }` constraint *is* at runtime: a standing
// computation whose dependencies are exactly what it read last time it ran,
// and a scheduler that re-runs invalidated computations once per update, in
// batch, before the backends' rAF paint. Percent lengths, Text auto-sizing,
// and draw re-recording all ride this one mechanism. There is no polling
// anywhere: an idle graph is inert data.
//
// SINCE THE KERNEL (docs/system-design/kernel.md): the graph, the queues and
// the settle live in kernel/src/kernel.c, one C source compiled to
// WebAssembly and loaded by every host the same way (kernel-loader.ts). This
// module is the JS face of it: a Cell is a kernel cell id, a Constraint is a
// kernel rule id, and the semantics — batching, FIFO with re-queue, the two
// phases, the equality gate, one owner per slot, the cycle guard, the close —
// are the kernel's, pinned by kernel/test against the previous JS core.
//
// What stays here: the bodies (compute/apply are JS closures the kernel calls
// back into), afterSettle's step list, observe(), and the error prose. The
// tracking path (a constraint discovering its reads) is a DYNAMIC kernel rule:
// while it runs, `active` is its id and every Cell.track() links an edge; the
// prewired path (compiler-extracted read sets) is a BODY rule with edges fixed
// at wire time, exactly as before.
//
// The kernel loads asynchronously once per host (`kernelReady()`); every
// program entry awaits it before instantiating. Cells and constraints made
// before that (a module-level Cell) allocate their ids lazily.

import { phasesOn, phased, registerPhaseHooks, wrapMethods } from "./phase-timer.js";
import { noteFailure } from "./metric-sources.js";
import { DeclareError, inLibraryWhere, writtenAt, diag } from "./errors.js";
import { chainRunners, endChangeChain, fireChanges } from "./change-event.js";
import {
  instantiateKernel, instantiateKernelSync, instantiateKernelNative, hasNativeKernel, decodeWasm, latin1Bytes, emptyImage,
  KERNEL_ERR, KERNEL_KIND, KERNEL_FLAG, KERNEL_STATE, KERNEL_TRACK, CELL_KIND,
  type Kernel, type KernelCaps, type KernelHost,
} from "./kernel-loader.js";
import { KERNEL_WASM_LATIN1 } from "./kernel-wasm.js";
import { instantiateKernelJS as kernelJS } from "./kernel-js.js";
import type { instantiateKernelJS } from "./kernel-js.js";
import { traceKernel, traceTarget, type Trace } from "./kernel-trace.js";

// ── the kernel instance ─────────────────────────────────────────────────────

let K: Kernel | null = null;
let loading: Promise<Kernel> | null = null;
/** The slot table, as a LIVE binding: attributes.ts reads numeric slots
 *  straight off it (`table[cell]`), no call in between. Empty until load. */
export let table: Float64Array = new Float64Array(0);
/** The NULL flag per cell, beside the table (1: the slot holds null; its
 *  number is 0). Read only for a nullable slot (attributes.ts). */
export let nulls: Uint8Array = new Uint8Array(0);
/** The kernel's active-rule word (−1 = no DYNAMIC rule running) and the
 *  probe collector, exported so a getter's tracking check is two reads and
 *  no call: `S.collecting !== null || ACTIVE[0] >= 0`. */
export let ACTIVE: Int32Array = new Int32Array([-1]);
export const S: { collecting: Set<number> | null } = { collecting: null };
/** The write ring (kernel-loader.ts): `touchCell` appends a changed cell. */
let ring: Uint32Array = new Uint32Array(0);
let trackRing: Uint32Array = new Uint32Array(0);
// build-flags.d.ts: the guard names the defined identifier so a shipping bundle folds it out
const NO_RING = typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && (globalThis as { __declareNoTrackRing?: boolean }).__declareNoTrackRing === true;
/** A/B switch (profiling): settle even when a write wakes nobody (the old behavior). */
const SETTLE_EMPTY = typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && (globalThis as { __declareSettleEmpty?: boolean }).__declareSettleEmpty === true;
let trackCount: Uint32Array = new Uint32Array(1);
let trackCap = 0;
let ringCount: Uint32Array = new Uint32Array(1);
let ringCap = 0;

/** A cell changed (the host stored the value itself): queue its wake. The
 *  kernel drains the ring before it runs anything; outside a settle we arm
 *  the microtask ourselves, exactly as a kernel write would have. */
export function touchCell(cell: number): void {
  writeGen++;
  if (traceHook !== null) traceHook.touched(cell, inSettle);
  profileWrites++;
  // NOBODY LISTENS, nothing to wake: outside a settle, a write to a cell no
  // rule subscribes to schedules nothing (it was an empty settle — ~400 of
  // 750 in a weather-city window). A rule that subscribes later reads the
  // stored value when it runs. Inside a settle the ring is drained anyway.
  if (!inSettle && !SETTLE_EMPTY && !K!.listened(cell)) return;
  // THE WRITER, AS IT WRITES: a cell a rule's run writes (a value it lands off the table, the data it
  // fills, a view's place it gives) has that rule as its writer when nothing has named one, so the
  // settle's pull runs that rule before any reader of the cell. Found at the write — no kind of cell
  // is left to be named by hand (kernel.c pull_owner)
  if (ACTIVE[0] >= 0 && inSettle && K!.owner(cell) < 0 && K!.writer(cell) < 0) K!.setWriter(cell, ACTIVE[0]);
  if (ringCount[0] >= ringCap) K!.flush();
  ring[ringCount[0]++] = cell;
  if (!inSettle) schedule();
}

/** THE OPENING CAPACITIES, the same for every kernel (WebAssembly, the Mac's
 *  native one, the JavaScript one). An opening size, not a ceiling: each kernel
 *  doubles a table on demand (kernel-loader.ts `reserve`, kernel-js.ts `grow`).
 *  Reserved, not touched — a table's memory is written only as it is handed out,
 *  so a small program pays for what it uses. The corpus's largest program holds
 *  ~24K cells and ~2K rules at boot; these open at forty times that. */
const DEFAULT_CAPS: Required<KernelCaps> = { extra_elems: 1 << 16, extra_cells: 1 << 20, extra_rules: 1 << 17, dyn_edges: 1 << 19, ring: 1 << 16, code_words: 1 << 18, consts: 1 << 14, track_ring: 1 << 14 };

/** Every live Constraint by kernel rule id — the body callback's lookup. */
const RULES: Array<Constraint | null> = [];

/** Every live rule, for the walks that ask whose each is (a report, the sweep). */
export function eachRule(f: (c: Constraint) => void): void { for (const c of RULES) if (c != null) f(c); }
/** The Constraint standing behind a kernel rule id (a cell's `owner`), for
 *  tooling that names what wrote a value — the wake trace. */
/** Does a constraint still own the slot behind a kernel cell? attributes.ts
 *  installs the answer (the slot's owner); until it does, every claim stands. */
let stillOwns: (c: Constraint, cell: number) => boolean = () => true;
export function setOwnershipCheck(check: (c: Constraint, cell: number) => boolean): void { stillOwns = check; }
export function constraintOfRule(id: number): Constraint | null { return id >= 0 ? RULES[id] ?? null : null; }

/** The loop a cycling rule is on, in the order its values flow — each rule by
 *  its label and where it is — found from what each rule last read and which
 *  rule writes each cell it read. "Depends on its own output" says there is a
 *  loop; this says which, so a layout's author can see which size feeds back.
 *  Only on an error: nothing is kept for it otherwise. Null when the reads
 *  don't lead back (a loop through a JS write no rule owns). */
function cycleLoop(start: number): string | null {
  if (K === null) return null;
  // The rules that kept running in this settle are where the loop is: those
  // that ran close to the limit. Looked for among them first, the loop is the
  // one that ran, whatever rule happened to reach the limit (often one
  // downstream of it, reading what the loop keeps changing).
  const hot = new Set<number>();
  RULES.forEach((c, id) => { if (c != null && K!.runs(id) >= CYCLE_LIMIT / 2) hot.add(id); });
  const writer = new Map<number, number>();
  RULES.forEach((c, id) => { if (c != null) for (const cell of c.ownedCells()) writer.set(cell, id); });
  // (a cell's writer: a constraint's, the kernel's owner, else the rule whose target it is — an engine
  // rule that owns nothing, a program's formula, is the loop's link as well)
  const writerOf = (cell: number): number | undefined => writer.get(cell) ?? (K!.owner(cell) >= 0 ? K!.owner(cell) : K!.writer(cell) >= 0 ? K!.writer(cell) : undefined);
  // the rules whose outputs a rule reads: what feeds it
  const feeds = (r: number): number[] => {
    const out: number[] = [];
    for (const cell of K!.deps(r)) { const w = writerOf(cell); if (w !== undefined && w !== r) out.push(w); }
    return out;
  };
  // A loop among the rules that feed it, or through it: the rule that hit the
  // limit can be downstream of the loop (a layout reading two widths that feed
  // each other), so any loop upstream is the answer, nearest first.
  let state = new Map<number, 1 | 2>();   // 1 on the path, 2 done
  const path: number[] = [];
  let found: number[] | null = null;
  const visit = (r: number, only: Set<number> | null): void => {
    if (found !== null || state.size > 2000) return;
    state.set(r, 1); path.push(r);
    for (const w of feeds(r)) {
      if (found !== null) break;
      if (only !== null && !only.has(w)) continue;
      if (state.get(w) === 1) { found = path.slice(path.indexOf(w)); break; }
      if (!state.has(w)) visit(w, only);
    }
    path.pop(); state.set(r, 2);
  };
  for (const h of hot) { if (found !== null) break; state = new Map(); visit(h, hot); }
  if (found === null) { state = new Map(); visit(start, null); }
  if (found === null) return null;
  // in the order values flow: each feeds the next (the path runs reader → writer)
  const flow = [...(found as number[])].reverse();
  flow.push(flow[0]);
  const name = (id: number): string => {
    const c = RULES[id];
    if (c == null) return "a value the runtime computes";
    const at = c.owner != null ? addressOf?.(c.owner) ?? null : null;
    return `${c.label}${at !== null ? ` (at ${at})` : ""}`;
  };
  return flow.map(name).join(" → ");
}

// ── the wake trace's seam ───────────────────────────────────────────────────
// A recorder, installed only while someone is reading (wake-trace.ts): told
// of every JS-side wake (touchCell), the open and close of every settle, and
// the label of whatever ran user code last. One null check on each path when
// nobody listens.
export interface TraceHook {
  touched(cell: number, inSettle: boolean): void;
  /** A JS-store write landed (a slot holding no number: a string, a record). */
  wrote(self: object, name: string, from: unknown, to: unknown, inSettle: boolean): void;
  before(): void;
  after(runs: number): void;
  origin(label: string, node: object | null): void;
}
let traceHook: TraceHook | null = null;
export function setTraceHook(h: TraceHook | null): void { traceHook = h; }

// ── the profiler's seam (profile.ts) ──────────────────────────────────────────
// Installed only while someone profiles; one null check on each path otherwise.
// Told of every rule run the host makes (a rule's own body: a constraint, a
// layout's place(), a draw()), how long it took and whether what it produced
// changed anything, of every node built and torn down, of the settle around
// them, and of what ran user code last — the turn's cause.
export interface ProfileHook {
  /** An activity opens: a rule run, a handler, building a view, attaching one.
   *  Activities nest; each one's time is reported exclusive of those inside it. */
  begin(): void;
  ran(rule: Constraint, ms: number, changed: boolean): void;
  /** An activity that was not a rule closes: `kind` names it, `label` says whose. */
  spent(kind: ProfileActivity, label: string, ms: number): void;
  /** A drawing was rasterized into its canvas: whose, the recording, its pixel
   *  size, and the script's share of the time (the GPU's comes later, out of sight). */
  rastered(owner: object | undefined, list: object, w: number, h: number, ms: number, transform: readonly number[]): void;
  built(node: object): void;
  discarded(node: object): void;
  before(): void;
  after(kernelRuns: number): void;
  origin(label: string, node: object | null): void;
  /** A write outside any settle armed one: when nothing has named the cause,
   *  the profiler looks for the program's code on the stack (a callback). */
  armed(): void;
  /** A request leaves: a data source's fetch or an image's load, for `node`, of
   *  `url`. Answers an id for `answered` (−1: not recorded). */
  request(kind: "data" | "image", node: object, url: string): number;
  /** That request's answer arrived (`ok`), `bytes` long when known. */
  answered(id: number, ok: boolean, bytes: number): void;
}
export type ProfileActivity = "handler" | "build" | "attach" | "install";
export let profileHook: ProfileHook | null = null;
export function setProfileHook(h: ProfileHook | null): void { profileHook = h; }
/** Writes that changed a value, counted while a rule runs: what tells a rule
 *  that produced something new from one that produced what was there. */
let profileWrites = 0;
export function noteWrite(self: object, name: string, from: unknown, to: unknown): void {
  writeGen++;
  if (traceHook !== null) traceHook.wrote(self, name, from, to, inSettle);
  profileWrites++;
}
/** A rule produced something new that is not a slot's value (a drawing handed to
 *  its surface): counted as a change, as a write that changed a value is. */
export function noteEffect(): void { profileWrites++; }
/** Name the user code about to run — a handler, a tick, an arrival — so the
 *  settle its writes open can say what opened it. `node` is whose code it is,
 *  so a reader sharing the runtime with the subject can keep the subject's. */
export function noteOrigin(label: string, node: object | null = null): void {
  if (traceHook !== null) traceHook.origin(label, node);
  if (profileHook !== null) profileHook.origin(label, node);
  if (originHook !== null) originHook(label);
}
/** Whether anyone reads causes (noteOrigin): a label costly to build is built only then. */
export function originWanted(): boolean {
  return traceHook !== null || profileHook !== null || originHook !== null;
}
/** A request leaving, for the profiler (ProfileHook.request): its id, −1 unrecorded. */
export function profileRequest(kind: "data" | "image", node: object, url: string): number {
  return profileHook !== null ? profileHook.request(kind, node, url) : -1;
}
/** Its answer arriving. */
export function profileAnswered(id: number, ok: boolean, bytes = 0): void {
  if (id >= 0 && profileHook !== null) profileHook.answered(id, ok, bytes);
}
/** Told the label of the user code about to run, as the hooks above are:
 *  installed by RuntimeMetrics (when the build carries it), which names the
 *  handlers that ran inside a slow input. */
let originHook: ((label: string) => void) | null = null;
export function setOriginHook(h: ((label: string) => void) | null): void { originHook = h; }
/** An exception raised inside a step, a change handler, or a nested body: the
 *  kernel is told to abort (a step, a handler), the settle unwinds cleanly on
 *  its side, and this is thrown from settle() (or run()) on ours. */
let pendingError: unknown = null;
/** The first exception a SETTLE-DRIVEN body raised in this settle. Kept apart
 *  from pendingError so a nested run()'s rethrow() later in the same settle
 *  cannot hand it to an unrelated body; settle() throws it once the settle has
 *  finished everything else. */
let settleError: unknown = null;
let scheduled = false;
let inSettle = false;
/** Is a settle running now (a rule body, a step, a change handler)? */
export function isSettling(): boolean { return inSettle; }
/** Settle now, unless a settle is under way (it will reach what was just written): what a host's
 *  event, a frame or a load does after it writes. */
export function settleIfIdle(): void { if (!inSettle) settle(); }
let stepsRan = false;

/** The engine's rules (runtime/src/engine/rules.ts) are records, not Constraint objects: their
 *  bodies are run by the engine's dispatcher, by rule id. */
let engineBody: ((rule: number) => number) | null = null;
export function setEngineBody(f: (rule: number) => number): void { engineBody = f; }
/** What an engine rule is to the profiler (its label, owner, source; the cell it lands in), given
 *  by the engine while a profile records. */
export type EngineRuleDesc = { rule: { label: string; owner: object | null; pushes: boolean; source: string | null; sourcePos: { line: number; col?: number; file?: string } | null; readonly deps: readonly number[] }; cell: number };
let engineRuleOf: ((rule: number) => EngineRuleDesc | null) | null = null;
/** How the engine names a rule for a failure, and the cell it lands in (engine/rules.ts provides). */
let engineRuleLabel: ((rule: number) => string) | null = null;
let engineRuleCell: ((rule: number) => number) | null = null;
export function setEngineRuleNaming(label: (rule: number) => string, cell: (rule: number) => number): void { engineRuleLabel = label; engineRuleCell = cell; }
export function setEngineRuleDescriber(f: ((rule: number) => EngineRuleDesc | null) | null): void { engineRuleOf = f; }
/** An engine rule's body, timed for the profiler (exclusive of what runs inside it). */
function profiledEngineBody(rule: number): number {
  const d = engineRuleOf?.(rule) ?? null;
  profileHook!.begin();
  const t0 = performance.now(), w0 = profileWrites;
  const was = d !== null && d.cell >= 0 ? table[d.cell] : 0;
  let got = was;
  try { got = engineBody!(rule); return got; }
  finally {
    const changed = profileWrites !== w0 || (d !== null && d.cell >= 0 && got !== was && !(got !== got && was !== was));
    if (d !== null) profileHook?.ran(d.rule as never, performance.now() - t0, changed);
  }
}

/** The engine's account of a cycle at one of its rules: the rule's name, and the loop it is in. */
let engineCycle: ((rule: number) => { label: string; loop: string | null }) | null = null;
export function setEngineCycle(f: (rule: number) => { label: string; loop: string | null }): void { engineCycle = f; }

/** An engine rule landing in `target` (a cell, or -1 for one that stores its own result): DYNAMIC,
 *  its reads found as it runs. `yielding`: a default a later owner takes the slot from. `percent`:
 *  a size taken from the parent's, which the parent's own size from its children leaves out. */
export function addEngineRule(target: number, yielding: boolean, percent = false): number {
  const id = need().addRule(target, KERNEL_KIND.DYNAMIC, (yielding ? KERNEL_FLAG.YIELDING : 0) | (percent ? KERNEL_FLAG.PERCENT : 0), []);
  if (id < 0) throw new DeclareError("kernel: out of rules — the program exceeds the runtime's rule capacity");
  return id;
}
/** Run an engine rule now (its first run), as Constraint.run does: under its own tracking, the
 *  outer tracker restored after, a value landed outside a settle pushed at the next one's close. */
export function runEngineRule(id: number): void {
  const k = need();
  outer.push(k.active[0]);
  const prev = S.collecting; S.collecting = null;
  try { k.run(id); } finally { S.collecting = prev; outer.pop(); }
  if (!inSettle) schedule();
  rethrow();
}
/** A program's formula threw on its first run, outside a settle (a view being built): contained as
 *  a settle contains it — named, the attribute keeps its value, settle() throws the first such
 *  error once it has finished — so one bad formula costs that attribute, never the build. */
export function containRuleError(rule: number, e: unknown): void {
  const label = engineRuleLabel?.(rule) ?? `rule ${rule}`;
  console.error(`[Declare] ${label} threw: ${(e as Error)?.message ?? e}`, e);
  noteFailure("rule", label, String((e as Error)?.message ?? e));
  if (settleError === null) settleError = e;
}
/** An engine rule's body answered null for a nullable number: the kernel lands the null. */
export function landNull(): void { K!.bodyNull[0] = 1; }
// (a rule that goes takes its error with it: an error is a rule's last run's, and a rule taken down in
// the settle it threw in — a formula of a view leaving through `exists`, run once more on the values
// it left for — has no last run to report)
export function disposeEngineRule(id: number): void { if (FAILED.size > 0) FAILED.delete(id); need().dispose(id); }

const HOST: KernelHost = {
  body(rule) {
    const c = RULES[rule];
    if (c === null || c === undefined) {
      if (engineBody === null) return 0;
      // an engine rule's body that throws is contained as a constraint's is (below): named, it keeps
      // its last value, the settle goes on, and settle() throws the first error once it has finished
      // — an exception left to unwind through the kernel would leave it mid-settle
      try { const v = profileHook !== null && engineRuleOf !== null ? profiledEngineBody(rule) : engineBody(rule); if (FAILED.size > 0) FAILED.delete(rule); return v; }
      catch (e) {
        if (outer.length > 0) { if (pendingError === null) pendingError = e; }
        else {
          const label = engineRuleLabel?.(rule) ?? `rule ${rule}`;
          FAILED.set(rule, { e, report: () => {
            console.error(`[Declare] ${label} threw: ${(e as Error)?.message ?? e}`, e);
            noteFailure("rule", label, String((e as Error)?.message ?? e));
          } });
        }
        const cell = engineRuleCell?.(rule) ?? -1;
        return cell >= 0 ? table[cell] : 0;
      }
    }
    // PHASE 1 (a draw) runs on settled values, their surfaces included: what the
    // kernel wrote so far (EXPR and kernel-landed rules) is pushed first, as a
    // JS write would have been at write time
    if (c.phase === 1 && pushHook !== null) {
      const d = K!.kdirty();
      if (d.length > 0) pushHook(d);
      // …and that push can retire the view the drawing belongs to (a gate the
      // kernel landed taking its subtree away): a disposed rule does not run
      if (RULES[rule] !== c) return 0;
    }
    try { const v = c.runBody(); if (FAILED.size > 0) FAILED.delete(rule); return v; }
    catch (e) {
      // A body threw. NESTED (entered through a JS run() — a replicator
      // constructing a row inside its own apply): hand the error to that JS
      // caller, which may contain it; rethrow() throws it as run() returns.
      // SETTLE-DRIVEN (no JS between the kernel's loop and this body): the
      // failure is this rule's alone. It is named, it keeps its last value,
      // and the settle goes on — every other rule queued in it still runs, so
      // one throwing rule cannot leave the rules queued behind it holding the
      // values the world is leaving (a theme switch half-applied: whatever
      // updated before the throw switched, everything after kept the old
      // colours, and nothing re-ran them until their own inputs moved again).
      // settle() throws the first such error once the settle has finished.
      // Nothing retries: the rule is not re-queued, so a body that throws on
      // every run throws once per settle that wakes it, never in a loop.
      locate(e, c);
      if (outer.length > 0) { if (pendingError === null) pendingError = e; }
      else {
        const p = c.sourcePos;
        const where = p === null ? "" : ` (${p.file !== undefined ? `${p.file}, ` : ""}line ${p.line}, col ${p.col})`;
        FAILED.set(rule, { e, report: () => {
          console.error(`[Declare] ${c.label}${where} threw: ${(e as Error)?.message ?? e}`, e);
          noteFailure("rule", c.label + where, String((e as Error)?.message ?? e));
          placeError(e, c.label);
        } });
      }
      // a kernel-landed rule's cell keeps its value: the kernel lands what we return
      return c.landedCell >= 0 ? table[c.landedCell] : 0;
    }
  },
  afterSteps() {
    // THE CLOSE opens with the kernel's writes reaching their Surfaces: a JS
    // write pushed at write time, so a step or a change handler below sees
    // surfaces current; the kernel's own writes (EXPR bodies, the visibility
    // rule) get the same standing here, before anything of theirs runs.
    // (a push that throws — a host write, a build it opens — is held for settle() to throw, as a
    // step's is: unwound through the kernel it would leave the kernel mid-settle)
    if (pushHook !== null) { const d = K!.kdirty(); if (d.length > 0) { try { pushHook(d); } catch (e) { if (pendingError === null) pendingError = e; K!.abort(); return false; } } }
    // …and that push can BUILD: a gate the kernel landed (`exists`, a State's
    // `applied`) constructs its views as its value reaches them, here. What the
    // build woke runs before any step does — the kernel goes round again and
    // comes back — so a step finds the new views settled: a field that has
    // just come into existence holds its text when a step focuses it and
    // selects all of it (Ledger run 5: the selection was taken of the empty
    // field, and the person's typing landed after the old text).
    if (after.length === 0) return false;
    if (ringCount[0] > 0 || K!.pending()) return true;
    stepsRan = true;
    const batch = after.splice(0);
    closing = true;
    // (one that throws is its own failure: the rest of the steps are others', and run; the settle goes
    // on to its end, and throws the first of them there)
    for (const step of batch) { try { step(); } catch (e) { if (stepError === null) stepError = { e }; } }
    closing = false;
    return true;
  },
  fireChanges() {
    closing = true;
    try { return fireChanges(); }
    catch (e) { if (pendingError === null) pendingError = e; K!.abort(); return false; }
    finally { closing = false; }
  },
  endChain() { endChangeChain(); },
  decline(rule: number) { const c = RULES[rule]; if (c != null) c.onDecline?.(); else ENGINE_DECLINE?.(rule); },
  error(code, rule) {
    if (pendingError !== null) return;
    if (code === KERNEL_ERR.CYCLE) {
      if (RULES[rule] == null && engineCycle !== null) {
        const d = engineCycle(rule);
        pendingError = new DeclareError(diag`constraint cycle: ${d.label} re-evaluated ${CYCLE_LIMIT} times in one settle — it (transitively) depends on its own output${d.loop !== null ? `. The loop: ${d.loop}` : ""}`);
        return;
      }
      const label = RULES[rule]?.label ?? `rule ${rule}`;
      // where it is, by path: a label names a class, and a program has many Views
      const owner = RULES[rule]?.owner;
      const at = owner != null ? addressOf?.(owner) ?? null : null;
      // the loop itself is what a developer is told: not looked for in a production build
      const loop = typeof __DECLARE_PRODUCTION__ !== "undefined" && __DECLARE_PRODUCTION__ ? null : cycleLoop(rule);
      // A rule of the runtime's own ($-named: hover, focus) reaching the limit is
      // downstream of the loop, reading what it keeps changing: the loop leads.
      const internal = /(^|\.)\$/.test(label);
      pendingError = new DeclareError(internal && loop !== null
        ? diag`constraint cycle: these values kept changing each other and never settled — ${loop}. (${label}, which reads them, reached the limit of ${CYCLE_LIMIT} runs in one settle.)`
        : diag`constraint cycle: ${label}${at !== null ? ` (at ${at})` : ""} re-evaluated ${CYCLE_LIMIT} times in one settle — it (transitively) depends on its own output${loop !== null ? `. The loop: ${loop}` : ""}`
      );
    } else if (code === KERNEL_ERR.AFTER) {
      const runners = chainRunners();
      // (change handlers named in the loop are what is told: a step the runtime ran in the same settle
      // is not the loop)
      pendingError = new DeclareError(stepsRan && runners === ""
        ? diag`afterSettle: steps kept one settle going for ${AFTER_LIMIT} rounds — a step (transitively) registers itself again`
        : diag`onChange: change handlers kept one settle going for ${AFTER_LIMIT} rounds — ${runners !== "" ? runners : "a handler"}: what a handler assigns keeps changing what it tracks. The settle stopped; what was assigned so far stands`);
    } else if (code !== KERNEL_ERR.ABORT) {
      pendingError = new DeclareError(`kernel: settle failed (${code}) at ${RULES[rule]?.label ?? `rule ${rule}`}`);
    }
  },
  schedule() { schedule(); },
};

/** An error a program's body threw with nothing between it and the settle to
 *  contain it says where it came from, as a boot error does: the rule's label
 *  (`Gauge.draw`, `Row.height`) leads its message, and its stack's first line,
 *  so the page error a tool or a console shows has a place. Once per error; a
 *  DeclareError is already worded with its place. */
const PLACED = new WeakSet<object>();
function placeError(e: unknown, label: string): void {
  if (!(e instanceof Error) || e instanceof DeclareError || PLACED.has(e)) return;
  PLACED.add(e);
  const head = `${e.name}: ${e.message}`;
  e.message = `${label.replace(/ \(.*\)$/, "")}: ${e.message}`;
  if (typeof e.stack === "string" && e.stack.startsWith(head)) e.stack = `${e.name}: ${e.message}${e.stack.slice(head.length)}`;
}

/** After any call into the kernel that ran a body: an exception the body
 *  raised propagates NOW, through whatever JS is on the stack — exactly as it
 *  would have without the kernel in between. Inside a settle it stays recorded
 *  so the kernel's abort lands and settle() throws the same error once. */
function rethrow(): void {
  if (pendingError === null) return;
  const e = pendingError;
  pendingError = null;   // ownership passes to whoever catches; an uncaught one reaches the outer body's catch and is recorded again there
  throw e;
}

/** Is a settle on its way — something written outside one (a handler's write) not yet settled? */
export function settlePending(): boolean { return scheduled; }
/** At the settle's close, running what it ran for — its steps, the change handlers — with something
 *  they wrote waiting for the next round? */
export function roundPending(): boolean { return closing && K!.pending(); }
/** The settle's rules have run and its steps or change handlers are running. */
let closing = false;

/** WRITES SO FAR: a count every write moves on (a cell's, a side value's). A value worked out for a
 *  handler's read (rules.ts pull) holds until the next write. */
let writeGen = 0;
export const writesSoFar = (): number => writeGen;
export function bumpWrites(): void { writeGen++; }

function schedule(): void {
  // the profiler names what wrote, though a settle is already on its way (profile.ts armed)
  if (profileHook !== null) profileHook.armed();
  settledSince = false;
  if (scheduled) return;
  scheduled = true;
  // (a settle run in the meantime — a host's own, after the writes that asked for this one — took
  // them, and nothing has asked since: then this one has nothing to do and is not run)
  queueMicrotask(() => { scheduled = false; if (settledSince) return; settle(); });
}
/** A settle ran since the scheduled one was asked for, and nothing has asked for one since. */
let settledSince = false;

/** Load the kernel (once). Every program entry awaits this before it
 *  instantiates anything; a second call answers at once. */
/** THE KERNEL'S BYTES — inline (every shipping build), or a file alongside
 *  this module (a build that defines __DECLARE_INLINE_KERNEL__ false and names
 *  the file — build-flags.d.ts).
 *
 *  INLINE IS THE RULING (2026-09-18). The bytes ride in the bundle, one character
 *  per byte (kernel-wasm.ts), read back with no table, and there is no request
 *  between the bundle and first paint. The sidecar form saved those
 *  bytes and cost a round trip on the boot path — +50–150 ms per app on a real
 *  iPad over Wi-Fi, with Safari re-requesting the file despite the page's
 *  preload. It stays as a build option, not a default.
 *
 *  Either way the bytes are checked (magic, and the exact length for a file)
 *  before the engine sees them, so a host that rewrites text assets fails with
 *  a legible error rather than inside WebAssembly.compile. */
function kernelBytes(): Promise<Uint8Array> {
  if (typeof __DECLARE_INLINE_KERNEL__ === "undefined" || __DECLARE_INLINE_KERNEL__) return Promise.resolve(latin1Bytes(KERNEL_WASM_LATIN1));
  const file = typeof __DECLARE_KERNEL_FILE__ === "undefined" ? "declare-kernel.wasm.txt" : __DECLARE_KERNEL_FILE__;
  // The base: this module's own URL, so the file is found wherever the bundle
  // was deployed — a subdirectory, a CDN, an island's origin. Re-bundled by
  // someone else's tooling, `import.meta.url` can be missing; the document's
  // base answers then, and a bare name (resolved against the page) last.
  const base = (typeof import.meta === "undefined" ? "" : import.meta.url) || (typeof document === "undefined" ? "" : document.baseURI);
  // A page with no usable origin — about:blank, a data: URL, a bundle evaluated
  // by setContent — cannot resolve OR fetch a sibling at all, so say what to do
  // instead of failing inside fetch with a URL parse error.
  let href = "";
  if (base !== "") { try { href = new URL(file, base).href; } catch { href = ""; } }
  if (href === "" || /^(about|data|blob):/.test(href)) {
    return Promise.reject(new DeclareError(`the kernel rides alongside the bundle as ${file}, and this page has no origin to fetch it from (${base === "" ? "no base URL" : base}) — build with inlineKernel to compile the kernel into the bundle instead`));
  }
  // A PLAIN fetch, matching the HTML's `crossorigin="anonymous"` preload, so the
  // preloaded response is REUSED. Measured (profile/preloadprobe.mjs, per
  // combination, counting what the server actually sent): crossorigin + plain
  // fetch = 1 request; crossorigin + `credentials: "omit"` = 2; no crossorigin
  // attribute at all = 2, with or without that option.
  return fetch(href).then((r) => {
    if (!r.ok) throw new DeclareError(`the kernel did not load: ${href} answered ${r.status} (it rides alongside the bundle — a deploy that copies only the .js files will miss it)`);
    return r.arrayBuffer();
  }).then((buf) => {
    const bytes = new Uint8Array(buf);
    // THE SIZE THE BUILD SHIPPED. Serving the module as text is safe in the
    // browser — measured: Chrome compiles these bytes under text/plain, that
    // plus a charset, application/json, octet-stream, text/html and
    // application/wasm alike, because the bytes are compiled, never streamed by
    // content type — but an intermediary that treats text as text is not. A
    // normalizer that appends one newline, or a lossy UTF-8 transcode, both
    // leave the magic number INTACT and still break the module (17489 → 17490
    // and → 18787 bytes), so the length is what actually detects them.
    const want = typeof __DECLARE_KERNEL_BYTES__ === "undefined" ? 0 : __DECLARE_KERNEL_BYTES__;
    if (want > 0 && bytes.length !== want) {
      throw new DeclareError(`the kernel at ${href} arrived as ${bytes.length} bytes, not the ${want} it was built as — something between the file and here rewrote it (a host or proxy that "fixes" text assets: a trailing newline, a BOM, a re-encoding). Serve it verbatim, or build with inlineKernel.`);
    }
    // "\0asm": the module's own magic. Served as text so that every static host
    // COMPRESSES it (GitHub Pages compresses text/plain, text/html, markdown and
    // JSON, but not application/wasm, and cannot serve a pre-compressed file), a
    // host that rewrites what it thinks is text would corrupt it — so say so
    // here rather than fail inside the engine. Base64 is accepted too, which is
    // what a host that mangles binary can be given instead.
    if (bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) return bytes;
    const text = new TextDecoder().decode(bytes).trim();
    if (/^[A-Za-z0-9+/=\s]+$/.test(text) && text.length > 64) return decodeWasm(text.replace(/\s+/g, ""));
    throw new DeclareError(`the kernel at ${href} is not a WebAssembly module (${bytes.length} bytes, starting ${Array.from(bytes.subarray(0, 4)).join(",")}) — a proxy or host that rewrites text assets will have altered it`);
  });
}

/** The bytes for the SYNCHRONOUS path. A build that ships them in a sibling
 *  module has nothing to hand back here — nothing may block on a fetch — so the
 *  caller is told to await `kernelReady()`, which is what boot does before it
 *  instantiates anything. In an inline build (tsc, the Mac bundle, offline) this
 *  is the compiled-in constant, and the reference is what keeps that module in
 *  such a bundle and out of a web one. */
function inlineKernelBytes(): Uint8Array {
  // the condition folds to a literal in a bundled build, so the branch NOT taken
  // is dropped — and with it either the embedded bytes or this error
  if (typeof __DECLARE_INLINE_KERNEL__ === "undefined" || __DECLARE_INLINE_KERNEL__) return latin1Bytes(KERNEL_WASM_LATIN1);
  throw new DeclareError("the kernel is not loaded yet — await kernelReady() before instantiating a program (this build fetches the kernel alongside the bundle)");
}

/** THE JAVASCRIPT KERNEL, chosen by `DECLARE_KERNEL=js` (node) or
 *  `globalThis.__declareKernelJS = true` (a page). The second implementation of
 *  the ABI, kept honest by running the SAME suite (kernel-js.ts explains why it
 *  exists). Off unless asked for: the C kernel is the fast path. */
function wantsJsKernel(): boolean {
  // A PRODUCTION BUILD CARRIES NONE OF THIS (DT, 2026-09-17: "we do not want any
  // excess bytes in a production build. period."): declarec defines
  // `__DECLARE_JS_KERNEL__` false, which folds this to `false` and takes the
  // switch, the loader and the error with it. Every other build — the dev
  // server's bundle, the platform tree, the tests — keeps it, because that is
  // where debugging happens.
  if (typeof __DECLARE_JS_KERNEL__ !== "undefined" && !__DECLARE_JS_KERNEL__) return false;
  const g = globalThis as { __declareKernelJS?: boolean; process?: { env?: Record<string, string | undefined> } };
  if (g.__declareKernelJS === true) return true;
  return g.process?.env?.DECLARE_KERNEL === "js";
}

/** THE JAVASCRIPT KERNEL IS AVAILABLE EVERYWHERE, INCLUDING A BROWSER — that is
 *  the point of it (DT, 2026-09-17: "I am talking about things like breakpoints,
 *  trace, profile, chrome dev tools"). Stepping through a WebAssembly kernel
 *  shows you stack frames and a memory blob; stepping through this one shows
 *  `run`, `settle`, `invalidate` and a rule's edges as ordinary values, and the
 *  profiler attributes time to named functions.
 *
 *  It costs nothing when unused because it is FETCHED ON DEMAND: a bundler puts
 *  it in its own chunk beside the bundle, and nothing loads that chunk unless a
 *  page asks (`globalThis.__declareKernelJS = true`, then reload). In node the
 *  module is already on disk, so the same import resolves immediately. */
let jsKernelModule: { instantiateKernelJS: typeof instantiateKernelJS } | null = null;
export async function loadJsKernel(): Promise<void> {
  if (typeof __DECLARE_JS_KERNEL__ !== "undefined" && !__DECLARE_JS_KERNEL__) return;
  if (jsKernelModule === null) jsKernelModule = await import("./kernel-js.js");
}

/** RECORD THE CROSSINGS when asked (DECLARE_KERNEL_TRACE, or
 *  `globalThis.__declareKernelTrace`). Off otherwise, and dropped from shipping
 *  bundles with the JS kernel — it is a debugging instrument, not cargo. The
 *  recording is readable at `globalThis.__declareTrace`, and a node run writes
 *  it to the named file at exit. See kernel-trace.ts for what a trace is FOR:
 *  a repro outside a running program — never a definition of correct. */
let TRACE: Trace | null = null;
function armTrace(k: Kernel): Kernel {
  const target = traceTarget();
  if (target === null) return k;
  const t = traceKernel(k, HOST);
  TRACE = t.trace;
  (globalThis as { __declareTrace?: Trace }).__declareTrace = t.trace;
  const g = globalThis as { process?: { on?: (e: string, f: () => void) => void } };
  if (target !== "memory" && g.process?.on) {
    g.process.on("exit", () => {
      try {
        // written at exit so a crash still leaves the steps that led to it
        const fs = (globalThis as unknown as { require?: (m: string) => { writeFileSync(p: string, d: string): void } }).require?.("node:fs");
        fs?.writeFileSync(target, JSON.stringify(TRACE));
      } catch { /* a trace that cannot be written is not worth failing a run over */ }
    });
  }
  return t.kernel;
}

/** THE KERNEL A BUILD CARRIES (build-flags.d.ts __DECLARE_KERNEL__). A
 *  `--kernel=js` build imports the JavaScript kernel and nothing else: the
 *  condition folds, the WebAssembly bytes and their loader are unreferenced, and
 *  the bundle drops them. The Mac host's runtime (`native`) binds the C kernel
 *  linked into the app and carries no WebAssembly either. Every other build
 *  takes the WebAssembly path below. */
export function kernelReady(caps?: KernelCaps): Promise<void> {
  return (typeof __DECLARE_KERNEL__ !== "undefined" && __DECLARE_KERNEL__ === "js") ? (startJsKernel(caps), Promise.resolve())
    : (typeof __DECLARE_KERNEL__ !== "undefined" && __DECLARE_KERNEL__ === "native") ? (startNativeKernel(caps), Promise.resolve())
    : kernelReadyCompiled(caps);
}
export function kernelReadySync(caps?: KernelCaps): void {
  (typeof __DECLARE_KERNEL__ !== "undefined" && __DECLARE_KERNEL__ === "js") ? startJsKernel(caps)
    : (typeof __DECLARE_KERNEL__ !== "undefined" && __DECLARE_KERNEL__ === "native") ? startNativeKernel(caps)
    : kernelReadySyncCompiled(caps);
}
/** The Mac host's kernel: the C kernel linked into the app, which the host
 *  installs before this runtime loads (kernel.md Phase D). The JavaScript kernel
 *  stands in only when asked for, to debug the kernel itself (__declareKernelJS,
 *  DECLARE_KERNEL=js). A host that installed none is a broken build, said so. */
function startNativeKernel(caps?: KernelCaps): void {
  if (K !== null) return;
  if (wantsJsKernel()) { startJsKernel(caps); return; }
  if (!hasNativeKernel()) throw new DeclareError("this is the Mac host's runtime, and the host installed no kernel — the app's build is incomplete (mac-host/build.sh links the kernel; Bridge.swift installs it)");
  K = instantiateKernelNative(emptyImage(), HOST, { ...DEFAULT_CAPS, ...caps });
  if (typeof __DECLARE_JS_KERNEL__ === "undefined" || __DECLARE_JS_KERNEL__) K = armTrace(K);
  bindKernel(K);
}
/** A `--kernel=js` build's kernel: imported with the bundle, ready at once. */
function startJsKernel(caps?: KernelCaps): void {
  if (K !== null) return;
  K = kernelJS(HOST, { ...DEFAULT_CAPS, ...caps });
  (globalThis as { __declareKernelKind?: string }).__declareKernelKind = "js";
  bindKernel(K);
}

/** The compiled kernel: WebAssembly in a browser or node, native on the Mac. */
function kernelReadyCompiled(caps?: KernelCaps): Promise<void> {
  if (K !== null) return Promise.resolve();
  if ((typeof __DECLARE_JS_KERNEL__ === "undefined" || __DECLARE_JS_KERNEL__) && wantsJsKernel()) return loadJsKernel().then(() => { kernelReadySync(caps); });
  if (loading === null) {
    // Boot-stage marks (dev/profiling builds only): how long the bytes took to
    // arrive and how long WebAssembly compile + instantiate took — the two
    // parts of the render stage a JS-only runtime never had.
    const perf = typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && typeof performance !== "undefined" && typeof performance.mark === "function";
    const mark = (n: string): void => { if (perf) performance.mark(`declare:${n}:start`); };
    const done = (n: string): void => { if (perf) { try { performance.measure(`declare:${n}`, `declare:${n}:start`); } catch { /* no mark */ } } };
    mark("kernel-bytes");
    loading = kernelBytes()
      .then((bytes) => { done("kernel-bytes"); mark("kernel-instantiate"); return instantiateKernel(bytes, emptyImage(), HOST, { ...DEFAULT_CAPS, ...caps }); })
      .then((k) => {
        done("kernel-instantiate");
        // THE SYNC PATH MAY HAVE WON. The eager load below starts this promise at
        // module evaluation; a host that then instantiates synchronously
        // (kernelReadySync — JavaScriptCore, node, a test page) has already
        // installed a kernel and registered a program's rules in it. Replacing it
        // here would swap the live kernel for an empty one mid-program (the
        // perceptual suite caught exactly that, 2026-09-18). The first kernel
        // installed is THE kernel; a late async instance is simply dropped.
        if (K !== null) return K;
        K = (typeof __DECLARE_JS_KERNEL__ === "undefined" || __DECLARE_JS_KERNEL__) ? armTrace(k) : k; bindKernel(K); return K;
      });
  }
  return loading.then(() => undefined);
}

// (freshCells' own state, below. Declared here because the statement after this one can bind a
// kernel while this module is still evaluating — the Mac host's kernel is native and binds at
// once — and bindKernel reads them: declared after it, the Mac bundle threw at load.)
let CELL_FRESH: ((cell: number) => void) | null = null;
const FRESHENED = new WeakSet<object>();

// THE KERNEL STARTS LOADING WHEN THE BUNDLE EVALUATES, not when boot first asks.
// boot awaits kernelReady() at the top of the render stage; if the fetch and the
// WebAssembly compile begin only then, both sit on the path to first paint.
// Measured on a real iPad (2026-09-18): 6–10 ms of WebAssembly compile and
// instantiate, inside a ~100 ms boot. Kicked here they
// overlap whatever the page does before boot (a compile stage, a cache read)
// and the render stage sees a resolved promise. Browsers only: node and the Mac
// host take the sync/native paths, and a page that wants the JS kernel (a dev
// switch) must not compile the WASM at all.
if (typeof document !== "undefined" && typeof WebAssembly !== "undefined"
    && !(typeof __DECLARE_NATIVE_KERNEL__ !== "undefined" && __DECLARE_NATIVE_KERNEL__)
    && !(typeof __DECLARE_KERNEL__ !== "undefined" && __DECLARE_KERNEL__ === "js")
    && !((typeof __DECLARE_JS_KERNEL__ === "undefined" || __DECLARE_JS_KERNEL__) && wantsJsKernel())) {
  kernelReady().catch(() => { /* boot re-awaits and reports the failure itself */ });
}

/** The synchronous form, where the engine allows it (JavaScriptCore, node). */
function kernelReadySyncCompiled(caps?: KernelCaps): void {
  if (K !== null) return;
  // NATIVE_KERNEL is false in web builds, so the native binding folds out here
  // and `instantiateKernelNative` leaves the bundle with it.
  if ((typeof __DECLARE_JS_KERNEL__ === "undefined" || __DECLARE_JS_KERNEL__) && wantsJsKernel()) {
    if (jsKernelModule === null) {
      throw new DeclareError("the JavaScript kernel was asked for but is not loaded yet — await kernelReady() (a page: set globalThis.__declareKernelJS before boot and reload)");
    }
    K = armTrace(jsKernelModule.instantiateKernelJS(HOST, { ...DEFAULT_CAPS, ...caps }));
    (globalThis as { __declareKernelKind?: string }).__declareKernelKind = "js";
    bindKernel(K);
    return;
  }
  let k0 = (typeof __DECLARE_NATIVE_KERNEL__ === "undefined" || __DECLARE_NATIVE_KERNEL__) && hasNativeKernel()
    ? instantiateKernelNative(emptyImage(), HOST, { ...DEFAULT_CAPS, ...caps })   // the Mac host's C kernel (kernel.md Phase D)
    : instantiateKernelSync(inlineKernelBytes(), emptyImage(), HOST, { ...DEFAULT_CAPS, ...caps });
  // the recorder is an instrument, not cargo: named at the site so a production
  // build folds it away and kernel-trace.js leaves the bundle with it
  if (typeof __DECLARE_JS_KERNEL__ === "undefined" || __DECLARE_JS_KERNEL__) k0 = armTrace(k0);
  K = k0;
  bindKernel(K);
}

let phaseHooked = false;
function bindKernel(k: Kernel): void {
  if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && !phaseHooked) {
    phaseHooked = true;
    let undo: (() => void) | null = null;
    registerPhaseHooks(
      () => { if (K !== null) undo = wrapMethods(K as unknown as Record<string, unknown>, {
        "kernel: register": ["addRule", "addExprRule", "addCode", "addConst", "addCell", "addCells", "rewire", "extentAdd", "extentRewire", "visAdd", "viewAdd", "viewParent", "own", "release", "freeCell"],
        "kernel: settle": ["settle", "run", "flush"],
        "kernel: writes": ["write", "set", "touch", "invalidate"],
      }); },
      () => { undo?.(); undo = null; },
    );
  }
  table = k.table; nulls = k.nulls; ACTIVE = k.active; ring = k.ring; ringCount = k.ringCount; ringCap = k.ringCap;
  trackRing = k.trackRing; trackCount = k.trackCount; trackCap = k.trackCap;
  // THE VIEWS CAN BE REPLACED UNDER US. A rule with more dependencies than the
  // staging buffer holds makes the loader grow it, which in a browser can grow
  // the WebAssembly memory and detach every view over the old buffer. The loader
  // re-takes them and calls this back, synchronously, before the growing call
  // returns — so the next line of whatever was running reads live memory again.
  // (A stale view is not silent: a detached typed array throws on access.)
  k.onGrow(() => bindKernel(k));
  freshCells(k);
}

/** A kernel cell is reused once freed, along many paths; whatever the engine recorded of its last
 *  owner (store.ts: which view, which attribute) goes as the cell is freed, so a cell given out again
 *  is never taken for a view it no longer belongs to. */
export function provideCellFresh(f: (cell: number) => void): void { CELL_FRESH = f; }
function freshCells(k: Kernel): void {
  if (FRESHENED.has(k)) return;
  FRESHENED.add(k);
  // (at its free, which is rarer than a cell's making: a list's rows make many and free few)
  const free = k.freeCell.bind(k);
  k.freeCell = (cell) => { if (CELL_FRESH !== null) CELL_FRESH(cell); free(cell); };
}

export function kernelLoaded(): boolean { return K !== null; }

/** Tooling: the kernel's occupancy — cells and rules allocated (high-water,
 *  since freed ids are reused) and the live constraints by label. What a
 *  leak looks like: a count that climbs across a churn (a location flip, a
 *  filter change) and never comes back. */
export function kernelStats(top = 12): { cells: number; rules: number; live: number; code: number; consts: number; byLabel: Array<[string, number]> } {
  const by = new Map<string, number>();
  let live = 0;
  for (const c of RULES) {
    if (c === null || c === undefined) continue;
    live++;
    const key = c.label.replace(/ \(.*$/, "").replace(/#\d+/g, "");
    by.set(key, (by.get(key) ?? 0) + 1);
  }
  return {
    cells: K === null ? 0 : K.cells(), rules: K === null ? 0 : K.rules(), live,
    code: K === null ? 0 : K.codeUse().code, consts: K === null ? 0 : K.codeUse().consts,
    byLabel: [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, top),
  };
}

/** The kernel, for the modules that hold cells directly (attributes.ts's
 *  slot table access in the next phase). */
export function kernel(): Kernel { return need(); }
/** A kernel-native rule of the engine's declined its case (an auto-extent over a 3D child): the
 *  engine takes over (engine/extent.ts). */
let ENGINE_DECLINE: ((rule: number) => void) | null = null;
export function onEngineDecline(f: (rule: number) => void): void { ENGINE_DECLINE = f; }

function need(): Kernel {
  if (K === null) {
    // First use without an explicit load: instantiate synchronously where the
    // engine allows it (node, JavaScriptCore, Safari, Firefox). Chrome refuses
    // main-thread compilation of a module this size, which is why the browser
    // boot awaits kernelReady() first — this path is never reached there.
    try { kernelReadySync(); }
    catch (e) { throw new DeclareError(`the kernel is not loaded — await kernelReady() before instantiating a program (${String(e)})`); }
  }
  return K!;
}

/** While a wire() probe runs, every Cell.track lands in S.collecting instead
 *  of the kernel: the probe collects the read set, and the rule is created
 *  with it. */
/** The tracker in force when each nested run() was entered (the JS core's
 *  `prev`), so a body's apply can land under it. Settle-driven runs are not
 *  nested: their outer is -1. */
const outer: number[] = [];

/** Is a computation currently recording reads? Callers (attributes.ts) check
 *  this before materializing a Cell, so unobserved slots never allocate one. */
export function isTracking(): boolean {
  return S.collecting !== null || ACTIVE[0] >= 0;
}

/** Cell.track for a raw kernel cell — a numeric slot living in the kernel's
 *  table (attributes.ts) has no Cell object; the table cell IS its node. */
/** Land the track ring's entries under the rule that is active NOW (before
 *  the active rule changes hands — untracked(), the apply switch). An owner
 *  mark says so without a call (declare_kernel.h DK_TRACK_OWNER): the kernel
 *  links the reads when it next drains. Writes waiting in the write ring still
 *  flush here, so their wakes keep their place ahead of whatever runs next. */
function drainTrack(): void {
  const n = trackCount[0];
  // nothing unattributed: no read since the ring drained or since the last mark
  if (n === 0 || (trackRing[n - 1] & KERNEL_TRACK.OWNER) !== 0) return;
  if (ringCount[0] > 0 || n >= trackCap) { K!.flush(); return; }
  const a = ACTIVE[0];
  trackRing[n] = KERNEL_TRACK.OWNER | (a < 0 ? KERNEL_TRACK.NOBODY : a);
  trackCount[0] = n + 1;
}
export function trackCell(cell: number): void {
  if (S.collecting !== null) S.collecting.add(cell);
  else if (ACTIVE[0] >= 0) {
    if (NO_RING) { K!.track(cell); return; }   // the A/B switch (profiling)
    // the track ring: no call per read; the kernel links the run's reads to
    // the active rule when the body returns (or at the next kernel entry)
    if (trackCount[0] >= trackCap) K!.flush();
    trackRing[trackCount[0]++] = cell;
  }
}

/** Run `fn` and answer whether it read `cell` — the reads the running rule
 *  makes, as they go into the track ring (before the kernel links them). For
 *  a size that reads its parent's in only some branches (bind.ts). */
export function readsCellDuring<T>(cell: number, fn: () => T): { value: T; hit: boolean } {
  const start = trackCount[0];
  const value = fn();
  let hit = false;
  if (trackCount[0] >= start) {
    for (let i = start; i < trackCount[0]; i++) if (trackRing[i] === cell) { hit = true; break; }
  } else {
    // the ring flushed mid-run: the kernel has linked the reads so far
    hit = ACTIVE[0] >= 0 && K!.deps(ACTIVE[0]).includes(cell);
  }
  return { value, hit };
}

/** One observable slot's dependency node. The value itself lives wherever it
 *  lives (a view field); a Cell exists only once something tracked a read of
 *  the slot — pay-per-use by construction — and its kernel id only once it is
 *  tracked or changed. */
/** Where an owned Cell's kernel cell is recorded as its view's (the engine's cell owners: store.ts). */
let CELL_OWNER: ((cell: number, h: number) => void) | null = null;
export function provideCellOwner(f: (cell: number, h: number) => void): void { CELL_OWNER = f; }

export class Cell {
  /** @internal the kernel cell, or -1 until first use. */
  id = -1;
  /** @internal The view whose data it is (a Dataset's), or -1. */
  owner = -1;
  /** @internal The cell belongs to an instance's numeric BLOCK (attributes.ts
   *  escape): the block's clear retires it; free() must not return it alone. */
  owned = false;

  /** A STRUCTURAL cell (a Node's child-list — node.ts): waking through one
   *  means the dependency SHAPE may have changed, so a statically-wired
   *  subscriber re-probes its edges on the next run instead of trusting the
   *  fixed set (extentOf over children that did not exist at wire time). */
  structural = false;

  /** The kernel cell id (allocated on first need) — for a native rule's edge. */
  cellId(): number { return this.ensure(); }
  private ensure(): number {
    if (this.id < 0) {
      const id = need().addCell(CELL_KIND.REF, this.structural);
      if (id < 0) throw new DeclareError("kernel: out of cells — the program exceeds the runtime's cell capacity");
      this.id = id;
      if (this.owner >= 0) CELL_OWNER?.(id, this.owner);
    }
    return this.id;
  }

  /** Record that the running computation read this slot (no-op untracked). */
  track(): void {
    if (S.collecting !== null) { S.collecting.add(this.ensure()); return; }
    if (ACTIVE[0] >= 0) trackCell(this.ensure());   // the track ring, like a table cell
  }

  /** The write half: invalidate every subscriber. Subscribers only get
   *  queued here — re-evaluation is the scheduler's, in batch. */
  changed(): void {
    if (this.id >= 0) touchCell(this.id);
  }

  /** Return the kernel cell (a retiring view's slots — node.ts teardown). A
   *  freed cell drops its subscribers; the Cell may be tracked again later
   *  and takes a fresh id. */
  free(): void {
    if (this.id >= 0) { if (REF_WRITER.get(this.id)?.writesRef === this.id) REF_WRITER.delete(this.id); if (!this.owned) K!.freeCell(this.id); this.id = -1; }
  }
}

/** Constraint.isBehind's walk, over what each rule last read and who writes
 *  it. Past a large upstream the answer is "behind": the live evaluation the
 *  caller then makes is right, only not identity-keeping. */
function ruleBehind(rule: number, seen: Set<number>): boolean {
  if (seen.has(rule)) return false;
  if (seen.size > 2000) return true;
  seen.add(rule);
  const st = K!.stateOf(rule);
  if ((st & (KERNEL_STATE.DEAD | KERNEL_STATE.SUSPENDED)) !== 0) return false;
  if ((st & (KERNEL_STATE.QUEUED | KERNEL_STATE.UNLANDED)) !== 0) return true;
  for (const cell of K!.deps(rule)) {
    let w = K!.owner(cell);
    if (w < 0) { const c = REF_WRITER.get(cell); w = c !== undefined ? c.id : -1; }
    if (w >= 0 && w !== rule && ruleBehind(w, seen)) return true;
  }
  return false;
}

/** Is kernel rule `id` behind: does something it reads, however far back, wait to be recomputed?
 *  (What it would compute now may differ from what it last landed.) */
export function ruleIsBehind(id: number): boolean {
  if (id < 0 || K === null) return false;
  if (ringCount[0] > 0 || trackCount[0] > 0) K.flush();
  return ruleBehind(id, new Set());
}

/** Does any of `cells` follow one of `driven`: is it one, or written by a rule
 *  that reads one, however far back? (A gliding layout follows a value a motion
 *  is moving rather than gliding after it: layout.ts.) */
export function followsAny(cells: readonly number[], driven: ReadonlySet<number>): boolean {
  if (driven.size === 0 || K === null) return false;
  const seen = new Set<number>();
  const visit = (cell: number, depth: number): boolean => {
    if (driven.has(cell)) return true;
    if (depth > 16) return false;
    let w = K!.owner(cell);
    if (w < 0) { const c = REF_WRITER.get(cell); w = c !== undefined ? c.id : -1; }
    if (w < 0 || seen.has(w)) return false;
    seen.add(w);
    for (const d of K!.deps(w)) if (visit(d, depth + 1)) return true;
    return false;
  };
  return cells.some((c) => visit(c, 0));
}

/** The rule that writes a JS cell (a slot outside the numeric table, whose
 *  cell the kernel holds no owner for): attributes.ts names it when both the
 *  slot's owner and its cell exist. Asked only by Constraint.isBehind. */
const REF_WRITER = new Map<number, Constraint>();

/** Which flush pass a constraint runs in: values first, then draw
 *  re-records — so a draw body always records against settled attributes. */
export type Phase = 0 | 1;

/** A guard, not a tuning constant: a constraint that re-runs this many times
 *  in one settle can only be reading its own (transitive) output. */
const CYCLE_LIMIT = 100;
/** The outer-loop guard — AFTER_LIMIT passes means a step (transitively)
 *  re-registers itself every pass, the afterSettle spelling of a cycle. */
const AFTER_LIMIT = 100;

/** A node's dotted address (`app.pages.hall`), for messages that name where a
 *  rule is; set by node-path.ts, which this module cannot import. */
let addressOf: ((o: object) => string | null) | null = null;
export function setAddressOf(f: (o: object) => string | null): void { addressOf = f; }
/** A node's address for a message (its path), when the tree has given one. */
export function addressFor(o: object): string | null { return addressOf?.(o) ?? null; }

/** Where a rule failed, said on the error itself, once, at the innermost rule
 *  — the node's place in the program's tree. A failure inside the library's
 *  own code (a calendar given a date that is not one) otherwise names only the
 *  library's lines; the place names the program's component it happened in
 *  (`app.when…`), and so the use site whose values to look at. */
const LOCATED = Symbol("declare.located");
function locate(e: unknown, c: { owner?: unknown; label: string; sourcePos?: { file?: string } | null; slot?: { node: object } | null }): void {
  if (e === null || typeof e !== "object" || (e as Record<symbol, unknown>)[LOCATED] === true) return;
  (e as Record<symbol, unknown>)[LOCATED] = true;
  const at = c.owner != null ? addressOf?.(c.owner as object) ?? null : null;
  if (at === null || !(e instanceof Error)) return;
  const first = e.message;
  // a rule the library wrote (or the runtime built) names where the author
  // wrote the view it was working on: the author's line, not the library's
  // (what a developer is told: not in a production build)
  const mine = (typeof __DECLARE_PRODUCTION__ !== "undefined" && __DECLARE_PRODUCTION__) || (c.sourcePos != null && !inLibraryWhere(c.sourcePos));
  const site = mine ? "" : writtenAt(c.slot?.node ?? c.owner);
  e.message = `${first} — while working out ${c.label} at ${at}${site}`;
  if (typeof e.stack === "string" && e.stack.includes(first)) e.stack = e.stack.replace(first, e.message);
}


/** A standing computation: `compute` runs with read-tracking on, `apply`
 *  lands the result with tracking off (its writes *invalidate* dependents;
 *  they must never register as dependencies). On the tracking path the
 *  dependencies are rebuilt from scratch every run, so they are precise even
 *  under conditional reads — a branch not taken this run is not a dependency
 *  this run. */
export class Constraint {
  /** @internal the kernel rule, or -1 until first run/wire. */
  id = -1;
  private dead = false;
  private suspended = false;
  /** Is it suspended (a motion or a flight holds its slot)? */
  get isSuspended(): boolean { return this.suspended; }

  /** The body's SOURCE TEXT and position, when this constraint came from a
   *  `{ }` in a program (bind.ts sets them). The Inspector's "why" answer is
   *  this string; null for constraints the runtime builds itself (extent
   *  derives, percent/align bindings) and for live-bound ones typed at
   *  runtime, which are marked separately by `isStatic` being false. */
  source: string | null = null;
  /** The node this rule belongs to — the view whose slot it holds, or whose
   *  drawing, text style or accessibility it keeps — when known (tooling: the
   *  profiler names and filters by it). Null for a rule of no one node's. */
  owner: object | null = null;
  /** Its value goes to the page (a surface's text style, the accessibility tree),
   *  not into a slot: the profiler cannot tell a run that changed what was there
   *  from one that did not, and says so rather than calling it unchanged. */
  pushes = false;
  /** @internal Is this the view's AUTO-EXTENT — the rule that measures its
   *  children? The native form reads them through the kernel's slot blocks, not
   *  through JS cells, so `readsAny` cannot see the edge: a layout asking for
   *  the cycle-safe band (layout.ts viewExtent) tests this instead. */
  isAutoExtent = false;
  /** Where the author wrote it — `file` present only for an INCLUDED file, so
   *  a diagnostic in a multi-file program names the file it belongs to. */
  sourcePos: { line: number; col: number; file?: string } | null = null;
  /** Installed at RUNTIME by the Inspector's evaluate strip rather than compiled
   *  from source — so the UI can say "temporary" honestly instead of implying it
   *  has the same standing as a compiled constraint. */
  live = false;
  /** When this constraint is a LAYOUT's claim on a child's geometry slot, the
   *  layout's own phrase for itself (`app.col's SimpleLayout`) — set by
   *  layout.ts. Message-only: the one-owner guard and the setter read it so a
   *  conflict names the LAYOUT and the resolution, not a bare constraint. */
  arrangedBy: string | null = null;
  /** A layout's `align = stretch` claim: it fills a size the child left to its
   *  content, so a size the author states — a constraint bound after the
   *  layout installed, or a handler's write — takes the slot from it, as a
   *  size stated before the install is never claimed (attributes.ts). */
  fillsContent = false;
  /** The attribute a program's `{ }` holds (bind.ts), for the stale check. */
  slot: { node: object; name: string } | null = null;

  constructor(
    /** For error messages: "View.width", "Text.draw", … */
    readonly label: string,
    private readonly compute: () => unknown,
    private readonly apply: (value: unknown) => void,
    readonly phase: Phase = 0,
    /** A yielding constraint is runtime-supplied (auto-size): a direct write
     *  to its slot quietly replaces it. A non-yielding one is author-declared
     *  (`{ }`, a percent): a direct write is an error (see attributes.ts). */
    readonly yielding = false
  ) {}

  /** Static-edge mode (docs/system-design/constraints.md §5): the compiler extracted this
   *  constraint's dependency set, so its edges are wired ONCE — thereafter run()
   *  recomputes and applies with no per-run unlink/re-track. */
  private wired = false;
  /** A DECLARED slot's `{ }` default, standing as a yielding rule (bind.ts
   *  bindDeclDefault): a RUNTIME write (setBound — a tenant push, an
   *  animator, a natural size) displaces it too, as it displaced the live
   *  fallback this replaces (attributes.ts: storage wins). */
  declDefault = false;
  /** A declared default's rule has landed a value. Until it has, its slot's
   *  stored value is not the rule's answer (bind.ts: a first run still in
   *  flight, or one that could not be evaluated yet), so a read evaluates the
   *  default live (attributes.ts). */
  applied = false;
  /** A percent binding (attributes.ts markPercent): the kernel's auto-extent
   *  skips the child slot it owns, as view.ts extentOf does. Set before wire. */
  percent = false;
  /** A kernel-native built-in declined its case: the host takes over. */
  onDecline: (() => void) | null = null;
  /** The numeric cells this constraint OWNS (attributes.ts own()), registered
   *  with the kernel so its pull can run this rule for a reader's first value.
   *  Usually one; a stack layout owns each child's place. */
  ownsCell = -1;
  private moreCells: number[] | null = null;
  /** The cell a kernel-run rule this adopted computes (a content size, a
   *  visibility, a compiled expression) — what it writes, for a cycle's loop. */
  targetCell = -1;
  /** Every cell it writes now: those it owns, and the one the kernel lands. */
  ownedCells(): number[] {
    const out = this.ownsCell >= 0 ? [this.ownsCell, ...(this.moreCells ?? [])] : [...(this.moreCells ?? [])];
    if (this.targetCell >= 0) out.push(this.targetCell);
    if (this.landedCell >= 0) out.push(this.landedCell);
    return out;
  }
  ownCell(cell: number): void {
    if (this.ownsCell >= 0 && this.ownsCell !== cell) (this.moreCells ??= []).push(this.ownsCell);
    this.ownsCell = cell;
    if (this.id >= 0) K!.own(cell, this.id);
  }
  /** Give up the kernel's ownership of `cell`. */
  releaseCell(cell = this.ownsCell): void {
    if (cell >= 0 && this.id >= 0) K!.release(cell, this.id);
    if (cell === this.ownsCell) this.ownsCell = this.moreCells?.pop() ?? -1;
    else if (this.moreCells !== null) { const i = this.moreCells.indexOf(cell); if (i >= 0) this.moreCells.splice(i, 1); }
  }
  /** Every owned cell to the kernel under a (new) rule id — those still
   *  ours: a claim made before the rule existed may name a view discarded
   *  since, whose cells now serve another (attributes.ts answers). */
  private ownAll(id: number): void {
    if (this.ownsCell >= 0 && !stillOwns(this, this.ownsCell)) this.ownsCell = -1;
    if (this.moreCells !== null) this.moreCells = this.moreCells.filter((c) => stillOwns(this, c));
    if (this.ownsCell < 0) this.ownsCell = this.moreCells?.pop() ?? -1;
    if (this.ownsCell >= 0) K!.own(this.ownsCell, id);
    if (this.moreCells !== null) for (const c of this.moreCells) K!.own(c, id);
  }
  /** Is a recompute of this rule queued (its inputs moved; the table lags)?
   *  Pending ring writes are flushed first so the answer reflects them. */
  isQueued(): boolean {
    if (this.id < 0 || K === null) return false;
    if (ringCount[0] > 0 || trackCount[0] > 0) K.flush();   // pending writes may queue it
    return (K.stateOf(this.id) & KERNEL_STATE.QUEUED) !== 0;
  }
  /** @internal The JS cell this rule writes (its slot is not a table slot),
   *  or -1 — so a reader's staleness walk can find it (isBehind). */
  writesRef = -1;
  /** @internal Name the JS cell `cell` as this rule's output. */
  writesCell(cell: number): void {
    if (this.writesRef >= 0 && REF_WRITER.get(this.writesRef) === this) REF_WRITER.delete(this.writesRef);
    this.writesRef = cell;
    REF_WRITER.set(cell, this);
  }
  /** Is this rule's value behind the world — its recompute queued, or not yet
   *  run, or anything it read written by a rule that is (transitively)? A
   *  handler's write queues only the rule that read it; a rule reading THAT
   *  rule's output is queued when it lands, at the settle. So a rule none of
   *  whose inputs moved is current even while other work is pending — what an
   *  untracked read of a declared default asks (attributes.ts declStale): a
   *  default that is not behind answers its stored value, and one that keeps
   *  an object (`{ new Map() }`) keeps its identity. */
  isBehind(): boolean {
    if (this.id < 0 || K === null) return false;
    if (ringCount[0] > 0 || trackCount[0] > 0) K.flush();   // pending writes may queue it
    return ruleBehind(this.id, new Set());
  }
  /** KERNEL-NATIVE: the rule is evaluated entirely by the kernel (an EXPR
   *  body, bind.ts); this object is its handle for ownership, labels and
   *  disposal. The kernel never calls back into it. */
  private native = false;
  /** KERNEL-LANDED: the numeric table cell this rule's value lands in, written
   *  by the kernel from what the body returns (set_value: gate, store, wake; the
   *  surface push follows at the settle's close, as for an EXPR rule) instead of
   *  by the JS write path. −1: the rule lands its own value. */
  landedCell = -1;
  private accepts: ((v: unknown) => boolean) | null = null;
  private landsBool = false;
  /** @internal Land values through the kernel (attributes.ts kernelLanding):
   *  before the rule exists, since the kernel learns its target when it is added. */
  landInKernel(land: { cell: number; bool: boolean; nullable: boolean; accepts: (v: unknown) => boolean }): void {
    if (this.id >= 0) return;
    this.landedCell = land.cell; this.landsBool = land.bool; this.landsNull = land.nullable; this.accepts = land.accepts;
  }
  private landsNull = false;
  /** What the kernel lands for `v`: the number itself, or — for a value the
   *  table cannot take — the JS write lands it and the cell's own value goes
   *  back, which the kernel's equality gate lets through as no change. The gate
   *  is JS `===` in both kernels (NaN never gates, -0 equals 0) — the one a JS
   *  write to a table slot already passed through: kernel.md §10a. */
  private landing(v: unknown, tracked: boolean): number {
    // null into a nullable slot: the kernel lands it from the body-null byte
    if (v === null && this.landsNull) { K!.bodyNull[0] = 1; return 0; }
    if (this.accepts!(v)) return this.landsBool ? (v ? 1 : 0) : v as number;
    if (!tracked) { this.apply(v); return table[this.landedCell]; }
    const mine = K!.active[0];
    drainTrack();
    K!.active[0] = outer.length > 0 ? outer[outer.length - 1] : -1;
    try { this.apply(v); } finally { drainTrack(); K!.active[0] = mine; }
    return table[this.landedCell];
  }

  /** @internal Adopt a rule the kernel created (EXPR): edges and code are
   *  already in place; landing is `run()`. */
  adoptRule(id: number): void {
    this.id = id; this.native = true; this.wired = true;
    this.ownAll(id);
    RULES[id] = this;
  }
  /** @internal Is this a kernel-evaluated rule? */
  get isNative(): boolean { return this.native; }
  /** @internal Whether this constraint runs on the static path (test/observe). */
  get isStatic(): boolean { return this.wired; }

  /** The compiler's extracted read-paths, retained verbatim for tooling —
   *  `explain()` (inspect.ts) answers "why does this slot have this value"
   *  by LOOKUP because these ride along (verify-and-evals.md §2.2). Null on
   *  the tracking path. */
  wiredPaths: readonly string[] | null = null;

  /** The wired probe, retained for structural RE-WIRING (see runBody). */
  private probe: (() => void) | null = null;

  /** @internal The cells this constraint currently depends on (kernel cell
   *  ids) — tooling and tests; a rule that never ran has none. */
  get deps(): number[] {
    return this.id >= 0 ? K!.deps(this.id) : [];
  }

  /** @internal Does this constraint read any of `cells`? Dependency edges are
   *  rebuilt from scratch every run, so the answer is about the LAST run's
   *  reads — which is exactly what the cycle question needs ("would consuming
   *  this constraint's output close a loop back through those slots?"). The
   *  kernel holds the edges as cell ids — table slots and JS cells alike — so
   *  the question is asked in ids (attributes.ts `cellIdsOf` collects an
   *  object's). */
  readsAny(ids: ReadonlySet<number>): boolean {
    if (ids.size === 0 || this.id < 0) return false;
    for (const d of K!.deps(this.id)) if (ids.has(d)) return true;
    return false;
  }

  /** Does it read one of `ids`, or a value that follows one, however far back?
   *  (A leaving view's size read from a value read from its motion: exit.ts.) */
  followsAnyOf(ids: ReadonlySet<number>): boolean {
    if (ids.size === 0 || this.id < 0) return false;
    return followsAny([...K!.deps(this.id)], ids);
  }

  private flags(): number {
    return (this.yielding ? KERNEL_FLAG.YIELDING : 0) | (this.phase === 1 ? KERNEL_FLAG.PHASE1 : 0) | (this.percent ? KERNEL_FLAG.PERCENT : 0);
  }

  /** The rule, created on first use: DYNAMIC (edges rediscovered per run)
   *  unless wire() made it a BODY with fixed edges. */
  private ensure(): number {
    if (this.id < 0) {
      if (this.dead) throw new DeclareError(`${this.label}: a disposed constraint cannot run`);
      const id = need().addRule(this.landedCell, KERNEL_KIND.DYNAMIC, this.flags(), []);
      if (id < 0) throw new DeclareError("kernel: out of rules — the program exceeds the runtime's rule capacity");
      this.id = id;
      RULES[id] = this;
      this.ownAll(id);
    }
    return this.id;
  }

  /** Collect the cells `probe` reads, without the kernel: the read set of a
   *  wired rule, taken once here and again on a structural re-probe. */
  private collect(probe: () => void): number[] {
    const prev = S.collecting;
    const set = new Set<number>();
    S.collecting = set;
    try { probe(); } finally { S.collecting = prev; }
    return [...set];
  }

  /** Wire the supplied edges once, then land the initial value. `probe` reads the
   *  compiler's extracted read-paths under collection — the same Cell.track path
   *  a full run would use, but over just the (branch-union) dependency set — so
   *  the edges are exact and permanent. The value itself is computed with
   *  tracking OFF (edges already fixed). This is the link-time prewiring. */
  wire(probe: () => void, paths?: readonly string[]): void {
    if (this.id >= 0) throw new DeclareError(`${this.label}: wire() after the constraint already ran`);
    this.probe = probe;
    const edges = this.collect(probe);
    const id = need().addRule(this.landedCell, KERNEL_KIND.BODY, this.flags(), edges);
    if (id < 0) throw new DeclareError("kernel: out of rules — the program exceeds the runtime's rule capacity");
    this.id = id;
    RULES[id] = this;
    this.wired = true;
    this.ownAll(id);
    if (paths !== undefined) this.wiredPaths = paths;
    this.run();
  }

  /** @internal The kernel's callback: evaluate and land. On the static path a
   *  structural wake (a child list changed under a read) re-probes the edges
   *  first — same read-paths, current cells. */
  runBody(): number {
    if (profileHook === null) return this.$runBody();
    profileHook.begin();
    const t0 = performance.now(), w0 = profileWrites;
    const was = this.landedCell >= 0 ? table[this.landedCell] : 0;
    let got = was;
    try { got = this.$runBody(); return got; }
    finally {
      // a kernel-landed rule's value lands after it returns: compare what it returned
      const changed = profileWrites !== w0 || (this.landedCell >= 0 && got !== was && !(got !== got && was !== was));
      profileHook?.ran(this, performance.now() - t0, changed);
    }
  }
  private $runBody(): number {
    if (this.wired) {
      if (this.probe !== null && (K!.stateOf(this.id) & KERNEL_STATE.REWIRE) !== 0) K!.rewire(this.id, this.collect(this.probe));
      const w = (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && phasesOn ? phased("rule bodies", () => this.compute()) : this.compute());
      if (this.landedCell >= 0) return this.landing(w, false);
      (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && phasesOn ? phased("rule apply", () => this.apply(w)) : this.apply(w));
      return 0;
    }
    // compute under this rule (the kernel made it active); apply under the
    // OUTER tracker — the JS core restored `active = prev` before apply, so a
    // body's writes (and whatever its apply reads) never become its own reads
    const v = (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && phasesOn ? phased("rule bodies", () => this.compute()) : this.compute());
    // kernel-landed: the kernel applies after the body returns, the reads so far
    // already this rule's and nothing of ours left to run under the outer tracker
    if (this.landedCell >= 0) return this.landing(v, true);
    const mine = K!.active[0];
    // the track ring attributes to whoever is active when it drains: land the
    // compute's reads under this rule before the switch, the apply's under the outer
    drainTrack();
    K!.active[0] = outer.length > 0 ? outer[outer.length - 1] : -1;
    try { (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && phasesOn ? phased("rule apply", () => this.apply(v)) : this.apply(v)); } finally { drainTrack(); K!.active[0] = mine; }
    return 0;
  }

  /** Evaluate now. A tracking run REPLACES the active tracker for its
   *  duration (the JS core set `active = this`): a wire() probe that
   *  transitively runs one — the visibility feed arming on a first tracked
   *  read — must not collect the inner body's reads as its own. A wired run
   *  leaves the outer tracker in place, as before. */
  run(): void {
    if (this.dead || this.suspended) return;
    const id = this.ensure();
    const k = need();
    outer.push(k.active[0]);
    if (this.wired) { try { k.run(id); } finally { outer.pop(); } }
    else {
      const prev = S.collecting; S.collecting = null;
      try { k.run(id); } finally { S.collecting = prev; outer.pop(); }
    }
    // a value the kernel landed outside a settle is pushed at the next one's close
    if (this.landedCell >= 0 && !inSettle) schedule();
    rethrow();
  }

  /** Queue for the next settle. Coalesces: already-queued, disposed, or
   *  suspended constraints are a no-op, so N invalidations cost one run. */
  invalidate(): void {
    if (this.id >= 0) K!.invalidate(this.id);
  }

  /** @internal The stale check (staleRules): compute the body afresh, with no
   *  tracker listening, and compare it with what the slot holds. Null when the
   *  rule is not a live program constraint at rest, or the answers agree. */
  freshDiff(): { held: unknown; fresh: unknown } | null {
    if (this.dead || this.suspended || this.native || this.slot === null || this.id < 0) return null;
    if ((K!.stateOf(this.id) & KERNEL_STATE.QUEUED) !== 0) return null;
    const { node, name } = this.slot;
    let held: unknown, fresh: unknown;
    try { held = untracked(() => (node as Record<string, unknown>)[name]); fresh = asTracked(() => this.compute()); }
    catch { return null; }   // a body that throws now (an input not yet delivered) is no stale value
    if (sameValue(held, fresh)) return null;
    // a deep document (a dataset's contents) compares by what it holds
    try { if (typeof held === "object" && held !== null && JSON.stringify(held) === JSON.stringify(fresh)) return null; } catch { /* cyclic: by identity */ }
    return { held, fresh };
  }

  /** @internal What the body answers now, computed afresh with no tracker
   *  listening: `{ value }`, or null when it is retired or its body throws. It
   *  reads as a handler does: a declared value whose inputs moved, however far
   *  back (`bird` from `birdIndex` from a written `location`), answers what it
   *  will be, not what it last landed — so a settle opening sees what it closes on. */
  peek(): { value: unknown } | null {
    if (this.dead) return null;
    const body = this.native ? this.peekBody : this.compute;
    if (body === null) return null;
    try { return { value: untracked(() => body()) }; } catch { return null; }
  }
  /** @internal A kernel-evaluated rule's body in JavaScript, for peek() alone. */
  peekBody: (() => unknown) | null = null;

  /** Permanently retire (a yielding owner displaced by a direct write). */
  dispose(): void {
    this.dead = true;
    if (this.writesRef >= 0 && REF_WRITER.get(this.writesRef) === this) REF_WRITER.delete(this.writesRef);
    if (this.id >= 0) {
      if (FAILED.size > 0) FAILED.delete(this.id);   // (its error goes with it: disposeEngineRule)
      // a dead rule owns nothing: its id will serve another rule
      if (this.ownsCell >= 0) K!.release(this.ownsCell, this.id);
      if (this.moreCells !== null) for (const c of this.moreCells) K!.release(c, this.id);
      this.moreCells = null;
      K!.dispose(this.id); RULES[this.id] = null; this.id = -1;
    }
  }

  /** Displace this constraint without killing it: drop its dependency edges
   *  and refuse to wake, so an animator may drive its slot every tick while
   *  the constraint sits inert (animation.md §2 rule 2). It keeps owning the
   *  slot (the ownership diagnostic still protects it from author writes) but
   *  writes nothing until resumed. Idempotent. */
  suspend(): void {
    this.suspended = true;
    if (this.id >= 0) K!.suspend(this.id);
  }

  /** Resume from suspension and re-evaluate against current state now — the
   *  displaced driver taking its slot back on the animator's completion
   *  (animation.md §2 rule 4: resumed, not reinstated with a stale output). */
  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    if (this.id >= 0) {
      outer.push(K!.active[0]);
      try { K!.resume(this.id); } finally { outer.pop(); }
      rethrow();
    } else this.run();
  }
}

/** The stale check, for tooling: every program constraint whose body, computed
 *  afresh at rest, disagrees with the value its slot holds. Each one is an
 *  update the dependency wiring missed. Call it after a settle, at rest. */
/** @internal Every live rule `pick` accepts (a view's going freezes those its subtree holds). */
export function rulesWhere(pick: (r: Constraint) => boolean): Constraint[] {
  const out: Constraint[] = [];
  for (const r of RULES) if (r != null && pick(r)) out.push(r);
  return out;
}

export function staleRules(): Array<{ rule: Constraint; held: unknown; fresh: unknown }> {
  const out: Array<{ rule: Constraint; held: unknown; fresh: unknown }> = [];
  for (const r of RULES) {
    if (r == null) continue;   // a retired id, or a hole the table never filled
    const d = r.freshDiff();
    if (d !== null) out.push({ rule: r, ...d });
  }
  return out;
}

/** Run `fn` reading as a constraint does (a Time's facts as of its last tick,
 *  not the live clock), while linking no edge to any rule: the reads collect
 *  into a set that is thrown away. */
function asTracked<T>(fn: () => T): T {
  const c = S.collecting, a = ACTIVE[0];
  drainTrack();
  S.collecting = new Set(); ACTIVE[0] = -1;
  try { return fn(); } finally { drainTrack(); S.collecting = c; ACTIVE[0] = a; }
}

/** Equal for the stale check: numbers within a rounding hair, records and
 *  arrays field by field, anything else (a view, a function) by identity. */
function sameValue(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return (a !== a && b !== b) || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object" || depth > 6) return false;
  const pa = Object.getPrototypeOf(a), pb = Object.getPrototypeOf(b);
  if (pa !== pb || (pa !== Object.prototype && pa !== Array.prototype && pa !== null)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth + 1)) return false;
  return true;
}

// ── The scheduler ───────────────────────────────────────────────────────────
//
// Writes batch (language §7): a write updates its value immediately, but
// dependents recompute once, at the settle — which runs as a microtask, so a
// whole synchronous turn of writes coalesces and settles *before* the
// browser's next render step (microtasks drain ahead of rAF). The kernel
// queues; `schedule()` (its callback) arms the microtask.

/** Evaluate `fn` with NO tracker listening — neither the dynamic collector
 *  nor the kernel's active rule sees its reads (a declared default refreshed
 *  at displacement, attributes.ts own(): a read made on the newcomer's behalf
 *  must not become an edge of whatever rule happens to be running). */
export function untracked<T>(fn: () => T): T {
  const c = S.collecting, a = ACTIVE[0];
  drainTrack();   // reads so far belong to the rule that is active now
  S.collecting = null; ACTIVE[0] = -1;
  try { return fn(); } finally { drainTrack(); S.collecting = c; ACTIVE[0] = a; }   // reads made untracked drain to nobody
}

/** Steps registered by `afterSettle`, drained at the close of the settle. */
const after: Array<() => void> = [];
/** The first error a step threw in this settle, thrown when the settle has completed. */
let stepError: { e: unknown } | null = null;
/** The runtime's own steps, each registered once behind a flag it clears as it runs (the host writes of
 *  a settle, the drawings, the views to bear): a settle that fails runs them all the same. Dropped with
 *  the rest, the flag would stand for good and the step never be registered again. */
const OWN = new WeakSet<() => void>();
export function afterSettleAlways(fn: () => void): void { OWN.add(fn); afterSettle(fn); }

/** Run `fn` exactly once, at the close of the current settle — constraints
 *  quiescent, replication reconciled, layout placed, sizes derived, nothing
 *  painted yet (language §7: the settle is a microtask, ahead of the
 *  backends' paint). The far side of the landing: a handler's writes take
 *  effect at the settle, so a function registered inside a handler reads the
 *  world *after* that handler's change. Writes it makes fold into the
 *  same settle (the drain loops back to quiescence), so a correction lands
 *  in the same frame as the change it corrects. Registered outside any
 *  pending settle, it gets a settle of its own. */
export function afterSettle(fn: () => void): void {
  after.push(fn);
  if (!inSettle) schedule();
}

/** A region cell whose data has left its dataset (data.ts wakeTree): its
 *  kernel cell goes back at the close of the settle that woke its readers —
 *  not before, while the wake is still queued in the ring — if by then no
 *  rule listens to it. A reader that still reads it (a record moved, or held
 *  by an attribute) keeps it, and the cell is returned when its data is
 *  collected (data.ts RETIRE). One still read is looked at again after each
 *  later settle that retires more: a reader that lags (a deferred rule, a
 *  hidden view's) lets go of it a frame or more later. Freed, a Cell takes a
 *  fresh id if read again. */
const retiring: Cell[] = [];
let retireArmed = false;
export function retireCell(c: Cell): void {
  if (c.id < 0 || c.owned) return;
  retiring.push(c);
  if (!retireArmed) { retireArmed = true; afterSettleAlways(freeRetired); }
}
/** Retire the region cells inside a value that has left its place (data.ts
 *  retireTree; an attribute's old object value, attributes.ts writeRef). */
let retireValueHook: (v: unknown) => void = () => {};
export function setRetireValue(f: (v: unknown) => void): void { retireValueHook = f; }
export function retireValue(v: unknown): void { if (v !== null && typeof v === "object") retireValueHook(v); }
function freeRetired(): void {
  retireArmed = false;
  let n = 0;
  for (const c of retiring) {
    if (c.id < 0) continue;                                // freed meanwhile (collected, or retired twice)
    if (!K!.listened(c.id)) c.free(); else retiring[n++] = c;
  }
  retiring.length = n;
}

/** Re-evaluate everything invalidated, to quiescence: all value constraints
 *  (phase 0), then draw re-records (phase 1) — looping back if a draw body
 *  wrote reactive state. Then drain the afterSettle steps and deliver change
 *  events, looping back to quiescence again if either wrote. Runs
 *  automatically as a microtask after any write; exported so tests (and
 *  tooling) can force a deterministic settle. Throws DeclareError on a
 *  constraint cycle. */
let settleCount = 0;
/** What settling has cost since the page began (or since a tool zeroed it): the count and
 *  the time, in every renderer and host alike — a settle is the same work wherever it runs.
 *  Read by measuring tools as `globalThis.__declareMeter`; only in builds with the
 *  development switches, so a shipped bundle neither carries nor pays for it. */
type Meter = { settles: number; settleMs: number };
/** Standing checks that run as a settle opens, before any rule: what must see the
 *  world as it was shown before this settle's writes take effect (a keyed view
 *  whose key was written begins its going while it still shows the old value). */
const opening: (() => void)[] = [];
export function beforeSettle(fn: () => void): () => void {
  opening.push(fn);
  return () => { const i = opening.indexOf(fn); if (i >= 0) opening.splice(i, 1); };
}

export function settle(): void {
  if (K === null || inSettle) return;
  if (opening.length > 0) for (const fn of [...opening]) fn();
  // DIAGNOSTIC: `globalThis.__declareSettleTrace = true` prints who keeps
  // calling settle when a storm runs — the stack of every 5000th call.
  if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && (globalThis as { __declareSettleTrace?: boolean }).__declareSettleTrace === true && ++settleCount % 5000 === 0) {
    console.error(`[settle storm] ${settleCount} settles\n` + (new Error().stack ?? "").split("\n").slice(2, 14).join("\n"));
  }
  if (traceHook !== null) traceHook.before();
  if (profileHook !== null) profileHook.before();
  inSettle = true;
  stepsRan = false;
  settledSince = true;
  let r: number;
  if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__) {
    const m = ((globalThis as { __declareMeter?: Meter }).__declareMeter ??= { settles: 0, settleMs: 0 }), t0 = performance.now();
    try { r = K.settle(); }
    finally { inSettle = false; m.settles++; m.settleMs += performance.now() - t0; }
  } else {
    try { r = K.settle(); }
    finally { inSettle = false; }
  }
  if (traceHook !== null) traceHook.after(r);
  if (profileHook !== null) profileHook.after(r);
  // A RULE'S ERROR IS ITS LAST RUN'S: one that threw and then ran clean in the same settle (a loop's
  // pass on a value about to move) has no error at rest. What still threw is named now, in the order
  // the rules first failed, and the first is the settle's.
  if (FAILED.size > 0) {
    for (const f of FAILED.values()) { f.report(); if (settleError === null) settleError = f.e; }
    FAILED.clear();
  }
  if (r < 0 || pendingError !== null) {
    const e = pendingError ?? new DeclareError(`kernel: settle failed (${r})`);
    pendingError = null; settleError = null; stepError = null;
    // (what the settle had worked out reaches the screen, and the runtime's own flags are cleared)
    for (const step of after.splice(0)) if (OWN.has(step)) { try { step(); } catch { /* the settle's own error is the one to throw */ } }
    throw e;
  }
  // (a rule that threw was contained — named, its value kept, every other rule run: the settle
  // completed, so it closes as any settle does, its push and its observers, and says so after)
  const contained = settleError;
  settleError = null;
  // and whatever the close's last pass wrote
  if (r > 0 && pushHook !== null) { const d = K.kdirty(); if (d.length > 0) pushHook(d); }
  // the observers that wait for the whole settle; anything they write is a settle of its own
  if (ended.length > 0) {
    const batch = ended.splice(0);
    for (const fn of batch) fn();
    if (K.pending() || after.length > 0) schedule();
  }
  const step = stepError; stepError = null;
  if (contained !== null) { CONTAINED = contained; throw contained; }
  if (step !== null) throw step.e;
}
/** The rules whose last run in this settle threw: reported as it ends (a later clean run takes a rule
 *  off, and so does the rule's own end). */
const FAILED = new Map<number, { e: unknown; report: () => void }>();
/** The error a settle threw last for a rule it contained (already named and reported). */
let CONTAINED: unknown = null;
/** Was `e` a rule's error the settle contained — reported already, the settle complete? A host's
 *  first settle (a boot) goes on past it: one bad formula costs that attribute, not the program. */
export function wasContained(e: unknown): boolean { return e !== null && e === CONTAINED; }
/** Settle, going on past a rule's contained error (it was reported where it was caught). */
export function settleContaining(): void { try { settle(); } catch (e) { if (!wasContained(e)) throw e; containedFirst ??= e; } }
/** The first rule error a boot settle went on past (reported where it happened), cleared as it is
 *  taken: a headless caller checking a program fails on it as the browser check does. */
let containedFirst: unknown = null;
export function takeContained(): unknown { const e = containedFirst; containedFirst = null; return e; }

let pushHook: ((cells: Uint32Array) => void) | null = null;
/** attributes.ts installs the push sweep (it knows cell → view, slot). */
export function setPushHook(fn: (cells: Uint32Array) => void): void { pushHook = fn; }

// ── observe — the notification half of the app↔host contract ────────────────
//
// A standing watcher over reactive state for JS callers — hosts, shims, a page
// embedding a Declare app. `read` runs under tracking; whenever a settle
// changes what it returns, `onChange` runs ONCE, at the close of that settle
// (constraints quiescent, layout placed, nothing painted — the afterSettle
// vantage). This replaces the hosts' polling loops: the question "did the app
// write X?" is answered at the write, not re-asked per frame. Equal results
// (Object.is; arrays one level shallow, so `() => [app.location, app.waypoint]`
// reads as the pair it means) coalesce to silence.
//
// Not language surface — a `{ }` body needs no subscription because the whole
// language is the subscription. This is for the JS on the far side of an App.
//
// `atEnd`: deliver once the whole settle has ended — every round of it — rather
// than at the close of the round that changed it. The history mirror uses it, so
// a settle in which a handler moves `location` again is still one entry.
export function observe<T>(read: () => T, onChange: (value: T) => void, label = "observe", atEnd = false): () => void {
  let last: T;
  let told: T;
  let first = true;
  let armed = false;
  let live = true;
  const deliver = () => {
    armed = false;
    if (!live || (atEnd && sameResult(told, last))) return;   // moved and moved back over the settle's rounds
    told = last;
    onChange(last);
  };
  const c = new Constraint(label, read, (v) => {
    if (first) { first = false; last = told = v as T; return; }
    if (sameResult(last, v)) return;
    last = v as T;
    if (armed) return;    // one call per settle (per round, unless atEnd), with the final value
    armed = true;
    if (atEnd) { ended.push(deliver); if (!inSettle) schedule(); }
    else afterSettle(deliver);
  });
  c.run();
  return () => { live = false; c.dispose(); };
}
/** The `atEnd` observers armed in this settle, run once it has ended (settle()). */
const ended: Array<() => void> = [];

/** observe's result equality: Object.is, plus one level of array shallow-compare. */
function sameResult(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  return false;
}
