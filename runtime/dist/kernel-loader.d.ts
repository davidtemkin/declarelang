export declare const KERNEL_ERR: Readonly<{
    IMAGE: -1;
    ARENA: -2;
    OWNED: -3;
    CYCLE: -4;
    AFTER: -5;
    BOUND: -6;
    FULL: -7;
    BAD: -8;
    ABORT: -9;
}>;
export declare const KERNEL_KIND: Readonly<{
    EXPR: 0;
    BODY: 1;
    DYNAMIC: 2;
}>;
export declare const KERNEL_FLAG: Readonly<{
    YIELDING: 1;
    PHASE1: 2;
    PERCENT: 4;
}>;
/** A layout child word's flag (kernel_layout_add): placed in the run, its slot not written. ADD it to the base. */
export declare const LAYOUT_NOWRITE = 2147483648;
export declare const KERNEL_STATE: Readonly<{
    QUEUED: 1;
    DEAD: 2;
    SUSPENDED: 4;
    REWIRE: 8;
    UNLANDED: 16;
}>;
/** The track ring's owner mark (declare_kernel.h): `OWNER | rule` closes the
 *  reads before it under `rule`; `OWNER | NOBODY` drops them. */
export declare const KERNEL_TRACK: Readonly<{
    OWNER: 2147483648;
    NOBODY: 2147483647;
}>;
export declare const CELL_KIND: Readonly<{
    F64: 0;
    REF: 1;
}>;
export interface KernelHost {
    body(rule: number, elem: number, target: number): number;
    afterSteps(): boolean;
    fireChanges(): boolean;
    endChain(): void;
    error(code: number, rule: number): void;
    schedule(): void;
    /** A built-in rule declined its case (an auto-extent over a 3D child). */
    decline(rule: number): void;
}
export interface KernelCaps {
    extra_elems?: number;
    extra_cells?: number;
    extra_rules?: number;
    dyn_edges?: number;
    ring?: number;
    code_words?: number;
    consts?: number;
    track_ring?: number;
}
/** The kernel's ABI, bound to one instance. Ids are the kernel's; -1 = none. */
export interface Kernel {
    /** THE VIEWS ARE NOT readonly: growing the staging buffer can grow (and so
     *  detach) the underlying memory, and the loader then replaces every view in
     *  place. Anyone who CACHES one — reactive.ts does — must re-read it from
     *  `onGrow`, which fires synchronously before the growing call returns. */
    table: Float64Array;
    /** NULL per cell: 1 when the cell holds null (its table slot then holds 0).
     *  A number written clears it — the kernel's own writes do so themselves;
     *  the host's direct table writes to a nullable slot clear it too. */
    nulls: Uint8Array;
    /** Set to 1 by a host body whose result is null, before it returns: the
     *  kernel lands null rather than the number the call returned. */
    bodyNull: Uint8Array;
    /** active[0] is the running DYNAMIC rule, or -1: readable with no call. */
    active: Int32Array;
    /** cells that fit before the next growth (updated when the kernel grows) */
    capacity: number;
    /** The cell table's size as the KERNEL holds it — what `capacity` and the
     *  table view must equal after any growth (tooling and conformance). */
    tableSize(): number;
    cells(): number;
    rules(): number;
    write(cell: number, v: number): number;
    set(cell: number, v: number): number;
    touch(cell: number): void;
    isSet(cell: number): boolean;
    own(cell: number, rule: number): number;
    release(cell: number, rule: number): void;
    /** Set or clear a rule's percent mark (a size taken from the parent's). */
    setPercent(rule: number, on: boolean): void;
    owner(cell: number): number;
    /** The rule whose target the cell is (owning it or not), or -1. */
    writer(cell: number): number;
    /** Name the rule that writes a cell the host writes for it (a derived dataset's data); -1 clears. */
    setWriter(cell: number, rule: number): void;
    run(rule: number): number;
    invalidate(rule: number): void;
    dispose(rule: number): void;
    suspend(rule: number): void;
    resume(rule: number): number;
    track(cell: number): number;
    settle(): number;
    pending(): boolean;
    dirty(): Uint32Array;
    /** Register the runtime's re-read hook (see the note on the views above). */
    onGrow(cb: () => void): void;
    addCell(kind: number, structural: boolean): number;
    /** A contiguous block of n F64 cells (an instance's numeric slots); the
     *  host keeps blocks for reuse and clears them between lives. */
    addCells(n: number): number;
    clearCells(base: number, n: number): void;
    /** THE TRACK RING: `trackRing[trackCount[0]++] = cell` on a tracked read
     *  while a rule is active — no call; the kernel links the reads to the
     *  active rule when the body returns (`flush()` drains it too). */
    trackRing: Uint32Array;
    trackCount: Uint32Array;
    readonly trackCap: number;
    /** A rule's state bits (KERNEL_STATE), read off the kernel's own array — no call. */
    stateOf(rule: number): number;
    /** The kernel's scheduled-settle flag, viewed (no call). */
    pendingFlag: Int32Array;
    /** Does any rule subscribe to this cell? (a viewed list head — no call) */
    listened(cell: number): boolean;
    /** THE WRITE RING: `ring[count[0]++] = cell` after storing the value in
     *  `table` — no call. The kernel drains it before every rule run and at the
     *  settle; `flush()` drains it now (the host calls it when the ring is full). */
    ring: Uint32Array;
    ringCount: Uint32Array;
    readonly ringCap: number;
    flush(): void;
    freeCell(cell: number): void;
    state(rule: number): number;
    deps(rule: number): number[];
    /** How many times a rule has run in the current (or last) settle. */
    runs(rule: number): number;
    abort(): void;
    rewire(rule: number, edges: ArrayLike<number>): number;
    addRule(target: number, kind: number, flags: number, edges: ArrayLike<number>, body?: number): number;
    /** Views and the built-in visibility rule (kernel.md; view.ts). */
    /** Runtime EXPR rules: code words → their offset, a constant → its index,
     *  and the cells rules wrote since the last call (for the push sweep) — a
     *  list the caller owns. */
    addCode(words: ArrayLike<number>): number;
    addConst(v: number): number;
    /** How far the code and constant arenas reach — their high-water marks,
     *  which stay flat while freed blocks are reused (tooling: kernelStats). */
    codeUse(): {
        code: number;
        consts: number;
    };
    /** Per table, in one order (cells, rules, dynamic edges, views, code words,
     *  constants): what is live now, the most there has been, and the room the
     *  kernel holds; what one entry costs in bytes; the bytes the kernel holds in
     *  all. RuntimeMetrics' report reads these (memory.md); nothing else needs them. */
    live(): readonly number[];
    highWater(): readonly number[];
    capacities(): readonly number[];
    readonly unitBytes: readonly number[];
    arenaBytes(): number;
    readonly kind: "wasm" | "js";
    kdirty(): Uint32Array;
    addExprRule(target: number, flags: number, edges: ArrayLike<number>, codeOffset: number, ncode: number): number;
    viewLayout(layout: Record<string, number>): void;
    viewDprCell(cell: number): void;
    viewAdd(base: number, parent: number): number;
    viewParent(view: number, parent: number): void;
    viewRemove(view: number): void;
    visAdd(view: number, root: number): number;
    visRewire(rule: number): number;
    /** Auto-extent: `words` = [list cell | -1, inset cell | -1, child block base…]. */
    extentAdd(axis: number, target: number, words: ArrayLike<number>): number;
    extentRewire(rule: number, words: ArrayLike<number>): number;
    /** SimpleLayout's flow positions (unaligned, unflexed): `words` = [list cell | -1,
     *  spacing cell | -1, child block base…], a base OR'd with LAYOUT_NOWRITE when
     *  its slot is an author's. Absent where the host binds no such rule (the Mac's
     *  native kernel) — the layout's own pass places those. */
    layoutAdd?(axis: number, words: ArrayLike<number>): number;
    /** the layout's words given again (a child's extension moved: its fields re-linked) */
    layoutRewire?(rule: number, words: ArrayLike<number>): number;
}
/** dk_view_layout, field order (declare_kernel.h). */
export declare const VIEW_LAYOUT_FIELDS: readonly ["x", "y", "width", "height", "visible", "scale", "scaleX", "scaleY", "rotation", "skewX", "skewY", "pivotX", "pivotY", "scrollX", "scrollY", "ignoreScroll", "$scrollsOn", "rotateX", "rotateY", "translateZ", "$visOn", "$visScale", "$visX", "$visY", "$visW", "$visH", "$visMode", "ignoreClip", "xbase"];
/** An empty image: no compiled elements — everything is added at runtime.
 *  (Phase B's compiler output replaces this with the program's tables.) */
export declare function emptyImage(): Uint8Array;
export declare function instantiateKernel(wasm: Uint8Array, image: Uint8Array, host: KernelHost, caps?: KernelCaps): Promise<Kernel>;
/** The synchronous form, for hosts that can (the Mac's JavaScriptCore). */
export declare function instantiateKernelSync(wasm: Uint8Array, image: Uint8Array, host: KernelHost, caps?: KernelCaps): Kernel;
export declare function hasNativeKernel(): boolean;
/** The Mac host's native kernel: the C library in the process, reached
 *  through JavaScriptCore functions and zero-copy views (kernel.md Phase D). */
export declare function instantiateKernelNative(image: Uint8Array, host: KernelHost, caps?: KernelCaps): Kernel;
/** The embedded module's bytes (kernel-wasm.ts carries it as a string of one
 *  character per byte: no fetch, no file, no host plumbing — one artifact on
 *  every host). */
export declare function latin1Bytes(s: string): Uint8Array;
/** Decode a module served as base64 text: what a sibling kernel file may be
 *  given as on a host that mangles binary (reactive.ts kernelBytes). */
export declare function decodeWasm(b64: string): Uint8Array;
