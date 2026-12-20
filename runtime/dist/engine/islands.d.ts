import { type Handle } from "./store.js";
import { type HostServices } from "../classes/app.js";
import { tenantBaseOf } from "../classes/island.js";
import type { Program } from "../parser.js";
/** How a page finds an island's program by the name it gives (`program = "spring"`). `assetBase`
 *  is the tenant's folder only where the page must say it (a live-edit channel, which has no file
 *  of its own); null leaves it to the one rule, `tenantBaseOf`. */
export type IslandPrograms = (name: string, island: Handle) => Promise<{
    program: Program;
    assetBase?: string | null;
} | null>;
export declare function provideIslandPrograms(fn: IslandPrograms | null): void;
/** The page's own navigation, for a tenant whose island does not decide what its links mean. */
declare let PAGE_NAV: Required<Pick<HostServices, "navigate" | "openWindow">>;
/** A host with no page of its own (the GPU worker) says what leaving means there. */
export declare function providePageNavigation(nav: typeof PAGE_NAV): void;
export declare function provideIslandSettle(f: () => void): void;
export declare function composeIsland(h: Handle, slot: string): void;
/** The host's pointer, in island `h`'s frame, as its tenant `root`'s: with no element, nothing else
 *  hands it over (main's feedPointer). Returns the stop. */
export declare function feedPointer(h: Handle, root: Handle): () => void;
/** Put `program` in the island whose box is `box`, in place of what it holds — a live edit's
 *  recompile (browser/live-edit.js renderChild). False: the box is no island's. */
export declare function remountIsland(box: HTMLElement, program: Program, name: string, assetBase?: string | null): Promise<boolean>;
/** What a page does as an island takes a program (live editing watches its edits). */
declare let ON_MOUNT: ((app: object, box: HTMLElement, undo: (() => void)[]) => void) | null;
export declare function onTenantMounted(f: typeof ON_MOUNT): void;
/** Link island `island` to a program `tenant` already built (main's linkIslandTenant, a host's own
 *  wiring: the canvas's island service, a test): the island's services and values given to it, and
 *  the two kept in step. Returns the unlink. */
export declare function linkIslandTenant(island: object, tenant: object): () => void;
/** What island `island` provides (main's islandProvisions, by object). */
export declare function islandProvisionsOf(island: object): Record<string, unknown>;
/** The island and its tenant, kept in step (each an observation of one side, written to the other). */
export declare function link(h: Handle, root: Handle, undo: (() => void)[], box?: HTMLElement | null): void;
export declare function setNavigationBase(base: string): void;
/** A tenant's link, offered to its island first: an island that declares onNavigate decides what a
 *  link inside it means (a desktop opens a window). True: it did. */
export declare function route(h: Handle, u: string, newWindow: boolean): boolean;
/** The folder of the program island `island` names (the tenant folder rule, classes/island.ts), for
 *  a host that finds or fetches that program: by the island's object. */
export declare function tenantBase(island: object, name?: string): string | null;
export { tenantBaseOf };
