// driven-clock — the clock a harness drives (verify-and-evals.md §2.3): motion must be assertable
// and screenshots reproducible, so the shared clock can be taken off the frame source, stepped by
// hand, and run to rest on demand. Every runtime's bridge carries it (`__declare.clock`): it knows
// only the shared clock and the reactive core.

import { sharedClock, browserScheduler, type FrameScheduler } from "./animate.js";
import { settle } from "./reactive.js";

class ManualScheduler implements FrameScheduler {
  private t = typeof performance !== "undefined" ? performance.now() : 0;
  private pending: ((now: number) => void) | null = null;
  now(): number { return this.t; }
  request(cb: (now: number) => void): number { this.pending = cb; return 1; }
  cancel(): void { this.pending = null; }
  fire(ms: number): void {
    this.t += ms;
    const cb = this.pending;
    this.pending = null;
    if (cb !== null) cb(this.t);
  }
}

const manual = new ManualScheduler();
let clockMode: "auto" | "manual" = "auto";
/** Observers of driven time (clock.onStepped) — a harness's virtualized timers. */
const stepped: ((ms: number) => void)[] = [];

export const clock = {
  get mode(): "auto" | "manual" { return clockMode; },
  /** Finite motion in flight (a spring short of rest, an animator not done);
   *  perpetual motion — a Time, a looping animator — doesn't count. What a
   *  harness waits out in real time where settleMotion would drive it. */
  get settling(): boolean { return sharedClock.settling; },
  /** Take the shared clock off rAF; time advances only through step(). */
  manual(): void {
    if (clockMode === "manual") return;
    clockMode = "manual";
    sharedClock.setScheduler(manual);
  },
  /** Hand the clock back to the real frame source. */
  auto(): void {
    if (clockMode === "auto") return;
    clockMode = "auto";
    sharedClock.setScheduler(browserScheduler);
  },
  /** Advance time by `ms` (one synthetic frame), then settle the reactive
   *  graph — every constraint downstream of the motion lands before return.
   *  Settles BEFORE firing too: a write earlier in this same turn (a bridge
   *  `evaluate`, a handler) may not have propagated to the motion tier yet —
   *  a spring must retarget from it before the frame it is stepped through,
   *  or the step ticks against stale targets and reads as lost motion. */
  step(ms = 16.7): void {
    if (clockMode !== "manual") this.manual();
    settle();
    manual.fire(ms);
    for (const fn of stepped) fn(ms);   // deferred time rides the driven clock (see onStepped)
    settle();
  },
  /** Register an observer of DRIVEN time — called with each step's ms.
   *  The determinism seam for WALL-CLOCK work: `settleMotion` makes declared
   *  motion frame-exact and costs no real time, so anything on a raw
   *  `setTimeout` (a tooltip's show delay, a press flash) is invisible to it
   *  and fires on whatever the machine's load decides. A harness that
   *  virtualizes timers registers here, and those delays advance WITH the
   *  clock instead of racing it — which is what makes a captured frame the
   *  same picture on a fast machine and a loaded one. Returns an unsubscribe. */
  onStepped(fn: (ms: number) => void): () => void {
    stepped.push(fn);
    return () => { const i = stepped.indexOf(fn); if (i >= 0) stepped.splice(i, 1); };
  },
  /** Run all in-flight FINITE motion to rest (springs settle, non-looping
   *  animators finish), frame by frame. Perpetual motion — a Time, an
   *  `repeat = Infinity` animator — is life, not transition (RULED
   *  2026-08-06; Ticker.perpetual): it keeps ticking under the steps but
   *  never holds settle open, so a pulsing indicator no longer makes the one
   *  determinism primitive time out. Returns false if `maxMs` of stepped
   *  time wasn't enough — the "this never settles" signal, now reserved for
   *  genuine non-convergence (e.g. a spring perpetually re-armed from its
   *  own rest). */
  settleMotion(maxMs = 5000): boolean {
    if (clockMode !== "manual") this.manual();
    let t = 0;
    while (sharedClock.settling && t < maxMs) {
      this.step(16.7);
      t += 16.7;
    }
    return !sharedClock.settling;
  },
};

// A harness that looks from the very first frame (look --from-start) sets this
// before the page runs: the clock is driven from boot, so the motion the app
// starts as it comes up is still at its start when the look begins.
if ((globalThis as { __declareClockHeld?: boolean }).__declareClockHeld === true) clock.manual();

