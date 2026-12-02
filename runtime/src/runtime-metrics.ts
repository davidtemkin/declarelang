// runtime-metrics — how a running program is doing, reported to the program
// itself (docs/system-design/memory.md; guide chapter 5, "Measuring a running
// program").
//
//   const r = RuntimeMetrics.report()          // the report, as of now
//   RuntimeMetrics.checkpoint(app.location)    // "a state the program returns to"
//   metrics: RuntimeMetrics [ tick = 5000, onAlert(a: RuntimeAlert) { … } ]
//
// A report is a set of areas, directly on it: `memory`, `growth`, and (as they
// are built) frames, input, graphics, data and the rest; `internals` is the
// runtime's own counters. Areas and fields are only ever added, never removed or
// renamed, except inside `internals`, which can change in any release.
//
// Memory is in bytes: the kernel's tables that hold the program's views, values,
// rules and expressions, each entry at its cost in the kernel's own layout. Views
// are counted when a report is asked for, by walking the live trees, so nothing
// is paid per view as views are made; a view live but in no tree is found from
// the slot blocks (`memory.outOfTree`, viewsInNoTree below).
//
// The statics report on the page: every program on it, the ones it hosts listed
// in `memory.programs`. A member reports on the program whose tree it is in.
//
// This module ships only in a program that names `RuntimeMetrics` (compiler/src/
// capabilities.ts). The counters it reads ship always.

import { Node, onDiscard, authoredName } from "./node.js";
import { View, fireEvent, nodeLabel } from "./view.js";
import { defineAttributes, setBound, pooledBlockCells, eachBlockHolder } from "./attributes.js";
import { pooledDataCells } from "./bind.js";
import { kernel, afterSettle, noteOrigin, untracked, setOriginHook } from "./reactive.js";
import { sharedClock } from "./animate.js";
import { programs, programOf, holdingsOf, ownerOfRoot } from "./owners.js";
import { declareName, classSource, descendsFromNamed } from "./declare-name.js";
import { measureMemoStats } from "./measure.js";
import { counts, lastFailureSeen, graphicsFigures, openStreams, drawImages, setAlertSink, frames, setMovingNamer, now, type GraphicsFigures } from "./metric-sources.js";
import { DECLARE_VERSION } from "./version.js";
import { timeHost } from "./wallclock.js";

/** What a program reads in a report; `internals` is unpromised. The compiler
 *  declares the same shape for programs (compiler/src/scaffold.ts, RuntimeReport). */
export interface RuntimeReport {
  at: number;
  memory: {
    used: number; peak: number; reserved: number;
    views: number; hidden: number; outOfTree: number; outOfTreeClasses: string[];
    programs: { name: string; views: number; bytes: number }[];
    byClass: { className: string; views: number; source?: string }[];
    jsHeap: number | null;
  };
  growth: { checkpoint: string; what: string; perVisit: number; visits: number }[];
  graphics: {
    drawings: { count: number; bytes: number };
    images: { count: number; bytes: number };
    layers: number | null;
    rasterCache: { entries: number; bytes: number; budgetScale: number; shrinks: number; paints: number; rasterized: number } | null;
    estimated: boolean;
  };
  data: {
    datasets: number; records: number;
    sources: { count: number; loading: number; failed: number };
    streams: number;
    network: { requests: number; failures: number; bytes: number; ms: number };
    virtualized: { lists: number; rows: number };
  };
  media: { audio: { sounds: number; bytes: number }; videos: number };
  text: { faces: number; measures: number; measureMs: number; measureHits: number; cacheClears: number };
  failures: { total: number; rules: number; handlers: number; fetches: number; last: { kind: string; where: string; message: string } | null };
  frames: { motion: number; slow: number; long: number; longest: number; interval: number | null; lastLong: { ms: number; moving: string } | null };
  input: { interactions: number | null; slow: number; worst: { ms: number; event: string; cause: string } | null } | null;
  activity: { animations: number; moving: string[]; overlays: number };
  startup: { path: string | null; compile: number | null; render: number | null; firstFrame: number | null };
  environment: { version: string; build: "production" | "debug"; renderer: "dom" | "canvas" | "gpu" | "mac" | null; kernel: "wasm" | "js"; host: "web" | "mac" | "headless" };
  internals: Record<string, unknown>;
}
export interface RuntimeAlert { kind: "growth" | "longFrame" | "slowInput" | "failure"; message: string; value: number }

const TABLES = ["cells", "rules", "edges", "views", "code", "consts"] as const;

/** The most each hosted program has held, as reports have seen it (the page's
 *  peak comes from the kernel's high-water marks). */
const PEAK = new Map<number, number>();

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

/** The live trees of the programs a report covers, walked once: views per
 *  class and how many the walk reached, and the nodes the report counts by
 *  kind — images, videos, datasets and sources, virtualized rows. Classes are
 *  recognized by name (declare-name.ts), so a build need not carry them. */
interface Walked {
  byClass: Map<Function, number>; reached: number; hidden: number; seen: Set<Node>;
  images: { count: number; bytes: number }; videos: number;
  datasets: number; records: number; sources: { count: number; loading: number; failed: number };
  virtualRows: number; virtualLists: number; overlays: number;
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
/** A class as the report names it: its name, and where it was declared when known. */
function classLabel(c: Function): string {
  const src = classSource(c);
  return src === undefined ? className(c) : `${className(c)} (${src})`;
}

/** The records a dataset holds: the elements of the arrays in its value, to two
 *  levels (a list of records, or a record of lists). Array lengths only — a
 *  million issues are counted without being looked at. */
function recordsIn(v: unknown, depth = 0): number {
  if (Array.isArray(v)) return v.length;
  if (depth >= 1 || v === null || typeof v !== "object") return 0;
  let n = 0;
  for (const k in v as Record<string, unknown>) n += recordsIn((v as Record<string, unknown>)[k], depth + 1);
  return n;
}

function className(c: Function): string { return declareName({ constructor: c }); }

function memoryOf(owner: number, w: Walked): RuntimeReport["memory"] {
  const K = kernel(), u = K.unitBytes;
  const used = usedBytes(owner);
  let peak: number;
  if (owner === 0) {
    const hw = K.highWater();
    peak = 0;
    for (let i = 0; i < hw.length; i++) peak += hw[i] * u[i];
    peak = Math.max(peak, used);
  } else {
    peak = Math.max(PEAK.get(owner) ?? 0, used);
    PEAK.set(owner, peak);
  }
  const lost = owner === 0 ? viewsInNoTree(w) : [];
  const outOfTree = lost.length;
  const views = w.reached + outOfTree;
  const { byClass } = w;
  const rows: RuntimeReport["memory"]["byClass"] = [];
  for (const [c, n] of byClass) {
    const src = classSource(c);
    rows.push(src === undefined ? { className: className(c), views: n } : { className: className(c), views: n, source: src });
  }
  rows.sort((a, b) => b.views - a.views);
  const heap = (globalThis as { performance?: { memory?: { usedJSHeapSize?: number } } }).performance?.memory?.usedJSHeapSize;
  return {
    used, peak,
    // a hosted program shares the page's block: what is reserved is the page's
    reserved: K.arenaBytes(),
    views, hidden: w.hidden, outOfTree,
    // which classes they are, most first: what to look for
    outOfTreeClasses: countedLabels(lost.map((v) => classLabel(v.constructor))),
    programs: owner === 0
      ? programs().filter((p) => p.owner !== 0).map((p) => ({ name: p.name, views: holdingsOf(p.owner).views, bytes: usedBytes(p.owner) }))
      : [],
    byClass: rows,
    jsHeap: typeof heap === "number" ? heap : null,
  };
}

function internals(): Record<string, unknown> {
  const K = kernel();
  const live = K.live(), hw = K.highWater(), cap = K.capacities(), u = K.unitBytes;
  const tables: Record<string, unknown> = {};
  TABLES.forEach((t, i) => { tables[t] = { live: live[i], highWater: hw[i], capacity: cap[i], bytesEach: u[i] }; });
  return {
    note: "the runtime's own counters, for working on the runtime: their names and shape can change in any release",
    kernel: K.kind,
    arenaBytes: K.arenaBytes(),
    tables,
    pools: { slotBlockCells: pooledBlockCells(), dataCells: pooledDataCells() },
    programs: programs().map((p) => ({ owner: p.owner, name: p.name, ...holdingsOf(p.owner) })),
  };
}

// ── checkpoints and growth ──────────────────────────────────────────────────
// A checkpoint names a state the program returns to. What is live is recorded
// once the settle that follows the call has finished (the state the name stands
// for has arrived by then), and compared with the last return: each class's
// views, views in no tree, and memory. Larger on three returns in a row is
// growth. One entry per checkpoint and what grew; an alert the first time.
const GROWN_AFTER = 3;
const BYTES_NOISE = 1024;
interface Visit { bytes: number; outOfTree: number; byClass: Map<Function, number>; others: Map<string, number> }
interface Run { streak: number; deltas: number[]; alerted: boolean }
interface Mark { last: Visit | null; runs: Map<string, Run> }
const MARKS = new Map<number, Map<string, Mark>>();
const GROWTH = new Map<number, Map<string, RuntimeReport["growth"][number]>>();
const LISTENERS = new Map<number, Set<RuntimeMetrics>>();

function measure(owner: number): Visit {
  const w = walk(owner);
  const g = graphicsFigures(), drawn = drawImages();
  // the other things that should come back to where they were on a return
  const others = new Map<string, number>([
    ["drawing bytes", g?.drawings.bytes ?? 0],
    ["images", w.images.count + drawn.count],
    ["records", w.records],
    ["open streams", openStreams()],
  ]);
  return { bytes: usedBytes(owner), outOfTree: owner === 0 ? viewsInNoTree(w).length : 0, byClass: w.byClass, others };
}

function record(owner: number, name: string): void {
  let marks = MARKS.get(owner);
  if (marks === undefined) MARKS.set(owner, (marks = new Map()));
  let m = marks.get(name);
  if (m === undefined) marks.set(name, (m = { last: null, runs: new Map() }));
  const now = measure(owner), prev = m.last;
  m.last = now;
  if (prev === null) return;
  // what may have grown since the last return, as (what, by how much)
  const deltas = new Map<string, number>();
  for (const [c, n] of now.byClass) {
    const src = classSource(c);
    deltas.set(`views: ${className(c)}${src !== undefined ? ` (${src})` : ""}`, n - (prev.byClass.get(c) ?? 0));
  }
  deltas.set("views in no tree", now.outOfTree - prev.outOfTree);
  for (const [what, n] of now.others) deltas.set(what, n - (prev.others.get(what) ?? 0));
  const bytes = now.bytes - prev.bytes;
  const grown: [string, number][] = [];
  let counted = false;
  for (const [what, d] of deltas) { if (d > 0) counted = true; if (step(m, what, d > 0, d)) grown.push([what, d]); }
  // memory on its own: a return on which some count grew explains its memory,
  // and ends memory's own run; only memory that grows with nothing to show for
  // it, three returns in a row, is reported as memory
  if (step(m, "memory", !counted && bytes > BYTES_NOISE, bytes)) grown.push(["memory", bytes]);
  // every quantity that grew goes in the report; the ones crossing the line for
  // the first time are told together, as one alert for this return
  const fresh: string[] = [];
  let first = 0;
  for (const [what] of grown) {
    const r = m.runs.get(what)!;
    const per = report1(owner, name, what, r);
    if (!r.alerted) { r.alerted = true; fresh.push(`${what} ${per >= 0 ? "+" : ""}${per}${what === "memory" || what === "drawing bytes" ? " bytes" : ""}`); if (fresh.length === 1) first = per; }
  }
  if (fresh.length === 0) return;
  const a: RuntimeAlert = { kind: "growth", value: first,
    message: `on each of the last ${GROWN_AFTER} returns to "${name}": ${fresh.join(", ")}` };
  for (const h of LISTENERS.get(owner) ?? []) h.$alert(a);
}

/** One quantity's run of returns that grew; true once it is growth. */
function step(m: Mark, what: string, grew: boolean, d: number): boolean {
  let r = m.runs.get(what);
  if (!grew) { if (r !== undefined) { r.streak = 0; r.deltas.length = 0; } return false; }
  if (r === undefined) m.runs.set(what, (r = { streak: 0, deltas: [], alerted: false }));
  r.streak++;
  r.deltas.push(d);
  if (r.deltas.length > GROWN_AFTER) r.deltas.shift();
  return r.streak >= GROWN_AFTER;
}

/** Record one quantity's growth in the report; its growth per return. */
function report1(owner: number, checkpoint: string, what: string, r: Run): number {
  const perVisit = Math.round(r.deltas.reduce((a, b) => a + b, 0) / r.deltas.length);
  let list = GROWTH.get(owner);
  if (list === undefined) GROWTH.set(owner, (list = new Map()));
  list.set(`${checkpoint}\u0000${what}`, { checkpoint, what, perVisit, visits: r.streak });
  return perVisit;
}

function growthOf(owner: number): RuntimeReport["growth"] {
  return [...(GROWTH.get(owner)?.values() ?? [])].map((g) => ({ ...g }));
}

/** A report reads every live tree; it is read untracked, so a { } that asks for
 *  one does not come to depend on everything in it (a constraint that wants it
 *  kept current reads the member's `report` fact, which refreshes on its tick). */
function reportFor(owner: number): RuntimeReport { startMeasuring(); return untracked(() => assemble(owner)); }
function assemble(owner: number): RuntimeReport {
  const started = programOf(owner)?.startedAt ?? timeHost().now();
  const w = walk(owner);
  const g = graphicsFigures();
  const drawn = drawImages();
  const last = lastFailureSeen();
  return {
    at: timeHost().now() - started,
    memory: memoryOf(owner, w),
    growth: growthOf(owner),
    graphics: {
      drawings: g?.drawings ?? { count: 0, bytes: 0 },
      images: { count: w.images.count + drawn.count, bytes: w.images.bytes + drawn.bytes },
      layers: g?.layers ?? null,
      rasterCache: g?.rasterCache ?? null,
      // the web reports no graphics memory: these are sizes, times four bytes a pixel
      estimated: true,
    },
    data: {
      datasets: w.datasets, records: w.records, sources: w.sources,
      streams: openStreams(),
      network: { requests: counts.requests, failures: counts.requestFailures, bytes: counts.requestBytes, ms: Math.round(counts.requestMs) },
      virtualized: { lists: w.virtualLists, rows: w.virtualRows },
    },
    media: { audio: { sounds: counts.sounds, bytes: counts.soundBytes }, videos: w.videos },
    text: { faces: counts.faces, measures: counts.measures, measureMs: Math.round(counts.measureMs * 10) / 10, measureHits: measureMemoStats.hits, cacheClears: measureMemoStats.clears },
    failures: {
      total: counts.ruleFailures + counts.handlerFailures + counts.requestFailures,
      rules: counts.ruleFailures, handlers: counts.handlerFailures, fetches: counts.requestFailures,
      last: last === null ? null : { ...last },
    },
    frames: {
      motion: frames.motion, slow: frames.slow, long: frames.long, longest: round1(frames.longest),
      interval: frames.gaps > 0 ? round1(frames.gapMs / frames.gaps) : null,
      lastLong: frames.lastLong === null ? null : { ms: round1(frames.lastLong.ms), moving: frames.lastLong.moving },
    },
    input: inputOf(),
    activity: { animations: sharedClock.tickersNow().length, moving: movingNames(sharedClock.tickersNow()), overlays: w.overlays },
    startup: startupOf(),
    environment: environmentOf(g),
    internals: internals(),
  };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

// ── input: the browser's own measure of each event (the Event Timing API) ────
// The browser times every event from the input to the frame that shows its
// result, and reports to an observer those that took DURATION_FLOOR_MS or more;
// nothing is timed on the runtime's input path. Where the browser has no Event
// Timing, `input` is null. What ran inside a slow one is named from the labels
// of the user code the runtime ran (reactive.ts noteOrigin), kept with their
// times, the last RAN_KEPT of them. Both start the first time anything asks
// (a report, a checkpoint, a member starting), so a page that carries this
// module and never asks pays nothing; the browser's own buffer of recent
// events brings in the inputs from before, without their causes.
const DURATION_FLOOR_MS = 50;
/** An input slower than this is slow (the line at which the web's own measure
 *  of responsiveness, Interaction to Next Paint, stops calling it good). */
const SLOW_INPUT_MS = 200;
const RAN_KEPT = 32;
const ran: { at: number; label: string }[] = [];
const inputSeen = { supported: false, slow: 0, worst: null as { ms: number; event: string; cause: string } | null };

interface EventEntry { name: string; duration: number; processingStart: number; processingEnd: number; interactionId?: number }
/** A batch of the browser's entries. One interaction (a click: pointerdown,
 *  pointerup, click…) is several entries sharing an interactionId; it is counted
 *  once, as long as its slowest entry. Its cause is the user code that took
 *  longest in it: each label runs until the next one starts, or until its
 *  event's handlers end. Entries with no interaction (a hover, a move) are not
 *  interactions. */
function noteEntries(entries: readonly EventEntry[]): void {
  const byId = new Map<number, EventEntry[]>();
  for (const e of entries) {
    const id = e.interactionId ?? 0;
    if (id === 0) continue;
    let g = byId.get(id);
    if (g === undefined) byId.set(id, (g = []));
    g.push(e);
  }
  for (const g of byId.values()) {
    let ms = 0, event = g[0].name, cause = "", longest = -1;
    for (const e of g) {
      if (e.duration > ms) ms = e.duration;
      for (let i = 0; i < ran.length; i++) {
        const r = ran[i];
        if (r.at < e.processingStart - 1 || r.at > e.processingEnd + 1) continue;
        const end = i + 1 < ran.length && ran[i + 1].at <= e.processingEnd + 1 ? ran[i + 1].at : e.processingEnd;
        if (end - r.at > longest) { longest = end - r.at; cause = r.label; event = e.name; }
      }
    }
    // no user code ran inside it: the time went to the runtime's own work
    // (building a program, laying out, painting)
    const ranUserCode = cause !== "";
    if (!ranUserCode) cause = "runtime work, no handler ran";
    if (inputSeen.worst === null || ms > inputSeen.worst.ms) inputSeen.worst = { ms, event, cause };
    if (ms < SLOW_INPUT_MS) continue;
    inputSeen.slow++;
    const a: RuntimeAlert = { kind: "slowInput", value: ms,
      message: `a ${event} took ${Math.round(ms)} ms to show its result${ranUserCode ? `; it ran ${cause}` : "; no handler ran in it: the time was the runtime's own work"}` };
    for (const set of LISTENERS.values()) for (const m of set) m.$alert(a);
  }
}
let measuring = false;
/** Start measuring input, once: the first report, checkpoint or member. */
function startMeasuring(): void {
  if (measuring) return;
  measuring = true;
  const PO = (globalThis as { PerformanceObserver?: { new (cb: (list: { getEntries(): unknown[] }) => void): { observe(o: object): void }; supportedEntryTypes?: readonly string[] } }).PerformanceObserver;
  if (PO?.supportedEntryTypes?.includes("event") === true) {
    inputSeen.supported = true;
    new PO((list) => noteEntries(list.getEntries() as EventEntry[]))
      .observe({ type: "event", durationThreshold: DURATION_FLOOR_MS, buffered: true });
    setOriginHook((label) => { ran.push({ at: now(), label }); if (ran.length > RAN_KEPT) ran.shift(); });
  }
}
function inputOf(): RuntimeReport["input"] {
  if (!inputSeen.supported) return null;
  const count = (globalThis as { performance?: { interactionCount?: number } }).performance?.interactionCount;
  const w = inputSeen.worst;
  return { interactions: typeof count === "number" ? count : null, slow: inputSeen.slow,
    worst: w === null ? null : { ms: round1(w.ms), event: w.event, cause: w.cause } };
}

// what was moving in a long frame: the nodes on the clock, by their place in the tree
setMovingNamer((tickers) => movingNames(tickers).slice(0, 3).join(", "));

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

/** Labels counted, most first: "Row (list.declare:12:5) ×3". */
function countedLabels(labels: readonly string[]): string[] {
  const n = new Map<string, number>();
  for (const l of labels) n.set(l, (n.get(l) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([l, k]) => (k > 1 ? `${l} \u00d7${k}` : l));
}

/** How the page came up, from the stages its boot already puts on the browser's
 *  performance timeline (browser/boot-page.js perfStage): the boot path taken,
 *  the in-browser compile and the render, ms; and the first painted frame, ms
 *  from navigation start. null where a stage did not run (a prewarmed page
 *  compiles nothing) or there is no timeline (a headless run, the Mac host). */
function startupOf(): RuntimeReport["startup"] {
  const p = (globalThis as { performance?: { getEntriesByName?(n: string): { startTime: number; duration: number }[] } }).performance;
  const stage = (name: string) => p?.getEntriesByName?.(`declare:${name}`)?.[0] ?? null;
  const ms = (n: number) => Math.round(n * 10) / 10;
  const compile = stage("compile"), render = stage("render"), frame = stage("first-frame");
  const path = (globalThis as { __declarePerf?: { path?: unknown } }).__declarePerf?.path;
  return {
    path: typeof path === "string" ? path : null,
    compile: compile === null ? null : ms(compile.duration),
    render: render === null ? null : ms(render.duration),
    firstFrame: frame === null ? null : ms(frame.startTime + frame.duration),
  };
}

/** What this program runs on: the release, the kind of build, the renderer (the
 *  one that registered its figures; the GPU renderer's or the Mac host's own otherwise), the kernel, the host. */
function environmentOf(g: GraphicsFigures | null): RuntimeReport["environment"] {
  // render=gpu's worker names itself (gpu/env.ts) and runs the Mac host's backend, so it is asked first
  const gpu = (globalThis as { __declareHostName?: string }).__declareHostName === "gpu";
  const host = gpu ? "web" : (globalThis as { __declareMacHost?: unknown }).__declareMacHost !== undefined ? "mac"
    : typeof document !== "undefined" ? "web" : "headless";
  return {
    version: DECLARE_VERSION,
    build: typeof __DECLARE_PRODUCTION__ !== "undefined" && __DECLARE_PRODUCTION__ ? "production" : "debug",
    renderer: g?.renderer ?? (gpu ? "gpu" : host === "mac" ? "mac" : null),
    kernel: kernel().kind,
    host,
  };
}

/** The page's report, for the page API (declare-boot.js runtimeMetrics) and the
 *  inspect bridge: every program on the page. */
export function pageReport(): RuntimeReport { return reportFor(0); }

// Alerts raised where things happen (metric-sources.ts) reach every member: a
// failure is the page's, whichever program it happened in.
setAlertSink((a) => { for (const set of LISTENERS.values()) for (const m of set) m.$alert(a); });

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
    onDiscard(this, () => { this.#disarm(); LISTENERS.get(this.#owner)?.delete(this); });
  }

  /** Construction-complete (instantiate.ts): the fact stands from the first settle. */
  $autoStart(): void {
    if (this.#started) return;
    this.#started = true;
    startMeasuring();
    this.#owner = ownerOfRoot(this.$root);
    let set = LISTENERS.get(this.#owner);
    if (set === undefined) LISTENERS.set(this.#owner, (set = new Set()));
    set.add(this);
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
