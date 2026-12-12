// inspect-service — the `Inspect` body service: the surface the Declare
// Inspector app calls from its `{ }` bodies to interrogate ANOTHER app.
//
// Why a service rather than the `window.__declare` bridge: a `{ }` body cannot
// reach `window` (the sealed-abstraction rule), and shouldn't — the Inspector is
// an ordinary Declare program that happens to be about another program. So the
// host names its subject once (setInspectionTarget) and the language surfaces
// the queries the same way it surfaces Themes, Keys and Focus.
//
// Everything here is a QUERY over the subject plus one mutating verb
// (`evaluate`). The Inspector never reaches into the subject's objects directly,
// so this same surface can later address a subject in another frame or process
// with only the transport changing.

import { Node } from "./node.js";
import { View, App, inheritedCursor } from "./view.js";
import { rootFrameBox } from "./interaction.js";
import { inspect, find, explain, stats, pickAt, explainHit, dependentsOf, expandValue, slotsOf, clock, kindName, nameOf, profileName, type ValueSlice } from "./inspect.js";
import { startProfile, stopProfile, profiling, profileReport, profileText, measureDrawings } from "./profile.js";
import { pathOf, indexStep } from "./node-path.js";
import { clearTrace, readTrace, startTrace, stopTrace, traceText, tracing, type TraceSettle } from "./wake-trace.js";
import { compileExpr } from "./expr.js";
import { bindConstraint } from "./bind.js";
import { ownerOf, disown, ownedSlots } from "./attributes.js";
import { createElementIn } from "./instantiate.js";
import { DeclareError } from "./errors.js";
import { afterSettle } from "./reactive.js";
import { declareName } from "./declare-name.js";

let TARGET: App | null = null;
/** The subject's root-space origin in the Inspector's coordinate space (the
 *  viewport — its overlay is position:fixed). Zero for a top-level app. For an
 *  app embedded in an island the two differ by the island's position, and every
 *  coordinate crossing that boundary — the picker's hit-test in, the highlight
 *  rects out — must be offset by it, or the outline lands somewhere plausible
 *  and wrong.
 *
 *  A FUNCTION, not a captured value: the island moves whenever anything scrolls,
 *  and a stale origin is exactly the failure that survives a casual check. */
type Origin = () => { x: number; y: number };
const ZERO: Origin = () => ({ x: 0, y: 0 });
let ORIGIN: Origin = ZERO;

export { provideEvalParser, type EvalResult } from "./evaluate-core.js";
import { evaluateWith, show, type EvalRuntime, type EvalResult } from "./evaluate-core.js";

/** The object model's side of evaluate (evaluate-core.ts). */
const OM_EVAL: EvalRuntime = {
  find: (root, path) => find(root as never, path),
  isView: (v) => v instanceof View,
  hasCursor: (node) => inheritedCursor(node) !== null,
  cursorRecord: (node) => { const c = inheritedCursor(node); if (c === null) return undefined; try { return c.data.read([...c.path]); } catch { return undefined; } },
  held: (node, attr) => ownerOf(node, attr) !== null,
  bind: (node, attr, q, classroot) => {
    // a slot owned by a compiled constraint is REPLACED — the point of typing one here
    if (ownerOf(node, attr) !== null) disown(node, attr);
    bindConstraint(node as View, attr, q, { line: 0, col: 0 } as never, (classroot ?? null) as View | null);
    const owner = ownerOf(node, attr);
    if (owner !== null) owner.live = true;
  },
  addView: (app, el, into) => createElementIn(app as App, el as never, into as View),
};
export function evaluateIn(app: App, path: string, src: string): EvalResult { return evaluateWith(OM_EVAL, app, path, src); }
const cursorRecord = (n: Node): unknown => OM_EVAL.cursorRecord(n);
function cursorKeys(node: Node): string[] {
  const r = cursorRecord(node);
  if (r === null || r === undefined || typeof r !== "object") return [];
  return Array.isArray(r) ? r.map((_, i) => String(i)) : Object.keys(r as Record<string, unknown>);
}


export function setInspectionTarget(app: App | null, origin: Origin = ZERO): void {
  TARGET = app;
  ORIGIN = origin;
}
export function inspectionOrigin(): { x: number; y: number } { return ORIGIN(); }
export function inspectionTarget(): App | null { return TARGET; }

let lastRows: TreeRow[] = [];
let lastRowsSig = "";

const needTarget = (): App => {
  if (TARGET === null) throw new DeclareError("Inspect: no subject app is attached");
  return TARGET;
};

/** Root-space rect of a node, for the highlight overlay. */
function rectOf(n: Node): { x: number; y: number; width: number; height: number } | null {
  if (!(n instanceof View)) return null;
  // The shared frame-space BOX (interaction.ts): the highlight overlay is
  // viewport-fixed, so the box must land where the view PAINTS — a plain x/y
  // sum was blind to scrolls, and origin + LOCAL width/height was blind to
  // every ancestor scale/rotation (the 2026-08-13 transform audit: a 0.5×
  // scaled view highlighted at twice its painted size).
  const b = rootFrameBox(n);
  return { x: b.x, y: b.y, width: b.width, height: b.height };
}

/** The member name a child is reachable by, when it has one. */
const memberOf = (c: Node): string | null => nameOf(c);

export interface TreeRow {
  path: string; name: string; kind: string; depth: number;
  hasKids: boolean; visible: boolean; constrained: boolean; motion: boolean;
}

/** Flatten the subject's view tree to rows, descending only into `open` paths —
 *  the Tree pane's source. Depth-first, declaration order (which is also paint
 *  order), so the list reads like the source. */
function rows(n: Node, open: Record<string, boolean>, depth: number, path: string, out: TreeRow[]): void {
  // The two row badges are computed the CHEAP way on purpose. slotsOf() builds a
  // full record per slot — value rendering, provenance, motion scan — and calling
  // it twice per node on a refresh tick costs O(nodes × slots) many times a
  // second, which is most of the CPU an open Inspector was burning. Both badges
  // are yes/no questions the runtime can answer directly.
  let anyConstrained = false;
  let anyMotion = false;
  let kidCount = 0;
  try { anyConstrained = ownedSlots(n).length > 0; } catch { /* not a bound node */ }
  for (const c of n.children) {
    if (c instanceof View) kidCount++;
    const cn = declareName(c);
    if (!anyMotion && (cn === "Spring" || cn === "Animator" || cn === "AnimatorGroup")) anyMotion = true;
  }
  const kids = { length: kidCount };
  out.push({
    path,
    name: memberOf(n) ?? "",
    kind: kindName(n),
    depth,
    hasKids: kids.length > 0,
    visible: n instanceof View ? n.visible !== false : true,
    constrained: anyConstrained,
    motion: anyMotion,
  });
  if (open[path] !== true) return;
  n.children.forEach((c) => {
    if (!(c instanceof View)) return;
    rows(c, open, depth + 1, `${path}.${memberOf(c) ?? indexStep(n, c)}`, out);
  });
}

/** The `Inspect` service — installed into `{ }` body scope by index.ts. */
export const Inspect = {
  ready: (): boolean => TARGET !== null,
  /** Flattened tree rows honouring the caller's open-set.
   *
   *  MEMOISED on the rendered content, and it matters more than it looks: the
   *  caller feeds this straight into a Dataset that replicates one view per row.
   *  Handing back a fresh array on every refresh tick makes replication rebuild
   *  hundreds of views several times a second — which is nearly all the CPU an
   *  open Inspector used to burn. Identical content returns the IDENTICAL array,
   *  so the equality gate upstream stops the churn dead. */
  rows: (open: Record<string, boolean>): TreeRow[] => {
    const out: TreeRow[] = [];
    rows(needTarget(), open ?? {}, 0, "app", out);
    const sig = JSON.stringify(out);
    if (sig === lastRowsSig) return lastRows;
    lastRowsSig = sig;
    lastRows = out;
    return out;
  },
  node: (path: string) => inspect(needTarget(), path),
  kindOf: (path: string): string => { const n = find(needTarget(), path); return n === null ? "" : kindName(n); },
  slots: (path: string) => {
    const n = find(needTarget(), path);
    return n === null ? [] : slotsOf(n);
  },
  explain: (path: string, attr: string) => {
    const n = find(needTarget(), path);
    return n === null ? null : explain(n, attr);
  },
  /** The current value of one of a constraint's wired read-paths, resolved
   *  against the owning node — what makes the dependency list live. */
  depValue: (path: string, readPath: string): string => {
    const n = find(needTarget(), path);
    if (n === null) return "";
    const c = compileExpr(readPath);
    if ("error" in c) return "";
    try {
      return show(c.fn.call(n, n.parent, (n as unknown as { classroot?: View }).classroot ?? null));
    } catch { return "—"; }
  },
  /** Does a read-path name a view? Then the Why pane can offer to outline it. */
  depTargetPath: (path: string, readPath: string): string => {
    const n = find(needTarget(), path);
    if (n === null) return "";
    const c = compileExpr(readPath.replace(/\.[A-Za-z0-9_$]+$/, ""));
    if ("error" in c) return "";
    try {
      const v = c.fn.call(n, n.parent, (n as unknown as { classroot?: View }).classroot ?? null);
      if (!(v instanceof View)) return "";
      return pathOfNode(v);
    } catch { return ""; }
  },
  expand: (path: string, attr: string, trail: readonly string[]): ValueSlice => {
    const n = find(needTarget(), path);
    return n === null ? { kind: "primitive", text: "" } : expandValue(n, attr, trail);
  },
  dependents: (attr: string) => dependentsOf(needTarget(), attr),
  rect: (path: string) => {
    const n = find(needTarget(), path);
    if (n === null) return null;
    const r = rectOf(n);
    if (r === null) return null;
    const o = ORIGIN();
    return { x: r.x + o.x, y: r.y + o.y, width: r.width, height: r.height };
  },
  at: (x: number, y: number): string => {
    const o = ORIGIN();
    const v = pickAt(needTarget(), x - o.x, y - o.y);
    return v === null ? "" : pathOfNode(v);
  },
  /** WHY the point resolved that way — the hit walk's own decisions in order.
   *  `at` answers what, which is enough when the answer is right and useless
   *  when it is wrong; every interaction bug of the 2026-07 run was a
   *  disagreement between where a view paints and where the walk thinks it is,
   *  and each was diagnosed from outside because nothing could be asked. The
   *  narration instruments THE walk, so it cannot drift from the router, and
   *  it is backend-neutral: the same answer over the DOM bridge, the canvas
   *  host, and the native control channel's `eval`. `pierce` defaults to the
   *  ROUTER's rule (false), so a pointer-transparent view reports as skipped
   *  rather than quietly being the answer — which is the shape of the
   *  homepage's cursor-dot bug, where the dot settled under every resting
   *  pointer and swallowed the page's hover and press. */
  explainHit: (x: number, y: number, pierce = false) => {
    const o = ORIGIN();
    return explainHit(needTarget(), x - o.x, y - o.y, pierce);
  },
  stats: () => stats(needTarget()),
  /** The wake trace (wake-trace.ts), read against the SUBJECT: the Inspector
   *  runs in the same runtime, so `onlyTree` drops its own settles' entries
   *  and keeps the subject's. */
  trace: {
    start: (cap = 64): void => startTrace(cap),
    stop: stopTrace,
    clear: clearTrace,
    active: tracing,
    read: (): TraceSettle[] => readTrace(needTarget(), (n) => pathOf(needTarget(), n), { onlyTree: true }),
    text: (settles?: TraceSettle[]): string => traceText(settles ?? readTrace(needTarget(), (n) => pathOf(needTarget(), n), { onlyTree: true })),
  },
  /** The profiler (profile.ts), recording the SUBJECT's turns only — the
   *  Inspector's own are left out, as the trace leaves out its settles. `stop`
   *  measures the drawings on the GPU and answers the report as text. */
  profile: {
    // after the settle the press opens, so the Inspector's own answer to it is not recorded
    start: (why = true): void => { const only = needTarget(); afterSettle(() => startProfile({ why, only })); },
    stop: (): string => {
      stopProfile();
      measureDrawings();
      const root = needTarget();
      return profileText(profileReport((n) => profileName(root, n), root));
    },
    active: profiling,
  },
  /** Is this view under a datapath? The Object pane badges it, and the
   *  evaluate strip's `:` support depends on it. */
  hasData: (path: string): boolean => {
    const n = find(needTarget(), path);
    return n !== null && inheritedCursor(n) !== null;
  },
  dataKeys: (path: string): string[] => {
    const n = find(needTarget(), path);
    return n === null ? [] : cursorKeys(n);
  },
  /** The cursor record as Object-pane rows — the data a `:field` would read,
   *  shown beside the view's own slots rather than hidden behind them. */
  dataRows: (path: string): { key: string; text: string; kind: string; open: boolean }[] => {
    const n = find(needTarget(), path);
    if (n === null) return [];
    const rec = cursorRecord(n);
    if (rec === null || rec === undefined || typeof rec !== "object") return [];
    const out: { key: string; text: string; kind: string; open: boolean }[] = [];
    for (const [k, v] of Object.entries(rec as Record<string, unknown>).slice(0, 200)) {
      const kind = v === null || typeof v !== "object" ? "primitive" : Array.isArray(v) ? "array" : "record";
      out.push({
        key: k, kind,
        text: kind === "array" ? `array[${(v as unknown[]).length}]` : kind === "record" ? "{ }"
          : typeof v === "string" ? JSON.stringify(v) : String(v),
        open: kind !== "primitive",
      });
    }
    return out;
  },
  dataPreview: (path: string): string => {
    const n = find(needTarget(), path);
    if (n === null) return "";
    const c = inheritedCursor(n);
    if (c === null) return "";
    try {
      const v = c.data.read([...c.path]);
      return JSON.stringify(v) ?? "";
    } catch { return ""; }
  },
  evaluate: (path: string, src: string): EvalResult => evaluateIn(needTarget(), path, src),
  clock,
};

/** The dotted address of a live node, by walking to the root — the inverse of
 *  find(). Member names where they exist, child index where they don't. */
function pathOfNode(n: Node): string {
  const parts: string[] = [];
  let cur: Node | null = n;
  while (cur !== null && cur.parent !== null) {
    const m = memberOf(cur);
    parts.unshift(m ?? String(cur.parent.children.indexOf(cur)));
    cur = cur.parent;
  }
  return ["app", ...parts].join(".");
}
