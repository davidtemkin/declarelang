// classes/location — Location (`app.location`): where the user is, and how they got there; History
// (`app.history`): where they have been, and the moves through it. The browser's own pair,
// window.location and window.history, as members of the App.
//
// A history entry is two coordinates: `address`, the shareable part the URL shows after its `#`, and
// `waypoint`, a step Back retraces but the URL never shows. The app owns both grammars. `reachedBy`
// says how the user reached the entry they are on — "follow" (a link, followLink, or the program
// writing address or waypoint), "address" (typed, pasted, reloaded, opened cold), "back", "forward"
// — and changes with the coordinates, in the same step (location.ts arriveAs).
//
//   HOST_OF[h]   a History's host: the moves it makes (none where nothing keeps history; page-location.ts)
import { defineClass } from "../engine/describe.js";
import { parentOf, forgetIn } from "../engine/store.js";
import { value, write } from "../engine/values.js";
import { objectOf } from "../engine/objects.js";
import { departing, HOST_OF } from "../engine/page-location.js";
import { scheduleReveal } from "../reveal.js";
import { arrivingAs, arrivingAnimated } from "../location.js";
import { Node } from "./node.js";
/** A coordinate moved: say how, and tell the App it is leaving where it was (an address carrying
 *  `@name` is an intent, and the write is the moment it arms). */
function moved(h, reveal) {
    write(h, "reachedBy", arrivingAs());
    write(h, "animatedByBrowser", arrivingAnimated());
    const app = parentOf[h];
    if (app < 0)
        return;
    departing(app);
    if (reveal)
        scheduleReveal(objectOf(app));
}
export const Location = defineClass("Location", Node, {
    attrs: {
        address: { def: "", kind: "value", put: (h) => moved(h, true) },
        waypoint: { def: "", kind: "value", put: (h) => moved(h, false) },
        reachedBy: { def: "address", kind: "value", readOnly: true },
        animatedByBrowser: { def: false, kind: "boolean", readOnly: true },
    },
    methods: {
        // the user came back to this entry from elsewhere (a host restoring a page the browser
        // reloaded): it reads as it did when they left
        $restore: ((h, how) => { write(h, "reachedBy", how); write(h, "animatedByBrowser", false); }),
    },
});
forgetIn(HOST_OF);
/** The host's moves for `h` (a History), and whether an entry of this app's own lies either way. */
export function setHistoryHost(h, host) { if (host === null)
    HOST_OF.delete(h);
else
    HOST_OF.set(h, host); }
export function feedHistory(h, back, forward) { write(h, "canGoBack", back); write(h, "canGoForward", forward); }
export const History = defineClass("History", Node, {
    attrs: {
        // fed by the host: whether an entry of this app's own lies that way
        canGoBack: { def: false, kind: "boolean", readOnly: true },
        canGoForward: { def: false, kind: "boolean", readOnly: true },
    },
    methods: {
        // one entry back or forward, as the browser's buttons do — only within this app
        back: ((h) => { if (value(h, "canGoBack") === true)
            HOST_OF.get(h)?.back(); }),
        forward: ((h) => { if (value(h, "canGoForward") === true)
            HOST_OF.get(h)?.forward(); }),
        // (a host's: its moves, and what lies either way)
        $feed: ((h, back, forward) => feedHistory(h, back, forward)),
    },
});
//# sourceMappingURL=location.js.map