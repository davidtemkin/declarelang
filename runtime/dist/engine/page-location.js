// engine/page-location — the page's address and history, mirrored from the App's `location` and
// `waypoint` (docs/system-design/location.md; main's host-client wirePageLocation).
//
//   ARRIVAL   the URL's fragment is where the program starts (`#bird/kea` → followLink); a page
//             reached by Back or Forward also takes its entry's waypoint.
//   MOVES     a settle that changed `location` or `waypoint` is one history entry: pushed — or
//             replaced, when the program said so (followLink(ref, true)). The fragment is the
//             location (none while it is the declared initial one).
//   BACK      popstate: the entry's waypoint, then its fragment followed (an empty one: the
//             initial location).
//   TITLE     the page's title is the App's appName (the served title while it has none).
//
//   PLACES    where the user was on each entry — the page's scroll and every scrolling pane's —
//             noted as the program leaves it and landed when Back or Forward returns to it
//             (scroll-places.ts); an arrival lands at the top, as the URL says.
import { observe, settle, afterSettle } from "../reactive.js";
import { read, write } from "./values.js";
import { objectOf, handleOf } from "./objects.js";
import { arriveAs, asReachedBy } from "../location.js";
import { scrollPlaces, holdScrollPlaces, dropScrollPlaces } from "./scroll-places.js";
/** THE MOMENT OF LEAVING: the program's first `location` or `waypoint` write of a settle (App's
 *  put), before anything later in that handler moves the page. */
const DEPART = new Map();
const DEPARTED = new Set();
export function departing(h) {
    const f = DEPART.get(h);
    if (f === undefined || DEPARTED.has(h))
        return;
    DEPARTED.add(h);
    afterSettle(() => DEPARTED.delete(h));
    f();
}
/** Tell `f` the moment `root` leaves a location (a tenant's, for its island's `departedPlace`; the
 *  page's own is wirePageLocation's). Returns the undo. */
export function onDepart(root, f) {
    DEPART.set(root, f);
    return () => { if (DEPART.get(root) === f)
        DEPART.delete(root); };
}
/** The next history move's verb: "replace" for one settle, after followLink(ref, true). */
let NEXT_VERB = "push";
export function replaceNextEntry() { NEXT_VERB = "replace"; }
/** The next move's verb, taken (a host that keeps its own history: the GPU's worker). */
export function takeVerb() { const v = NEXT_VERB; NEXT_VERB = "push"; return v; }
const fragmentOf = () => { const h = location.hash; return h.length > 1 ? decodeURIComponent(h.slice(1)) : ""; };
/** One history write. A document whose history cannot be written (an opaque one, about:blank in a
 *  harness) keeps none: the program's place is its own still. */
function writeHistory(verb, state, title, url) {
    // (coordinates, never data: past 64 KB the contract is being broken, and it is said here — before a
    // browser's own limit on what history holds says it cryptically)
    const w = state.declare?.w;
    if (typeof w === "string" && w.length > 64 * 1024)
        console.error("[Declare] waypoint exceeds 64KB — a waypoint is coordinates in the session, not the session's data; derive the data from it instead (guide: URLs, links and history)");
    try {
        if (verb === "push")
            history.pushState(state, title, url);
        else
            history.replaceState(state, title, url);
    }
    catch { /* no history here */ }
}
/** The App's members that say where the user is and where they have been (classes/location.ts). */
const memberOf = (root, name) => { const v = read(root, name); return v == null ? -1 : handleOf(v); };
/** Each App's history host: the page's moves (classes/location.ts reads it). */
export const HOST_OF = new Map();
/** Mirror `root`'s location (address and waypoint) into the page's address and history, and feed
 *  its history what lies either way. Returns the undo. */
export function wirePageLocation(root, initialPlace = "") {
    const L = memberOf(root, "location"), H = memberOf(root, "history");
    const loc = () => L < 0 ? "" : String(read(L, "address") ?? "");
    const step = () => L < 0 ? "" : String(read(L, "waypoint") ?? "");
    const follow = (ref) => {
        const app = objectOf(root);
        if (typeof app.followLink === "function")
            app.followLink(ref);
        else if (L >= 0)
            write(L, "address", ref.slice(1));
    };
    const initial = loc();
    const arrival = performance.getEntriesByType?.("navigation")?.[0]?.type ?? "navigate";
    const declared = () => history.state?.declare;
    const stepOf = () => { const s = declared()?.w; return typeof s === "string" ? s : ""; };
    // arrival: a page opened here — typed, pasted, reloaded — is reached by its address. Walked back
    // into with the browser's buttons it comes back as the user left it, how it was reached included
    const seedStep = arrival === "back_forward" ? stepOf() : "";
    const leftAs = arrival === "back_forward" ? asReachedBy(declared()?.by) : null;
    if (seedStep !== "" && step() !== seedStep && L >= 0)
        arriveAs("address", () => write(L, "waypoint", seedStep));
    // (the URL's fragment wins; else the host's own initial location — a Viewer's opening tab)
    const seed = fragmentOf() || initialPlace;
    if (seed !== "")
        arriveAs("address", () => follow("#" + seed));
    if (leftAs !== null && L >= 0)
        write(L, "reachedBy", leftAs);
    if (seed !== "" || seedStep !== "" || leftAs !== null)
        settle();
    // each entry's place among this app's entries (0 the first): which way a traversal went, and
    // whether app.history can go either way
    let index = typeof declared()?.i === "number" ? declared().i : 0;
    let furthest = index; // the furthest entry Forward can reach (unknown past a reload: here)
    const feed = () => { if (H >= 0)
        write(H, "canGoBack", index > 0), write(H, "canGoForward", index < furthest); };
    if (H >= 0)
        HOST_OF.set(H, { back: () => history.back(), forward: () => history.forward() });
    feed();
    const by = () => L < 0 ? "address" : read(L, "reachedBy");
    const entry = (w, id) => ({ declare: { w, id, i: index, by: by() } });
    const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const seenId = history.state?.declare?.id;
    let entryId = typeof seenId === "string" ? seenId : newId();
    const urlFor = (l) => location.pathname + location.search + (l === initial ? "" : "#" + l);
    let mirrored = loc(), mirroredW = step();
    const syncByReplace = () => {
        const url = urlFor(loc());
        const d = declared();
        if (location.pathname + location.search + location.hash !== url || stepOf() !== step() || d?.id !== entryId || d?.i !== index || d?.by !== by())
            writeHistory("replace", entry(step(), entryId), "", url);
        mirrored = loc();
        mirroredW = step();
        NEXT_VERB = "push";
    };
    syncByReplace();
    // WHERE THE USER WAS, per entry, by its id — kept in sessionStorage, so leaving the site (or
    // reloading) and coming Back finds it. The browser's own restoration runs before the traversal's
    // settle (at the wrong extent): the host owns it.
    if ("scrollRestoration" in history)
        history.scrollRestoration = "manual";
    const PLACES = "declare.places";
    let places = {};
    try {
        places = JSON.parse(sessionStorage.getItem(PLACES) || "{}") || {};
    }
    catch {
        places = {};
    }
    const livePlace = () => ({ s: scrollY, v: scrollPlaces(root) });
    const note = (id, place) => {
        delete places[id];
        places[id] = place; // newest last: the cap drops the oldest
        const ids = Object.keys(places);
        for (let i = 0; i < ids.length - 100; i++)
            delete places[ids[i]];
    };
    const keep = () => {
        note(entryId, livePlace());
        try {
            sessionStorage.setItem(PLACES, JSON.stringify(places));
        }
        catch { /* refused: in-page Back still works */ }
    };
    addEventListener("pagehide", keep);
    let leaving = null;
    DEPART.set(root, () => { if (!popping && (loc() !== mirrored || step() !== mirroredW))
        leaving = livePlace(); });
    const rootTo = (y) => { scrollTo(0, y); return scrollY; };
    const land = (id) => { const p = places[id]; if (p !== undefined)
        holdScrollPlaces(root, p, rootTo); };
    if (arrival === "back_forward" && !seed.includes("@"))
        land(entryId);
    const onUserScroll = () => dropScrollPlaces(root);
    addEventListener("wheel", onUserScroll, { passive: true });
    addEventListener("touchstart", onUserScroll, { passive: true });
    // (a pop's own writes are the entry it arrived at, not a move: the history observer below lets
    // them pass — pushing one would cut off the entries ahead, so Forward would have nowhere to go)
    let popping = false;
    const onPop = (e) => {
        const st = e.state?.declare;
        // the entry just left, noted before anything changes on screen
        note(entryId, livePlace());
        dropScrollPlaces(root);
        entryId = typeof st?.id === "string" ? st.id : newId();
        const w = typeof st?.w === "string" ? st.w : "";
        const to = typeof st?.i === "number" ? st.i : 0;
        const how = to < index ? "back" : "forward";
        index = to;
        furthest = Math.max(furthest, index);
        feed();
        popping = true;
        // the browser may have shown the move itself (Safari's swipe back or forward slides the page)
        const byBrowser = e.hasUAVisualTransition === true;
        try {
            arriveAs(how, () => {
                if (step() !== w && L >= 0)
                    write(L, "waypoint", w);
                follow("#" + (fragmentOf() || initial));
            }, byBrowser);
            settle();
        }
        finally {
            popping = false;
        }
        syncByReplace();
        leaving = null;
        if (!(fragmentOf() || initial).includes("@"))
            land(entryId);
    };
    addEventListener("popstate", onPop);
    // the title
    const served = document.title;
    const title = () => { const n = read(root, "appName"); document.title = typeof n === "string" && n !== "" ? n : served; };
    title();
    const undoTitle = observe(() => read(root, "appName"), title, "page:title");
    // one entry per settle that moved the program
    const undoHistory = observe(() => [loc(), step()], () => {
        if (popping)
            return;
        if (loc() === mirrored && step() === mirroredW)
            return;
        const verb = NEXT_VERB;
        NEXT_VERB = "push";
        if (verb === "replace")
            writeHistory("replace", entry(step(), entryId), "", urlFor(loc()));
        else {
            // the entry left: where it was as the program started to leave it
            note(entryId, leaving ?? livePlace());
            entryId = newId();
            index += 1;
            furthest = index; // a new entry ends what Forward could reach
            writeHistory("push", entry(step(), entryId), "", urlFor(loc()));
            feed();
        }
        leaving = null;
        mirrored = loc();
        mirroredW = step();
    }, "page:history", true);
    return () => {
        removeEventListener("popstate", onPop);
        removeEventListener("pagehide", keep);
        removeEventListener("wheel", onUserScroll);
        removeEventListener("touchstart", onUserScroll);
        DEPART.delete(root);
        undoTitle();
        undoHistory();
        if (H >= 0)
            HOST_OF.delete(H);
    };
}
//# sourceMappingURL=page-location.js.map