// engine/inspect-service — the `Inspect` service the Inspector's program reads (main's
// inspect-service.ts: the same calls, the same answers), over the engine: the subject's page bridge
// (engine/bridge.ts) for what a tool asks of a program, and the facades for its tree and its
// geometry. The Inspector itself is a program on the same engine, beside the subject (browser/
// inspector-boot.js); its bodies find `Inspect` in their scope.
//
// The subject is named before the Inspector's first settle (setEngineInspectionTarget): its rules
// read the subject on their very first run. `origin` is where the subject's root sits in the
// Inspector's frame (zero for a page's program; an island's box, read live, for a tenant).
import { isView as isViewFact, authoredNameOf } from "../view-facts.js";
import { pathOf, indexStep } from "../node-path.js";
import { rootFrameBox } from "../interaction.js";
import { declareName } from "../declare-name.js";
import { compileExpr } from "../expr.js";
import { afterSettle, untracked } from "../reactive.js";
import { show } from "../evaluate-core.js";
import { DeclareError } from "../errors.js";
import { engineBridge } from "./bridge.js";
import { handleOf } from "./objects.js";
import { ruleComputing } from "./rules.js";
import { recordOf } from "./data.js";
import { tmplOf } from "./store.js";
const ZERO = () => ({ x: 0, y: 0 });
let TARGET = null;
let ORIGIN = ZERO;
let B = null;
/** Name the subject (an engine program's root object), and where it sits in the Inspector's frame. */
export function setEngineInspectionTarget(app, origin = ZERO) {
    TARGET = app;
    ORIGIN = origin;
    B = app === null ? null : engineBridge(app);
}
const need = () => { if (TARGET === null)
    throw new DeclareError("Inspect: no subject app is attached"); return TARGET; };
const bridge = () => { need(); return B; };
const find = (path) => bridge().find(path);
const kindName = (n) => declareName(n);
const pathOfNode = (n) => pathOf(need(), n);
/** The subject's view tree as rows, descending only into `open` paths (the Tree pane). The two
 *  badges are asked cheaply: any rule of its own; a motion child. */
function rows(n, open, depth, path, out) {
    const h = handleOf(n), t = h >= 0 ? tmplOf[h] : undefined;
    const constrained = t !== undefined && (t.rules.length > 0 || Object.keys(t.cls.attrs).some((a) => ruleComputing(h, a) >= 0 && !a.startsWith("$")));
    let motion = false, kidCount = 0;
    for (const c of n.children) {
        if (isViewFact(c))
            kidCount++;
        const cn = declareName(c);
        if (!motion && (cn === "Spring" || cn === "Animator" || cn === "AnimatorGroup"))
            motion = true;
    }
    out.push({ path, name: authoredNameOf(n) ?? "", kind: kindName(n), depth, hasKids: kidCount > 0,
        visible: isViewFact(n) ? n.visible !== false : true, constrained, motion });
    if (open[path] !== true)
        return;
    for (const c of n.children) {
        if (!isViewFact(c))
            continue;
        rows(c, open, depth + 1, `${path}.${authoredNameOf(c) ?? indexStep(n, c)}`, out);
    }
}
let lastRows = [];
let lastRowsSig = "";
/** The record a view's `:field` reads land in (its own datapath's, or an ancestor's). */
const recordAt = (n) => { const h = handleOf(n); return h < 0 ? undefined : untracked(() => recordOf(h)) ?? undefined; };
function sliceOf(v) {
    if (v === null || typeof v !== "object")
        return { kind: "primitive", text: show(v) };
    if (isViewFact(v))
        return { kind: "view", text: kindName(v) };
    const entries = Array.isArray(v) ? v.slice(0, 200).map((x, i) => [String(i), x]) : Object.entries(v).slice(0, 200);
    return {
        kind: Array.isArray(v) ? "array" : "record",
        text: Array.isArray(v) ? `array[${v.length}]` : "{ }",
        rows: entries.map(([k, x]) => {
            const kind = x === null || typeof x !== "object" ? "primitive" : isViewFact(x) ? "view" : Array.isArray(x) ? "array" : "record";
            return { key: k, kind, open: kind === "array" || kind === "record",
                text: kind === "array" ? `array[${x.length}]` : kind === "record" ? "{ }" : kind === "view" ? kindName(x) : show(x) };
        }),
    };
}
export const EngineInspect = {
    ready: () => TARGET !== null,
    /** Flattened tree rows honouring the caller's open set — memoised on their content: the same
     *  rows answer the identical array, so the list over them does not rebuild. */
    rows: (open) => {
        const out = [];
        rows(need(), open ?? {}, 0, "app", out);
        const sig = JSON.stringify(out);
        if (sig === lastRowsSig)
            return lastRows;
        lastRowsSig = sig;
        lastRows = out;
        return out;
    },
    node: (path) => bridge().inspect(path),
    kindOf: (path) => { const n = find(path); return n === null ? "" : kindName(n); },
    slots: (path) => bridge().slots(path),
    explain: (path, attr) => bridge().explain(path, attr),
    /** The current value of one of a rule's read paths, resolved against the node. */
    depValue: (path, readPath) => {
        const n = find(path);
        if (n === null)
            return "";
        const c = compileExpr(readPath);
        if ("error" in c)
            return "";
        try {
            return show(c.fn.call(n, n.parent, n.classroot ?? null));
        }
        catch {
            return "—";
        }
    },
    /** Does a read path name a view? Then the Why pane can offer to outline it. */
    depTargetPath: (path, readPath) => {
        const n = find(path);
        if (n === null)
            return "";
        const c = compileExpr(readPath.replace(/\.[A-Za-z0-9_$]+$/, ""));
        if ("error" in c)
            return "";
        try {
            const v = c.fn.call(n, n.parent, n.classroot ?? null);
            return isViewFact(v) ? pathOfNode(v) : "";
        }
        catch {
            return "";
        }
    },
    expand: (path, attr, trail) => {
        const n = find(path);
        if (n === null)
            return { kind: "primitive", text: "" };
        let v = n[attr];
        for (const k of trail)
            v = v !== null && typeof v === "object" ? v[k] : undefined;
        return sliceOf(v);
    },
    dependents: (_attr) => [],
    rect: (path) => {
        const n = find(path);
        if (n === null || !isViewFact(n))
            return null;
        const b = rootFrameBox(n), o = ORIGIN();
        return { x: b.x + o.x, y: b.y + o.y, width: b.width, height: b.height };
    },
    at: (x, y) => {
        const o = ORIGIN();
        const v = bridge().at(x - o.x, y - o.y, true);
        return v === null ? "" : v.path;
    },
    explainHit: (x, y, pierce = false) => { const o = ORIGIN(); return bridge().explainHit(x - o.x, y - o.y, pierce); },
    stats: () => bridge().stats(),
    /** The wake trace, read against the subject. */
    trace: {
        start: (cap = 64) => bridge().trace.start(cap),
        stop: () => bridge().trace.stop(),
        clear: () => bridge().trace.clear(),
        active: () => B?.trace?.active?.() ?? false,
        read: () => bridge().trace.read(),
        text: () => bridge().trace.text(),
    },
    /** The profiler, recording the subject's turns (after the settle the press opens, so the
     *  Inspector's own answer to it is not recorded); `stop` answers the report as text. */
    profile: {
        start: (why = true) => { const p = bridge().profile; afterSettle(() => p.start({ why, only: need() })); },
        stop: () => { const p = bridge().profile; p.stop(); p.measureDrawings(); return p.text(); },
        active: () => B?.profile?.active?.() ?? false,
    },
    hasData: (path) => { const n = find(path); return n !== null && recordAt(n) !== undefined; },
    dataKeys: (path) => {
        const n = find(path), r = n === null ? undefined : recordAt(n);
        if (r === null || r === undefined || typeof r !== "object")
            return [];
        return Array.isArray(r) ? r.map((_, i) => String(i)) : Object.keys(r);
    },
    dataRows: (path) => {
        const n = find(path), r = n === null ? undefined : recordAt(n);
        if (r === null || r === undefined || typeof r !== "object")
            return [];
        return sliceOf(r).rows ?? [];
    },
    dataPreview: (path) => { const n = find(path), r = n === null ? undefined : recordAt(n); try {
        return r === undefined ? "" : JSON.stringify(r) ?? "";
    }
    catch {
        return "";
    } },
    evaluate: (path, src) => bridge().evaluate(path, src),
    get clock() { return bridge().clock; },
};
//# sourceMappingURL=inspect-service.js.map