// classes/simple-layout — SimpleLayout, the stacking layout: siblings along `axis`, `spacing` apart,
// in child order; `align` across the flow. A built-in class (it was the library's, in Declare, while
// the runtime ran its own implementation of the same arrangement: the runtime's is now the one).
//
// Programs use it as they always have — `layout: SimpleLayout [ axis = x, spacing = 8 ]` — and may
// subclass it, overriding `place()` and calling `super.place()` for the stacking boxes.
//
// HOW IT RUNS (engine/layout.ts). Used as it is, where the kernel's stack reaches (no child that
// flexes, shrinks or has its own center; aligned none, start, center or end), it is the kernel's;
// elsewhere the runtime's run (engine/stack-pass.ts) arranges and writes it. A subclass runs its
// place() through the place pass, as any layout does — and `place()` here answers that same run as
// boxes, one per laid child, with the length the view holds when the run sizes a child along it.
import { defineClass } from "../engine/describe.js";
import { stackBoxes } from "../engine/stack-pass.js";
import { Layout } from "./layout.js";
export const SimpleLayout = defineClass("SimpleLayout", Layout, {
    attrs: {
        // which way children stack (a LayoutAxis: x or y)
        axis: { def: "y", kind: "value" },
        // the gap between adjacent children (negative overlaps them); a cell: the kernel's stack reads it
        spacing: { def: 0 },
        // the cross axis (a CrossAlign): none, start, center, end, baseline, stretch
        align: { def: "none", kind: "value" },
        // the run from its far end: the first child at the end edge, the rest back toward the start (a
        // cell: the kernel's stack reads it)
        reversed: { def: false, kind: "boolean" },
    },
    methods: {
        place: ((m) => stackBoxes(m)),
    },
});
//# sourceMappingURL=simple-layout.js.map