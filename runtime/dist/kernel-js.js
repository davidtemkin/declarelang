// cell kinds (declare_kernel.h)
const F64 = 0, REF = 1;
// rule kinds
const K_EXPR = 0, K_BODY = 1, K_DYNAMIC = 2, K_VIS = 3, K_EXTENT = 4, K_LAYOUT = 5;
const LAYOUT_NOWRITE = 0x80000000;
// rule flags
const F_YIELDING = 1, F_PHASE1 = 2, F_PERCENT = 4;
// rule states
const ST_QUEUED = 1, ST_DEAD = 2, ST_SUSPENDED = 4, ST_REWIRE = 8, ST_UNLANDED = 16, ST_RUNNING = 32;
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
    /** The rule whose target the cell is, + 1 (0 = none) — owning it or not: what a pull runs first
     *  (kernel.c cell_writer). */
    let writerOf = new Int32Array(capacity);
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
    const q = [[], []];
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
    // ── the scheduler ─────────────────────────────────────────────────────────
    const enqueue = (rule) => {
        q[rPhase[rule]].push(rule);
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
        const tg = rTarget[rule];
        if (tg >= 0 && tg < ncells && writerOf[tg] === rule + 1)
            writerOf[tg] = 0;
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
        // else freed when its queue entry drains, or when its own run ends
        if ((rState[rule] & (ST_QUEUED | ST_RUNNING)) === 0)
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
            return OK; // a stale entry: the pull ran it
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
    /** Run the queued owners of this rule's inputs first — see the header. */
    // (one visit per pull, as kernel.c's pull_gen: queued rules reading one another are not walked
    // again down every path to them)
    // (`deep`: a settle's pull, through writers not yet queued too — kernel.c pull_deep; a first run's
    // pulls only the queued ones)
    let pullRuns = 0;
    /** A cell's writer: its owner, else the rule named its writer (kernel.c pull_owner). */
    const writerOfCell = (cell) => { const ow = ownerGet(cell); return ow >= 0 ? ow : writerOf[cell] - 1; };
    /** Does `o` read something stale on the pull's path (queued, its inputs being pulled now)? It waits
     *  its turn: run now, it would take that rule's old value (kernel.c reads_stale_path). */
    // (a fan-in cap and a budget, as kernel.c: a rule reading more than VERY_WIDE cells is neither run
    // early nor scanned, one reading more than WIDE is not walked through, and a pull walks at most
    // BUDGET writers not yet queued)
    const PULL_WIDE = 64, PULL_VERY_WIDE = 256, PULL_BUDGET = 256;
    let pullWalked = 0;
    const fanInOver = (r, limit) => known(r) && !rFreed.has(r) && readsOf(r).length > limit;
    const readsStalePath = (o, path) => {
        if (fanInOver(o, PULL_VERY_WIDE))
            return true;
        for (const cell of readsOf(o)) {
            const w = writerOfCell(cell);
            if (w >= 0 && w !== o && known(w) && path.has(w) && (rState[w] & ST_QUEUED) !== 0)
                return true;
        }
        return false;
    };
    // (`deep`: a settle's pull, through writers not yet queued too — one may be about to be, its own
    // input's writer queued further back; `path`: the rules whose inputs it is working through now)
    const pull = (rule, depth, seen = new Set([rule]), deep = false, path = new Set([rule])) => {
        if (depth > 64)
            return OK;
        if (!known(rule))
            return OK;
        for (const cell of readsOf(rule)) {
            const o = writerOfCell(cell);
            // (a writer named for a cell whose rule has gone — freed, its id not reused — is no writer)
            if (o < 0 || o === rule || !known(o) || rFreed.has(o) || (rState[o] & (ST_DEAD | ST_SUSPENDED)) !== 0)
                continue;
            if (seen.has(o)) {
                // (visited and finished with, stale again since: it runs now — kernel.c pull_owner)
                if (deep && !path.has(o) && (rState[o] & ST_QUEUED) !== 0 && !readsStalePath(o, path)) {
                    pullRuns++;
                    const e = runQueued(o);
                    if (e !== OK)
                        return e;
                }
                continue;
            }
            if (!deep && (rState[o] & ST_QUEUED) === 0)
                continue;
            if ((rState[o] & ST_QUEUED) === 0) {
                if (pullWalked >= PULL_BUDGET || fanInOver(o, PULL_WIDE))
                    continue;
                pullWalked++;
            }
            seen.add(o);
            path.add(o);
            const e = pull(o, depth + 1, seen, deep, path);
            path.delete(o);
            if (e !== OK)
                return e;
            if ((rState[o] & ST_QUEUED) === 0)
                continue;
            if (deep && readsStalePath(o, path))
                continue;
            pullRuns++;
            const e2 = runQueued(o);
            if (e2 !== OK)
                return e2;
        }
        return OK;
    };
    const abandon = () => {
        for (const phase of q) {
            for (const rule of phase) {
                if (!known(rule) || (rState[rule] & ST_QUEUED) === 0)
                    continue; // a stale entry (kernel.c abandon)
                rState[rule] &= ~ST_QUEUED;
                if ((rState[rule] & ST_DEAD) !== 0)
                    freeRule(rule);
            }
            phase.length = 0;
        }
    };
    /** After an abort: what is still queued (or still in the write ring) stays,
     *  and a settle is scheduled to run it (kernel.c rearm). */
    const rearm = () => {
        if (q[0].length === 0 && q[1].length === 0 && ringCount[0] === 0)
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
        let runs = 0, err = OK, bad = NONE, passes = 0;
        outer: for (;;) {
            stamp++;
            for (;;) {
                const phase = q[0].length > 0 ? 0 : (q[1].length > 0 ? 1 : -1);
                if (phase < 0)
                    break;
                const rule = q[phase].shift();
                runs++;
                // PULL: the inputs it reads that are still queued run first (kernel.c kernel_settle)
                if (known(rule) && (rState[rule] & (ST_QUEUED | ST_DEAD | ST_SUSPENDED)) === ST_QUEUED) {
                    // (again until a pull runs nothing — kernel.c: a writer passed while current, made stale later)
                    const deepPull = !fanInOver(rule, PULL_VERY_WIDE);
                    pullWalked = 0;
                    for (let round = 0; round < 16; round++) {
                        const ran = pullRuns;
                        err = pull(rule, 0, new Set([rule]), deepPull);
                        if (err !== OK || pullRuns === ran)
                            break;
                    }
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
                if (!fired && q[0].length === 0 && q[1].length === 0)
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
            if (percentOwned(base + (axis === 0 ? L.x : L.y)) || percentOwned(base + (axis === 0 ? L.width : L.height)))
                continue;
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
            const e = (axis === 0 ? VB(base, "x") : VB(base, "y")) + lead + ext;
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
    const ALIGN_NONE = 0, ALIGN_CENTER = 2, ALIGN_END = 3;
    const kidsAt = (rule) => (rElem[rule] >>> 1) !== ALIGN_NONE ? 4 : 2;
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
        const axis = rElem[rule] & 1, align = rElem[rule] >>> 1;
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
                setValue(base + (axis === 0 ? L.x : L.y), pos - lead);
                if (align !== ALIGN_NONE) {
                    const cext = axis === 0 ? f.extY : f.extX, clead = axis === 0 ? f.leadY : f.leadX;
                    const off = align === ALIGN_CENTER ? (line - cext) / 2 : align === ALIGN_END ? line - cext : 0;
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
        unitBytes: [45, 64, 24, 12, 4, 8],
        arenaBytes: () => 41 * capacity + 64 * ruleCap + 24 * edgeCap + 12 * elemBase.length + 4 * code.length + 8 * consts.length,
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
            return OK;
        },
        release: (cell, rule) => { if (cell < ncells && ownerGet(cell) === rule)
            ownerSet(cell, -1); },
        setPercent: (rule, on) => { if (known(rule))
            rFlags[rule] = on ? rFlags[rule] | F_PERCENT : rFlags[rule] & ~F_PERCENT; },
        owner: (cell) => (cell < ncells ? ownerGet(cell) : -1),
        writer: (cell) => (cell < ncells ? writerOf[cell] - 1 : -1),
        setWriter: (cell, rule) => { if (cell < ncells)
            writerOf[cell] = rule + 1; },
        run: (rule) => {
            if (!known(rule))
                return ERR_BAD;
            if ((rState[rule] & ST_DEAD) !== 0)
                return OK; // disposed: nothing to run (kernel.c kernel_run)
            drain();
            const e = pull(rule, 0);
            if (e !== OK)
                return e;
            return run(rule);
        },
        invalidate: (rule) => { drainTrack(); if (known(rule))
            invalidate(rule, NONE); },
        dispose,
        suspend: (rule) => {
            if (!known(rule))
                return;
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
        pending: () => pendingFlag[0] === 1 || ringCount[0] > 0 || q[0].length > 0 || q[1].length > 0,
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
            for (let cell = base; cell < base + n; cell++) {
                detachCell(cell);
                // (its writer too: a block given to a new view is not written by its last life's rules — kernel.c)
                markOf[cell] = 0;
                ownerOf[cell] = 0;
                writerOf[cell] = 0;
                setFlag[cell] = 0;
                table[cell] = 0;
                nullOf[cell] = 0;
            }
        },
        freeCell: (cell) => {
            if (cell >= ncells || ownerGet(cell) === FREE_CELL)
                return; // already free: a second free would list it twice
            detachCell(cell);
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
            if (target >= 0)
                writerOf[target] = id + 1;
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
            if (view >= elemBase.length)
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
            const align = mode >>> 1;
            if (vl === null || align > ALIGN_END || words.length < (align !== ALIGN_NONE ? 4 : 2))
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