// runtime-metrics — RuntimeMetrics on the object model: the report (runtime-metrics-core.ts) over
// its programs, slot blocks and trees, and the member a program declares.
import { Node, onDiscard, authoredName } from "./node.js";
import { View, fireEvent, nodeLabel } from "./view.js";
import { defineAttributes, setBound, pooledBlockCells, eachBlockHolder } from "./attributes.js";
import { pooledDataCells } from "./bind.js";
import { kernel, afterSettle, noteOrigin } from "./reactive.js";
import { programs, programOf, holdingsOf, ownerOfRoot } from "./owners.js";
import { declareName, descendsFromNamed } from "./declare-name.js";
import { timeHost } from "./wallclock.js";
import { useMetricsRuntime, recordsIn, reportFor, record, startMeasuring, addMetricsMember, removeMetricsMember, type Walked, type RuntimeReport, type RuntimeAlert } from "./runtime-metrics-core.js";
export { pageReport, type RuntimeReport, type RuntimeAlert } from "./runtime-metrics-core.js";


/** Bytes a program holds now: the page's own counts every kernel table; a hosted
 *  one counts its views, the cells of their slot blocks, and its rules. */
function usedBytes(owner: number): number {
  const K = kernel(), u = K.unitBytes;
  if (owner === 0) {
    const live = K.live();
    let b = Math.max(0, live[0] - pooledBlockCells() - pooledDataCells()) * u[0];
    for (let i = 1; i < live.length; i++) b += live[i] * u[i];
    return b;
  }
  const h = holdingsOf(owner);
  return h.cells * u[0] + h.rules * u[1] + h.views * u[3];
}


function walk(owner: number): Walked {
  const w: Walked = { byClass: new Map(), reached: 0, hidden: 0, seen: new Set(), images: { count: 0, bytes: 0 }, videos: 0,
    datasets: 0, records: 0, sources: { count: 0, loading: 0, failed: 0 }, virtualRows: 0, virtualLists: 0, overlays: 0 };
  const lists = new Set<Node>();
  const kinds = new Map<Function, string>();   // a class's kind, once per class
  const kindOf = (n: Node): string => {
    const c = n.constructor;
    let k = kinds.get(c);
    if (k === undefined) {
      k = descendsFromNamed(n, "DataSource") ? "source" : descendsFromNamed(n, "Dataset") ? "dataset"
        : descendsFromNamed(n, "Image") ? "image" : descendsFromNamed(n, "Video") ? "video"
        : descendsFromNamed(n, "Floating") ? "overlay" : "";
      kinds.set(c, k);
    }
    return k;
  };
  // `shown`: no view above this one is hidden — a view under a hidden one is
  // built, bound and kept current, and seen by no one
  const visit = (n: Node, shown: boolean): void => {
    const k = kindOf(n);
    if (n instanceof View) {
      w.reached++; w.seen.add(n);
      if (!shown) w.hidden++;
      else if ((n as unknown as { visible?: boolean }).visible === false) shown = false;
      const c = n.constructor;
      w.byClass.set(c, (w.byClass.get(c) ?? 0) + 1);
      // a list whose replicated rows are virtualized now: its rows built are the views it holds
      if ((n as unknown as { virtualized?: boolean }).virtualized === true) { lists.add(n); for (const r of n.children) if (r instanceof View) w.virtualRows++; }
      if (k === "image") {
        const v = n as unknown as { naturalWidth?: number; naturalHeight?: number };
        const px = (Number(v.naturalWidth) || 0) * (Number(v.naturalHeight) || 0);
        if (px > 0) { w.images.count++; w.images.bytes += px * 4; }
      } else if (k === "video") w.videos++;
      else if (k === "overlay" && (n as unknown as { shown?: boolean }).shown === true) w.overlays++;
    } else if (k === "dataset" || k === "source") {
      w.datasets++;
      w.records += recordsIn((n as unknown as { value?: unknown }).value);
      if (k === "source") {
        const s = n as unknown as { loading?: boolean; failed?: boolean };
        w.sources.count++;
        if (s.loading === true) w.sources.loading++;
        if (s.failed === true) w.sources.failed++;
      }
    }
    for (const c of n.children) visit(c, shown);
  };
  for (const p of programs()) if (owner === 0 || p.owner === owner) visit(p.root, true);
  w.virtualLists = lists.size;
  return w;
}

/** Views live in no program's tree: not torn down, still holding their slot block
 *  (the memory a leaked view keeps), and not reached by the walk of every tree.
 *  Found at report time from the blocks, so nothing is counted as views are made. */
function viewsInNoTree(w: Walked): View[] {
  const out: View[] = [];
  eachBlockHolder((h) => { if (h instanceof View && !(h as unknown as { $tornDown: boolean }).$tornDown && !w.seen.has(h)) out.push(h); });
  return out;
}
/** What is moving, by its place in the tree; one with no name of its own (a
 *  Spring written inline) is named by its owner and the attribute it drives:
 *  "app.ball's Spring on x". */
function movingNames(tickers: readonly unknown[]): string[] {
  const names: string[] = [];
  for (const t of tickers) {
    if (!(t instanceof Node)) continue;
    const drives = (t as unknown as { attribute?: unknown }).attribute;
    names.push(authoredName(t) === null && t.parent !== null && typeof drives === "string" && drives !== ""
      ? `${nodeLabel(t.parent)}'s ${declareName(t)} on ${drives}` : nodeLabel(t));
  }
  return [...new Set(names)];
}


useMetricsRuntime({
  usedBytes, walk,
  viewsInNoTree: (w) => viewsInNoTree(w),
  programs: () => programs().map((p) => ({ owner: p.owner, name: p.name })),
  holdings: (owner) => holdingsOf(owner),
  startedAt: (owner) => programOf(owner)?.startedAt,
  pools: () => ({ slotBlockCells: pooledBlockCells(), dataCells: pooledDataCells() }),
  movingNames,
});

// ── the member ──────────────────────────────────────────────────────────────
// `report` is a fact in the Time pattern: a tracked read registers demand, and
// only then does the tick run; an untracked read (a handler's) reports as of that
// moment. `onAlert` fires when something happens, never on the tick.
let DEMAND: (m: RuntimeMetrics) => void;
let OWNER_OF: (m: RuntimeMetrics) => number;

export class RuntimeMetrics extends Node {
  /** How often `report` refreshes while something reads it, in milliseconds. */
  declare tick: number;
  declare report: RuntimeReport;

  /** The page's report, as of now: every program on it, the ones it hosts
   *  listed in `memory.programs`. (A member reports on its own program.) */
  static report(): RuntimeReport { return reportFor(0); }
  /** Name a state the page returns to: what is live is recorded once this
   *  settle has finished, and compared with the last return to the same name. */
  static checkpoint(name: string): void {
    startMeasuring();
    const key = String(name);
    afterSettle(() => record(0, key));
  }

  #alarm: unknown = null;
  #demanded = false;
  #started = false;
  /** The program this member reports on: its tree's, found once it is in one. */
  #owner = 0;

  static {
    DEMAND = (m) => { if (!m.#demanded) { m.#demanded = true; m.#arm(); } };
    OWNER_OF = (m) => m.#started ? m.#owner : ownerOfRoot(m.$root);
  }

  constructor() {
    super();
    onDiscard(this, () => { this.#disarm(); removeMetricsMember(this.#owner, this); });
  }

  /** Construction-complete (instantiate.ts): the fact stands from the first settle. */
  $autoStart(): void {
    if (this.#started) return;
    this.#started = true;
    startMeasuring();
    this.#owner = ownerOfRoot(this.$root);
    addMetricsMember(this.#owner, this);
    this.#refresh();
    this.#arm();   // a read before the start registered demand already
  }

  /** @internal Something happened (record above, and the other areas' counters). */
  $alert(a: RuntimeAlert): void { fireEvent(this, "alert", a); }

  #refresh(): void {
    noteOrigin("RuntimeMetrics refreshed", this);
    setBound(this, "report", reportFor(this.#owner));
  }

  #arm(): void {
    if (!this.#demanded || !this.#started || this.#alarm !== null) return;
    const ms = Math.max(100, Number(this.tick) || 5000);
    this.#alarm = timeHost().setTimeout(() => { this.#alarm = null; this.#refresh(); this.#arm(); }, ms);
  }

  #disarm(): void {
    if (this.#alarm !== null) { timeHost().clearTimeout(this.#alarm); this.#alarm = null; }
    this.#demanded = false;
  }
}

defineAttributes(RuntimeMetrics as never, {
  tick: { def: 5000 },
  report: { def: null, onTrack: (m: RuntimeMetrics) => DEMAND(m), live: (m: RuntimeMetrics) => reportFor(OWNER_OF(m)) },
} as never);
