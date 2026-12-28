/** Deliver one pointer event, marked as such. */
export declare function inPointer<T>(fn: () => T): T;
export declare function inPointerDispatch(): boolean;
/** The `onHold` handler just run returned false. */
export declare function handOnHold(): void;
/** Did the hold just fired hand its press on? Reading it clears it. */
export declare function takeHoldHandedOn(): boolean;
/** How long a still finger waits before a control under it shows pressed (UIKit's
 *  scroll-view delay). */
export declare const PRESS_LOOK_DELAY = 150;
/** A finger has come down. `ambiguous`: something under it could scroll, so what
 *  it would activate waits for its tap, and its pressed look for a still moment. */
export declare function fingerPressBegins(ambiguous: boolean): void;
/** The finger press is decided: a tap runs what waited, anything else drops it. */
export declare function fingerPressEnds(tapped: boolean): void;
/** Is a finger's press under way (down, and not yet decided as a tap or a move)? */
export declare function fingerPressDown(): boolean;
/** Is a finger down whose press may still turn out to be a scroll? */
export declare function fingerPressUndecided(): boolean;
/** Run `fn` if the finger press under way ends as a tap. */
export declare function onFingerTap(fn: () => void): void;
/** The runtime writes `target`'s offset (an element, or the document for the page). */
export declare function programScrolls(target: object, top: number, left: number): void;
/** Is a scroll of `target` that brought it to (top, left) the runtime's own write? (Asked once per
 *  scroll event: the note is spent.) */
export declare function wasProgramScroll(target: object, top: number, left: number): boolean;
/** Was the last finger press one something under it could scroll? (It stays true
 *  after the press ends: a tap's lift reads it to show the look it withheld.) */
export declare function lastFingerAmbiguous(): boolean;
/** Can the page itself scroll along an axis (it has room)? Where a renderer's
 *  walk reaches the page (dom-backend, scene-walk). `null` where there is no page
 *  to ask — a renderer in a worker (gpu) — and the walk goes by what the page's
 *  own surface declares. */
export declare function pageCanPan(axis: "x" | "y"): boolean | null;
/** Is the pressed look being withheld from an undecided finger? (tracked) */
export declare function pressLookWithheld(): boolean;
