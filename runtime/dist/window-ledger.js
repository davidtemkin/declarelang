// window-ledger — what a windowed list (`virtualize = true`) is measured by, for either runtime's
// window (virtualize.ts on the object model, engine/window.ts): every record's extent — measured
// where its row was built, kept by the record's identity, estimated elsewhere — as a ledger of
// offsets, and the ceiling a browser's layout holds (2²⁴), past which the range is published
// compressed. Plain numbers: no views.
export const DEFAULT_UNIT = 24; // pre-measurement row-extent estimate (corrected by the first real row)
export const POOL_SCREENS = 2; // parked rows kept for re-pointing, in screens of rows: a jump needs a screen
export const POOL_QUIET = 1000; // ms of stillness before the parked rows are let go
export const LOOKAHEAD_PER_PASS = 8; // rows beyond the viewport one pass builds
export const JUMP_QUIET = 150; // ms after a jump before rows ahead are built again
export const HAS_FRAMES = typeof globalThis.requestAnimationFrame === "function";
export const EXTENT_CAP = 16_777_216 - 65_536; // 2²⁴, less room for rows overhanging the range
/** Logical-per-physical ratio for a ledger of `logical` extent in a `viewH`
 *  viewport: exactly 1 whenever it fits under the cap. */
export function extentScale(logical, viewH) {
    if (logical <= EXTENT_CAP)
        return 1;
    const physicalRange = EXTENT_CAP - viewH;
    return physicalRange > 0 ? (logical - viewH) / physicalRange : 1;
}
/** Per-record extents: an estimate plus a Fenwick tree of the corrections for
 *  measured records, so offset(i) and indexAt(y) are O(log n) and a uniform
 *  collection is plain i × est. Measured extents are kept by record identity
 *  (indices shift as records arrive and leave); the index-keyed tree rebuilds
 *  on a data change. */
export class ExtentLedger {
    est = 0; // the per-row estimate (includes the gap)
    estMeasured = false;
    n = 0;
    fen = null; // Fenwick over (h_i − est); 1-based
    fenTotal = 0;
    known = new Map();
    knownSum = 0;
    /** Has this record's extent been measured (rather than estimated)? */
    has(id) { return this.known.has(id); }
    /** Remember a measured extent; returns the change at that index. */
    measure(index, id, h) {
        const prev = this.known.get(id);
        if (prev === h)
            return 0;
        this.known.set(id, h);
        this.knownSum += h - (prev ?? 0);
        const d = h - (prev ?? this.est);
        this.update(index, d);
        return d;
    }
    /** Has the measured mean drifted far enough from the estimate that the
     *  unmeasured majority is mis-sized? */
    shouldRebaseline() {
        if (this.known.size === 0)
            return false;
        if (!this.estMeasured)
            return true;
        const mean = this.knownSum / this.known.size;
        return Math.abs(mean - this.est) > Math.max(1, this.est * 0.2);
    }
    rebuild(ids, fallbackEst) {
        this.n = ids.length;
        // records that left are forgotten once more are remembered than there are
        // records, so replacing the collection again and again keeps at most two
        // generations of extents, not every one ever measured
        if (this.known.size > ids.length) {
            const live = new Set(ids);
            for (const [id, h] of this.known)
                if (!live.has(id)) {
                    this.known.delete(id);
                    this.knownSum -= h;
                }
        }
        if (this.known.size > 0) {
            const mean = this.knownSum / this.known.size;
            if (!this.estMeasured || Math.abs(mean - this.est) > this.est * 0.2)
                this.est = mean;
            this.estMeasured = true;
        }
        if (this.est === 0)
            this.est = fallbackEst;
        this.fen = null;
        this.fenTotal = 0;
        for (let i = 0; i < ids.length; i++) {
            const h = this.known.get(ids[i]);
            if (h !== undefined && h !== this.est)
                this.update(i, h - this.est);
        }
    }
    update(index, delta) {
        if (delta === 0 || index < 0 || index >= this.n)
            return;
        if (this.fen === null)
            this.fen = new Float64Array(this.n + 1);
        for (let i = index + 1; i <= this.n; i += i & -i)
            this.fen[i] += delta;
        this.fenTotal += delta;
    }
    prefix(index) {
        if (this.fen === null)
            return 0;
        let s = 0;
        for (let i = Math.min(index, this.n); i > 0; i -= i & -i)
            s += this.fen[i];
        return s;
    }
    /** The top of row `index`, block-local. */
    offset(index) { return index * this.est + this.prefix(index); }
    total() { return this.n * this.est + this.fenTotal; }
    /** The row whose span contains block-local `y` (clamped). */
    indexAt(y) {
        if (this.n === 0)
            return 0;
        if (this.fen === null)
            return Math.max(0, Math.min(this.n - 1, Math.floor(y / this.est)));
        let lo = 0, hi = this.n - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.offset(mid) <= y)
                lo = mid;
            else
                hi = mid - 1;
        }
        return lo;
    }
}
//# sourceMappingURL=window-ledger.js.map