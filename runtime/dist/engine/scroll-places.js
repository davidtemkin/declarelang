// engine/scroll-places — where the user was, for Back to return to (main's scroll-places.ts, over
// the engine's views; the division of labor is the same). The host keeps each history entry's
// place — the root's scroll and every scrolling pane's offset, by path — noted the moment the
// program leaves the entry (its first `location`/`waypoint` write of a settle, before anything
// later in that handler moves the page), and hands it back when a traversal arrives. Landing is
// an intent: held, tried once a frame until the content can hold each offset (for at most two
// seconds), dropped by the user's first scroll.
import { drawn } from "../view-facts.js";
import { kids, tmplOf } from "./store.js";
import { objectOf } from "./objects.js";
import { pathOf, findPath } from "../node-path.js";
import { handleOf } from "./objects.js";
import { afterSettle } from "../reactive.js";
import { RD } from "./host.js";
/** Every shown scrolling pane under `root` that is off its origin: path → y, or [x, y]. */
export function scrollPlaces(root) {
    const app = objectOf(root), out = {};
    const walk = (h) => {
        for (const k of kids[h] ?? []) {
            if (tmplOf[k]?.cls.family !== "view")
                continue;
            const v = objectOf(k);
            if (!drawn(v))
                continue;
            if (v.scrolls !== "none" && v.scrolls != null && (v.scrollY !== 0 || v.scrollX !== 0))
                out[pathOf(app, v)] = v.scrollX !== 0 ? [v.scrollX, v.scrollY] : v.scrollY;
            walk(k);
        }
    };
    walk(root);
    return out;
}
const HELD = new Map();
/** Land `place` once the traversal's settle closes. A pane the place leaves out goes to its top. */
export function holdScrollPlaces(root, place, rootTo) {
    const panes = new Map();
    for (const path of Object.keys(scrollPlaces(root)))
        panes.set(path, [0, 0]);
    for (const [path, at] of Object.entries(place.v ?? {}))
        panes.set(path, typeof at === "number" ? [0, at] : at);
    const h = { panes, root: typeof place.s === "number" && rootTo !== null ? place.s : null, rootTo, frames: 120 };
    HELD.set(root, h);
    afterSettle(() => land(root, h));
}
export function dropScrollPlaces(root) { HELD.delete(root); }
function land(root, h) {
    if (HELD.get(root) !== h)
        return;
    const last = h.frames-- <= 0;
    if (h.root !== null && Math.abs(h.rootTo(h.root) - h.root) < 1)
        h.root = null;
    const app = objectOf(root);
    for (const [path, [x, y]] of h.panes) {
        const o = findPath(app, path);
        const k = o === null ? -1 : handleOf(o);
        if (k < 0 || tmplOf[k]?.cls.family !== "view")
            continue; // not built yet
        const v = o;
        if (Math.abs(v.scrollY - y) < 1 && Math.abs(v.scrollX - x) < 1) {
            h.panes.delete(path);
            continue;
        }
        // only once the content can hold the offset (or, at the end, what it can hold)
        if (last || ((y <= 0 || v.contentHeight - v.height >= y - 1) && (x <= 0 || v.contentWidth - v.width >= x - 1))) {
            if (Math.abs(v.scrollY - y) >= 1)
                RD.scrollToY?.(k, y);
            if (Math.abs(v.scrollX - x) >= 1)
                RD.scrollToX?.(k, x);
        }
    }
    if (last || (h.root === null && h.panes.size === 0)) {
        HELD.delete(root);
        return;
    }
    requestAnimationFrame(() => land(root, h));
}
//# sourceMappingURL=scroll-places.js.map