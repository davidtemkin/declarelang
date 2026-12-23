// cell kinds (declare_kernel.h)
const F64 = 0, REF = 1;
// rule kinds
const K_EXPR = 0, K_BODY = 1, K_DYNAMIC = 2, K_VIS = 3, K_EXTENT = 4, K_LAYOUT = 5;
const LAYOUT_NOWRITE = 0x80000000;
// rule flags
const F_YIELDING = 1, F_PHASE1 = 2, F_PERCENT = 4;
// rule states
const ST_QUEUED = 1, ST_DEAD = 2, ST_SUSPENDED = 4, ST_REWIRE = 8, ST_UNLANDED = 16, ST_RUNNING = 32;
/** kernel.c ST_ONSTACK: on the path a raise in height is being carried down now */
const ST_ONSTACK = 128;
// errors
/** the track ring's owner mark (declare_kernel.h DK_TRACK_OWNER / DK_TRACK_NOBODY) */
const TRACK_OWNER = 0x80000000, TRACK_NOBODY = 0x7fffffff;
const OK = 0, ERR_OWNED = -3, ERR_CYCLE = -4, ERR_AFTER = -5, ERR_BOUND = -6, ERR_BAD = -8, ERR_ABORT = -9;
const CYCLE_LIMIT = 100, AFTER_LIMIT = 100;
const NONE = 0xffffffff;
// the opcodes, in the header's order
const OP_END = 0, OP_LOAD = 1, OP_CONST = 2, OP_ADD = 3, OP_SUB = 4, OP_MUL = 5, OP_DIV = 6, OP_MOD = 7, OP_NEG = 8, OP_MIN = 9, OP_MAX = 10, OP_ABS = 11, OP_FLOOR = 12, OP_CEIL = 13, OP_ROUND = 14, OP_SQRT = 15, OP_LT = 16, OP_LE = 17, OP_GT = 18, OP_GE = 19, OP_EQ = 20, OP_NE = 21, OP_AND = 22, OP_OR = 23, OP_NOT = 24, OP_SELECT = 25, OP_CLAMP = 26, OP_NULL = 27, OP_COALESCE = 28;
/** JS truthiness for a number: 0, -0 and NaN are false. */
const truthy = (x) => x === x && x !== 0;
export function instantiateKernelJS(host, caps = {}) {
    const ringCap = caps.ring ?? 1 << 14;
    const trackCap = caps.track_ring ?? 1 << 14;
    // THE OPENING CAPACITIES are the ones every kernel opens at (reactive.ts
    // DEFAULT_CAPS). Typed arrays are allocated, not written, so the reserve costs
    // no memory until it is used; every table doubles on demand (grow, growRules,
    // allocEdge), so none of them is a ceiling.
    let capacity = Math.max(1024, caps.extra_cells ?? 1 << 16);
    let table = new Float64Array(capacity);
    /** kernel.c cell_null: 1 when the cell holds null (its slot then holds 0) */
    let nullOf = new Uint8Array(capacity);
    const bodyNull = new Uint8Array(1);
    let kindOf = new Uint8Array(capacity); // low 7 bits kind, 0x80 structural
    // OWNER + 1, so 0 means none and a fresh table needs no fill: memory that is
    // reserved but never written stays out of the page's footprint
    let ownerOf = new Int32Array(capacity);
    /** The rule that writes the cell, + 1 (0 = none): its target, or what its run wrote — what a read
     *  of the cell is ordered after (kernel.c cell_writer). */
    let writerOf = new Int32Array(capacity);
    /** THE CELLS A RULE WRITES, as a list per rule through the cells (kernel.c cell_wnext/cell_wprev:
     *  cell + 1, 0 = none): a rule's height raised, the readers of each are raised past it. */
    let wNext = new Uint32Array(capacity), wPrev = new Uint32Array(capacity);
    let setFlag = new Uint8Array(capacity);
    let dirtyFlag = new Uint8Array(capacity);
    let kdirtyFlag = new Uint8Array(capacity);
    let markOf = new Uint32Array(capacity);
    /** cell → the rules that read it: a doubly linked list of pool edges per cell
     *  (head/tail are edge + 1, 0 = none), in subscription order. Each rule keeps
     *  the edge ids beside its cells, so unlinking is O(1) with no per-cell object.
     *  A repeat link is a second edge; invalidate is idempotent, so a wake is the same. */
    let cellHead = new Uint32Array(capacity), cellTail = new Uint32Array(capacity);
    let edgeCap = Math.max(1024, caps.dyn_edges ?? 1 << 14);
    /** A NODE is one read — kernel.c's `Node {rule, cell, next_cell, prev_cell, next_rule}`:
     *  on its cell's subscriber list (doubly linked, subscription order) and on its
     *  rule's read list (singly linked, NEWEST FIRST). Links are node + 1, 0 = none. */
    let eRule = new Int32Array(edgeCap), eCell = new Uint32Array(edgeCap), eNext = new Uint32Array(edgeCap), ePrev = new Uint32Array(edgeCap), eNextRule = new Uint32Array(edgeCap), ePrevRule = new Uint32Array(edgeCap);
    let edgeCount = 0, edgeFree = 0, edgesFree = 0; // edgeFree = edge + 1 of the first free edge (0 = none), linked through eNext
    const ownerGet = (cell) => ownerOf[cell] - 1;
    const ownerSet = (cell, rule) => { ownerOf[cell] = rule + 1; };
    const FREE_CELL = -2; // ownerGet of a cell on the free list
    const ring = new Uint32Array(ringCap), ringCount = new Uint32Array(1);
    const trackRing = new Uint32Array(trackCap), trackCount = new Uint32Array(1);
    const active = new Int32Array(1).fill(-1);
    const pendingFlag = new Int32Array(1);
    // ── THE RULES, as columns (kernel.c's Rule records, one typed array per field) ──
    let ruleCap = Math.max(1024, caps.extra_rules ?? 1024), nrules = 0;
    let rTarget = new Int32Array(ruleCap), rElem = new Uint32Array(ruleCap), rOwns = new Int32Array(ruleCap);
    let rKind = new Uint8Array(ruleCap), rFlags = new Uint8Array(ruleCap), rState = new Uint8Array(ruleCap), rPhase = new Uint8Array(ruleCap);
    let rCode0 = new Uint32Array(ruleCap), rNcode = new Uint32Array(ruleCap), rBody = new Uint32Array(ruleCap);
    let rStamp = new Uint32Array(ruleCap), rRuns = new Uint32Array(ruleCap), rSerial = new Uint32Array(ruleCap);
    let rDynHead = new Uint32Array(ruleCap); // node + 1 of the newest read (0 = none)
    // THE ORDER (kernel.c): a rule's HEIGHT is above every rule that writes what it reads, and a settle
    // runs the lowest first; rules in a LOOP (each reads, through others, what it writes) share one
    // height and run in the order they were woken. rLoop: the loop's first rule + 1 (0 = none), its
    // rules in a ring (rLNext/rLPrev), its size at that rule (rLSize). rQNext/rQPrev: the rule's place
    // in its height's queue (rule + 1). rWHead: the first cell it writes + 1.
    let rH = new Uint32Array(ruleCap), rLoop = new Int32Array(ruleCap), rLNext = new Int32Array(ruleCap), rLPrev = new Int32Array(ruleCap), rLSize = new Int32Array(ruleCap);
    let rQNext = new Uint32Array(ruleCap), rQPrev = new Uint32Array(ruleCap), rWHead = new Uint32Array(ruleCap), rRanAt = new Uint32Array(ruleCap), rRelinks = new Uint32Array(ruleCap);
    const growRules = () => {
        const cap = ruleCap * 2;
        const g = (a) => { const b = new a.constructor(cap); b.set(a); return b; };
        rTarget = g(rTarget);
        rElem = g(rElem);
        rOwns = g(rOwns);
        rKind = g(rKind);
        rFlags = g(rFlags);
        rState = g(rState);
        rPhase = g(rPhase);
        rCode0 = g(rCode0);
        rNcode = g(rNcode);
        rBody = g(rBody);
        rStamp = g(rStamp);
        rRuns = g(rRuns);
        rSerial = g(rSerial);
        rDynHead = g(rDynHead);
        rH = g(rH);
        rLoop = g(rLoop);
        rLNext = g(rLNext);
        rLPrev = g(rLPrev);
        rLSize = g(rLSize);
        rQNext = g(rQNext);
        rQPrev = g(rQPrev);
        rWHead = g(rWHead);
        rRanAt = g(rRanAt);
        rRelinks = g(rRelinks);
        ruleCap = cap;
    };
    const known = (rule) => rule >= 0 && rule < nrules;
    const consts = [];
    const code = [];
    // REUSE of the code and constant arenas (kernel.c code_take/code_give): a
    // freed rule's bytecode, constants and lists come back. A block of up to
    // CODE_EXACT words is reused by its exact length, unrounded; a longer one
    // takes the smallest power of two that holds it, so it too comes back for any
    // later block of its class, however long.
    const CONST_SEEN = 64, CODE_EXACT = 64;
    const codeFree = [];
    let codeFreeWords = 0; // the words on codeFree's lists (kernel_live's code count)
    const constFree = [];
    const codeSlot = (n) => {
        if (n <= CODE_EXACT)
            return [n, n];
        let c = 7;
        while ((1 << c) < n)
            c++;
        return [CODE_EXACT + 1 + (c - 7), 1 << c];
    };
    const codeTake = (n) => {
        const [slot, size] = codeSlot(n);
        const list = n >= 1 ? codeFree[slot] : undefined;
        if (list !== undefined && list.length > 0) {
            codeFreeWords -= size;
            return list.pop();
        }
        const at = code.length;
        for (let i = 0; i < size; i++)
            code.push(0);
        return at;
    };
    const codeGive = (off, n) => {
        if (n === 0 || off + n > code.length)
            return;
        const [slot, size] = codeSlot(n);
        (codeFree[slot] ??= []).push(off);
        codeFreeWords += size;
    };
    let ncells = 0;
    const cellFree = [];
    const ruleFree = [];
    let serial = 0, stamp = 0;
    let flushing = false, aborted = false;
    const dirtyList = [], kdirtyList = [];
    // THE QUEUE: per phase, a list per height (rule + 1; 0 = none); the lowest height with work runs first
    let bHead = [new Uint32Array(64), new Uint32Array(64)], bTail = [new Uint32Array(64), new Uint32Array(64)];
    const qLow = [0, 0], qHigh = [-1, -1], qCount = [0, 0];
    const queued = () => qCount[0] > 0 || qCount[1] > 0;
    let onGrowCb = null;
    const grow = (need) => {
        if (need <= capacity)
            return;
        let cap = capacity;
        while (cap < need)
            cap *= 2;
        const t = new Float64Array(cap);
        t.set(table);
        table = t;
        const nu = new Uint8Array(cap);
        nu.set(nullOf);
        nullOf = nu;
        const k2 = new Uint8Array(cap);
        k2.set(kindOf);
        kindOf = k2;
        const o = new Int32Array(cap);
        o.set(ownerOf);
        ownerOf = o;
        const wr = new Int32Array(cap);
        wr.set(writerOf);
        writerOf = wr;
        const wn = new Uint32Array(cap);
        wn.set(wNext);
        wNext = wn;
        const wp = new Uint32Array(cap);
        wp.set(wPrev);
        wPrev = wp;
        const s = new Uint8Array(cap);
        s.set(setFlag);
        setFlag = s;
        const d = new Uint8Array(cap);
        d.set(dirtyFlag);
        dirtyFlag = d;
        const kd = new Uint8Array(cap);
        kd.set(kdirtyFlag);
        kdirtyFlag = kd;
        const ch = new Uint32Array(cap);
        ch.set(cellHead);
        cellHead = ch;
        const ct = new Uint32Array(cap);
        ct.set(cellTail);
        cellTail = ct;
        const m = new Uint32Array(cap);
        m.set(markOf);
        markOf = m;
        capacity = cap;
        self.table = table;
        self.nulls = nullOf;
        self.capacity = cap;
        onGrowCb?.();
    };
    // ── subscription ──────────────────────────────────────────────────────────
    const allocEdge = () => {
        if (edgeFree !== 0) {
            const e = edgeFree - 1;
            edgeFree = eNextRule[e];
            edgesFree--;
            return e;
        }
        if (edgeCount === edgeCap) {
            const cap = edgeCap * 2;
            const r = new Int32Array(cap);
            r.set(eRule);
            eRule = r;
            const c = new Uint32Array(cap);
            c.set(eCell);
            eCell = c;
            const n = new Uint32Array(cap);
            n.set(eNext);
            eNext = n;
            const pv = new Uint32Array(cap);
            pv.set(ePrev);
            ePrev = pv;
            const nr = new Uint32Array(cap);
            nr.set(eNextRule);
            eNextRule = nr;
            const pr = new Uint32Array(cap);
            pr.set(ePrevRule);
            ePrevRule = pr;
            edgeCap = cap;
        }
        return edgeCount++;
    };
    /** take a node out of its cell's list: O(1), both directions linked (kernel.c unlink_cell) */
    const unlinkCell = (e) => {
        const cell = eCell[e], nx = eNext[e], pv = ePrev[e];
        if (pv !== 0)
            eNext[pv - 1] = nx;
        else
            cellHead[cell] = nx;
        if (nx !== 0)
            ePrev[nx - 1] = pv;
        else
            cellTail[cell] = pv;
    };
    const freeNode = (e) => { eRule[e] = -1; eNextRule[e] = edgeFree; ePrevRule[e] = 0; eNext[e] = 0; ePrev[e] = 0; edgeFree = e + 1; edgesFree++; };
    /** kernel.c link: append to the cell's subscribers, PREPEND to the rule's reads */
    const link = (rule, cell) => {
        if ((rState[rule] & ST_DEAD) !== 0)
            return; // a dead rule takes no edges (kernel.c link)
        if (ownerGet(cell) === FREE_CELL)
            return; // nor a freed cell subscribers (kernel.c link)
        const e = allocEdge();
        eRule[e] = rule;
        eCell[e] = cell;
        eNext[e] = 0;
        const tail = cellTail[cell];
        ePrev[e] = tail;
        if (tail !== 0)
            eNext[tail - 1] = e + 1;
        else
            cellHead[cell] = e + 1;
        cellTail[cell] = e + 1;
        ePrevRule[e] = 0;
        eNextRule[e] = rDynHead[rule];
        if (eNextRule[e] !== 0)
            ePrevRule[eNextRule[e] - 1] = e + 1;
        rDynHead[rule] = e + 1;
        // (every read orders: a rule runs after what writes what it reads)
        orderAbove(rule, writerOfCell(cell));
    };
    /** take a node out of its rule's list: O(1), both directions linked (kernel.c unlink_rule) */
    const unlinkRule = (e) => {
        const rule = eRule[e], nx = eNextRule[e], pv = ePrevRule[e];
        if (pv !== 0)
            eNextRule[pv - 1] = nx;
        else
            rDynHead[rule] = nx;
        if (nx !== 0)
            ePrevRule[nx - 1] = pv;
    };
    /** kernel.c free_cell's walk: every node on the cell leaves its rule's list and is freed */
    const detachCell = (cell) => {
        for (let h = cellHead[cell]; h !== 0;) {
            const e = h - 1;
            h = eNext[e];
            const rule = eRule[e];
            if (known(rule))
                unlinkRule(e);
            freeNode(e);
        }
        cellHead[cell] = 0;
        cellTail[cell] = 0;
    };
    /** a rule's reads, newest first (kernel_deps) */
    const readsOf = (rule) => {
        const out = [];
        for (let h = rDynHead[rule]; h !== 0; h = eNextRule[h - 1])
            out.push(eCell[h - 1]);
        return out;
    };
    const unlinkAll = (rule) => {
        for (let h = rDynHead[rule]; h !== 0;) {
            const e = h - 1;
            h = eNextRule[e];
            unlinkCell(e);
            freeNode(e);
        }
        rDynHead[rule] = 0;
        rRelinks[rule]++;
    };
    const trackCell = (cell) => (active[0] < 0 ? OK : trackFor(active[0], cell));
    const trackFor = (a, cell) => {
        if (!known(a) || cell >= ncells || (rState[a] & ST_DEAD) !== 0)
            return OK;
        const s = rSerial[a];
        if (markOf[cell] === s)
            return OK; // one read per run, however many times the body asks
        markOf[cell] = s;
        link(a, cell);
        return OK;
    };
    // ── THE ORDER: heights and loops (kernel.c, the same) ─────────────────────
    /** A cell's writer: its owner, else the rule named its writer (-1: none). */
    const writerOfCell = (cell) => { const ow = ownerGet(cell); return ow >= 0 ? ow : writerOf[cell] - 1; };
    const inLoop = (a, b) => rLoop[a] !== 0 && rLoop[a] === rLoop[b];
    /** Each rule of `r`'s loop (or `r`). */
    const eachOfLoop = (r, f) => {
        if (rLoop[r] === 0) {
            f(r);
            return;
        }
        let x = r;
        do {
            const nx = rLNext[x];
            f(x);
            x = nx;
        } while (x !== r);
    };
    const setHeight = (r, h) => {
        if (h > hMax)
            hMax = h;
        eachOfLoop(r, (x) => {
            if (rH[x] === h)
                return;
            const inQ = (rState[x] & ST_QUEUED) !== 0; // (queued is in the queue: nothing leaves one behind)
            if (inQ)
                qUnlink(x);
            rH[x] = h;
            if (inQ)
                qPush(x);
        });
    };
    /** `b`'s loop joins `a`'s (the smaller's rules are renamed). */
    const joinLoops = (a, b) => {
        if (inLoop(a, b) || a === b)
            return;
        const ra = rLoop[a] !== 0 ? rLoop[a] - 1 : a, rb = rLoop[b] !== 0 ? rLoop[b] - 1 : b;
        if (rLoop[a] === 0) {
            rLoop[a] = a + 1;
            rLNext[a] = a;
            rLPrev[a] = a;
            rLSize[a] = 1;
        }
        if (rLoop[b] === 0) {
            rLoop[b] = b + 1;
            rLNext[b] = b;
            rLPrev[b] = b;
            rLSize[b] = 1;
        }
        const [big, small] = rLSize[ra] >= rLSize[rb] ? [ra, rb] : [rb, ra];
        let x = small;
        do {
            rLoop[x] = big + 1;
            x = rLNext[x];
        } while (x !== small);
        // (splice the rings: big … bigLast, small … smallLast)
        const bigLast = rLPrev[big], smallLast = rLPrev[small];
        rLNext[bigLast] = small;
        rLPrev[small] = bigLast;
        rLNext[smallLast] = big;
        rLPrev[big] = smallLast;
        rLSize[big] += rLSize[small];
    };
    /** `r` leaves its loop (freed). */
    const leaveLoop = (r) => {
        if (rLoop[r] === 0)
            return;
        const rep = rLoop[r] - 1, nx = rLNext[r], pv = rLPrev[r];
        rLoop[r] = 0;
        if (nx === r)
            return;
        rLNext[pv] = nx;
        rLPrev[nx] = pv;
        if (rep === r) {
            const size = rLSize[r] - 1;
            let x = nx;
            do {
                rLoop[x] = nx + 1;
                x = rLNext[x];
            } while (x !== nx);
            rLSize[nx] = size;
        }
        else
            rLSize[rep]--;
    };
    /** The readers of what `r`'s loop writes. */
    const readersOut = (r) => {
        const out = [];
        const ofCell = (c) => { for (let h = cellHead[c]; h !== 0; h = eNext[h - 1])
            out.push(eRule[h - 1]); };
        eachOfLoop(r, (x) => {
            const ow = rOwns[x];
            if (ow >= 0 && ow < ncells && writerOf[ow] !== x + 1)
                ofCell(ow);
            for (let c = rWHead[x]; c !== 0; c = wNext[c - 1])
                ofCell(c - 1);
        });
        return out;
    };
    /** `reader` reads what `w` writes: it is to run after `w` — its height above `w`'s, and what reads
     *  it in turn above it. A raise that comes back to where it began has found a loop: its rules
     *  become one, at one height, run in the order they were woken. */
    const orderAbove = (reader, w) => {
        if (w < 0 || w === reader || !known(w) || rFreed.has(w) || (rState[w] & ST_DEAD) !== 0 || inLoop(reader, w))
            return;
        if (rH[reader] > rH[w])
            return;
        raise(reader, w);
    };
    // (old: its height before this raise; cause: the rule it was raised past, -1 none — kernel.c Frame)
    const frames = [];
    const pushFrame = (r, old, cause) => { eachOfLoop(r, (x) => { rState[x] |= ST_ONSTACK; }); frames.push({ r, out: readersOut(r), i: 0, old, cause }); };
    const popFrame = () => { const f = frames.pop(); eachOfLoop(f.r, (x) => { rState[x] &= ~ST_ONSTACK; }); };
    /** `y` is to be above `w`, which writes what it reads (kernel.c raise_to). */
    const raise = (y, w) => {
        if (frames.length !== 0)
            return; // (never begun inside another)
        if (crowded())
            renumber();
        const need = rH[w] + 1;
        if (rH[y] >= need)
            return;
        const was = rH[y];
        setHeight(y, need);
        pushFrame(y, was, w);
        while (frames.length > 0) {
            const f = frames[frames.length - 1];
            if (f.i >= f.out.length) {
                popFrame();
                continue;
            }
            const z = f.out[f.i++], x = f.r;
            if (!known(z) || rFreed.has(z) || (rState[z] & ST_DEAD) !== 0 || z === x || inLoop(z, x))
                continue;
            if (crowded())
                renumber();
            const h = rH[x] + 1;
            if (rH[z] >= h)
                continue;
            if ((rState[z] & ST_ONSTACK) !== 0) {
                // A LOOP: the path from z's frame to here is one. Its height is what feeds it from outside:
                // each rule on the path goes back to the height it had before this raise, except the first
                // when what lifted it stays outside (kernel.c raise_to)
                let k = frames.length - 1;
                while (k > 0 && !(frames[k].r === z || inLoop(frames[k].r, z)))
                    k--;
                const firstNow = rH[frames[k].r], firstOld = frames[k].old, cause = frames[k].cause;
                let top = 0;
                for (let j = k + 1; j < frames.length; j++)
                    if (frames[j].old > top)
                        top = frames[j].old;
                const members = [];
                for (let j = k; j < frames.length; j++)
                    members.push(frames[j].r);
                while (frames.length > k)
                    popFrame();
                for (const m of members)
                    joinLoops(z, m);
                const inside = cause >= 0 && known(cause) && (cause === z || inLoop(cause, z));
                top = Math.max(top, inside ? firstOld : firstNow);
                setHeight(z, top);
                pushFrame(z, top, inside ? -1 : cause);
                continue;
            }
            const zWas = rH[z];
            setHeight(z, h);
            pushFrame(z, zWas, x);
        }
    };
    /** HEIGHTS ARE AN ORDER, NOT A COUNT (kernel.c renumber): the heights in use become 0, 1, 2 … in the
     *  same order, the queue kept as it was. */
    let hMax = 0;
    /** kernel.c crowded: both kernels renumber at the same moments, by this one test. */
    const crowded = () => hMax + 1 >= 2 * (nrules - ruleFree.length) + 1024;
    const renumber = () => {
        const held = [];
        for (let ph = 0; ph < 2; ph++)
            for (let h = qLow[ph]; qCount[ph] > 0 && h <= qHigh[ph]; h++)
                while (bHead[ph][h] !== 0) {
                    const r = bHead[ph][h] - 1;
                    qUnlink(r);
                    held.push(r);
                }
        const top = hMax, below = new Uint32Array(top + 1);
        for (let i = 0; i < nrules; i++)
            if (!rFreed.has(i) && (rState[i] & ST_DEAD) === 0 && rH[i] <= top)
                below[rH[i]] = 1;
        for (const f of frames)
            if (f.old <= top)
                below[f.old] = 1; // (a height a raise remembers keeps a place of its own)
        let n = 0;
        for (let h = 0; h <= top; h++) {
            const used = below[h];
            below[h] = n;
            n += used;
        }
        for (let i = 0; i < nrules; i++)
            if (!rFreed.has(i) && (rState[i] & ST_DEAD) === 0 && rH[i] <= top)
                rH[i] = below[rH[i]];
        for (const f of frames)
            f.old = f.old <= top ? below[f.old] : n;
        hMax = n > 0 ? n - 1 : 0;
        for (const r of held)
            qPush(r);
    };
    /** `rule` writes `cell` (its target, or a write its run made): its readers run after it. */
    const noteWriter = (cell, rule) => {
        if (cell < 0 || cell >= ncells)
            return;
        const was = writerOf[cell] - 1;
        if (was === rule)
            return;
        if (was >= 0)
            dropWriter(cell);
        writerOf[cell] = rule + 1;
        if (rule < 0)
            return;
        wPrev[cell] = 0;
        wNext[cell] = rWHead[rule];
        if (rWHead[rule] !== 0)
            wPrev[rWHead[rule] - 1] = cell + 1;
        rWHead[rule] = cell + 1;
        for (let h = cellHead[cell]; h !== 0; h = eNext[h - 1])
            orderAbove(eRule[h - 1], rule);
    };
    /** `cell` is written by no rule now. */
    const dropWriter = (cell) => {
        const w = writerOf[cell] - 1;
        if (w < 0)
            return;
        const nx = wNext[cell], pv = wPrev[cell];
        if (pv !== 0)
            wNext[pv - 1] = nx;
        else if (rWHead[w] === cell + 1)
            rWHead[w] = nx;
        if (nx !== 0)
            wPrev[nx - 1] = pv;
        wNext[cell] = 0;
        wPrev[cell] = 0;
        writerOf[cell] = 0;
    };
    /** The rule running now (any kind), or -1: what a rule made now is made by. */
    let runningRule = -1;
    // ── the scheduler ─────────────────────────────────────────────────────────
    const qPush = (rule) => {
        const ph = rPhase[rule], h = rH[rule];
        if (h >= bHead[ph].length) {
            let cap = bHead[ph].length;
            while (cap <= h)
                cap *= 2;
            const nh = new Uint32Array(cap);
            nh.set(bHead[ph]);
            bHead[ph] = nh;
            const nt = new Uint32Array(cap);
            nt.set(bTail[ph]);
            bTail[ph] = nt;
        }
        const t = bTail[ph][h];
        rQPrev[rule] = t;
        rQNext[rule] = 0;
        if (t !== 0)
            rQNext[t - 1] = rule + 1;
        else
            bHead[ph][h] = rule + 1;
        bTail[ph][h] = rule + 1;
        qCount[ph]++;
        if (h < qLow[ph])
            qLow[ph] = h;
        if (h > qHigh[ph])
            qHigh[ph] = h;
    };
    const qUnlink = (rule) => {
        const ph = rPhase[rule], h = rH[rule], nx = rQNext[rule], pv = rQPrev[rule];
        if (pv !== 0)
            rQNext[pv - 1] = nx;
        else
            bHead[ph][h] = nx;
        if (nx !== 0)
            rQPrev[nx - 1] = pv;
        else
            bTail[ph][h] = pv;
        rQNext[rule] = 0;
        rQPrev[rule] = 0;
        qCount[ph]--;
    };
    /** The next rule to run: the lowest height's first, phase 0 before 1 (-1: none). */
    const qPop = () => {
        for (let ph = 0; ph < 2; ph++) {
            if (qCount[ph] === 0) {
                qLow[ph] = 0x7fffffff;
                qHigh[ph] = -1;
                continue;
            }
            const heads = bHead[ph];
            while (qLow[ph] <= qHigh[ph] && heads[qLow[ph]] === 0)
                qLow[ph]++;
            const r = heads[qLow[ph]] - 1;
            qUnlink(r);
            return r;
        }
        return -1;
    };
    const enqueue = (rule) => {
        qPush(rule);
        if (!flushing && pendingFlag[0] === 0) {
            pendingFlag[0] = 1;
            host.schedule();
        }
    };
    const invalidate = (rule, fromCell) => {
        if (fromCell !== NONE && (kindOf[fromCell] & 0x80) !== 0)
            rState[rule] |= ST_REWIRE;
        if ((rState[rule] & (ST_QUEUED | ST_DEAD | ST_SUSPENDED | ST_UNLANDED)) !== 0)
            return;
        rState[rule] |= ST_QUEUED;
        enqueue(rule);
    };
    const wake = (cell) => {
        if (cell >= ncells)
            return;
        // next is read before invalidate, which only queues (it never relinks)
        for (let h = cellHead[cell]; h !== 0;) {
            const e = h - 1;
            h = eNext[e];
            invalidate(eRule[e], cell);
        }
    };
    const markDirty = (cell) => {
        if (dirtyFlag[cell] === 0) {
            dirtyFlag[cell] = 1;
            dirtyList.push(cell);
        }
    };
    const drain = () => {
        const n = Math.min(ringCount[0], ringCap);
        if (n === 0)
            return;
        ringCount[0] = 0;
        for (let i = 0; i < n; i++) {
            const cell = ring[i];
            if (cell >= ncells)
                continue;
            if ((kindOf[cell] & 0x7f) === F64)
                markDirty(cell);
            wake(cell);
        }
    };
    // the reads before an owner mark go to the rule it names; after the last mark, to the active rule
    const drainTrack = () => {
        const n = Math.min(trackCount[0], trackCap);
        if (n === 0)
            return;
        trackCount[0] = 0;
        let from = 0;
        for (let i = 0; i <= n; i++) {
            let owner;
            if (i === n)
                owner = active[0];
            else if ((trackRing[i] & TRACK_OWNER) !== 0)
                owner = trackRing[i] & TRACK_NOBODY;
            else
                continue;
            if (owner >= 0)
                for (let j = from; j < i; j++)
                    trackFor(owner, trackRing[j]);
            from = i + 1;
        }
    };
    // ── the one write path ────────────────────────────────────────────────────
    const setValue = (cell, v) => {
        if (cell >= ncells)
            return ERR_BAD;
        // (a write a rule's run makes names it the cell's writer, if none is: what reads it runs after it)
        if (runningRule >= 0 && writerOf[cell] === 0 && ownerOf[cell] === 0)
            noteWriter(cell, runningRule);
        if ((kindOf[cell] & 0x7f) !== F64) {
            wake(cell);
            return OK;
        }
        if (table[cell] === v && nullOf[cell] === 0)
            return OK; // === : NaN never gates; a number over null is a change
        table[cell] = v;
        nullOf[cell] = 0;
        markDirty(cell);
        if (kdirtyFlag[cell] === 0) {
            kdirtyFlag[cell] = 1;
            kdirtyList.push(cell);
        }
        wake(cell);
        return OK;
    };
    /** kernel.c set_null: null over a cell, a change unless it already holds null */
    const setNull = (cell) => {
        if (cell >= ncells)
            return ERR_BAD;
        if (runningRule >= 0 && writerOf[cell] === 0 && ownerOf[cell] === 0)
            noteWriter(cell, runningRule);
        if ((kindOf[cell] & 0x7f) !== F64) {
            wake(cell);
            return OK;
        }
        if (nullOf[cell] === 1)
            return OK;
        table[cell] = 0;
        nullOf[cell] = 1;
        markDirty(cell);
        if (kdirtyFlag[cell] === 0) {
            kdirtyFlag[cell] = 1;
            kdirtyList.push(cell);
        }
        wake(cell);
        return OK;
    };
    /** A HOST write is not a kernel-written value: if this write is the newest
     *  kernel-dirty entry, take it back off that list (the C does the same). */
    const unkdirty = (cell) => {
        if (kdirtyFlag[cell] === 1 && kdirtyList.length > 0 && kdirtyList[kdirtyList.length - 1] === cell) {
            kdirtyFlag[cell] = 0;
            kdirtyList.pop();
        }
    };
    // ── rules ─────────────────────────────────────────────────────────────────
    // One id on the free list once: a second free would hand it out twice. The
    // C kernel cannot see this happen; the twin says where it would have.
    const rFreed = new Set();
    const freeRule = (rule) => {
        if (rFreed.has(rule)) {
            if ((typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__) || globalThis.__declareKernelChecks === true)
                console.error(`kernel(js): rule ${rule} freed twice\n${new Error().stack ?? ""}`);
            return;
        }
        for (let c = rWHead[rule]; c !== 0;) {
            const cell = c - 1;
            c = wNext[cell];
            wNext[cell] = 0;
            wPrev[cell] = 0;
            if (writerOf[cell] === rule + 1)
                writerOf[cell] = 0;
        }
        rWHead[rule] = 0;
        leaveLoop(rule);
        giveRuleStorage(rule);
        rFreed.add(rule);
        ruleFree.push(rule);
    };
    // An EXPR rule's constants are the CONST operands of its bytecode — each its
    // own, though one may be named twice (kernel.c give_rule_storage).
    const giveRuleStorage = (rule) => {
        const c0 = rCode0[rule], n = rNcode[rule];
        if (n === 0)
            return;
        if (rKind[rule] === K_EXPR) {
            const seen = [];
            for (let i = c0, end = c0 + n; i < end;) {
                const op = code[i++];
                if (op === 0)
                    break; // END
                if (op === 1) {
                    i++;
                    continue;
                } // LOAD cell
                if (op !== 2)
                    continue; // operators take no operand
                const ci = code[i++];
                if (seen.includes(ci))
                    continue;
                if (seen.length < CONST_SEEN)
                    seen.push(ci);
                if (ci < consts.length)
                    constFree.push(ci);
            }
            codeGive(c0, n);
        }
        else if (rKind[rule] === K_EXTENT || rKind[rule] === K_LAYOUT) {
            codeGive(c0, n);
        }
        rNcode[rule] = 0;
    };
    const dispose = (rule) => {
        if (!known(rule) || (rState[rule] & ST_DEAD) !== 0)
            return;
        rState[rule] |= ST_DEAD;
        unlinkAll(rule);
        const owns = rOwns[rule];
        if (owns >= 0 && ownerGet(owns) === rule)
            ownerSet(owns, -1);
        rOwns[rule] = -1;
        if ((rState[rule] & ST_QUEUED) !== 0) {
            qUnlink(rule);
            rState[rule] &= ~ST_QUEUED;
        }
        // else freed when its own run ends
        if ((rState[rule] & ST_RUNNING) === 0)
            freeRule(rule);
    };
    /** kernel.c eval: a null bit beside each number; `evalNull` is the result's. */
    let evalNull = 0;
    const evalExpr = (rule) => {
        const st = [];
        const nl = []; // null bits, parallel to st; an op that yields a number pushes 0
        const push = (x, n = 0) => { st.push(x); nl.length = st.length; nl[st.length - 1] = n; };
        let c = rCode0[rule];
        const end = rCode0[rule] + rNcode[rule];
        while (c < end) {
            const op = code[c++];
            switch (op) {
                case OP_END:
                    c = end;
                    break;
                case OP_LOAD: {
                    const cell = code[c++];
                    if (cell < ncells)
                        push(table[cell], nullOf[cell]);
                    else
                        push(0);
                    break;
                }
                case OP_CONST: {
                    const i = code[c++];
                    push(i < consts.length ? consts[i] : 0);
                    break;
                }
                case OP_NULL:
                    push(0, 1);
                    break;
                case OP_COALESCE: {
                    const nb = nl[st.length - 1], b = st.pop();
                    const na = nl[st.length - 1], a = st.pop();
                    if (na)
                        push(b, nb);
                    else
                        push(a);
                    break;
                }
                case OP_ADD: {
                    const b = st.pop(), a = st.pop();
                    push(a + b);
                    break;
                }
                case OP_SUB: {
                    const b = st.pop(), a = st.pop();
                    push(a - b);
                    break;
                }
                case OP_MUL: {
                    const b = st.pop(), a = st.pop();
                    push(a * b);
                    break;
                }
                case OP_DIV: {
                    const b = st.pop(), a = st.pop();
                    push(a / b);
                    break;
                }
                case OP_MOD: {
                    const b = st.pop(), a = st.pop();
                    push(a - b * Math.trunc(a / b));
                    break;
                }
                case OP_NEG:
                    push(-st.pop());
                    break;
                // min/max keep the C's NaN rule: NaN wins, and -0 vs 0 is not ordered
                case OP_MIN: {
                    const b = st.pop(), a = st.pop();
                    push(a < b ? a : (b < a ? b : (a !== a ? a : b)));
                    break;
                }
                case OP_MAX: {
                    const b = st.pop(), a = st.pop();
                    push(a > b ? a : (b > a ? b : (a !== a ? a : b)));
                    break;
                }
                case OP_ABS:
                    push(Math.abs(st.pop()));
                    break;
                case OP_FLOOR:
                    push(Math.floor(st.pop()));
                    break;
                case OP_CEIL:
                    push(Math.ceil(st.pop()));
                    break;
                case OP_ROUND:
                    push(Math.floor(st.pop() + 0.5));
                    break; // Math.round's rule, spelled out
                case OP_SQRT:
                    push(Math.sqrt(st.pop()));
                    break;
                case OP_LT: {
                    const b = st.pop(), a = st.pop();
                    push(a < b ? 1 : 0);
                    break;
                }
                case OP_LE: {
                    const b = st.pop(), a = st.pop();
                    push(a <= b ? 1 : 0);
                    break;
                }
                case OP_GT: {
                    const b = st.pop(), a = st.pop();
                    push(a > b ? 1 : 0);
                    break;
                }
                case OP_GE: {
                    const b = st.pop(), a = st.pop();
                    push(a >= b ? 1 : 0);
                    break;
                }
                case OP_EQ:
                case OP_NE: {
                    const nb = nl[st.length - 1], b = st.pop();
                    const na = nl[st.length - 1], a = st.pop();
                    const eq = na || nb ? (na && nb) : a === b; // null == null; null != every number
                    push((eq ? 1 : 0) === (op === OP_EQ ? 1 : 0) ? 1 : 0);
                    break;
                }
                case OP_AND: {
                    const b = st.pop(), a = st.pop();
                    push(truthy(a) && truthy(b) ? 1 : 0);
                    break;
                }
                case OP_OR: {
                    const b = st.pop(), a = st.pop();
                    push(truthy(a) || truthy(b) ? 1 : 0);
                    break;
                }
                case OP_NOT:
                    push(truthy(st.pop()) ? 0 : 1);
                    break;
                case OP_SELECT: {
                    const nb = nl[st.length - 1], b = st.pop();
                    const na = nl[st.length - 1], a = st.pop();
                    const cnd = st.pop();
                    if (truthy(cnd))
                        push(a, na);
                    else
                        push(b, nb);
                    break;
                }
                case OP_CLAMP: {
                    const hi = st.pop(), lo = st.pop(), x = st.pop();
                    push(x < lo ? lo : (x > hi ? hi : x));
                    break;
                }
                default:
                    c = end;
                    break;
            }
        }
        evalNull = st.length > 0 ? (nl[st.length - 1] ?? 0) : 0;
        return st.length > 0 ? st[st.length - 1] : 0;
    };
    const apply = (rule, v, isNull) => {
        const cell = rTarget[rule];
        if (cell < 0)
            return; // the host applied it itself
        if ((kindOf[cell] & 0x7f) === REF) {
            if (v !== 0)
                wake(cell);
            return;
        }
        if (isNull)
            setNull(cell);
        else
            setValue(cell, v);
    };
    const run = (rule) => {
        if (!known(rule))
            return ERR_BAD;
        let v = 0, isNull = 0;
        drainTrack(); // reads appended by whatever is active now link to IT, before we switch
        drain(); // host writes since the last drain wake their dependents first
        const wasRunning = (rState[rule] & ST_RUNNING) !== 0;
        rState[rule] |= ST_RUNNING;
        const ranWas = runningRule;
        runningRule = rule;
        rRanAt[rule] = ++runSeq;
        try {
            switch (rKind[rule]) {
                case K_EXPR:
                    v = evalExpr(rule);
                    isNull = evalNull;
                    break;
                case K_BODY:
                    bodyNull[0] = 0;
                    v = host.body(rule, rElem[rule], rTarget[rule]);
                    isNull = bodyNull[0];
                    bodyNull[0] = 0;
                    break;
                case K_DYNAMIC: {
                    unlinkAll(rule);
                    serial++;
                    if (serial === 0)
                        serial++; // 0 means "never"
                    rSerial[rule] = serial;
                    const prev = active[0];
                    active[0] = rule;
                    bodyNull[0] = 0;
                    v = host.body(rule, rElem[rule], rTarget[rule]);
                    isNull = bodyNull[0];
                    bodyNull[0] = 0;
                    drainTrack(); // the reads the body appended while it ran
                    active[0] = prev;
                    break;
                }
                case K_VIS:
                    v = visRun(rule);
                    break;
                case K_EXTENT:
                    v = extentRun(rule);
                    break;
                case K_LAYOUT:
                    v = layoutRun(rule);
                    break;
                default:
                    rState[rule] &= ~ST_RUNNING;
                    return ERR_BAD;
            }
        }
        finally {
            runningRule = ranWas;
        }
        if (!wasRunning)
            rState[rule] &= ~ST_RUNNING;
        if ((rState[rule] & ST_DEAD) !== 0) {
            // disposed by its own body: nothing lands; freed now nothing runs in it
            if (!wasRunning && (rState[rule] & ST_QUEUED) === 0)
                freeRule(rule);
            return OK;
        }
        rState[rule] &= ~(ST_REWIRE | ST_UNLANDED);
        apply(rule, v, isNull);
        drain(); // …and the body's writes wake theirs
        return OK;
    };
    const runQueued = (rule) => {
        if (!known(rule) || (rState[rule] & ST_QUEUED) === 0)
            return OK;
        rState[rule] &= ~ST_QUEUED;
        if ((rState[rule] & ST_DEAD) !== 0) {
            freeRule(rule);
            return OK;
        }
        if ((rState[rule] & ST_SUSPENDED) !== 0)
            return OK;
        if (rStamp[rule] !== stamp) {
            rStamp[rule] = stamp;
            rRuns[rule] = 0;
        }
        if (++rRuns[rule] > CYCLE_LIMIT)
            return ERR_CYCLE;
        return run(rule);
    };
    /** A RUN THE HOST ASKS FOR, outside a settle (a rule's first evaluation at bind): the queued writers
     *  of what it reads run first, theirs before them, so it reads what the settle would give it
     *  (kernel.c pull). A settle needs none: it runs the lowest first. */
    // (kernel.c pull, pull_owner: ONE SET OF VISITS per outermost request — a run a body asks for
    // inside a pull shares it; a rule running, or held by a pull further out, is not entered; each
    // writer is held while its own writers run, and freed, not run, if it died; the walk of a rule's
    // reads ends when the rule has died or run, and starts again when a cell was freed under it)
    let pullSeen = null, runSeq = 0, cellGen = 0;
    const pull = (rule, depth) => {
        if (depth > 64 || !known(rule))
            return OK;
        const seen = pullSeen, ran = rRanAt[rule];
        let reads = readsOf(rule);
        for (let i = 0; i < reads.length;) {
            const gen = cellGen, rl = rRelinks[rule], o = writerOfCell(reads[i]);
            if (o >= 0 && o !== rule && known(o) && !rFreed.has(o) && (rState[o] & (ST_DEAD | ST_SUSPENDED | ST_QUEUED)) === ST_QUEUED && !seen.has(o) && (rState[o] & ST_RUNNING) === 0) {
                seen.add(o);
                rState[o] |= ST_RUNNING;
                const e = pull(o, depth + 1);
                rState[o] &= ~ST_RUNNING;
                if ((rState[o] & ST_DEAD) !== 0) {
                    freeRule(o);
                    if (e !== OK)
                        return e;
                }
                else {
                    if (e !== OK)
                        return e;
                    // (run, not counted against the settle's limit: once a pull — kernel.c pull_owner)
                    if ((rState[o] & ST_QUEUED) !== 0) {
                        qUnlink(o);
                        rState[o] &= ~ST_QUEUED;
                        if ((rState[o] & ST_SUSPENDED) === 0) {
                            const e2 = run(o);
                            if (e2 !== OK)
                                return e2;
                        }
                    }
                }
            }
            if ((rState[rule] & ST_DEAD) !== 0 || rRanAt[rule] !== ran)
                return OK;
            if (cellGen !== gen || rRelinks[rule] !== rl) {
                reads = readsOf(rule);
                i = 0;
                continue;
            }
            i++;
        }
        return OK;
    };
    const abandon = () => {
        for (let r = qPop(); r >= 0; r = qPop()) {
            rState[r] &= ~ST_QUEUED;
            if ((rState[r] & ST_DEAD) !== 0)
                freeRule(r);
        }
    };
    /** After an abort: what is still queued (or still in the write ring) stays,
     *  and a settle is scheduled to run it (kernel.c rearm). */
    const rearm = () => {
        if (!queued() && ringCount[0] === 0)
            return;
        if (pendingFlag[0] === 0) {
            pendingFlag[0] = 1;
            host.schedule();
        }
    };
    const settle = () => {
        if (flushing)
            return 0;
        pendingFlag[0] = 0;
        aborted = false;
        flushing = true;
        drain();
        // (heights far above the rules there are: renumbered — kernel.c kernel_settle)
        if (crowded())
            renumber();
        let runs = 0, err = OK, bad = NONE, passes = 0;
        outer: for (;;) {
            stamp++;
            // the lowest height first: what a rule reads is written before it runs (outside a loop)
            for (let rule = qPop(); rule >= 0; rule = qPop()) {
                // A RULE THAT BUILDS and reads what it built (a list measuring its rows): while a rule it made
                // that writes what it reads is still queued, it waits — at the top, after everything else — and
                // runs once that is worked out (a few waits at most)
                runs++;
                err = runQueued(rule);
                if (err !== OK) {
                    bad = rule;
                    break outer;
                }
                if (aborted) {
                    err = ERR_ABORT;
                    bad = rule;
                    break outer;
                }
            }
            if (aborted) {
                err = ERR_ABORT;
                break outer;
            }
            if (!host.afterSteps()) {
                if (aborted) {
                    err = ERR_ABORT;
                    break outer;
                }
                const fired = host.fireChanges();
                drain();
                if (!fired && !queued())
                    break;
                if (aborted) {
                    err = ERR_ABORT;
                    break outer;
                }
                if (++passes > AFTER_LIMIT) {
                    err = ERR_AFTER;
                    break outer;
                }
                continue;
            }
            drain();
            if (++passes > AFTER_LIMIT) {
                err = ERR_AFTER;
                break outer;
            }
        }
        flushing = false;
        aborted = false;
        // A CYCLE or a STORM drops what is still queued: running it again would only
        // repeat the loop. An ABORT (a step or a change handler threw) keeps it, and
        // the next settle runs it — those rules' inputs moved and nothing else will
        // wake them (kernel.c kernel_settle, the same rule).
        if (err === ERR_ABORT)
            rearm();
        else
            abandon();
        host.endChain();
        if (err !== OK) {
            host.error(err, bad);
            return err;
        }
        return runs;
    };
    const addCellAt = (kind, structural) => {
        let id;
        const reused = cellFree.pop();
        if (reused !== undefined)
            id = reused; // keeps its dirty flags: they mark its entries on the dirty lists (kernel.c mark_dirty)
        else {
            id = ncells++;
            grow(ncells);
            dirtyFlag[id] = 0;
            kdirtyFlag[id] = 0;
        }
        kindOf[id] = (kind & 0x7f) | (structural ? 0x80 : 0);
        ownerOf[id] = 0;
        writerOf[id] = 0;
        setFlag[id] = 0;
        markOf[id] = 0;
        cellHead[id] = 0;
        cellTail[id] = 0;
        table[id] = 0;
        nullOf[id] = 0;
        return id;
    };
    // ── the view table and the two built-in view rules ───────────────────────
    // The same arithmetic as kernel.c's vis_run / extent_run (and so as view.ts's
    // readVisibility and the JavaScript auto-extent): the affine walk up the
    // parent chain, the scroll offsets, the intersection with the root's frame;
    // and the maximum over the children's footprints. Math.* where the C has its
    // own dk_tan/dk_cos/dk_sin, which is what the JavaScript fallbacks use.
    let vl = null;
    let dprCell = NONE;
    const elemBase = [], elemParent = [];
    let viewFree = NONE, viewsFree = 0;
    /** kernel.c's EXTENSION: every field but these is read from the block the view's `xbase` slot
     *  names (>= 0 its own, < 0 a shared one at -(v + 1), never linked), or its own block when the
     *  layout has no such slot */
    const CORE = new Set(["x", "y", "width", "height", "visible", "ignoreClip"]);
    let xbaseOff = -1;
    const xbOf = (base) => { if (xbaseOff < 0)
        return base; const v = table[base + xbaseOff]; return v < 0 ? -v - 1 : v; };
    const xbShared = (base) => xbaseOff >= 0 && table[base + xbaseOff] < 0;
    /** where `field` of the block at `base` is */
    const at = (base, field) => (CORE.has(field) ? base : xbOf(base)) + vl[field];
    const VS = (view, field) => table[at(elemBase[view], field)];
    const VB = (base, field) => table[at(base, field)];
    /** link `fields` of the block at `base` (a shared extension's: none — its cells never change) */
    const linkFields = (rule, base, fields) => {
        const shared = xbShared(base);
        for (const f of fields) {
            if (shared && !CORE.has(f))
                continue;
            const e = linkChecked(rule, at(base, f));
            if (e !== OK)
                return e;
        }
        return OK;
    };
    /** kernel.c block_ok: a child word names a block the cell table holds whole */
    let vlSpan = 0;
    const blockOk = (base) => base >= 0 && base < ncells && ncells - base >= vlSpan;
    const setField = (base, field, v) => { setValue(at(base, field), v); };
    const DEG = Math.PI / 180;
    /** localAffine by block base; null when identity */
    const ownAffine = (base) => {
        const sc = VB(base, "scale"), sx = VB(base, "scaleX"), sy = VB(base, "scaleY"), rot = VB(base, "rotation"), kx = VB(base, "skewX"), ky = VB(base, "skewY");
        if (sc === 1 && sx === 1 && sy === 1 && rot === 0 && kx === 0 && ky === 0)
            return null;
        const px = VB(base, "pivotX"), py = VB(base, "pivotY");
        const SX = sc * sx, SY = sc * sy;
        const tkx = Math.tan(kx * DEG), tky = Math.tan(ky * DEG);
        const r = rot * DEG, cr = Math.cos(r), sr = Math.sin(r);
        const a0 = SX, b0 = tky * SX, c0 = tkx * SY, d0 = SY;
        const a = cr * a0 - sr * b0, b = sr * a0 + cr * b0;
        const c = cr * c0 - sr * d0, d = sr * c0 + cr * d0;
        return [a, b, c, d, px - (a * px + c * py), py - (b * px + d * py)];
    };
    const compose = (m1, m2) => [
        m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1],
        m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3],
        m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ];
    const liveView = (v) => v !== NONE && v < elemBase.length && elemBase[v] !== NONE;
    const visRun = (rule) => {
        const selfView = rBody[rule], root = rElem[rule];
        if (vl === null || !liveView(selfView))
            return 0;
        const b = elemBase[selfView];
        const dpr = dprCell !== NONE && dprCell < ncells ? table[dprCell] : 1;
        for (let n = selfView; n !== NONE; n = elemParent[n]) {
            if (VS(n, "rotateX") !== 0 || VS(n, "rotateY") !== 0 || VS(n, "translateZ") !== 0) {
                setField(b, "$visMode", 0);
                return 0;
            }
        }
        let m = [1, 0, 0, 1, 0, 0];
        for (let n = selfView; n !== NONE;) {
            const p = elemParent[n];
            const own = ownAffine(elemBase[n]);
            if (own !== null)
                m = compose(own, m);
            m = compose([1, 0, 0, 1, VS(n, "x"), VS(n, "y")], m);
            if (p === NONE)
                break;
            if (VS(p, "$scrollsOn") !== 0 && VS(n, "ignoreScroll") === 0)
                m = compose([1, 0, 0, 1, -VS(p, "scrollX"), -VS(p, "scrollY")], m);
            n = p;
        }
        const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
        let on = true;
        for (let n = selfView; n !== NONE; n = elemParent[n])
            if (VS(n, "visible") === 0) {
                on = false;
                break;
            }
        if (on) {
            const w = VS(selfView, "width"), h = VS(selfView, "height");
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            const pxs = [0, w, 0, w], pys = [0, 0, h, h];
            for (let i = 0; i < 4; i++) {
                const fx = m[0] * pxs[i] + m[2] * pys[i] + m[4], fy = m[1] * pxs[i] + m[3] * pys[i] + m[5];
                if (fx < minX)
                    minX = fx;
                if (fx > maxX)
                    maxX = fx;
                if (fy < minY)
                    minY = fy;
                if (fy > maxY)
                    maxY = fy;
            }
            const bx = minX, by = minY, bw = maxX - minX, bh = maxY - minY;
            const rw = root < elemBase.length && elemBase[root] !== NONE ? VS(root, "width") : 0;
            const rh = root < elemBase.length && elemBase[root] !== NONE ? VS(root, "height") : 0;
            const ix = bx > 0 ? bx : 0, iy = by > 0 ? by : 0;
            const iw = (bx + bw < rw ? bx + bw : rw) - ix, ih = (by + bh < rh ? by + bh : rh) - iy;
            if (iw <= 0 || ih <= 0)
                on = false;
            else {
                const kk = scale === 0 ? 1 : scale;
                setField(b, "$visX", (ix - bx) / kk);
                setField(b, "$visY", (iy - by) / kk);
                setField(b, "$visW", iw / kk);
                setField(b, "$visH", ih / kk);
            }
        }
        if (!on) {
            setField(b, "$visX", 0);
            setField(b, "$visY", 0);
            setField(b, "$visW", 0);
            setField(b, "$visH", 0);
        }
        setField(b, "$visOn", on ? 1 : 0);
        setField(b, "$visScale", scale * dpr);
        setField(b, "$visMode", 1);
        return 0;
    };
    const VIS_FIELDS = ["x", "y", "visible", "scale", "scaleX", "scaleY", "rotation", "skewX", "skewY",
        "pivotX", "pivotY", "scrollX", "scrollY", "ignoreScroll", "$scrollsOn", "rotateX", "rotateY", "translateZ"];
    const linkChecked = (rule, cell) => { if (cell >= ncells)
        return ERR_BAD; link(rule, cell); return OK; };
    const visLinkChain = (rule, selfView, root) => {
        const L = vl;
        for (let n = selfView; n !== NONE; n = elemParent[n]) {
            if (elemBase[n] === NONE)
                break;
            const e = linkFields(rule, elemBase[n], VIS_FIELDS);
            if (e !== OK)
                return e;
        }
        let e = linkChecked(rule, elemBase[selfView] + L.width);
        if (e !== OK)
            return e;
        e = linkChecked(rule, elemBase[selfView] + L.height);
        if (e !== OK)
            return e;
        if (root < elemBase.length && elemBase[root] !== NONE) {
            e = linkChecked(rule, elemBase[root] + L.width);
            if (e !== OK)
                return e;
            e = linkChecked(rule, elemBase[root] + L.height);
            if (e !== OK)
                return e;
        }
        if (dprCell !== NONE) {
            e = linkChecked(rule, dprCell);
            if (e !== OK)
                return e;
        }
        return OK;
    };
    const EXTENT_FIELDS = ["x", "y", "width", "height", "visible", "ignoreClip", "scale", "scaleX", "scaleY",
        "rotation", "skewX", "skewY", "pivotX", "pivotY", "rotateX", "rotateY", "translateZ"];
    const extentStore = (rule, words) => {
        const n = words.length;
        if (n > rNcode[rule]) {
            const cap = n * 2 > 8 ? n * 2 : 8;
            const at = codeTake(cap);
            codeGive(rCode0[rule], rNcode[rule]); // the outgrown range, for the next list its size
            rCode0[rule] = at;
            rNcode[rule] = cap;
        }
        for (let i = 0; i < n; i++)
            code[rCode0[rule] + i] = words[i];
        rBody[rule] = n;
    };
    const extentLink = (rule) => {
        const w0 = rCode0[rule], n = rBody[rule];
        if (n === 0)
            return OK;
        if (code[w0] !== NONE && code[w0] < ncells)
            link(rule, code[w0]);
        if (n > 1 && code[w0 + 1] !== NONE && code[w0 + 1] < ncells)
            link(rule, code[w0 + 1]);
        for (let i = 2; i < n; i++) {
            if (!blockOk(code[w0 + i]))
                continue;
            const e = linkFields(rule, code[w0 + i], EXTENT_FIELDS);
            if (e !== OK)
                return e;
        }
        return OK;
    };
    const percentOwned = (cell) => {
        const o = cell < ncells ? ownerGet(cell) : -1;
        return o >= 0 && known(o) && (rFlags[o] & F_PERCENT) !== 0;
    };
    const extentRun = (rule) => {
        const w0 = rCode0[rule], n = rBody[rule];
        const axis = rElem[rule];
        const L = vl;
        let max = 0;
        for (let i = 2; i < n; i++) {
            const base = code[w0 + i];
            if (!blockOk(base))
                continue;
            if (VB(base, "visible") === 0 || VB(base, "ignoreClip") !== 0)
                continue;
            // (a size taken from this view's is left out; a place taken from it counts the child at its size)
            if (percentOwned(base + (axis === 0 ? L.width : L.height)))
                continue;
            const placed = percentOwned(base + (axis === 0 ? L.x : L.y));
            if (VB(base, "rotateX") !== 0 || VB(base, "rotateY") !== 0 || VB(base, "translateZ") !== 0) {
                host.decline(rule); // out of the plane: the host's footprint3D
                return rTarget[rule] >= 0 ? table[rTarget[rule]] : 0;
            }
            const wd = VB(base, "width"), ht = VB(base, "height");
            let lead = 0, ext = axis === 0 ? wd : ht;
            const m = ownAffine(base);
            if (m !== null) {
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                const pxs = [0, wd, 0, wd], pys = [0, 0, ht, ht];
                for (let c = 0; c < 4; c++) {
                    const fx = m[0] * pxs[c] + m[2] * pys[c] + m[4], fy = m[1] * pxs[c] + m[3] * pys[c] + m[5];
                    if (fx < minX)
                        minX = fx;
                    if (fx > maxX)
                        maxX = fx;
                    if (fy < minY)
                        minY = fy;
                    if (fy > maxY)
                        maxY = fy;
                }
                lead = axis === 0 ? minX : minY;
                ext = axis === 0 ? maxX - minX : maxY - minY;
            }
            const e = (placed ? 0 : (axis === 0 ? VB(base, "x") : VB(base, "y")) + lead) + ext;
            if (e > max)
                max = e;
        }
        // the container's own padding on this axis (kernel.c extent_run)
        if (n > 1 && code[w0 + 1] !== NONE && code[w0 + 1] < ncells)
            max += table[code[w0 + 1]];
        return max;
    };
    // the stack layout (kernel.c layout_link / layout_run): a child's footprint
    // fields are its edges, never its position, which the rule writes. The mode
    // (rElem): bit 0 the flow axis, the rest the cross alignment (ALIGN_*); an
    // aligned rule's words carry the view's cross size and padding cells before
    // the children.
    const LAYOUT_FIELDS = ["width", "height", "visible", "scale", "scaleX", "scaleY",
        "rotation", "skewX", "skewY", "pivotX", "pivotY", "rotateX", "rotateY", "translateZ"];
    const ALIGN_NONE = 0, ALIGN_CENTER = 2, ALIGN_END = 3, REVERSIBLE = 8;
    // (kernel.c LAYOUT_REVAT / LAYOUT_KIDS: the reversal's three words after the cross room, then the children)
    const revAt = (rule) => ((rElem[rule] >>> 1) & 3) !== ALIGN_NONE ? 4 : 2;
    const kidsAt = (rule) => revAt(rule) + ((rElem[rule] & REVERSIBLE) !== 0 ? 3 : 0);
    const cellOr = (cell, dflt) => cell !== NONE && cell < ncells ? table[cell] : dflt;
    const layoutLink = (rule) => {
        const w0 = rCode0[rule], n = rBody[rule], first = kidsAt(rule);
        if (n < first)
            return ERR_BAD;
        // the list, the spacing and (aligned) the room the line aligns in
        for (let i = 0; i < first; i++)
            if (code[w0 + i] !== NONE && code[w0 + i] < ncells)
                link(rule, code[w0 + i]);
        for (let i = first; i < n; i++) {
            const base = code[w0 + i] >= LAYOUT_NOWRITE ? code[w0 + i] - LAYOUT_NOWRITE : code[w0 + i];
            if (!blockOk(base))
                continue;
            const e = linkFields(rule, base, LAYOUT_FIELDS);
            if (e !== OK)
                return e;
        }
        return OK;
    };
    /** A child's footprint (kernel.c footprint_of): the box its own transform makes of it. */
    const footprintOf = (base) => {
        const wd = VB(base, "width"), ht = VB(base, "height");
        const m = ownAffine(base);
        if (m === null)
            return { leadX: 0, leadY: 0, extX: wd, extY: ht };
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const pxs = [0, wd, 0, wd], pys = [0, 0, ht, ht];
        for (let c = 0; c < 4; c++) {
            const fx = m[0] * pxs[c] + m[2] * pys[c] + m[4], fy = m[1] * pxs[c] + m[3] * pys[c] + m[5];
            if (fx < minX)
                minX = fx;
            if (fx > maxX)
                maxX = fx;
            if (fy < minY)
                minY = fy;
            if (fy > maxY)
                maxY = fy;
        }
        return { leadX: minX, leadY: minY, extX: maxX - minX, extY: maxY - minY };
    };
    const layoutRun = (rule) => {
        const w0 = rCode0[rule], n = rBody[rule], first = kidsAt(rule);
        const axis = rElem[rule] & 1, align = (rElem[rule] >>> 1) & 3;
        const L = vl;
        const spacing = n > 1 ? cellOr(code[w0 + 1], 0) : 0;
        const baseOf = (word) => word < LAYOUT_NOWRITE ? word : word - LAYOUT_NOWRITE;
        // the line across the flow (aligned only)
        let line = 0;
        if (align !== ALIGN_NONE) {
            for (let i = first; i < n; i++) {
                const base = baseOf(code[w0 + i]);
                if (!blockOk(base) || VB(base, "visible") === 0)
                    continue;
                // (measured from these children, the view leaves out one sized from it, and so does the line)
                if (code[w0 + 2] === NONE && percentOwned(base + (axis === 0 ? L.height : L.width)))
                    continue;
                const f = footprintOf(base), ext = axis === 0 ? f.extY : f.extX;
                if (ext > line)
                    line = ext;
            }
            if ((align === ALIGN_CENTER || align === ALIGN_END) && code[w0 + 2] !== NONE) {
                const room = cellOr(code[w0 + 2], 0) - cellOr(code[w0 + 3], 0);
                if (room > line)
                    line = room;
            }
        }
        // reversed (kernel.c layout_run): mirrored within the view's own flow room, or the run's length
        let rev = false, extent = 0;
        if ((rElem[rule] & REVERSIBLE) !== 0) {
            const at = w0 + revAt(rule);
            rev = cellOr(code[at], 0) !== 0;
            if (rev && code[at + 1] !== NONE)
                extent = cellOr(code[at + 1], 0) - cellOr(code[at + 2], 0);
            else if (rev) {
                let run = 0, any = false;
                for (let i = first; i < n; i++) {
                    const base = baseOf(code[w0 + i]);
                    if (!blockOk(base) || VB(base, "visible") === 0)
                        continue;
                    const f = footprintOf(base);
                    run += (axis === 0 ? f.extX : f.extY) + spacing;
                    any = true;
                }
                extent = any ? run - spacing : 0;
            }
            if (extent < 0)
                extent = 0;
        }
        let pos = 0;
        for (let i = first; i < n; i++) {
            const word = code[w0 + i];
            const write = word < LAYOUT_NOWRITE, base = baseOf(word);
            if (!blockOk(base))
                continue;
            if (VB(base, "rotateX") !== 0 || VB(base, "rotateY") !== 0 || VB(base, "translateZ") !== 0) {
                host.decline(rule); // out of the plane: the host's footprint3D
                return 0;
            }
            const f = footprintOf(base);
            const lead = axis === 0 ? f.leadX : f.leadY, ext = axis === 0 ? f.extX : f.extY;
            if (write) {
                setValue(base + (axis === 0 ? L.x : L.y), rev ? extent - pos - ext - lead : pos - lead);
                if (align !== ALIGN_NONE) {
                    const cext = axis === 0 ? f.extY : f.extX, clead = axis === 0 ? f.leadY : f.leadX;
                    // (one sized from the view, left out of the line, may be longer than it: it starts where the line does)
                    const band = cext > line && VB(base, "visible") !== 0 ? cext : line;
                    const off = align === ALIGN_CENTER ? (band - cext) / 2 : align === ALIGN_END ? band - cext : 0;
                    setValue(base + (axis === 0 ? L.y : L.x), off - clead);
                }
            }
            if (VB(base, "visible") !== 0)
                pos += ext + spacing;
        }
        return 0;
    };
    const self = {
        table, nulls: nullOf, bodyNull, active, capacity,
        cells: () => ncells,
        tableSize: () => capacity,
        codeUse: () => ({ code: code.length, consts: consts.length }),
        // kernel.c kernel_live / kernel_usage / kernel_unit_bytes: the same counts, for the same report
        live: () => [ncells - cellFree.length, nrules - ruleFree.length, edgeCount - edgesFree, elemBase.length - viewsFree, code.length - codeFreeWords, consts.length - constFree.length],
        highWater: () => [ncells, nrules, edgeCount, elemBase.length, code.length, consts.length],
        capacities: () => [capacity, ruleCap, edgeCap, elemBase.length, code.length, consts.length],
        unitBytes: [53, 172, 24, 12, 4, 8],
        arenaBytes: () => 49 * capacity + 172 * ruleCap + 24 * edgeCap + 12 * elemBase.length + 4 * code.length + 8 * consts.length,
        kind: "js",
        rules: () => nrules,
        write: (cell, v) => {
            drainTrack();
            if (cell >= ncells)
                return ERR_BAD;
            const owner = ownerGet(cell);
            if (owner >= 0) {
                if ((rFlags[owner] & F_YIELDING) === 0)
                    return ERR_OWNED;
                dispose(owner);
                ownerSet(cell, -1);
            }
            setFlag[cell] = 1;
            const r = setValue(cell, v);
            if (r === OK)
                unkdirty(cell);
            return r;
        },
        set: (cell, v) => { drainTrack(); const r = setValue(cell, v); if (r === OK && cell < ncells)
            unkdirty(cell); return r; },
        touch: (cell) => { drainTrack(); if (cell < ncells)
            wake(cell); },
        isSet: (cell) => cell < ncells && setFlag[cell] === 1,
        own: (cell, rule) => {
            if (cell >= ncells || !known(rule))
                return ERR_BAD;
            const prior = ownerGet(cell);
            if (prior === FREE_CELL)
                return ERR_BAD; // a free cell (kernel.c: its owner word is the free list's)
            if (prior >= 0 && (rFlags[prior] & F_YIELDING) !== 0)
                dispose(prior);
            else if (prior >= 0)
                return ERR_BOUND;
            ownerSet(cell, rule);
            rOwns[rule] = cell;
            for (let h = cellHead[cell]; h !== 0; h = eNext[h - 1])
                orderAbove(eRule[h - 1], rule);
            return OK;
        },
        release: (cell, rule) => { if (cell < ncells && ownerGet(cell) === rule)
            ownerSet(cell, -1); },
        setPercent: (rule, on) => { if (known(rule))
            rFlags[rule] = on ? rFlags[rule] | F_PERCENT : rFlags[rule] & ~F_PERCENT; },
        owner: (cell) => (cell < ncells ? ownerGet(cell) : -1),
        writer: (cell) => (cell < ncells ? writerOf[cell] - 1 : -1),
        setWriter: (cell, rule) => { if (cell < ncells && (rule < 0 || known(rule)))
            noteWriter(cell, rule); },
        run: (rule) => {
            if (!known(rule))
                return ERR_BAD;
            if ((rState[rule] & ST_DEAD) !== 0)
                return OK; // disposed: nothing to run (kernel.c kernel_run)
            drain();
            // (held while its writers run: one may dispose it — a list's rule discarding its row — and a
            // rule dead when the pull returns is freed here, not run: kernel.c kernel_run)
            const held = (rState[rule] & ST_RUNNING) !== 0, outermost = pullSeen === null, ran = rRanAt[rule];
            if (outermost)
                pullSeen = new Set();
            pullSeen.add(rule);
            rState[rule] |= ST_RUNNING;
            let e;
            try {
                e = pull(rule, 0);
            }
            finally {
                if (outermost)
                    pullSeen = null;
            }
            if (!held)
                rState[rule] &= ~ST_RUNNING;
            if ((rState[rule] & ST_DEAD) !== 0) {
                if (!held)
                    freeRule(rule);
                return e;
            }
            if (e !== OK)
                return e;
            // (run already, by a settle a body began during the pull, and not woken since — the ring's
            // writes taken first — it is current)
            drain();
            if (rRanAt[rule] !== ran && (rState[rule] & ST_QUEUED) === 0)
                return OK;
            // (out of the queue, as a writer the pull runs is: run now, it is current until it is woken again.
            // Not one run from inside its own run: the outer run lands its older value last, so the rule is
            // still to run again)
            if (!held && (rState[rule] & ST_QUEUED) !== 0) {
                qUnlink(rule);
                rState[rule] &= ~ST_QUEUED;
            }
            return run(rule);
        },
        invalidate: (rule) => { drainTrack(); if (known(rule))
            invalidate(rule, NONE); },
        dispose,
        suspend: (rule) => {
            if (!known(rule))
                return;
            if ((rState[rule] & ST_QUEUED) !== 0)
                qUnlink(rule);
            rState[rule] |= ST_SUSPENDED;
            rState[rule] &= ~ST_QUEUED;
            // only a DYNAMIC rule's edges go (it re-tracks on every run); a static
            // rule keeps the compile's, which nothing would re-link (kernel.c)
            if (rKind[rule] === K_DYNAMIC) {
                unlinkAll(rule);
                rState[rule] |= ST_REWIRE;
            }
        },
        resume: (rule) => {
            if (!known(rule))
                return ERR_BAD;
            if ((rState[rule] & ST_SUSPENDED) === 0)
                return OK;
            rState[rule] &= ~ST_SUSPENDED;
            return run(rule);
        },
        track: trackCell,
        settle,
        // what kernel.c's kernel_pending answers: a settle asked for, or work queued
        pending: () => pendingFlag[0] === 1 || ringCount[0] > 0 || queued(),
        dirty: () => {
            const out = new Uint32Array(dirtyList.length);
            for (let i = 0; i < dirtyList.length; i++) {
                out[i] = dirtyList[i];
                dirtyFlag[dirtyList[i]] = 0;
            }
            dirtyList.length = 0;
            return out;
        },
        kdirty: () => {
            const out = new Uint32Array(kdirtyList.length);
            for (let i = 0; i < kdirtyList.length; i++) {
                out[i] = kdirtyList[i];
                kdirtyFlag[kdirtyList[i]] = 0;
            }
            kdirtyList.length = 0;
            return out;
        },
        onGrow: (cb) => { onGrowCb = cb; },
        addCell: (kind, structural) => addCellAt(kind, structural),
        addCells: (n) => {
            if (n === 0)
                return ERR_BAD;
            const base = ncells;
            ncells += n;
            grow(ncells);
            for (let id = base; id < base + n; id++) {
                kindOf[id] = F64;
                ownerOf[id] = 0;
                writerOf[id] = 0;
                wNext[id] = 0;
                wPrev[id] = 0;
                setFlag[id] = 0;
                dirtyFlag[id] = 0;
                kdirtyFlag[id] = 0;
                markOf[id] = 0;
                cellHead[id] = 0;
                cellTail[id] = 0;
                table[id] = 0;
                nullOf[id] = 0;
            }
            return base;
        },
        clearCells: (base, n) => {
            if (base + n > ncells)
                return;
            cellGen++;
            for (let cell = base; cell < base + n; cell++) {
                detachCell(cell);
                // (its writer too: a block given to a new view is not written by its last life's rules — kernel.c)
                dropWriter(cell);
                markOf[cell] = 0;
                ownerOf[cell] = 0;
                setFlag[cell] = 0;
                table[cell] = 0;
                nullOf[cell] = 0;
            }
        },
        freeCell: (cell) => {
            if (cell >= ncells || ownerGet(cell) === FREE_CELL)
                return; // already free: a second free would list it twice
            cellGen++;
            detachCell(cell);
            dropWriter(cell);
            markOf[cell] = 0; // its dirty flags stay with their entries
            ownerSet(cell, FREE_CELL);
            cellFree.push(cell);
        },
        ring, ringCount, ringCap,
        trackRing, trackCount, trackCap,
        stateOf: (rule) => (known(rule) ? rState[rule] : ST_DEAD),
        state: (rule) => (known(rule) ? rState[rule] : ST_DEAD),
        pendingFlag,
        listened: (cell) => cell < ncells && cellHead[cell] !== 0,
        flush: () => { drainTrack(); drain(); },
        deps: (rule) => (known(rule) ? readsOf(rule) : []),
        runs: (rule) => (known(rule) && rStamp[rule] === stamp ? rRuns[rule] : 0),
        abort: () => { aborted = true; },
        rewire: (rule, edges) => {
            if (!known(rule) || (rState[rule] & ST_DEAD) !== 0)
                return ERR_BAD;
            unlinkAll(rule);
            serial++;
            rSerial[rule] = serial;
            for (let i = 0; i < edges.length; i++) {
                const cell = edges[i];
                if (cell >= ncells)
                    return ERR_BAD;
                link(rule, cell);
            }
            rState[rule] &= ~ST_REWIRE;
            return OK;
        },
        addRule: (target, kind, flags, edges, body = 0) => {
            if (target >= ncells)
                return ERR_BAD;
            for (let i = 0; i < edges.length; i++)
                if (edges[i] >= ncells)
                    return ERR_BAD; // (refused, it has changed nothing: kernel.c)
            let id;
            const reused = ruleFree.pop();
            if (reused !== undefined) {
                id = reused;
                rFreed.delete(id);
            }
            else {
                if (nrules === ruleCap)
                    growRules();
                id = nrules++;
            }
            rTarget[id] = target;
            rKind[id] = kind;
            rFlags[id] = flags;
            rState[id] = 0;
            rPhase[id] = (flags & F_PHASE1) !== 0 ? 1 : 0;
            rCode0[id] = 0;
            rNcode[id] = 0;
            rBody[id] = body;
            rElem[id] = NONE;
            rStamp[id] = 0;
            rRuns[id] = 0;
            rSerial[id] = 0;
            rOwns[id] = -1;
            rDynHead[id] = 0;
            rH[id] = 0;
            rLoop[id] = 0;
            rQNext[id] = 0;
            rQPrev[id] = 0;
            rWHead[id] = 0;
            rRanAt[id] = 0;
            if (target >= 0)
                noteWriter(target, id);
            for (let i = 0; i < edges.length; i++) {
                const cell = edges[i];
                if (cell >= ncells) {
                    rState[id] |= ST_DEAD;
                    return ERR_BAD;
                }
                link(id, cell);
            }
            return id;
        },
        addExprRule: (target, flags, edges, codeOffset, ncode) => {
            const id = self.addRule(target, K_EXPR, flags, edges, 0);
            if (id >= 0) {
                rCode0[id] = codeOffset;
                rNcode[id] = ncode;
            }
            return id;
        },
        addCode: (words) => {
            const at = codeTake(words.length);
            for (let i = 0; i < words.length; i++)
                code[at + i] = words[i];
            return at;
        },
        addConst: (v) => {
            const i = constFree.pop();
            if (i !== undefined) {
                consts[i] = v;
                return i;
            }
            consts.push(v);
            return consts.length - 1;
        },
        // ── the built-in VIEW rules: the view table, visibility, auto-extent ────
        viewLayout: (layout) => {
            vl = { ...layout };
            const xb = layout.xbase;
            xbaseOff = xb === undefined || xb === 0xffffffff ? -1 : xb;
            // (with an extension slot, the block holds only the core fields and that slot)
            const counted = Object.entries(layout).filter(([f, o]) => o !== 0xffffffff && (xbaseOff < 0 || CORE.has(f) || f === "xbase")).map(([, o]) => o + 1);
            vlSpan = Math.max(0, ...counted);
        },
        viewDprCell: (cell) => { dprCell = cell; },
        viewAdd: (base, parent) => {
            let id;
            if (viewFree !== NONE) {
                id = viewFree;
                viewFree = elemParent[id];
                viewsFree--;
            }
            else {
                id = elemBase.length;
                elemBase.push(NONE);
                elemParent.push(NONE);
            }
            elemBase[id] = base;
            elemParent[id] = parent < 0 ? NONE : parent;
            return id;
        },
        viewParent: (view, parent) => { if (view < elemBase.length)
            elemParent[view] = parent < 0 ? NONE : parent; },
        viewRemove: (view) => {
            // (a view never added — a handle given to something that is no view answers -1 — is not removed:
            // kernel.c takes the id unsigned, so -1 is past the table there too)
            if (view < 0 || view >= elemBase.length)
                return;
            elemBase[view] = NONE;
            elemParent[view] = viewFree;
            viewFree = view;
            viewsFree++; // the parent slot doubles as the free link
        },
        visAdd: (view, root) => {
            if (vl === null || view >= elemBase.length)
                return ERR_BAD;
            const id = self.addRule(-1, K_VIS, 0, [], view);
            if (id < 0)
                return id;
            rElem[id] = root;
            const e = visLinkChain(id, view, root);
            if (e !== OK) {
                dispose(id);
                return e;
            }
            return id;
        },
        visRewire: (rule) => {
            if (!known(rule) || rKind[rule] !== K_VIS)
                return ERR_BAD;
            unlinkAll(rule);
            return visLinkChain(rule, rBody[rule], rElem[rule]);
        },
        extentAdd: (axis, target, words) => {
            if (vl === null || target >= ncells || words.length < 2)
                return ERR_BAD;
            const id = self.addRule(target, K_EXTENT, F_YIELDING, [], 0);
            if (id < 0)
                return id;
            rElem[id] = axis;
            extentStore(id, words);
            const e = extentLink(id);
            if (e !== OK) {
                dispose(id);
                return e;
            }
            return id;
        },
        extentRewire: (rule, words) => {
            if (!known(rule) || rKind[rule] !== K_EXTENT || (rState[rule] & ST_DEAD) !== 0 || words.length < 2)
                return ERR_BAD;
            unlinkAll(rule);
            extentStore(rule, words);
            return extentLink(rule);
        },
        layoutRewire: (rule, words) => {
            if (!known(rule) || rKind[rule] !== K_LAYOUT || (rState[rule] & ST_DEAD) !== 0)
                return ERR_BAD;
            unlinkAll(rule);
            extentStore(rule, Array.from(words, (w) => w >>> 0));
            return layoutLink(rule);
        },
        layoutAdd: (mode, words) => {
            const align = (mode >>> 1) & 3;
            if (vl === null || mode > (1 | (ALIGN_END << 1) | REVERSIBLE) || words.length < (align !== ALIGN_NONE ? 4 : 2) + ((mode & REVERSIBLE) !== 0 ? 3 : 0))
                return ERR_BAD;
            const id = self.addRule(-1, K_LAYOUT, 0, [], 0);
            if (id < 0)
                return id;
            rElem[id] = mode;
            extentStore(id, Array.from(words, (w) => w >>> 0));
            const e = layoutLink(id);
            if (e !== OK) {
                dispose(id);
                return e;
            }
            return id;
        },
    };
    return self;
}
//# sourceMappingURL=kernel-js.js.map