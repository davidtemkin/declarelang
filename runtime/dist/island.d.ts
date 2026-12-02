import { View, type App } from "./view.js";
import { type Surface } from "./backend.js";
import { BoundaryValues } from "./boundary.js";
/** The island's own box, as a host hands it to the link: its scroll, which is
 *  where a tenant that scrolls as a page scrolls (the box is its viewport). */
export interface IslandBox {
    scrollY(): number;
    scrollTo(y: number): number;
}
/** The value an island provides under `name` — the `provided("name")` read AT
 *  the island: its own provision or declared slot first, then its ancestors.
 *  Undefined when nothing provides it. Tracked (the readers of a provision
 *  wake on change), so an observe over it follows the host. */
export declare function islandProvision(island: Island, name: string): unknown;
/** Everything an island provides right now, by name — what a host passes as
 *  build's `provides` for the tenant it is about to build, so the tenant's
 *  first evaluation sees it; linkIslandTenant keeps it live from there. */
export declare function islandProvisions(island: Island): Record<string, unknown>;
/** A tenant's connection, installed by linkIslandTenant / the foreign handle. */
interface TenantSink {
    message(topic: string, payload: unknown): void;
}
/** Island — the abstract boundary box (a schema no program constructs). Concrete kinds
 *  decide what the tenant IS (DOMIsland: web content; AppIsland: a Declare program);
 *  this base owns the bridge — the external-fact surface and the message verbs — and
 *  marks the box with the key its host mounts the tenant by (`$embedKey`). */
export declare class Island extends View {
    /** An embedded program runs, and is read, while hidden. */
    protected $eagerSurface(): boolean;
    /** The key the host mounts this island's tenant by; "" mounts nothing. Each kind says
     *  its own. */
    get $embedKey(): string;
    protected $flush(s: Surface): void;
    /** @internal the key changed: mark the box again (or clear it). */
    $reembed(): void;
    provides: readonly string[];
    /** @internal the linked tenant's delivery sink (null = nothing linked). */
    tenantSink: TenantSink | null;
    /** @internal the linked Declare tenant — the program focus on this island
     *  hands the keyboard to (null = none linked). */
    $tenant: View | null;
    /** @internal the values the hosted side exposes, by name (`exposed` reads). */
    readonly exposedValues: BoundaryValues;
    /** The host's read of a value the hosted side EXPOSES — a Declare tenant's
     *  `exposes` name, or foreign content's `expose(name, value)`. Tracked like
     *  any attribute read, so a constraint over it re-derives when the hosted
     *  side changes it. The default types the read: an absent value, or one of a
     *  different kind, answers the default (the latter with a warning). With no
     *  default an absent value throws, naming it. */
    exposed(name: string, dflt?: unknown): unknown;
    /** The message verb, host → tenant (`post`, in the postMessage lineage —
     *  `message` is the stream family's event). Dropped with a console note
     *  when no tenant is linked — a verb has no meaning without a receiver. */
    post(topic: string, payload?: unknown): void;
    /** @internal tenant → host verb arrival: fire the declared onPost with the
     *  one-record payload `{ topic, payload }` (IslandMessage). */
    $receiveMessage(topic: string, payload: unknown): void;
    /** The value this island provides under `name`, if `name` is on its
     *  `provides` list — else undefined, with a warning (the host did not offer
     *  it). What a hosted side's read resolves to. */
    $providedValue(name: string): unknown;
    /** The foreign content's handle — built once, attached to the island's
     *  element by the DOM backend (`el.__declareIsland`). The whole sanctioned
     *  surface for non-Declare content, reaching what a Declare tenant reaches:
     *  read what the host provides, expose values up, and the verbs (named as
     *  the island's: post / onPost). */
    private handle;
    $foreignHandle(): Record<string, unknown>;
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
export declare function islandNavigation(island: View | null, resolve: (u: string) => string, fallback: {
    navigate(u: string): void;
    openWindow(u: string): void;
}): {
    navigate(u: string): void;
    openWindow(u: string): void;
};
/** Link an Island to a DECLARE tenant (host-client renderChild, the canvas
 *  island service, the mac runner). DOWN: every name on the island's
 *  `provides` list, resolved at the island, is provided to the tenant (what
 *  its `hostProvided` reads return) and kept live. UP: every name on the
 *  tenant's `exposes` list is delivered into the island's exposed values
 *  (what the host's `exposed` reads return) and kept live. The verbs link
 *  both ways. Build the tenant with `provides: islandProvisions(island)` so
 *  its first evaluation already sees what the host provides, and link it
 *  before its first settle. Returns the unlink. */
export declare function linkIslandTenant(island: Island, tenant: App, box?: IslandBox | null): () => void;
/** DOMIsland — web content in a box. A leaf whose box Declare lays out and constrains
 *  normally, but whose interior is web content: what `source` names (a module mounted
 *  into the box, or a page in a frame — island-source.ts), or, when the program is
 *  embedded in a page, what that page mounts into the box it finds by `slot` (reflected
 *  onto the element by the DOM backend). Its width/height follow this view's constraints
 *  with no coordinate sync. Carries the Island boundary: `provides` down, `exposed` up,
 *  and the post/onPost verbs, reachable from the content through the element's
 *  `__declareIsland`. */
export declare class DOMIsland extends Island {
    slot: string;
    source: string;
    /** The slot, or, for content named by `source` alone, SOURCE_SLOT. */
    get $embedKey(): string;
    /** `source` resolved as an Image's is: against this program's folder. "" when none. */
    $sourceUrl(): string;
}
/** AppIsland — a Declare program running inside a box. Its host mounts the program it
 *  names by the key `run:<program>` (the page's island host, the canvas and Mac hosts'
 *  surface composition); `""` detaches it. The program's own `appName` comes back up as
 *  `childName`, its navigation as `onNavigate`; `location`, `place` and `departedPlace`
 *  carry where it is, both ways (linkIslandTenant). */
export declare class AppIsland extends Island {
    program: string;
    containOverlays: boolean;
    location: string;
    place: string;
    departedPlace: string;
    childName: string;
    get $embedKey(): string;
}
export {};
