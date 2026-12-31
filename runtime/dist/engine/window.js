// engine/window — a list that windows (`virtualize = true`; materialization.md): only the records
// near the viewport have rows, and the list still reads as one continuous column of every record.
// Main's virtualize.ts (Windowing) over handles; its rules, word for word:
//
// THE POLICY. `virtualize` is a literal or a body the list reads again (`virtualize = { … }`):
// engaging builds the window from the rows a full list had, disengaging hands its rows back to the
// full list (replicate.ts fullRows). Where the arrangement is not one a window can predict, the list
// FALLS BACK to full rows rather than change what it means: no scrolling ancestor to window
// against, or a parent laid out by anything but a vertical SimpleLayout (whose spacing joins the
// rows' extents; the layout itself stands aside while the window places the rows).
//
// THE LEDGER (window-ledger.ts). Every record has an extent: measured once its row has been built
// (remembered by record identity), estimated until then. A row's place is its ledger offset — the
// sum of the extents above it — so the column is exact wherever rows have been measured, and the
// estimate only decides how far away the rest of it is.
//
// ROWS STAY MOUNTED. A record's row, once built, stays where it is while it is within reach of the
// viewport (the viewport, one ahead in the direction of travel and half behind, then a viewport's
// keep either side), and scrolls with the page like any other view. Rows are built ahead of the
// viewport in the direction of travel, so they are measured before they are seen. A row that falls
// out of reach is PARKED (hidden, no index) and later re-pointed at an arriving record — a scrub
// jumps a screen at a time, so two screens of parked rows serve it — and the parked rows are let go
// once the list has been still for a second. A row the user has TOUCHED (a script wrote in it), or
// that holds the focus, is never parked. A hidden list builds nothing new: a list never shown has
// no rows, and one the user has seen keeps the rows it had, so it opens again at once.
//
// MEMBERSHIP. A record's `onInit` runs once per membership — when it joins the list — however often
// its row is built, parked or re-pointed; `onRetire` when it leaves the list, never when its row
// only leaves the window.
//
// KEEPING THE READER'S PLACE. A correction — a row measuring other than its estimate, a record
// arriving above — moves every row below it. When it lands above the reader, what is on screen
// must not move:
//   - at rest (no hand on the scroller), the scroll offset moves with it, in the same settle,
//     before anything is drawn;
//   - while the user scrolls, nothing writes the scroll offset — it would fight the hand, stop a
//     flick's momentum, pull a held thumb. The correction goes into one number instead, the
//     DEVIATION `dev`: every row sits at its ledger offset plus `dev`, so the rows above grow
//     upward, out of view, and the rows on screen stay put. When the scroll ends, `dev` returns to
//     zero and the offset moves by the same amount in one step: nothing on screen moves.
// A correction below the reader needs nothing: rows grow downward, away.
//
// A HELD THUMB keeps the scroll range frozen, so the pointer keeps meaning the same place, and its
// position maps onto the ledger so that the top of the track is the first record and the bottom is
// the last, exactly: each move of the thumb covers the remaining ledger distance in proportion to
// the remaining track.
//
// THE 2²⁴ CEILING. Browsers saturate layout near 2²⁵ px, silently. A ledger longer than EXTENT_CAP
// is published compressed: at rest, `dev` pairs the physical scroll offset with the ledger
// proportionally (the thumb reads the position in the whole list), and rows near the viewport stay
// inside the physical range. Rows keep their real size; only the range is scaled.
//
//   WINDOW[h]   a windowed list's window (one replicated slot per list windows)
import { tmplOf, parentOf, kids, alive, onForget, forgetIn, provideWindowRows } from "./store.js";
import { read, write, value } from "./values.js";
import { programSet } from "./setter.js";
import { addInternalRule, nameRule, noteLateRow, runningRule } from "./rules.js";
import { build, discard, membersOf, fireInitTree, retireTree } from "./build.js";
import { showRecord } from "./data.js";
import { armRow, rowTouched } from "./wrote.js";
import { listParts, setRows, setRowIndex, provideWindowedCount, childSlot, rowIndexOf, fullRows, recordOfRow, replicationName } from "./replicate.js";
import { report } from "./stack-pass.js";
import { RD, whenShown } from "./host.js";
import { objectOf, callListBody } from "./objects.js";
import { focusedHandle } from "./facts.js";
import { kernel, isTracking, trackCell, touchCell, afterSettle, untracked, runEngineRule, containRuleError } from "../reactive.js";
import { dropAxis, bindAxis } from "./extent.js";
import { provideWindowFacts } from "./list-facts.js";
import { slotTaken } from "./place-pass.js";
import { sizedByRun } from "./stack-pass.js";
import { provideWindowedTest, heldAtEnd, readsAtEnd, correctScroll, requestsOf } from "./scroll-anchor.js";
import { suspendLayout, resumeLayout } from "./layout.js";
import { platformTimeout, clearPlatformTimeout } from "../platform-time.js";
import { insetSides } from "../value.js";
import { DEFAULT_UNIT, POOL_SCREENS, POOL_QUIET, LOOKAHEAD_PER_PASS, JUMP_QUIET, HAS_FRAMES, EXTENT_CAP, extentScale, ExtentLedger } from "../window-ledger.js";
import { quietArrival } from "./exit.js";
/** New rows a pass of the first fill builds at least (at most as many as are mounted): see apply. */
const FIRST_FILL = 4;
const num = (h, a) => Number(read(h, a)) || 0;
const val = (h, a) => Number(value(h, a)) || 0;
const now = () => (typeof performance !== "undefined" ? performance.now() : 0);
class Win {
    h;
    slot;
    spec;
    parts;
    classroot;
    active = false;
    /** why the list replicates fully though it asks to window (the diagnostic), or null */
    fallback = null;
    inited = new Set();
    ledger = new ExtentLedger();
    ledgerIds = null;
    rows = new Map();
    pool = [];
    items = [];
    gap = 0;
    unit = 0;
    measured = false;
    dev = 0;
    hand = null;
    lastL = null;
    lastP = null;
    travel = 1;
    lead = 0;
    jumpedAt = -Infinity;
    jumping = false;
    anchor = null;
    anchorVis = 0;
    wrote = null;
    from = 0;
    to = 0;
    keepRows = 0;
    poolCap = 8;
    inViewFrom = 0;
    inViewTo = -1;
    inViewEdge = 0;
    limit = 0;
    reach = Infinity;
    bar = false;
    published = 0;
    atEnd = false;
    endBooked = false;
    endRuns = 0;
    lastViewH = 0;
    hidden = false;
    movedL = null;
    movedAt = 0;
    drainTimer = null;
    jumpTimer = null;
    framePending = false;
    unfilled = false;
    /** the first fill is behind it: the rows in view were all built once, from heights it measured */
    filled = false;
    fillPasses = 0;
    /** what the first guess would have built (the rows it took to be in view, as 24 px counted them, and
     *  the lookahead of its passes): once filled, the rows to there come in from the next frames, while
     *  the reader has not moved — the rows a first scroll meets, built before it as the guess built them */
    fillReach = -1;
    fillL = null;
    urgentRuns = 0;
    ariaCount = -1;
    leading = 0;
    trailing = { views: [], room: 0 };
    lastArr = null;
    /** its first pass is behind it (a row built after builds late: a throw in it is its own) */
    booted = false;
    /** the window writes the list's height (the program gives it none) */
    ownsHeight = false;
    lastLen = -1;
    /** wakes the pass when rows it built can be measured (and every other "run again") */
    measureCell;
    /** wakes the readers of the in-view range (firstVisibleRow / lastVisibleRow) */
    inViewCell = -1;
    /** wakes what asks whether the list windows (`virtualized`, the layout standing aside) */
    activeCell;
    constructor(h, slot, spec, parts, classroot) {
        this.h = h;
        this.slot = slot;
        this.spec = spec;
        this.parts = parts;
        this.classroot = classroot;
        this.measureCell = kernel().addCell(0, false);
        this.activeCell = activeCellOf(h);
    }
    again() { touchCell(this.measureCell); }
    idOf(rec) { return this.parts.keyOf(rec); }
}
const WINDOW = [];
onForget((h) => {
    const w = WINDOW[h];
    if (w === undefined)
        return;
    WINDOW[h] = undefined;
    if (w.drainTimer !== null)
        clearPlatformTimeout(w.drainTimer);
    if (w.jumpTimer !== null)
        clearTimeout(w.jumpTimer);
    const K = kernel();
    K.freeCell(w.measureCell);
    if (w.inViewCell >= 0)
        K.freeCell(w.inViewCell);
});
/** Each list's ACTIVE cell — touched as its window engages and disengages; made by the first to ask
 *  (a rule reading `virtualized` before the list's window has started tracks it too). */
const ACTIVE = [];
onForget((h) => { const c = ACTIVE[h]; if (c !== undefined && c >= 0) {
    ACTIVE[h] = -1;
    kernel().freeCell(c);
} });
function activeCellOf(h) {
    let c = ACTIVE[h];
    if (c === undefined || c < 0)
        ACTIVE[h] = c = kernel().addCell(0, false);
    return c;
}
/** Does `h`'s window place its list now? Tracked (undefined: no window of `h`'s has started — a
 *  reader then hears it start). */
function activeOf(h) {
    const w = WINDOW[h];
    if (w !== undefined) {
        if (isTracking())
            trackCell(w.activeCell);
        return w.active;
    }
    if (isTracking() && tmplOf[h].children.some((c) => c.rows !== undefined && c.rows.virtualize !== false))
        trackCell(activeCellOf(h));
    return undefined;
}
/** Start `h`'s list in child slot `i`, which asks to window. */
export function startWindow(h, i, spec, classroot) {
    const parts = listParts(h, spec, classroot);
    const w = new Win(h, i, spec, parts, classroot);
    WINDOW[h] = w;
    // (a literal `virtualize = true` binds no layout at build; one that asks by a body does, and it
    // stands aside when the window engages)
    if (spec.rows.virtualize !== true)
        LAYOUT_BOUND.add(h);
    const id = addInternalRule(h, () => decide(w), false);
    nameRule(id, () => replicationName(h, spec));
    runEngineRule(id);
}
/** The live policy: a literal, or the body read again (tracked: its answer changing re-decides). */
function wants(w) {
    const v = w.spec.rows.virtualize;
    if (typeof v === "boolean")
        return v;
    // (written on the row's element, where `parent` is the view that holds the list and `classroot` the
    // scope it is written in; there is no row yet to be `this`: the list's view stands for it)
    try {
        return !!callListBody(v.fn, w.h, w.classroot);
    }
    catch (e) {
        containRuleError(runningRule(), e);
        return false;
    }
}
/** The nearest view that scrolls vertically, from the list itself up (tracked), or -1. */
function scrollerOf(h) {
    for (let x = h; x >= 0; x = parentOf[x]) {
        const ax = read(x, "scrolls");
        if (ax === "y" || ax === "both")
            return x;
    }
    return -1;
}
/** The list's layout member, or -1. */
function layoutOf(h) {
    for (const m of membersOf(h))
        if (tmplOf[m]?.cls.family === "layout")
            return m;
    return -1;
}
function isSimpleLayout(m) {
    for (let c = tmplOf[m].cls; c !== undefined && c !== null; c = c.base)
        if (c.name === "SimpleLayout")
            return true;
    return false;
}
/** Lists whose layout is bound (a literal `virtualize = true` binds none at build: a fallback, or
 *  the window disengaging, binds it). */
const LAYOUT_BOUND = new Set();
forgetIn(LAYOUT_BOUND);
const UNPREDICTABLE = "the block's parent runs a layout windowing cannot predict (a vertical SimpleLayout composes; others fall back) — set virtualize = false or drop the layout";
/** THE LIST'S RULE: window it, or give it every row. */
function decide(w) {
    const h = w.h;
    const records = w.parts.records();
    let reason = null;
    let sc = -1, gap = 0;
    if (wants(w)) {
        sc = scrollerOf(h);
        const m = layoutOf(h);
        if (sc < 0)
            reason = "no scrolling ancestor (scrolls = y) to window against";
        else if (m >= 0) {
            // a VERTICAL stack composes (its spacing joins the extents); any other arrangement falls back
            if (!isSimpleLayout(m) || read(m, "axis") !== "y" || read(m, "reversed") === true)
                reason = UNPREDICTABLE;
            else
                gap = Number(read(m, "spacing")) || 0;
        }
    }
    else
        reason = "";
    if (reason !== null) {
        w.fallback = reason === "" ? null : reason;
        untracked(() => {
            if (w.active)
                release(w);
            else if (!LAYOUT_BOUND.has(h)) {
                LAYOUT_BOUND.add(h);
                resumeLayout(h);
            }
        });
        fullRows(h, w.slot, w.spec, w.parts, w.inited);
        return;
    }
    w.fallback = null;
    if (!w.active)
        untracked(() => engage(w));
    pass(w, records, sc, gap);
}
/** Engaging: the rows a full list had become mounted rows, and the layout stands aside. */
function engage(w) {
    const h = w.h;
    w.active = true;
    touchCell(w.activeCell);
    if (LAYOUT_BOUND.has(h))
        suspendLayout(h);
    const was = childSlot(h, w.slot);
    if (Array.isArray(was))
        for (const r of was) {
            if (!alive(r))
                continue;
            const id = w.idOf(recordOfRow(r));
            w.rows.set(id, { view: r, index: rowIndexOf(r), aria: -1 });
            w.inited.add(id);
            armRow(r);
        }
}
/** Disengaging: the parked rows go, the mounted rows return to the full list (in their records'
 *  order), the list's extent is its own again, and its layout arranges it once more. */
function release(w) {
    const h = w.h;
    for (const v of w.pool.splice(0))
        if (alive(v))
            discard(v, false, true);
    const sorted = [...w.rows.values()].sort((a, b) => a.index - b.index).map((r) => r.view);
    for (const v of sorted)
        RD?.setRowIndex?.(v, null);
    if (w.ariaCount >= 0) {
        w.ariaCount = -1;
        RD?.setRowCount?.(h, null);
    }
    w.rows.clear();
    w.dev = 0;
    w.hand = null;
    w.active = false;
    w.published = 0;
    report(h, "height", undefined);
    // its height its children's again
    if (w.ownsHeight) {
        w.ownsHeight = false;
        bindAxis(h, "height");
    }
    setRows(h, w.slot, sorted, []);
    LAYOUT_BOUND.add(h);
    resumeLayout(h);
    touchCell(w.activeCell);
}
// ── the pass ─────────────────────────────────────────────────────────────────────────────────
/** A view's top padding (where its children's coordinates start). */
function padTop(h) {
    const p = read(h, "padding");
    return p == null || p === 0 ? 0 : insetSides(p)[0];
}
/** Where the rows' own coordinates start in the scroller's content: the list's top padding, and
 *  each box's place up the chain. */
function offsetTo(w, sc) {
    let off = padTop(w.h);
    for (let v = w.h; v >= 0 && v !== sc; v = parentOf[v])
        off += num(v, "y") + (parentOf[v] >= 0 ? padTop(parentOf[v]) : 0);
    return off;
}
/** The room below the last row: what follows the rows in the list, then its bottom padding. */
function rowsTrail(w) {
    return w.trailing.room + Math.max(0, val(w.h, "$insetY") - untracked(() => padTop(w.h)));
}
/** The views of the list's own around its rows: before them (they stack down from its top, and the
 *  rows start below them) and after them (placed after the last row; their room joins the extent).
 *  Tracked: their sizes and visibility. */
function siblings(w) {
    const before = [], after = [];
    const h = w.h;
    for (let j = 0, n = tmplOf[h].children.length; j < n; j++) {
        if (j === w.slot)
            continue;
        const c = childSlot(h, j);
        const list = Array.isArray(c) ? c : typeof c === "number" ? [c] : [];
        for (const x of list) {
            if (!alive(x) || tmplOf[x].cls.family !== "view" || read(x, "visible") === false || read(x, "ignoreLayout") === true)
                continue;
            read(x, "height");
            (j < w.slot ? before : after).push(x);
        }
    }
    return { before, after };
}
function leadingOf(w, before) {
    let y = 0;
    for (const x of before)
        y += val(x, "height") + w.gap;
    return y;
}
function span(w) { return w.items.length > 0 ? w.ledger.total() - w.gap : 0; }
function shownChain(h) {
    for (let x = h; x >= 0; x = parentOf[x])
        if (read(x, "visible") === false)
            return false;
    return true;
}
/** Move the rows by `d` without moving them on screen. */
function absorb(w, d, sc) {
    if (d === 0)
        return;
    // an end pane at its end is placed by its anchor — unless the hand has just taken it away from the end
    const y = val(sc, "scrollY");
    if (heldAtEnd(sc) && (value(sc, "userScrolling") !== true || y >= val(sc, "contentHeight") - val(sc, "height") - 4))
        return;
    if (value(sc, "userScrolling") === true) {
        w.dev -= d;
        if (w.hand !== null)
            w.hand.l += d;
    }
    else
        correctScroll(sc, Math.max(0, Math.round(y + d))); // whole pixels: an engine that truncates a fraction would bias every correction one way
}
function pass(w, arr, sc, gap) {
    const h = w.h;
    trackCell(w.measureCell);
    w.gap = gap;
    w.items = arr;
    const n = arr.length;
    let dataChanged = arr !== w.lastArr || n !== w.lastLen;
    w.lastArr = arr;
    w.lastLen = n;
    let y = num(sc, "scrollY");
    const viewH = num(sc, "height");
    const offset = offsetTo(w, sc);
    num(sc, "contentHeight");
    // a mounted row changing height re-runs the pass, so the rows below follow it
    for (const r of w.rows.values())
        if (alive(r.view))
            read(r.view, "height");
    const scrolling = read(sc, "userScrolling") === true;
    w.bar = scrolling && RD?.scrollbarHeld?.(sc) === true;
    const probe = w.rows.values().next().value?.view;
    const ph = probe !== undefined && alive(probe) ? val(probe, "height") + gap : 0;
    if (ph > gap)
        w.measured = true;
    w.unit = ph > gap ? ph : w.unit > 0 ? w.unit : DEFAULT_UNIT + gap;
    // hidden — the list, or anything it sits in: it builds nothing new and keeps its place and rows
    w.hidden = !shownChain(h);
    const sib = siblings(w);
    untracked(() => {
        // a record's identity rewritten in place keeps the array but not the membership
        if (!dataChanged)
            for (const [id, r] of w.rows)
                if (!Object.is(w.idOf(arr[r.index]), id)) {
                    dataChanged = true;
                    break;
                }
        // the membership pruned: a record that left is a new member if it comes back
        if (dataChanged && w.inited.size > 0) {
            const ids = new Set(arr.map((v) => w.idOf(v)));
            for (const id of w.inited)
                if (!ids.has(id))
                    w.inited.delete(id);
        }
        if (dataChanged || w.ledgerIds === null || w.ledger.shouldRebaseline()) {
            const ids = dataChanged || w.ledgerIds === null ? arr.map((v) => w.idOf(v)) : w.ledgerIds;
            const was = w.anchor !== null && w.ledgerIds !== null ? w.ledger.offset(w.anchor.index) : null;
            if (dataChanged)
                reindex(w, ids);
            w.ledger.rebuild(ids, w.unit);
            w.ledgerIds = ids;
            // (only while the viewport's top is in the rows — and never for a pane at its very start, which
            // stays at its start as the materialized list's does: scroll-anchor.ts)
            if (was !== null && w.anchor !== null && w.anchor.index >= 0 && (w.lastL === null || w.lastL >= 0) && val(sc, "scrollY") > 0.5) {
                const before = val(sc, "scrollY");
                absorb(w, w.ledger.offset(w.anchor.index) - was, sc);
                y += val(sc, "scrollY") - before;
            }
        }
        w.leading = leadingOf(w, sib.before);
        w.trailing = { views: sib.after, room: sib.after.reduce((s, x) => s + w.gap + val(x, "height"), 0) };
        if (w.hidden) {
            w.from = w.to = 0;
            if (w.inViewTo !== -1 && w.inViewCell >= 0)
                touchCell(w.inViewCell);
            w.inViewFrom = 0;
            w.inViewTo = -1;
            if (dataChanged)
                for (const r of w.rows.values()) {
                    showRecord(r.view, arr[r.index]);
                    setRowIndex(r.view, r.index);
                }
            dropPool(w);
            placeAndPublish(w, sib.before);
            return;
        }
        apply(w, arr, sc, y, viewH, offset, scrolling, dataChanged, sib.before);
    });
}
/** The pass's untracked half: where the reader is, what to build, then building, placing, publishing. */
function apply(w, arr, sc, y, viewH, offset, scrolling, dataChanged, before) {
    const n = arr.length;
    const total = span(w);
    const ch = val(sc, "contentHeight");
    const lEnd = Math.max(0, total + rowsTrail(w) - viewH);
    const scale = extentScale(total, viewH);
    // an end pane whose reader is at its end is read there
    if (!scrolling && readsAtEnd(sc))
        y = offset + w.leading + w.dev + lEnd;
    const pRel = y - offset - w.leading; // how far the scroller is into the rows
    if (w.bar) {
        // the thumb's mapping: the rest of the ledger in proportion to the rest of the track
        const pLo = -(offset + w.leading);
        const pMax = Math.max(0, ch - viewH - offset - w.leading);
        const hd = w.hand ??= { p: pRel, l: pRel - w.dev, lEnd, pLo };
        if (pRel < hd.p)
            hd.l = hd.p > pLo ? pLo + (hd.l - pLo) * ((pRel - pLo) / (hd.p - pLo)) : pLo;
        else if (pRel > hd.p)
            hd.l = pMax > hd.p ? hd.l + (lEnd - hd.l) * Math.min(1, (pRel - hd.p) / (pMax - hd.p)) : lEnd;
        hd.p = pRel;
        if (pRel >= pMax - 0.5)
            hd.l = lEnd;
        else if (pRel <= pLo + 0.5)
            hd.l = pLo;
        hd.l = Math.min(lEnd, Math.max(pLo, hd.l));
        hd.lEnd = lEnd;
        hd.pLo = pLo;
        w.dev = pRel - hd.l;
    }
    else if (w.hand !== null) {
        // let go at an end: the end, exactly — of the ledger as it is now
        const hd = w.hand;
        w.hand = null;
        if (hd.l >= hd.lEnd - 0.5)
            w.dev = pRel - lEnd;
        else if (hd.l <= hd.pLo + 0.5)
            w.dev = pRel - hd.pLo;
    }
    else if (scale !== 1 && w.lastP !== null && Math.abs(pRel - w.lastP) > viewH) {
        // compressed, a jump lands where the thumb says, in proportion
        w.dev = pRel - Math.min(lEnd, Math.max(0, pRel) * scale);
    }
    if (!scrolling && scale !== 1 && y >= ch - viewH - 1) {
        w.dev = pRel - lEnd;
    }
    else if (!scrolling) {
        // at rest: the deviation settles into the scroll offset in one step
        const l = pRel - w.dev;
        const settled = scale === 1 ? 0 : l / scale - l;
        if (Math.abs(settled - w.dev) >= 0.5) {
            const want = Math.max(0, y + settled - w.dev);
            y = Math.round(want);
            correctScroll(sc, y);
            w.dev = settled + (y - want);
        }
    }
    w.lastP = y - offset - w.leading;
    const l = w.lastP - w.dev; // the viewport's top, in ledger coordinates
    if (w.lastL !== null && l !== w.lastL)
        w.travel = l < w.lastL ? -1 : 1;
    const t = now();
    if (w.lastL !== null && Math.abs(l - w.lastL) > viewH)
        w.jumpedAt = t;
    if (w.lastL !== null && l !== w.lastL) {
        const step = Math.abs(l - w.lastL);
        w.lead = step <= viewH ? Math.min(1.5 * viewH, 2 * step) : 0;
    }
    w.jumping = HAS_FRAMES && t - w.jumpedAt < JUMP_QUIET;
    w.lastL = l;
    const L = w.ledger;
    // (a row with less than half a pixel in view, the browser's offset being whole pixels, is not in view)
    const first = L.indexAt(Math.max(0, l + 0.5));
    let from = L.indexAt(Math.max(0, l - viewH * (w.travel < 0 ? 1 : 0.5)));
    let to = Math.min(n, L.indexAt(Math.max(0, l + viewH * (w.travel > 0 ? 2 : 1.5))) + 1);
    w.limit = n;
    w.reach = Infinity;
    if (w.bar) {
        const reach = w.reach = ch - offset - w.leading - rowsTrail(w) - w.dev;
        const k = L.indexAt(Math.max(0, reach));
        w.limit = L.offset(k + 1) <= reach + 0.5 ? k + 1 : k;
        to = Math.min(to, w.limit);
    }
    from = Math.min(from, to);
    w.from = from;
    w.to = to;
    const wasFrom = w.inViewFrom, wasTo = w.inViewTo;
    w.inViewFrom = n === 0 ? 0 : Math.min(first, n - 1);
    w.inViewTo = n === 0 ? -1 : Math.min(L.indexAt(Math.max(0, l + viewH - 0.5)), n - 1);
    const edgeMoved = w.inViewEdge !== l + viewH;
    w.inViewEdge = l + viewH;
    if ((w.inViewFrom !== wasFrom || w.inViewTo !== wasTo || edgeMoved) && w.inViewCell >= 0)
        touchCell(w.inViewCell);
    w.keepRows = Math.ceil(viewH / Math.max(1, L.est));
    w.poolCap = Math.max(8, Math.ceil((POOL_SCREENS * viewH) / Math.max(1, L.est)));
    if (l !== w.movedL) {
        w.movedL = l;
        w.movedAt = t;
    }
    // the reader's member: the first row wholly in view, and the first record whenever it is in view
    // (the reader's own correction landing is not the reader moving)
    const own = !dataChanged && w.anchor !== null && w.wrote !== null && Math.abs(y - w.wrote) < 1;
    if (!own) {
        const whole = L.offset(first) < l - 0.5 ? first + 1 : first;
        const at = n === 0 ? -1 : first <= 0 ? 0 : Math.min(n - 1, whole);
        w.anchor = at >= 0 ? { id: w.idOf(arr[at]), index: at } : null;
        if (w.anchor !== null)
            w.anchorVis = L.offset(w.anchor.index) - l;
        w.wrote = null;
    }
    // the end: a reader at the end with the last record in view stays at the end, exactly
    const endGap = L.offset(n) - w.gap - (l + viewH);
    const steady = viewH === w.lastViewH && y >= ch - viewH - 2 && endGap <= 2;
    const grew = w.lastViewH > 0 && viewH > w.lastViewH && endGap <= 2;
    w.atEnd = n > 0 && first > 0 && !scrolling && (steady || grew);
    w.lastViewH = viewH;
    // what this pass builds: every row in view (and a row or two past its edges), then a few more of
    // the range, nearest the viewport first and ahead of travel first
    const want = [];
    const leadFrom = w.travel < 0 ? L.indexAt(Math.max(0, l - w.lead)) : w.inViewFrom;
    const leadTo = w.travel > 0 ? L.indexAt(Math.max(0, l + viewH + w.lead)) : w.inViewTo;
    const vFrom = Math.max(from, leadFrom - 2), vTo = Math.min(to, leadTo + 3);
    // THE FIRST FILL. Until a list has once had every row in view built, what is "in view" is a guess:
    // DEFAULT_UNIT before anything is measured, and a row's height just after it is built is often a
    // fraction of its own (what it holds arrives a settle later). Building the guess builds several
    // screens of tall rows that are parked or let go a pass later. So a pass of the first fill builds
    // no more new rows than are mounted (FIRST_FILL at least), nearest the reader first, and nothing
    // ahead: the passes that follow, in the same turn, measure what it built and size the next.
    w.unfilled = false;
    if (w.filled)
        for (let i = vFrom; i < vTo; i++)
            want.push(i);
    else {
        if (w.fillReach < 0 && n > 0) {
            w.fillReach = Math.min(to, vTo + 2 * LOOKAHEAD_PER_PASS);
            w.fillL = l;
        }
        let fresh = Math.max(FIRST_FILL, w.rows.size);
        for (let i = vFrom; i < vTo; i++) {
            if (!w.rows.has(w.idOf(arr[i])) && fresh-- <= 0) {
                w.unfilled = true;
                continue;
            }
            want.push(i);
        }
    }
    let budget = w.jumping || !w.filled ? 0 : LOOKAHEAD_PER_PASS;
    // (filled, and the reader where the fill left them: the range reaches as far as the first guess's
    // rows that the guess would have kept — no further than a screen of rows past the range, the band a
    // pass keeps (reconcile) — so the rows a scroll meets first are built before it, as the guess built
    // and kept them, and none the guess would have let go)
    // (the records changed: the first fill's rows are not this list's, and its reach goes with them)
    if (dataChanged)
        w.fillReach = -1;
    if (w.filled && w.fillReach >= 0) {
        if (w.fillL === l)
            w.to = to = Math.min(n, Math.max(to, Math.min(w.fillReach, to + w.keepRows)));
        else
            w.fillReach = -1;
    }
    for (let d = 0; vTo + d < to || vFrom - 1 - d >= from; d++) {
        for (const i of w.travel >= 0 ? [vTo + d, vFrom - 1 - d] : [vFrom - 1 - d, vTo + d]) {
            if (i < from || i >= to || w.rows.has(w.idOf(arr[i])))
                continue;
            if (budget-- > 0)
                want.push(i);
            else
                w.unfilled = true;
        }
    }
    reconcile(w, arr, sc, want, dataChanged, before);
}
/** A new membership: each mounted row's record finds its index; a row whose record left retires. */
function reindex(w, ids) {
    const found = new Map();
    const wanted = new Set([...w.rows.keys()]);
    if (w.anchor !== null)
        wanted.add(w.anchor.id);
    for (let i = 0; i < ids.length; i++)
        if (wanted.has(ids[i]) && !found.has(ids[i]))
            found.set(ids[i], i);
    if (w.anchor !== null) {
        const i = found.get(w.anchor.id);
        w.anchor = i === undefined ? null : { id: w.anchor.id, index: i };
    }
    for (const [id, r] of [...w.rows]) {
        const i = found.get(id);
        if (i !== undefined) {
            r.index = i;
            continue;
        }
        w.rows.delete(id);
        // its record left the list: its membership ends (onRetire), and the row is parked or let go
        retireTree(r.view);
        if (!alive(r.view))
            continue;
        if (w.pool.length < w.poolCap && !keptByUser(r.view))
            park(w, r.view);
        else
            discard(r.view, false, true);
    }
}
/** A row the user has touched, or that holds the focus: never parked, never let go. */
function keptByUser(row) {
    if (rowTouched(row))
        return true;
    for (let f = focusedHandle(); f >= 0; f = parentOf[f])
        if (f === row)
            return true;
    return false;
}
function park(w, v) {
    write(v, "visible", false);
    // a parked row presents no record: nothing asking rows for their place may find it there
    setRowIndex(v, -1);
    w.pool.push(v);
}
function unpark(w, t) {
    let i = w.pool.length - 1;
    while (i >= 0 && (!alive(w.pool[i]) || tmplOf[w.pool[i]] !== t))
        i--;
    if (i < 0)
        return undefined;
    const [v] = w.pool.splice(i, 1);
    write(v, "visible", true);
    return v;
}
function dropPool(w) {
    if (w.pool.length === 0)
        return;
    for (const v of w.pool.splice(0))
        if (alive(v))
            discard(v, false, true);
    setRows(w.h, w.slot, ordered(w), []);
}
/** Still for a second: let the parked rows go. */
function drainWhenStill(w) {
    if (w.pool.length === 0)
        return;
    const still = now() - w.movedAt;
    if (still >= POOL_QUIET) {
        dropPool(w);
        return;
    }
    if (w.drainTimer !== null)
        return;
    // (still this list's window, in this and the passes below: not one taken down, its handle given on)
    w.drainTimer = platformTimeout(() => { w.drainTimer = null; if (WINDOW[w.h] === w)
        w.again(); }, POOL_QUIET - still);
}
/** The mounted rows in their records' order, the parked rows after them. */
function ordered(w) {
    return [...[...w.rows.values()].sort((a, b) => a.index - b.index).map((r) => r.view), ...w.pool];
}
/** A row presenting a record it was not presenting takes its geometry outright: its springs arrive. */
function arriveSubtree(h) {
    for (const m of membersOf(h)) {
        if (tmplOf[m]?.cls.family === "view")
            continue;
        const o = objectOf(m);
        if (typeof o.arrive === "function")
            o.arrive();
    }
    for (const k of kids[h])
        if (k >= 0 && alive(k))
            arriveSubtree(k);
}
function reconcile(w, arr, sc, want, dataChanged, before) {
    const h = w.h, parts = w.parts;
    const pointed = new Set();
    // rows whose index moved (a data change) take their new place's record
    if (dataChanged)
        for (const r of w.rows.values()) {
            showRecord(r.view, arr[r.index]);
            if (rowIndexOf(r.view) !== r.index) {
                setRowIndex(r.view, r.index);
                pointed.add(r.view);
            }
        }
    // measure: each mounted row's extent, a correction above the reader absorbed
    let moved = false, above = 0;
    for (const [id, r] of w.rows) {
        if (pointed.has(r.view) || !alive(r.view)) {
            moved = true;
            continue;
        }
        const ht = val(r.view, "height") + w.gap;
        if (ht <= w.gap)
            continue;
        const estimated = !w.ledger.has(id);
        const d = w.ledger.measure(r.index, id, ht);
        if (d !== 0) {
            moved = true;
            if (w.anchor !== null && r.index < w.anchor.index)
                above += d;
            else if (!estimated)
                w.atEnd = false;
        }
    }
    if (above !== 0 && value(sc, "userScrolling") !== true && w.anchor !== null && !heldAtEnd(sc)) {
        // at rest, the member goes back to where the reader saw it — an absolute target
        const top = offsetTo(w, sc) + w.leading + w.ledger.offset(w.anchor.index) + w.dev;
        const target = Math.max(0, Math.round(top - w.anchorVis));
        if (Math.abs(target - val(sc, "scrollY")) >= 0.5) {
            w.wrote = target;
            correctScroll(sc, target);
        }
    }
    else
        absorb(w, above, sc);
    // out of reach: park (or, past the pool, let go) rows far from the build range — never a
    // touched or focused one — first, so the records arriving below can re-point them
    const cap = Math.max(200, 3 * (w.to - w.from));
    const lo = w.from - w.keepRows, hi = Math.min(w.limit, w.to + w.keepRows);
    const out = [...w.rows].filter(([, r]) => (r.index < lo || r.index >= hi) && !keptByUser(r.view));
    const over = w.rows.size - out.length - cap;
    if (over > 0) {
        const mid = (w.from + w.to) / 2;
        const rest = [...w.rows].filter(([, r]) => r.index >= lo && r.index < hi && (r.index < w.from || r.index >= w.to) && !keptByUser(r.view));
        rest.sort((a, b) => Math.abs(b[1].index - mid) - Math.abs(a[1].index - mid));
        out.push(...rest.slice(0, over));
    }
    let mutated = out.length > 0;
    for (const [id, r] of out) {
        w.rows.delete(id);
        if (w.pool.length < w.poolCap)
            park(w, r.view);
        else
            discard(r.view, false, true);
    }
    // build: every record wanted without a row gets one — a parked row of its class re-pointed, or a new one
    const made = [];
    const repointed = [];
    for (const i of want) {
        const rec = arr[i], id = w.idOf(rec);
        if (w.rows.has(id))
            continue;
        const t = parts.templateOf(rec);
        let v = unpark(w, t);
        if (v !== undefined) {
            showRecord(v, rec);
            setRowIndex(v, i);
            repointed.push({ view: v, id });
        }
        else {
            const quiet = w.inited.has(id);
            v = build(t, h, parts.scope, (x) => { quietArrival(x); showRecord(x, rec); setRowIndex(x, i); if (w.lastP !== null && w.booted)
                noteLateRow(x); }, quiet);
            made.push(v);
        }
        w.rows.set(id, { view: v, index: i, aria: -1 });
        pointed.add(v);
    }
    if (made.length > 0 || repointed.length > 0)
        mutated = true;
    for (const v of pointed)
        arriveSubtree(v);
    // place every mounted row, and publish the extent
    placeAndPublish(w, before, lo, hi);
    if (mutated || pointed.size > 0)
        setRows(h, w.slot, ordered(w), made);
    // a reader at the end stays exactly at the end as the rows there measure (a few corrections a frame)
    if (w.atEnd && !w.endBooked && w.endRuns < 4) {
        w.endBooked = true;
        const asked = requestsOf(sc);
        afterSettle(() => {
            w.endBooked = false;
            if (!alive(sc) || requestsOf(sc) !== asked || !w.atEnd || value(sc, "userScrolling") === true || heldAtEnd(sc))
                return;
            const end = Math.max(0, val(sc, "contentHeight") - val(sc, "height"));
            if (Math.abs(end - val(sc, "scrollY")) < 0.5)
                return;
            if (w.endRuns++ === 0)
                setTimeout(() => { w.endRuns = 0; }, 0);
            w.wrote = Math.round(end);
            correctScroll(sc, w.wrote);
        });
    }
    // assistive tech hears the logical place — written when it changes
    const aria = RD;
    if (w.ariaCount !== arr.length) {
        w.ariaCount = arr.length;
        aria?.setRowCount?.(h, arr.length);
    }
    for (const r of w.rows.values())
        if (r.aria !== r.index) {
            r.aria = r.index;
            aria?.setRowIndex?.(r.view, r.index + 1);
        }
    // membership: a re-pointed row arriving at a record whose membership has not heard `onInit`
    for (const r of repointed)
        if (!w.inited.has(r.id))
            fireInitTree(r.view);
    for (const v of made)
        armRow(v);
    for (const r of repointed)
        armRow(r.view);
    for (const i of want)
        w.inited.add(w.idOf(arr[i]));
    // the rest of the range: next frame — or, mid-scrub, once the jumps stop
    if (w.unfilled && w.jumping)
        afterJumps(w);
    else if (w.unfilled)
        nextFrame(w);
    drainWhenStill(w);
    if (!w.booted)
        afterSettle(() => { w.booted = true; });
    // (once filled, a pass that moved nothing and points nothing has nothing to do, as before the fill)
    if (w.filled && !moved && pointed.size === 0)
        return;
    let covered = true;
    for (let i = w.inViewFrom; i <= w.inViewTo && covered; i++)
        if (!w.rows.has(w.idOf(arr[i])))
            covered = false;
    // (the first fill ends at the first pass that finds every row in view built, builds none and finds
    // none it holds changing height — what they hold has arrived — or, rows that keep changing, after
    // as many passes as a turn runs at once)
    // …and then the rows ahead, which the fill builds none of, come in from the next frame, as a
    // scroll's lookahead does: built before the person scrolls, not by their first scroll
    if (!w.filled && arr.length > 0 && ((covered && !moved && made.length === 0 && repointed.length === 0) || ++w.fillPasses >= 8)) {
        w.filled = true;
        nextFrame(w);
    }
    if (!moved && pointed.size === 0)
        return;
    const urgent = w.ledger.offset(w.limit) > w.reach + 0.5 || dataChanged || !covered || made.length > 0 || repointed.length > 0;
    // a few passes per update at most: what is still converging continues on the next frame
    if (urgent && w.urgentRuns++ < 8) {
        if (w.urgentRuns === 1)
            afterSettle(() => { w.urgentRuns = 0; });
        afterSettle(() => { if (WINDOW[w.h] === w)
            w.again(); });
    }
    else
        nextFrame(w);
}
/** Every mounted row at its offset (a row kept out of reach stays inside the published range), the
 *  views before the rows stacked, those after them after the last row, and the extent. */
function placeAndPublish(w, before, lo = -Infinity, hi = Infinity) {
    const h = w.h;
    const extent = Math.min(EXTENT_CAP, w.leading + span(w) + w.trailing.room + w.dev);
    const range = w.bar && w.published > 0 ? w.published : extent;
    const base = w.leading + w.dev;
    let at = 0;
    for (const x of before) {
        if (!tmplOf[x].written.has("y"))
            write(x, "y", at);
        at += val(x, "height") + w.gap;
    }
    for (const r of w.rows.values()) {
        if (!alive(r.view) || tmplOf[r.view].written.has("y"))
            continue;
        let y = base + w.ledger.offset(r.index);
        if (r.index < lo || r.index >= hi)
            y = Math.min(Math.max(0, y), Math.max(0, range - val(r.view, "height")));
        write(r.view, "y", y);
    }
    let after = base + span(w);
    for (const v of w.trailing.views) {
        after += w.gap;
        if (!tmplOf[v].written.has("y"))
            write(v, "y", after);
        after += val(v, "height");
    }
    w.published = range;
    report(h, "height", range);
    // the list's height is the window's — unless the program gives it one (rows in a pane whose height
    // is its frame): then the range is the pane's scroll range alone
    if (!heightAuthored(h)) {
        if (!w.ownsHeight) {
            w.ownsHeight = true;
            dropAxis(h, "height");
        }
        write(h, "height", range + val(h, "$insetY"));
    }
    if (RD !== null && RD.has(h))
        RD.setContentExtent?.(h, val(h, "width"), range + val(h, "$insetY"));
}
/** Does the program give `h` its height (written, by a rule of its own, by script, or by its
 *  parent's layout)? */
function heightAuthored(h) {
    const t = tmplOf[h];
    return t.written.has("height") || t.rules.some((r) => r.attr === "height") || programSet(h, "height") || slotTaken(h, "height") || sizedByRun(h, "height");
}
function afterJumps(w) {
    if (w.jumpTimer !== null)
        clearTimeout(w.jumpTimer);
    w.jumpTimer = setTimeout(() => { w.jumpTimer = null; if (WINDOW[w.h] === w)
        w.again(); }, JUMP_QUIET);
}
function nextFrame(w) {
    if (w.framePending)
        return;
    // without frames (a headless host) there is nothing to spread over
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== "function") {
        afterSettle(() => { if (WINDOW[w.h] === w)
            w.again(); });
        return;
    }
    w.framePending = true;
    raf(() => { w.framePending = false; if (WINDOW[w.h] === w)
        w.again(); });
}
// a list shown after its window ran: its scroll range with the rest of it, and the count assistive
// tech hears; a row shown after it was built: its place in the whole list
whenShown((h) => {
    const aria = RD;
    const w = WINDOW[h];
    if (w !== undefined && w.active) {
        RD.setContentExtent?.(h, val(h, "width"), w.published + val(h, "$insetY"));
        if (w.ariaCount >= 0)
            aria.setRowCount?.(h, w.ariaCount);
    }
    const p = parentOf[h];
    const pw = p >= 0 ? WINDOW[p] : undefined;
    if (pw !== undefined && pw.active) {
        const i = rowIndexOf(h);
        if (i >= 0)
            aria.setRowIndex?.(h, i + 1);
    }
});
// a windowed list keeps its own reader's place: a scroll anchor passes its rows over
provideWindowedTest((h) => WINDOW[h]?.active === true);
// a windowed list holds every record, built or not (the semantic tree's row count: replicate.ts)
provideWindowedCount((h) => { const w = WINDOW[h]; return w !== undefined && w.active ? w.items.length : undefined; });
// ── what a program and its tools ask of a list ───────────────────────────────────────────────
/** The records in view, as the window last walked them (a row that only touches the bottom edge
 *  is built but not in view). Tracked. */
function inViewOf(h) {
    const w = WINDOW[h];
    if (w === undefined || !w.active)
        return undefined;
    if (isTracking()) {
        if (w.inViewCell < 0)
            w.inViewCell = kernel().addCell(0, false);
        trackCell(w.inViewCell);
        trackCell(w.activeCell);
    }
    if (w.inViewTo < w.inViewFrom)
        return [-1, -1];
    const last = w.inViewTo > w.inViewFrom && w.ledger.offset(w.inViewTo) >= w.inViewEdge - 0.5 ? w.inViewTo - 1 : w.inViewTo;
    return [w.inViewFrom, last];
}
/** The record at `index` of the list `h` windows, brought into view: its place and its extent are the
 *  ledger's, whether its row is built, kept far from the window, or not built at all; `inset` at the
 *  scroller's top is not room to show it in (a grid's pinned header). "nearest": a record in view
 *  whole is not moved to, one above lands at the top, one below at the bottom (one taller than the
 *  view, at the top); "start": at the top. False: `h` windows no list now. */
function revealAt(h, index, align, smooth, inset) {
    const w = WINDOW[h];
    if (w === undefined || !w.active)
        return false;
    if (!(index >= 0 && index < w.items.length))
        return true;
    const sc = untracked(() => scrollerOf(h));
    if (sc < 0)
        return true;
    const top = untracked(() => offsetTo(w, sc)) + w.leading + w.ledger.offset(index) + w.dev;
    const height = w.ledger.offset(index + 1) - w.ledger.offset(index) - w.gap;
    const y = val(sc, "scrollY"), viewH = val(sc, "height");
    let to = null;
    if (align === "start" || top - inset < y)
        to = top - inset;
    else if (top + height > y + viewH)
        to = Math.min(top - inset, top + height - viewH);
    if (to !== null)
        objectOf(sc).scrollTo(Math.max(0, to), smooth ? {} : undefined);
    return true;
}
provideWindowFacts({ active: activeOf, inView: inViewOf, items: (h) => { const w = WINDOW[h]; return w !== undefined && w.active ? w.items : undefined; }, reveal: revealAt });
provideWindowRows((h) => { const w = WINDOW[h]; return w !== undefined && w.active ? w.rows.size : -1; });
/** The lists `view` holds, in its children's order. */
export function blocksOf(view) {
    const h = view?.$h;
    if (typeof h !== "number" || !alive(h))
        return [];
    const out = [];
    tmplOf[h].children.forEach((c, i) => { if (c.rows !== undefined)
        out.push(blockOf(h, i, c)); });
    return out;
}
export function materializationInfo(view) {
    return blocksOf(view)[0]?.info() ?? null;
}
function blockOf(h, i, c) {
    const rowsNow = () => { const s = childSlot(h, i); return Array.isArray(s) ? s.filter((r) => alive(r)) : []; };
    const win = () => { const w = WINDOW[h]; return w !== undefined && w.slot === i ? w : undefined; };
    const identity = () => {
        if (c.rows.keyPath !== null)
            return "identityKey";
        const r = rowsNow()[0];
        const rec = r !== undefined ? untracked(() => recordOfRow(r)) : undefined;
        return rec !== null && typeof rec === "object" && "id" in rec ? "id" : "object";
    };
    return {
        logicalCount: () => { const w = win(); return w !== undefined && w.active ? w.items.length : rowsNow().length; },
        realized: () => {
            const w = win();
            if (w !== undefined && w.active)
                return [...w.rows.values()].sort((a, b) => a.index - b.index).map((r) => ({ view: objectOf(r.view), index: r.index }));
            return rowsNow().map((r, index) => ({ view: objectOf(r), index }));
        },
        navigateTo: (index) => {
            const w = win();
            if (w === undefined || !w.active) {
                const r = rowsNow()[index];
                if (r !== undefined)
                    objectOf(r).scrollIntoView?.("nearest");
                return;
            }
            const sc = untracked(() => scrollerOf(h));
            if (sc < 0)
                return;
            objectOf(sc).scrollTo(Math.max(0, untracked(() => offsetTo(w, sc)) + w.leading + w.ledger.offset(index) + w.dev));
        },
        info: () => {
            const w = win();
            const on = w !== undefined && w.active;
            let retained = 0;
            if (on)
                for (const r of w.rows.values())
                    if (r.index < w.from || r.index >= w.to)
                        retained++;
            return {
                windowed: on,
                logical: on ? w.items.length : rowsNow().length,
                materialized: on ? w.rows.size - retained : rowsNow().length,
                retained,
                unit: on ? w.unit : 0,
                extent: on ? (w.items.length > 0 ? (w.measured ? "measured" : "predicted") : null) : null,
                fallback: w?.fallback ?? null,
                identity: identity(),
            };
        },
    };
}
//# sourceMappingURL=window.js.map