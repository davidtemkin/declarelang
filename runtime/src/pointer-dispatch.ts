// pointer-dispatch — is a pointer event being delivered right now?
//
// Focus moved by a program is shown, as Tab's is (focus.ts): the control is
// scrolled into view, clear of pinned chrome. Focus taken by a press is not —
// the person is pointing at it already. The difference is whether a pointer
// event is being delivered when the focus moves; the view's input sink says so.

let depth = 0;

/** Deliver one pointer event, marked as such. */
export function inPointer<T>(fn: () => T): T {
  depth++;
  try { return fn(); } finally { depth--; }
}

export function inPointerDispatch(): boolean { return depth > 0; }

// A HOLD TAKES THE PRESS. A press held long enough to fire `onHold` is that
// gesture, as on a phone: its release does not also tap. A hold handler that
// returns false hands the press on, and the release taps as it would have.
let holdHandedOn = false;
/** The `onHold` handler just run returned false. */
export function handOnHold(): void { holdHandedOn = true; }
/** Did the hold just fired hand its press on? Reading it clears it. */
export function takeHoldHandedOn(): boolean { const v = holdHandedOn; holdHandedOn = false; return v; }

// A FINGER'S PRESS MAY NOT BE A PRESS. A mouse press is a click from the moment
// it lands; a finger's may turn into a scroll, when something under it could
// scroll. iOS's rule, which the web's follows (a tap's mouse events come only
// after the lift): a control under such a finger does not act on its landing.
// What the press would activate waits for the tap, and its pressed look for a
// still moment; a scroll cancels both. A finger nothing could scroll from (a
// toolbar that holds still, a game's surface, a view that claims the gesture)
// is decided as it lands, and acts at once. input.ts judges each landing and
// says when it is decided; focus.ts and view.ts wait; interaction.ts withholds
// the look. The raw events (onPointerDown, onTouchStart) are never held.
import { Cell } from "./reactive.js";

let undecided = false;
let atTap: Array<() => void> = [];
let fingerDown = false;
let lookHeld = false;
let lastAmbiguous = false;
let lookTimer: ReturnType<typeof setTimeout> | null = null;
const LOOK = new Cell();
/** How long a still finger waits before a control under it shows pressed (UIKit's
 *  scroll-view delay). */
export const PRESS_LOOK_DELAY = 150;

function holdLook(on: boolean): void {
  if (lookTimer !== null) { clearTimeout(lookTimer); lookTimer = null; }
  if (lookHeld !== on) { lookHeld = on; LOOK.changed(); }
}

/** A finger has come down. `ambiguous`: something under it could scroll, so what
 *  it would activate waits for its tap, and its pressed look for a still moment. */
export function fingerPressBegins(ambiguous: boolean): void {
  atTap = [];
  fingerDown = true;
  undecided = ambiguous;
  lastAmbiguous = ambiguous;
  holdLook(ambiguous);
  if (ambiguous) lookTimer = setTimeout(() => { lookTimer = null; if (lookHeld) { lookHeld = false; LOOK.changed(); } }, PRESS_LOOK_DELAY);
}
/** The finger press is decided: a tap runs what waited, anything else drops it. */
export function fingerPressEnds(tapped: boolean): void {
  holdLook(false);
  fingerDown = false;
  const q = atTap;
  undecided = false;
  atTap = [];
  if (tapped) for (const f of q) f();
}
/** Is a finger's press under way (down, and not yet decided as a tap or a move)? */
export function fingerPressDown(): boolean { return fingerDown; }
/** Is a finger down whose press may still turn out to be a scroll? */
export function fingerPressUndecided(): boolean { return undecided; }
/** Run `fn` if the finger press under way ends as a tap. */
export function onFingerTap(fn: () => void): void { atTap.push(fn); }
// THE PROGRAM'S OWN SCROLL. An offset the runtime writes — keeping the reader's place as content
// above it changes size, a scroll request, an offset put back — moves the pane under a finger
// that has not moved, and its scroll event is not the browser taking the finger's gesture
// (input.ts). Each write notes the offset it asked for; the scroll event that brings the pane
// there is the program's. (A glide's intermediate offsets are not noted: a press under a glide
// the program started is still taken by it.)
const PROGRAM_SCROLL = new WeakMap<object, { top: number; left: number }>();
/** The runtime writes `target`'s offset (an element, or the document for the page). */
export function programScrolls(target: object, top: number, left: number): void { PROGRAM_SCROLL.set(target, { top, left }); }
/** Is a scroll of `target` that brought it to (top, left) the runtime's own write? (Asked once per
 *  scroll event: the note is spent.) */
export function wasProgramScroll(target: object, top: number, left: number): boolean {
  const w = PROGRAM_SCROLL.get(target);
  if (w === undefined) return false;
  PROGRAM_SCROLL.delete(target);
  return Math.abs(w.top - top) <= 1 && Math.abs(w.left - left) <= 1;
}

/** Was the last finger press one something under it could scroll? (It stays true
 *  after the press ends: a tap's lift reads it to show the look it withheld.) */
export function lastFingerAmbiguous(): boolean { return lastAmbiguous; }

/** Can the page itself scroll along an axis (it has room)? Where a renderer's
 *  walk reaches the page (dom-backend, scene-walk). `null` where there is no page
 *  to ask — a renderer in a worker (gpu) — and the walk goes by what the page's
 *  own surface declares. */
export function pageCanPan(axis: "x" | "y"): boolean | null {
  if (typeof document === "undefined") return null;
  const se = (document as { scrollingElement?: Element | null }).scrollingElement;
  if (se == null || typeof se.scrollHeight !== "number") return null;
  return axis === "y" ? se.scrollHeight > se.clientHeight + 1 : se.scrollWidth > se.clientWidth + 1;
}

/** Is the pressed look being withheld from an undecided finger? (tracked) */
export function pressLookWithheld(): boolean { LOOK.track(); return lookHeld; }
