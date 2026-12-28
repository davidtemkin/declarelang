// The render seam — the single boundary between the view model and whatever
// draws it. This is Declare's answer to LZX's view→"sprite" contract, kept but
// cleaned of Flash-era baggage (no frames/play, rotation/scale, capability
// probing, or Flash a11y attributes).
//
// Two implementations sit behind it: the DOM backend (dom-backend.ts, R0) and
// the Canvas backend (R1). A View talks only to a Surface and never learns
// which one it has; the runtime injects the backend, so the application never
// names a substrate (APPROACH §4) — the property that lets a later optimizing
// runtime choose a backend per view / per hierarchy.
/** The reference schemes a link may carry (location.md §0.4): the app's own
 *  fragment, the web's, mail, a phone's (a call, a message), or a relative path — never javascript:/data:.
 *  Shared by BOTH enforcement points: App.followLink (the operation), and the
 *  realization seam (a disallowed scheme never becomes an href, so the native
 *  paths that bypass follow — copy-link, middle-click — stay shut too). */
export function allowedRef(ref) {
    if (ref.startsWith("#"))
        return true;
    const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(ref);
    if (m === null)
        return true; // relative path
    const scheme = m[1].toLowerCase();
    return scheme === "http" || scheme === "https" || scheme === "mailto" || scheme === "tel" || scheme === "sms";
}
/** Is `ref` one a link may not carry? Said once each: the link goes nowhere, and nothing else would say so. */
const REFUSED = new Set();
export function refusedRef(ref) {
    if (allowedRef(ref))
        return false;
    const scheme = ref.slice(0, ref.indexOf(":") + 1);
    if (!REFUSED.has(scheme)) {
        REFUSED.add(scheme);
        console.error(`[Declare] a link may not carry ${scheme} — it goes nowhere. It takes http:, https:, mailto:, tel:, sms:, a path, or #a place in the program`);
    }
    return true;
}
/** True for a node that holds other nodes or boxes — not a run-bearing block. */
export function isStructural(n) {
    return n.tag === "list" || n.tag === "quote" || n.tag === "rule" || n.tag === "code" || n.tag === "table";
}
export const POINTER_TYPES = ["pointerDown", "pointerUp", "click", "doubleClick", "pointerMove", "dragStart", "drag", "dragEnd", "pointerOver", "pointerOut", "hold", "contextMenu", "touchStart", "touchMove", "touchEnd", "touchCancel", "pinchStart", "pinch", "pinchEnd", "wheel"];
/** The raw-touch member of the family: declaring one of these is a view's
 *  statement that it owns multi-finger gestures in its subtree (the backend
 *  then stops the browser from claiming them — dom-backend setGestureOwner). */
export const TOUCH_TYPES = ["touchStart", "touchMove", "touchEnd", "touchCancel"];
/** The recognized two-finger family (compositing.md §II.2): declaring any of
 *  these IS the claim of the two-finger gesture over that subtree — realized
 *  as `touch-action: pan-x pan-y` (single-finger pan stays the page's; only
 *  pinch retires — the same narrowing `claim = x` performs for drags). */
export const PINCH_TYPES = ["pinchStart", "pinch", "pinchEnd"];
const islandSinks = new Set();
const liveIslands = new Map();
/** @internal Backends call this from setEmbed (mark, re-mark, or clear). */
export function notifyIslandSlot(ev) {
    // an island torn down without clearing its slot leaves as the next one comes
    for (const v of liveIslands.keys())
        if (v.$tornDown === true)
            liveIslands.delete(v);
    if (ev.slot === "")
        liveIslands.delete(ev.view);
    else
        liveIslands.set(ev.view, ev);
    // a cleared slot is heard too: the host ends the program the island hosted
    for (const s of islandSinks)
        s(ev);
}
/** Register an island sink — one per booting host, and a page may boot several
 *  apps, so this is a set: every sink hears every slot and scopes itself.
 *  Replays the live islands immediately; returns the unregister. */
export function onIslandSlot(cb) {
    islandSinks.add(cb);
    for (const ev of liveIslands.values())
        cb(ev);
    return () => islandSinks.delete(cb);
}
//# sourceMappingURL=backend.js.map