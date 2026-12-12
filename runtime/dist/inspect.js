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
import { paintsOf } from "./paints-of.js";
import { freshClick } from "./input.js";
import { startProfile, stopProfile, profiling, profileReport, motionInFlight, profileText, measureDrawings, clearProfile } from "./profile.js";
import { isView as isViewFact, isNode as isNodeFact, authoredNameOf as authoredName } from "./view-facts.js";
import { pathOf, indexStep } from "./node-path.js";
import { find, lookupBlind, pathArgIs, ambiguity, safeAttr, intersectBox, explainHit, explainKey } from "./bridge-core.js";
export { explainHit, explainKey } from "./bridge-core.js";
import { BRIDGE_HELP } from "./bridge-core.js";
export { find, ambiguity } from "./bridge-core.js";
import { hitAt, pressAt, rootFrameOrigin, rootFrameBox, rootTransform } from "./interaction.js";
import { apply as applyAffine } from "./affine.js";
import { bootCheck } from "./boot-check.js";
import { View } from "./view.js";
import { scrollHeldFor } from "./outside.js";
import { reveal } from "./focus.js";
import { semanticTree, formatSemantics } from "./semantics.js";
import { Accessibility } from "./accessibility-service.js";
import { declarationsOf, isSet, ownerOf, ownValues, ownedSlots } from "./attributes.js";
import { materializationInfo } from "./replicate.js";
import { sharedClock } from "./animate.js";
import { declareName } from "./declare-name.js";
import { staleRules } from "./reactive.js";
import { clearTrace, nameCells, readTrace, startTrace, stopTrace, traceText, tracing } from "./wake-trace.js";
import { Dataset, nameDataCells } from "./data.js";
import { pageReport } from "./runtime-metrics.js";
const isView = (n) => isViewFact(n);
/** The class name to SHOW for a node: the program's name for its class, in
 *  every build (declare-name.ts). */
export function kindName(n) { return declareName(n); }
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
        for (let p = child.parent; isViewFact(p) && box.width > 0 && box.height > 0; child = p, p = child.parent) {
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
/** The kernel cells the rule computing `node`'s `attr` read on its last run (none: no rule computes
 *  it) — what a tool compares the compiler's read-paths against. */
export function ruleReads(node, attr) {
    return [...(node.$owners?.[attr]?.deps ?? [])];
}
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
// ── the driven clock: driven-clock.ts (shared with the engine's bridge) ──────────────────────
export { clock } from "./driven-clock.js";
import { clock } from "./driven-clock.js";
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
        if (isViewFact(n) && e !== undefined)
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
    return { view: `${profileName(root, v)} (${kindName(v)})`, paints: paintsOf(v) };
}
/** A value for the stale report: short text, a view by its name. */
function shortValue(v) {
    if (isNodeFact(v))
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
        moving: (findable = false) => motionInFlight((n) => `${profileName(root, n)}${isNodeFact(n) && authoredName(n) === null ? `, a ${declareName(n)}` : ""}`, findable ? (o) => !lookupBlind(o) : undefined),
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
            if (!(isViewFact(n)))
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
            if (!(isViewFact(n)))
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
            if (isNodeFact(n))
                return pathOf(root, n);
            if (n === null || n === undefined)
                return null;
            throw new TypeError(`pathOf(view) takes a live view (find(path) gives one); this got ${pathArgIs(n)}`);
        },
        scrollHeld: (path) => {
            const n = find(root, path);
            const o = isViewFact(n) ? scrollHeldFor(n) : null;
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
    if (isViewFact(v))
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