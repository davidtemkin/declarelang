// Reactive attributes — the bridge between "a typed field on a View" and the
// reactive core. Each class declares its attributes once (default
// value + which Surface call a change pushes), and this module installs them
// as prototype accessors so that, per the language (§7):
//
//   - a bare read (`this.width`) *is* the tracked read — inside a running
//     Constraint it registers a dependency; outside one it is a plain field
//     read (one pointer comparison of overhead);
//   - a bare write (`view.width = 10`) *is* the setter — it stores, pushes
//     exactly the affected Surface call (the R0 fine-grained-setter payoff),
//     and wakes exactly the constraints that actually read this slot. There
//     is no setAttribute and no bypass to forget.
//
// Storage is pay-per-use throughout: an instance that is never written owns
// no value store (reads fall through a prototype chain of class defaults);
// a slot nobody observes owns no Cell; only bound slots own an owner record.
// Writes are equality-gated (===) — the change-deduping R1 deliberately left
// to this rung, so a constraint re-producing the same value stops the cascade
// cold: no push, no dependent wake.
//
// "Was set" is first-class here (replacing R3's 0-as-unset stand-in): a slot
// written by the author — a literal or a direct assignment — is *set*; a
// slot written by the runtime (a constraint's apply, auto-size) is not.
// Ownership is the other half: an author `{ }` constraint owns its slot and a
// direct write to it is an error (one declarative owner — the silent-clobber
// bug is unrepresentable); a runtime-supplied derive yields to a direct write.
import { ACTIVE, Cell, addressFor, Constraint, S, isSettling, isTracking, kernel, noteWrite, nulls, retireValue, setPushHook, table, touchCell, trackCell, untracked, setOwnershipCheck } from "./reactive.js";
import { DeclareError, at, layoutConflictMessage, diag } from "./errors.js";
import { THEME_PRESETS, withThemeDefaults } from "./themes.js";
import { toColor } from "./value.js";
import { declareName } from "./declare-name.js";
// Class → its attribute tables. All are prototype-chained objects mirroring
// the class hierarchy (Text's defaults chain to View's), so "nearest declared
// wins" is a plain property lookup — the same shape schema.ts's chain walk
// gives the checker, expressed in the runtime's own currency.
const DEFAULTS = new WeakMap();
/** Per class: the declared-default rules' live forms (AttrSpec.defRule), for
 *  the refresh a displacement makes (own()). */
const DEF_RULES = new WeakMap();
const PUSHERS = new WeakMap();
const EQUALS = new WeakMap();
const COLORS = new WeakMap();
/** The built-in color attributes, by name: a name means one thing on every
 *  class (a program cannot redeclare `fill` as a string). Pinned against the
 *  schemas' color and fill attributes by test/color-strings.test.mjs. */
export const BUILTIN_COLOR_ATTRS = new Set(["fill", "textColor", "textFill", "tint"]);
/** Per class, each attribute's once-per-instance `onTrack` hook, as a tracked
 *  read would fire it — for readers that never call the getter (noteStaticRead). */
const TRACK_HOOKS = new WeakMap();
/** A slot's value off the table: null where a nullable slot's flag says so. */
function slotValue(L, slot, c) {
    if (L.nullable[slot] && nulls[c] === 1)
        return null;
    const n = table[c];
    return L.kinds[slot] === "b" ? n !== 0 : n;
}
const LAYOUT = new WeakMap();
/** Every block the kernel has handed out, sorted by base, with its length and
 *  the instance that holds it now (null: free) — cell → (instance, slot) for
 *  the push sweep, and the free space for reuse. New blocks come from the
 *  kernel's high-water mark, so appends stay sorted; a reused block keeps its
 *  entry and changes hands, a split or a merge rewrites entries in place. */
const BLOCK_BASE = [];
const BLOCK_LEN = [];
const BLOCK_VIEW = [];
function blockIndexOf(cell) {
    let lo = 0, hi = BLOCK_BASE.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (BLOCK_BASE[mid] <= cell)
            lo = mid + 1;
        else
            hi = mid - 1;
    }
    return hi; // the last base ≤ cell
}
/* FREE BLOCKS, BY LENGTH, SHARED BY EVERY CLASS (docs/system-design/memory.md).
 * A torn-down instance's block (cleared) goes here, and any later instance of
 * any class takes it: a block of that length first, else a longer one split,
 * the rest going back. Only when neither exists, and enough is free in all, are
 * neighbouring free blocks merged — lazily, so steady churn (rows rebuilt,
 * screens swapped) never pays for it. Blocks were once pooled per class, so a
 * class no longer used kept its cells from every other, and a program built
 * again — new classes — orphaned every block the old one had. */
const FREE_BY_LEN = new Map();
let freeTotal = 0; // cells in free blocks
let mergeable = false; // a block was freed since the last merge
function giveBlock(base, len) {
    let list = FREE_BY_LEN.get(len);
    if (list === undefined)
        FREE_BY_LEN.set(len, (list = []));
    list.push(base);
    freeTotal += len;
    mergeable = true;
}
function takeBlock(n) {
    const exact = FREE_BY_LEN.get(n);
    if (exact !== undefined && exact.length > 0) {
        freeTotal -= n;
        return exact.pop();
    }
    let best = longerFree(n);
    if (best < 0 && mergeable && freeTotal >= n) {
        mergeFree();
        best = longerFree(n);
        if (best === n) {
            freeTotal -= n;
            return FREE_BY_LEN.get(n).pop();
        }
    }
    if (best < 0)
        return -1;
    const base = FREE_BY_LEN.get(best).pop();
    freeTotal -= best;
    const i = blockIndexOf(base);
    BLOCK_LEN[i] = n;
    BLOCK_BASE.splice(i + 1, 0, base + n);
    BLOCK_LEN.splice(i + 1, 0, best - n);
    BLOCK_VIEW.splice(i + 1, 0, null);
    giveBlock(base + n, best - n);
    return base;
}
/** The shortest free length of at least n (n itself after a merge), or -1. */
function longerFree(n) {
    let best = -1;
    for (const [len, list] of FREE_BY_LEN)
        if (len >= n && list.length > 0 && (best < 0 || len < best))
            best = len;
    return best;
}
/** `to` made a copy of `from`, in place, an element at a time. A spread (`to.push(...from)`)
 *  passes every element as an argument, on the stack: the block tables grow with the program,
 *  and tens of thousands of arguments overflow a thread's stack — JavaScriptCore on the Mac
 *  host's runtime thread first (the viewer's Source tab, ~30k blocks). */
function refill(to, from) {
    to.length = from.length;
    for (let i = 0; i < from.length; i++)
        to[i] = from[i];
}
/** Merge every run of neighbouring free blocks into one, and list them again. */
function mergeFree() {
    const base = [], len = [], view = [];
    for (let i = 0; i < BLOCK_BASE.length; i++) {
        const j = base.length - 1;
        if (BLOCK_VIEW[i] === null && j >= 0 && view[j] === null && base[j] + len[j] === BLOCK_BASE[i]) {
            len[j] += BLOCK_LEN[i];
            continue;
        }
        base.push(BLOCK_BASE[i]);
        len.push(BLOCK_LEN[i]);
        view.push(BLOCK_VIEW[i]);
    }
    refill(BLOCK_BASE, base);
    refill(BLOCK_LEN, len);
    refill(BLOCK_VIEW, view);
    FREE_BY_LEN.clear();
    freeTotal = 0;
    for (let i = 0; i < base.length; i++)
        if (view[i] === null)
            giveBlock(base[i], len[i]);
    mergeable = false;
}
/** The instance and slot a kernel cell belongs to, when it is a numeric block
 *  slot — the push sweep's lookup, exposed for tooling that names cells (the
 *  wake trace). null for a cell that is no instance slot. */
export function slotOfCell(cell) {
    const bi = blockIndexOf(cell);
    if (bi < 0)
        return null;
    const view = BLOCK_VIEW[bi];
    if (view === null)
        return null;
    const L = tableFor(LAYOUT, view.constructor);
    const slot = cell - BLOCK_BASE[bi];
    if (L === null || slot >= L.count)
        return null;
    return { view, name: L.names[slot], kind: L.kinds[slot] };
}
// a claim stands while the slot behind the cell still names its constraint
setOwnershipCheck((c, cell) => {
    const at = slotOfCell(cell);
    return at !== null && ownerOf(at.view, at.name) === c;
});
/** The push sweep: after a settle, every cell a KERNEL rule wrote (an EXPR
 *  body, the visibility rule) gets the Surface push its slot declares —
 *  exactly what write() does for a JS write, deferred to the settle's end. */
function pushKernelWrites(cells) {
    for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const bi = blockIndexOf(cell);
        if (bi < 0)
            continue;
        const view = BLOCK_VIEW[bi];
        if (view === null)
            continue;
        const L = tableFor(LAYOUT, view.constructor);
        const slot = cell - BLOCK_BASE[bi];
        if (slot >= L.count)
            continue;
        const push = tableFor(PUSHERS, view.constructor)?.[L.names[slot]];
        if (push === undefined)
            continue;
        push(view, slotValue(L, slot, cell));
    }
}
setPushHook(pushKernelWrites);
/** After each push of `names` on `ctor`'s instances (and its subclasses', whose
 *  tables inherit its entries), run `then` — from the JavaScript write path and
 *  the kernel's alike, since both push through this table. interaction.ts uses
 *  it to know when a view's box, place or transform moved. */
export function afterPush(ctor, names, then) {
    const t = PUSHERS.get(ctor);
    if (t === undefined)
        return;
    for (const n of names) {
        const p = t[n];
        t[n] = p === undefined ? (self) => then(self) : (self, v) => { p(self, v); then(self); };
    }
}
/** A reader the kernel wires to `self.name`'s cell directly — a compiled
 *  expression's LOAD, which never calls the getter — counts as a tracked read
 *  for the attribute's onTrack hook. Without this the hook never fired for such
 *  a reader: `res = { classroot.apparentScale }` compiles to a kernel rule, the
 *  visibility feed it arms never armed, and the fact sat at its default
 *  (2026-11-01, test/vis-camera.test.mjs). */
export function noteStaticRead(self, name) {
    if (self.$base === -1)
        return; // torn down: nothing to arm (as a tracked read)
    tableFor(TRACK_HOOKS, self.constructor)?.[name]?.(self);
}
/** The kernel cell of `self.name` when it is a table slot of this instance
 *  (numeric, not escaped, not retired); −1 otherwise. Allocates the block.
 *  The EXPR binder resolves its read paths and its target through this. */
export function slotCellOf(self, name) {
    const L = tableFor(LAYOUT, self.constructor);
    const slot = L?.index[name];
    if (slot === undefined || L === null)
        return -1;
    const c = self;
    if (c.$base === -1 || (c.$esc !== undefined && c.$esc.has(name)))
        return -1;
    return ensureBase(c) + slot;
}
/** A rule whose value the KERNEL lands in `self.name`'s table cell
 *  (Constraint.landInKernel): the cell, and which values the kernel can take —
 *  a number (0/1 for a boolean slot), while the slot is still in the table and
 *  no change handler is running for it. Anything else — a union slot's list, a
 *  value arriving after the slot escaped, a declared default not yet
 *  evaluable — the rule lands through write() as before. null: not a table slot. */
export function kernelLanding(self, name) {
    const cell = slotCellOf(self, name);
    if (cell < 0)
        return null;
    const c = self;
    const bool = slotIsBoolean(self, name);
    const L = tableFor(LAYOUT, self.constructor);
    const slot = L?.index[name];
    const nullable = slot !== undefined && L !== null && L.nullable[slot] === true;
    return {
        cell, bool, nullable,
        accepts: (v) => (bool ? typeof v === "boolean" : typeof v === "number")
            && (c.$esc === undefined || !c.$esc.has(name))
            && (c.$changing === undefined || !c.$changing.has(name)),
    };
}
/** Is `self.name` a boolean slot (a kernel-written 0/1 lands as true/false)? */
export function slotIsBoolean(self, name) {
    const L = tableFor(LAYOUT, self.constructor);
    const slot = L?.index[name];
    return slot !== undefined && L !== null && L.kinds[slot] === "b";
}
/** Bumped when a node gains a provision NAME it did not have — the one event
 *  that can change an answer without the tree moving. (A provision's VALUE
 *  changing does not: the reader tracks its cell.) */
let PROVIDE_GEN = 0;
/** DEV ONLY (profiling builds): how the memo behaved — hits, walks, generation
 *  bumps, subtree clears. A slow run with a bump spike is the memo being
 *  invalidated; one without is the machine. */
function devMemoTally(k, n = 1) {
    const g = globalThis;
    const t = (g.__declareProvidedMemo ??= { hit: 0, walk: 0, bump: 0, clear: 0 });
    t[k] += n;
}
/** A node has moved to a different parent: its subtree's chains changed, and
 *  nothing else's did, so clear those memos and leave every other node's
 *  standing. Called from Node's linking verbs — NOT from a re-link that puts a
 *  child back under the same parent (replication does that to every row of a
 *  block on any change, and flushing there would empty the memo exactly where
 *  the reads are hottest). */
export function providedChainMoved(root) {
    if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__)
        devMemoTally("clear");
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop();
        if (n.$providedFrom !== undefined)
            n.$providedFrom.clear();
        const kids = n.children;
        if (kids !== undefined)
            for (const k of kids)
                stack.push(k);
    }
}
function provideCellFor(self, name) {
    const cells = (self.$provideCells ??= Object.create(null));
    return (cells[name] ??= new Cell());
}
/** Set a provision on a node — the value a descendant's `provided("name")`
 *  reads when this node is the nearest provider. Equality-gated, and wakes the
 *  readers below. Both a literal provision and a bound one (whose `{ }`
 *  re-derives) land here. */
/** The value a node PROVIDES locally under `name` (its own provision), or
 *  undefined if it provides none. The DOM selection surface reads this: a
 *  container that provides `selectable = true` becomes a selection region so a
 *  gap press between its leaves anchors on it. */
export function localProvision(self, name) {
    return self.$provides?.[name];
}
/** The slots a USE-SITE literal is worth remembering: the five a layout can
 *  claim. A literal on one of them is the value an arrangement can discard, and
 *  a literal — unlike a binding — installs no Constraint to hang `source`/
 *  `sourcePos` on, so there would otherwise be nothing to report and nowhere to
 *  point. Kept to these five so the record stays pay-per-use: a tree that
 *  writes no geometry literals at a use site carries nothing. */
const CLAIMABLE_SLOTS = new Set(["x", "y", "width", "height", "visible"]);
/** Remember that the USE SITE wrote a geometry literal here, and where
 *  (instantiate.ts, at the one site that assigns a checked literal).
 *
 *  THE USE SITE ONLY, deliberately. A literal in a CLASS BODY — `class Spacer
 *  extends View [ width = 0 ]`, `class Pane extends View [ x = 40, … ]` — is
 *  how the language spells a class default for an inherited slot: it is
 *  written without knowing where an instance will live, and the class may be
 *  used in five places of which one has a sizing layout. A literal at the use
 *  site is written INTO the very tree whose arrangement is visible on the line
 *  above it. Only the second is a statement about this arrangement, and only it
 *  is worth a word. (Measured: reporting class bodies too fires on the
 *  library's own Spacer in every flow that sizes one.)
 *
 *  `where` is absent on a compiled artifact — declarec strips positions — so
 *  the entry still lands, valueless: the report is worth making without a line,
 *  and every reader degrades. */
export function noteUseSiteSet(self, name, where) {
    if (!CLAIMABLE_SLOTS.has(name))
        return;
    const carrier = self;
    const table = (carrier.$setAt ??= Object.create(null));
    table[name] = where == null || typeof where.line !== "number"
        ? null
        : where.file !== undefined
            ? { line: where.line, col: where.col, file: where.file }
            : { line: where.line, col: where.col };
}
/** Did the USE SITE write a literal into this geometry slot? */
export function useSiteSet(self, name) {
    const table = self.$setAt;
    return table !== undefined && table[name] !== undefined;
}
/** Where that literal was written, or null (not a use-site literal, or a
 *  positionless artifact). */
export function setPosOf(self, name) {
    return self.$setAt?.[name] ?? null;
}
export function provideWrite(self, name, value) {
    // a provided theme is laid over the library's defaults for the optional
    // tokens it leaves out (themes.ts) — once, here, so no reader carries one
    if (name === "theme" && value !== null && typeof value === "object")
        value = withThemeDefaults(value);
    const p = self;
    const store = (p.$provides ??= Object.create(null));
    if (!(name in store)) {
        PROVIDE_GEN++;
        if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__)
            devMemoTally("bump");
    } // a NEW name above someone can change their answer
    if (name in store && store[name] === value)
        return;
    store[name] = value;
    p.$provideCells?.[name]?.changed();
}
/** Walk the constructor chain to the nearest class with a table, memoizing
 *  the answer for classes that declare nothing of their own (App). Classes
 *  declare their attributes at module load, before any instance exists, so
 *  the memo can never capture a stale answer. */
function tableFor(map, ctor) {
    let c = ctor;
    while (c !== null && c !== Function.prototype) {
        const t = map.get(c);
        if (t !== undefined) {
            if (c !== ctor)
                map.set(ctor, t);
            return t;
        }
        c = Object.getPrototypeOf(c);
    }
    return null;
}
/** Declare a class's reactive attributes: defaults + pushes, installed as
 *  prototype accessors. Call once per class, at module load, right under the
 *  class declaration (whose fields are `declare`d — the accessors here are
 *  their implementation). */
export function defineAttributes(ctor, specs) {
    const parent = Object.getPrototypeOf(ctor);
    const defaults = Object.create(tableFor(DEFAULTS, parent));
    const pushers = Object.create(tableFor(PUSHERS, parent));
    const equals = Object.create(tableFor(EQUALS, parent));
    const colors = Object.create(tableFor(COLORS, parent));
    const trackHooks = Object.create(tableFor(TRACK_HOOKS, parent));
    const parentLayout = tableFor(LAYOUT, parent);
    const layout = {
        index: Object.create(parentLayout?.index ?? null),
        kinds: parentLayout ? [...parentLayout.kinds] : [],
        names: parentLayout ? [...parentLayout.names] : [],
        defaults: new Float64Array(0), count: parentLayout?.count ?? 0,
        nullable: parentLayout ? [...parentLayout.nullable] : [],
        defaultNulls: new Uint8Array(0),
    };
    const layoutNulls = parentLayout ? [...parentLayout.defaultNulls] : [];
    const layoutDefaults = parentLayout ? [...parentLayout.defaults] : [];
    for (const name of Object.keys(specs)) {
        const spec = specs[name];
        defaults[name] = spec.def;
        pushers[name] = spec.push;
        equals[name] = spec.equal;
        if (spec.color === true || BUILTIN_COLOR_ATTRS.has(name))
            colors[name] = true;
        const plainSlot = (spec.defBinding === undefined || spec.defRule === true) && spec.live === undefined && spec.tracked === undefined && spec.equal === undefined;
        // a NULLABLE number or boolean (`number | null`) is a table slot too, its
        // null carried by the cell's flag — whatever its default
        const kind = !plainSlot ? undefined
            : spec.nullable !== undefined ? spec.nullable
                : (typeof spec.def === "number" ? "n" : typeof spec.def === "boolean" ? "b" : undefined);
        let slot = -1;
        if (kind !== undefined) {
            const inherited = layout.index[name];
            slot = inherited !== undefined && layout.kinds[inherited] === kind ? inherited : layout.count++;
            layout.index[name] = slot;
            layout.kinds[slot] = kind;
            layout.names[slot] = name;
            layout.nullable[slot] = spec.nullable !== undefined;
            layoutNulls[slot] = spec.nullable !== undefined && spec.def == null ? 1 : 0;
            layoutDefaults[slot] = spec.def == null ? 0 : kind === "b" ? (spec.def ? 1 : 0) : spec.def;
        }
        else if (layout.index[name] !== undefined) {
            layout.index[name] = undefined; // redeclared as non-numeric here: this class's instances use the JS store
        }
        const defBinding = spec.defBinding;
        const defOuter = spec.defOuter === true;
        // A declared default standing as a rule (defRule): the TABLE is its value
        // once the world is quiescent; an UNTRACKED read while the rule is behind
        // (a handler reading `app.selCount` right after it wrote the selection the
        // count reads, directly or through other rules) evaluates the `{ }` live —
        // the value main's live fallback gave, fresh through every derived input,
        // since a pending settle has not landed it. A default none of whose inputs
        // moved answers its stored value (declStale).
        // Tracked readers and the kernel always read the table: they re-run.
        const defRule = spec.defRule === true && defBinding !== undefined;
        const nullableSlot = kind !== undefined && spec.nullable !== undefined;
        if (defRule) {
            let t = DEF_RULES.get(ctor);
            if (t === undefined)
                DEF_RULES.set(ctor, (t = {}));
            t[name] = { fn: defBinding, outer: defOuter };
        }
        const readOnly = spec.readOnly === true;
        const onTrack = spec.onTrack;
        const trackedOnce = onTrack !== undefined ? new WeakSet() : null;
        if (onTrack !== undefined)
            trackHooks[name] = (self) => { if (!trackedOnce.has(self)) {
                trackedOnce.add(self);
                onTrack(self);
            } };
        const live = spec.live;
        const trackedHook = spec.tracked;
        Object.defineProperty(ctor.prototype, name, {
            get() {
                const self = this;
                if (slot >= 0) {
                    let base = self.$base;
                    if (base === undefined) {
                        // untouched instance: an untracked read is the class default, no
                        // allocation; a tracked read needs a cell to subscribe to. Not when
                        // a value already left the table (a number written to a boolean
                        // slot before anything read it — `flexes = 2`): that is in the JS
                        // store below, and the default would hide it
                        if (S.collecting === null && ACTIVE[0] < 0 && self.$esc === undefined)
                            return defRule ? evalDefault(self, name, defBinding, defOuter) : defaults[name];
                        base = ensureBase(self);
                    }
                    if (base >= 0 && (self.$esc === undefined || !self.$esc.has(name))) {
                        const c = base + slot;
                        if (S.collecting !== null || ACTIVE[0] >= 0) {
                            trackCell(c);
                            if (trackedOnce !== null && !trackedOnce.has(self)) {
                                trackedOnce.add(self);
                                onTrack(self);
                            }
                            // a TRACKED read of a declared default whose recompute is still
                            // queued (or whose rule has not landed yet: the install batch)
                            // takes the live value now and keeps the cell edge — a reader's
                            // FIRST computed value (a spring's target it primes from) is the
                            // value the live fallback gave; the landing re-runs it if it
                            // differs. The value is worked out UNTRACKED: the reader depends on
                            // the slot, not on what its default reads. Tracked, those reads
                            // became the reader's own edges, re-taken each run — a row's
                            // `fill = { lit ? … }` ran for all forty rows on every click that
                            // changed `lit = { app.picked == :id }` for two (profile, 2026-10-29)
                            if (defRule && declStale(self, name, true)) {
                                const v = untracked(() => evalDefault(self, name, defBinding, defOuter));
                                if (self.$owners?.[name] === undefined)
                                    notePrelive(self, name, v, nullableSlot && nulls[c] === 1 ? null : kind === "b" ? table[c] !== 0 : table[c]);
                                return v;
                            }
                        }
                        else if (defRule && declStale(self, name, isSettling())) {
                            return evalDefault(self, name, defBinding, defOuter);
                        }
                        if (nullableSlot && nulls[c] === 1)
                            return null;
                        const n = table[c];
                        return kind === "b" ? n !== 0 : n;
                    }
                    // retired (base −1) or escaped: the JS store below
                }
                // a retired instance (torn down) answers its last value but is not
                // tracked: a cell made for it now would never be freed — a scroll
                // anchor reading a discarded row allocated one a rebuild (soak, 2026-11-01)
                if (isTracking() && self.$base !== -1) {
                    const cell = cellFor(self, name);
                    const unnamed = cell.id < 0;
                    cell.track();
                    // a rule writing this slot is now findable from its readers (isBehind)
                    if (unnamed && cell.id >= 0)
                        self.$owners?.[name]?.writesCell(cell.id);
                    if (trackedOnce !== null && !trackedOnce.has(self)) {
                        trackedOnce.add(self);
                        onTrack(self);
                    }
                }
                else if (live !== undefined) {
                    return live(self);
                }
                if (defRule) {
                    // A declared default standing as a rule over the JS store: its stored
                    // value, unless the rule has not landed one yet or has not caught up
                    // (declStale — the table path's own test, asked the same way)
                    const o = self.$owners?.[name];
                    if (o !== undefined && o.declDefault) {
                        // untracked, as on the table path: the reader's edge is the slot's cell
                        if (!o.applied) {
                            // not evaluable yet either (its inputs have not arrived): the
                            // stored value stands, as it did before the rule existed
                            try {
                                return untracked(() => evalDefault(self, name, defBinding, defOuter));
                            }
                            catch { /* fall through */ }
                        }
                        else if (declStale(self, name, isTracking() || isSettling()))
                            return untracked(() => evalDefault(self, name, defBinding, defOuter));
                    }
                }
                if (defBinding !== undefined && !provided(self, name)) {
                    // A declaration default that is a binding (`fontSize = provided(
                    // "fontSize", 16)`) evaluates live, per instance (unless a runtime
                    // write — an Image's natural size — left instance storage; storage
                    // wins, as a literal default would lose to it).
                    if (self.$attrs === undefined || !Object.hasOwn(self.$attrs, name)) {
                        return evalDefault(self, name, defBinding, defOuter);
                    }
                }
                const v = (self.$attrs ?? defaults)[name];
                return trackedHook !== undefined && isTracking() ? trackedHook(self, v) : v;
            },
            set(v) {
                if (readOnly) {
                    throw new DeclareError(`${declareName(this)}.${name} is read-only — it is computed from its declaration and cannot be assigned`);
                }
                const self = this;
                // The divergence bit (materialization.md §2): a DIRECT write on an
                // armed node marks it diverged — local state reconstruction could
                // not reproduce. One WeakSet probe on the author-write path only
                // (setBound — constraint applies, runtime derives — never lands
                // here), armed only for replicated-instance subtrees.
                if (RUNTIME_WRITE === 0 && ARMED.has(self))
                    DIVERGED.add(self);
                const owner = self.$owners?.[name];
                if (owner !== undefined) {
                    if (!owner.yielding && !owner.fillsContent) {
                        throw new DeclareError(owner.arrangedBy !== null
                            ? layoutConflictMessage(declareName(this), name, owner.arrangedBy, null, null, true, this)
                            : diag `${declareName(this)}.${name} is bound by a constraint (${owner.label}) — a direct write would be silently overwritten; change what the constraint reads instead`);
                    }
                    owner.dispose(); // a runtime derive yields: the author takes over
                    delete self.$owners[name];
                }
                (self.$set ??= new Set()).add(name);
                write(this, name, v);
                endPrelive(self, name);
            },
        });
    }
    DEFAULTS.set(ctor, defaults);
    PUSHERS.set(ctor, pushers);
    EQUALS.set(ctor, equals);
    COLORS.set(ctor, colors);
    TRACK_HOOKS.set(ctor, trackHooks);
    layout.defaults = Float64Array.from(layoutDefaults);
    for (let i = 0; i < layout.count; i++) {
        layoutNulls[i] ??= 0;
        layout.nullable[i] ??= false;
    }
    layout.defaultNulls = Uint8Array.from(layoutNulls);
    LAYOUT.set(ctor, layout);
}
/** A class's slot index for a numeric attribute (−1 if it is not one) — the
 *  kernel's view layout is built from these (view.ts). */
export function slotIndex(ctor, name) {
    return tableFor(LAYOUT, ctor)?.index[name] ?? -1;
}
/** The instance's numeric block (allocating it), for kernel rules that read
 *  the view's slots directly. */
export function blockOf(self) {
    const b = ensureBase(self);
    return b;
}
/** This instance's block, allocated on first need with the class defaults —
 *  a block a torn-down instance of any class gave back, when one fits. */
function ensureBase(self) {
    let base = self.$base;
    if (base !== undefined)
        return base;
    const L = tableFor(LAYOUT, self.constructor);
    base = takeBlock(L.count);
    if (base >= 0)
        BLOCK_VIEW[blockIndexOf(base)] = self;
    else {
        base = kernel().addCells(L.count);
        if (base < 0)
            throw new DeclareError("kernel: out of cells — the program exceeds the runtime's cell capacity");
        BLOCK_BASE.push(base);
        BLOCK_LEN.push(L.count);
        BLOCK_VIEW.push(self);
    }
    table.set(L.defaults, base);
    nulls.set(L.defaultNulls, base);
    self.$base = base;
    return base;
}
/** Is this slot set LOCALLY — an author set (literal or direct write) or an
 *  owning binding? A slot that is not overrides nothing, so its declaration
 *  default (a `provided(…)` read, for a face slot) governs. */
function provided(self, name) {
    return ((self.$set?.has(name) ?? false) ||
        self.$owners?.[name] !== undefined);
}
// Default-binding evaluation, re-entrancy-guarded: a default reading its own
// slot (directly or through a cycle of defaults) is a defect, named rather
// than overflowed.
const EVALING = new WeakMap();
function evalDefault(self, name, fn, outer) {
    // A discarded node answers its LAST values (the retire path copied them
    // out): a default evaluated now would run against a tree it has left —
    // `app` is itself, its parent is gone — in the moment between its unlink
    // and its bindings' disposal.
    if (self.$tornDown === true)
        return (self.$attrs ?? {})[name];
    let inFlight = EVALING.get(self);
    if (inFlight?.has(name) === true) {
        throw new DeclareError(`${declareName(self)}.${name}'s default binding (transitively) reads itself`);
    }
    if (inFlight === undefined)
        EVALING.set(self, (inFlight = new Set()));
    inFlight.add(name);
    try {
        const node = self;
        return fn.call(self, node.parent, outer ? node.classroot : self);
    }
    finally {
        inFlight.delete(name);
    }
}
function cellFor(self, name) {
    const cells = (self.$cells ??= Object.create(null));
    return (cells[name] ??= new Cell());
}
/** The read behind `provided("name")` — a value an ancestor makes available
 *  under `name`, read explicitly by a descendant. Resolved by NAME: the walk
 *  climbs the parent chain, nearest first, and the first ancestor that either
 *  carries a provision under `name` (a set of a name its class does not declare,
 *  `App [ accent = #E05252 ]`) or whose class declares an attribute `name`
 *  (`App [ density: number = 2 ]`, or an ordinary slot a descendant names)
 *  answers with its effective value. Any named ancestor slot is reachable by a
 *  descendant that names it — the read is the visible, deliberate one.
 *
 *  The walk starts at the PARENT (a reader never resolves against its own slot —
 *  that is what makes `Text`'s `fontSize = provided("fontSize", 16)` default
 *  terminate instead of reading itself). Every consulted level is a tracked
 *  read, so a provision changing — or the tree restructuring — re-roots exactly
 *  the readers below. `hasDefault` supplies the createContext-style terminal
 *  (`provided("fontSize", 15)`): when nothing above provides the name, a
 *  defaulted read returns the default and a bare (required) read throws, naming
 *  the missing value. */
/** A slot's default binding that reads the nearest provided value, falling to
 *  `def`. This is how the text leaves (Text, RichText, TextInput) declare their
 *  face slots — `fontSize: number = provided("fontSize", 16)` — so a bare run
 *  inherits its region's style (a container provides it) yet a bare, unprovided
 *  run still has a sensible default. The provided read is skipped once the slot
 *  is set locally (the accessor evaluates a defBinding only on an unset slot),
 *  so `Text [ fontSize = 70 ]` overrides without consulting the tree. */
export function providedDefault(name, def) {
    return function () {
        return providedRead(this, name, true, def);
    };
}
/** THE TEXT FACE, name by name, with the default each falls to when nothing above
 *  provides it. The ONE source: `Text` builds its face slots' defBindings from
 *  this table, and `providedTextStyle()` (Node) assembles the same five reads
 *  into a `TextStyle`. They cannot drift, which matters because a measurement
 *  taken with different defaults than the run it is measuring is silently wrong.
 *  Only these five are provided; the rest of `TextStyle` (italic, small caps,
 *  numeralStyle, the treatments) is per-run and nobody provides it. */
export const PROVIDED_FACE = [
    ["textColor", 0x000000],
    ["fontSize", 16],
    ["fontFamily", "sans-serif"],
    ["fontWeight", "normal"],
    ["letterSpacing", 0],
];
/** The face table as `defineAttributes` entries — what a text leaf declares. */
export function faceSlots() {
    const out = {};
    for (const [name, def] of PROVIDED_FACE)
        out[name] = { def, defBinding: providedDefault(name, def) };
    return out;
}
/** DEV ONLY (profiling builds): the provided-read census — how many reads, how
 *  far each walks, and how often the ANSWER (which ancestor provides the name)
 *  differs from the last read of the same slot. The last is the ceiling on what
 *  caching the provider could remove. Switch: __declareProvidedCensus. */
function devProvidedCensus(self, name, hops, provider, kind) {
    const g = globalThis;
    if (typeof g.__declareProvidedCensus !== "object" || g.__declareProvidedCensus === null) {
        g.__declareProvidedCensus = { reads: 0, hops: 0, sameAnswer: 0, firstRead: 0, changed: 0, byHops: {}, byKind: {}, last: new WeakMap() };
    }
    const c = g.__declareProvidedCensus;
    c.reads++;
    c.hops += hops;
    c.byHops[hops] = (c.byHops[hops] ?? 0) + 1;
    c.byKind[kind] = (c.byKind[kind] ?? 0) + 1;
    let m = c.last.get(self);
    if (m === undefined)
        c.last.set(self, m = new Map());
    if (!m.has(name)) {
        c.firstRead++;
        m.set(name, provider);
        return;
    }
    if (m.get(name) === provider)
        c.sameAnswer++;
    else {
        c.changed++;
        m.set(name, provider);
    }
}
/** THE PROVISION BEING COMPUTED: while a node's `{ }` provision derives
 *  (`theme = { { ...provided("theme"), accent: … } }`), a read of that same name
 *  on that node means the value ABOVE it — the one it extends — never its own
 *  previous result, which would hold it at its first answer for good. Set by
 *  the provision's binding (bind.ts provideBind) around each evaluation. */
let PROVIDING = null;
export function computingProvision(node, name, fn) {
    const prev = PROVIDING;
    PROVIDING = { node, name };
    try {
        return fn();
    }
    finally {
        PROVIDING = prev;
    }
}
export function providedRead(self, name, hasDefault, dflt) {
    // the provision this node is deriving reads the one above it: walk from the
    // parent, past the memo (whose answer for this node is its own provision)
    if (PROVIDING !== null && PROVIDING.node === self && PROVIDING.name === name) {
        const parent = self.parent;
        if (typeof parent === "object" && parent !== null)
            return providedRead(parent, name, hasDefault, dflt);
        // nothing above: as the walk ends when no ancestor provides the name
        if (hasDefault)
            return dflt;
        if (name === "theme")
            return THEME_PRESETS.SanFrancisco;
        if (S.collecting !== null)
            return undefined;
        throw new DeclareError(diag `provided("${name}"): no ancestor provides '${name}', and this read declares no default — provide '${name}' on an ancestor, or give the read a default`);
    }
    // A node that PROVIDES a value can also read it — `App [ theme = { … }, fill =
    // { provided("theme").background } ]`. Its own provision is checked first (a provision
    // is not a declared slot, so this never shadows a face slot's own read, which
    // resolves against ancestors). The walk below starts at the parent, so a
    // declared slot whose default IS a provided read still terminates.
    const s = self;
    const memo = (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareNoProvidedMemo === true) ? undefined : s.$providedFrom?.get(name);
    if (memo !== undefined && memo.gen === PROVIDE_GEN) {
        const from = memo.from;
        if (from === null) { // nobody above provides it
            if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__)
                devMemoTally("hit");
            if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareProvidedCensus !== undefined)
                devProvidedCensus(self, name, 0, null, "memo: default");
            if (hasDefault)
                return dflt;
        }
        else {
            const fc = from;
            if (fc.$provides !== undefined && name in fc.$provides) {
                if (isTracking())
                    provideCellFor(fc, name).track();
                if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__)
                    devMemoTally("hit");
                if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareProvidedCensus !== undefined)
                    devProvidedCensus(self, name, 0, from, "memo: provision");
                return fc.$provides[name];
            }
            // a declared slot of that ancestor: through the accessor, which tracks
            // its cell and forwards on if the slot is itself a provided read
            if (tableFor(DEFAULTS, from.constructor) !== null) {
                if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__)
                    devMemoTally("hit");
                if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareProvidedCensus !== undefined)
                    devProvidedCensus(self, name, 0, from, "memo: slot");
                return from[name];
            }
        }
        s.$providedFrom.delete(name); // the memo no longer describes the tree: walk
    }
    if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__)
        devMemoTally("walk");
    const remember = (from) => {
        (s.$providedFrom ??= new Map()).set(name, { gen: PROVIDE_GEN, from });
    };
    if (s.$provides !== undefined && name in s.$provides) {
        if (isTracking())
            provideCellFor(s, name).track();
        if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareProvidedCensus !== undefined)
            devProvidedCensus(self, name, 0, s, "own provision");
        return s.$provides[name];
    }
    let devHops = 0;
    for (let p = self.parent; typeof p === "object" && p !== null; p = p.parent) {
        if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__)
            devHops++;
        const pc = p;
        // A named provision (an undeclared set — `App [ accent = #E05252 ]`).
        if (pc.$provides !== undefined && name in pc.$provides) {
            if (isTracking())
                provideCellFor(pc, name).track();
            remember(pc);
            if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareProvidedCensus !== undefined)
                devProvidedCensus(self, name, devHops, pc, "ancestor provision");
            return pc.$provides[name];
        }
        // A DECLARED slot of this ancestor's class (an instance-declared provision
        // — `App [ density: number = 2 ]` — or an ordinary attribute a descendant
        // names). Read its EFFECTIVE value through the accessor, not the stored
        // table: a declarer whose slot is ITSELF a provided read (`Control [ theme:
        // Theme = provided("theme", SanFrancisco) ]`) then forwards transparently up
        // the chain — its defBinding runs and continues the walk — instead of
        // shadowing the real provider with its own (unevaluated) default. The
        // accessor tracks the slot's cell, so this stays reactive on the wired and
        // tracking paths alike.
        const pd = tableFor(DEFAULTS, p.constructor);
        if (pd !== null && name in pd) {
            remember(p);
            if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareProvidedCensus !== undefined)
                devProvidedCensus(self, name, devHops, p, "ancestor slot");
            return p[name];
        }
    }
    if (hasDefault) {
        remember(null);
        if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareProvidedCensus !== undefined)
            devProvidedCensus(self, name, devHops, null, "default (walked to the root)");
        return dflt;
    }
    // The theme is the one provided value with a built-in default: an app that
    // never provides one renders in the house preset. The default lives here,
    // once, so no reader has to carry it.
    if (name === "theme") {
        remember(null);
        return THEME_PRESETS.SanFrancisco;
    }
    // A wire() probe only collects what a rule reads, and swallows what throws:
    // a row probed before it reaches its provider has nothing to collect here,
    // and an error built only to be dropped costs its stack (measured: ~3 ms of
    // a 22-row build). The rule's own run still meets the refusal below.
    if (S.collecting !== null)
        return undefined;
    // the reader's OWN attribute of that name is not above it: provided() reads
    // from above, so a view reading its own value names it
    const own = tableFor(DEFAULTS, self.constructor) !== null && name in self;
    throw new DeclareError(own ? diag `provided("${name}"): no ancestor provides '${name}', and this read declares no default — '${name}' is this ${declareName(self)}'s own attribute, and provided() reads from above: read it here as ${name}`
        : diag `provided("${name}"): no ancestor provides '${name}', and this read declares no default — provide '${name}' on an ancestor, or give the read a default`);
}
/** The one write path (public setters and setBound both land here):
 *  equality-gate, store, push the slot's Surface call, wake dependents. */
function write(self, name, v, deep = false) {
    if (typeof v === "string" && tableFor(COLORS, self.constructor)?.[name] === true)
        v = toColor(v, () => `${addressFor(self) ?? declareName(self)}.${name}`);
    // `minScale`/`maxScale` hold a view's scale, however it is written (view.ts)
    else if (name === "scale" && typeof v === "number") {
        const b = self;
        if (b.maxScale != null && v > b.maxScale)
            v = b.maxScale;
        if (b.minScale != null && v < b.minScale)
            v = b.minScale;
    }
    const carrier = self;
    const L = tableFor(LAYOUT, self.constructor);
    const slot = L?.index[name];
    if (slot !== undefined && L !== null && carrier.$base !== -1 && (carrier.$esc === undefined || !carrier.$esc.has(name))) {
        // A NUMERIC SLOT: gate on == in the table (a NaN write always propagates,
        // as === did), store, append to the write ring (the kernel marks it dirty
        // for the applier and wakes its subscribers when it next runs anything),
        // and push the Surface call ourselves, on change only.
        const kind = L.kinds[slot];
        if (v === null && L.nullable[slot]) {
            // null into a nullable slot: the cell's flag, its number 0
            const c = ensureBase(carrier) + slot;
            if (nulls[c] === 1)
                return;
            table[c] = 0;
            nulls[c] = 1;
            touchCell(c);
            tableFor(PUSHERS, self.constructor)?.[name]?.(self, null);
            return;
        }
        if (typeof v !== (kind === "n" ? "number" : "boolean")) {
            // A union-typed slot (cornerRadius: a number OR a [tl, tr, br, bl]
            // list) leaves the table for this instance: the value goes to the JS
            // store from now on, and the kernel cell it may already have — with
            // subscribers — becomes the slot's wake-only dependency node.
            escape(carrier, name, slot, kind);
            writeRef(carrier, name, v, deep);
            return;
        }
        const c = ensureBase(carrier) + slot;
        const nv = kind === "b" ? (v ? 1 : 0) : v;
        const wasNull = L.nullable[slot] && nulls[c] === 1;
        if (table[c] === nv && !wasNull)
            return;
        table[c] = nv;
        if (wasNull)
            nulls[c] = 0;
        touchCell(c);
        tableFor(PUSHERS, self.constructor)?.[name]?.(self, v);
        return;
    }
    writeRef(carrier, name, v, deep);
}
function escape(carrier, name, slot, kind) {
    (carrier.$esc ??= new Set()).add(name);
    const base = carrier.$base;
    if (base !== undefined && base >= 0) {
        // keep the block's cell as the dependency node (block-owned: never freed
        // on its own); copy the value out first
        const cells = (carrier.$cells ??= Object.create(null));
        const cell = new Cell();
        cell.id = base + slot;
        cell.owned = true;
        cells[name] = cell;
        const n = table[base + slot];
        (carrier.$attrs ??= Object.create(tableFor(DEFAULTS, carrier.constructor)))[name] =
            nulls[base + slot] === 1 ? null : kind === "b" ? n !== 0 : n;
    }
}
/** The JS-store write: equality-gate (=== or the slot's equal), store, push, wake.
 *  `deep`: a declared default's rule re-ran — its inputs moved — and an OBJECT
 *  it yields is a change even at the same identity (a record changed in place
 *  under `:@`): its readers re-run, as they did when the default was evaluated
 *  live inside them and subscribed to what it read. */
function writeRef(carrier, name, v, deep = false) {
    const self = carrier;
    const defaults = tableFor(DEFAULTS, self.constructor);
    const cur = (carrier.$attrs ?? defaults)[name];
    if (cur === v && !(deep && typeof v === "object" && v !== null))
        return;
    // Decoration values (Fill/Stroke/Shadow — immutable plain-data records)
    // gate on shallow structural equality, so a constraint re-producing an
    // equal value stops the cascade exactly as === does for scalars (ruled).
    const eq = tableFor(EQUALS, self.constructor)?.[name];
    if (eq !== undefined && eq(cur, v))
        return;
    (carrier.$attrs ??= Object.create(defaults))[name] = v;
    tableFor(PUSHERS, self.constructor)?.[name]?.(self, v);
    carrier.$cells?.[name]?.changed();
    if (cur !== v)
        retireValue(cur); // an object value replaced: the cells its readers made inside it
    noteWrite(self, name, cur, v);
}
/** A runtime-side write: a constraint's apply, auto-size, a load result.
 *  Same store/push/wake as the setter, but it neither marks the slot as
 *  author-set nor consults ownership (the caller *is* the owner). */
export function setBound(self, name, v) {
    displaceDeclDefault(self, name);
    write(self, name, v);
}
/** A runtime write onto a slot a DECLARED default rule owns retires the rule
 *  for good — storage wins, exactly as it won over the live fallback. */
function displaceDeclDefault(self, name) {
    const owners = self.$owners;
    if (owners === undefined)
        return;
    const o = owners[name];
    if (o !== undefined && o.declDefault) {
        o.dispose();
        delete owners[name];
        (self.$displaced ??= new Set()).add(name);
    }
}
/** Should a read of a declared-default slot evaluate the `{ }` live rather
 *  than trust its stored value? Yes while its rule has not landed yet (the
 *  install batch); for a read by a rule — TRACKED, or any read inside a settle
 *  (a static-edge rule reads untracked) — while the rule's own recompute is
 *  queued, the freshness any bound slot gives its readers; for a read outside
 *  one (a handler), while ANY work is pending — the store lags the world until
 *  the settle. No once displaced or author-set: storage wins. */
function declStale(self, name, tracked) {
    const o = self.$owners?.[name];
    if (o === undefined)
        return !(self.$displaced?.has(name) ?? false) && !(self.$set?.has(name) ?? false);
    if (!o.declDefault)
        return false;
    // untracked (a handler): stale when the rule is behind — its own inputs, or
    // theirs, moved — not whenever any work is pending. A default whose inputs
    // stand answers its stored value: one holding an object (`{ new Map() }`) is
    // the same object on every read, as a handler mutating it needs (7GUIs run 2)
    return tracked ? o.isQueued() : o.isBehind();
}
/** A TRACKED read of a declared default no rule owns yet (the install batch:
 *  a class's `fill = { classroot.m ? … }` runs before `m`'s own rule installs,
 *  and before the use-site input `m` reads lands) takes the default's live
 *  value, untracked — its edge is the slot's cell. When that value is not
 *  what the cell stores, the reader holds a value nothing will tell it is
 *  stale: if the slot's eventual value equals its starting one, the landing
 *  passes the equality gate and wakes no one, and the reader keeps the live
 *  value for good (Ledger run 5: every category chip kept a warning outline
 *  its `missing` default no longer said). Noted here, and the cell is woken
 *  when the slot gets its owner or an author value (endPrelive). */
function notePrelive(self, name, live, stored) {
    if (live !== stored)
        (self.$prelive ??= new Set()).add(name);
}
/** The slot is no longer read live before ownership: an owner installed, or
 *  an author value set. A reader that took a live value the cell did not hold
 *  re-runs, and reads the slot as it now stands — a later landing that
 *  changes it wakes it again through the gate, as for any reader. */
function endPrelive(self, name) {
    if (self.$prelive === undefined || !self.$prelive.delete(name))
        return;
    const cell = slotCellOf(self, name);
    if (cell >= 0)
        touchCell(cell);
    else
        self.$cells?.[name]?.changed();
}
/** The rule's OWN apply: the table write without the displacement check. */
export function writeOwned(self, name, v) { write(self, name, v, true); }
/** Is the slot set directly or owned by a constraint — the rank-1 fallback's
 *  "unset" test (a declared default rule installs only on an unset slot). */
export function isSetOrOwned(self, name) { return provided(self, name); }
/** A runtime-side ADDITIVE write: land `current + delta` on a numeric slot —
 *  the animation additive core (animation.md §4.2, LaszloAnimation.lzs:444–448:
 *  `target.setAttribute(attr, targ[attr] + (value − currentValue))`). Two
 *  animators writing deltas to one slot therefore COMPOSE instead of clobbering:
 *  each reads the live value (others' contributions already folded in) and adds
 *  its own increment. A zero delta is a no-op (nothing to store, push, or wake —
 *  the same cascade-stopping the equality gate gives an absolute re-write). */
export function addBound(self, name, delta) {
    if (delta === 0)
        return;
    displaceDeclDefault(self, name);
    const cur = self[name];
    write(self, name, (typeof cur === "number" ? cur : 0) + delta);
}
/** Was this slot ever author-set (a literal, or a direct assignment)?
 *  The R4 replacement for R3's 0-as-unset: auto-size asks this, so an
 *  explicit `width=0` now means zero, not "measure me". */
export function isSet(self, name) {
    return self.$set?.has(name) ?? false;
}
/** The kernel cell ids of every slot of `self`'s a rule could have read: its
 *  NUMERIC BLOCK (x, y, width, height, visible, scale… — the table slots,
 *  allocated as one contiguous run) plus the JS cells of the rest, which exist
 *  only once something tracked a read (pay-per-use; an unobserved one owns
 *  none). The one way to ask "does that constraint read anything of THIS
 *  object's?" without a reverse index: collect these, hand them to
 *  `Constraint.readsAny`. Used by a layout to tell a parent extent that
 *  measures its own laid children from one that does not (layout.ts
 *  `viewExtent`).
 *
 *  Until 2026-09-21 this returned the JS cells alone — a rule the kernel arc
 *  made hollow, since a child's geometry has no JS cell any more: an owner
 *  like `{ this.contentWidth + 32 }` reads the children through the table,
 *  and the answer was always "no", masked at boot by the `!isSet` window. */
export function cellIdsOf(self) {
    const c = self;
    const ids = [];
    const base = c.$base;
    if (base !== undefined && base >= 0) {
        const L = tableFor(LAYOUT, c.constructor);
        if (L !== null)
            for (let slot = 0; slot < L.count; slot++)
                ids.push(base + slot);
    }
    const cells = c.$cells;
    if (cells !== undefined)
        for (const cell of Object.values(cells))
            if (cell.id >= 0)
                ids.push(cell.id);
    return ids;
}
/** The slot's class-level default — what a `:path` binding falls back to
 *  when the path is unresolved (the doc's rule, language §9). */
export function defaultOf(self, name) {
    return tableFor(DEFAULTS, self.constructor)?.[name];
}
/** Is `name` an attribute of this object (a slot its class defines or a
 *  program declares) — as against a child, a method, or a plain property? */
export function hasSlot(self, name) {
    const t = tableFor(DEFAULTS, self.constructor);
    if (t !== null && name in t)
        return true;
    return declarationsOf(self)[name] !== undefined;
}
/** Retire every constraint that owns a slot on `self` — the teardown half a
 *  removed view needs (R8's replication is the first thing that removes):
 *  disposed constraints unlink from their Cells, so a later data or
 *  attribute change can never wake work for a dead view. */
export function disposeBindings(self) {
    const owners = self.$owners;
    if (owners === undefined)
        return;
    for (const name of Object.keys(owners)) {
        // a layout's claim belongs to the layout, which goes on arranging the
        // node's siblings: the node gives the claim back, it does not end it
        if (owners[name].arrangedBy !== null) {
            release(self, name, owners[name]);
            continue;
        }
        owners[name].dispose();
        delete owners[name];
    }
}
/** Drop a slot's owner record WITHOUT disposing (states.md §3: the last state
 *  override leaving a formerly-unowned slot has already retired its own driver
 *  and now reverts the slot to a plain stored value — the caller restores it). */
export function disown(self, name) {
    const owners = self.$owners;
    if (owners !== undefined)
        delete owners[name];
}
/** Return a retiring node's kernel cells (view.ts teardown): a freed cell
 *  drops its subscribers, so nothing can ever wake work for a dead view. */
export function freeCells(self) {
    const carrier = self;
    const cells = carrier.$cells;
    if (cells !== undefined)
        for (const name of Object.keys(cells))
            cells[name].free();
    // the cells a provision's readers track (provideCellFor) go too: kept beside
    // $cells but not freed with them, each held a kernel cell after its node was
    // gone (2026-11-01, found by a chat app's churn)
    const pc = carrier.$provideCells;
    if (pc !== undefined)
        for (const name of Object.keys(pc))
            pc[name].free();
    const base = carrier.$base;
    if (base !== undefined && base >= 0) {
        // a discarded view still ANSWERS its last values (a test, the Inspector,
        // a handler holding a reference): copy them out, then clear the block
        // and give it back for the next instance of any class
        // — only the values that DIFFER from the class defaults: `$attrs` sits on
        // the defaults, so a slot still at its default answers without a copy
        // (a row torn down under churn has most of its 40-odd slots untouched;
        // the full copy was 6.6% of a tracker filter change)
        const L = tableFor(LAYOUT, self.constructor);
        const defs = L.defaults;
        let attrs = carrier.$attrs;
        for (let slot = 0; slot < L.count; slot++) {
            const v = table[base + slot];
            if (v === defs[slot] && nulls[base + slot] === L.defaultNulls[slot])
                continue;
            const name = L.names[slot];
            if (carrier.$esc !== undefined && carrier.$esc.has(name))
                continue;
            if (attrs === undefined)
                attrs = carrier.$attrs = Object.create(tableFor(DEFAULTS, self.constructor));
            attrs[name] = slotValue(L, slot, base + slot);
        }
        kernel().clearCells(base, L.count);
        BLOCK_VIEW[blockIndexOf(base)] = null;
        giveBlock(base, L.count);
        carrier.$base = -1; // retired: reads fall through to $attrs from here on
    }
    else if (base === undefined) {
        // never allocated a block: retire it all the same, or a read after
        // teardown (a late handler, a tracked read in the same settle) allocates
        // a block for a dead node and lists it in BLOCK_VIEW for good — a
        // recycled row leaked its cells that way (2026-10-17)
        carrier.$base = -1;
    }
}
/** The cells view slot blocks hold: every live block's, or those of the views in
 *  the tree under `root` (a program's, memory.md; RuntimeMetrics). */
export function blockCellsOf(root) {
    let n = 0;
    for (let i = 0; i < BLOCK_VIEW.length; i++) {
        const v = BLOCK_VIEW[i];
        if (v !== null && (root === undefined || v.$root === root))
            n += BLOCK_LEN[i];
    }
    return n;
}
/** Every instance holding a slot block now (a report's walk: memory.md). */
export function eachBlockHolder(f) {
    for (const v of BLOCK_VIEW)
        if (v !== null)
            f(v);
}
/** The cells the pool keeps free for reuse (held from the kernel, used by nothing). */
export function pooledBlockCells() { return freeTotal; }
/** The views under a discarded program's `root` that still hold a slot block:
 *  each is retired as its teardown would have (freeCells). Returns how many
 *  there were, which a correct teardown makes zero. */
export function sweepBlocksUnder(root) {
    const left = [];
    for (const v of BLOCK_VIEW)
        if (v !== null && v.$root === root)
            left.push(v);
    for (const v of left)
        freeCells(v);
    return left.length;
}
/** The constraint (if any) that owns this slot's value. */
export function ownerOf(self, name) {
    return self.$owners?.[name] ?? null;
}
const DECLARED = new WeakMap();
/** Record a class's author declarations (instantiate.ts makeClass). */
export function recordDeclarations(ctor, table) {
    DECLARED.set(ctor, table);
}
/** The declared defaults that stand as rules on an instance of this class —
 *  its own and its user superclasses' (declarationsOf), computed once per class. */
const DEF_RULE_LISTS = new WeakMap();
export function declaredRules(self) {
    let l = DEF_RULE_LISTS.get(self.constructor);
    if (l === undefined) {
        l = Object.entries(declarationsOf(self)).filter(([, r]) => r.rule === true && r.source !== null);
        DEF_RULE_LISTS.set(self.constructor, l);
    }
    return l;
}
/** Is `self.name` a declared slot, nothing set or owned, whose `{ }` default
 *  is evaluated at each read (no standing rule: schema-typed or readonly)? */
export function defaultIsLive(self, name) {
    for (let c = self.constructor; c != null; c = Object.getPrototypeOf(c)) {
        const r = DECLARED.get(c)?.[name];
        if (r !== undefined)
            return r.source !== null && r.rule !== true && !provided(self, name);
    }
    return false;
}
/** Every author-declared slot visible on this instance — the class's own and
 *  its user superclasses', merged up the prototype chain (runtime base
 *  classes never register, so View's built-ins stay out of the answer). */
export function declarationsOf(self) {
    const out = {};
    for (let c = self.constructor; c != null; c = Object.getPrototypeOf(c)) {
        const t = DECLARED.get(c);
        if (t !== undefined)
            for (const k of Object.keys(t))
                if (!(k in out))
                    out[k] = t[k];
    }
    return out;
}
/** Tooling reads (inspect.ts): the node's OWN attribute values (writes and
 *  bound results — `$attrs`, the instance overlay over the class defaults),
 *  and the slot names currently owned by constraints. Snapshots, not live. */
export function ownValues(self) {
    const own = self.$attrs;
    const out = {};
    if (own !== undefined)
        for (const k of Object.keys(own))
            out[k] = own[k];
    const base = self.$base;
    if (base !== undefined && base >= 0) {
        const L = tableFor(LAYOUT, self.constructor);
        const esc = self.$esc;
        for (let slot = 0; slot < L.count; slot++) {
            const name = L.names[slot];
            if (esc !== undefined && esc.has(name))
                continue;
            out[name] = slotValue(L, slot, base + slot);
        }
    }
    return out;
}
export function ownedSlots(self) {
    const owners = self.$owners;
    return owners !== undefined ? Object.keys(owners) : [];
}
// ── The divergence bit (materialization.md §2, B5) ─────────────────────────
//
// "The runtime owns the cells, so it can KNOW which instances have diverged."
// A replicated instance's subtree is ARMED once construction completes
// (bindings evaluated, init fired — construct-phase literal writes never
// count); from then on, any direct author/handler write through the public
// setter marks the node DIVERGED. The windowed reconciler retains diverged
// instances (keep-alive, the D5 ruling) and freely discards clean ones —
// the retained set is exactly the set for which reconstruction would be
// observable. Both sets are WeakSets: pay-per-use, collected with the nodes.
const ARMED = new WeakSet();
const DIVERGED = new WeakSet();
// A RUNTIME write: an animator driving the slot it declares. It uses plain
// assignment on purpose (§5: assignment wins, so an animator displaces any
// derive that would otherwise overwrite its rest value) — but it is NOT an
// author's touch. The value is derived from a declared animator and its
// declared target, so a reconstruction reproduces it exactly; the divergence
// bit must not see it, or every row holding a spring becomes permanently
// "touched" and the windowed reconciler stops recycling it.
let RUNTIME_WRITE = 0;
/** Run `f` with its direct writes exempt from the divergence bit. */
export function asRuntimeWrite(f) {
    RUNTIME_WRITE++;
    try {
        return f();
    }
    finally {
        RUNTIME_WRITE--;
    }
}
/** Arm divergence tracking on one node (the replicator walks the instance
 *  subtree after finish). */
export function armDivergence(self) {
    ARMED.add(self);
}
/** Has this node received a direct write since it was armed? */
export function nodeDiverged(self) {
    return DIVERGED.has(self);
}
// Percent bindings, marked: a percent resolves against the PARENT's extent
// (bind.ts), so a parent deriving its own extent from its children must not
// count a child's percent-bound slot — it would be reading its own output
// (auto-extent's ruled cycle guard, view.ts). Ownership metadata, so it lives
// with own/ownerOf; a WeakSet keeps it pay-per-use.
const PERCENTS = new WeakSet();
/** Record that `c` is a percent binding (called by bindPercent). */
export function markPercent(c) {
    PERCENTS.add(c);
    c.percent = true; // the kernel's auto-extent reads the flag off the owning rule
}
/** Mark or unmark a size as taken from the parent's, after the rule exists —
 *  for a size that reads the parent's size in only some branches (bind.ts).
 *  Answers whether the mark changed. */
export function setPercentMark(c, on) {
    if (c.percent === on)
        return false;
    if (on)
        PERCENTS.add(c);
    else
        PERCENTS.delete(c);
    c.percent = on;
    if (c.id >= 0)
        kernel().setPercent(c.id, on);
    return true;
}
/** Is `self.name` owned by a percent binding — a slot whose value resolves
 *  against the parent's extent on that axis? */
export function percentOwned(self, name) {
    const owner = self.$owners?.[name];
    return owner !== undefined && PERCENTS.has(owner);
}
/** Record `c` as the owner of `self.name`. One declarative owner per slot:
 *  a second binding is a defect upstream (check flags duplicate attributes),
 *  so it fails loudly here rather than silently stacking. The one exception
 *  mirrors the write path above: a *yielding* runtime derive (auto-extent,
 *  auto-size) yields to an author binding exactly as it yields to an author
 *  write — reached when replication attaches an instance (installing
 *  auto-extent) before its bindings finish. */
export function own(self, name, c) {
    c.owner ??= self;
    const owners = (self.$owners ??= Object.create(null));
    const prior = owners[name];
    if (prior !== undefined && prior.yielding) {
        // A yielding owner yields to ANY newcomer — an author binding as before,
        // and since B5 also a newer runtime derive (the windowed block's extent
        // derive displaces auto-extent exactly as an author write would).
        // A DECLARED default's rule leaves the slot at the default's CURRENT
        // value (evaluated live, through every pending input — what the newcomer
        // read off the live fallback before): a rule displaced mid-flight, its
        // recompute still queued, must not park the slot on a stale number.
        if (prior.declDefault)
            refreshDeclDefault(self, name);
        prior.dispose();
        delete owners[name];
    }
    else if (prior !== undefined && c.yielding && prior.arrangedBy !== null) {
        // A yielding NEWCOMER over a layout's claim — a class's own default place
        // (instantiate.ts CLASS_DEFAULT_GEOMETRY) finishing after its parent's
        // layout already placed the slot. The layout keeps it; the default never
        // stands, exactly as it would have been displaced had it come first.
        c.dispose();
        return;
    }
    else if (prior !== undefined && prior.fillsContent && !c.yielding) {
        // A stretch fills only a size left to the content: a child that states its
        // size keeps it, whether it stated it before the layout installed or after
        prior.dispose();
        delete owners[name];
    }
    else if (prior !== undefined) {
        throw new DeclareError(prior.arrangedBy !== null
            // The INCOMING constraint is the author's (bind.ts records the source text
            // and position on it before installing), so its `sourcePos` is the line
            // that wrote the losing value — which is the line an author needs.
            ? layoutConflictMessage(declareName(self), name, prior.arrangedBy, null, c.sourcePos, false, self)
            : `${declareName(self)}.${name} is already bound (by ${prior.label})${at(c.sourcePos)}`);
    }
    owners[name] = c;
    // the kernel learns the owner too: its pull runs a queued owner for a
    // reader's first value, and one-owner holds on both sides of the seam
    const cell = slotCellOf(self, name);
    if (cell >= 0)
        c.ownCell(cell);
    else {
        const jc = self.$cells?.[name];
        if (jc !== undefined && jc.id >= 0)
            c.writesCell(jc.id);
    }
    endPrelive(self, name);
}
function refreshDeclDefault(self, name) {
    const t = tableFor(DEF_RULES, self.constructor)?.[name];
    if (t === undefined)
        return;
    let v;
    try {
        v = untracked(() => evalDefault(self, name, t.fn, t.outer));
    }
    catch {
        return;
    } // not evaluable yet: the stored value stands
    write(self, name, v);
}
/** Release `c`'s ownership of `self.name` — the uninstall half of `own`,
 *  for owners that retire as a unit (a layout strategy detaching). Guarded on
 *  identity so a stale detach can never evict a newer owner. */
export function release(self, name, c) {
    const owners = self.$owners;
    if (owners !== undefined && owners[name] === c) {
        delete owners[name];
        c.releaseCell(slotCellOf(self, name));
    }
}
/** Install a runtime-supplied, *yielding* derive (Text auto-size, View
 *  auto-extent, and any future runtime-computed slot): the same Constraint
 *  machinery authors get, flagged so a direct author write displaces it
 *  instead of erroring. Returns the constraint so an installer that must
 *  re-run it on a non-tracked fact (auto-extent on tree mutation — `children`
 *  is not a reactive collection) can hold it. */
export function bindDerived(self, name, compute) {
    const c = new Constraint(`${declareName(self)}.${name} (runtime derive)`, compute, (v) => write(self, name, v), 0, true);
    own(self, name, c);
    const land = kernelLanding(self, name);
    if (land !== null)
        c.landInKernel(land);
    c.run();
    return c;
}
//# sourceMappingURL=attributes.js.map