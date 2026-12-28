// bridge-core — what every runtime's page bridge (`__declare`) answers alike, over the facades
// (view-facts, node-path, interaction, semantics): finding a view by its address or by what it
// says, a path that names two alike, a value made safe to cross to a tool, the box a view can be
// seen in. The object model's bridge (inspect.ts) and the engine's (engine/bridge.ts) both use it;
// neither's internals are reached from here.

import type { Node } from "./view-types.js";
import type { View } from "./view-types.js";
import { hiddenView, isView as isViewFact, isNode as isNodeFact } from "./view-facts.js";
import { findPath, pathOf } from "./node-path.js";
import { semanticTree } from "./semantics.js";
import { declareName } from "./declare-name.js";
import { indexStep } from "./node-path.js";
import { traceHitAt } from "./interaction.js";
import { explainKey as walkExplained } from "./focus.js";
import { authoredNameOf as nameOf } from "./view-facts.js";
const kindName = (n: Node): string => declareName(n);

/** Resolve a dotted inspect path (`app.col.opts`, `app.col.3`) to the node.
 *  Returns null (never throws) on a miss — the caller owns the message. A step
 *  is a member's name, a child's index, or what a view says — its label, its
 *  accessible name or its text (`app.seg.Two`), quoted when it holds a dot or a
 *  space (`app.menu."Save As…"`). */
/** A view a script's lookup can neither find nor be stopped by: it takes no
 *  presses (pointerEvents "none", here or above) and holds nothing the semantic
 *  tree reads (no role, no text) — chrome such as the focus ring. Its motion
 *  never explains a lookup that failed. */
export function lookupBlind(o: object): boolean {
  if (!(isViewFact(o))) return false;
  let passes = false;
  for (let a: View | null = o; a !== null && !passes; a = isViewFact(a.parent) ? a.parent : null) passes = a.pointerEvents === "none";
  return passes && semanticTree(o).children.length === 0;
}

export function find(root: Node, path: string): Node | null {
  // the page API's calls take an address; a script that hands one an answer
  // (at()'s `{ path, kind }`, a view, null) is told what it holds and what to
  // pass, rather than meeting a TypeError from inside the walk
  if (typeof path !== "string") throw new TypeError(`a path is a string such as "app.sidebar.list"; this got ${pathArgIs(path)}`);
  return findPath(root, path, said);
}

/** What a page-API call was handed where it takes a path or a view — named
 *  with the call that turns it into the right thing. */
export function pathArgIs(v: unknown): string {
  if (v === null || v === undefined) return `${v} — a lookup that found nothing (at() over no view, find() of a missing path) answers null; check it before passing it on`;
  if (isNodeFact(v)) return "a view — pass its address, pathOf(view)";
  if (typeof v === "object" && typeof (v as { path?: unknown }).path === "string") return `an answer from at() or pressAt(), { path, kind } — pass its .path ("${(v as { path: string }).path}")`;
  return `${typeof v} ${String(v).slice(0, 40)}`;
}

/** The view inside `from` that says `words` — its label, its accessible name, or
 *  its text — ranked, so the one a person means is found: a SHOWN view before a
 *  hidden one (a saved card's hidden code field must not answer for the new
 *  card's), then a view a person acts on before one they only read (a `Field`
 *  is labelled "Password", and so is the field it holds), then one NAMED so
 *  before a text that merely reads so. Strict, as a locator is: two views that
 *  rank alike (a field labelled "Count" beside a button labelled "Count") name
 *  nothing — a path never silently takes the first of two (7GUIs run 2); the
 *  nearer of a view and one inside it is the one a person sees. */
function said(from: Node, words: string): Node | undefined {
  const c = sayers(from, words);
  return c.length === 1 ? c[0] : undefined;
}

/** Every view inside `from` that says `words` at the best rank (see said):
 *  one is a match, two or more an ambiguity. */
function sayers(from: Node, words: string): Node[] {
  const named = (n: Node): boolean => {
    const a = n as unknown as Record<string, unknown>;
    return a.label === words || a.accessibilityLabel === words;
  };
  const reads = (n: Node): boolean => (n as unknown as Record<string, unknown>).text === words;
  const shown = (n: Node): boolean => {
    for (let v: Node | null = n; v !== null && v !== from; v = v.parent) {
      if (hiddenView(v)) return false;
    }
    return true;
  };
  // a view a person acts on — one that takes focus, a press, or an edit
  const acts = (n: Node): boolean => {
    const a = n as unknown as Record<string, unknown>;
    return a.focusable === true || typeof a.select === "function" || typeof a.press === "function";
  };
  let best: Node[] = [];
  let bestRank = Infinity;
  let level: Node[] = [...from.children];
  while (level.length > 0) {
    for (const n of level) {
      const byName = named(n);
      if (!byName && !reads(n)) continue;
      const rank = (shown(n) ? 0 : 4) + (acts(n) ? 0 : 2) + (byName ? 0 : 1);
      if (rank < bestRank) { best = [n]; bestRank = rank; }
      // one inside a view already found is that view, seen by a person as one
      else if (rank === bestRank && !best.some((b) => { for (let v = n.parent; v !== null; v = v.parent) if (v === b) return true; return false; })) best.push(n);
    }
    level = level.flatMap((n) => [...n.children]);
  }
  return best;
}

/** Where a path is ambiguous: the first step that names two or more views
 *  alike (said), with their addresses — what a tool says instead of "no node",
 *  as a strict locator names its matches. Null when the path is not. */
export function ambiguity(root: Node, path: string): { at: string; step: string; matches: string[] } | null {
  const segs = (path.match(/"[^"]*"|[^.]+/g) ?? []).filter((s) => s !== "");
  for (let i = segs[0] === "app" ? 1 : 0; i < segs.length; i++) {
    const at = ["app", ...segs.slice(segs[0] === "app" ? 1 : 0, i)].join(".");
    const from = findPath(root, at, said);
    if (from === null) return null;
    if (findPath(root, `${at}.${segs[i]}`, said) !== null) continue;
    const step = segs[i].startsWith('"') ? segs[i].slice(1, -1) : segs[i];
    const c = sayers(from, step);
    if (c.length < 2) return null;
    return { at, step, matches: c.map((n) => `${pathOf(root, n)} (${declareName(n)})`) };
  }
  return null;
}

/** Make an attribute value JSON-safe for transport (the InspectNode is API,
 *  §2.2 — it crosses the CDP boundary to verify and any agent). A raw own-value
 *  can be a function, a class instance, or a datapath CURSOR whose `.data`
 *  cycles back through the tree — puppeteer's structured clone silently yields
 *  `undefined` for the whole node on a cycle, which broke driving any
 *  data-bound (replicated) view. So we reduce to primitives, plain arrays, and
 *  plain objects (depth- and cycle-guarded); anything else becomes a short tag. */
export function safeAttr(v: unknown, depth = 0, seen = new Set<unknown>()): unknown {
  if (v === null || v === undefined) return null;
  const t = typeof v;
  if (t === "string" || t === "boolean") return v;
  if (t === "number") return Number.isFinite(v as number) ? v : String(v);
  if (t === "function") return "«fn»";
  if (t !== "object") return String(v);
  if (seen.has(v) || depth >= 4) return "«…»";
  seen.add(v);
  try {
    if (Array.isArray(v)) return v.slice(0, 64).map((e) => safeAttr(e, depth + 1, seen));
    const proto = Object.getPrototypeOf(v);
    // A class instance (Node, Cursor, Stroke, …) — not a plain object literal.
    if (proto !== Object.prototype && proto !== null) {
      const path = (v as { path?: unknown }).path;
      const name = (v as object).constructor?.name ?? "object";
      return Array.isArray(path) ? `«${name} ${path.join(".")}»` : `«${name}»`;
    }
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object)) out[k] = safeAttr((v as Record<string, unknown>)[k], depth + 1, seen);
    return out;
  } finally {
    seen.delete(v);
  }
}


export function intersectBox(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}


/** WHY the point resolved the way it did — the hit walk's own decisions, in
 *  order: what it descended into, what it skipped and for which reason, and
 *  what finally took the point.
 *
 *  `pickAt` answers *what*, which is enough when the answer is right and
 *  useless when it is wrong. Every interaction bug of the 2026-07 run was a
 *  disagreement between where a view PAINTS and where the walk THINKS it is —
 *  a scroll term missing from the transform, a cursor-following dot silently
 *  occluding the page, chrome stranded in the wrong parent — and each cost
 *  hours of inference from the outside because nothing could be asked directly.
 *
 *  The narration is produced by instrumenting THE walk (interaction.ts
 *  traceHitAt), so it can never drift from the router's real answer, and it is
 *  backend-neutral: the same question, identically answered, over the DOM
 *  bridge, the canvas host, and the native control channel's `eval`. Takes a
 *  point in the root's viewport, like `pickAt`. `pierce` defaults false —
 *  the router's own rule — so a pointer-transparent view reports as skipped
 *  rather than silently being the answer. */
export function explainHit(root: Node, x: number, y: number, pierce = false):
    { hit: string | null; steps: { path: string; kind: string; why: string; x: number; y: number }[] } {
  const { hit, notes } = traceHitAt(root, x, y, pierce);
  const path = (v: unknown): string => {
    const parts: string[] = [];
    for (let n = v as unknown as Node | null; n !== null && n.parent !== null; n = n.parent) {
      parts.unshift(nameOf(n) ?? indexStep(n.parent, n));
    }
    return ["app", ...parts].join(".");
  };
  return {
    hit: hit === null ? null : path(hit),
    steps: notes.map((n) => ({ path: path(n.view), kind: kindName(n.view as unknown as Node), why: n.why, x: n.x, y: n.y })),
  };
}

/** explainKey with every view named by its path, for the bridge and a script. */
export function explainKey(key: string):
    { key: string; focus: string | null; takenBy: string | null; steps: { path: string | null; says: string; takes: string }[] } | { error: string } {
  const r = walkExplained(key);
  if ("error" in r) return r;
  const path = (v: unknown): string => {
    const parts: string[] = [];
    for (let n = v as unknown as Node | null; n !== null && n.parent !== null; n = n.parent) parts.unshift(nameOf(n) ?? indexStep(n.parent, n));
    return ["app", ...parts].join(".");
  };
  return {
    key: r.key,
    focus: r.focus === null ? null : path(r.focus),
    takenBy: r.takenBy === null ? null : typeof r.takenBy === "string" ? r.takenBy : path(r.takenBy),
    steps: r.steps.map((s) => ({ path: s.view === null ? null : path(s.view), says: s.says, takes: s.takes })),
  };
}

/** One line per bridge call — what it answers and the shape it takes. */
export const BRIDGE_HELP: Record<string, string> = {
  inspect: "inspect(path?) — the node as data: kind, attrs summary, shown (no hidden ancestor) and inView (not clipped away either), children. Start here; paths look like 'app.sidebar.list'",
  find: "find(path) — the live node object itself (attributes readable/writable directly)",
  findAll: "findAll(className, path?) — every node below path (the whole app when omitted) whose class is className or extends it, in tree order; pathOf(n) names each",
  metrics: "metrics() — the page's RuntimeMetrics report, as RuntimeMetrics.report() gives it to the program: memory, growth, frames, input, text, failures and the rest (null in a build without RuntimeMetrics)",
  moving: "moving(findable?) — the finite motion in flight now, each named by what it moves and where ('Spring (x) on app.panel'); what clock.settling is true for. moving(true) leaves out motion on views a lookup can neither find nor be blocked by — no role or text in them, and no presses taken (the focus ring)",
  ambiguity: "ambiguity(path) — where a path names nothing because a step names two or more views alike: { at, step, matches } (their addresses), else null",
  explain: "explain(path, attr) — the slot's value AND its provenance: owning constraint or declaration default, source text, line, extracted deps. THE 'why is this value what it is' call",
  slots: "slots(path) — every slot on the node: written, constraint-owned, and author-declared (with origin). Enumeration — how you discover what to assert on",
  expand: "expand(path, attr, trail?) — drill into a record/array/dataset value one level at a time",
  dependents: "dependents(attr) — every constraint that READS the named app attr (the other direction from explain)",
  at: "at(x, y, pierce?) — the topmost view under this point; pierce=true includes pointer-transparent views",
  pressAt: "pressAt(x, y) — what a real press at this point reaches: past views that take no presses (no handler, link, tip or scroll axis), as the input routing does",
  pathOf: "pathOf(view) — a live view's address, the path find() takes",
  scrollHeld: "scrollHeld(path) — the open overlay (a Menu, a list) whose scroll hold refuses a scroll of what holds the view, as it would a person's, or null",
  explainHit: "explainHit(x, y, pierce?) — the hit walk's decisions in order: what took the point and what it stepped over",
  explainKey: "explainKey(key) — who would take a key pressed now ('Space', '⌘S', 'ArrowDown'), asked before the press: the walk from the focused view out to the App, each stop's binding, shortcut, scroller or stop, and which takes it (takenBy); 'maybe' is code that decides as it runs",
  stats: "stats() — node/constraint counts for the whole tree",
  semantics: "semantics(path?, asData?) — what a screen reader is given: the semantic tree under the node (default the app) — roles, names, values, states, actions — as indented text, or as data",
  evaluate: "evaluate(path, src) — run Declare in the node's scope: read ('width'), compute ('1+2'), set ('width = 40'), bind ('width = { parent.width/2 }'). Returns {ok, text, value} synchronously once primed",
  trace: "trace — the wake trace: start(n) records the last n settles; read() → [{ n, at, ms, origin, runs, triggers, changes }] with every changed slot named and the rule that wrote it; text() the same as lines; stop()/clear(). THE 'why did this settle happen, and what did it change' call — explain()'s other half",
  clock: "clock — the driven clock: manual()/auto()/step(ms)/settleMotion() for deterministic motion in tests; settling — finite motion in flight now",
  build: "build — what this page runs: compiled-at, the main file, every included file, and the dev server (pid, root) that built it. Null on a static host. Check this FIRST when an edit seems not to show",
  help: "help() — this table",
};
