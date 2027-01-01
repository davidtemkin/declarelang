import { type Kernel, type KernelCaps } from "./kernel-loader.js";
/** The slot table, as a LIVE binding: attributes.ts reads numeric slots
 *  straight off it (`table[cell]`), no call in between. Empty until load. */
export declare let table: Float64Array;
/** The NULL flag per cell, beside the table (1: the slot holds null; its
 *  number is 0). Read only for a nullable slot (attributes.ts). */
export declare let nulls: Uint8Array;
/** The kernel's active-rule word (−1 = no DYNAMIC rule running) and the
 *  probe collector, exported so a getter's tracking check is two reads and
 *  no call: `S.collecting !== null || ACTIVE[0] >= 0`. */
export declare let ACTIVE: Int32Array;
export declare const S: {
    collecting: Set<number> | null;
};
/** A cell changed (the host stored the value itself): queue its wake. The
 *  kernel drains the ring before it runs anything; outside a settle we arm
 *  the microtask ourselves, exactly as a kernel write would have. */
export declare function touchCell(cell: number): void;
/** Every live rule, for the walks that ask whose each is (a report, the sweep). */
export declare function eachRule(f: (c: Constraint) => void): void;
export declare function setOwnershipCheck(check: (c: Constraint, cell: number) => boolean): void;
export declare function constraintOfRule(id: number): Constraint | null;
export interface TraceHook {
    touched(cell: number, inSettle: boolean): void;
    /** A JS-store write landed (a slot holding no number: a string, a record). */
    wrote(self: object, name: string, from: unknown, to: unknown, inSettle: boolean): void;
    before(): void;
    after(runs: number): void;
    origin(label: string, node: object | null): void;
}
export declare function setTraceHook(h: TraceHook | null): void;
export interface ProfileHook {
    /** An activity opens: a rule run, a handler, building a view, attaching one.
     *  Activities nest; each one's time is reported exclusive of those inside it. */
    begin(): void;
    ran(rule: Constraint, ms: number, changed: boolean): void;
    /** An activity that was not a rule closes: `kind` names it, `label` says whose. */
    spent(kind: ProfileActivity, label: string, ms: number): void;
    /** A drawing was rasterized into its canvas: whose, the recording, its pixel
     *  size, and the script's share of the time (the GPU's comes later, out of sight). */
    rastered(owner: object | undefined, list: object, w: number, h: number, ms: number, transform: readonly number[]): void;
    built(node: object): void;
    discarded(node: object): void;
    before(): void;
    after(kernelRuns: number): void;
    origin(label: string, node: object | null): void;
    /** A write outside any settle armed one: when nothing has named the cause,
     *  the profiler looks for the program's code on the stack (a callback). */
    armed(): void;
    /** A request leaves: a data source's fetch or an image's load, for `node`, of
     *  `url`. Answers an id for `answered` (−1: not recorded). */
    request(kind: "data" | "image", node: object, url: string): number;
    /** That request's answer arrived (`ok`), `bytes` long when known. */
    answered(id: number, ok: boolean, bytes: number): void;
}
export type ProfileActivity = "handler" | "build" | "attach" | "install";
export declare let profileHook: ProfileHook | null;
export declare function setProfileHook(h: ProfileHook | null): void;
export declare function noteWrite(self: object, name: string, from: unknown, to: unknown): void;
/** A rule produced something new that is not a slot's value (a drawing handed to
 *  its surface): counted as a change, as a write that changed a value is. */
export declare function noteEffect(): void;
/** Name the user code about to run — a handler, a tick, an arrival — so the
 *  settle its writes open can say what opened it. `node` is whose code it is,
 *  so a reader sharing the runtime with the subject can keep the subject's. */
export declare function noteOrigin(label: string, node?: object | null): void;
/** Whether anyone reads causes (noteOrigin): a label costly to build is built only then. */
export declare function originWanted(): boolean;
/** A request leaving, for the profiler (ProfileHook.request): its id, −1 unrecorded. */
export declare function profileRequest(kind: "data" | "image", node: object, url: string): number;
/** Its answer arriving. */
export declare function profileAnswered(id: number, ok: boolean, bytes?: number): void;
export declare function setOriginHook(h: ((label: string) => void) | null): void;
/** Is a settle running now (a rule body, a step, a change handler)? */
export declare function isSettling(): boolean;
/** Settle now, unless a settle is under way (it will reach what was just written): what a host's
 *  event, a frame or a load does after it writes. */
export declare function settleIfIdle(): void;
export declare function setEngineBody(f: (rule: number) => number): void;
/** What an engine rule is to the profiler (its label, owner, source; the cell it lands in), given
 *  by the engine while a profile records. */
export type EngineRuleDesc = {
    rule: {
        label: string;
        owner: object | null;
        pushes: boolean;
        source: string | null;
        sourcePos: {
            line: number;
            col?: number;
            file?: string;
        } | null;
        readonly deps: readonly number[];
    };
    cell: number;
};
export declare function setEngineRuleNaming(label: (rule: number) => string, cell: (rule: number) => number): void;
export declare function setEngineRuleDescriber(f: ((rule: number) => EngineRuleDesc | null) | null): void;
export declare function setEngineCycle(f: (rule: number) => {
    label: string;
    loop: string | null;
}): void;
/** An engine rule landing in `target` (a cell, or -1 for one that stores its own result): DYNAMIC,
 *  its reads found as it runs. `yielding`: a default a later owner takes the slot from. `percent`:
 *  a size taken from the parent's, which the parent's own size from its children leaves out. */
export declare function addEngineRule(target: number, yielding: boolean, percent?: boolean): number;
/** Run an engine rule now (its first run), as Constraint.run does: under its own tracking, the
 *  outer tracker restored after, a value landed outside a settle pushed at the next one's close. */
export declare function runEngineRule(id: number): void;
/** A program's formula threw on its first run, outside a settle (a view being built): contained as
 *  a settle contains it — named, the attribute keeps its value, settle() throws the first such
 *  error once it has finished — so one bad formula costs that attribute, never the build. */
export declare function containRuleError(rule: number, e: unknown): void;
/** An engine rule's body answered null for a nullable number: the kernel lands the null. */
export declare function landNull(): void;
export declare function disposeEngineRule(id: number): void;
/** Is a settle on its way — something written outside one (a handler's write) not yet settled? */
export declare function settlePending(): boolean;
/** At the settle's close, running what it ran for — its steps, the change handlers — with something
 *  they wrote waiting for the next round? */
export declare function roundPending(): boolean;
export declare const writesSoFar: () => number;
export declare function bumpWrites(): void;
export declare function loadJsKernel(): Promise<void>;
/** THE KERNEL A BUILD CARRIES (build-flags.d.ts __DECLARE_KERNEL__). A
 *  `--kernel=js` build imports the JavaScript kernel and nothing else: the
 *  condition folds, the WebAssembly bytes and their loader are unreferenced, and
 *  the bundle drops them. The Mac host's runtime (`native`) binds the C kernel
 *  linked into the app and carries no WebAssembly either. Every other build
 *  takes the WebAssembly path below. */
export declare function kernelReady(caps?: KernelCaps): Promise<void>;
export declare function kernelReadySync(caps?: KernelCaps): void;
/** A kernel cell is reused once freed, along many paths; whatever the engine recorded of its last
 *  owner (store.ts: which view, which attribute) goes as the cell is freed, so a cell given out again
 *  is never taken for a view it no longer belongs to. */
export declare function provideCellFresh(f: (cell: number) => void): void;
export declare function kernelLoaded(): boolean;
/** Tooling: the kernel's occupancy — cells and rules allocated (high-water,
 *  since freed ids are reused) and the live constraints by label. What a
 *  leak looks like: a count that climbs across a churn (a location flip, a
 *  filter change) and never comes back. */
export declare function kernelStats(top?: number): {
    cells: number;
    rules: number;
    live: number;
    code: number;
    consts: number;
    byLabel: Array<[string, number]>;
};
/** The kernel, for the modules that hold cells directly (attributes.ts's
 *  slot table access in the next phase). */
export declare function kernel(): Kernel;
export declare function onEngineDecline(f: (rule: number) => void): void;
/** Is a computation currently recording reads? Callers (attributes.ts) check
 *  this before materializing a Cell, so unobserved slots never allocate one. */
export declare function isTracking(): boolean;
export declare function trackCell(cell: number): void;
/** Run `fn` and answer whether it read `cell` — the reads the running rule
 *  makes, as they go into the track ring (before the kernel links them). For
 *  a size that reads its parent's in only some branches (bind.ts). */
export declare function readsCellDuring<T>(cell: number, fn: () => T): {
    value: T;
    hit: boolean;
};
export declare function provideCellOwner(f: (cell: number, h: number) => void): void;
export declare class Cell {
    /** @internal the kernel cell, or -1 until first use. */
    id: number;
    /** @internal The view whose data it is (a Dataset's), or -1. */
    owner: number;
    /** @internal The cell belongs to an instance's numeric BLOCK (attributes.ts
     *  escape): the block's clear retires it; free() must not return it alone. */
    owned: boolean;
    /** A STRUCTURAL cell (a Node's child-list — node.ts): waking through one
     *  means the dependency SHAPE may have changed, so a statically-wired
     *  subscriber re-probes its edges on the next run instead of trusting the
     *  fixed set (extentOf over children that did not exist at wire time). */
    structural: boolean;
    /** The kernel cell id (allocated on first need) — for a native rule's edge. */
    cellId(): number;
    private ensure;
    /** Record that the running computation read this slot (no-op untracked). */
    track(): void;
    /** The write half: invalidate every subscriber. Subscribers only get
     *  queued here — re-evaluation is the scheduler's, in batch. */
    changed(): void;
    /** Return the kernel cell (a retiring view's slots — node.ts teardown). A
     *  freed cell drops its subscribers; the Cell may be tracked again later
     *  and takes a fresh id. */
    free(): void;
}
/** Is kernel rule `id` behind: does something it reads, however far back, wait to be recomputed?
 *  (What it would compute now may differ from what it last landed.) */
export declare function ruleIsBehind(id: number): boolean;
/** Does any of `cells` follow one of `driven`: is it one, or written by a rule
 *  that reads one, however far back? (A gliding layout follows a value a motion
 *  is moving rather than gliding after it: layout.ts.) */
export declare function followsAny(cells: readonly number[], driven: ReadonlySet<number>): boolean;
/** Which flush pass a constraint runs in: values first, then draw
 *  re-records — so a draw body always records against settled attributes. */
export type Phase = 0 | 1;
export declare function setAddressOf(f: (o: object) => string | null): void;
/** A node's address for a message (its path), when the tree has given one. */
export declare function addressFor(o: object): string | null;
/** A standing computation: `compute` runs with read-tracking on, `apply`
 *  lands the result with tracking off (its writes *invalidate* dependents;
 *  they must never register as dependencies). On the tracking path the
 *  dependencies are rebuilt from scratch every run, so they are precise even
 *  under conditional reads — a branch not taken this run is not a dependency
 *  this run. */
export declare class Constraint {
    /** For error messages: "View.width", "Text.draw", … */
    readonly label: string;
    private readonly compute;
    private readonly apply;
    readonly phase: Phase;
    /** A yielding constraint is runtime-supplied (auto-size): a direct write
     *  to its slot quietly replaces it. A non-yielding one is author-declared
     *  (`{ }`, a percent): a direct write is an error (see attributes.ts). */
    readonly yielding: boolean;
    /** @internal the kernel rule, or -1 until first run/wire. */
    id: number;
    private dead;
    private suspended;
    /** Is it suspended (a motion or a flight holds its slot)? */
    get isSuspended(): boolean;
    /** The body's SOURCE TEXT and position, when this constraint came from a
     *  `{ }` in a program (bind.ts sets them). The Inspector's "why" answer is
     *  this string; null for constraints the runtime builds itself (extent
     *  derives, percent/align bindings) and for live-bound ones typed at
     *  runtime, which are marked separately by `isStatic` being false. */
    source: string | null;
    /** The node this rule belongs to — the view whose slot it holds, or whose
     *  drawing, text style or accessibility it keeps — when known (tooling: the
     *  profiler names and filters by it). Null for a rule of no one node's. */
    owner: object | null;
    /** Its value goes to the page (a surface's text style, the accessibility tree),
     *  not into a slot: the profiler cannot tell a run that changed what was there
     *  from one that did not, and says so rather than calling it unchanged. */
    pushes: boolean;
    /** @internal Is this the view's AUTO-EXTENT — the rule that measures its
     *  children? The native form reads them through the kernel's slot blocks, not
     *  through JS cells, so `readsAny` cannot see the edge: a layout asking for
     *  the cycle-safe band (layout.ts viewExtent) tests this instead. */
    isAutoExtent: boolean;
    /** Where the author wrote it — `file` present only for an INCLUDED file, so
     *  a diagnostic in a multi-file program names the file it belongs to. */
    sourcePos: {
        line: number;
        col: number;
        file?: string;
    } | null;
    /** Installed at RUNTIME by the Inspector's evaluate strip rather than compiled
     *  from source — so the UI can say "temporary" honestly instead of implying it
     *  has the same standing as a compiled constraint. */
    live: boolean;
    /** When this constraint is a LAYOUT's claim on a child's geometry slot, the
     *  layout's own phrase for itself (`app.col's SimpleLayout`) — set by
     *  layout.ts. Message-only: the one-owner guard and the setter read it so a
     *  conflict names the LAYOUT and the resolution, not a bare constraint. */
    arrangedBy: string | null;
    /** A layout's `align = stretch` claim: it fills a size the child left to its
     *  content, so a size the author states — a constraint bound after the
     *  layout installed, or a handler's write — takes the slot from it, as a
     *  size stated before the install is never claimed (attributes.ts). */
    fillsContent: boolean;
    /** The attribute a program's `{ }` holds (bind.ts), for the stale check. */
    slot: {
        node: object;
        name: string;
    } | null;
    constructor(
    /** For error messages: "View.width", "Text.draw", … */
    label: string, compute: () => unknown, apply: (value: unknown) => void, phase?: Phase, 
    /** A yielding constraint is runtime-supplied (auto-size): a direct write
     *  to its slot quietly replaces it. A non-yielding one is author-declared
     *  (`{ }`, a percent): a direct write is an error (see attributes.ts). */
    yielding?: boolean);
    /** Static-edge mode (docs/system-design/constraints.md §5): the compiler extracted this
     *  constraint's dependency set, so its edges are wired ONCE — thereafter run()
     *  recomputes and applies with no per-run unlink/re-track. */
    private wired;
    /** A DECLARED slot's `{ }` default, standing as a yielding rule (bind.ts
     *  bindDeclDefault): a RUNTIME write (setBound — a tenant push, an
     *  animator, a natural size) displaces it too, as it displaced the live
     *  fallback this replaces (attributes.ts: storage wins). */
    declDefault: boolean;
    /** A declared default's rule has landed a value. Until it has, its slot's
     *  stored value is not the rule's answer (bind.ts: a first run still in
     *  flight, or one that could not be evaluated yet), so a read evaluates the
     *  default live (attributes.ts). */
    applied: boolean;
    /** A percent binding (attributes.ts markPercent): the kernel's auto-extent
     *  skips the child slot it owns, as view.ts extentOf does. Set before wire. */
    percent: boolean;
    /** A kernel-native built-in declined its case: the host takes over. */
    onDecline: (() => void) | null;
    /** The numeric cells this constraint OWNS (attributes.ts own()), registered
     *  with the kernel so its pull can run this rule for a reader's first value.
     *  Usually one; a stack layout owns each child's place. */
    ownsCell: number;
    private moreCells;
    /** The cell a kernel-run rule this adopted computes (a content size, a
     *  visibility, a compiled expression) — what it writes, for a cycle's loop. */
    targetCell: number;
    /** Every cell it writes now: those it owns, and the one the kernel lands. */
    ownedCells(): number[];
    ownCell(cell: number): void;
    /** Give up the kernel's ownership of `cell`. */
    releaseCell(cell?: number): void;
    /** Every owned cell to the kernel under a (new) rule id — those still
     *  ours: a claim made before the rule existed may name a view discarded
     *  since, whose cells now serve another (attributes.ts answers). */
    private ownAll;
    /** Is a recompute of this rule queued (its inputs moved; the table lags)?
     *  Pending ring writes are flushed first so the answer reflects them. */
    isQueued(): boolean;
    /** @internal The JS cell this rule writes (its slot is not a table slot),
     *  or -1 — so a reader's staleness walk can find it (isBehind). */
    writesRef: number;
    /** @internal Name the JS cell `cell` as this rule's output. */
    writesCell(cell: number): void;
    /** Is this rule's value behind the world — its recompute queued, or not yet
     *  run, or anything it read written by a rule that is (transitively)? A
     *  handler's write queues only the rule that read it; a rule reading THAT
     *  rule's output is queued when it lands, at the settle. So a rule none of
     *  whose inputs moved is current even while other work is pending — what an
     *  untracked read of a declared default asks (attributes.ts declStale): a
     *  default that is not behind answers its stored value, and one that keeps
     *  an object (`{ new Map() }`) keeps its identity. */
    isBehind(): boolean;
    /** KERNEL-NATIVE: the rule is evaluated entirely by the kernel (an EXPR
     *  body, bind.ts); this object is its handle for ownership, labels and
     *  disposal. The kernel never calls back into it. */
    private native;
    /** KERNEL-LANDED: the numeric table cell this rule's value lands in, written
     *  by the kernel from what the body returns (set_value: gate, store, wake; the
     *  surface push follows at the settle's close, as for an EXPR rule) instead of
     *  by the JS write path. −1: the rule lands its own value. */
    landedCell: number;
    private accepts;
    private landsBool;
    /** @internal Land values through the kernel (attributes.ts kernelLanding):
     *  before the rule exists, since the kernel learns its target when it is added. */
    landInKernel(land: {
        cell: number;
        bool: boolean;
        nullable: boolean;
        accepts: (v: unknown) => boolean;
    }): void;
    private landsNull;
    /** What the kernel lands for `v`: the number itself, or — for a value the
     *  table cannot take — the JS write lands it and the cell's own value goes
     *  back, which the kernel's equality gate lets through as no change. The gate
     *  is JS `===` in both kernels (NaN never gates, -0 equals 0) — the one a JS
     *  write to a table slot already passed through: kernel.md §10a. */
    private landing;
    /** @internal Adopt a rule the kernel created (EXPR): edges and code are
     *  already in place; landing is `run()`. */
    adoptRule(id: number): void;
    /** @internal Is this a kernel-evaluated rule? */
    get isNative(): boolean;
    /** @internal Whether this constraint runs on the static path (test/observe). */
    get isStatic(): boolean;
    /** The compiler's extracted read-paths, retained verbatim for tooling —
     *  `explain()` (inspect.ts) answers "why does this slot have this value"
     *  by LOOKUP because these ride along (verify-and-evals.md §2.2). Null on
     *  the tracking path. */
    wiredPaths: readonly string[] | null;
    /** The wired probe, retained for structural RE-WIRING (see runBody). */
    private probe;
    /** @internal The cells this constraint currently depends on (kernel cell
     *  ids) — tooling and tests; a rule that never ran has none. */
    get deps(): number[];
    /** @internal Does this constraint read any of `cells`? Dependency edges are
     *  rebuilt from scratch every run, so the answer is about the LAST run's
     *  reads — which is exactly what the cycle question needs ("would consuming
     *  this constraint's output close a loop back through those slots?"). The
     *  kernel holds the edges as cell ids — table slots and JS cells alike — so
     *  the question is asked in ids (attributes.ts `cellIdsOf` collects an
     *  object's). */
    readsAny(ids: ReadonlySet<number>): boolean;
    /** Does it read one of `ids`, or a value that follows one, however far back?
     *  (A leaving view's size read from a value read from its motion: exit.ts.) */
    followsAnyOf(ids: ReadonlySet<number>): boolean;
    private flags;
    /** The rule, created on first use: DYNAMIC (edges rediscovered per run)
     *  unless wire() made it a BODY with fixed edges. */
    private ensure;
    /** Collect the cells `probe` reads, without the kernel: the read set of a
     *  wired rule, taken once here and again on a structural re-probe. */
    private collect;
    /** Wire the supplied edges once, then land the initial value. `probe` reads the
     *  compiler's extracted read-paths under collection — the same Cell.track path
     *  a full run would use, but over just the (branch-union) dependency set — so
     *  the edges are exact and permanent. The value itself is computed with
     *  tracking OFF (edges already fixed). This is the link-time prewiring. */
    wire(probe: () => void, paths?: readonly string[]): void;
    /** @internal The kernel's callback: evaluate and land. On the static path a
     *  structural wake (a child list changed under a read) re-probes the edges
     *  first — same read-paths, current cells. */
    runBody(): number;
    private $runBody;
    /** Evaluate now. A tracking run REPLACES the active tracker for its
     *  duration (the JS core set `active = this`): a wire() probe that
     *  transitively runs one — the visibility feed arming on a first tracked
     *  read — must not collect the inner body's reads as its own. A wired run
     *  leaves the outer tracker in place, as before. */
    run(): void;
    /** Queue for the next settle. Coalesces: already-queued, disposed, or
     *  suspended constraints are a no-op, so N invalidations cost one run. */
    invalidate(): void;
    /** @internal The stale check (staleRules): compute the body afresh, with no
     *  tracker listening, and compare it with what the slot holds. Null when the
     *  rule is not a live program constraint at rest, or the answers agree. */
    freshDiff(): {
        held: unknown;
        fresh: unknown;
    } | null;
    /** @internal What the body answers now, computed afresh with no tracker
     *  listening: `{ value }`, or null when it is retired or its body throws. It
     *  reads as a handler does: a declared value whose inputs moved, however far
     *  back (`bird` from `birdIndex` from a written `location`), answers what it
     *  will be, not what it last landed — so a settle opening sees what it closes on. */
    peek(): {
        value: unknown;
    } | null;
    /** @internal A kernel-evaluated rule's body in JavaScript, for peek() alone. */
    peekBody: (() => unknown) | null;
    /** Permanently retire (a yielding owner displaced by a direct write). */
    dispose(): void;
    /** Displace this constraint without killing it: drop its dependency edges
     *  and refuse to wake, so an animator may drive its slot every tick while
     *  the constraint sits inert (animation.md §2 rule 2). It keeps owning the
     *  slot (the ownership diagnostic still protects it from author writes) but
     *  writes nothing until resumed. Idempotent. */
    suspend(): void;
    /** Resume from suspension and re-evaluate against current state now — the
     *  displaced driver taking its slot back on the animator's completion
     *  (animation.md §2 rule 4: resumed, not reinstated with a stale output). */
    resume(): void;
}
/** The stale check, for tooling: every program constraint whose body, computed
 *  afresh at rest, disagrees with the value its slot holds. Each one is an
 *  update the dependency wiring missed. Call it after a settle, at rest. */
/** @internal Every live rule `pick` accepts (a view's going freezes those its subtree holds). */
export declare function rulesWhere(pick: (r: Constraint) => boolean): Constraint[];
export declare function staleRules(): Array<{
    rule: Constraint;
    held: unknown;
    fresh: unknown;
}>;
/** Evaluate `fn` with NO tracker listening — neither the dynamic collector
 *  nor the kernel's active rule sees its reads (a declared default refreshed
 *  at displacement, attributes.ts own(): a read made on the newcomer's behalf
 *  must not become an edge of whatever rule happens to be running). */
export declare function untracked<T>(fn: () => T): T;
export declare function afterSettleAlways(fn: () => void): void;
/** Run `fn` exactly once, at the close of the current settle — constraints
 *  quiescent, replication reconciled, layout placed, sizes derived, nothing
 *  painted yet (language §7: the settle is a microtask, ahead of the
 *  backends' paint). The far side of the landing: a handler's writes take
 *  effect at the settle, so a function registered inside a handler reads the
 *  world *after* that handler's change. Writes it makes fold into the
 *  same settle (the drain loops back to quiescence), so a correction lands
 *  in the same frame as the change it corrects. Registered outside any
 *  pending settle, it gets a settle of its own. */
export declare function afterSettle(fn: () => void): void;
export declare function retireCell(c: Cell): void;
export declare function setRetireValue(f: (v: unknown) => void): void;
export declare function retireValue(v: unknown): void;
export declare function beforeSettle(fn: () => void): () => void;
export declare function settle(): void;
/** Was `e` a rule's error the settle contained — reported already, the settle complete? A host's
 *  first settle (a boot) goes on past it: one bad formula costs that attribute, not the program. */
export declare function wasContained(e: unknown): boolean;
/** Settle, going on past a rule's contained error (it was reported where it was caught). */
export declare function settleContaining(): void;
export declare function takeContained(): unknown;
/** attributes.ts installs the push sweep (it knows cell → view, slot). */
export declare function setPushHook(fn: (cells: Uint32Array) => void): void;
export declare function observe<T>(read: () => T, onChange: (value: T) => void, label?: string, atEnd?: boolean): () => void;
