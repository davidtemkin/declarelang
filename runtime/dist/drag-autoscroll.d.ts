import type { View } from "./view-types.js";
/** The view being dragged right now, if any (the anchor skips it). */
export declare function draggingView(): View | null;
/** Is a drag's edge scrolling moving a scroller now? A scroll under the drag's
 *  finger is then the program's, not the user's (dom-backend watchScrolling)
 *  and not the browser taking the gesture (input.ts takeover). */
export declare function dragScrolling(): boolean;
/** A drag began on `view`: note its parent's frame and its scrollers' offsets. */
export declare function dragStarted(view: View): void;
/** The payload's deltas, per R4, from the root-space travel the router reports,
 *  and the hand's speed: `velocityX`/`velocityY` in that frame's units per second,
 *  and `predictedDeltaX`/`predictedDeltaY`, the travel a throw would come to rest
 *  at if it coasted as a scroll does (deltaX + velocityX / k). */
export declare function dragDeltas(view: View, extra: Record<string, unknown> | undefined, type?: string): Record<string, unknown>;
/** A drag move reached `view` at root point (x, y). */
export declare function dragMoved(view: View, x: number, y: number, extra: Record<string, unknown> | undefined, redeliver: (x: number, y: number, extra: Record<string, unknown> | undefined) => void): void;
/** The press ended (released or canceled): stop. */
export declare function dragEnded(): void;
