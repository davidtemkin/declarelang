// location — how the user reached where they are: `reachedBy` on `app.location`.
//
// A host (engine/page-location.ts, the Mac host, the GPU shell, an island) writes the coordinates
// inside `arriveAs`, naming how; any other write is the program's own move, a follow.
// (The classes themselves, Location and History: classes/location.ts.)
let arriving = null;
let byBrowser = false;
/** Write the coordinates as a host or the runtime arriving `how`: what `fn` writes is reached that
 *  way. A write outside one is the program's own move. `animatedByBrowser`: the browser animated this
 *  move itself, with its own transition (Safari's swipe back or forward). */
export function arriveAs(how, fn, animatedByBrowser = false) {
    const was = arriving, wasBy = byBrowser;
    arriving = how;
    byBrowser = animatedByBrowser;
    try {
        return fn();
    }
    finally {
        arriving = was;
        byBrowser = wasBy;
    }
}
/** Whether the browser animated the move now being written (false outside arriveAs). */
export function arrivingAnimated() { return arriving !== null && byBrowser; }
/** How the coordinates now being written are reached ("follow" outside arriveAs). */
export function arrivingAs() { return arriving ?? "follow"; }
/** A stored value that names a way of arriving, or null. */
export function asReachedBy(v) {
    return v === "follow" || v === "address" || v === "back" || v === "forward" ? v : null;
}
//# sourceMappingURL=location.js.map