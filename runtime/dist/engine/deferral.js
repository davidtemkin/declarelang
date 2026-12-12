// engine/deferral — the deferred DOM's invariant and counts, for tests and tools (main's
// deferralProblems / deferralStats, view.ts): a view nobody has seen has no element, so the check is
// that every SHOWN view has one, and that a shown element sits inside its parent's (unless it paints
// in another view's frame, or stays put while its scroller scrolls).
import { kids, parentOf, tmplOf, PAINTS_IN } from "./store.js";
import { value } from "./values.js";
import { handleOf } from "./objects.js";
import { DEFERRAL } from "./build.js";
import { RD } from "./host.js";
import { labelOf } from "./facts.js";
/** The views under `root` that break the deferral's invariant, each with why. */
export function deferralProblems(root) {
    const out = [];
    const r = handleOf(root);
    if (r < 0 || RD === null)
        return out;
    const walk = (x, seen) => {
        if (tmplOf[x]?.cls.family !== "view")
            return;
        const shownHere = seen && value(x, "visible") !== false;
        const p = parentOf[x];
        if (x !== r && p >= 0 && RD.has(p) && shownHere) {
            if (!RD.has(x))
                out.push(`${labelOf(x)}: shown, still waiting for its surface`);
            else if (PAINTS_IN[x] === undefined && value(x, "ignoreScroll") !== true) {
                const mine = RD.elementOf?.(x), theirs = RD.elementOf?.(p);
                if (mine != null && theirs != null && !theirs.contains(mine))
                    out.push(`${labelOf(x)}: its element is outside its parent's`);
            }
        }
        // (below a view with no surface nothing has one: nothing more to check there)
        if (!RD.has(x))
            return;
        for (const k of kids[x])
            if (k >= 0)
                walk(k, shownHere);
    };
    walk(r, true);
    return out;
}
/** The deferral's counts (engine/build.ts keeps them). */
export function deferralStats() {
    return { deferred: DEFERRAL.deferred, came: { shown: 0, settled: 0, "needed-below": 0, stencil: DEFERRAL.stencil, travel: 0 }, hiddenCame: DEFERRAL.hiddenCame, detached: 0 };
}
//# sourceMappingURL=deferral.js.map