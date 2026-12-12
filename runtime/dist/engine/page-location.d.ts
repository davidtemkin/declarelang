import type { Handle } from "./store.js";
export declare function departing(h: Handle): void;
/** Tell `f` the moment `root` leaves a location (a tenant's, for its island's `departedPlace`; the
 *  page's own is wirePageLocation's). Returns the undo. */
export declare function onDepart(root: Handle, f: () => void): () => void;
export declare function replaceNextEntry(): void;
/** The next move's verb, taken (a host that keeps its own history: the GPU's worker). */
export declare function takeVerb(): "push" | "replace";
/** Mirror `root`'s location and waypoint into the page's address and history. Returns the undo. */
export declare function wirePageLocation(root: Handle, initialPlace?: string): () => void;
