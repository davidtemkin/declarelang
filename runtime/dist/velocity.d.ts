/** How far back the estimate looks, in ms. */
export declare const VELOCITY_WINDOW_MS = 100;
/** The fastest a hand is taken to move, in units per second. */
export declare const MAX_SPEED = 8000;
/** The coast: a throw slows as v(t) = v₀·e^(−k·t), with k per second. Scrolling's
 *  long-gesture rate, Apple's 0.998 per ms (UIScrollView's `.normal`). */
export declare const COAST_K = 2;
/** UIScrollView's `.fast` deceleration (0.99 per ms), for `friction = "fast"`. */
export declare const COAST_K_FAST = 10.05;
/** Where a throw at `velocity` comes to rest, from where it is: velocity / k. */
export declare function coastDistance(velocity: number, k?: number): number;
/** A swing shorter than a frame has nothing to show: it is at its target. */
export declare const NO_SWING: number;
/** Where a spring is `t` seconds on, from `y` off its target at speed `v`: [how far off, its speed].
 *  A swing takes `durationMs`; bounce 0 is critically damped (no overshoot), toward 1 more overshoot,
 *  below 0 overdamped. The motion itself, worked out rather than stepped: the same path at any frame
 *  rate, and no spring too stiff for it. */
export declare function springAt(y: number, v: number, t: number, durationMs: number, bounce: number): [number, number];
export declare class VelocityTracker {
    private s;
    reset(): void;
    /** A position of the hand at time `t` (ms). */
    add(t: number, x: number, y?: number): void;
    /** How many samples the window holds (two or more move). */
    get count(): number;
    /** The speed at time `at` (ms), in units per second, per axis. */
    velocity(at: number): {
        x: number;
        y: number;
    };
}
/** What a hand can hold: its hold ends through `$release`. */
export interface Holdable {
    $release(): void;
}
/** The settle hook (reactive.ts's afterSettle), installed once by the runtime:
 *  velocity.ts stays a leaf. */
export declare function provideSettleHook(after: (fn: () => void) => void): void;
/** A gesture of this kind ("drag", "pinch") began: holds made now last until it ends. */
export declare function gestureBegan(kind: string): void;
/** A gesture ended, its end handler having run: every hold ends, unless another
 *  gesture is still under way. */
export declare function gestureEnded(kind: string): void;
/** Register a hold; outside a gesture, it ends with the current settle. */
export declare function noteHold(h: Holdable): void;
/** Forget a hold without releasing it (its motion went away). */
export declare function dropHold(h: Holdable): void;
