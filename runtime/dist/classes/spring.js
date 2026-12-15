// classes/spring — Spring: an attribute of the view a
// Spring is a member of, moved by physics toward a target that may itself change at any time.
//
// A Spring's `to` is an ordinary attribute of its own: a `{ }` there is a rule (engine/rules.ts),
// so when what it reads changes, its target moves. Two rules of the class's own carry the motion:
//
//   FOLLOW — reads `to` (and its stiffness, damping, mass, epsilon). Until the settle that built
//            it closes, each answer is a SNAP: the attribute takes its target outright — a target
//            computed from the rest of what is being built is a fact of the build, not a change
//            (a switch declared checked renders checked; a calendar opens on its week, it does not
//            slide there). Every answer after sets the attribute moving.
//   WATCH  — reads the attribute itself: written off a resting target (a card dropped where it
//            was), it springs back from there.
//
// While any Spring moves, one ticker on the shared clock steps every moving one (a damped spring,
// integrated at 120 Hz, capped at 64 ms a frame) and writes its attribute; one that comes within its
// epsilon lands, `arrived`. Stepping writes through values.ts write, so each step's host write is
// made at once and the readers of the attribute run in the settle that follows.
//
//   LIVE[h]   a Spring's motion (its velocity, its last step, whether it is moving)
import { defineClass } from "../engine/describe.js";
import { untracked, afterSettle, settleIfIdle } from "../reactive.js";
import { sharedClock } from "../animate.js";
import { parentOf, alive, onForget } from "../engine/store.js";
import { fireHandler, assigned } from "../engine/objects.js";
import { read, value, write, num } from "../engine/values.js";
import { addInternalRule } from "../engine/rules.js";
import { takeSlot } from "../engine/place-pass.js";
import { Animator } from "./animator.js";
const LIVE = [];
const MOVING = new Set();
onForget((h) => { LIVE[h] = undefined; MOVING.delete(h); });
/** The view a Spring moves (it is a member of it), and the attribute. */
const ownerOf = (h) => parentOf[h];
const attrOf = (h) => String(value(h, "attribute") ?? "");
function position(h) { const v = value(ownerOf(h), attrOf(h)); return typeof v === "number" ? v : NaN; }
/** A frame's read: the values as they stand at the frame — one spring's write must not settle the
 *  program before the next spring reads (read-your-writes is a handler's, not a frame's). */
function now$(h) { const v = value(ownerOf(h), attrOf(h), false); return typeof v === "number" ? v : NaN; }
function frameNum(h, name, dflt = 0) { const v = value(h, name, false); return typeof v === "number" ? v : dflt; }
/** Its motion begins (or goes on): it joins the ticker, from now. */
function wake(h, asked = false) {
    const L = LIVE[h], to = num(h, "to"), eps = num(h, "epsilon", 0.1);
    if (L.moving || !Number.isFinite(to))
        return;
    // (at rest on its target there is nothing to follow — but a `start()` the program asks for runs:
    // `running` until the next frame lands it, as main's Animator.start)
    if (!asked && Math.abs(position(h) - to) < eps && Math.abs(L.vel) < eps * 60)
        return;
    L.moving = true;
    L.last = sharedClock.now();
    MOVING.add(h);
    write(h, "running", true);
    write(h, "arrived", false);
    join();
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
            const dt = Math.min(Math.max((now - L.last) / 1000, 0), 0.064);
            L.last = now;
            const k = frameNum(h, "stiffness", 170), c = frameNum(h, "damping", 22), m = frameNum(h, "mass", 1) || 1, eps = frameNum(h, "epsilon", 0.1), to = frameNum(h, "to");
            let pos = now$(h);
            if (!Number.isFinite(pos))
                pos = to;
            for (let t = dt; t > 0; t -= 1 / 120) {
                const step = t < 1 / 120 ? t : 1 / 120;
                L.vel += ((k * (to - pos) - c * L.vel) / m) * step;
                pos += L.vel * step;
            }
            if (!Number.isFinite(pos)) {
                pos = to;
                L.vel = 0;
            }
            if (Math.abs(to - pos) < eps && Math.abs(L.vel) < eps * 60) {
                pos = to;
                L.vel = 0;
                landed.push(h);
            }
            assign(h, pos);
        }
        // landed: `arrived` before its onStop, so the handler reads it so
        for (const h of landed) {
            const L = LIVE[h];
            if (L !== undefined)
                L.moving = false;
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
/** FOLLOW: its target (and its constants) read; a snap until its build has settled, a move after. */
function follow(h) {
    const L = { vel: 0, last: -1, moving: false, primed: false, arriving: false };
    LIVE[h] = L;
    // it drives the attribute: a size its view would otherwise take from its content gives way
    const a = attrOf(h);
    if (a === "width" || a === "height")
        takeSlot(ownerOf(h), a);
    addInternalRule(h, () => {
        const to = read(h, "to");
        read(h, "stiffness");
        read(h, "damping");
        read(h, "mass");
        read(h, "epsilon");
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
    // (primed when the settle that builds it closes: its tree's values are its starting point)
    afterSettle(() => { L.primed = true; });
}
/** WATCH: its attribute, moved off a resting target by a write, springs back. */
function watch(h) {
    addInternalRule(h, () => {
        read(ownerOf(h), attrOf(h));
        const L = LIVE[h];
        if (L === undefined || !L.primed || L.moving)
            return;
        untracked(() => wake(h));
    });
}
export const Spring = defineClass("Spring", Animator, {
    attrs: {
        stiffness: { def: 170, kind: "number" },
        damping: { def: 22, kind: "number" },
        mass: { def: 1, kind: "number" },
        epsilon: { def: 0.1, kind: "number" },
    },
    // (a Spring is not started: it moves when its target does; start() wakes it, stop() holds it)
    methods: { start: ((h) => wake(h, true)), stop: hold, arrive: arrive },
    rules: [follow, watch],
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
/** A step of the spring is an assignment to its attribute: a formula declared there gives way to it
 *  (objects.ts assigned) rather than landing its own value under the spring. */
function assign(h, v) {
    const o = ownerOf(h), a = attrOf(h);
    assigned(o, a);
    write(o, a, v);
}
function hold(h) {
    const L = LIVE[h];
    if (L === undefined || !L.moving)
        return;
    L.moving = false;
    L.vel = 0;
    MOVING.delete(h);
    write(h, "running", false);
}
//# sourceMappingURL=spring.js.map