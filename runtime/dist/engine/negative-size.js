// engine/negative-size — A CHILD SIZED FROM A PARENT THAT HAS NO SIZE TO GIVE, reported (main's
// size-report.ts; docs/system-design/layout-ownership.md §4). A child whose size comes from its
// parent's does not count toward the parent's content size, so when that parent takes its size from
// its content the child's arithmetic runs from nothing — `{ parent.contentWidth - 40 }` in a card
// with no width is −40 in every state, which draws nothing and says nothing. Ordinary arithmetic
// below zero is not reported (a field in an accordion section closed past it).
//
// A size below zero is noted as it lands (classes/view.ts) and judged at the settle's close, once
// the program is shown (before that, every size taken from the App's is provisional). Once per
// class and axis per program.
import { afterSettle } from "../reactive.js";
import { kernel } from "../reactive.js";
import { negativeSizeMessage } from "../errors.js";
import { tmplOf, parentOf, kids, alive, rootOf } from "./store.js";
import { read, cellOf, ownerOfCell } from "./values.js";
import { ruleComputing, rulePercent, ruleInfo } from "./rules.js";
import { scriptHasWritten } from "./plans.js";
import { slotTaken } from "./place-pass.js";
import { shown, whenShown } from "./host.js";
const PENDING = new Set();
const SAID = new Map();
let queued = false;
/** `h`'s width or height landed below zero: judged at this settle's close. */
export function noteNegative(h) {
    if (PENDING.has(h))
        return;
    PENDING.add(h);
    if (!queued) {
        queued = true;
        afterSettle(judge);
    }
}
// (a program shown after its first settle: what waited is judged then)
whenShown((h) => { if (parentOf[h] < 0 && PENDING.size > 0 && !queued) {
    queued = true;
    afterSettle(judge);
} });
const name = (h) => tmplOf[h].cls.name;
function judge() {
    queued = false;
    for (const h of [...PENDING]) {
        if (!alive(h)) {
            PENDING.delete(h);
            continue;
        }
        const root = rootOf(h);
        if (!shown(root))
            continue; // its room is not said yet: judged once it is shown
        PENDING.delete(h);
        const p = parentOf[h];
        if (p < 0)
            continue;
        for (const axis of ["width", "height"]) {
            const value = Number(read(h, axis));
            if (!(value < 0))
                continue;
            const id = ruleComputing(h, axis);
            if (id < 0 || !(rulePercent(id) || readsParentSize(id, h, p, axis)))
                continue;
            // the parent has no size to give on this axis: it takes it from its content
            const pt = tmplOf[p];
            if (parentOf[p] < 0 || pt.written.has(axis) || scriptHasWritten(p, axis) || slotTaken(p, axis))
                continue;
            const own = ruleComputing(p, axis);
            if (own >= 0 && ruleInfo(own).spec !== null)
                continue;
            let said = SAID.get(root);
            if (said === undefined)
                SAID.set(root, (said = new Set()));
            const key = `${name(h)}.${axis}`;
            if (said.has(key))
                continue;
            said.add(key);
            const onlyContent = !kids[p].some((c) => c !== h && c >= 0 && alive(c) && tmplOf[c].cls.family === "view" && read(c, "visible") !== false
                && !tmplOf[c].rules.some((r) => r.attr === axis && rulePercent(ruleComputing(c, axis))));
            const pos = ruleInfo(id).spec?.pos;
            console.error("[Declare] " + negativeSizeMessage(name(h), axis, value, name(p), onlyContent, pos ?? null));
        }
    }
}
/** Does rule `id` (the child's size) read the parent's size, directly or through a few rules of the
 *  child's or the parent's (`width = { parent.inner }` beside `inner: number = { this.width - 40 }`)? */
function readsParentSize(id, h, p, axis) {
    const K = kernel(), target = cellOf(p, axis);
    if (target < 0)
        return false;
    const seen = new Set();
    let frontier = [id];
    for (let depth = 0; depth < 4 && frontier.length > 0; depth++) {
        const next = [];
        for (const r of frontier) {
            if (seen.has(r))
                continue;
            seen.add(r);
            for (const cell of K.deps(r)) {
                if (cell === target)
                    return true;
                const at = ownerOfCell(cell);
                if (at !== h && at !== p)
                    continue;
                const w = K.owner(cell) >= 0 ? K.owner(cell) : ruleOfCell(at, cell);
                if (w >= 0)
                    next.push(w);
            }
        }
        frontier = next;
    }
    return false;
}
/** The rule of `h`'s that computes the attribute in `cell`, or -1. */
function ruleOfCell(h, cell) {
    const t = tmplOf[h];
    for (const a of Object.keys(t.slots.index))
        if (cellOf(h, a) === cell)
            return ruleComputing(h, a);
    return -1;
}
//# sourceMappingURL=negative-size.js.map