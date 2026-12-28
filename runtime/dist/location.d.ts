export type ReachedBy = "follow" | "address" | "back" | "forward";
/** Write the coordinates as a host or the runtime arriving `how`: what `fn` writes is reached that
 *  way. A write outside one is the program's own move. `animatedByBrowser`: the browser animated this
 *  move itself, with its own transition (Safari's swipe back or forward). */
export declare function arriveAs<T>(how: ReachedBy, fn: () => T, animatedByBrowser?: boolean): T;
/** Whether the browser animated the move now being written (false outside arriveAs). */
export declare function arrivingAnimated(): boolean;
/** How the coordinates now being written are reached ("follow" outside arriveAs). */
export declare function arrivingAs(): ReachedBy;
/** A stored value that names a way of arriving, or null. */
export declare function asReachedBy(v: unknown): ReachedBy | null;
/** What a host gives `app.history` to move with: its own back and forward. */
export interface HistoryHost {
    back(): void;
    forward(): void;
}
