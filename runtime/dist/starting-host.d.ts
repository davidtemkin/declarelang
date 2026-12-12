export declare function withStartingHost<T>(size: {
    width: number;
    height: number;
} | null, build: () => T): T;
/** The size set for the build under way, or null. */
export declare function currentStartingHost(): {
    width: number;
    height: number;
} | null;
/** Run `fn` (a build) with `values` as the host values its root App starts with. */
export declare function withHostProvides<T>(values: Readonly<Record<string, unknown>> | undefined, fn: () => T): T;
/** The host values set for the build under way, or null. */
export declare function currentHostProvides(): Record<string, unknown> | null;
