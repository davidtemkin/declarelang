// engine/stack-pass — SimpleLayout's arrangement (classes/simple-layout.ts, a built-in class): the
// run, over handles — no object per child. Written here where the kernel's stack does not reach (a
// run whose children flex or shrink, or that aligns `stretch` or by baseline); answered as boxes for
// SimpleLayout's place() (stackBoxes), which a subclass's `super.place()` reaches.
//
// ALONG THE FLOW. A child that flexes (`flexes = true`, or a weight) shares the room left after the
// rest, by weight, within its min/max; a child that shrinks (`shrinks = true`) starts at its content
// size and, when the run does not fit, gives way in proportion to its size, down to its minimum.
// Every other child keeps its footprint (its box as its own transform makes it). Each child is placed
// at the run's position less its footprint's lead; a visible child advances the run by its share
// (or footprint) and the spacing.
//
// ACROSS IT, when aligned: the line is the widest visible child (center and end: at least the view's
// content room; stretch: the room when the view has a size of its own); each child sits at the line's
// start, middle (less its own center's shift) or end; `stretch` gives a child the line's size. Along
// a row, `baseline` sits each child's declared baseline on the deepest one (a child that declares
// none is said once, and sits at the start).
//
// THE REPORT. A run that sizes a child along its flow reports its length with nothing giving way —
// the view's content size along the flow (`contentWidth`/`contentHeight`), never the run as the room
// has just made it (that would make the view's size a function of itself).
//
// It runs as a rule of the view's (rules.ts addInternalRule): what it reads — the view's room, its
// settings, each child's size, visibility and weight — re-runs it, and it writes what moved.
import { touchCell, kernel, trackCell, isTracking, afterSettle, runEngineRule } from "../reactive.js";
import { labelOf } from "./facts.js";
import { readKids, runTurned } from "./extent.js";
import { ownSize, stated, setByState, setterRule, fromParentHeard, unset } from "./setter.js";
import { takeSlot, slotTaken, releaseSlot, placeHeld, LAYOUT_OFF } from "./place-pass.js";
import { runAxisOf, roomAcross } from "./layout.js";
import { tmplOf, parentOf, kids, ownCell, disownCell, paintsElsewhere, alive, forgetIn, forgetAt } from "./store.js";
import { read, write, value } from "./values.js";
import { addInternalRule, ruleComputing, nameRule } from "./rules.js";
import { footprintOf, contentBox } from "../classes/view.js";
import { noBaselineMessage } from "../errors.js";
import { shown } from "./host.js";
/** What a pass reported, per view: its run's length along the flow (absent: it sized no child). */
const REPORT = [];
/** The cell a reader of a view's content size subscribes to: written when its report changes. */
const CONTENT_CELL = [];
export function contentCell(h) {
    let c = CONTENT_CELL[h];
    if (c === undefined || c < 0)
        CONTENT_CELL[h] = c = ownCell(kernel().addCell(0, false), h);
    return c;
}
/** The run length `h`'s pass reported along `size` (tracked), null — it has none (its arrangement is
 *  chosen by the size it is given: a ResponsiveLayout's) — or undefined: nothing reported. */
export function reportedLength(h, size) {
    if (isTracking())
        trackCell(contentCell(h));
    return REPORT[h]?.[size];
}
const weight = (c) => { const f = read(c, "flexes"); return f === true ? 1 : typeof f === "number" && f > 0 ? f : 0; };
const shrinking = (c) => weight(c) === 0 && read(c, "shrinks") === true;
const flexing = (c) => weight(c) > 0 || shrinking(c);
/** Arrange `h`'s children by the SimpleLayout member `m`, as a rule of `h`'s. */
export function bindStackPass(h, m) {
    // (named as main names its arrangement: `View's SimpleLayout[y]`)
    const id = addInternalRule(h, () => pass(h, m), false);
    nameRule(id, () => alive(m) ? `${tmplOf[h].cls.name}'s ${tmplOf[m].cls.name}[${value(m, "axis") === "x" ? "x" : "y"}]` : `${tmplOf[h]?.cls.name ?? "View"}'s layout`);
    runEngineRule(id);
}
/** The run's boxes, computed (tracked: whatever it reads runs the pass again), not written. */
function arrange(h, m) {
    const axis = read(m, "axis") === "x" ? "x" : "y", cross = axis === "x" ? "y" : "x";
    const size = axis === "x" ? "width" : "height", crossSize = axis === "x" ? "height" : "width";
    const minKey = axis === "x" ? "minWidth" : "minHeight", maxKey = axis === "x" ? "maxWidth" : "maxHeight";
    const spacing = Number(read(m, "spacing")) || 0;
    const al = String(read(m, "align") ?? "none");
    // (the child list read tracked: a list's rows arriving lay the run again)
    const laid = readKids(h).filter((k) => tmplOf[k]?.cls.family === "view" && read(k, "ignoreLayout") !== true && !paintsElsewhere(k));
    const visible = (c) => read(c, "visible") !== false;
    const clamp = (c, v) => {
        const hi = Number(read(c, maxKey)) || 0, lo = Number(read(c, minKey)) || 0;
        return Math.max(hi > 0 ? Math.min(v, hi) : v, lo);
    };
    const clampCross = (c, v) => {
        const hi = Number(read(c, crossSize === "width" ? "maxWidth" : "maxHeight")) || 0, lo = Number(read(c, crossSize === "width" ? "minWidth" : "minHeight")) || 0;
        return Math.max(hi > 0 ? Math.min(v, hi) : v, lo);
    };
    const contentOf = (c) => Number(read(c, axis === "x" ? "contentWidth" : "contentHeight")) || 0;
    // the sizes the run gives: flexing children their share, shrinking ones their content, given way
    const given = laid.map(() => 0);
    let flexN = 0, shrinkN = 0, visN = 0, fixed = 0;
    laid.forEach((c, i) => {
        if (!visible(c))
            return;
        visN++;
        if (weight(c) > 0) {
            flexN++;
            given[i] = clamp(c, 0);
        }
        else if (shrinking(c)) {
            shrinkN++;
            given[i] = clamp(c, contentOf(c));
        }
        else
            fixed += footprintOf(c)[size];
    });
    // the run's length with nothing giving way: what the view holds along the flow
    let runLength = 0;
    if (flexN + shrinkN > 0) {
        let at = 0;
        laid.forEach((c, i) => {
            if (!visible(c))
                return;
            const n = flexing(c) ? given[i] : footprintOf(c)[size];
            runLength = Math.max(runLength, at + n);
            at += n + spacing;
        });
        fixed += spacing * Math.max(0, visN - 1);
        // the room: a run that flexes divides the view's own; one that only shrinks needs a view with a
        // size of its own (on a view sized from these children there is no shortage)
        // (a size of its own: written, or given by its own parent's run — a shrinking title of shrinking
        // parts gives its parts the room it was given)
        const own = flexN > 0 || stated(h, size) || slotTaken(h, size) ? Math.max(0, contentBox(h, size)) : 0;
        const room = flexN === 0 && own <= 0 ? Infinity : own;
        let used = fixed;
        for (const g of given)
            used += g;
        const held = laid.map(() => false);
        if (used > room) {
            // proportional to each size, down to the minimum: one that would go below it holds there
            let over = used - room;
            for (let round = 0; round <= laid.length; round++) {
                let basis = 0;
                laid.forEach((c, i) => { if (visible(c) && shrinking(c) && !held[i])
                    basis += given[i]; });
                if (basis <= 0)
                    break;
                let again = false;
                laid.forEach((c, i) => {
                    if (!visible(c) || !shrinking(c) || held[i])
                        return;
                    const lo = Number(read(c, minKey)) || 0;
                    if (given[i] - over * given[i] / basis < lo) {
                        over -= given[i] - lo;
                        given[i] = lo;
                        held[i] = true;
                        again = true;
                    }
                });
                if (!again) {
                    laid.forEach((c, i) => { if (visible(c) && shrinking(c) && !held[i])
                        given[i] -= over * given[i] / basis; });
                    break;
                }
            }
        }
        else if (flexN > 0) {
            // by weight, within each range: a share outside its range holds at the bound, the rest share again
            let free = room - fixed;
            laid.forEach((c, i) => { if (visible(c) && shrinking(c))
                free -= given[i]; });
            for (let round = 0; round <= laid.length; round++) {
                let total = 0;
                laid.forEach((c, i) => { if (visible(c) && weight(c) > 0 && !held[i])
                    total += weight(c); });
                if (total <= 0)
                    break;
                const each = Math.max(0, free) / total;
                let off = 0;
                laid.forEach((c, i) => { if (!visible(c) || weight(c) === 0 || held[i])
                    return; const want = each * weight(c); given[i] = clamp(c, want); off += given[i] - want; });
                if (Math.abs(off) < 0.001)
                    break;
                laid.forEach((c, i) => {
                    if (!visible(c) || weight(c) === 0 || held[i])
                        return;
                    const want = each * weight(c);
                    if ((off > 0 && given[i] > want) || (off < 0 && given[i] < want)) {
                        held[i] = true;
                        free -= given[i];
                    }
                });
            }
        }
    }
    // the line across the flow, when aligned
    let line = 0, lineBase = 0, band = 0, lineLength;
    const baselineOf = (c) => { const b = read(c, "baseline"); return typeof b === "number" ? b : undefined; };
    if (al === "baseline") {
        if (axis !== "x")
            refuseStackBaseline(h, m);
        else
            for (const c of laid) {
                const b = visible(c) ? baselineOf(c) : undefined;
                if (b !== undefined)
                    lineBase = Math.max(lineBase, b);
            }
    }
    else if (al !== "none") {
        // (a size of its own: set, or computed by a rule of its own — the App's, from its host — not
        // taken from its children)
        // (…or one its own parent's layout gives it — a flexing row in a column)
        // (…and one not measured from these very children — a rule whose taken branch reads them: aligning
        // within that would be a cycle, so the line is the widest child's; the layout asks the rule's last
        // reads, so the answer turns with its branch)
        const byKids = tmplOf[m]?.cls.methods.sizedByChildren?.(m, crossSize) === true;
        // (centered or ended, only their places are found in it: layout.ts roomAcross)
        const own = al === "center" || al === "end" ? roomAcross(h, crossSize) : ownSize(h, crossSize) && !byKids;
        const banded = al === "stretch" && own;
        // (a child this run stretches counts at its natural size — what it holds — not the size the run
        // gave it last time: the line would otherwise hold at whatever it first was)
        const natural = (c) => {
            if (al !== "stretch" || stated(c, crossSize))
                return footprintOf(c)[crossSize];
            return clampCross(c, Number(read(c, crossSize === "width" ? "contentWidth" : "contentHeight")) || 0);
        };
        // (measured from these children, the view leaves out one sized from it — setter.ts — and so does the
        // line: counted, the line would grow the view, and the view the line)
        const from = own ? [] : laid.filter((c) => visible(c) && !slotTaken(c, crossSize) && fromParentHeard(c, crossSize));
        for (const c of laid)
            if (visible(c) && !banded && !from.includes(c))
                line = Math.max(line, natural(c));
        if (al === "center" || al === "end")
            line = Math.max(line, own ? Math.max(0, contentBox(h, crossSize)) : 0);
        else if (banded)
            line = Math.max(0, contentBox(h, crossSize));
        band = line;
        // (measured by a formula of its own over what it holds — `Math.max(200, this.contentWidth)` — the
        // view may be wider than its line: the line is what it holds, said below, and the children line up
        // with the one sized from the view as well)
        if (from.length > 0 && setterRule(h, crossSize) >= 0) {
            lineLength = line;
            for (const c of from)
                band = Math.max(band, natural(c));
        }
    }
    // each child's box: its place along the flow (less its footprint's lead), the size the run gives
    // it, and across the flow its place and (stretch) its size
    const boxes = [];
    let pos = 0;
    // (a reversed run keeps each child's place, size and lead to mirror them after: only then)
    const reversed = read(m, "reversed") === true;
    const starts = reversed ? [] : null, lens = [], leads = [];
    laid.forEach((c, i) => {
        const t = tmplOf[c];
        const flex = visible(c) && flexing(c);
        // a flexing child's flow size is the run's: its footprint is never read (it would read what the
        // pass writes) — lead 0, its raw cross size
        const f = flex ? { x: 0, y: 0, width: Number(read(c, "width")) || 0, height: Number(read(c, "height")) || 0 } : footprintOf(c);
        const lead = flex ? 0 : (axis === "x" ? f.x : f.y);
        // (hidden, a flexing or shrinking child takes no room and is its own size again — KNOWN GAP: main
        // keeps the run's claim on it, refusing a script's write; claiming it here broke a Menu's focus
        // return (accessibility-browser), engine.md)
        const b = { at: pos - lead, ...(flex ? { size: given[i] } : {}) };
        if (al !== "none" && !t.atSite.has(cross)) {
            const leadC = axis === "x" ? f.y : f.x, ext = f[crossSize];
            let off = 0;
            // (one sized from the view, left out of the line, may be longer than it: it starts where the line does)
            const to = ext > band && visible(c) ? ext : band;
            if (al === "center")
                off = (to - ext) / 2 - ((Number(read(c, axis === "x" ? "centerY" : "centerX")) || 0) - (Number(read(c, crossSize)) || 0) / 2);
            else if (al === "end")
                off = to - ext;
            else if (al === "baseline") {
                const bl = axis === "x" ? baselineOf(c) : undefined;
                if (bl !== undefined)
                    off = lineBase - bl;
                else if (axis === "x" && visible(c))
                    refuseBaseline(m, c);
            }
            b.across = off - (al === "baseline" ? 0 : leadC);
            if (al === "stretch")
                b.stretch = clampCross(c, band);
        }
        boxes.push(b);
        if (starts !== null) {
            starts.push(pos);
            lens.push(flex ? given[i] : f[size]);
            leads.push(lead);
        }
        if (visible(c))
            pos += (flex ? given[i] : f[size]) + spacing;
    });
    // REVERSED: the run from its far end — the first child at the end edge, the rest back toward the
    // start: each place mirrored within the view's own flow room, or (a view sized by these children)
    // within the run's length (the kernel's stack, kernel.c layout_run, mirrors the same way)
    if (starts !== null) {
        // (a size of its own — set, computed, or given by its parent's run — and not one measured from
        // these very children: decided as an alignment's band is, above)
        const byKids = tmplOf[m]?.cls.methods.sizedByChildren?.(m, size) === true;
        const own = ownSize(h, size) && !byKids;
        const extent = own ? Math.max(0, contentBox(h, size)) : Math.max(0, pos - (visN > 0 ? spacing : 0));
        boxes.forEach((b, i) => { b.at = extent - starts[i] - lens[i] - leads[i]; });
    }
    return { laid, boxes, axis, align: al, runLength: flexN + shrinkN > 0 ? runLength : undefined, lineLength };
}
/** SimpleLayout's place() (classes/simple-layout.ts): the run as a layout's boxes — one per laid
 *  child, by index — and the length its view holds when it sizes a child along the flow. What a
 *  subclass's `super.place()` answers, and what the place pass writes for it. */
export function stackBoxes(m) {
    const h = parentOf[m];
    if (h < 0)
        return [];
    const r = arrange(h, m);
    const fk = r.axis === "x" ? "w" : "h", ck = r.axis === "x" ? "h" : "w", cross = r.axis === "x" ? "y" : "x";
    const boxes = r.boxes.map((b) => {
        const box = { [r.axis]: b.at };
        if (b.size !== undefined)
            box[fk] = b.size;
        if (b.across !== undefined)
            box[cross] = b.across;
        if (b.stretch !== undefined)
            box.stretch = { [ck]: b.stretch };
        return box;
    });
    if (r.runLength === undefined && r.lineLength === undefined)
        return boxes;
    const out = { boxes };
    if (r.runLength !== undefined)
        out[r.axis === "x" ? "contentWidth" : "contentHeight"] = r.runLength;
    if (r.lineLength !== undefined)
        out[r.axis === "x" ? "contentHeight" : "contentWidth"] = r.lineLength;
    return out;
}
/** Each child the run has aligned across the flow, and its own cross place from before (null: a rule
 *  of its own computes it — given back by resuming the rule). */
const ALIGNED = new Map();
/** The axis each view's pass last ran along, and — once one has turned — each child's own place along the
 *  axis it runs along now, from when that was across the flow. */
const RAN = [];
const ALONG = new Map();
forgetIn(ALIGNED, ALONG);
forgetAt(RAN);
/** A child's own place on `slot` as its template has it: what a run that placed it gives back. */
function ownPlace(c, slot) {
    const t = tmplOf[c], i = t.slots.index[slot];
    return i !== undefined ? t.init[i] : (slot in t.consts ? t.consts[slot] : t.cls.attrs[slot]?.def ?? 0);
}
/** The run turned onto `axis`: the place it gave each child along the old one is the child's own again,
 *  or its alignment's (the pass gives back what ALIGNED holds, once it does not align). */
function turned(laid, axis, cross) {
    for (const c of laid) {
        const was = ALONG.has(c) ? ALONG.get(c) : slotTaken(c, cross) ? null : ownPlace(c, cross);
        ALONG.set(c, ALIGNED.has(c) ? ALIGNED.get(c) : ruleComputing(c, axis) >= 0 ? null : value(c, axis));
        if (tmplOf[c].atSite.has(cross))
            ALIGNED.delete(c);
        else
            ALIGNED.set(c, was);
    }
}
/** The kernel's stack aligned `h`'s children across the flow and is let go (an alignment or axis
 *  written at run time): each laid child's own cross place — its template's, the kernel never wrote
 *  over a use site's — is what the pass gives back when it no longer aligns. */
export function stackLetGo(h, cross) {
    for (const c of readKids(h)) {
        const t = tmplOf[c];
        if (t === undefined || t.cls.family !== "view" || ALIGNED.has(c) || t.atSite.has(cross) || ruleComputing(c, cross) >= 0)
            continue;
        ALIGNED.set(c, ownPlace(c, cross));
    }
}
/** A size the run no longer gives `c`: what it took the place of computes it again; one with nothing to
 *  compute it — a picture, an empty view never given a size — is its natural size, or its class's default,
 *  not the share it last had. A hidden one keeps its share: it flexes still. */
function giveBack(c, size) {
    if (releaseSlot(c, size) || value(c, "visible") === false || stated(c, size) || setterRule(c, size) >= 0 || kids[c].some((k) => k >= 0))
        return;
    write(c, size, unset(c, size));
}
/** The run, written: each child's place and the sizes the run gives, through the one ownership rule
 *  (place-pass.ts takeSlot / releaseSlot), and the length the view holds. */
function pass(h, m) {
    if (LAYOUT_OFF.has(h))
        return;
    const r = arrange(h, m);
    const axis = r.axis, cross = axis === "x" ? "y" : "x";
    const size = axis === "x" ? "width" : "height", crossSize = axis === "x" ? "height" : "width";
    const turning = RAN[h] !== axis && RAN[h] !== undefined;
    if (RAN[h] !== axis) {
        if (turning)
            turned(r.laid, axis, cross);
        RAN[h] = axis;
    }
    r.laid.forEach((c, i) => {
        const t = tmplOf[c], b = r.boxes[i];
        // (a place its class body computes is a default the run replaces: the rule gives way while the
        // run places it — main's class geometry yields)
        if (!t.atSite.has(axis) && !placeHeld(c, axis)) {
            if (ruleComputing(c, axis) >= 0)
                takeSlot(c, axis);
            write(c, axis, b.at);
        }
        if (b.size !== undefined) {
            if (takeSlot(c, size))
                write(c, size, b.size);
        }
        // (one that no longer flexes is its own size again: what the run took the place of computes it)
        else if (slotTaken(c, size))
            giveBack(c, size);
        // (a stretch gives way where the run stretches no longer, or a State states the size)
        if (slotTaken(c, crossSize) && (setByState(c, crossSize) || (r.align !== "stretch" && !t.written.has(crossSize))))
            giveBack(c, crossSize);
        if (b.across !== undefined && !placeHeld(c, cross)) {
            // (the place it had of its own before the run first aligned it: given back when the run no
            // longer aligns — `align` set to none — as the place pass gives back what it stops giving)
            if (!ALIGNED.has(c))
                ALIGNED.set(c, ruleComputing(c, cross) >= 0 ? null : value(c, cross));
            if (ruleComputing(c, cross) >= 0)
                takeSlot(c, cross);
            write(c, cross, b.across);
            if (b.stretch !== undefined && !stated(c, crossSize) && takeSlot(c, crossSize, "stretched"))
                write(c, crossSize, b.stretch);
        }
        else if (b.across === undefined && ALIGNED.has(c) && !placeHeld(c, cross)) {
            const own = ALIGNED.get(c);
            ALIGNED.delete(c);
            if (slotTaken(c, cross))
                releaseSlot(c, cross);
            else
                write(c, cross, own);
        }
    });
    // the report: the run's length along the flow, when it sized a child
    report(h, size, r.runLength);
    report(h, crossSize, r.lineLength);
    if (turning)
        runTurned(h);
}
const SAID = new Set();
const JUDGING = new Set();
function refuseBaseline(m, c) {
    // (a baseline is CLAIMED, never discovered — main's layout.ts: the child sits at the line's start
    // now, and is judged with the settle quiet: a flow claims its baseline as it renders, so a null
    // here may be a claim on its way. A number by then is its claim; a child not shown yet is judged
    // on a later ask; one shown that still holds none is refused, once.)
    const key = m + ":" + c;
    if (SAID.has(key) || JUDGING.has(key))
        return;
    JUDGING.add(key);
    afterSettle(() => {
        JUDGING.delete(key);
        if (!alive(c) || !alive(m) || typeof read(c, "baseline") === "number" || !shown(c))
            return;
        SAID.add(key);
        console.error("[Declare] " + noBaselineMessage(tmplOf[c].cls.name, tmplOf[m].cls.name));
    });
}
function refuseStackBaseline(h, m) {
    const key = m + ":stack";
    if (SAID.has(key))
        return;
    SAID.add(key);
    console.error(`[Declare] ${labelOf(h)}'s SimpleLayout cannot align by baseline along a column — baselines align a row`);
}
/** Does `h`'s parent's run size `h` along `size` as things stand (a child of a stack whose flow is that
 *  axis, flexing or shrinking now)? Its own measured size then stands aside. */
export function sizedByRun(h, size) {
    const t = tmplOf[h];
    // (a flex a State gives: its size from its content stays bound, and the run suspends it while the
    // flex holds — place-pass.ts takeSlot / releaseSlot)
    return (t.written.has("flexes") || t.written.has("shrinks")) && runAxisOf(h) === (size === "width" ? "x" : "y") && flexing(h);
}
/** Does the run size `h` along `size` for good — `flexes` (true, or a weight) or `shrinks` written as a literal, with
 *  no rule or State of its own to change it? A view that may stop flexing keeps its own measure,
 *  which the run suspends while it flexes (place-pass.ts takeSlot). */
export function sizedByRunForGood(h, size) {
    if (!sizedByRun(h, size))
        return false; // (a literal a script has since turned off)
    const t = tmplOf[h];
    const lit = (n) => t.written.has(n) && (t.values[n] === true || Number(t.values[n]) > 0) && !t.rules.some((r) => r.attr === n);
    if (!lit("flexes") && !lit("shrinks"))
        return false;
    return ![...t.children, ...t.members].some((c) => c.family === "state" && c.t.overrides.some((o) => o.attr === "flexes" || o.attr === "shrinks"));
}
/** A pass of `h`'s (a place() of a layout's own: place-pass.ts) reports its content length along
 *  `size` (undefined: none), waking the view's content size's readers when it moves. */
export function report(h, size, len) {
    const was = REPORT[h]?.[size];
    if (was === len)
        return;
    const r = (REPORT[h] ??= {});
    if (len === undefined)
        delete r[size];
    else
        r[size] = len;
    const c = CONTENT_CELL[h];
    if (c !== undefined && c >= 0)
        touchCell(c);
}
/** Forget `h`'s report (its discard). */
export function forgetReport(h) {
    REPORT[h] = undefined;
    const c = CONTENT_CELL[h];
    if (c !== undefined && c >= 0) {
        disownCell(c);
        kernel().freeCell(c);
        CONTENT_CELL[h] = -1;
    }
}
//# sourceMappingURL=stack-pass.js.map