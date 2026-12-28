import type { Handle } from "./store.js";
export declare function departing(h: Handle): void;
/** Tell `f` the moment `root` leaves a location (a tenant's, for its island's `departedPlace`; the
 *  page's own is wirePageLocation's). Returns the undo. */
export declare function onDepart(root: Handle, f: () => void): () => void;
export declare function replaceNextEntry(): void;
/** The next move's verb, taken (a host that keeps its own history: the GPU's worker). */
export declare function takeVerb(): "push" | "replace";
/** Each App's history host: the page's moves (classes/location.ts reads it). */
export declare const HOST_OF: Map<number, {
    back(): void;
    forward(): void;
}>;
/** Mirror `root`'s location (address and waypoint) into the page's address and history, and feed
 *  its history what lies either way. Returns the undo. */
export declare function wirePageLocation(root: Handle, initialPlace?: string): () => void;
