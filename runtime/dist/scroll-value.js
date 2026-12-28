// The `Scroll` value: what a view's `scrollBehavior` holds (scroll-behavior.ts
// installs it). Dependency-free, so expr.ts can put the builders in every
// `{ }` body: `Scroll.follows`, `Scroll.ignores()`, `Scroll.stays("top")`,
// `Scroll.changes([...])`, `Scroll.passage(v)`.
import { motionToken } from "./easing.js";
import { FOLLOWS, IGNORES } from "./scroll-token.js";
const isView = (o) => typeof o === "object" && o !== null && "$surface" in o;
/** The attributes a change may set: where a view is drawn, and how strongly. */
const CHANGE_ATTRS = ["x", "y", "scale", "scaleX", "scaleY", "rotation", "opacity"];
const ATTR_SET = new Set(CHANGE_ATTRS);
function fail(msg) { throw new Error(`Scroll: ${msg}`); }
function optRecord(o, allowed, what) {
    if (o === undefined || o === null)
        return {};
    if (typeof o !== "object" || Array.isArray(o))
        fail(`${what} takes its options as a record, { ${allowed.join(", ")} }`);
    for (const k of Object.keys(o))
        if (!allowed.includes(k))
            fail(`${what} has no option '${k}' — it takes ${allowed.map((a) => `'${a}'`).join(", ")}`);
    return o;
}
function curveOf(c) {
    if (c === undefined || c === null)
        return null;
    if (typeof c === "string")
        return motionToken(c) ?? fail(`'${c}' is not an easing`);
    return c;
}
/** The `Scroll` builders, in scope in every `{ }` body (expr.ts). */
export const ScrollBuilders = Object.freeze({
    follows: FOLLOWS,
    ignores(options) {
        const o = optRecord(options, ["onTop"], "Scroll.ignores");
        return o.onTop === false ? Object.freeze({ kind: "ignores", onTop: false }) : IGNORES;
    },
    stays(edge, options) {
        if (edge !== "top" && edge !== "bottom" && edge !== "left" && edge !== "right")
            fail(`Scroll.stays takes the edge it stays at: "top", "bottom", "left" or "right"`);
        const o = optRecord(options, ["within", "inset", "onTop"], "Scroll.stays");
        if (o.within !== undefined && o.within !== null && !isView(o.within))
            fail(`'within' is the view it stays within, an ancestor`);
        const inset = o.inset === undefined ? 0 : Number(o.inset);
        if (!Number.isFinite(inset))
            fail(`'inset' is a number of pixels`);
        return Object.freeze({ kind: "stays", edge, within: o.within ?? null, inset, onTop: o.onTop !== false });
    },
    changes(entries, options) {
        const o = optRecord(options, ["of", "over"], "Scroll.changes");
        if (!Array.isArray(entries) || entries.length === 0)
            fail(`Scroll.changes takes a list of entries, each pairing a scroll position with values: [{ scrollY: 0, y: 40 }, { scrollY: 120, y: 6 }]`);
        const over = o.over === undefined || o.over === null ? null : o.over;
        if (over !== null && !(over.kind === "passage" || (Array.isArray(over) && over.length === 2 && over.every((n) => typeof n === "number"))))
            fail(`'over' is a passage, Scroll.passage(v), or two scroll positions, [0, 400]`);
        if (o.of !== undefined && o.of !== null && !isView(o.of))
            fail(`'of' is the pane whose scroll it follows`);
        let keyed = null;
        const out = [];
        let last = -Infinity;
        for (const e of entries) {
            if (typeof e !== "object" || e === null)
                fail(`each entry is a record: { scrollY: 120, y: 6 }`);
            const r = e;
            const keys = ["scrollY", "scrollX", "progress"].filter((k) => k in r);
            if (keys.length !== 1)
                fail(`each entry names one position: scrollY, scrollX, or progress (with 'over')`);
            const k = keys[0];
            if (keyed !== null && k !== keyed)
                fail(`a change uses one kind of key: these entries mix ${keyed} and ${k}`);
            keyed = k;
            const raw = r[k];
            const key = raw === "end" && k !== "progress" ? "end" : Number(raw);
            if (key !== "end" && !Number.isFinite(key))
                fail(`${k} is a number${k === "progress" ? " from 0 to 1" : ` of pixels, or "end"`}`);
            if (key !== "end") {
                if (key < last)
                    fail(`entries are listed in increasing order: ${key} comes after ${last}`);
                last = key;
            }
            else
                last = Infinity;
            const values = {};
            for (const [name, v] of Object.entries(r)) {
                if (name === k || name === "easing")
                    continue;
                if (!ATTR_SET.has(name))
                    fail(`an entry sets ${CHANGE_ATTRS.join(", ")}; '${name}' is not one of them (other looks are constraints reading scrollY)`);
                const n = Number(v);
                if (!Number.isFinite(n))
                    fail(`'${name}' is a number`);
                values[name] = n;
            }
            out.push(Object.freeze({ key, values: Object.freeze(values), easing: curveOf(r.easing) }));
        }
        if (keyed === "progress" && over === null)
            fail(`progress entries need 'over': a passage, Scroll.passage(v), or two scroll positions`);
        if (keyed !== "progress" && over !== null)
            fail(`'over' goes with progress entries; these are keyed by ${keyed}`);
        return Object.freeze({ kind: "changes", keyed: keyed, entries: Object.freeze(out), of: o.of ?? null, over });
    },
    passage(v, axis) {
        if (!isView(v))
            fail(`Scroll.passage takes the view whose trip through its pane it describes`);
        if (axis !== undefined && axis !== "x" && axis !== "y")
            fail(`the axis is "x" or "y"`);
        return Object.freeze({ kind: "passage", view: v, axis: axis ?? null });
    },
});
//# sourceMappingURL=scroll-value.js.map