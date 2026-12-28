// reveal — `location`'s trailing `@name` (location.md §6): the view or heading it names, revealed once
// it is in the settled tree, over a program's script-facing objects — either runtime's.
//
// THE INTENT. A location CHANGE re-arms it from its `@name` (a change with none cancels it); it is
// held across settles until the name appears in a settled tree, and cleared when the reveal lands.
// The person's first scroll or touch cancels a held one (a reference seeds the scroll, never owns
// it). While one is held, a PUMP on the shared clock retries each frame — a target's geometry may
// finish arriving through work no settle hears (an image, a flow's measurement) — and leaves the
// moment it lands or is cancelled: a program with no deep link pays no frames.
//
// THE NAME. A view's `anchor`, then a rich text's heading slugs, in tree order; a name met again
// is `name-2`, `name-3`… A target not shown (itself or an ancestor hidden) is no landing yet: the
// intent holds. While any rich flow's measurement is provisional the page's geometry is not yet
// the page's, and the reveal holds (location.md §0.5.3).
//
// THE LANDING. A declared `onArrive` replaces it: the platform resolves the name and waits out data
// and measurement, and hands the handler the view. Else the default — the App's `reveal(target)` —
// scrolls the target to the top, clearing the App's `revealInset`.
import { isView, drawn, fireEvent, handles, onDiscard } from "./view-facts.js";
import { afterSettle } from "./reactive.js";
import { sharedClock } from "./animate.js";
import { FACES } from "./font-value.js";
const INTENT = new WeakMap();
function intentOf(app) {
    let i = INTENT.get(app);
    if (i === undefined) {
        const made = { still: 0, pending: null, lastLocation: null, pumpOn: false, retireHooked: false, pump: { perpetual: true, $tick: () => {
                    resolveReveal(app);
                    if (made.pending !== null)
                        return true;
                    made.pumpOn = false;
                    return false;
                } } };
        INTENT.set(app, (i = made));
    }
    return i;
}
const kidsOf = (n) => n.children ?? [];
/** Any rich flow in the tree still awaiting its settled measurement? (A hidden view's flows are
 *  passed over: hidden, a view takes no part in its parent's layout.) */
function anyRichPending(root) {
    let pending = false;
    const walk = (n) => {
        if (pending)
            return;
        if (isView(n) && !drawn(n))
            return;
        if (n.measurePending === true) {
            pending = true;
            return;
        }
        for (const c of kidsOf(n))
            walk(c);
    };
    walk(root);
    return pending;
}
/** Is what the page is made of still arriving: a data source's answer, or a face
 *  its text is set in? Either can move the target, or make the page long enough to scroll to it. */
function stillArriving(root) {
    if (FACES.coming > 0)
        return true;
    const walk = (n) => (n.loading === true && !isView(n)) || kidsOf(n).some(walk);
    return walk(root);
}
function findAnchor(root, name) {
    const inset = root.revealInset ?? 0;
    const views = [];
    const slugs = [];
    const shown = (v) => {
        for (let n = v; isView(n); n = n.parent)
            if (!drawn(n))
                return false;
        return true;
    };
    const walk = (n) => {
        if (isView(n)) {
            const v = n;
            if (v.anchor !== "" && v.anchor != null)
                views.push({ base: v.anchor, view: v, fire: () => { if (v.$surface == null || !shown(v))
                        return false; v.scrollIntoView("start", false, inset); return true; } });
            const list = v.$anchorSlugs ?? v.anchorSlugs, go = v.$revealAnchor ?? v.revealAnchor;
            if (typeof list === "function" && typeof go === "function") {
                for (const s of list.call(v))
                    slugs.push({ base: s, view: v, fire: () => shown(v) && go.call(v, s, inset) });
            }
        }
        for (const c of kidsOf(n))
            walk(c);
    };
    walk(root);
    const seen = new Map();
    for (const c of [...views, ...slugs]) {
        const k = (seen.get(c.base) ?? 0) + 1;
        seen.set(c.base, k);
        if ((k === 1 ? c.base : `${c.base}-${k}`) === name)
            return { view: c.view, fire: c.fire };
    }
    return null;
}
/** Resolve the held `@name` against the settled tree (the pump calls it each frame while one is
 *  held; a host or a test may call it too). Returns the name revealed this call, else null. */
export function resolveReveal(app) {
    const it = intentOf(app);
    const address = app.location?.address ?? "";
    if (address !== it.lastLocation) {
        it.lastLocation = address;
        const at = address.indexOf("@");
        it.pending = at >= 0 ? address.slice(at + 1) : null;
        it.still = 0;
    }
    const name = it.pending;
    if (name === null || name === "")
        return null;
    if (anyRichPending(app))
        return null;
    const hit = findAnchor(app, name);
    if (hit === null)
        return null;
    if (handles(app, "arrive")) {
        if (hit.view.$surface == null)
            return null;
        it.pending = null;
        fireEvent(app, "arrive", hit.view);
        return name;
    }
    // (landed: kept, and landed again each frame, while the page still arrives — until the person scrolls.
    // Two frames with nothing on its way end it: words that come one frame ask for their face the next)
    if (hit.fire()) {
        it.still = stillArriving(app) ? 0 : it.still + 1;
        if (it.still >= 2)
            it.pending = null;
        return name;
    }
    return null;
}
/** Enroll the pump at the settle's close when the location carries an `@name` (from `location`'s
 *  write, a re-arm, and once at mount for a cold arrival). Arms; never resolves. */
export function scheduleReveal(app) {
    afterSettle(() => {
        const it = intentOf(app);
        if ((app.location?.address ?? "").indexOf("@") < 0 || it.pumpOn)
            return;
        it.pumpOn = true;
        if (!it.retireHooked) {
            it.retireHooked = true;
            onDiscard(app, () => { if (it.pumpOn) {
                it.pumpOn = false;
                sharedClock.remove(it.pump);
            } });
        }
        sharedClock.add(it.pump);
    });
}
/** Re-follow the current reference (`#why@story` while there): the reveal runs again. */
export function rearmReveal(app) { intentOf(app).lastLocation = null; scheduleReveal(app); }
/** The person scrolled or touched: a held intent is theirs to drop. */
export function cancelReveal(app) {
    const it = intentOf(app);
    it.pending = null;
    it.lastLocation = app.location?.address ?? ""; // (dropped before its first frame, too: that frame would arm it anew)
}
/** The default landing: the target scrolled to the top, clear of `revealInset` (the App itself
 *  starts at its top). */
export function revealTarget(app, target) {
    if (target === app) {
        app.scrollIntoView("start");
        return;
    }
    target.scrollIntoView("start", false, app.revealInset);
}
//# sourceMappingURL=reveal.js.map