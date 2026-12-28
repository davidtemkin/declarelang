// classes/layout — Layout: the base of every arrangement. A layout is a member of the view it
// arranges (`layout: SimpleLayout [ … ]`), not a child: its settings are its own attributes, and
// what it places are the view's children (`view`).
//
// A layout IS its `place()`: one box per laid child (engine/place-pass.ts runs it). This base gives
// place() what it reads:
//   laid()                  the children it lays: the view's, but one that opts out (`ignoreLayout`)
//   contentExtent(size)     the room it has: the view's content box on that axis, never below 0
//   viewExtent(size)        the band an alignment places in: that room — or 0 where the view's size
//                           on that axis is measured from these very children (reading it there
//                           would be the arrangement reading itself)
//   sizedByChildren(size)   whether it is
//   sizedByContent(c, size) whether a child leaves its size on that axis to its content (what a
//                           `stretch` may fill)
//   refuseBaseline(c), refuseStackBaseline()   what a layout says when it cannot align by baseline
// The library's SimpleLayout, unmodified, is the kernel's own stack instead (engine/layout.ts).
import { defineClass, descends } from "../engine/describe.js";
import { DeclareError } from "../errors.js";
import { kernel, isTracking, trackCell } from "../reactive.js";
import { tmplOf, parentOf, base, STACKS } from "../engine/store.js";
import { objectOf, handleOf } from "../engine/objects.js";
import { sizeBranchCell, readContentLast } from "../engine/rules.js";
import { readKids } from "../engine/extent.js";
import { setterRule, ownSize } from "../engine/setter.js";
import { laidOf, sizedByContent, slotTaken } from "../engine/place-pass.js";
import { labelOf } from "../engine/facts.js";
import { contentBox } from "./view.js";
import { sizedByRun } from "../engine/stack-pass.js";
import { Node } from "./node.js";
const viewOf = (m) => parentOf[m];
/** Is the view's size on `size` measured from the children `m` lays? */
function sizedByChildren(m, size) {
    const v = viewOf(m);
    if (v < 0)
        return false;
    // (asked again as the children change: a size that measures them in only some branches)
    if (isTracking())
        readKids(v);
    const t = tmplOf[v];
    if (descends(t.cls, "App"))
        return false; // an App's size is its host's
    // a size its parent's layout gives it (a run it flexes in, a box) is that layout's
    if (slotTaken(v, size) || sizedByRun(v, size))
        return false;
    const own = setterRule(v, size);
    if (own >= 0) {
        // (asked again when the rule's branch turns to or from reading its content: rules.ts)
        if (isTracking())
            trackCell(sizeBranchCell(v));
        // a rule of its own: only one that reads a laid child closes the loop
        if (readContentLast(own))
            return true;
        const laid = laidOf(v);
        for (const c of kernel().deps(own)) {
            for (const k of laid) {
                const b = base[k];
                if (c >= b && c < b + tmplOf[k].slots.names.length)
                    return true;
            }
        }
        return false;
    }
    if (isTracking())
        trackCell(sizeBranchCell(v));
    return !ownSize(v, size);
}
/** The room: the view's content box on `size`, never below 0 (tracked). */
function contentExtent(m, size) {
    const v = viewOf(m);
    return v < 0 ? 0 : Math.max(0, contentBox(v, size));
}
const SAID = new Set();
function sayOnce(key, msg) {
    if (SAID.has(key))
        return;
    SAID.add(key);
    console.error("[Declare] " + msg);
}
export const Layout = defineClass("Layout", Node, {
    family: "layout",
    attrs: {
        // the view it arranges
        view: { def: null, kind: "value", readOnly: true, get: (m) => (viewOf(m) >= 0 ? objectOf(viewOf(m)) : null) },
        // (for the tools: whether the kernel's stack places its view's children, or the pass)
        $native: { def: false, kind: "value", readOnly: true, get: (m) => STACKS[m] !== undefined },
        // its children glide to new places when the arrangement changes discretely, over `duration` ms
        // (engine/glide-pass.ts); the glide's progress and the version of its endpoints
        glides: { def: false, kind: "boolean" },
        duration: { def: 300, kind: "number" },
        $glideT: { def: 1, kind: "number" },
        $glideV: { def: 0, kind: "number" },
    },
    methods: {
        laid: ((m) => (viewOf(m) < 0 ? [] : laidOf(viewOf(m)).map(objectOf))),
        contentExtent: contentExtent,
        viewExtent: ((m, size) => (sizedByChildren(m, size) ? 0 : contentExtent(m, size))),
        sizedByChildren: sizedByChildren,
        sizedByContent: ((_m, child, size) => { const c = handleOf(child); return c >= 0 && sizedByContent(c, size); }),
        refuseBaseline: ((m, child) => {
            const c = handleOf(child);
            sayOnce(`${m}:${c}:baseline`, `${labelOf(c)} has no baseline — ${labelOf(viewOf(m))}'s ${tmplOf[m].cls.name} aligns its children by their baselines; give it one, or align another way`);
        }),
        refuseStackBaseline: ((m) => {
            sayOnce(`${m}:stack-baseline`, `${labelOf(viewOf(m))}'s ${tmplOf[m].cls.name} cannot align by baseline along a column — baselines align a row`);
        }),
        place: ((m) => {
            throw new DeclareError(`${tmplOf[m].cls.name} declares no place() — a layout IS its place(): declare it and return one box per child of laid(), aligned by index`);
        }),
    },
});
//# sourceMappingURL=layout.js.map