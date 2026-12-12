import { type Homography } from "./projective.js";
import { type Affine } from "./affine.js";
/** Every live Declare transform on an element (dom-backend writes them), and how many there are:
 *  none — almost every app, almost all the time — is the untouched fast path. */
export declare const TRANSFORMS: WeakMap<HTMLElement, {
    m: Affine;
    tx: number;
    ty: number;
    h?: Homography;
}>;
export declare const TX: {
    live: number;
};
/** Is any live declare transform on el's ancestor chain (self included)? */
export declare function declareTransformed(el: HTMLElement): boolean;
/** Client point → el's view-local (pre-transform layout) coordinates.
 *  Exported for the embedded-app environment wiring (boot.ts): an island's
 *  box-relative pointer must come through the same inversion, or a child app
 *  inside a transformed host subtree hears skewed coordinates. */
export declare function localPoint(el: HTMLElement, cx: number, cy: number): {
    x: number;
    y: number;
};
export declare function throughTransforms(el: HTMLElement, cx: number, cy: number): {
    x: number;
    y: number;
};
/** THE USER'S SCROLL, reported as one fact (`userScrolling`): true from the first
 *  movement until the scroll is completely over — the finger lifted or the
 *  scrollbar thumb let go, and any momentum after it come to rest. A finger
 *  resting on the pane partway through is still scrolling.
 *
 *  `scrollend` says exactly that where the browser has it (CSSOM View: a user
 *  gesture is not complete "until pointers or keys have released", and
 *  momentum is a pending update), so a touch, thumb or keyboard scroll ends on
 *  it alone — a long backstop keeps the fact from sticking if it never comes
 *  (a pane hidden mid-scroll). Two things it cannot settle:
 *
 *  - THE WHEEL HAS NO END: a wheel stream — trackpad momentum
 *    especially — is a decaying series of events, and discrete wheel input
 *    gets a `scrollend` after every event. So a wheel event marks the stream
 *    live, and nothing ends it until WHEEL_QUIET ms pass with no wheel — the
 *    Mac host's rule for a plain wheel. (`WheelEvent.momentum`, specified in
 *    2026, would let the fingers' part be told from the momentum's.)
 *  - A BROWSER WITHOUT `scrollend` (Safari before 26.2): touch events still
 *    report the finger, so a touch holds the fact until it lifts; a thumb or
 *    trackpad falls back to QUIET ms without movement.
 *
 *  The platform's report of its own process; the program reads it, never sets it. */
export interface ScrollWatch {
    /** Stop watching (the fact settles false). */
    stop(): void;
    /** This user's scroll began under a finger (touch) — where a scroll-offset
     *  write mid-gesture stops the browser's momentum (scroll-anchor defers). */
    touchDriven(): boolean;
    /** A hand is on the scrollbar (pressed, not yet released). */
    barHeld(): boolean;
    /** The PROGRAM is about to move this scroller (a request, a glide): the
     *  scroll events it causes are not the user's scroll. The mark lasts until
     *  that motion ends (`scrollend`, or a quiet spell), and a wheel or a touch
     *  ends it at once — the user has taken the scroller back. */
    program(): void;
}
export declare function watchScrolling(target: HTMLElement | Window, report: (active: boolean) => void): ScrollWatch;
export declare function setPageScrollWatch(w: ScrollWatch): void;
export declare function pageScrollWatch(): ScrollWatch | null;
