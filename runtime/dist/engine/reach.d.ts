import { type Handle } from "./store.js";
/** `h`'s box, place, transform, scroll, clip or children changed: its reach and its ancestors' are
 *  stale, and a walk's answer may have changed. */
export declare function markReach(h: Handle): void;
/** Every reach is stale (a root shown or taken down). */
export declare function markAllReach(): void;
export declare function provideReachGuests(f: (h: Handle) => readonly Handle[]): void;
