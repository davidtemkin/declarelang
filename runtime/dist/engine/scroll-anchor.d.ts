import { type Handle } from "./store.js";
export declare function provideWindowedTest(f: (h: Handle) => boolean): void;
/** A correction from outside the anchor (a windowed list keeping its reader's place): the offset,
 *  written straight to the surface. */
export declare function correctScroll(s: Handle, y: number): void;
/** How many times the program has asked `s` for a place: a correction booked before one, to keep the
 *  place it had, is not made after it. */
export declare const requestsOf: (s: Handle) => number;
/** How a correction reaches the surface (classes/view.ts: a pane not shown yet holds it). */
export declare function provideScrollPut(f: (h: Handle, y: number) => void): void;
/** Install the anchor on a scroller (idempotent). */
export declare function installScrollAnchor(s: Handle): void;
/** An end pane held at its end, or a pane just sent to it: the anchor puts it at the new end whenever the content moves, so
 *  nothing inside it compensates the offset as well (window.ts' estimate corrections stand down). */
export declare function heldAtEnd(s: Handle): boolean;
/** An end pane whose reader is at its end, whatever its offset says this moment: not opened yet
 *  (the anchor opens it at its end), or still where the anchor last put it. A windowed list inside
 *  reads its rows there, not at the offset the pane is about to leave. */
export declare function readsAtEnd(s: Handle): boolean;
/** A program request: to the far end, it is travelling — an end pane keeps following while it gets
 *  there (and a pane already there has arrived); past the end of the content as it is now, it waits
 *  for the content to reach it; anything later supersedes either (classes/view.ts scrollTo). */
export declare function noteScrollRequest(s: Handle, y: number, glides?: boolean): void;
/** The reader has taken the pane: a request still waiting for its content is let go. */
export declare function dropWaitingScroll(s: Handle): void;
