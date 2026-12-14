// wake-trace-core — what changed this settle, and what opened it (the naming of what it records is
// the runtime's: TraceNaming).
//
// explain() answers "why does this slot hold this value": the provenance of a
// value. This answers the other question a reactive program raises — "why did
// this settle happen, and what did it change" — the provenance of a change.
// In an imperative program that question has a stack trace; here nothing is
// on a stack, so the runtime keeps the answer instead, for as long as someone
// is asking: a ring of the last N settles, each with what opened it (the user
// code that ran last — a handler, a tick, an arrival), the slots its writes
// changed (the triggers), and every slot the settle changed in response, each
// named by the rule that wrote it.
//
// It is a READING, not a debugger: nothing here alters a settle, and nothing
// runs until `start()` — one null check on the hot paths (reactive.ts
// traceHook) is the whole cost of its existence. Recording keeps cell-level
// deltas (a value table diff at the open and close of each settle) for the
// numeric slots and the JS-store writes for the rest; names are resolved
// when the trace is READ, against the live tree, so recording stays cheap.
import { kernel, setTraceHook, type TraceHook } from "./reactive.js";
import type { Node } from "./view-types.js";
import { declareName } from "./declare-name.js";
import { pathOf as treePath } from "./node-path.js";

/** A value as the trace carries it: primitives verbatim (a string up to 120
 *  characters), anything else absent — the trace names the slot; `explain()`
 *  reads it. */
export type TraceValue = number | boolean | string | null;

/** One slot that changed: where, what, and — for a change the settle made —
 *  the rule that made it. */
export interface TraceChange {
  path: string;
  attr: string;
  from?: TraceValue;
  to?: TraceValue;
  /** The constraint that wrote the value (null: a plain write, or unknown). */
  by: { rule: string; source: string | null; line?: number; file?: string } | null;
}

/** One settle. `triggers` are the writes that opened it (made by user code
 *  since the previous settle closed); `changes` are what it changed in
 *  response. `unnamed` counts cells that moved but belong to no addressable
 *  slot (a rule's internal cell, a retired instance's). */
export interface TraceSettle {
  n: number;
  /** ms since the trace started, at the settle's open */
  at: number;
  /** the settle's own duration, ms */
  ms: number;
  /** the user code that ran before this settle: "onClick on Button 'go'" */
  origin: string[];
  /** rule runs the kernel reported */
  runs: number;
  triggers: TraceChange[];
  changes: TraceChange[];
  unnamed: number;
}

interface Delta { cell: number; from: number; to: number }
interface RefWrite { obj: object; attr: string; from: unknown; to: unknown }
interface Origin { label: string; node: object | null }
interface Raw {
  n: number; at: number; ms: number; origin: Origin[]; runs: number;
  triggers: Delta[]; refsOut: RefWrite[]; touchedOut: number[];
  changes: Delta[]; refsIn: RefWrite[]; touchedIn: number[];
}

const DELTA_CAP = 4000;   // per settle; a replication landing can move more, and the count says so

class Recorder implements TraceHook {
  /** the table as the last settle left it — seeded at start, so the first
   *  recorded settle has a 'before' too */
  private snapshot: Float64Array | null = (() => { const K = kernel(); return Float64Array.from(K.table.subarray(0, K.cells())); })();
  private pre: Float64Array | null = null;        // the table as this settle found it
  private origins: Origin[] = [];
  private touchedOut = new Set<number>();
  private touchedIn = new Set<number>();
  private refsOut: RefWrite[] = [];
  private refsIn: RefWrite[] = [];
  private open = 0;
  private seq = 0;
  readonly t0 = now();
  readonly records: Raw[] = [];
  constructor(public cap: number) {}

  touched(cell: number, inSettle: boolean): void { (inSettle ? this.touchedIn : this.touchedOut).add(cell); }
  wrote(obj: object, attr: string, from: unknown, to: unknown, inSettle: boolean): void {
    const list = inSettle ? this.refsIn : this.refsOut;
    if (list.length < DELTA_CAP) list.push({ obj, attr, from, to });
  }
  origin(label: string, node: object | null): void {
    if (this.origins.length < 8 && !this.origins.some((o) => o.label === label)) this.origins.push({ label, node });
  }

  before(): void {
    const K = kernel();
    this.pre = Float64Array.from(K.table.subarray(0, K.cells()));
    this.open = now();
  }

  after(runs: number): void {
    const K = kernel();
    const live = K.table.subarray(0, K.cells());
    const pre = this.pre ?? live;
    this.records.push({
      n: ++this.seq, at: this.open - this.t0, ms: now() - this.open,
      origin: this.origins.splice(0), runs,
      triggers: diff(this.snapshot, pre), refsOut: this.refsOut.splice(0), touchedOut: [...this.touchedOut],
      changes: diff(pre, live), refsIn: this.refsIn.splice(0), touchedIn: [...this.touchedIn],
    });
    this.touchedOut.clear(); this.touchedIn.clear();
    this.snapshot = Float64Array.from(live);
    this.pre = null;
    if (this.records.length > this.cap) this.records.splice(0, this.records.length - this.cap);
  }
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Every cell whose value differs between two table images. `prev === null`
 *  (nothing recorded yet) compares against nothing: no deltas. */
function diff(prev: Float64Array | null, cur: Float64Array): Delta[] {
  const out: Delta[] = [];
  if (prev === null) return out;
  const n = Math.min(prev.length, cur.length);
  for (let i = 0; i < n; i++) {
    const a = prev[i], b = cur[i];
    if (a !== b && !(a !== a && b !== b)) { out.push({ cell: i, from: a, to: b }); if (out.length >= DELTA_CAP) break; }
  }
  return out;
}

let recorder: Recorder | null = null;

/** Begin recording, keeping the last `cap` settles. Idempotent: a second
 *  start keeps what was recorded and adopts the new cap. */
export function startTrace(cap = 64): void {
  if (recorder !== null) { recorder.cap = Math.max(1, cap); setTraceHook(recorder); return; }
  recorder = new Recorder(Math.max(1, cap));
  setTraceHook(recorder);
}

/** Stop recording. What was recorded stays readable until `clearTrace()`. */
export function stopTrace(): void { setTraceHook(null); }

export function clearTrace(): void { setTraceHook(null); recorder = null; }

export function tracing(): boolean { return recorder !== null; }

/** The recorded settles, resolved against the live tree: cells become
 *  `path.attr`, rules become their label and source. `pathOf` is the
 *  bridge's own addressing (inspect.ts), so the paths match `find()`. */
/** What a runtime names a trace's cells and writes by (the object model's in wake-trace.ts, the
 *  engine's in engine/bridge.ts). */
export interface RuleName { label: string; source: string | null; sourcePos: { line: number; file?: string } | null }
export interface TraceNaming {
  /** The slot a kernel cell is: its view, its name, and `b` for a boolean. */
  slotOfCell(cell: number): { view: object; name: string; kind?: string } | null;
  /** What computes `attr` on `obj` (a JS-store write's rule). */
  ownerOf(obj: object, attr: string): RuleName | null;
  /** The rule that owns a cell. */
  ownerOfCell(cell: number): RuleName | null;
  /** The cells that hold no number, by the node and name that own them. */
  refCells(root: Node): Map<number, { node: Node; attr: string }>;
}

export function readTraceWith(N: TraceNaming, root: Node, pathOf: (n: Node) => string, opts: { onlyTree?: boolean } = {}): TraceSettle[] {
  if (recorder === null) return [];
  const refs = N.refCells(root);
  // `onlyTree`: entries on nodes outside `root` are dropped, and a settle
  // left with nothing is dropped with them — for a reader that shares the
  // runtime with the subject (the Inspector) and must not see itself.
  const onlyTree = opts.onlyTree === true;
  const OUT = " ";
  const where = (n: Node): string => { const a = addr(root, n, pathOf); return onlyTree && a.endsWith("(detached)") ? OUT : a; };
  const by = (c: RuleName | null): TraceChange["by"] => {
    if (c === null) return null;
    const p = c.sourcePos;
    return { rule: c.label, source: c.source !== null ? c.source.trim() : null, ...(p !== null ? { line: p.line, ...(p.file !== undefined ? { file: p.file } : {}) } : {}) };
  };
  const resolve = (deltas: Delta[], writes: RefWrite[], touched: number[], withBy: boolean): { list: TraceChange[]; unnamed: number } => {
    const list: TraceChange[] = [];
    const seen = new Set<string>();
    let unnamed = 0;
    // the JS-store writes first: they carry values and the object itself
    for (const w of writes) {
      const path = where(w.obj as Node);
      seen.add(`${path}.${w.attr}`);
      list.push({ path, attr: w.attr, ...vals(w.from, w.to), by: withBy ? by(N.ownerOf(w.obj, w.attr)) : null });
    }
    for (const d of deltas) {
      const s = N.slotOfCell(d.cell);
      if (s === null) {
        const r = refs.get(d.cell);
        if (r === undefined) { unnamed++; continue; }
        const path = where(r.node);
        if (seen.has(`${path}.${r.attr}`)) continue;
        seen.add(`${path}.${r.attr}`);
        list.push({ path, attr: r.attr, by: withBy ? by(N.ownerOfCell(d.cell)) : null });
        continue;
      }
      const path = where(s.view as Node);
      if (seen.has(`${path}.${s.name}`)) continue;
      seen.add(`${path}.${s.name}`);
      const val = (v: number): number | boolean => (s.kind === "b" ? v !== 0 : v);
      list.push({ path, attr: s.name, from: val(d.from), to: val(d.to), by: withBy ? by(N.ownerOfCell(d.cell)) : null });
    }
    // wakes on cells that hold no number and were not written from the JS
    // store — a node's child list, mostly
    for (const cell of touched) {
      // (or a slot's cell that holds no number of its own: the engine's record a view shows)
      const s = refs.get(cell) === undefined ? N.slotOfCell(cell) : null;
      const r = refs.get(cell) ?? (s !== null ? { node: s.view as Node, attr: s.name } : undefined);
      if (r === undefined) continue;
      const path = where(r.node);
      if (seen.has(`${path}.${r.attr}`)) continue;
      seen.add(`${path}.${r.attr}`);
      list.push({ path, attr: r.attr, by: null });
    }
    return { list: onlyTree ? list.filter((c) => c.path !== OUT) : list, unnamed };
  };
  const inTree = (n: object | null): boolean => {
    if (n === null) return !onlyTree;
    for (let cur: Node | null = n as Node; cur !== null; cur = cur.parent) if (cur === root) return true;
    return false;
  };
  const out: TraceSettle[] = [];
  for (const r of recorder.records) {
    const t = resolve(r.triggers, r.refsOut, r.touchedOut, false);
    const c = resolve(r.changes, r.refsIn, r.touchedIn, true);
    if (onlyTree && t.list.length === 0 && c.list.length === 0) continue;
    const origin = r.origin.filter((o) => !onlyTree || inTree(o.node)).map((o) => o.label);
    out.push({ n: r.n, at: Math.round(r.at * 10) / 10, ms: Math.round(r.ms * 100) / 100, origin, runs: r.runs, triggers: t.list, changes: c.list, unnamed: t.unnamed + c.unnamed });
  }
  return out;
}

/** How many settles the trace has recorded so far (0 when it is not running): a
 *  reader recording beside it (the profiler) tags its own turns with this, to
 *  find a turn's settle in the trace. */
export function traceSeq(): number { return recorder === null ? 0 : recorder.records.length === 0 ? 0 : recorder.records[recorder.records.length - 1].n; }

/** Kernel cells as `path.attr`, against the live tree — a rule's inputs, named
 *  (cells of no addressable slot are left out). */
export function nameCellsWith(N: TraceNaming, root: Node, pathOf: (n: Node) => string, cells: readonly number[]): string[] {
  const refs = N.refCells(root);
  const out = new Set<string>();
  for (const c of cells) {
    const s = N.slotOfCell(c);
    if (s !== null) { out.add(`${addr(root, s.view as Node, pathOf)}.${s.name}`); continue; }
    const r = refs.get(c);
    if (r !== undefined) out.add(`${addr(root, r.node, pathOf)}.${r.attr}`);
  }
  return [...out];
}

/** from/to as the trace carries them — present only for primitives. */
function vals(from: unknown, to: unknown): { from?: TraceValue; to?: TraceValue } {
  const ok = (v: unknown): v is TraceValue => v === null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 120);
  return ok(from) && ok(to) ? { from, to } : {};
}

/** The address of a node — the bridge's path when it is in the tree; inside an
 *  island's own App, the island's address and the path within (`… ▸ app.list.0`);
 *  and an honest label otherwise (a retired instance whose cells still moved). */
function addr(root: Node, n: Node, pathOf: (n: Node) => string): string {
  let top: Node = n;
  for (let cur: Node | null = n; cur !== null; cur = cur.parent) { if (cur === root) return pathOf(n); top = cur; }
  const host = (top as { $hostIsland?: Node | null }).$hostIsland ?? null;
  if (host != null) { const at = addr(root, host, pathOf); if (!at.endsWith("(detached)")) return `${at} ▸ ${treePath(top, n)}`; }
  return `${declareName(n)}(detached)`;
}

/** The cells that hold no number — a string or object slot that something
 *  tracks, a node's child list — by the node and name that own them. Built
 *  per read, from the live tree. */
export function refCellsOfTree(root: Node): Map<number, { node: Node; attr: string }> {
  const out = new Map<number, { node: Node; attr: string }>();
  const walk = (n: Node): void => {
    const cells = (n as unknown as { $cells?: Record<string, { id: number }> }).$cells;
    if (cells !== undefined) for (const [attr, c] of Object.entries(cells)) if (c.id >= 0) out.set(c.id, { node: n, attr });
    const s = (n as unknown as { structure?: { id: number } | null }).structure;
    if (s != null && s.id >= 0) out.set(s.id, { node: n, attr: "children" });
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
}

/** The trace as lines a person reads — one settle per line, its triggers
 *  then its changes, each change with the rule that made it. */
export function traceText(settles: TraceSettle[]): string {
  const v = (c: TraceChange): string => (c.from === undefined ? "changed" : `${fmt(c.from)} → ${fmt(c.to!)}`);
  const lines: string[] = [];
  for (const s of settles) {
    const head = `#${s.n} +${s.at}ms (${s.ms}ms, ${s.runs} runs)${s.origin.length > 0 ? ` ← ${s.origin.join("; ")}` : ""}`;
    const trig = s.triggers.map((c) => `${c.path}.${c.attr} ${v(c)}`).join(" · ");
    lines.push(`${head}${trig !== "" ? `  triggers: ${trig}` : ""}`);
    for (const c of s.changes) {
      const by = c.by === null ? "" : ` ← ${c.by.source !== null ? `{ ${c.by.source} }` : c.by.rule}${c.by.line !== undefined ? ` (${c.by.file !== undefined ? `${c.by.file}:` : "line "}${c.by.line})` : ""}`;
      lines.push(`    ${c.path}.${c.attr} ${v(c)}${by}`);
    }
    if (s.unnamed > 0) lines.push(`    … and ${s.unnamed} cell${s.unnamed === 1 ? "" : "s"} of no addressable slot`);
  }
  return lines.join("\n");
}

const fmt = (x: TraceValue): string =>
  x === null ? "null" : typeof x === "string" ? JSON.stringify(x) : typeof x === "boolean" ? String(x) : Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100);
