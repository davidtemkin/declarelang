// engine/scroll-anchor — a scroller keeps the reader's place (`scrollAnchor`): main's scroll-anchor.ts
// over handles. The rule is main's, word for word:
//
// Content changes size while people read it: an image takes its real height, an entry grows,
// earlier rows load in above. Before anything changes, a scroller notes the view at the top edge of
// its visible area and how far below that edge it starts; when that view moves, the scroller moves
// its own offset by the same amount, inside the settle that moved it — before anything is drawn —
// so nothing on screen moves. That is `scrollAnchor = content` (the default):
//
//   - the view kept still is the deepest one crossing the top edge (in a long post, the paragraph
//     being read, not the post's top) — unless the edge runs through a container's empty room (its
//     padding), and then it is the view below, so the container grows upward, out of view;
//   - a pane at its very start (`scrollY` 0) stays at its start: a page still loading grows at its
//     top, and holding on to the text would scroll away from the top as it loaded;
//   - a windowed list keeps its own place (window.ts' reader's member, which also absorbs its
//     rows' estimate corrections), so its rows are not anchored here.
//
// `scrollAnchor = end` is for a pane read from the bottom — a terminal, a build's output: at the
// end, it stays at the end as content grows or shrinks; away from the end it keeps the reader's
// place as `content` does, and the top is just history there (no start exception). A pane opens at
// its end, and a request to go to the end (`scrollTo(Infinity)`) counts as being there while it
// travels.
//
// A request past the end of content that has not arrived yet — `scrollTo(2400)` while the rows are
// still loading — is held, as a browser holds a restored scroll position on a page still loading:
// the offset goes as far as the content lets it now, and follows the content as it grows until it
// gets there. The reader scrolling, or another request, lets it go.
//
// A correction is not a request: it is written straight to the surface, never queued behind the
// user's scroll, because the content under the reader really moved. Works on the program's own
// geometry, so every renderer keeps the same place.
import { kids, parentOf, tmplOf, alive, forgetIn } from "./store.js";
import { read, value, write, settledValue } from "./values.js";
import { addInternalRule } from "./rules.js";
import { objectOf } from "./objects.js";
import { RD } from "./host.js";
import { afterSettle, settleIfIdle, untracked } from "../reactive.js";
import { draggingView } from "../drag-autoscroll.js";
import { insetSides } from "../value.js";
const STATE = new Map();
forgetIn(STATE);
/** How long after a pane was sent to its end, or last followed it, the end may still move as rows are measured. */
const END_SETTLES = 250;
const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const nextFrame = (f) => { const raf = globalThis.requestAnimationFrame; if (typeof raf === "function")
    raf(f);
else
    setTimeout(f, 16); };
const END_SLOP = 4; // "at the end" within this many pixels
const num = (h, a) => Number(read(h, a)) || 0;
const isView = (h) => h >= 0 && alive(h) && tmplOf[h]?.cls.family === "view";
/** Where a view's position starts in its parent's box: the parent's top padding. */
function leadTop(h) {
    const p = parentOf[h];
    return p < 0 ? 0 : padTop(p);
}
/** A view's top padding: where its children's `y = 0` is. */
function padTop(p) {
    const pad = read(p, "padding");
    return pad == null || pad === 0 ? 0 : insetSides(pad)[0];
}
/** A view's top in `scroller`'s content coordinates — tracked reads of every y on the way up, so a
 *  rule over it wakes when any of them moves. */
function topIn(v, scroller) {
    let y = 0, n = v;
    while (n >= 0 && n !== scroller) {
        if (!alive(n))
            return null;
        y += num(n, "y") + leadTop(n);
        n = parentOf[n];
    }
    return n === scroller ? y : null;
}
/** Inside a windowed list — its window keeps that place. (The list may be the scroller itself.) */
let windowedHook = () => false;
export function provideWindowedTest(f) { windowedHook = f; }
function inWindowed(v, scroller) {
    for (let n = parentOf[v]; n >= 0; n = parentOf[n]) {
        if (windowedHook(n))
            return true;
        if (n === scroller)
            break;
    }
    return false;
}
/** The deepest view crossing the top edge `edge` (content coordinates), or the first one wholly
 *  below it. Untracked: picking is not a dependency. */
function pick(scroller, edge) {
    let best = -1;
    const dragged = draggingView();
    // (asked on every scroll event: the child lists walked in place, each parent's top padding read once)
    const shown = (c) => c >= 0 && isView(c) && settledValue(c, "visible") !== false;
    const hasShown = (p) => { for (const c of kids[p])
        if (shown(c))
            return true; return false; };
    const walk = (parent, base) => {
        const lead = padTop(parent);
        for (const c of kids[parent]) {
            if (!shown(c) || settledValue(c, "ignoreScroll") === true)
                continue;
            if (dragged !== null && objectOf(c) === dragged)
                continue; // the dragged view moves under the hand, never the anchor
            const top = base + (Number(settledValue(c, "y")) || 0) + lead;
            const bottom = top + (Number(settledValue(c, "height")) || 0);
            if (bottom <= edge)
                continue; // wholly above the edge
            // (one that says it is no place to keep: it moves of itself, over the content — the focus ring)
            if (settledValue(c, "scrollAnchor") === "none" && settledValue(c, "scrolls") === "none")
                continue;
            best = c;
            if (top >= edge)
                return true; // the first view below the edge: stop here
            if (walk(c, top))
                return true; // crossing: a smaller one inside is what is read
            // nothing inside reaches past the edge: a leaf across it is what is read; a container's edge
            // runs through its trailing room (padding, spacing), and what is read is the view below —
            // held still, the container grows upward, out of view, instead of pushing the screen down
            if (!hasShown(c))
                return true;
        }
        return false;
    };
    walk(scroller, 0);
    return best;
}
const atEndOf = (s) => num(s, "scrollY") >= num(s, "contentHeight") - num(s, "height") - END_SLOP;
/** Move the offset — the surface write, not a request (no queue, no glide). */
function correct(s, y, st) {
    const clamped = Math.max(0, y);
    if (Math.abs(clamped - (Number(value(s, "scrollY")) || 0)) < 0.5)
        return;
    st.corrected = clamped;
    write(s, "scrollY", clamped);
    putScrollY(s, clamped);
}
let putScrollY = () => { };
/** A correction from outside the anchor (a windowed list keeping its reader's place): the offset,
 *  written straight to the surface. */
export function correctScroll(s, y) {
    write(s, "scrollY", y);
    putScrollY(s, y);
}
/** How many times the program has asked `s` for a place: a correction booked before one, to keep the
 *  place it had, is not made after it. */
export const requestsOf = (s) => REQUESTS.get(s) ?? 0;
const REQUESTS = new Map();
forgetIn(REQUESTS);
/** How a correction reaches the surface (classes/view.ts: a pane not shown yet holds it). */
export function provideScrollPut(f) { putScrollY = f; }
/** Install the anchor on a scroller (idempotent). */
export function installScrollAnchor(s) {
    if (STATE.has(s))
        return;
    const st = { view: -1, top: 0, vis: 0, atEnd: false, wantEnd: false, wantY: null, opened: false, held: false, endY: null, gone: 0, corrected: null };
    STATE.set(s, st);
    const mode = () => String(read(s, "scrollAnchor") ?? "content");
    const repick = () => {
        if (!alive(s) || !STATE.has(s))
            return;
        untracked(() => {
            const m = mode();
            if (m === "none") {
                st.view = -1;
                return;
            }
            const y = num(s, "scrollY");
            const v = pick(s, y);
            st.view = v >= 0 && !inWindowed(v, s) ? v : -1;
            st.top = st.view >= 0 ? (topIn(st.view, s) ?? 0) : 0;
            st.vis = st.top - y;
            // Still where the anchor put it at the end: the reader has not moved, whatever the content did
            // since (rows measuring after the pane opened grow it before this look runs). Only a real move
            // leaves the end.
            // (only an end pane keeps its end: measuring the content for any other, on every scroll event, is
            // a walk of its children for nothing)
            if (m !== "end") {
                st.atEnd = false;
                st.endY = null;
                return;
            }
            const stayed = st.atEnd && st.endY !== null && Math.abs(y - st.endY) < 0.5;
            st.atEnd = stayed || atEndOf(s);
            if (!st.atEnd)
                st.endY = null;
            if (st.atEnd)
                st.wantEnd = false; // the travelling request arrived
        });
    };
    // THE USER MOVED THE PANE: a new place to keep. A correction's own write lands here too and is not
    // a move: the kept view stays kept.
    addInternalRule(s, () => {
        const y = num(s, "scrollY"), scrolling = read(s, "userScrolling") === true;
        untracked(() => {
            if (scrolling && st.wantEnd && !atEndOf(s))
                st.wantEnd = false; // the reader left the end mid-travel
            if (!scrolling)
                st.held = false; // the scroll is over: take the place as it is now
            // (it lands twice — the program's own write, then the engine's echo, which an engine holding
            // the offset to whole pixels reports less its fraction — so the mark holds until a move that
            // is not it)
            if (!scrolling && st.corrected !== null && Math.abs(y - st.corrected) < 1)
                return;
            st.corrected = null;
            // moved away from where the anchor put an end pane: it has left the end NOW
            if (st.atEnd && st.endY !== null && Math.abs(y - st.endY) >= 0.5 && !atEndOf(s)) {
                st.atEnd = false;
                st.endY = null;
            }
            afterSettle(repick);
        });
    });
    // (the browser takes an offset only as far as the content it has laid out: what this settle grew, it
    // reaches in the next frame or two: asked for until the end has stopped moving)
    let asked = false;
    const again = () => {
        if (asked)
            return;
        asked = true;
        nextFrame(() => {
            asked = false;
            if (!alive(s) || STATE.get(s) !== st || !sentToEnd(st) || value(s, "userScrolling") === true)
                return;
            const end = Math.max(0, (Number(value(s, "contentHeight")) || 0) - (Number(value(s, "height")) || 0));
            // (asked again even where the program's own offset is there already: the browser's may not be)
            st.corrected = end;
            write(s, "scrollY", end);
            putScrollY(s, end);
            again();
            settleIfIdle();
        });
    };
    // THE CONTENT MOVED: where does the kept view sit now, and is the pane still where its mode says
    // it should be?
    addInternalRule(s, () => {
        mode();
        num(s, "contentHeight");
        num(s, "height");
        if (st.view >= 0)
            topIn(st.view, s);
        afterSettle(() => {
            if (!alive(s) || !STATE.has(s))
                return;
            untracked(() => {
                const sy = num(s, "scrollY"), ch = num(s, "contentHeight"), hh = num(s, "height");
                const scrolling = value(s, "userScrolling") === true;
                // A WAITING REQUEST goes as far as the content now reaches; arrived, it is done, and the
                // place it reached is the one to keep.
                if (st.wantY !== null && !scrolling) {
                    const end = Math.max(0, ch - hh);
                    correct(s, Math.min(st.wantY, end), st);
                    if (end >= st.wantY - 0.5) {
                        st.wantY = null;
                        repick();
                    }
                    return;
                }
                const m = mode();
                if (m === "none")
                    return;
                // A FINGER IS SCROLLING in a browser that drives the scroll itself: an offset written now
                // would stop its momentum. Hold the correction; when the scroll is over the place is taken
                // afresh.
                if (scrolling && RD !== null && RD.userScrollByTouch?.(s) === true) {
                    st.held = true;
                    return;
                }
                if (m === "end") {
                    const fits = ch <= hh;
                    if (!st.opened && !fits) {
                        st.opened = true;
                        st.atEnd = true;
                    }
                    if (st.atEnd || st.wantEnd) {
                        correct(s, ch - hh, st);
                        st.atEnd = true;
                        st.endY = num(s, "scrollY");
                        st.wantEnd = false; // the travelling request has arrived
                        return;
                    }
                }
                // SENT TO ITS END, a pane whose rows are measured as they arrive there finds the end further on:
                // it goes with it until they have all said how tall they are
                if (st.gone > 0) {
                    if (scrolling || clock() > st.gone)
                        st.gone = 0;
                    else {
                        st.gone = clock() + END_SETTLES;
                        correct(s, ch - hh, st);
                        again();
                        repick();
                        return;
                    }
                }
                if (st.view < 0 || !alive(st.view)) {
                    repick();
                    return;
                }
                if (m === "content" && sy <= 0) {
                    repick();
                    return;
                } // at the start, the start stays
                const now = topIn(st.view, s);
                if (now === null) {
                    repick();
                    return;
                } // the kept view left the pane
                // the kept view back where the reader saw it — an absolute target, so an engine that holds
                // the offset to whole pixels loses nothing between corrections
                const target = now - st.vis;
                if (Math.abs(target - sy) >= 0.5)
                    correct(s, target, st);
                st.top = now;
            });
        });
    });
    afterSettle(repick);
}
/** A content pane the program has just sent to its end, whose rows there are still being measured. */
const sentToEnd = (st) => st.gone > 0 && clock() <= st.gone;
/** An end pane held at its end, or a pane just sent to it: the anchor puts it at the new end whenever the content moves, so
 *  nothing inside it compensates the offset as well (window.ts' estimate corrections stand down). */
export function heldAtEnd(s) {
    const st = STATE.get(s);
    return st !== undefined && (sentToEnd(st) || ((st.atEnd || st.wantEnd) && value(s, "scrollAnchor") === "end"));
}
/** An end pane whose reader is at its end, whatever its offset says this moment: not opened yet
 *  (the anchor opens it at its end), or still where the anchor last put it. A windowed list inside
 *  reads its rows there, not at the offset the pane is about to leave. */
export function readsAtEnd(s) {
    const st = STATE.get(s);
    if (st === undefined || st.held)
        return false;
    if (sentToEnd(st))
        return true;
    if (value(s, "scrollAnchor") !== "end")
        return false;
    return !st.opened || (st.atEnd && st.endY !== null && Math.abs((Number(value(s, "scrollY")) || 0) - st.endY) < 0.5);
}
/** A program request: to the far end, it is travelling — an end pane keeps following while it gets
 *  there (and a pane already there has arrived); past the end of the content as it is now, it waits
 *  for the content to reach it; anything later supersedes either (classes/view.ts scrollTo). */
export function noteScrollRequest(s, y, glides = false) {
    REQUESTS.set(s, requestsOf(s) + 1);
    const st = STATE.get(s);
    if (st === undefined)
        return;
    const toEnd = y === Infinity;
    // (one that glides there is on its way, not there)
    st.gone = toEnd && !glides && value(s, "scrollAnchor") !== "end" ? clock() + END_SETTLES : 0;
    st.wantY = null;
    // the program has chosen a new place: the view kept from before it is let go, and the place is
    // re-picked where the request lands
    st.view = -1;
    if (!toEnd) {
        st.wantEnd = false;
        if (Number.isFinite(y) && y > (Number(value(s, "contentHeight")) || 0) - (Number(value(s, "height")) || 0) + 0.5)
            st.wantY = y;
        return;
    }
    if (untracked(() => atEndOf(s))) {
        st.atEnd = true;
        st.endY = Number(value(s, "scrollY")) || 0;
        st.wantEnd = false;
        return;
    }
    st.wantEnd = true;
}
/** The reader has taken the pane: a request still waiting for its content is let go. */
export function dropWaitingScroll(s) {
    const st = STATE.get(s);
    if (st !== undefined)
        st.wantY = null;
}
//# sourceMappingURL=scroll-anchor.js.map