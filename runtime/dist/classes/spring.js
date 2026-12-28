// classes/spring — Spring: an attribute of the view a
// Spring is a member of, moved by physics toward a target that may itself change at any time.
//
// A Spring's `to` is an ordinary attribute of its own: a `{ }` there is a rule (engine/rules.ts),
// so when what it reads changes, its target moves. Two rules of the class's own carry the motion:
//
//   FOLLOW — reads `to` (and its duration, bounce, epsilon). Until the settle that built
//            it closes, each answer is a SNAP: the attribute takes its target outright — a target
//            computed from the rest of what is being built is a fact of the build, not a change
//            (a switch declared checked renders checked; a calendar opens on its week, it does not
//            slide there). Every answer after sets the attribute moving.
//   WATCH  — reads the attribute itself: written off a resting target (a card dropped where it
//            was), it springs back from there.
//
// While any Spring moves, one ticker on the shared clock moves every moving one on by the frame's time
// (velocity.ts springAt; at most 64 ms a frame) and writes its attribute; one that comes within its
// epsilon lands, `arrived`. Stepping writes through values.ts write, so each step's host write is
// made at once and the readers of the attribute run in the settle that follows.
//
// Its motion is said as people describe motion: `duration`, the main swing in ms as felt, and
// `bounce`, from −1 to 1, 0 being no overshoot (SwiftUI's Spring(duration:bounce:)). A hand can hold
// it (`hold(v)`): the attribute takes v and the spring rests; when the gesture ends, it carries on
// toward `to` at the speed the hand was moving (velocity.ts). `velocity` is its speed now, and a
// program that writes it starts the next step from that speed.
//
//   LIVE[h]   a Spring's motion (its velocity, its last step, whether it is moving or held)
import { defineClass } from "../engine/describe.js";
import { untracked, afterSettle, beforeSettle, settleIfIdle } from "../reactive.js";
import { sharedClock, provideDrivenCells } from "../animate.js";
import { alive, onForget, tmplOf } from "../engine/store.js";
import { fireHandler, assigned } from "../engine/objects.js";
import { read, value, write, num, cellOf } from "../engine/values.js";
import { addInternalRule, ruleComputing } from "../engine/rules.js";
import { ruleHeld } from "../engine/holds.js";
import { extentRule } from "../engine/extent.js";
import { takeSlot } from "../engine/place-pass.js";
import { Animator, targetOf, hasTurned, inGroup, provideTurn } from "./animator.js";
import { springAt, NO_SWING, VelocityTracker, noteHold, dropHold, provideSettleHook } from "../velocity.js";
import { carriesView, isExiting, isEnterMotion, arriving, booted, noteStart, startOf, provideSpringShown, provideHandHeld, entered } from "../engine/exit.js";
provideSettleHook(afterSettle);
const LIVE = [];
const MOVING = new Set();
onForget((h) => { const L = LIVE[h]; if (L !== undefined)
    dropHold(L.holdable); LIVE[h] = undefined; MOVING.delete(h); });
/** The view a Spring moves (the one it is a member of, or its `target`), and the attribute. */
const ownerOf = (h) => targetOf(h);
const attrOf = (h) => String(value(h, "attribute") ?? "");
function position(h) { const v = value(ownerOf(h), attrOf(h)); return typeof v === "number" ? v : NaN; }
/** A frame's read: the values as they stand at the frame — one spring's write must not settle the
 *  program before the next spring reads (read-your-writes is a handler's, not a frame's). */
function now$(h) { const v = value(ownerOf(h), attrOf(h), false); return typeof v === "number" ? v : NaN; }
function frameNum(h, name, dflt = 0) { const v = value(h, name, false); return typeof v === "number" ? v : dflt; }
/** Its motion begins (or goes on): it joins the ticker, from now. */
function wake(h, asked = false) {
    const L = LIVE[h], to = num(h, "to"), eps = restEps(L, num(h, "epsilon", 0.1));
    if (L.moving || L.holding || !Number.isFinite(to))
        return;
    // in a group it moves when its turn comes in its group's run
    if (inGroup(h) && !hasTurned(h))
        return;
    // (at rest on its target there is nothing to follow — but a `start()` the program asks for runs:
    // `running` until the next frame lands it, as main's Animator.start)
    if (!asked && Math.abs(position(h) - to) < eps && Math.abs(L.vel) < eps * 60)
        return;
    // an animation its view enters with rests at its start while the view is hidden (not one leaving,
    // whose `visible` may not have caught up: its condition a formula over a formula)
    if (startOf(h) !== undefined && value(ownerOf(h), "visible") === false && !isExiting(ownerOf(h)) && isEnterMotion(h))
        return;
    // a swing shorter than a frame has nothing to show: it lands in this settle, not a frame later (a
    // theme's durations are 0 for a person who asks for less motion)
    // (once a settle: moved on by what its landing did — an onStop that turns it round — it lands on
    // the next frame, as a motion of any length would leave one between; so too where a frame has just
    // landed it)
    if (num(h, "duration", 480) < NO_SWING && !LANDED.has(h) && L.landedAt !== sharedClock.now()) {
        landNow(h, L, to);
        return;
    }
    // the first two steps of a motion advance at most a frame: a long first frame (a view's first
    // display can take one) delays the motion rather than skipping its start
    L.moving = true;
    L.last = sharedClock.now();
    L.startSteps = 2;
    MOVING.add(h);
    write(h, "running", true);
    write(h, "arrived", false);
    join();
}
/** The springs of no duration that have landed in this settle. */
const LANDED = new Set();
let landing = false;
/** Landed with no motion; onStop is told as one that moved tells it, once the settle has closed. */
function landNow(h, L, to) {
    if (!landing) {
        landing = true;
        beforeSettle(() => LANDED.clear());
    }
    LANDED.add(h);
    L.vel = 0;
    L.journey = 0;
    assign(h, to);
    write(h, "running", false);
    write(h, "arrived", true);
    afterSettle(() => { if (alive(h) && !L.moving)
        fireHandler(h, "onStop"); });
}
/** The ticker on the clock now in force: on it once, whatever else moves — a clock swapped in (a
 *  hand-cranked one under test) takes it over from the one it was on. */
let ON = null;
function join() {
    if (ON === sharedClock)
        return;
    ON?.remove(TICKER);
    ON = sharedClock;
    sharedClock.add(TICKER);
}
/** One frame of every moving Spring. */
const TICKER = {
    $tick(now) {
        const landed = [];
        for (const h of MOVING) {
            const L = LIVE[h];
            if (L === undefined || !alive(h) || !alive(ownerOf(h))) {
                MOVING.delete(h);
                continue;
            }
            const cap = L.startSteps > 0 ? 1 / 60 : 0.064;
            if (L.startSteps > 0)
                L.startSteps -= 1;
            const dt = Math.min(Math.max((now - L.last) / 1000, 0), cap);
            L.last = now;
            const dur = frameNum(h, "duration", 480);
            const to = frameNum(h, "to");
            let pos = now$(h);
            if (!Number.isFinite(pos))
                pos = to;
            if (dur < NO_SWING) {
                pos = to;
                L.vel = 0;
            }
            else {
                const [y, v] = springAt(pos - to, L.vel, dt, dur, frameNum(h, "bounce", 0.16));
                pos = to + y;
                L.vel = v;
            }
            if (!Number.isFinite(pos)) {
                pos = to;
                L.vel = 0;
            }
            L.journey = Math.max(L.journey, Math.abs(to - pos));
            const eps = restEps(L, frameNum(h, "epsilon", 0.1));
            if (Math.abs(to - pos) < eps && Math.abs(L.vel) < eps * 60) {
                pos = to;
                L.vel = 0;
                L.journey = 0;
                landed.push(h);
            }
            assign(h, pos);
            report(h, L, L.vel);
        }
        // landed: `arrived` before its onStop, so the handler reads it so
        for (const h of landed) {
            const L = LIVE[h];
            if (L !== undefined) {
                L.moving = false;
                L.landedAt = now;
            }
            MOVING.delete(h);
            write(h, "running", false);
            write(h, "arrived", true);
            fireHandler(h, "onStop");
        }
        settleIfIdle();
        if (MOVING.size > 0)
            return true;
        ON = null;
        return false;
    },
    perpetual: false,
    // (what it moves, for a tool asking what is in motion: engine/bridge.ts moving)
    $moving: () => [...MOVING],
};
/** A step of the spring is an assignment to its attribute: a formula declared there gives way to it
 *  (objects.ts assigned) rather than landing its own value under the spring. */
function assign(h, v) {
    const o = ownerOf(h), a = attrOf(h);
    // (in a group's run the formula waits, and has the attribute back when the run ends: a class's own
    // would be replaced for good by an assignment, and there would be nothing to give back)
    if (!(LIVE[h]?.grouped === true && waiting(o, a)))
        assigned(o, a);
    write(o, a, v);
}
/** Does what sets `o`'s `a` — its formula, or its content's measure of a size — wait for a group's run? */
function waiting(o, a) {
    const own = ruleComputing(o, a);
    return ruleHeld(own >= 0 ? own : a === "width" || a === "height" ? extentRule(o, a) : -1);
}
/** FOLLOW: its target (and its constants) read; a snap until its build has settled, a move after. */
function follow(h) {
    const L = { vel: 0, last: -1, moving: false, primed: false, arriving: false, journey: 0, startSteps: 0,
        holding: false, hand: null, holdable: { $release: () => release(h) }, reported: 0,
        statedEps: tmplOf[h] !== undefined && (tmplOf[h].written.has("epsilon") || tmplOf[h].rules.some((r) => r.attr === "epsilon")),
        entering: false, grouped: inGroup(h) };
    LIVE[h] = L;
    // it drives the attribute: a size its view would otherwise take from its content gives way
    const a = attrOf(h);
    // (in a group, for the group's run: animator.ts holdFor)
    if ((a === "width" || a === "height") && !inGroup(h))
        takeSlot(ownerOf(h), a);
    addInternalRule(h, () => {
        const to = read(h, "to");
        read(h, "duration");
        read(h, "bounce");
        read(h, "epsilon");
        // an animation its view comes and goes with starts where the view declares its attribute: an
        // entrance waits there for its view, arriving in a running app or hidden, and plays from there
        if (!L.primed && !L.entering && carriesView(h)) {
            const view = ownerOf(h);
            untracked(() => noteStart(h, position(h)));
            if (isEnterMotion(h) && (arriving(view) || value(view, "visible", false) === false)) {
                L.entering = true;
                L.arriving = false;
            }
        }
        if (L.entering)
            return;
        // in a group it moves when its group runs it: nothing to take at boot
        if (inGroup(h)) {
            if (L.primed)
                untracked(() => wake(h));
            return;
        }
        // a snap: before its build has settled, or the one target arrive() asked to be taken outright
        if (!L.primed || L.arriving) {
            L.arriving = false;
            if (Number.isFinite(to))
                untracked(() => { if (L.moving)
                    hold(h); L.vel = 0; assign(h, to); });
            return;
        }
        untracked(() => wake(h));
    });
    // (primed when the settle that builds it closes: its tree's values are its starting point; an
    // entrance whose view is shown plays from its start)
    afterSettle(() => {
        L.primed = true;
        if (!L.entering || !alive(h) || value(ownerOf(h), "visible") === false)
            return;
        L.entering = false;
        if (!booted(ownerOf(h)) || L.arriving)
            takeTarget(h, L);
        else {
            untracked(() => wake(h));
            entered(ownerOf(h));
        }
    });
}
/** WATCH: its attribute, moved off a resting target by a write, springs back. */
function watch(h) {
    addInternalRule(h, () => {
        read(ownerOf(h), attrOf(h));
        const L = LIVE[h];
        if (L === undefined || !L.primed || L.moving || L.holding)
            return;
        untracked(() => wake(h));
    });
}
/** VELOCITY: a `velocity` the program writes is where the next step starts, and wakes it (a kick);
 *  the speed it reports itself is not a request. */
function velocity(h) {
    addInternalRule(h, () => {
        const v = read(h, "velocity");
        const L = LIVE[h];
        if (L === undefined || !Number.isFinite(v) || v === L.reported)
            return;
        untracked(() => {
            L.vel = v;
            L.reported = v;
            if (!L.holding) {
                if (L.moving)
                    return;
                L.moving = false;
                wakeAt(h, v);
            }
        });
    });
}
/** Wake it moving at speed v, even at rest on its target (a kick). */
function wakeAt(h, v) {
    const L = LIVE[h];
    if (L.moving || L.holding)
        return;
    L.vel = v;
    L.moving = true;
    L.last = sharedClock.now();
    L.startSteps = 2;
    MOVING.add(h);
    write(h, "running", true);
    write(h, "arrived", false);
    join();
}
/** Rest, as the person sees it: a stated `epsilon` as it is; unstated, within a thousandth of the
 *  way it travelled, never coarser than 0.1, so a 0-to-1 value driving a page across the screen
 *  ends without a last jump. */
function restEps(L, e) {
    if (L.statedEps)
        return e;
    return Math.max(1e-6, Math.min(e, L.journey * 0.001));
}
/** Its own write of `velocity`, the readable fact. */
function report(h, L, v) {
    if (v === L.reported)
        return;
    L.reported = v;
    write(h, "velocity", v);
}
/** hold(v): a hand holds it at v; it rests there until the gesture it was made in ends (or, made
 *  outside one, the settle it was made in), then carries on at the hand's speed. */
function holdAt(h, v) {
    const L = LIVE[h];
    if (L === undefined || !Number.isFinite(v) || attrOf(h) === "")
        return;
    if (!L.holding) {
        L.holding = true;
        if (L.moving) {
            L.moving = false;
            MOVING.delete(h);
            write(h, "running", false);
        }
        L.hand ??= new VelocityTracker();
        L.hand.reset();
        L.vel = 0;
        L.primed = true;
    }
    L.hand.add(sharedClock.now(), v);
    assign(h, v);
    noteHold(L.holdable);
}
/** The hold ended: on toward `to` at the hand's speed. */
function release(h) {
    const L = LIVE[h];
    if (L === undefined || !L.holding || !alive(h))
        return;
    L.holding = false;
    const v = L.hand !== null ? L.hand.velocity(sharedClock.now()).x : 0;
    wakeAt(h, v);
}
export const Spring = defineClass("Spring", Animator, {
    attrs: {
        duration: { def: 480, kind: "number" },
        bounce: { def: 0.16, kind: "number" },
        velocity: { def: 0, kind: "number" },
        epsilon: { def: 0.1, kind: "number" },
    },
    // (a Spring is not started: it moves when its target does; start() wakes it, stop() holds it)
    methods: { start: ((h) => wake(h, true)), stop: hold, arrive: arrive,
        hold: holdAt },
    rules: [follow, watch, velocity],
    replacesRules: true,
});
/** arrive(): the next target is taken outright, not moved to (a recycled or newly built row shows
 *  its record, it does not animate to it). Armed until the next frame: a change after that moves. */
function arrive(h) {
    const L = LIVE[h];
    if (L === undefined)
        return;
    L.arriving = true;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === "function")
        raf(() => { L.arriving = false; });
    else
        setTimeout(() => { L.arriving = false; }, 0);
}
/** stop(): it stops where it is — not running, not arrived — until its target or attribute moves. */
function hold(h) {
    const L = LIVE[h];
    if (L === undefined || !L.moving)
        return;
    L.moving = false;
    L.vel = 0;
    MOVING.delete(h);
    write(h, "running", false);
}
// its view shown (engine/exit.ts): an entrance plays from its start, where a going left it or not
/** Its target taken outright: at rest there, with no motion. */
function takeTarget(h, L) {
    L.arriving = false;
    const to = num(h, "to");
    if (Number.isFinite(to))
        untracked(() => { if (L.moving)
            hold(h); L.vel = 0; assign(h, to); });
}
provideSpringShown((h, again) => {
    const L = LIVE[h];
    if (L === undefined || !L.primed || (!again && !L.entering))
        return;
    L.entering = false;
    // (nothing enters as the program starts, onInit included; nor what arrive() asked to be simply there)
    if (!booted(ownerOf(h)) || L.arriving) {
        takeTarget(h, L);
        return;
    }
    const s = startOf(h);
    if (s !== undefined && !L.moving) {
        assign(h, s);
        L.vel = 0;
    }
    wake(h);
});
provideHandHeld((h) => LIVE[h]?.holding === true);
// the cells it drives while it moves or a hand holds it (a layout follows them rather than gliding)
provideDrivenCells(function* () {
    for (let h = 0; h < LIVE.length; h++) {
        const L = LIVE[h];
        if (L !== undefined && (L.moving || L.holding) && alive(h)) {
            const c = cellOf(ownerOf(h), attrOf(h));
            if (c >= 0)
                yield c;
        }
    }
});
// its turn in its group's run: from its `from`, when the run started from rest, to its `to`
provideTurn("Spring", {
    turn: (h, fromRest) => {
        const L = LIVE[h];
        if (L === undefined)
            return;
        L.primed = true;
        const from = value(h, "from");
        if (fromRest && typeof from === "number" && Number.isFinite(from)) {
            assign(h, from);
            L.vel = 0;
        }
        wake(h, true);
    },
});
//# sourceMappingURL=spring.js.map