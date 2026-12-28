// classes/runtime-metrics — RuntimeMetrics on the engine: the member a program declares
// (`m: RuntimeMetrics [ tick = 2000 ]`), and what the report (runtime-metrics-core.ts) reads of the
// engine — its programs' trees walked over handles (no object made per view), its kernel tables'
// bytes, the views left in no tree, and what is moving, named.
//
// The member's `report` is a fact in the Time pattern: a tracked read registers demand, and only
// then does its tick run; an untracked read (a handler's) reports as of that moment. `onAlert`
// fires when something happens (growth, a long frame, a slow input, a failure), never on the tick.
import { defineClass } from "../engine/describe.js";
import { kernel, trackCell, touchCell, isTracking, afterSettle, noteOrigin } from "../reactive.js";
import { timeHost } from "../wallclock.js";
import { tmplOf, kids, alive, onForget, rootOf, windowRows } from "../engine/store.js";
import { value, read } from "../engine/values.js";
import { fireHandler, objectOf, classValue } from "../engine/objects.js";
import { descends } from "../engine/describe.js";
import { programRoots } from "../engine/boot.js";
import { membersOf } from "../engine/build.js";
import { authoredName } from "../engine/facts.js";
import { nodeLabel } from "../view-facts.js";
import { useMetricsRuntime, recordsIn, reportFor, startMeasuring, addMetricsMember, removeMetricsMember } from "../runtime-metrics-core.js";
import { Node } from "./node.js";
// ── what the report reads of the engine ─────────────────────────────────────────────────────
/** The kinds the report counts, by class (once per class). */
const KIND = new WeakMap();
function kindOf(cls) {
    let k = KIND.get(cls);
    if (k === undefined) {
        k = descends(cls, "DataSource") ? "source" : descends(cls, "Dataset") ? "dataset" : descends(cls, "Image") ? "image"
            : descends(cls, "Video") ? "video" : descends(cls, "Floating") ? "overlay" : "";
        KIND.set(cls, k);
    }
    return k;
}
function walk(owner) {
    const w = { byClass: new Map(), reached: 0, hidden: 0, seen: new Set(), images: { count: 0, bytes: 0 }, videos: 0,
        datasets: 0, records: 0, sources: { count: 0, loading: 0, failed: 0 }, virtualRows: 0, virtualLists: 0, overlays: 0 };
    const visit = (h, shown) => {
        const t = tmplOf[h];
        if (t === undefined)
            return;
        const k = kindOf(t.cls);
        if (t.cls.family === "view") {
            w.reached++;
            w.seen.add(h);
            if (!shown)
                w.hidden++;
            else if (value(h, "visible") === false)
                shown = false;
            const c = classValue(t.cls.name);
            w.byClass.set(c, (w.byClass.get(c) ?? 0) + 1);
            if (k === "image") {
                const px = (Number(value(h, "naturalWidth")) || 0) * (Number(value(h, "naturalHeight")) || 0);
                if (px > 0) {
                    w.images.count++;
                    w.images.bytes += px * 4;
                }
            }
            else if (k === "video")
                w.videos++;
            else if (k === "overlay" && value(h, "visible") === true)
                w.overlays++;
            // (a view holding a windowed list: the list, and the rows it holds now)
            const rows = windowRows(h);
            if (rows >= 0) {
                w.virtualLists++;
                w.virtualRows += rows;
            }
        }
        else if (k === "dataset" || k === "source") {
            w.datasets++;
            w.records += recordsIn(value(h, "value"));
            if (k === "source") {
                w.sources.count++;
                if (value(h, "loading") === true)
                    w.sources.loading++;
                if (value(h, "failed") === true)
                    w.sources.failed++;
            }
        }
        for (const c of kids[h] ?? [])
            if (c >= 0)
                visit(c, shown);
        for (const m of membersOf(h))
            visit(m, shown);
    };
    const roots = programRoots();
    roots.forEach((r, i) => { if (owner === 0 || i === owner)
        visit(r, true); });
    return w;
}
/** Views alive in no program's tree (a view kept after its tree went: the memory a leak holds). */
function viewsInNoTree(w) {
    const out = [];
    const roots = new Set(programRoots());
    for (let h = 0; h < tmplOf.length; h++) {
        if (!alive(h) || tmplOf[h].cls.family !== "view" || w.seen.has(h))
            continue;
        if (!roots.has(rootOf(h)))
            out.push(objectOf(h));
    }
    return out;
}
/** The bytes the kernel's tables hold now (the page's program: every table). */
function usedBytes(_owner) {
    const K = kernel(), u = K.unitBytes, live = K.live();
    let b = 0;
    for (let i = 0; i < live.length; i++)
        b += live[i] * u[i];
    return b;
}
/** What is moving, by its place in the tree: a Spring with no name of its own is named by its
 *  owner and the attribute it drives ("app.ball's Spring on x"). */
function movingNames(tickers) {
    const names = [];
    for (const t of tickers) {
        const hs = t.$moving?.() ?? [];
        for (const h of hs) {
            if (!alive(h))
                continue;
            const o = objectOf(h);
            const drives = value(h, "attribute");
            names.push(authoredName(h) === null && o.parent != null && typeof drives === "string" && drives !== ""
                ? `${nodeLabel(o.parent)}'s ${tmplOf[h].cls.name} on ${drives}` : nodeLabel(o));
        }
    }
    return [...new Set(names)];
}
useMetricsRuntime({
    usedBytes, walk, viewsInNoTree,
    programs: () => programRoots().map((r, i) => ({ owner: i, name: String(value(r, "appName") ?? "") })),
    holdings: (owner) => { const w = walk(owner); return { cells: 0, rules: 0, views: w.reached }; },
    startedAt: () => undefined,
    pools: () => ({ slotBlockCells: 0, dataCells: 0 }),
    movingNames,
}, true);
const MEMBER = [];
onForget((h) => {
    const m = MEMBER[h];
    if (m === undefined)
        return;
    MEMBER[h] = undefined;
    if (m.alarm !== null)
        timeHost().clearTimeout(m.alarm);
    removeMetricsMember(0, m.sink);
});
function start(h) {
    startMeasuring();
    const m = { cell: kernel().addCell(0, false), demanded: false, alarm: null, sink: { $alert: (a) => {
                if (!alive(h))
                    return;
                fireHandler(h, "onAlert", [a]);
            } } };
    MEMBER[h] = m;
    addMetricsMember(0, m.sink);
}
/** Its report refreshes every `tick` ms while something reads it. */
function arm(h, m) {
    if (!m.demanded || m.alarm !== null)
        return;
    const ms = Math.max(100, Number(read(h, "tick")) || 5000);
    m.alarm = timeHost().setTimeout(() => {
        m.alarm = null;
        if (!alive(h))
            return;
        noteOrigin("RuntimeMetrics refreshed", objectOf(h));
        touchCell(m.cell);
        afterSettle(() => arm(h, m));
    }, ms);
}
function reportOf(h) {
    const m = MEMBER[h];
    if (m !== undefined && isTracking()) {
        trackCell(m.cell);
        if (!m.demanded) {
            m.demanded = true;
            arm(h, m);
        }
    }
    return reportFor(0);
}
export const RuntimeMetrics = defineClass("RuntimeMetrics", Node, {
    attrs: {
        tick: { def: 5000, kind: "number" },
        report: { def: null, kind: "value", readOnly: true, get: reportOf },
    },
    // (made with the instance, before any rule: a rule reading `report` finds its member and is tracked)
    make: start,
});
//# sourceMappingURL=runtime-metrics.js.map