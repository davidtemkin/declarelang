// island — the boundary box (Island) and its two kinds, web content (DOMIsland) and a
// Declare program (AppIsland); the link to a Declare tenant, and the provisions an
// island offers it. Its own module so a program that hosts no island carries none of it
// (the `islands` capability, compiler/src/capabilities.ts); nothing in the core imports
// it — the registry names the two kinds, and a host links a tenant.
import { View, fireEvent } from "./view.js";
import { onIslandSlot } from "./backend.js";
import { resolveAsset } from "./asset-base.js";
import { mountSource } from "./island-source.js";
import { declarationsOf, defineAttributes, localProvision } from "./attributes.js";
import { observe } from "./reactive.js";
import { BoundaryValues } from "./boundary.js";
import { scrollPlaces, holdScrollPlaces } from "./scroll-places.js";
import { withdrawPaintGuests } from "./view.js";
import { withdrawOpen } from "./outside.js";
import { Keys } from "./keys.js";
import { navigationOf } from "./navigation.js";
import { declareName } from "./declare-name.js";
/** The value an island provides under `name` — the `provided("name")` read AT
 *  the island: its own provision or declared slot first, then its ancestors.
 *  Undefined when nothing provides it. Tracked (the readers of a provision
 *  wake on change), so an observe over it follows the host. */
export function islandProvision(island, name) {
    const own = localProvision(island, name);
    if (own !== undefined)
        return own;
    const decls = declarationsOf(island);
    if (decls[name] !== undefined)
        return island[name];
    const v = island.$provided(name, undefined);
    // the overlay layer goes on up the chain: nothing in this program provides
    // one, so the one this program's own host provides (planes.md §12)
    if (v === undefined && name === OVERLAYS) {
        const app = island.$root;
        return app?.hostProvided?.(name, undefined);
    }
    return v;
}
/** Everything an island provides right now, by name — what a host passes as
 *  build's `provides` for the tenant it is about to build, so the tenant's
 *  first evaluation sees it; linkIslandTenant keeps it live from there. */
export function islandProvisions(island) {
    const out = {};
    for (const n of providesOf(island)) {
        const v = islandProvision(island, n);
        if (v !== undefined)
            out[n] = v;
    }
    return out;
}
/** The overlay layer's provision (library `Floating`, planes.md §11). */
const OVERLAYS = "overlays";
/** The names an island provides, as a clean string list. An island that hosts
 *  a Declare program (it declares `containOverlays`, as `AppIsland` does) also
 *  offers the overlay layer unless it keeps its program's overlays in its box:
 *  a hosted program's menus and dialogs open in the nearest layer up the chain
 *  — its window's — without the host listing anything. */
function providesOf(island) {
    const p = island.provides;
    const out = Array.isArray(p) ? p.filter((n) => typeof n === "string") : [];
    const contain = island.containOverlays;
    if (contain === false && !out.includes(OVERLAYS))
        out.push(OVERLAYS);
    return out;
}
/** Island — the abstract boundary box (a schema no program constructs). Concrete kinds
 *  decide what the tenant IS (DOMIsland: web content; AppIsland: a Declare program);
 *  this base owns the bridge — the external-fact surface and the message verbs — and
 *  marks the box with the key its host mounts the tenant by (`$embedKey`). */
export class Island extends View {
    /** An embedded program runs, and is read, while hidden. */
    $eagerSurface() { return true; }
    /** The key the host mounts this island's tenant by; "" mounts nothing. Each kind says
     *  its own. */
    get $embedKey() { return ""; }
    $flush(s) {
        super.$flush(s);
        const key = this.$embedKey;
        if (key !== "")
            s.setEmbed(key, this);
    }
    /** @internal the key changed: mark the box again (or clear it). */
    $reembed() { this.$surface?.setEmbed(this.$embedKey, this); }
    /** @internal the linked tenant's delivery sink (null = nothing linked). */
    tenantSink = null;
    /** @internal the linked Declare tenant — the program focus on this island
     *  hands the keyboard to (null = none linked). */
    $tenant = null;
    /** @internal the values the hosted side exposes, by name (`exposed` reads). */
    exposedValues = new BoundaryValues("exposed");
    /** The host's read of a value the hosted side EXPOSES — a Declare tenant's
     *  `exposes` name, or foreign content's `expose(name, value)`. Tracked like
     *  any attribute read, so a constraint over it re-derives when the hosted
     *  side changes it. The default types the read: an absent value, or one of a
     *  different kind, answers the default (the latter with a warning). With no
     *  default an absent value throws, naming it. */
    exposed(name, dflt) {
        return this.exposedValues.read(name, arguments.length > 1, dflt);
    }
    /** The message verb, host → tenant (`post`, in the postMessage lineage —
     *  `message` is the stream family's event). Dropped with a console note
     *  when no tenant is linked — a verb has no meaning without a receiver. */
    post(topic, payload) {
        if (this.tenantSink === null) {
            console.warn(`[Declare] ${declareName(this)}.post("${topic}"): no tenant linked — message dropped`);
            return;
        }
        this.tenantSink.message(topic, payload);
    }
    /** @internal tenant → host verb arrival: fire the declared onPost with the
     *  one-record payload `{ topic, payload }` (IslandMessage). */
    $receiveMessage(topic, payload) {
        fireEvent(this, "post", { topic, payload });
    }
    /** The value this island provides under `name`, if `name` is on its
     *  `provides` list — else undefined, with a warning (the host did not offer
     *  it). What a hosted side's read resolves to. */
    $providedValue(name) {
        if (!providesOf(this).includes(name)) {
            console.warn(`[Declare] app.hostProvided("${name}"): this island does not list '${name}' in its provides (${providesOf(this).join(", ") || "none"})`);
            return undefined;
        }
        return islandProvision(this, name);
    }
    /** The foreign content's handle — built once, attached to the island's
     *  element by the DOM backend (`el.__declareIsland`). The whole sanctioned
     *  surface for non-Declare content, reaching what a Declare tenant reaches:
     *  read what the host provides, expose values up, and the verbs (named as
     *  the island's: post / onPost). */
    handle = null;
    $foreignHandle() {
        if (this.handle !== null)
            return this.handle;
        const island = this;
        const messageCbs = [];
        this.tenantSink ??= {
            message: (topic, payload) => { for (const cb of messageCbs)
                cb({ topic, payload }); },
        };
        this.handle = {
            /** the current value the host provides under `name` (plain data), or
             *  undefined when the island does not list it */
            hostProvided: (name) => island.$providedValue(name),
            /** a standing watch over a provided value: cb(value) now, then at the
             *  close of each settle that changed it; returns the unwatch */
            watchProvided: (name, cb) => {
                cb(island.$providedValue(name));
                return observe(() => (providesOf(island).includes(name) ? islandProvision(island, name) : undefined), (v) => cb(v), `island:${name}`);
            },
            /** expose a value up to the host — read there with `exposed(name, default)`,
             *  whose default's kind the value must match */
            expose: (name, v) => {
                if (v === undefined)
                    island.exposedValues.clear(name);
                else
                    island.exposedValues.write(name, v);
            },
            /** tenant → host message (fires the island's onPost) */
            post: (topic, payload) => island.$receiveMessage(topic, payload),
            /** host → tenant messages (island.post lands here); cb({ topic, payload }) */
            onPost: (cb) => { messageCbs.push(cb); return () => { const i = messageCbs.indexOf(cb); if (i >= 0)
                messageCbs.splice(i, 1); }; },
            /** the names the host provides here, for discovery */
            provides: () => providesOf(island),
        };
        return this.handle;
    }
}
/** A standing sync of a NAMED SET of values: `read()` returns the current
 *  { name → value } (tracked), and each settle that changes it delivers the
 *  names whose value changed, and the names that left. Shared by both
 *  directions of the island link. */
function syncNamed(read, put, drop, label) {
    let last = {};
    const apply = (next) => {
        for (const n of Object.keys(next))
            if (!(n in last) || !Object.is(last[n], next[n]))
                put(n, next[n]);
        for (const n of Object.keys(last))
            if (!(n in next))
                drop(n);
        last = next;
    };
    apply(read());
    // observe coalesces equal results one level deep; a fresh record per run
    // is compared here, name by name, so identical values deliver nothing
    return observe(() => { const r = read(); return Object.keys(r).sort().flatMap((k) => [k, r[k]]); }, () => apply(read()), label);
}
/** One navigation an embedded app asked for — its `openURL(to)` or
 *  `openWindow(to)` — as its island's `onNavigate` receives it: the address
 *  made absolute, the Declare program it names (its `.declare` path without
 *  the extension, a directory taken as its same-named program; "" when it
 *  names none) and the location after its `#`, and whether it asked for a
 *  window of its own. */
/** An embedded app's navigation verbs, answered by the island that hosts it
 *  when that island declares `onNavigate` — the hosting program decides what
 *  a link inside it means (a desktop opens a window) — and by `fallback`, the
 *  page or the window, when it does not. `resolve` makes an address absolute
 *  the way the host's own navigation would. A host hands the result to the
 *  tenant as its services (provideHostServices). */
export function islandNavigation(island, resolve, fallback) {
    const routed = (u, newWindow) => {
        if (island === null || typeof island.onNavigate !== "function")
            return false;
        fireEvent(island, "navigate", navigationOf(resolve(u), newWindow));
        return true;
    };
    return {
        navigate: (u) => { if (!routed(u, false))
            fallback.navigate(u); },
        openWindow: (u) => { if (!routed(u, true))
            fallback.openWindow(u); },
    };
}
/** Link an Island to a DECLARE tenant (host-client renderChild, the canvas
 *  island service, the mac runner). DOWN: every name on the island's
 *  `provides` list, resolved at the island, is provided to the tenant (what
 *  its `hostProvided` reads return) and kept live. UP: every name on the
 *  tenant's `exposes` list is delivered into the island's exposed values
 *  (what the host's `exposed` reads return) and kept live. The verbs link
 *  both ways. Build the tenant with `provides: islandProvisions(island)` so
 *  its first evaluation already sees what the host provides, and link it
 *  before its first settle. Returns the unlink. */
export function linkIslandTenant(island, tenant, box = null) {
    const undo = [];
    undo.push(syncNamed(() => islandProvisions(island), (n, v) => tenant.$provideHostValue(n, v), (n) => tenant.$provideHostValue(n, undefined), "link:provides"));
    undo.push(syncNamed(() => {
        const out = {};
        const list = tenant.exposes;
        if (Array.isArray(list))
            for (const n of list) {
                if (typeof n !== "string")
                    continue;
                const v = tenant[n];
                if (v !== undefined)
                    out[n] = v;
            }
        return out;
    }, (n, v) => island.exposedValues.write(n, v), (n) => island.exposedValues.clear(n), "link:exposes"));
    // WHERE THE TENANT IS — an island that declares `location` (AppIsland)
    // carries its tenant's location both ways. The host's value seeds the
    // tenant before its first settle, and a later write sends it there (as a
    // follow, so the tenant's onFollowLink applies); the tenant's own navigation is
    // reflected back up. What the host does with it — show it, keep it, walk it
    // back — is the host's: Back across an island is the host's to give.
    const host = island;
    if (typeof host.location === "string") {
        if (host.location !== "" && tenant.location !== host.location)
            tenant.location = host.location;
        undo.push(observe(() => tenant.location, (v) => { if (host.location !== v)
            host.location = v; }, "link:location-up"));
        undo.push(observe(() => host.location, (v) => { if (tenant.location !== v)
            tenant.followLink("#" + v); }, "link:location-down"));
    }
    // WHERE IN IT the tenant was — its panes' scroll by path and its box's own
    // (runtime scroll-places) — published as `departedPlace` the moment it
    // leaves a location (its first location write of a settle, App.$departing),
    // and landed when the host sets `place` (after the move it pairs with has
    // settled, as a page's Back lands). Opaque to the host: it keeps the value
    // with its own record of where the tenant was, and hands it back.
    if (typeof host.departedPlace === "string" && typeof host.place === "string") {
        tenant.$onDepart = () => {
            host.departedPlace = JSON.stringify({ ...(box !== null ? { s: box.scrollY() } : {}), v: scrollPlaces(tenant) });
        };
        undo.push(() => { tenant.$onDepart = null; });
        undo.push(observe(() => host.place, (v) => {
            if (v === "")
                return;
            try {
                holdScrollPlaces(tenant, JSON.parse(v), box !== null ? (y) => box.scrollTo(y) : null);
            }
            catch { /* not a place */ }
            host.place = "";
        }, "link:place"));
    }
    // verbs, both directions
    island.tenantSink = {
        message: (topic, payload) => tenant.$receiveHostMessage(topic, payload),
    };
    tenant.$hostSink = { message: (topic, payload) => island.$receiveMessage(topic, payload) };
    island.$tenant = tenant;
    tenant.$hostIsland = island;
    undo.push(() => { island.tenantSink = null; tenant.$hostSink = null; island.$tenant = null; tenant.$hostIsland = null; });
    // what the program had in its host goes with it: its overlays open in the
    // host's layers, and the keyboard they held (run first: undo runs in order)
    undo.unshift(() => { withdrawPaintGuests(tenant); withdrawOpen(tenant); Keys.releaseProgram(tenant); });
    return () => { for (const fn of undo.splice(0)) {
        try {
            fn();
        }
        catch { /* torn down */ }
    } };
}
/** DOMIsland — web content in a box. A leaf whose box Declare lays out and constrains
 *  normally, but whose interior is web content: what `source` names (a module mounted
 *  into the box, or a page in a frame — island-source.ts), or, when the program is
 *  embedded in a page, what that page mounts into the box it finds by `slot` (reflected
 *  onto the element by the DOM backend). Its width/height follow this view's constraints
 *  with no coordinate sync. Carries the Island boundary: `provides` down, `exposed` up,
 *  and the post/onPost verbs, reachable from the content through the element's
 *  `__declareIsland`. */
export class DOMIsland extends Island {
    /** The slot, or, for content named by `source` alone, SOURCE_SLOT. */
    get $embedKey() { return this.slot !== "" ? this.slot : this.source !== "" ? SOURCE_SLOT : ""; }
    /** `source` resolved as an Image's is: against this program's folder. "" when none. */
    $sourceUrl() { return this.source === "" ? "" : resolveAsset(this.source, this.$root); }
}
/** The slot an island whose content is named by `source` alone is marked with. */
const SOURCE_SLOT = "source";
defineAttributes(DOMIsland, {
    slot: { def: "", push: (v) => v.$reembed() },
    source: { def: "", push: (v) => v.$reembed() },
});
/** AppIsland — a Declare program running inside a box. Its host mounts the program it
 *  names by the key `run:<program>` (the page's island host, the canvas and Mac hosts'
 *  surface composition); `""` detaches it. The program's own `appName` comes back up as
 *  `childName`, its navigation as `onNavigate`; `location`, `place` and `departedPlace`
 *  carry where it is, both ways (linkIslandTenant). */
export class AppIsland extends Island {
    get $embedKey() { return this.program === "" ? "" : "run:" + this.program; }
}
defineAttributes(AppIsland, {
    program: { def: "", push: (v) => v.$reembed() },
    containOverlays: { def: false },
    location: { def: "" },
    place: { def: "" },
    departedPlace: { def: "" },
    childName: { def: "" },
});
// In a browser, an island with a `source` shows it in its element (DOM backend, and the
// canvas backend's overlay element); a host with no element (the Mac host, which shows it in
// a web view) reads `source` itself. What a source mounted goes when it changes or the
// island closes.
const MOUNTED = new WeakMap();
onIslandSlot((ev) => {
    const el = ev.el;
    if (el === null)
        return;
    const v = ev.view;
    const url = ev.slot !== "" && v instanceof DOMIsland ? v.$sourceUrl() : "";
    const had = MOUNTED.get(el);
    if (had !== undefined && had.url === url)
        return;
    had?.stop();
    MOUNTED.delete(el);
    if (url === "")
        return;
    const href = new URL(url, el.ownerDocument.baseURI).href;
    MOUNTED.set(el, { url, stop: mountSource(el, href, el.__declareIsland) });
});
//# sourceMappingURL=island.js.map