// velocity — the one estimate of how fast a hand is moving something. A drag's
// `velocityX`/`velocityY`, a pinch's `scaleVelocity`, a Spring's and a
// Momentum's hand-off (`hold(v)`) all come from this, so the speed a handler
// reads on release is the speed the motion after it starts at: one number, not
// two estimators that disagree at the moment the finger lifts.
//
// The estimate is the travel over the last stretch of samples divided by the
// time from the first of them to now: a hand that keeps moving reads its speed,
// one that has stopped before letting go reads a speed that has fallen away (no
// sample inside the window: zero), and a single jump reads none. Scrolling's
// engine estimates the same way (scroll-physics.ts, first-versus-last over its
// window); its launch scaling is scrolling's own and stays there.

/** How far back the estimate looks, in ms. */
export const VELOCITY_WINDOW_MS = 100;
/** The fastest a hand is taken to move, in units per second. */
export const MAX_SPEED = 8000;
/** The coast: a throw slows as v(t) = v₀·e^(−k·t), with k per second. Scrolling's
 *  long-gesture rate, Apple's 0.998 per ms (UIScrollView's `.normal`). */
export const COAST_K = 2.0;
/** UIScrollView's `.fast` deceleration (0.99 per ms), for `friction = "fast"`. */
export const COAST_K_FAST = 10.05;

/** Where a throw at `velocity` comes to rest, from where it is: velocity / k. */
export function coastDistance(velocity: number, k = COAST_K): number {
  return k > 0 ? velocity / k : 0;
}

/** A swing shorter than a frame has nothing to show: it is at its target. */
export const NO_SWING = 1000 / 60;

/** Where a spring is `t` seconds on, from `y` off its target at speed `v`: [how far off, its speed].
 *  A swing takes `durationMs`; bounce 0 is critically damped (no overshoot), toward 1 more overshoot,
 *  below 0 overdamped. The motion itself, worked out rather than stepped: the same path at any frame
 *  rate, and no spring too stiff for it. */
export function springAt(y: number, v: number, t: number, durationMs: number, bounce: number): [number, number] {
  const w = 2000 * Math.PI / Math.max(durationMs, 1);                          // its pace, undamped
  const b = Math.max(-1, Math.min(1, Number.isFinite(bounce) ? bounce : 0));
  const z = b >= 0 ? 1 - b : 1 / (1 + b);                                      // its damping: 1 is critical
  if (!Number.isFinite(z)) return [0, 0];                                      // (-1: damped past moving at all)
  const s2 = z * z - 1;
  if (Math.abs(s2) < 1e-8) {
    const e = Math.exp(-w * t), a = v + w * y;
    return [(y + a * t) * e, (v - a * w * t) * e];
  }
  if (s2 < 0) {
    const wd = w * Math.sqrt(-s2), e = Math.exp(-z * w * t), cos = Math.cos(wd * t), sin = Math.sin(wd * t);
    return [(y * cos + (v + z * w * y) / wd * sin) * e, (v * cos - (z * w * v + w * w * y) / wd * sin) * e];
  }
  // (two decays, a slow and a fast one; the slow one written so that heavy damping loses no figures)
  const s = Math.sqrt(s2), slow = -w / (z + s), fast = -w * (z + s);
  const p = (v - fast * y) / (slow - fast), q = y - p, es = p * Math.exp(slow * t), ef = q * Math.exp(fast * t);
  return [es + ef, slow * es + fast * ef];
}

type Sample = { t: number; x: number; y: number };

export class VelocityTracker {
  private s: Sample[] = [];

  reset(): void { this.s.length = 0; }

  /** A position of the hand at time `t` (ms). */
  add(t: number, x: number, y = 0): void {
    const s = this.s;
    // drop what has fallen out of the window behind this sample
    while (s.length > 0 && t - s[0].t > VELOCITY_WINDOW_MS) s.shift();
    s.push({ t, x, y });
  }

  /** How many samples the window holds (two or more move). */
  get count(): number { return this.s.length; }

  /** The speed at time `at` (ms), in units per second, per axis. */
  velocity(at: number): { x: number; y: number } {
    const s = this.s;
    while (s.length > 0 && at - s[0].t > VELOCITY_WINDOW_MS) s.shift();
    if (s.length < 2) return { x: 0, y: 0 };
    const first = s[0], last = s[s.length - 1];
    const dt = (at - first.t) / 1000;
    if (!(dt > 0.001)) return { x: 0, y: 0 };
    const clamp = (v: number) => Math.max(-MAX_SPEED, Math.min(MAX_SPEED, v));
    return { x: clamp((last.x - first.x) / dt), y: clamp((last.y - first.y) / dt) };
  }
}

// ── The hand on a motion: `hold(v)` ────────────────────────────────────────
// A Spring or a Momentum held by a hand rests where the hand puts it. The hold
// ends when the gesture it was made in ends (after the gesture's end handler,
// so a handler that sets a new target on release is heard first); a hold made
// outside any gesture ends with the settle it was made in. Then the motion
// resumes at the speed the held value was moving.

/** What a hand can hold: its hold ends through `$release`. */
export interface Holdable { $release(): void }

const held = new Set<Holdable>();
const gestures = new Set<string>();
let settleRelease: ((fn: () => void) => void) | null = null;

/** The settle hook (reactive.ts's afterSettle), installed once by the runtime:
 *  velocity.ts stays a leaf. */
export function provideSettleHook(after: (fn: () => void) => void): void { settleRelease = after; }

/** A gesture of this kind ("drag", "pinch") began: holds made now last until it ends. */
export function gestureBegan(kind: string): void { gestures.add(kind); }

/** A gesture ended, its end handler having run: every hold ends, unless another
 *  gesture is still under way. */
export function gestureEnded(kind: string): void {
  gestures.delete(kind);
  if (gestures.size === 0) releaseHolds();
}

/** Register a hold; outside a gesture, it ends with the current settle. */
export function noteHold(h: Holdable): void {
  const fresh = !held.has(h);
  held.add(h);
  if (fresh && gestures.size === 0) {
    if (settleRelease !== null) settleRelease(() => { if (gestures.size === 0 && held.delete(h)) h.$release(); });
    else queueMicrotask(() => { if (gestures.size === 0 && held.delete(h)) h.$release(); });
  }
}

/** Forget a hold without releasing it (its motion went away). */
export function dropHold(h: Holdable): void { held.delete(h); }

function releaseHolds(): void {
  const all = [...held];
  held.clear();
  for (const h of all) h.$release();
}
