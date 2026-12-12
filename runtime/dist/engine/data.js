// engine/data — which record each instance shows, and its `:field` reads.
//
// A row shows the record its list gave it; an instance with its own `datapath` shows what that
// names; every other instance shows its nearest ancestor's. A `:field` read (`this.$data([…])`,
// the compiler's form of `:title`) walks from the record an instance shows, each step a tracked
// read of that key (data.ts readKey), so a body re-runs exactly when a field it read changes.
//
//   RECORD[h]   the record `h` shows itself (undefined: its ancestor's)
//   REC_CELL[h] the cell its readers subscribe to, so a new record (a reused row, a datapath's new
//               answer) re-runs them; made on the first tracked read
import { readKey, unwrapValue, trackedView, toCursor } from "../data.js";
import { sliceIndices } from "../select.js";
import { kernel, trackCell, touchCell, isTracking, untracked } from "../reactive.js";
import { tmplOf, parentOf, ownCell, disownCell, cellHandle } from "./store.js";
const RECORD = [];
const REC_CELL = [];
/** `h` shows `record` (a row's, or its datapath's answer); undefined hands it back to its ancestor. */
export function showRecord(h, record) {
    if (RECORD[h] === record)
        return;
    RECORD[h] = record;
    const c = REC_CELL[h];
    if (c !== undefined && c >= 0)
        touchCell(c);
}
/** Is `cell` the one a view's readers of the record it shows track (the tools name it `datapath`)? It
 *  carries no attribute name of its own: a row's plans read it as the row's record, not an attribute. */
export function isRecordCell(cell) { const h = cellHandle(cell); return h >= 0 && REC_CELL[h] === cell; }
/** The record `h` shows ITSELF — a row's, or its own datapath's answer (tracked) — or null: it shows
 *  its ancestor's (the script-facing `datapath`: "does this view stand on a record of its own?"). */
export function ownRecord(h) {
    const r = RECORD[h];
    if (r === undefined)
        return null;
    if (isTracking()) {
        let c = REC_CELL[h];
        if (c === undefined || c < 0)
            REC_CELL[h] = c = ownCell(kernel().addCell(0, false), h);
        trackCell(c);
    }
    return r;
}
/** The record `h` shows: its own, or its nearest ancestor's (tracked: the one that answers). */
/** The view whose datapath body is running (its `:` reads start at its parent), or -1. */
let ANCHORING = -1;
export function anchoring(h, fn) {
    const was = ANCHORING;
    ANCHORING = h;
    try {
        return fn();
    }
    finally {
        ANCHORING = was;
    }
}
export function recordOf(h) {
    // (a view working out its own datapath reads from the cursor it inherits — its parent's — not the
    // record it shows: `datapath = { :detail }` names a field of the record above it, every run)
    for (let x = h === ANCHORING ? parentOf[h] : h; x >= 0; x = parentOf[x]) {
        if (RECORD[x] === undefined) {
            // (a view whose datapath has no answer yet: a reader walking past it hears the one it gets)
            if (tmplOf[x]?.datapath != null && isTracking()) {
                let c = REC_CELL[x];
                if (c === undefined || c < 0)
                    REC_CELL[x] = c = ownCell(kernel().addCell(0, false), x);
                trackCell(c);
            }
            continue;
        }
        if (isTracking()) {
            let c = REC_CELL[x];
            if (c === undefined || c < 0)
                REC_CELL[x] = c = ownCell(kernel().addCell(0, false), x);
            trackCell(c);
        }
        return RECORD[x];
    }
    return undefined;
}
/** `:a.b` from `h`'s record, tracked step by step; undefined where the path runs out. A record or a
 *  list it answers is its tracked view: a body reading its fields further (`app.passes(:@)`) is
 *  subscribed to each, as main's `$data` is. */
export function readDataRaw(h, path) {
    // (main's deepest-slot rule, data.ts Dataset.read: only the last slot the walk reaches is
    // tracked — a write deeper or beside it wakes nothing here, and a container replaced on the way
    // wakes every reader inside the old one)
    let v = recordOf(h), at = null, key = "";
    for (const k of path) {
        if (v === null || typeof v !== "object") {
            v = undefined;
            break;
        }
        at = v;
        key = k;
        v = unwrapValue(v)[k];
    }
    if (at !== null)
        readKey(at, key);
    return v;
}
/** A `:path` with selectors (a compiled PLAN: names, `{ i }` an index counted from the end when
 *  negative, `{ s }` a slice, `{ w }` every member; a computed key arrives as its value; `@` first
 *  is the record itself), read from `h`'s record, each step tracked. A plan that selects many (a
 *  slice, a wildcard) answers the list of what it selected — `[]` when nothing matches; a singular
 *  one, the value or undefined. */
export function readPlanRaw(h, plan) {
    let nodes = [recordOf(h)];
    let many = false;
    for (let k = plan[0] === "@" ? 1 : 0; k < plan.length; k++) {
        const seg = plan[k], out = [];
        for (const n of nodes) {
            if (n === null || typeof n !== "object")
                continue;
            if (typeof seg === "string" || typeof seg === "number") {
                const v = readKey(n, String(seg));
                if (v !== undefined)
                    out.push(v);
                continue;
            }
            const s = seg;
            const len = Array.isArray(unwrapped(n)) ? readKey(n, "length") : -1;
            if (s.i !== undefined) {
                const i = s.i < 0 ? len + s.i : s.i;
                if (len >= 0 && i >= 0 && i < len)
                    out.push(readKey(n, String(i)));
            }
            else if (s.s !== undefined) {
                many = true;
                if (len >= 0)
                    for (const i of sliceIndices(len, s.s))
                        out.push(readKey(n, String(i)));
            }
            else if (s.w !== undefined) {
                many = true;
                if (len >= 0)
                    for (let i = 0; i < len; i++)
                        out.push(readKey(n, String(i)));
                else
                    for (const key of Object.keys(unwrapped(n)))
                        out.push(readKey(n, key));
            }
        }
        nodes = out;
    }
    return many ? nodes : nodes[0];
}
const unwrapped = (v) => unwrapValue(v);
// ── a row's place in its dataset ────────────────────────────────────────────────────────────
//
// A row's script-facing `datapath` is a cursor: its dataset and the path to its record there. A row
// knows its record and its index, and its list knows the array it read its records from — so the
// cursor is the array's cursor and the index (main's replication: `data.$cursorAt(path)`), never a
// search of the dataset for the record by identity (data.ts toCursor's healing walk, which on a long
// list made every row's read a walk of every record).
/** The record arrays each list owner read its rows from (a view may hold more than one list). */
const LIST_ARRAYS = [];
/** `owner`'s list read `arr`, at `segs` below the record it shows (null: a path with selectors). */
export function noteListArray(owner, arr, segs) {
    const l = (LIST_ARRAYS[owner] ??= []);
    const at = l.findIndex((x) => x.arr === arr);
    if (at >= 0) {
        l[at].segs = segs;
        return;
    }
    l.push({ arr, segs });
    if (l.length > 4)
        l.shift();
}
/** Row `row`'s cursor from its list's array (`rec` at `index` there), or undefined: not found there. */
export function rowCursor(row, rec, index) {
    const arrs = LIST_ARRAYS[parentOf[row]];
    if (arrs === undefined || index < 0)
        return undefined;
    const raw = unwrapValue(rec), owner = parentOf[row];
    for (const { arr, segs } of arrs) {
        if (unwrapValue(arr[index]) !== raw)
            continue;
        // the cursor its list stands on, as main's replication has it: the record the owner shows (its
        // own, or its nearest ancestor's — a dataset's value, its place known) and the list's path
        if (segs !== null) {
            let x = owner;
            while (x >= 0 && RECORD[x] === undefined)
                x = parentOf[x];
            if (x >= 0) {
                let up = null;
                try {
                    up = untracked(() => toCursor(RECORD[x], "datapath"));
                }
                catch { /* none */ }
                if (up !== null)
                    return up.data.$cursorAt([...up.path, ...segs, String(index)]);
            }
        }
        // …else the array's own place
        let at;
        try {
            at = untracked(() => toCursor(arr, "datapath"));
        }
        catch {
            continue;
        }
        if (at === null)
            continue;
        return at.data.$cursorAt([...at.path, String(index)]);
    }
    return undefined;
}
/** Forget what `h` shows (its discard). */
export function forgetRecord(h) {
    RECORD[h] = undefined;
    LIST_ARRAYS[h] = undefined;
    const c = REC_CELL[h];
    if (c !== undefined && c >= 0) {
        disownCell(c);
        kernel().freeCell(c);
        REC_CELL[h] = -1;
    }
}
/** `:a.b` as a program reads it (a rule, a body): a record or a list it answers is its TRACKED
 *  VIEW — a body reading its fields further (`app.passes(:@)`) is subscribed to each, as main's
 *  `$data` is. (The runtime's own reads — a list's records, a datapath's record — take the raw
 *  values: readDataRaw, readPlanRaw.) */
/** A field as a body reads it: tracked, a view of the record (its reads wake what read them);
 *  untracked — a handler's — the record itself, as main's handlers get the raw tree (one object
 *  whichever way it was reached: a row's `:@` is the dataset's own record). */
/** Methods running now (a method answers raw records — main's rule: untracked readers, handlers
 *  and methods, get the raw tree; what they read is still heard by the rule that called them). A
 *  rule run inside a method counts from zero again (rules.ts). */
export let METHOD_DEPTH = 0;
export function inMethod(f) { METHOD_DEPTH++; try {
    return f();
}
finally {
    METHOD_DEPTH--;
} }
/** (the same, without a closure: a method call is a hot path) */
export function enterMethod() { METHOD_DEPTH++; }
export function leaveMethod() { METHOD_DEPTH--; }
export function outsideMethods(f) { const was = METHOD_DEPTH; METHOD_DEPTH = 0; try {
    return f();
}
finally {
    METHOD_DEPTH = was;
} }
const viewed = (v) => (isTracking() && METHOD_DEPTH === 0 ? trackedView(v) : unwrapValue(v));
export function readData(h, path) { return viewed(readDataRaw(h, path)); }
/** `:a.b = v` in a handler (the compiler's `this.$cell([...]).value = v`, as main's view.ts cursor
 *  write): the field of the record `h` stands on, written in its dataset where the record is now.
 *  A record no longer in its dataset (its row's record has left) writes nowhere. */
export function writeData(h, path, v) {
    const rec = untracked(() => recordOf(h));
    if (rec === null || typeof rec !== "object")
        return;
    let at;
    try {
        at = untracked(() => toCursor(rec, "a write to a record's field"));
    }
    catch {
        return;
    }
    if (at === null)
        return;
    at.data.set([...at.path, ...path], v);
}
export function readPlan(h, plan) { return viewed(readPlanRaw(h, plan)); }
//# sourceMappingURL=data.js.map