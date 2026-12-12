export declare const DEFAULT_UNIT = 24;
export declare const POOL_SCREENS = 2;
export declare const POOL_QUIET = 1000;
export declare const LOOKAHEAD_PER_PASS = 8;
export declare const JUMP_QUIET = 150;
export declare const HAS_FRAMES: boolean;
export declare const EXTENT_CAP: number;
/** Logical-per-physical ratio for a ledger of `logical` extent in a `viewH`
 *  viewport: exactly 1 whenever it fits under the cap. */
export declare function extentScale(logical: number, viewH: number): number;
/** Per-record extents: an estimate plus a Fenwick tree of the corrections for
 *  measured records, so offset(i) and indexAt(y) are O(log n) and a uniform
 *  collection is plain i × est. Measured extents are kept by record identity
 *  (indices shift as records arrive and leave); the index-keyed tree rebuilds
 *  on a data change. */
export declare class ExtentLedger {
    est: number;
    private estMeasured;
    private n;
    private fen;
    private fenTotal;
    private readonly known;
    private knownSum;
    /** Has this record's extent been measured (rather than estimated)? */
    has(id: unknown): boolean;
    /** Remember a measured extent; returns the change at that index. */
    measure(index: number, id: unknown, h: number): number;
    /** Has the measured mean drifted far enough from the estimate that the
     *  unmeasured majority is mis-sized? */
    shouldRebaseline(): boolean;
    rebuild(ids: readonly unknown[], fallbackEst: number): void;
    private update;
    private prefix;
    /** The top of row `index`, block-local. */
    offset(index: number): number;
    total(): number;
    /** The row whose span contains block-local `y` (clamped). */
    indexAt(y: number): number;
}
