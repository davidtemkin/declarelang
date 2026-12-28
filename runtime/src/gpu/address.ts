// address — where the app is (app.location's address and waypoint) and the page's history, across the worker.
//
// browser/host-client.js keeps the pair and the browser's history in step on the DOM and
// canvas renderers (docs/system-design/location.md). Under render=gpu the app lives in this
// worker and history on the page, so the same rules run here and the page carries out the
// history verbs (shell.ts): the URL's fragment carries the address, the entry's state object
// the step; one entry per settle that changed either; a clean URL at the declared initial;
// an ARRIVAL rebuilds from the URL, a TRAVERSAL restores the entry's pair; Back and Forward
// write both back through `followLink`. Where the user was on each entry (its scroll places) is
// noted when the app leaves the entry and landed when a traversal comes back to it; the table
// lives in the page's sessionStorage (the shell keeps it), so a reload and Back still find it.

import { observe, settle } from "../reactive.js";
import { arriveAs, asReachedBy, type ReachedBy } from "../location.js";
import { setHistoryHost } from "../classes/location.js";
import { handleOf } from "../engine/objects.js";

/** Where the reader was on each entry, kept and restored (the object model's scroll-places.ts);
 *  a runtime without them passes none. */
export type Place = unknown;
export interface Places {
  live(app: unknown): Place;
  hold(app: unknown, p: Place, rootTo: (y: number) => number): void;
  drop(app: unknown): void;
}
/** The program asked its next move to replace the entry, not add one (taken once). */
export type NextVerb = () => "push" | "replace";

export interface AddressSeed {
  /** The page's fragment, decoded, without the '#'. */
  fragment: string;
  /** history.state when the page booted. */
  state: unknown;
  /** The document was entered by Back or Forward (PerformanceNavigationTiming). */
  traversed: boolean;
  /** Where the user was on each entry, from the page's sessionStorage. */
  places?: Record<string, Place>;
}

interface App {
  location: { address: string; waypoint: string; reachedBy: ReachedBy; $restore(how: ReachedBy): void };
  history: { $feed(back: boolean, forward: boolean): void };
  followLink?: (ref: string) => void;
  $pendingHistoryVerb?: string;
  scrollY: number;
  scrollTo?: (y: number) => void;
  $onDepart?: (() => void) | null;
  $cancelReveal?: () => void;
}

type Post = (m: { t: string } & Record<string, unknown>) => void;

const stepOf = (state: unknown): string => {
  const w = (state as { declare?: { w?: unknown } } | null)?.declare?.w;
  return typeof w === "string" ? w : "";
};
const indexOf = (state: unknown): number => {
  const i = (state as { declare?: { i?: unknown } } | null)?.declare?.i;
  return typeof i === "number" ? i : 0;
};
const idOf = (state: unknown): string | null => {
  const id = (state as { declare?: { id?: unknown } } | null)?.declare?.id;
  return typeof id === "string" ? id : null;
};
const newId = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** Before the first settle: the step, then the address, from the page (host-client's seed). */
export function seedAddress(app: App, seed: AddressSeed): string {
  const here = app.location;
  const initial = here.address;
  const step = seed.traversed ? stepOf(seed.state) : "";
  // a page opened here arrives by its address; walked back into with the browser's
  // buttons, the entry comes back as the user left it, how it was reached included
  const how: ReachedBy = "address";
  const leftAs = seed.traversed ? asReachedBy((seed.state as { declare?: { by?: unknown } } | null)?.declare?.by) : null;
  arriveAs(how, () => {
    if (step !== "" && here.waypoint !== step) here.waypoint = step;
    if (seed.fragment) {
      if (typeof app.followLink === "function") app.followLink("#" + seed.fragment);
      else here.address = seed.fragment;
    }
  });
  if (leftAs !== null) here.$restore(leftAs);
  if (seed.fragment || step !== "" || leftAs !== null) settle();
  return initial;
}

/** After mount: the mirror outward per settle, and Back/Forward inward (`pop`). */
export function wireAddress(app: App, initial: string, seed: AddressSeed, post: Post, places$: Places | null = null, nextVerb: NextVerb | null = null): { pop(state: unknown, fragment: string): void; userScrolled(): void; keep(): void } {
  const here = app.location;
  let entryId = idOf(seed.state) ?? newId();
  // this entry's place among the app's own (0 the first), and the furthest Forward reaches
  let index = indexOf(seed.state);
  let furthest = index;
  const feed = (): void => app.history.$feed(index > 0, index < furthest);
  setHistoryHost(handleOf(app.history), { back: () => post({ t: "move", dir: -1 }), forward: () => post({ t: "move", dir: 1 }) });
  feed();
  // where the user was, per entry: here the root is the app's own scroll
  const places: Record<string, Place> = { ...(seed.places ?? {}) };
  const live = (): Place => ({ s: app.scrollY, v: places$?.live(app) ?? null });
  const dropPlaces = (): void => { places$?.drop(app); };
  const verbNow = (): "push" | "replace" => {
    if (nextVerb !== null) return nextVerb();
    const v = app.$pendingHistoryVerb === "replace" ? "replace" : "push";
    if (app.$pendingHistoryVerb !== undefined) app.$pendingHistoryVerb = "push";
    return v;
  };
  const note = (id: string, place: Place): void => {
    delete places[id];
    places[id] = place;                                   // newest last, so the cap drops the oldest
    const ids = Object.keys(places);
    for (let i = 0; i < ids.length - 100; i++) delete places[ids[i]];
    post({ t: "places", places });
  };
  const rootTo = (y: number): number => { app.scrollTo?.(y); return app.scrollY; };
  const land = (id: string): void => { const p = places[id]; if (p && places$ !== null) places$.hold(app, p, rootTo); };
  // the app's first location or waypoint write of a settle is the moment it leaves the entry
  let departing: Place | null = null;
  app.$onDepart = () => { departing = live(); };
  let mirrored = here.address, mirroredW = here.waypoint;
  const entry = (): Record<string, unknown> => ({ declare: { w: here.waypoint, id: entryId, i: index, by: here.reachedBy } });
  const frag = (loc: string): string => (loc === initial ? "" : "#" + loc);
  const replace = (): void => {
    post({ t: "history", verb: "replace", state: entry(), frag: frag(here.address) });
    mirrored = here.address; mirroredW = here.waypoint;
    if (app.$pendingHistoryVerb !== undefined) app.$pendingHistoryVerb = "push";
  };
  replace();
  let traversing = false;
  observe(() => [here.address, here.waypoint], () => {
    if (traversing || (here.address === mirrored && here.waypoint === mirroredW)) return;
    const verb = verbNow();
    if (here.waypoint.length > 64 * 1024)
      console.error("[Declare] waypoint exceeds 64KB — a waypoint is coordinates in the session, not the session's data; derive the data from it instead (guide: URLs, links and history)");
    dropPlaces();                                      // the app moved on: no late landing
    if (verb === "push") { note(entryId, departing ?? live()); entryId = newId(); index += 1; furthest = index; feed(); }
    departing = null;
    post({ t: "history", verb, state: entry(), frag: frag(here.address) });
    mirrored = here.address; mirroredW = here.waypoint;
  }, "gpu:history");
  // a traversal into this document lands where the user left the entry (an @name reveal,
  // which is in the URL, lands instead)
  if (seed.traversed && seed.fragment.indexOf("@") < 0) land(entryId);
  return {
    // A traversal: the place just left noted, the step, then the address through followLink;
    // whatever followLink decides is squared to this entry by replace — a traversal never pushes.
    pop(state: unknown, fragment: string): void {
      note(entryId, live());
      dropPlaces();
      entryId = idOf(state) ?? newId();
      const to = indexOf(state);
      const how: ReachedBy = to < index ? "back" : "forward";
      index = to;
      furthest = Math.max(furthest, index);
      feed();
      traversing = true;
      try {
        const w = stepOf(state);
        const ref = fragment || initial;
        arriveAs(how, () => {
          if (here.waypoint !== w) here.waypoint = w;
          if (typeof app.followLink === "function") app.followLink("#" + ref);
          else here.address = ref;
        });
        settle();
      } finally { traversing = false; }
      replace();
      departing = null;
      if ((fragment || initial).indexOf("@") < 0) land(entryId);
    },
    // the user's own scroll drops a held landing and a held reveal
    userScrolled(): void { dropPlaces(); app.$cancelReveal?.(); },
    // the page is going away: the place on this entry is kept
    keep(): void { note(entryId, live()); },
  };
}
