import { type Handle } from "../engine/store.js";
import { BoundaryValues } from "../boundary.js";
interface Bound {
    exposed: BoundaryValues;
    /** the tenant's door: a message posted down to it */
    toTenant: ((topic: string, payload: unknown) => void) | null;
    /** what a page's own tenant (a DOMIsland's) holds: the handle it reaches the island by */
    handle: Record<string, unknown> | null;
}
export declare const boundOf: (h: Handle) => Bound;
/** The names an island provides its tenant (`provides`; `overlays` too, where its tenant's overlays
 *  are not kept inside it). */
export declare function providesOf(h: Handle): string[];
/** `name` as the island provides it (tracked): an attribute of its own by that name, else the
 *  value provided where it sits. */
export declare function islandProvision(h: Handle, name: string): unknown;
/** Everything the island provides now (tracked). */
export declare function islandProvisions(h: Handle): Record<string, unknown>;
/** A message the tenant posted up: the island's onPost. */
export declare function postedUp(h: Handle, topic: string, payload: unknown): void;
export declare const Island: import("../engine/describe.js").ClassDesc;
export declare const DOMIsland: import("../engine/describe.js").ClassDesc;
/** THE TENANT FOLDER RULE, for every host: the program an AppIsland names is a path in the folder
 *  of the app that names it, and that program's own folder is its app folder — the address of its
 *  `.declare` file, which every path it writes resolves against. Null: the island names no program,
 *  a live-edit channel with no file of its own (`__raw__`: its page states the folder), or no
 *  folder is known here. */
export declare function tenantBaseOf(h: Handle, name?: string): string | null;
export declare const AppIsland: import("../engine/describe.js").ClassDesc;
import "../engine/islands.js";
export {};
