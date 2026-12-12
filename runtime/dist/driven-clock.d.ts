export declare const clock: {
    readonly mode: "auto" | "manual";
    /** Finite motion in flight (a spring short of rest, an animator not done);
     *  perpetual motion — a Time, a looping animator — doesn't count. What a
     *  harness waits out in real time where settleMotion would drive it. */
    readonly settling: boolean;
    /** Take the shared clock off rAF; time advances only through step(). */
    manual(): void;
    /** Hand the clock back to the real frame source. */
    auto(): void;
    /** Advance time by `ms` (one synthetic frame), then settle the reactive
     *  graph — every constraint downstream of the motion lands before return.
     *  Settles BEFORE firing too: a write earlier in this same turn (a bridge
     *  `evaluate`, a handler) may not have propagated to the motion tier yet —
     *  a spring must retarget from it before the frame it is stepped through,
     *  or the step ticks against stale targets and reads as lost motion. */
    step(ms?: number): void;
    /** Register an observer of DRIVEN time — called with each step's ms.
     *  The determinism seam for WALL-CLOCK work: `settleMotion` makes declared
     *  motion frame-exact and costs no real time, so anything on a raw
     *  `setTimeout` (a tooltip's show delay, a press flash) is invisible to it
     *  and fires on whatever the machine's load decides. A harness that
     *  virtualizes timers registers here, and those delays advance WITH the
     *  clock instead of racing it — which is what makes a captured frame the
     *  same picture on a fast machine and a loaded one. Returns an unsubscribe. */
    onStepped(fn: (ms: number) => void): () => void;
    /** Run all in-flight FINITE motion to rest (springs settle, non-looping
     *  animators finish), frame by frame. Perpetual motion — a Time, an
     *  `repeat = Infinity` animator — is life, not transition (RULED
     *  2026-08-06; Ticker.perpetual): it keeps ticking under the steps but
     *  never holds settle open, so a pulsing indicator no longer makes the one
     *  determinism primitive time out. Returns false if `maxMs` of stepped
     *  time wasn't enough — the "this never settles" signal, now reserved for
     *  genuine non-convergence (e.g. a spring perpetually re-armed from its
     *  own rest). */
    settleMotion(maxMs?: number): boolean;
};
