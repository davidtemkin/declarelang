// classes/momentum — Momentum: a throw with no particular target. It coasts from its speed and
// slows, as a scroll does, and comes to rest where the speed runs out (velocity.ts's coast:
// v(t) = v₀·e^(−k·t), resting at x₀ + v₀/k, where a drag's predictedDelta said it would). The third
// member of the animator family beside Animator (from → to over a duration) and Spring (toward a
// live target).
//
// - `min`/`max`: a coast that reaches a bound is handed to a spring that carries it back to the
//   bound at the speed it arrived with (the rubber band scrolling has), its feel set by `duration`
//   and `bounce` as a Spring's is.
// - `snap`: resting points; the coast keeps its shape but is scaled to land exactly on the one
//   nearest its natural rest.
// - `rest`: where it will come to rest (after snap and bounds).
// - `hold(v)`: the hand on it, as on a Spring; when the hold ends it coasts at the hand's speed.
// - `glideTo(v)`: carried to a chosen point by its spring (the one that brings a coast back from a
//   bound), from the speed it has: a double tap's pan to the place tapped, on the same value a
//   throw coasts.
// - Writing `velocity` starts a coast from that speed; `start()` coasts from the `velocity` it has.
//
// Like Spring's, one ticker on the shared clock steps every moving Momentum and writes its
// attribute through values.ts write.
//
//   LIVE[h]   a Momentum's motion (its speed, its phase, its aim, its hand)

import { defineClass } from "../engine/describe.js";
import { untracked, settleIfIdle } from "../reactive.js";
import { sharedClock, provideDrivenCells } from "../animate.js";
import { alive, onForget, type Handle } from "../engine/store.js";
import { fireHandler } from "../engine/objects.js";
import { read, value, write, cellOf } from "../engine/values.js";
import { addInternalRule } from "../engine/rules.js";
import { Animator, targetOf } from "./animator.js";
import { springAt, NO_SWING, VelocityTracker, COAST_K, COAST_K_FAST, noteHold, dropHold, type Holdable } from "../velocity.js";
import { provideHandHeld } from "../engine/exit.js";

interface Live {
  vel: number; last: number; moving: boolean;
  /** "coast" toward a natural rest; "edge" springing back to a bound (or to a glide's aim) */
  phase: "coast" | "edge"; edgeTo: number;
  /** where glideTo sends it, held within the bounds as they are at each frame (bounds can move:
   *  a zoom growing widens how far a pan may go), and when it was sent */
  aim: number | null; aimedAt: number;
  holding: boolean; hand: VelocityTracker | null; holdable: Holdable;
  /** its own last write of the attribute: anyone else's write stops the coast where it is */
  wrote: number | null;
  /** the speed it last reported (its own write of `velocity`, which is not a request) */
  reported: number;
}
const LIVE: (Live | undefined)[] = [];
const MOVING = new Set<Handle>();
let ON: typeof sharedClock | null = null;
onForget((h) => { const L = LIVE[h]; if (L !== undefined) dropHold(L.holdable); LIVE[h] = undefined; MOVING.delete(h); });

const ownerOf = (h: Handle): Handle => targetOf(h);
const attrOf = (h: Handle): string => String(value(h, "attribute") ?? "");
/** A frame's read: the values as they stand at the frame (see spring.ts). */
function frameNum(h: Handle, name: string, dflt = 0): number { const v = value(h, name, false); return typeof v === "number" ? v : dflt; }
function position(h: Handle, settleFirst = true): number { const v = value(ownerOf(h), attrOf(h), settleFirst); return typeof v === "number" ? v : 0; }
function bound(h: Handle, name: "min" | "max"): number {
  const v = value(h, name, false);
  return typeof v === "number" && !Number.isNaN(v) ? v : name === "min" ? -Infinity : Infinity;
}

/** The coast's rate k, per second: "normal" (scrolling's), "fast", or a number. */
function rateOf(h: Handle): number {
  const f = value(h, "friction", false);
  if (typeof f === "number" && f > 0) return f;
  return f === "fast" ? COAST_K_FAST : COAST_K;
}

/** Where a coast from `x` at `v` comes to rest: the natural rest, snapped, bounded. */
function restOf(h: Handle, x: number, v: number): number {
  let r = x + v / rateOf(h);
  const snaps = value(h, "snap", false);
  if (Array.isArray(snaps) && snaps.length > 0) {
    let best = snaps[0] as number;
    for (const s of snaps as number[]) if (Math.abs(s - r) < Math.abs(best - r)) best = s;
    r = best;
  }
  return Math.max(bound(h, "min"), Math.min(bound(h, "max"), r));
}

function join(): void {
  if (ON === sharedClock) return;
  ON?.remove(TICKER);
  ON = sharedClock;
  sharedClock.add(TICKER);
}

function begin(h: Handle, L: Live): void {
  if (L.moving) return;
  L.moving = true; L.last = sharedClock.now();
  MOVING.add(h);
  write(h, "running", true); write(h, "arrived", false);
  join();
}

/** Begin a coast from the attribute's value at speed `v`. */
function coast(h: Handle, v: number): void {
  const L = LIVE[h];
  if (L === undefined || L.holding || attrOf(h) === "") return;
  const x = position(h);
  L.vel = Number.isFinite(v) ? v : 0;
  L.phase = "coast";
  L.aim = null;
  L.wrote = x;
  // with resting points the coast keeps its shape but lands exactly: the speed is scaled so
  // x + v/k is the chosen point (bounds are the edge's job)
  const snaps = value(h, "snap");
  if (Array.isArray(snaps) && snaps.length > 0) L.vel = (restOf(h, x, L.vel) - x) * rateOf(h);
  write(h, "rest", restOf(h, x, L.vel));
  begin(h, L);
}

function stop(h: Handle): void {
  const L = LIVE[h];
  if (L === undefined || !L.moving) return;
  L.moving = false;
  MOVING.delete(h);
  write(h, "running", false);
}

/** hold(v): the hand puts the value at v; when the gesture ends, it coasts at the hand's speed. */
function holdAt(h: Handle, v: number): void {
  const L = LIVE[h];
  if (L === undefined || !Number.isFinite(v) || attrOf(h) === "") return;
  if (!L.holding) {
    L.holding = true;
    L.aim = null;
    stop(h);
    L.hand ??= new VelocityTracker();
    L.hand.reset();
  }
  L.hand!.add(sharedClock.now(), v);
  L.wrote = v;
  write(ownerOf(h), attrOf(h), v);
  noteHold(L.holdable);
}

function release(h: Handle): void {
  const L = LIVE[h];
  if (L === undefined || !L.holding || !alive(h)) return;
  L.holding = false;
  coast(h, L.hand !== null ? L.hand.velocity(sharedClock.now()).x : 0);
}

/** glideTo(v): carried to v (held within the bounds) on its spring, from the speed it has now. */
function glideTo(h: Handle, v: number): void {
  const L = LIVE[h];
  if (L === undefined || !Number.isFinite(v) || L.holding || attrOf(h) === "") return;
  L.phase = "edge";
  L.aim = v;
  L.aimedAt = sharedClock.now();
  L.edgeTo = Math.max(bound(h, "min"), Math.min(bound(h, "max"), v));
  L.wrote = position(h);
  write(h, "rest", L.edgeTo);
  begin(h, L);
}

function report(h: Handle, L: Live, v: number): void {
  if (v === L.reported) return;
  L.reported = v;
  write(h, "velocity", v);
}

/** One frame of every moving Momentum. */
const TICKER = {
  $tick(now: number): boolean {
    const landed: Handle[] = [];
    for (const h of MOVING) {
      const L = LIVE[h];
      if (L === undefined || !alive(h) || !alive(ownerOf(h))) { MOVING.delete(h); continue; }
      const dt = Math.min(Math.max((now - L.last) / 1000, 0), 0.064);
      L.last = now;
      let x = position(h, false);
      // a write by anyone else (a finger catching it) stops the coast where it is
      if (L.wrote !== null && Math.abs(x - L.wrote) > 1e-6) {
        L.wrote = null; L.vel = 0; report(h, L, 0);
        L.moving = false; MOVING.delete(h); write(h, "running", false);
        continue;
      }
      const eps = frameNum(h, "epsilon", 0.1), lo = bound(h, "min"), hi = bound(h, "max");
      let land: number | null = null;
      if (L.phase === "coast") {
        const k = rateOf(h), decay = Math.exp(-k * dt);
        x += L.vel / k * (1 - decay);
        L.vel *= decay;
        if (x < lo || x > hi) { L.phase = "edge"; L.edgeTo = x < lo ? lo : hi; }
        else if (Math.abs(L.vel / k) < eps) land = restOf(h, x, L.vel);   // the speed has run out: land where it was going
      }
      if (land === null && L.phase === "edge") {
        if (L.aim !== null) L.edgeTo = Math.max(lo, Math.min(hi, L.aim));
        const duration = frameNum(h, "duration", 420);
        if (duration < NO_SWING) { x = L.edgeTo; L.vel = 0; }
        else { const [y, v] = springAt(x - L.edgeTo, L.vel, dt, duration, frameNum(h, "bounce", 0)); x = L.edgeTo + y; L.vel = v; }
        // a glide whose aim the bounds hold back waits, for about its spring's length, for them
        // to open (a zoom growing under a pan): only then is the bound where it rests
        const heldBack = L.aim !== null && L.edgeTo !== L.aim && now - L.aimedAt < duration * 1.5;
        if (!heldBack && Math.abs(L.edgeTo - x) < eps && Math.abs(L.vel) < eps * 60) land = L.edgeTo;
      }
      if (land !== null) { x = land; L.vel = 0; L.aim = null; landed.push(h); }
      L.wrote = x;
      write(ownerOf(h), attrOf(h), x);
      report(h, L, L.vel);
    }
    // landed: `arrived` before its onStop, so the handler reads it so
    for (const h of landed) {
      const L = LIVE[h]; if (L !== undefined) L.moving = false;
      MOVING.delete(h); write(h, "running", false); write(h, "arrived", true);
      fireHandler(h, "onStop");
    }
    settleIfIdle();
    if (MOVING.size > 0) return true;
    ON = null;
    return false;
  },
  perpetual: false,
  $moving: () => [...MOVING],
};

/** VELOCITY: a `velocity` the program writes starts a coast from it; the speed it reports itself
 *  is not a request. */
function follow(h: Handle): void {
  const L: Live = { vel: 0, last: -1, moving: false, phase: "coast", edgeTo: 0, aim: null, aimedAt: 0,
    holding: false, hand: null, holdable: { $release: () => release(h) }, wrote: null, reported: 0 };
  LIVE[h] = L;
  addInternalRule(h, () => {
    const v = read(h, "velocity") as number;
    if (!Number.isFinite(v) || v === L.reported) return;
    untracked(() => { L.reported = v; coast(h, v); });
  });
}

export const Momentum = defineClass("Momentum", Animator, {
  attrs: {
    velocity: { def: 0, kind: "number" },
    friction: { def: "normal", kind: "value" },
    min: { def: -Infinity, kind: "number" },
    max: { def: Infinity, kind: "number" },
    snap: { def: [], kind: "value" },
    rest: { def: 0, kind: "number" },
    duration: { def: 420, kind: "number" },
    bounce: { def: 0, kind: "number" },
    epsilon: { def: 0.1, kind: "number" },
  },
  methods: {
    start: ((h: Handle) => coast(h, value(h, "velocity") as number)) as never,
    stop: stop as never, hold: holdAt as never, glideTo: glideTo as never,
  },
  rules: [follow],
  replacesRules: true,
});

// (a hand on it: not at rest, to a going view it carries — engine/exit.ts)
provideHandHeld((h) => LIVE[h]?.holding === true);
provideDrivenCells(function* () {
  for (let h = 0; h < LIVE.length; h++) {
    const L = LIVE[h];
    if (L !== undefined && (L.moving || L.holding) && alive(h)) { const c = cellOf(ownerOf(h), attrOf(h)); if (c >= 0) yield c; }
  }
});
