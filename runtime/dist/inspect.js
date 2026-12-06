// inspect — the runtime's structured act of looking (docs/system-design/verify-and-evals.md
// §2.2), and the DRIVEN CLOCK (§2.3). The model can't glance at a screen: the
// tree, its geometry (local AND root-space), each node's own attribute values,
// and — the payoff of static dependency extraction — WHY a slot has its value
// are all queryable as plain data. This is also the foundation the reactive
// inspector (constraints.md §4's tooling commitment) and verify's rung-5
// assertions stand on.
//
// Zero-dependency like the rest of the runtime; pay-per-use (nothing here
// allocates until asked). The `__declare` page bridge is installed by boot.ts
// for top-level apps.
import { freshClick } from "./input.js";
import { startProfile, stopProfile, profiling, profileReport, motionInFlight, profileText, measureDrawings, clearProfile } from "./profile.js";
import { Node, authoredName } from "./node.js";
import { findPath, pathOf, indexStep } from "./node-path.js";
/** Resolve a dotted inspect path (`app.col.opts`, `app.col.3`) to the node.
 *  Returns null (never throws) on a miss — the caller owns the message. A step
 *  is a member's name, a child's index, or what a view says — its label, its
 *  accessible name or its text (`app.seg.Two`), quoted when it holds a dot or a
 *  space (`app.menu."Save As…"`). */
/** A view a script's lookup can neither find nor be stopped by: it takes no
 *  presses (pointerEvents "none", here or above) and holds nothing the semantic
 *  tree reads (no role, no text) — chrome such as the focus ring. Its motion
 *  never explains a lookup that failed. */
function lookupBlind(o) {
    if (!(o instanceof View))
        return false;
    let passes = false;
    for (let a = o; a !== null && !passes; a = a.parent instanceof View ? a.parent : null)
        passes = a.pointerEvents === "none";
    return passes && semanticTree(o).children.length === 0;
}
export function find(root, path) {
    // the page API's calls take an address; a script that hands one an answer
    // (at()'s `{ path, kind }`, a view, null) is told what it holds and what to
    // pass, rather than meeting a TypeError from inside the walk
    if (typeof path !== "string")
        throw new TypeError(`a path is a string such as "app.sidebar.list"; this got ${pathArgIs(path)}`);
    return findPath(root, path, said);
}
/** What a page-API call was handed where it takes a path or a view — named
 *  with the call that turns it into the right thing. */
function pathArgIs(v) {
    if (v === null || v === undefined)
        return `${v} — a lookup that found nothing (at() over no view, find() of a missing path) answers null; check it before passing it on`;
    if (v instanceof Node)
        return "a view — pass its address, pathOf(view)";
    if (typeof v === "object" && typeof v.path === "string")
        return `an answer from at() or pressAt(), { path, kind } — pass its .path ("${v.path}")`;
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
function said(from, words) {
    const c = sayers(from, words);
    return c.length === 1 ? c[0] : undefined;
}
/** Every view inside `from` that says `words` at the best rank (see said):
 *  one is a match, two or more an ambiguity. */
function sayers(from, words) {
    const named = (n) => {
        const a = n;
        return a.label === words || a.accessibilityLabel === words;
    };
    const reads = (n) => n.text === words;
    const shown = (n) => {
        for (let v = n; v !== null && v !== from; v = v.parent) {
            if (v.visible === false)
                return false;
        }
        return true;
    };
    // a view a person acts on — one that takes focus, a press, or an edit
    const acts = (n) => {
        const a = n;
        return a.focusable === true || typeof a.select === "function" || typeof a.press === "function";
    };
    let best = [];
    let bestRank = Infinity;
    let level = [...from.children];
    while (level.length > 0) {
        for (const n of level) {
            const byName = named(n);
            if (!byName && !reads(n))
                continue;
            const rank = (shown(n) ? 0 : 4) + (acts(n) ? 0 : 2) + (byName ? 0 : 1);
            if (rank < bestRank) {
                best = [n];
                bestRank = rank;
            }
            // one inside a view already found is that view, seen by a person as one
            else if (rank === bestRank && !best.some((b) => { for (let v = n.parent; v !== null; v = v.parent)
                if (v === b)
                    return true; return false; }))
                best.push(n);
        }
        level = level.flatMap((n) => [...n.children]);
    }
    return best;
}
/** Where a path is ambiguous: the first step that names two or more views
 *  alike (said), with their addresses — what a tool says instead of "no node",
 *  as a strict locator names its matches. Null when the path is not. */
export function ambiguity(root, path) {
    const segs = (path.match(/"[^"]*"|[^.]+/g) ?? []).filter((s) => s !== "");
    for (let i = segs[0] === "app" ? 1 : 0; i < segs.length; i++) {
        const at = ["app", ...segs.slice(segs[0] === "app" ? 1 : 0, i)].join(".");
        const from = findPath(root, at, said);
        if (from === null)
            return null;
        if (findPath(root, `${at}.${segs[i]}`, said) !== null)
            continue;
        const step = segs[i].startsWith('"') ? segs[i].slice(1, -1) : segs[i];
        const c = sayers(from, step);
        if (c.length < 2)
            return null;
        return { at, step, matches: c.map((n) => `${pathOf(root, n)} (${declareName(n)})`) };
    }
    return null;
}
import { hitAt, pressAt, traceHitAt, rootFrameOrigin, rootFrameBox, rootTransform } from "./interaction.js";
import { apply as applyAffine } from "./affine.js";
import { bootCheck } from "./boot-check.js";
import { View } from "./view.js";
import { scrollHeldFor } from "./outside.js";
import { reveal, explainKey as walkExplained } from "./focus.js";
import { semanticTree, formatSemantics } from "./semantics.js";
import { Accessibility } from "./accessibility-service.js";
import { declarationsOf, isSet, ownerOf, ownValues, ownedSlots } from "./attributes.js";
import { materializationInfo } from "./replicate.js";
import { sharedClock, browserScheduler } from "./animate.js";
import { declareName } from "./declare-name.js";
import { settle, staleRules } from "./reactive.js";
import { clearTrace, nameCells, readTrace, startTrace, stopTrace, traceText, tracing } from "./wake-trace.js";
import { Dataset, nameDataCells } from "./data.js";
import { pageReport } from "./runtime-metrics.js";
const isView = (n) => n instanceof View;
/** The class name to SHOW for a node: the program's name for its class, in
 *  every build (declare-name.ts). */
export function kindName(n) { return declareName(n); }
/** Make an attribute value JSON-safe for transport (the InspectNode is API,
 *  §2.2 — it crosses the CDP boundary to verify and any agent). A raw own-value
 *  can be a function, a class instance, or a datapath CURSOR whose `.data`
 *  cycles back through the tree — puppeteer's structured clone silently yields
 *  `undefined` for the whole node on a cycle, which broke driving any
 *  data-bound (replicated) view. So we reduce to primitives, plain arrays, and
 *  plain objects (depth- and cycle-guarded); anything else becomes a short tag. */
function safeAttr(v, depth = 0, seen = new Set()) {
    if (v === null || v === undefined)
        return null;
    const t = typeof v;
    if (t === "string" || t === "boolean")
        return v;
    if (t === "number")
        return Number.isFinite(v) ? v : String(v);
    if (t === "function")
        return "«fn»";
    if (t !== "object")
        return String(v);
    if (seen.has(v) || depth >= 4)
        return "«…»";
    seen.add(v);
    try {
        if (Array.isArray(v))
            return v.slice(0, 64).map((e) => safeAttr(e, depth + 1, seen));
        const proto = Object.getPrototypeOf(v);
        // A class instance (Node, Cursor, Stroke, …) — not a plain object literal.
        if (proto !== Object.prototype && proto !== null) {
            const path = v.path;
            const name = v.constructor?.name ?? "object";
            return Array.isArray(path) ? `«${name} ${path.join(".")}»` : `«${name}»`;
        }
        const out = {};
        for (const k of Object.keys(v))
            out[k] = safeAttr(v[k], depth + 1, seen);
        return out;
    }
    finally {
        seen.delete(v);
    }
}
/** The member name a child is reachable by — reverse-looked-up on its parent
 *  and its classroot (named children are installed as properties on both
 *  scopes' owners, depending on where they were declared). */
export function nameOf(node) {
    return authoredName(node);
}
/** The whole subtree as data. `path` seeds the root's address ("app"). */
export function inspect(node, path = "app") {
    const v = isView(node) ? node : null;
    // THE one walk (interaction.ts), not a second hand-rolled one. This used to
    // accumulate ancestor x/y directly — the same defect the Inspector's highlight
    // had before rootFrameOrigin existed, and for the same reason: a sum of offsets
    // is blind to every scroll between here and the root, so a row below a pane's
    // fold reported the position it would have had unscrolled. Same walk the
    // highlight and the hit test use, so the three cannot disagree.
    let rootX = 0, rootY = 0, rootWidth = 0, rootHeight = 0;
    if (v !== null) {
        const o = rootFrameOrigin(v);
        rootX = o.x;
        rootY = o.y;
        const b = rootFrameBox(v);
        rootWidth = b.width;
        rootHeight = b.height;
    }
    // effective visibility is inherited, so it is walked from THIS node up
    // rather than threaded down — inspect() is entered at arbitrary depth
    // (`inspect(app.pane.b)`), and a subtree-only fold would report a node
    // inside a hidden panel as shown.
    let shown = true;
    for (let n = node; n !== null; n = n.parent) {
        if (isView(n) && !n.visible) {
            shown = false;
            break;
        }
    }
    let inView = shown && v !== null;
    if (inView) {
        let box = rootFrameBox(v);
        let child = v;
        for (let p = child.parent; p instanceof View && box.width > 0 && box.height > 0; child = p, p = child.parent) {
            const pv = p;
            const clipsChild = pv.scrolls !== "none" || pv.parent === null
                || (pv.clip !== null && pv.clip !== false && pv.clip !== "" && !child.ignoreClip);
            if (clipsChild)
                box = intersectBox(box, rootFrameBox(pv));
        }
        inView = box.width > 0 && box.height > 0;
    }
    const record = {
        kind: kindName(node),
        name: nameOf(node),
        path,
        x: v?.x ?? 0, y: v?.y ?? 0, width: v?.width ?? 0, height: v?.height ?? 0,
        rootX, rootY, rootWidth, rootHeight,
        visible: v?.visible ?? true,
        shown,
        inView,
        attrs: safeAttr(ownValues(node)),
        // the same steps find() reads: a name, else a place among the views beside it
        children: node.children.map((c) => {
            const childName = nameOf(c);
            return inspect(c, `${path}.${childName ?? indexStep(node, c)}`);
        }),
    };
    const text = node.text;
    if (typeof text === "string" && text !== "")
        record.text = text;
    if (v !== null) {
        const w = materializationInfo(v);
        if (w !== null)
            record.materialization = w;
    }
    return record;
}
function intersectBox(a, b) {
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}
/** A tracked rule's reads, from its last run: slots as `path.attr`, data
 *  regions as `<dataset> /pointer`. Null when no rule serves the slot. */
function lastReads(node, owner) {
    if (owner === null)
        return null;
    const deps = owner.deps;
    let root = node;
    while (root.parent !== null)
        root = root.parent;
    const where = (n) => { try {
        return pathOf(root, n);
    }
    catch {
        return declareName(n);
    } };
    const datasets = [];
    const walk = (n) => { if (n instanceof Dataset)
        datasets.push({ data: n, name: where(n) }); for (const c of n.children)
        walk(c); };
    walk(root);
    return [...nameCells(root, where, deps), ...nameDataCells(datasets, deps)];
}
export function explain(node, attr) {
    // A slot that does not exist answers LOUDLY — an absent key reads
    // `undefined`, and a harness asking `=== true` is told "no" forever with no
    // error anywhere (measured: a working feature read as broken for 1,097
    // frames). Known = a class accessor/own property, or an author declaration.
    const decls = declarationsOf(node);
    if (!(attr in node) && decls[attr] === undefined) {
        const q = attr.toLowerCase();
        const prefix = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i])
            i++; return i; };
        const near = Object.keys(decls).filter((k) => {
            const c = k.toLowerCase();
            return c.includes(q) || q.includes(c) || prefix(c, q) >= 3;
        });
        return {
            attr, value: undefined, set: false, constraint: null, spring: null,
            error: `no attribute '${attr}' on ${kindName(node)}${near.length > 0 ? ` — did you mean ${near.slice(0, 3).map((n) => `'${n}'`).join(", ")}?` : ""}`,
        };
    }
    const owner = ownerOf(node, attr);
    // An author DECLARATION's `{ }` default explains itself AS a declaration —
    // whether its standing rule serves it (the owner, marked declDefault) or it
    // is evaluated live (no owner yet) — from the declaration record
    // (attributes.ts DECLARED), so the slots the program is made of explain
    // themselves exactly as the platform's do.
    const declOwned = owner === null || owner.declDefault === true;
    const decl = declOwned && decls[attr] !== undefined && decls[attr].source !== null ? decls[attr] : undefined;
    let spring = null;
    for (const c of node.children) {
        const s = c;
        if (declareName(c) === "Spring" && s.attribute === attr) {
            spring = { target: s.to, stiffness: s.stiffness, damping: s.damping };
            break;
        }
    }
    // A size the parent's layout gave, said in the child's own facts: what it
    // was given, and why — a share, a shrink, a stretch, a range it was held at.
    const layoutWhy = () => {
        if (owner === null || owner.source != null || (attr !== "width" && attr !== "height"))
            return null;
        const lay = node.parent?.layout;
        if (lay == null || typeof lay.place !== "function")
            return null;
        const v = node;
        const given = Math.round(Number(v[attr]));
        const natural = Math.round(Number(attr === "width" ? v.contentWidth : v.contentHeight));
        const [minName, maxName] = attr === "width" ? ["minWidth", "maxWidth"] : ["minHeight", "maxHeight"];
        const lo = Number(v[minName]) || 0, hi = Number(v[maxName]) || 0;
        const held = hi > 0 && given >= hi ? `, held at its ${maxName}` : lo > 0 && given <= lo ? `, held at its ${minName}` : "";
        const run = lay.axis === "x" ? "row" : lay.axis === "y" ? "column" : "run";
        const by = kindName(lay);
        if (owner.fillsContent)
            return `${by} stretched it to ${given}: as large as the largest child across the ${run}; its content is ${natural}${held}`;
        const f = v.flexes, weight = f === true ? 1 : typeof f === "number" ? f : 0;
        if (weight > 0)
            return `${by} gave it ${given}: a share of the room left along the ${run}${weight !== 1 ? ` (weight ${weight})` : ""}${held}`;
        if (v.shrinks === true)
            return natural > given
                ? `${by} gave it ${given}: its content is ${natural}, and it gave up ${natural - given} because the ${run} was short${held}`
                : `${by} gave it ${given}: its content's size — the ${run} had room`;
        return `${by} gave it ${given}${held}`;
    };
    return {
        attr,
        value: safeAttr(node[attr]),
        set: isSet(node, attr),
        constraint: owner !== null && decl === undefined
            ? {
                // Composed fresh rather than echoing owner.label: that string is baked
                // at bind time from the raw constructor name, which a bundler may have
                // minified to `t`. kindName() recovers the class's real name.
                label: `${kindName(node)}.${attr}`,
                static: owner.isStatic,
                live: owner.live === true,
                deps: owner.wiredPaths ?? lastReads(node, owner),
                // A sourceless owner is machinery — and for a box slot the writer
                // is almost always the parent's layout. Name it (duck-typed on
                // `place`, the Layout contract; kindName resists minification).
                writer: owner.source == null
                    ? (() => {
                        const p = node.parent ?? null;
                        const lay = p?.layout;
                        return lay != null && typeof lay.place === "function"
                            ? kindName(lay)
                            : null;
                    })()
                    : null,
                source: owner.source,
                pos: owner.sourcePos,
                why: layoutWhy(),
            }
            : decl !== undefined
                ? {
                    label: `${kindName(node)}.${attr}`,
                    static: decl.deps !== null,
                    live: false,
                    deps: decl.deps ?? lastReads(node, owner),
                    writer: null,
                    source: decl.source,
                    pos: decl.pos,
                }
                : null,
        ...(decl !== undefined ? { declaration: true } : {}),
        spring,
    };
}
/** Counters for leak/perf canaries: node count, constraint-owned slots,
 *  whether motion is in flight. */
export function stats(root) {
    let nodes = 0, owned = 0;
    const walk = (n) => {
        nodes++;
        owned += ownedSlots(n).length;
        for (const c of n.children)
            walk(c);
    };
    walk(root);
    return { nodes, ownedSlots: owned, motionBusy: sharedClock.busy };
}
// ── the driven clock (verify-and-evals.md §2.3) ─────────────────────────────
// Motion must be assertable and screenshots reproducible: take the shared
// clock off rAF, step it by hand, run springs/animators to rest on demand.
class ManualScheduler {
    t = typeof performance !== "undefined" ? performance.now() : 0;
    pending = null;
    now() { return this.t; }
    request(cb) { this.pending = cb; return 1; }
    cancel() { this.pending = null; }
    fire(ms) {
        this.t += ms;
        const cb = this.pending;
        this.pending = null;
        if (cb !== null)
            cb(this.t);
    }
}
const manual = new ManualScheduler();
let clockMode = "auto";
/** Observers of driven time (clock.onStepped) — a harness's virtualized timers. */
const stepped = [];
export const clock = {
    get mode() { return clockMode; },
    /** Finite motion in flight (a spring short of rest, an animator not done);
     *  perpetual motion — a Time, a looping animator — doesn't count. What a
     *  harness waits out in real time where settleMotion would drive it. */
    get settling() { return sharedClock.settling; },
    /** Take the shared clock off rAF; time advances only through step(). */
    manual() {
        if (clockMode === "manual")
            return;
        clockMode = "manual";
        sharedClock.setScheduler(manual);
    },
    /** Hand the clock back to the real frame source. */
    auto() {
        if (clockMode === "auto")
            return;
        clockMode = "auto";
        sharedClock.setScheduler(browserScheduler);
    },
    /** Advance time by `ms` (one synthetic frame), then settle the reactive
     *  graph — every constraint downstream of the motion lands before return.
     *  Settles BEFORE firing too: a write earlier in this same turn (a bridge
     *  `evaluate`, a handler) may not have propagated to the motion tier yet —
     *  a spring must retarget from it before the frame it is stepped through,
     *  or the step ticks against stale targets and reads as lost motion. */
    step(ms = 16.7) {
        if (clockMode !== "manual")
            this.manual();
        settle();
        manual.fire(ms);
        for (const fn of stepped)
            fn(ms); // deferred time rides the driven clock (see onStepped)
        settle();
    },
    /** Register an observer of DRIVEN time — called with each step's ms.
     *  The determinism seam for WALL-CLOCK work: `settleMotion` makes declared
     *  motion frame-exact and costs no real time, so anything on a raw
     *  `setTimeout` (a tooltip's show delay, a press flash) is invisible to it
     *  and fires on whatever the machine's load decides. A harness that
     *  virtualizes timers registers here, and those delays advance WITH the
     *  clock instead of racing it — which is what makes a captured frame the
     *  same picture on a fast machine and a loaded one. Returns an unsubscribe. */
    onStepped(fn) {
        stepped.push(fn);
        return () => { const i = stepped.indexOf(fn); if (i >= 0)
            stepped.splice(i, 1); };
    },
    /** Run all in-flight FINITE motion to rest (springs settle, non-looping
     *  animators finish), frame by frame. Perpetual motion — a Time, an
     *  `repeat = Infinity` animator — is life, not transition (RULED
     *  2026-08-06; Ticker.perpetual): it keeps ticking under the steps but
     *  never holds settle open, so a pulsing indicator no longer makes the one
     *  determinism primitive time out. Returns false if `maxMs` of stepped
     *  time wasn't enough — the "this never settles" signal, now reserved for
     *  genuine non-convergence (e.g. a spring perpetually re-armed from its
     *  own rest). */
    settleMotion(maxMs = 5000) {
        if (clockMode !== "manual")
            this.manual();
        let t = 0;
        while (sharedClock.settling && t < maxMs) {
            this.step(16.7);
            t += 16.7;
        }
        return !sharedClock.settling;
    },
};
// A harness that looks from the very first frame (look --from-start) sets this
// before the page runs: the clock is driven from boot, so the motion the app
// starts as it comes up is still at its start when the look begins.
if (globalThis.__declareClockHeld === true)
    clock.manual();
// ── the page bridge ─────────────────────────────────────────────────────────
/** The evaluate service, loaded lazily (it is heavy and boot never needs it)
 *  but PRIMED when the first bridge is created — so by the time anyone calls
 *  `evaluate`, the write applies synchronously INSIDE the call, before the
 *  caller's next statement. Without this, `evaluate("app", 'app.x = 1')`
 *  followed in the same turn by `clock.step()` stepped over a write that had
 *  not landed yet — a sequence that reads as "the Spring never re-evaluates"
 *  (GitHub #17's readout) against a spring that is fine. */
let evalService = null;
let evalServicePriming = false;
function primeEvalService() {
    if (evalService !== null || evalServicePriming)
        return;
    evalServicePriming = true;
    void import("./inspect-service.js").then((m) => { evalService = m; });
}
/** The `window.__declare` surface boot.ts installs for a top-level app: the
 *  whole inspect API bound to that app's root. What verify's rung 5 drives,
 *  and what a human pokes in the console. */
/** A node as the profiler names it: its path, and one held by an attribute
 *  rather than as a child (a layout) by that attribute. */
export function profileName(root, n) {
    const node = n, cls = declareName(n);
    const par = node.parent;
    if (par != null && !par.children.includes(node)) {
        if (par.layout === node)
            return `${profileName(root, par)}.layout`;
        return `${profileName(root, par)} · ${cls}`;
    }
    try {
        return pathOf(root, node);
    }
    catch { /* not under this root */ }
    // inside an island's own App: named through the island that hosts it
    let top = node;
    while (top.parent != null)
        top = top.parent;
    const host = top.$hostIsland ?? null;
    if (host != null && top !== root) {
        try {
            return `${profileName(root, host)} ▸ ${pathOf(top, node)}`;
        }
        catch { /* a host torn down */ }
    }
    return cls;
}
/** The view a DOM element is drawn for: its own, or the nearest one holding it. */
function viewOfElement(root, el) {
    if (el === null)
        return null;
    const byEl = new Map();
    const walk = (n) => {
        const e = n.$surface?.element;
        if (n instanceof View && e !== undefined)
            byEl.set(e, n);
        for (const c of n.children)
            walk(c);
    };
    walk(root);
    for (let cur = el; cur != null; cur = cur.parentElement) {
        const v = byEl.get(cur);
        if (v !== undefined)
            return v;
    }
    return null;
}
/** The view an element of the page belongs to (the nearest one up whose surface
 *  it is, or holds it), named, with what it declares that costs to paint: a shadow,
 *  a filter or backdrop, opacity, a drawing. The profiler's way from the browser's
 *  layers and invalidations back to the program. Null for an element no view of
 *  this tree owns (the document itself). */
export function elementView(root, el) {
    const v = viewOfElement(root, el);
    if (v === null)
        return null;
    const paints = [];
    const sh = v.shadow;
    if (sh != null)
        paints.push(`a shadow${sh.blur > 0 ? ` (${sh.blur} px blur)` : ""}`);
    const f = v.visualFilter;
    if (f != null && !(Array.isArray(f) && f.length === 0))
        paints.push("a filter");
    const b = v.backdrop;
    if (b != null && !(Array.isArray(b) && b.length === 0))
        paints.push("a backdrop filter");
    const o = v.opacity;
    if (typeof o === "number" && o < 1)
        paints.push(`opacity ${o}`);
    if (typeof v.draw === "function")
        paints.push("a drawing");
    return { view: `${profileName(root, v)} (${kindName(v)})`, paints };
}
/** A value for the stale report: short text, a view by its name. */
function shortValue(v) {
    if (v instanceof Node)
        return declareName(v);
    if (typeof v === "function")
        return "(function)";
    let t;
    try {
        t = JSON.stringify(v) ?? String(v);
    }
    catch {
        t = String(v);
    }
    return t.length > 120 ? t.slice(0, 117) + "…" : t;
}
export function bridgeFor(root) {
    primeEvalService();
    return {
        /** The profiler (profile.ts): turns, the rules each ran — how often, how often
         *  to any effect, how long — what was built, and what keeps the program from
         *  settling, in the program's own terms. */
        profile: (() => {
            const name = (n) => profileName(root, n);
            const report = (opts) => profileReport(name, root, opts?.browserByTurn ?? {}, opts?.timeline ?? []);
            return {
                /** `why` records the wake trace beside it (which writes opened each turn);
                 *  `frames` (on by default) notes when each frame begins. */
                start: (opts) => startProfile(opts),
                stop: stopProfile,
                active: profiling,
                clear: clearProfile,
                report,
                text: (r) => profileText(r ?? report()),
                /** Draw each recorded drawing alone and wait for its pixels: the GPU's share. */
                measureDrawings: (opts) => measureDrawings(opts),
                /** The view an element belongs to, and what it declares that costs to paint. */
                viewOf: (el) => elementView(root, el),
            };
        })(),
        inspect: (path) => {
            const n = path !== undefined ? find(root, path) : root;
            return n !== null ? inspect(n, path ?? "app") : null;
        },
        find: (path) => find(root, path),
        /** The next click is one click: what came before it pairs with nothing (a
         *  harness's scripted clicks, on a clock only the script moves). */
        freshClick,
        /** Bring the view an element is drawn for into view as focus does (Tab): each
         *  scroller that carries it scrolls the least that shows it, clear of the
         *  bars pinned over it with ignoreScroll. False when no view holds the element. */
        reveal: (el) => {
            const v = viewOfElement(root, el);
            if (v === null)
                return false;
            reveal(v);
            return true;
        },
        /** Where a path names two or more views alike: the step, and their addresses. */
        ambiguity: (path) => ambiguity(root, path),
        /** The finite motion in flight now, named (`Spring (x) on app.panel`) — what
         *  clock.settling is true for; a Time or a looping animator is never listed. */
        moving: (findable = false) => motionInFlight((n) => `${profileName(root, n)}${n instanceof Node && authoredName(n) === null ? `, a ${declareName(n)}` : ""}`, findable ? (o) => !lookupBlind(o) : undefined),
        /** Rung 4's questions of the booted program (boot-check.ts): what it can
         *  see wrong in reach and layout, which classes were never built, the
         *  answers to reads, an outline and the semantic tree. */
        bootCheck: (opts) => bootCheck(root, opts),
        /** Where a point in a view's own units lands in root space — through every
         *  scale, rotation and scroll above it, by the walk the pointer is routed
         *  by. What a driver presses at to reach "(x, y) inside this view". Takes
         *  a path, or the view itself (a driver walking up to a scroller). */
        rootPoint: (path, x, y) => {
            const n = typeof path === "string" ? find(root, path) : path;
            if (!(n instanceof View))
                return null;
            const [rx, ry] = applyAffine(rootTransform(n).matrix, x, y);
            return { x: rx, y: ry };
        },
        explain: (path, attr) => {
            const n = find(root, path);
            return n !== null ? explain(n, attr) : null;
        },
        stats: () => stats(root),
        /** Every program constraint whose body, computed afresh at rest, disagrees
         *  with what its slot holds: an update the dependency wiring missed. */
        stale: () => staleRules().map(({ rule, held, fresh }) => ({
            rule: rule.label, wired: rule.isStatic, source: rule.source, at: rule.sourcePos,
            held: shortValue(held), fresh: shortValue(fresh),
        })),
        /** What assistive technology is given: the semantic tree (accessibility.md),
         *  as indented text, or as data with `asData`. */
        semantics: (path, asData = false) => {
            const n = path !== undefined ? find(root, path) : root;
            if (!(n instanceof View))
                return null;
            const t = semanticTree(n);
            return asData ? t : formatSemantics(t);
        },
        /** What the program said lately through `Accessibility.announce`, oldest first. */
        announced: () => Accessibility.announced().map((a) => ({ text: a.text, politeness: a.politeness })),
        /** Geometry + causality queries — the same set the Inspector's panes use, so
         *  an agent, an assert script and the UI all ask the identical questions. */
        slots: (path) => { const n = find(root, path); return n === null ? [] : slotsOf(n); },
        expand: (path, attr, trail = []) => {
            const n = find(root, path);
            return n === null ? null : expandValue(n, attr, trail);
        },
        /** What a real PRESS at the point reaches: past views that take no presses. */
        pressAt: (x, y) => {
            const v = pressAt(root, x, y);
            return v === null ? null : { path: pathOf(root, v), kind: kindName(v) };
        },
        /** The open overlay holding back a scroll of what holds the view (a Menu
         *  open over the page), or null — what a reach by scrolling meets there. */
        /** A live view's address — the path `find` takes back. */
        pathOf: (n) => {
            if (n instanceof Node)
                return pathOf(root, n);
            if (n === null || n === undefined)
                return null;
            throw new TypeError(`pathOf(view) takes a live view (find(path) gives one); this got ${pathArgIs(n)}`);
        },
        scrollHeld: (path) => {
            const n = find(root, path);
            const o = n instanceof View ? scrollHeldFor(n) : null;
            return o === null ? null : { path: pathOf(root, o), kind: kindName(o) };
        },
        at: (x, y, pierce = false) => {
            // Default = the router's own rule (pointer-transparent views are
            // skipped, subtree included) — `at()` is the assert surface's "what
            // would take this press", and answering with a view no press can reach
            // made the act of looking lie. `pierce = true` remains for the
            // Inspector's pick tool, which legitimately wants decorative views.
            const v = pickAt(root, x, y, pierce);
            return v === null ? null : { path: pathOf(root, v), kind: kindName(v) };
        },
        /** WHY that point resolved so — the hit walk's own decisions in order.
         *  On the bridge because this is the question a HOST asks: the DOM's
         *  `__declare`, the canvas page, and the native control channel's `eval`
         *  all reach it identically, so "what would take this press, and what did
         *  it step over" is one answer with three transports instead of a verb
         *  per host. (The native `trace` narrates the Mac LAYER walk, which is a
         *  different question about a different tree.) */
        explainHit: (x, y, pierce = false) => explainHit(root, x, y, pierce),
        explainKey: (key) => explainKey(key),
        dependents: (attr) => dependentsOf(root, attr),
        /** Evaluate Declare in the scope of a node — read, set, bind, or add a view.
         *  The Inspector's strip and an agent hit the same entry point. Returns the
         *  result OBJECT synchronously once the primed service has loaded (boot
         *  arranges it) — it used to wrap the answer in Promise.resolve
         *  unconditionally, and JSON.stringify(Promise) is "{}", so any harness
         *  that serialized the reply read an empty object for everything,
         *  including `1 + 2` (field report 2026-08-19). Only the never-primed
         *  first call still returns a promise, for the lazy import. */
        evaluate: (path, src) => {
            // one argument is the expression, evaluated at the App
            if (src === undefined) {
                src = path;
                path = "app";
            }
            if (evalService !== null)
                return evalService.evaluateIn(root, path, src);
            return import("./inspect-service.js").then((m) => {
                evalService = m;
                return m.evaluateIn(root, path, src);
            });
        },
        /** The call table — the bridge describes itself (field report 2026-08-19:
         *  an agent used two of eleven calls for a whole build because nothing
         *  here said what existed; anyone who found __declare at all has found
         *  the one place this answer lands). */
        /** The page's RuntimeMetrics report (runtime-metrics.ts pageReport): what the
         *  program would read from `RuntimeMetrics.report()`; null in a build that
         *  leaves RuntimeMetrics out. */
        metrics: () => pageReport(),
        help: () => BRIDGE_HELP,
        /** The wake trace (wake-trace.ts): what each settle changed and what
         *  opened it — explain()'s other half. `start(n)` records the last n
         *  settles; `read()` resolves them against the tree; `text()` renders
         *  them for a reader; `stop()` / `clear()`. */
        trace: {
            start: (cap = 64) => startTrace(cap),
            stop: stopTrace,
            clear: clearTrace,
            active: tracing,
            read: () => readTrace(root, (n) => pathOf(root, n)),
            text: () => traceText(readTrace(root, (n) => pathOf(root, n))),
        },
        clock,
        /** The build stamp — filled by the host that compiled the page (the dev
         *  server's boot: when, from which files, by which server). Null where no
         *  such record exists (a precompiled static page, a test harness). */
        build: null,
    };
}
/** One line per bridge call — what it answers and the shape it takes. */
const BRIDGE_HELP = {
    inspect: "inspect(path?) — the node as data: kind, attrs summary, shown (no hidden ancestor) and inView (not clipped away either), children. Start here; paths look like 'app.sidebar.list'",
    find: "find(path) — the live node object itself (attributes readable/writable directly)",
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
// ── the Inspector's additions ───────────────────────────────────────────────
// Hit-testing, reverse dependency edges, and lazy value expansion — the three
// queries an interactive object browser needs that verify's rung 5 never did.
// All are pay-per-use: nothing here runs until asked.
/** PICK the view under a point — what a press at that point would reach.
 *
 *  NOT the same coordinates as `View.viewAt`, and the two used to share a name,
 *  which cost a reader three wrong conclusions before the difference surfaced.
 *  `View.viewAt` takes the root's CONTENT space (drag events carry those, and it
 *  converts at the boundary); this takes the subject's viewport — the space the
 *  picker's own pointer lives in, since the overlay is fixed, so no conversion is
 *  wanted. Both run THE hit walk (interaction.ts leafAt), the one the pointer is
 *  routed by, so a pick highlights exactly what a press would reach, at any
 *  scroll. `pierce` is the picker's one deviation: a
 *  pointer-transparent view is still selectable,
 *  because a developer asking "what is this?" means the thing they can see.
 *  (This used to be a second, cruder implementation — plain rectangle
 *  containment, blind to clip, scale, and pivot — which is precisely the
 *  duplication that produced a mis-hit window corner elsewhere.) */
export function pickAt(root, x, y, pierce = true) {
    return hitAt(root, x, y, pierce);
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
export function explainHit(root, x, y, pierce = false) {
    const { hit, notes } = traceHitAt(root, x, y, pierce);
    const path = (v) => {
        const parts = [];
        for (let n = v; n !== null && n.parent !== null; n = n.parent) {
            parts.unshift(nameOf(n) ?? indexStep(n.parent, n));
        }
        return ["app", ...parts].join(".");
    };
    return {
        hit: hit === null ? null : path(hit),
        steps: notes.map((n) => ({ path: path(n.view), kind: kindName(n.view), why: n.why, x: n.x, y: n.y })),
    };
}
/** explainKey with every view named by its path, for the bridge and a script. */
export function explainKey(key) {
    const r = walkExplained(key);
    if ("error" in r)
        return r;
    const path = (v) => {
        const parts = [];
        for (let n = v; n !== null && n.parent !== null; n = n.parent)
            parts.unshift(nameOf(n) ?? indexStep(n.parent, n));
        return ["app", ...parts].join(".");
    };
    return {
        key: r.key,
        focus: r.focus === null ? null : path(r.focus),
        takenBy: r.takenBy === null ? null : typeof r.takenBy === "string" ? r.takenBy : path(r.takenBy),
        steps: r.steps.map((s) => ({ path: s.view === null ? null : path(s.view), says: s.says, takes: s.takes })),
    };
}
/** Every (path, attr) whose constraint READS `target` — the reverse of
 *  `explain().deps`, answering "what moves if this changes?". Computed by
 *  scanning owned slots and matching wired read-paths; O(slots), which at the
 *  desktop's ~1,950 is a few ms and only on demand. Read-paths are matched on
 *  their TAIL (`…hot` matches a dep written `this.parent.parent.hot`), so this
 *  is a useful over-approximation, not a proof — labelled as such in the UI. */
export function dependentsOf(root, attr) {
    const out = [];
    const walk = (n, path) => {
        for (const slot of ownedSlots(n)) {
            const owner = ownerOf(n, slot);
            const paths = owner?.wiredPaths;
            if (owner == null || paths == null)
                continue;
            if (paths.some((rp) => rp === attr || rp.endsWith("." + attr))) {
                out.push({ path, attr: slot, label: owner.label });
            }
        }
        n.children.forEach((c) => {
            const nm = c.$member;
            walk(c, `${path}.${nm ?? indexStep(n, c)}`);
        });
    };
    walk(root, "app");
    return out;
}
const leafText = (v) => {
    if (v === null || v === undefined)
        return "null";
    const t = typeof v;
    if (t === "string")
        return JSON.stringify(v);
    if (t === "number")
        return Number.isInteger(v) ? String(v) : v.toFixed(2);
    if (t === "boolean")
        return String(v);
    if (t === "function")
        return "«fn»";
    // Name a foreign object by its class rather than printing [object Object].
    const cn = v.constructor?.name;
    return cn !== undefined && cn !== "Object" ? kindName(v) : String(v);
};
const sliceKind = (v) => {
    if (v === null || v === undefined)
        return "primitive";
    if (v instanceof View)
        return "view";
    const t = typeof v;
    if (t !== "object")
        return "primitive";
    if (Array.isArray(v))
        return "array";
    const ctor = v.constructor?.name;
    if (ctor === "Dataset" || ctor === "DataSource")
        return "dataset";
    if (ctor === "Object" || ctor === undefined)
        return "record";
    return "opaque";
};
/** Resolve a dotted value path (`menus.0.items`) inside a slot's value. */
function reach(base, trail) {
    let cur = base;
    for (const k of trail) {
        if (cur === null || cur === undefined)
            return undefined;
        cur = cur[k];
    }
    return cur;
}
export function expandValue(node, attr, trail = []) {
    const root = node[attr];
    const v = reach(root, trail);
    const kind = sliceKind(v);
    if (kind === "view") {
        return { kind, viewKind: kindName(v) };
    }
    if (kind === "primitive" || kind === "opaque") {
        return { kind, text: leafText(v) };
    }
    // A Dataset/DataSource exposes its `.value` — the developer means the data.
    const holder = kind === "dataset" ? v.value : v;
    const hk = sliceKind(holder);
    if (hk === "primitive" || hk === "opaque")
        return { kind: hk, text: leafText(holder) };
    const entries = [];
    if (Array.isArray(holder)) {
        holder.slice(0, 200).forEach((e, i) => {
            const k = sliceKind(e);
            entries.push({
                key: String(i),
                kind: k,
                text: k === "view" ? kindName(e) : k === "array" ? `array[${e.length}]` : k === "record" ? "{ }" : leafText(e),
                open: k === "record" || k === "array" || k === "dataset",
            });
        });
        return { kind: "array", entries, count: holder.length };
    }
    for (const [k, e] of Object.entries(holder).slice(0, 200)) {
        const kk = sliceKind(e);
        entries.push({
            key: k,
            kind: kk,
            text: kk === "view" ? kindName(e) : kk === "array" ? `array[${e.length}]` : kk === "record" ? "{ }" : leafText(e),
            open: kk === "record" || kk === "array" || kk === "dataset",
        });
    }
    return { kind: "record", entries, count: entries.length };
}
/** The slots of a node, in declaration-ish order, each with its provenance —
 *  the Object pane's row source. */
const HEX = (n) => "#" + (n >>> 0).toString(16).padStart(6, "0").toUpperCase().slice(-6);
/** Is this slot declared a color on the node's schema chain? Colors are
 *  stored as plain numbers, and a decimal is unreadable — the pane prints
 *  #RRGGBB and paints a swatch, which is the whole point of showing it. */
function isColorSlot(node, attr) {
    let sc = node.$schema ?? null;
    // No schema handle at runtime — fall back to the conventional names.
    if (sc === null)
        return /color$|^fill$|^stroke$|Color$|color/i.test(attr);
    return false;
}
export function slotsOf(node) {
    const out = [];
    const own = ownValues(node);
    // Author-DECLARED slots too — constraints (defBindings), and plain slots
    // still at their defaults. Without them a slot could be asked for by name
    // but never discovered, and enumeration is how an agent or verify finds out
    // what to assert on (field report 2026-08-19).
    const names = new Set([...Object.keys(own), ...ownedSlots(node), ...Object.keys(declarationsOf(node))]);
    for (const attr of [...names].sort()) {
        const v = node[attr];
        const k = sliceKind(v);
        const owner = ownerOf(node, attr);
        const motion = node.children.some((c) => {
            const s = c;
            const cn = declareName(c);
            return (cn === "Spring" || cn === "Animator" || cn === "AnimatorGroup") && s.attribute === attr;
        });
        const colorish = typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xFFFFFF && isColorSlot(node, attr);
        out.push({
            attr,
            kind: k,
            color: colorish ? HEX(v) : undefined,
            text: colorish ? HEX(v)
                : k === "view" ? kindName(v) : k === "array" ? `array[${v.length}]` : k === "record" ? "{ }" : k === "dataset" ? "Dataset" : leafText(v),
            open: k === "record" || k === "array" || k === "dataset",
            viewKind: k === "view" ? kindName(v) : undefined,
            origin: owner !== null ? "constraint" : isSet(node, attr) ? "set" : "default",
            motion,
        });
    }
    return out;
}
//# sourceMappingURL=inspect.js.map