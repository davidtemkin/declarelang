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
import { objectOf } from "./objects.js";
import type { Handle } from "./store.js";
import { scrollPlaces, holdScrollPlaces, dropScrollPlaces, type Place } from "./scroll-places.js";

/** THE MOMENT OF LEAVING: the program's first `location` or `waypoint` write of a settle (App's
 *  put), before anything later in that handler moves the page. */
const DEPART = new Map<Handle, () => void>();
const DEPARTED = new Set<Handle>();
export function departing(h: Handle): void {
  const f = DEPART.get(h);
  if (f === undefined || DEPARTED.has(h)) return;
  DEPARTED.add(h);
  afterSettle(() => DEPARTED.delete(h));
  f();
}

/** Tell `f` the moment `root` leaves a location (a tenant's, for its island's `departedPlace`; the
 *  page's own is wirePageLocation's). Returns the undo. */
export function onDepart(root: Handle, f: () => void): () => void {
  DEPART.set(root, f);
  return () => { if (DEPART.get(root) === f) DEPART.delete(root); };
}

/** The next history move's verb: "replace" for one settle, after followLink(ref, true). */
let NEXT_VERB: "push" | "replace" = "push";
export function replaceNextEntry(): void { NEXT_VERB = "replace"; }
/** The next move's verb, taken (a host that keeps its own history: the GPU's worker). */
export function takeVerb(): "push" | "replace" { const v = NEXT_VERB; NEXT_VERB = "push"; return v; }

const fragmentOf = (): string => { const h = location.hash; return h.length > 1 ? decodeURIComponent(h.slice(1)) : ""; };

/** One history write. A document whose history cannot be written (an opaque one, about:blank in a
 *  harness) keeps none: the program's place is its own still. */
function writeHistory(verb: "push" | "replace", state: object, title: string, url: string): void {
  // (coordinates, never data: past 64 KB the contract is being broken, and it is said here — before a
  // browser's own limit on what history holds says it cryptically)
  const w = (state as { declare?: { w?: unknown } }).declare?.w;
  if (typeof w === "string" && w.length > 64 * 1024)
    console.error("[Declare] waypoint exceeds 64KB — a waypoint is coordinates in the session, not the session's data; derive the data from it instead (guide: URLs, links and history)");
  try { if (verb === "push") history.pushState(state, title, url); else history.replaceState(state, title, url); } catch { /* no history here */ }
}

/** Mirror `root`'s location and waypoint into the page's address and history. Returns the undo. */
export function wirePageLocation(root: Handle, initialPlace = ""): () => void {
  const loc = (): string => String(read(root, "location") ?? "");
  const step = (): string => String(read(root, "waypoint") ?? "");
  const follow = (ref: string): void => {
    const app = objectOf(root) as unknown as { followLink?: (r: string) => void };
    if (typeof app.followLink === "function") app.followLink(ref); else write(root, "location", ref.slice(1));
  };
  const initial = loc();
  const arrival = (performance.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined)?.type ?? "navigate";
  const stepOf = (): string => { const s = (history.state as { declare?: { w?: unknown } } | null)?.declare?.w; return typeof s === "string" ? s : ""; };
  // arrival: Back/Forward's waypoint, and the fragment
  const seedStep = arrival === "back_forward" ? stepOf() : "";
  if (seedStep !== "" && step() !== seedStep) write(root, "waypoint", seedStep);
  // (the URL's fragment wins; else the host's own initial location — a Viewer's opening tab)
  const seed = fragmentOf() || initialPlace;
  if (seed !== "") follow("#" + seed);
  if (seed !== "" || seedStep !== "") settle();

  const entry = (w: string, id: string): object => ({ declare: { w, id } });
  const newId = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const seenId = (history.state as { declare?: { id?: unknown } } | null)?.declare?.id;
  let entryId: string = typeof seenId === "string" ? seenId : newId();
  const urlFor = (l: string): string => location.pathname + location.search + (l === initial ? "" : "#" + l);
  let mirrored = loc(), mirroredW = step();
  const syncByReplace = (): void => {
    const url = urlFor(loc());
    if (location.pathname + location.search + location.hash !== url || stepOf() !== step() || (history.state as { declare?: { id?: unknown } } | null)?.declare?.id !== entryId)
      writeHistory("replace", entry(step(), entryId), "", url);
    mirrored = loc(); mirroredW = step();
    NEXT_VERB = "push";
  };
  syncByReplace();

  // WHERE THE USER WAS, per entry, by its id — kept in sessionStorage, so leaving the site (or
  // reloading) and coming Back finds it. The browser's own restoration runs before the traversal's
  // settle (at the wrong extent): the host owns it.
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  const PLACES = "declare.places";
  let places: Record<string, Place> = {};
  try { places = JSON.parse(sessionStorage.getItem(PLACES) || "{}") || {}; } catch { places = {}; }
  const livePlace = (): Place => ({ s: scrollY, v: scrollPlaces(root) });
  const note = (id: string, place: Place): void => {
    delete places[id];
    places[id] = place;                                   // newest last: the cap drops the oldest
    const ids = Object.keys(places);
    for (let i = 0; i < ids.length - 100; i++) delete places[ids[i]!];
  };
  const keep = (): void => {
    note(entryId, livePlace());
    try { sessionStorage.setItem(PLACES, JSON.stringify(places)); } catch { /* refused: in-page Back still works */ }
  };
  addEventListener("pagehide", keep);
  let leaving: Place | null = null;
  DEPART.set(root, () => { if (!popping && (loc() !== mirrored || step() !== mirroredW)) leaving = livePlace(); });
  const rootTo = (y: number): number => { scrollTo(0, y); return scrollY; };
  const land = (id: string): void => { const p = places[id]; if (p !== undefined) holdScrollPlaces(root, p, rootTo); };
  if (arrival === "back_forward" && !seed.includes("@")) land(entryId);
  const onUserScroll = (): void => dropScrollPlaces(root);
  addEventListener("wheel", onUserScroll, { passive: true });
  addEventListener("touchstart", onUserScroll, { passive: true });

  // (a pop's own writes are the entry it arrived at, not a move: the history observer below lets
  // them pass — pushing one would cut off the entries ahead, so Forward would have nowhere to go)
  let popping = false;
  const onPop = (e: PopStateEvent): void => {
    const st = (e.state as { declare?: { id?: unknown; w?: unknown } } | null)?.declare;
    // the entry just left, noted before anything changes on screen
    note(entryId, livePlace());
    dropScrollPlaces(root);
    entryId = typeof st?.id === "string" ? st.id : newId();
    const w = typeof st?.w === "string" ? st.w : "";
    popping = true;
    try {
      if (step() !== w) write(root, "waypoint", w);
      follow("#" + (fragmentOf() || initial));
      settle();
    } finally { popping = false; }
    syncByReplace();
    leaving = null;
    if (!(fragmentOf() || initial).includes("@")) land(entryId);
  };
  addEventListener("popstate", onPop);

  // the title
  const served = document.title;
  const title = (): void => { const n = read(root, "appName"); document.title = typeof n === "string" && n !== "" ? n : served; };
  title();
  const undoTitle = observe(() => read(root, "appName"), title, "page:title");

  // one entry per settle that moved the program
  const undoHistory = observe(() => [loc(), step()], () => {
    if (popping) return;
    if (loc() === mirrored && step() === mirroredW) return;
    const verb = NEXT_VERB;
    NEXT_VERB = "push";
    if (verb === "replace") writeHistory("replace", entry(step(), entryId), "", urlFor(loc()));
    else {
      // the entry left: where it was as the program started to leave it
      note(entryId, leaving ?? livePlace());
      entryId = newId();
      writeHistory("push", entry(step(), entryId), "", urlFor(loc()));
    }
    leaving = null;
    mirrored = loc(); mirroredW = step();
  }, "page:history", true);

  return () => {
    removeEventListener("popstate", onPop); removeEventListener("pagehide", keep);
    removeEventListener("wheel", onUserScroll); removeEventListener("touchstart", onUserScroll);
    DEPART.delete(root); undoTitle(); undoHistory();
  };
}
