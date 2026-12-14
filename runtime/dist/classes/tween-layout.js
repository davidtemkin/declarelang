// classes/tween-layout — TweenLayout: a layout whose children glide between two whole arrangements
// through one animated `t` (engine/tween-pass.ts runs it). A subclass supplies `place()`, one box
// per laid child; `retarget(animate)` snaps or glides to its answer now.
import { defineClass } from "../engine/describe.js";
import { retarget, snapshotsOf } from "../engine/tween-pass.js";
import { Layout } from "./layout.js";
export const TweenLayout = defineClass("TweenLayout", Layout, {
    attrs: {
        // the glide, 0 → 1, and its length in ms
        t: { def: 1, kind: "number" },
        duration: { def: 500, kind: "number" },
        // where the children stood when it last retargeted, and where they go
        $from: { def: null, kind: "value", readOnly: true, get: (m) => snapshotsOf(m, "from") },
        $to: { def: null, kind: "value", readOnly: true, get: (m) => snapshotsOf(m, "to") },
        // (a new pair of snapshots: what the pass's writing rule reads besides `t`)
        $gen: { def: 0, kind: "number" },
    },
    methods: { retarget: retarget },
});
//# sourceMappingURL=tween-layout.js.map