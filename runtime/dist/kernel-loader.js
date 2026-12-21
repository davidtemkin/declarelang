// The kernel from JS — instantiate the WebAssembly (kernel/src/kernel.c via
// kernel/build.mjs, embedded as bytes in kernel-wasm.ts), place its arena in
// linear memory, bind the host callbacks, and expose the C ABI as plain
// functions plus typed-array views over the tables. One instance per program
// host; every host (browser, Mac's JavaScriptCore, node) loads it the same way.
//
// Nothing here knows the runtime: reactive.ts owns the instance and supplies
// the callbacks. See docs/system-design/kernel.md.
export const KERNEL_ERR = Object.freeze({ IMAGE: -1, ARENA: -2, OWNED: -3, CYCLE: -4, AFTER: -5, BOUND: -6, FULL: -7, BAD: -8, ABORT: -9 });
export const KERNEL_KIND = Object.freeze({ EXPR: 0, BODY: 1, DYNAMIC: 2 });
export const KERNEL_FLAG = Object.freeze({ YIELDING: 1, PHASE1: 2, PERCENT: 4 });
/** A layout child word's flag (kernel_layout_add): placed in the run, its slot not written. ADD it to the base. */
export const LAYOUT_NOWRITE = 0x80000000;
export const KERNEL_STATE = Object.freeze({ QUEUED: 1, DEAD: 2, SUSPENDED: 4, REWIRE: 8, UNLANDED: 16 });
/** The track ring's owner mark (declare_kernel.h): `OWNER | rule` closes the
 *  reads before it under `rule`; `OWNER | NOBODY` drops them. */
export const KERNEL_TRACK = Object.freeze({ OWNER: 0x80000000, NOBODY: 0x7fffffff });
export const CELL_KIND = Object.freeze({ F64: 0, REF: 1 });
/** dk_view_layout, field order (declare_kernel.h). */
export const VIEW_LAYOUT_FIELDS = ["x", "y", "width", "height", "visible", "scale", "scaleX", "scaleY", "rotation", "skewX", "skewY", "pivotX", "pivotY",
    "scrollX", "scrollY", "ignoreScroll", "$scrollsOn", "rotateX", "rotateY", "translateZ", "$visOn", "$visScale", "$visX", "$visY", "$visW", "$visH", "$visMode", "ignoreClip", "xbase"];
/** An empty image: no compiled elements — everything is added at runtime.
 *  (Phase B's compiler output replaces this with the program's tables.) */
export function emptyImage() {
    const b = new ArrayBuffer(32);
    const dv = new DataView(b);
    dv.setUint32(0, 0x4c4e524b, true);
    dv.setUint32(4, 1, true);
    return new Uint8Array(b);
}
/** The edge/word TRANSFER buffer's STARTING size, in 32-bit entries — the
 *  staging area a rule's dependency list crosses through. THE RUNTIME HAS NO
 *  CEILING ON HOW MANY CELLS A RULE MAY READ, so neither does this: the buffer
 *  GROWS to whatever a rule needs (`ensureScratch`), and the kernel holds the
 *  edges in its own arena afterwards.
 *
 *  ⚠ IT WAS A HARD 1024 AND A REAL PROGRAM EXCEEDED IT (2026-09-17): the
 *  desktop's Files browser has a rule reading 1,497 cells of a document model.
 *  The loader threw mid-settle, the window manager's focus never landed, no
 *  window was active, the chrome greyed out and clicks did nothing. Main's core
 *  has no such ceiling, so the ceiling itself was the defect — and raising it to
 *  a bigger arbitrary number would only move the cliff (DT, 2026-09-17: "as high
 *  as that limit is, it may not be high enough").
 *
 *  GROWING IS NOT FREE IN A BROWSER: `wasmMem.alloc` grows the WebAssembly
 *  memory when it must, and growing DETACHES every typed-array view over the old
 *  buffer. So a growth re-takes every view here and tells the runtime to re-read
 *  them (`onGrow`), synchronously, before the call that triggered it returns. */
const SCRATCH_START = 1 << 10;
/** The diagnostic tag, as errors.ts has it: this module imports nothing, so it
 *  keeps its own copy. The production strip (tools/internal/error-codes.mjs)
 *  reads the tag by name and codes what it marks. */
function diag(strings, ...values) {
    let out = strings[0];
    for (let i = 0; i < values.length; i++)
        out += String(values[i]) + strings[i + 1];
    return out;
}
function importsFor(host, hooks) {
    return {
        host: {
            body: (rule, elem, target) => host.body(rule, elem, target),
            after_steps: () => (host.afterSteps() ? 1 : 0),
            fire_changes: () => (host.fireChanges() ? 1 : 0),
            end_chain: () => host.endChain(),
            error: (code, rule) => host.error(code, rule),
            schedule: () => host.schedule(),
            decline: (rule) => host.decline(rule),
            reserve: (nodes) => hooks.reserve(nodes),
            sin: Math.sin, cos: Math.cos, tan: Math.tan,
        },
    };
}
const withDefaults = (caps) => ({ extra_elems: 0, extra_cells: 0, extra_rules: 0, dyn_edges: 0, ring: 0, code_words: 0, consts: 0, track_ring: 0, ...caps });
export async function instantiateKernel(wasm, image, host, caps = {}) {
    // Synchronous where the engine allows it (JavaScriptCore, Firefox, node);
    // Chrome refuses main-thread compilation past 4 KB, so fall back to async.
    const hooks = { reserve: () => { } };
    const imports = importsFor(host, hooks);
    let instance;
    try {
        instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), imports);
    }
    catch {
        instance = (await WebAssembly.instantiate(wasm, imports)).instance;
    }
    return bind(instance, image, withDefaults(caps), hooks);
}
/** The synchronous form, for hosts that can (the Mac's JavaScriptCore). */
export function instantiateKernelSync(wasm, image, host, caps = {}) {
    const hooks = { reserve: () => { } };
    return bind(new WebAssembly.Instance(new WebAssembly.Module(wasm), importsFor(host, hooks)), image, withDefaults(caps), hooks);
}
/** declare_kernel.h: a capacity is spent */
const DK_ERR_FULL = -7;
const EMPTY_U32 = new Uint32Array(0);
/** dk_view_layout.xbase when a runtime's views keep their extension in their own block */
const NO_SLOT = 0xffffffff;
const NO_NEED = {};
/** a visibility rule reads 18 slots on each ancestor: room for a deep chain */
const VIS_NEED = { rules: 1, nodes: 18 * 64 };
/** (refused for room part-way, a rewire is asked again whole: it gives its reads back first) */
const VIS_REWIRE_NEED = { nodes: 18 * 64 };
/** an auto-extent reads 17 slots per child, and keeps its words in the code arena */
const extentNeed = (words, rules) => ({ rules, nodes: 17 * words + 1, code: 2 * words });
function wasmMem(x) {
    const mem = x.memory;
    let heap = (x.__heap_base.value + 7) & ~7;
    const buf = () => mem.buffer;
    // A wasm32 address is UNSIGNED, but an export hands it to JS as an i32: past
    // 2 GB of memory (a kernel grown many times — the old tables stay behind) the
    // table's address comes back negative. Every view reads its address unsigned.
    return {
        // 8-byte alignment in ARITHMETIC — `& ~7` is a 32-bit signed op, and past
        // 2 GB it wraps the heap negative
        alloc(bytes) { const at = heap; const end = at + bytes; if (end > mem.buffer.byteLength)
            mem.grow(Math.ceil((end - mem.buffer.byteLength) / 65536)); heap = Math.ceil(end / 8) * 8; return at; },
        extend(at, was, bytes) {
            if (heap !== Math.ceil((at + was) / 8) * 8)
                return false;
            const end = at + bytes;
            if (end > mem.buffer.byteLength)
                mem.grow(Math.ceil((end - mem.buffer.byteLength) / 65536));
            heap = Math.ceil(end / 8) * 8;
            return true;
        },
        release(at, bytes) {
            if (heap !== Math.ceil((at + bytes) / 8) * 8)
                return false;
            heap = at;
            return true;
        },
        u8: (at, n) => new Uint8Array(buf(), at >>> 0, n),
        u32: (at, n) => new Uint32Array(buf(), at >>> 0, n),
        i32: (at, n) => new Int32Array(buf(), at >>> 0, n),
        f64: (at, n) => new Float64Array(buf(), at >>> 0, n),
    };
}
function nativeKernel() {
    const g = globalThis;
    return g.__declareNativeKernel ?? null;
}
export function hasNativeKernel() { return nativeKernel() !== null; }
function nativeMem(nk) {
    const A = nk.args;
    const view = (at, kind, n) => { A[0] = at; A[1] = kind; A[2] = n; return nk.view(); };
    return {
        alloc: (bytes) => { A[0] = bytes; return nk.alloc(); },
        u8: (at, n) => view(at, 0, n),
        u32: (at, n) => view(at, 1, n),
        f64: (at, n) => view(at, 2, n),
        i32: (at, n) => view(at, 3, n),
    };
}
/** The ABI as the loader calls it — `x.kernel_run(k, rule)` — over a native
 *  kernel whose functions read their arguments from the `args` block. */
function nativeCalls(nk) {
    const A = nk.args;
    const calls = {};
    for (const name of Object.keys(nk)) {
        const f = nk[name];
        if (typeof f !== "function" || !name.startsWith("kernel_"))
            continue;
        const fn = f.bind(nk);
        calls[name] = (a = 0, b = 0, c = 0, d = 0, e = 0, g = 0, h = 0, i = 0, j = 0) => {
            A[0] = a;
            A[1] = b;
            A[2] = c;
            A[3] = d;
            A[4] = e;
            A[5] = g;
            A[6] = h;
            A[7] = i;
            A[8] = j;
            return fn();
        };
    }
    return calls;
}
/** The Mac host's native kernel: the C library in the process, reached
 *  through JavaScriptCore functions and zero-copy views (kernel.md Phase D). */
export function instantiateKernelNative(image, host, caps = {}) {
    const nk = nativeKernel();
    if (nk === null)
        throw new Error("kernel: no native kernel installed");
    const hooks = { reserve: () => { } };
    // each callback reads its arguments before it calls anything that could call back in
    const IO = nk.io;
    nk.setHost(() => { IO[3] = host.body(IO[0], IO[1], IO[2]); }, () => { IO[3] = host.afterSteps() ? 1 : 0; }, () => { IO[3] = host.fireChanges() ? 1 : 0; }, () => { host.endChain(); }, () => { host.error(IO[0], IO[1]); }, () => { host.schedule(); }, () => { host.decline(IO[0]); }, () => { hooks.reserve(IO[0]); });
    globalThis.__declareKernelKind = "native";
    return bindWith(nativeCalls(nk), nativeMem(nk), image, withDefaults(caps), hooks);
}
function bind(instance, image, c, hooks) {
    const x = instance.exports;
    globalThis.__declareKernelKind = "wasm";
    return bindWith(x, wasmMem(x), image, c, hooks);
}
function bindWith(x, mem, image, c, hooks) {
    const imgAt = mem.alloc(image.length);
    mem.u8(imgAt, image.length).set(image);
    const capsAt = mem.alloc(32);
    const writeCaps = (cc) => { mem.u32(capsAt, 8).set([cc.extra_elems, cc.extra_cells, cc.extra_rules, cc.dyn_edges, cc.ring, cc.code_words, cc.consts, cc.track_ring]); };
    writeCaps(c);
    const arenaBytes = x.kernel_arena_size(imgAt, image.length, capsAt);
    if (arenaBytes === 0)
        throw new Error("kernel: bad image");
    // (the loader's own small buffers before the arena: the arena is the LAST allocation, so a growth
    // extends it where it stands — reserve below — and leaves nothing behind)
    const usageAt = mem.alloc(48);
    const liveAt = mem.alloc(24);
    const ringCapAt = mem.alloc(4);
    let scratchCap = SCRATCH_START;
    let scratchAt = mem.alloc(4 * scratchCap);
    let arenaAt = mem.alloc(arenaBytes);
    let arenaSize = arenaBytes; // the arena now; a growth extends it, or lays the tables out in a larger one
    const k = x.kernel_load(imgAt, image.length, capsAt, arenaAt, arenaBytes, 0);
    if (k === 0)
        throw new Error("kernel: load failed");
    // what the image itself holds, per table: a capacity is image + extra
    const usage = () => { x.kernel_usage(k, usageAt); return mem.u32(usageAt, 12); };
    // what each table's entry costs, from the kernel's own layout (kernel_unit_bytes)
    x.kernel_unit_bytes(liveAt);
    const unitBytes = [...mem.u32(liveAt, 6)];
    const u0 = usage();
    const base = { cells: u0[0], rules: u0[2], elems: u0[6], code: u0[8], consts: u0[10] };
    let caps = { ...c };
    // the TABLE's size — the image's cells plus the extra the capacities ask for;
    // never the cells in use plus the extra, which equals it only at load
    let capacity = base.cells + c.extra_cells;
    let tableAt = x.kernel_table(k);
    let nullsAt = x.kernel_nulls(k);
    let ringAt = x.kernel_ring(k, ringCapAt);
    const ringCap = mem.u32(ringCapAt, 1)[0];
    let trackAt = x.kernel_track_ring(k, ringCapAt);
    const trackCap = mem.u32(ringCapAt, 1)[0];
    let stateAt = x.kernel_state_ptr(k, ringCapAt);
    const ruleStride = mem.u32(ringCapAt, 1)[0];
    let ruleCap = x.kernel_rule_cap(k);
    // Views are taken after every allocation, and again after the kernel grows (retake).
    const table0 = mem.f64(tableAt, capacity);
    const active0 = mem.i32(x.kernel_active_ptr(k), 1);
    const ring0 = mem.u32(ringAt, ringCap);
    const ringCount0 = mem.u32(x.kernel_ring_count(k), 1);
    const trackRing0 = mem.u32(trackAt, trackCap);
    const trackCount0 = mem.u32(x.kernel_track_count(k), 1);
    let ruleState = mem.u8(stateAt, ruleCap * ruleStride);
    const pendingFlag0 = mem.i32(x.kernel_pending_ptr(k), 1);
    let cellDyn = mem.u32(x.kernel_cell_dyn_ptr(k), capacity);
    const staticCells = x.kernel_static_cells(k);
    let scratch = mem.u32(scratchAt, scratchCap);
    let onGrow = null;
    /** Re-take every view and hand the fresh ones back to whoever cached them.
     *  Called after any allocation that may have grown (and so detached) memory. */
    const retake = () => {
        self.capacity = capacity;
        scratch = mem.u32(scratchAt, scratchCap);
        self.table = mem.f64(tableAt, capacity);
        self.nulls = mem.u8(nullsAt, capacity);
        self.bodyNull = mem.u8(x.kernel_body_null(k), 1);
        self.active = mem.i32(x.kernel_active_ptr(k), 1);
        self.ring = mem.u32(ringAt, ringCap);
        self.ringCount = mem.u32(x.kernel_ring_count(k), 1);
        self.trackRing = mem.u32(trackAt, trackCap);
        self.trackCount = mem.u32(x.kernel_track_count(k), 1);
        self.pendingFlag = mem.i32(x.kernel_pending_ptr(k), 1);
        ruleState = mem.u8(stateAt, ruleCap * ruleStride);
        cellDyn = mem.u32(x.kernel_cell_dyn_ptr(k), capacity);
        onGrow?.();
    };
    /** Make room for `n` entries. Doubling, so a program that reads a lot of
     *  cells pays a handful of allocations over its whole life, not one per rule. */
    const ensureScratch = (n) => {
        if (n <= scratchCap)
            return;
        let cap = scratchCap;
        while (cap < n)
            cap *= 2;
        let at;
        // (where it stands when it is the last block: it stays next to the arena, which can then give
        // it back and extend — reserve)
        try {
            if (mem.extend?.(scratchAt, 4 * scratchCap, 4 * cap) === true) {
                scratchCap = cap;
                retake();
                return;
            }
            at = mem.alloc(4 * cap);
        }
        catch (e) {
            // the one honest ceiling: the host would not give us the memory. Say so
            // with the number, rather than leaving a rule half-wired.
            throw new Error(diag `kernel: could not stage a rule's ${n} dependencies — the host refused ${(4 * cap / 1024) | 0} KB (${String(e)})`);
        }
        scratchCap = cap;
        scratchAt = at;
        retake();
    };
    /** GROWTH (kernel.c kernel_grow): any table that would be past half full
     *  doubles. Checked after every settle, and when an allocating call reports
     *  DK_ERR_FULL — which may be from inside a settle (a body building rows): the
     *  kernel keeps its address and holds no table address across a host call, so
     *  its tables can move at any time. The old tables are left behind (WebAssembly
     *  memory cannot shrink; on the Mac the first arena also holds the kernel).
     *  Returns whether the kernel grew. */
    const reserve = (need = NO_NEED) => {
        const u = usage();
        // a table doubles until what it holds — plus what the call about to be made needs — fills at most
        // three quarters of it
        const grown = (used, cap, more = 0) => { let n = cap; while ((used + more) * 4 > n * 3)
            n *= 2; return n; };
        const cells = grown(u[0], u[1], need.cells), rules = grown(u[2], u[3], need.rules), nodes = grown(u[4], u[5], need.nodes);
        const elems = grown(u[6], u[7], need.elems), code = grown(u[8], u[9], need.code), consts = grown(u[10], u[11], need.consts);
        if (cells === u[1] && rules === u[3] && nodes === u[5] && elems === u[7] && code === u[9] && consts === u[11])
            return false;
        const next = { ...caps, extra_cells: cells - base.cells, extra_rules: rules - base.rules, dyn_edges: nodes,
            extra_elems: elems - base.elems, code_words: code - base.code, consts: consts - base.consts };
        writeCaps(next);
        const bytes = x.kernel_arena_size(imgAt, image.length, capsAt);
        // where it stands when it can (kernel_grow moves the tables up within it), else a larger one
        let inPlace = bytes !== 0 && mem.extend?.(arenaAt, arenaSize, bytes) === true;
        // (the staging buffer is all that stands after the arena: it steps aside — given back, the
        // arena extended, the buffer placed after it again with what it held, which a call being
        // retried has yet to read)
        if (!inPlace && bytes !== 0 && scratchAt === Math.ceil((arenaAt + arenaSize) / 8) * 8) {
            const held = scratch.slice();
            if (mem.release?.(scratchAt, 4 * scratchCap) === true) {
                // (put back whether or not the arena extended: a host that refuses the memory throws from
                // `extend`, and the buffer's room must not be left free while the buffer is in use — the
                // room it takes back is the room just given, so this cannot be refused)
                try {
                    inPlace = mem.extend?.(arenaAt, arenaSize, bytes) === true;
                }
                finally {
                    scratchAt = mem.alloc(4 * scratchCap);
                    mem.u32(scratchAt, scratchCap).set(held);
                }
            }
        }
        const at = bytes === 0 ? 0 : inPlace ? arenaAt : mem.alloc(bytes);
        const grew = at !== 0 && x.kernel_grow(k, imgAt, image.length, capsAt, at, bytes) !== 0;
        writeCaps(grew ? next : caps);
        if (grew) {
            arenaSize = bytes;
            arenaAt = at;
        }
        if (!grew) {
            retake();
            return false;
        } // the allocation may have moved memory under the views
        caps = next;
        capacity = base.cells + caps.extra_cells;
        tableAt = x.kernel_table(k);
        nullsAt = x.kernel_nulls(k);
        ringAt = x.kernel_ring(k, ringCapAt);
        trackAt = x.kernel_track_ring(k, ringCapAt);
        stateAt = x.kernel_state_ptr(k, ringCapAt);
        ruleCap = x.kernel_rule_cap(k);
        retake();
        return true;
    };
    /** An allocating call, and what it needs: on DK_ERR_FULL, grow for that need and try once more. */
    const roomy = (need, call) => {
        const r = call();
        return r === DK_ERR_FULL && reserve(need) ? call() : r;
    };
    // the kernel asks, before draining a rule's reads, when they may not fit the edge table
    hooks.reserve = (nodes) => { reserve({ nodes }); };
    const edgesIn = (edges) => {
        ensureScratch(edges.length);
        scratch.set(edges);
        return edges.length;
    };
    const self = {
        table: table0, nulls: mem.u8(nullsAt, capacity), bodyNull: mem.u8(x.kernel_body_null(k), 1), active: active0, capacity,
        cells: () => x.kernel_cells(k), rules: () => x.kernel_rules(k),
        tableSize: () => usage()[1],
        codeUse: () => { const u = usage(); return { code: u[8], consts: u[10] }; },
        live: () => { x.kernel_live(k, liveAt); return [...mem.u32(liveAt, 6)]; },
        highWater: () => { const u = usage(); return [u[0], u[2], u[4], u[6], u[8], u[10]]; },
        capacities: () => { const u = usage(); return [u[1], u[3], u[5], u[7], u[9], u[11]]; },
        unitBytes,
        arenaBytes: () => arenaSize,
        kind: "wasm",
        write: (cell, v) => x.kernel_write(k, cell, v),
        set: (cell, v) => x.kernel_set(k, cell, v),
        touch: (cell) => { x.kernel_touch(k, cell); },
        isSet: (cell) => x.kernel_is_set(k, cell) === 1,
        own: (cell, rule) => x.kernel_own(k, cell, rule),
        release: (cell, rule) => { x.kernel_release(k, cell, rule); },
        // a host built before this entry existed lacks it: the mark then stays as set
        setPercent: (rule, on) => { x.kernel_set_percent?.(k, rule, on ? 1 : 0); },
        owner: (cell) => x.kernel_owner(k, cell),
        writer: (cell) => x.kernel_writer(k, cell),
        setWriter: (cell, rule) => { x.kernel_set_writer(k, cell, rule); },
        // (a callback that throws through the kernel unwinds its pulls without their ends: said, so the
        // next request starts with visits of its own)
        run: (rule) => { try {
            return x.kernel_run(k, rule);
        }
        catch (e) {
            x.kernel_pull_unwound?.(k);
            throw e;
        } },
        invalidate: (rule) => { x.kernel_invalidate(k, rule); },
        dispose: (rule) => { x.kernel_dispose(k, rule); },
        suspend: (rule) => { x.kernel_suspend(k, rule); },
        resume: (rule) => x.kernel_resume(k, rule),
        track: (cell) => roomy({ nodes: 1 }, () => x.kernel_track(k, cell)),
        settle: () => { const r = x.kernel_settle(k); reserve(); return r; },
        pending: () => x.kernel_pending(k) === 1,
        // (drained without a copy into a buffer of ours: the kernel's own list, read where it is)
        dirty: () => { const n = x.kernel_dirty(k, 0, 0); return n === 0 ? EMPTY_U32 : mem.u32(x.kernel_dirty_list(k), n).slice(); },
        /** Re-read the views after a growth — the runtime caches them (reactive.ts bindKernel). */
        onGrow: (cb) => { onGrow = cb; },
        addCell: (kind, structural) => roomy({ cells: 1 }, () => x.kernel_add_cell(k, kind, structural ? 1 : 0)),
        addCells: (n) => roomy({ cells: n }, () => x.kernel_add_cells(k, n, 0)),
        clearCells: (base, n) => { x.kernel_clear_cells(k, base, n); },
        ring: ring0, ringCount: ringCount0, ringCap,
        trackRing: trackRing0, trackCount: trackCount0, trackCap,
        stateOf: (rule) => ruleState[rule * ruleStride],
        pendingFlag: pendingFlag0,
        listened: (cell) => cell < staticCells || cellDyn[cell] !== 0xffffffff,
        flush: () => { x.kernel_flush(k); },
        addCode: (words) => roomy({ code: words.length }, () => { ensureScratch(words.length); scratch.set(words); return x.kernel_add_code(k, scratchAt, words.length); }),
        addConst: (v) => roomy({ consts: 1 }, () => x.kernel_add_const(k, v)),
        // A copy, not a view of the buffer: the push sweep runs pushes that can
        // build views (a State applying), whose own rules drain this list again
        // into the same buffer while the outer sweep is still reading it.
        kdirty: () => { const n = x.kernel_kdirty(k, 0, 0); return n === 0 ? EMPTY_U32 : mem.u32(x.kernel_kdirty_list(k), n).slice(); },
        addExprRule: (target, flags, edges, codeOffset, ncode) => roomy({ rules: 1, nodes: edges.length }, () => { const n = edgesIn(edges); return x.kernel_add_rule(k, target, 0, flags, scratchAt, n, codeOffset, ncode, 0); }),
        viewLayout: (layout) => { scratch.set(VIEW_LAYOUT_FIELDS.map((f) => layout[f] ?? (f === "xbase" ? NO_SLOT : 0))); x.kernel_view_layout(k, scratchAt); },
        viewDprCell: (cell) => { x.kernel_view_dpr_cell(k, cell); },
        viewAdd: (at, parent) => roomy({ elems: 1 }, () => x.kernel_view_add(k, at, parent)),
        viewParent: (view, parent) => { x.kernel_view_parent(k, view, parent); },
        viewRemove: (view) => { x.kernel_view_remove(k, view); },
        visAdd: (view, root) => roomy(VIS_NEED, () => x.kernel_vis_add(k, view, root)),
        visRewire: (rule) => roomy(VIS_REWIRE_NEED, () => x.kernel_vis_rewire(k, rule)),
        // the staging pointer is read AFTER edgesIn: a growth moves it, and JS
        // evaluates arguments left to right, so an inline `scratchAt` would be stale
        extentAdd: (axis, target, words) => roomy(extentNeed(words.length, 1), () => { const n = edgesIn(words); return x.kernel_extent_add(k, axis, target, scratchAt, n); }),
        extentRewire: (rule, words) => roomy(extentNeed(words.length, 0), () => { const n = edgesIn(words); return x.kernel_extent_rewire(k, rule, scratchAt, n); }),
        layoutAdd: (axis, words) => roomy(extentNeed(words.length, 1), () => { const n = edgesIn(words); return x.kernel_layout_add(k, axis, scratchAt, n); }),
        layoutRewire: (rule, words) => roomy(extentNeed(words.length, 0), () => { const n = edgesIn(words); return x.kernel_layout_rewire(k, rule, scratchAt, n); }),
        freeCell: (cell) => { x.kernel_free_cell(k, cell); },
        state: (rule) => x.kernel_state(k, rule),
        deps: (rule) => { const n = x.kernel_deps(k, rule, scratchAt, scratchCap); return Array.from(scratch.subarray(0, Math.min(n, scratchCap))); },
        runs: (rule) => x.kernel_runs(k, rule),
        abort: () => { x.kernel_abort(k); },
        rewire: (rule, edges) => roomy({ nodes: edges.length }, () => { const n = edgesIn(edges); return x.kernel_rewire(k, rule, scratchAt, n); }),
        addRule: (target, kind, flags, edges, body = 0) => roomy({ rules: 1, nodes: edges.length }, () => { const n = edgesIn(edges); return x.kernel_add_rule(k, target, kind, flags, scratchAt, n, 0, 0, body); }),
    };
    return self;
}
/** The embedded module's bytes (kernel-wasm.ts carries it as a string of one
 *  character per byte: no fetch, no file, no host plumbing — one artifact on
 *  every host). */
export function latin1Bytes(s) {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++)
        out[i] = s.charCodeAt(i);
    return out;
}
/** Decode a module served as base64 text: what a sibling kernel file may be
 *  given as on a host that mangles binary (reactive.ts kernelBytes). */
export function decodeWasm(b64) {
    const T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const n = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    const out = new Uint8Array((b64.length * 3) / 4 - n);
    let acc = 0, bits = 0, o = 0;
    for (let i = 0; i < b64.length; i++) {
        const ch = b64.charCodeAt(i);
        if (ch === 61)
            break;
        acc = (acc << 6) | T.indexOf(b64[i]);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[o++] = (acc >> bits) & 255;
        }
    }
    return out;
}
//# sourceMappingURL=kernel-loader.js.map