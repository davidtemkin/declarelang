import { type Handle } from "./store.js";
/** What of a root's box its page shows (its own units), or null — all of it (a top-level page). */
type Seen = {
    x: number;
    y: number;
    width: number;
    height: number;
} | null;
export declare function boxSeen(root: Handle, seen: Seen): void;
/** The fact a read of `cell` last asked (`onScreen`), when it is a view's FACT cell and the tools were
 *  asking; else undefined (bridge.ts names a rule's reads by it). */
export declare function factOfCell(cell: number): string | undefined;
/** `onScreen` (tracked): armed, its cell. */
export declare function onScreenOf(h: Handle): boolean;
export declare function apparentScaleOf(h: Handle): number;
export declare function visibleRectOf(h: Handle): {
    x: number;
    y: number;
    width: number;
    height: number;
};
export {};
