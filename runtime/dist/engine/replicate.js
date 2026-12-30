// engine/replicate — a list's rows: one instance per record, kept in step with the records.
//
// A replicated child (`Row [ datapath = :items[] ]`, template.ts ChildSpec.rows) becomes a rule of
// its parent's (rules.ts addInternalRule) that reads the list and RECONCILES the rows against it:
//
//   - a record that had a row keeps it (by `identityKey`'s field, else its own scalar `id`, else
//     the record itself; main's structural match on a miss is a step to come);
//   - a record that had none gets a new one, built from the row template;
//   - a row whose record is gone is discarded;
//   - the rows take the records' order.
//
// A row shows its record (data.ts showRecord), so its `:field` bodies read it; a row kept for a
// record that is a new object with the same key is shown the new object.
//
// A VIEW'S CHILDREN are slots in its template's order: a plain child is one handle, a list is its
// current rows. `kids[h]` is rebuilt from the slots after a reconcile, and the host told the new
// order; rows made after the view is shown are realized at the settle's close.
//
//   SLOTS[h]    per child spec of h's template: the child's handle, or the list's rows (only a view
//               with a list among its children has slots: any other's `kids` never change)
import { afterSettle, kernel, trackCell, touchCell, isTracking, runEngineRule } from "../reactive.js";
import { kids, alive, tmplOf, parentOf, ownKids, ownCell, disownCell, onForget, forgetIn, forgetAt, paintsElsewhere, ON_TOP, RAISED, inFront, liftsIn } from "./store.js";
import { geometryMoved } from "../interaction.js";
import { objectOf, objectOrNull } from "./objects.js";
import { readKey } from "../data.js";
import { addInternalRule, nameRule, noteLateRow, firstRun } from "./rules.js";
import { readDataRaw, readPlanRaw, showRecord, recordOf, noteListArray } from "./data.js";
import { build, discard, realize, nameBuilt } from "./build.js";
import { RD, whenShown } from "./host.js";
import { kidsChanged } from "./extent.js";
import { startWindow } from "./window.js";
import { layoutKidsChanged } from "./layout.js";
import { unwrapValue, dataLanding } from "../data.js";
import { shouldHold, beginExit, cancelExit, isExiting, quietArrival } from "./exit.js";
const SLOTS = [];
/** `h`'s child slot `i` holds this plain child. */
/** What `h`'s child spec `i` built: its handle, a list's rows, or undefined. */
export function childSlot(h, i) { return SLOTS[h]?.[i]; }
export function setChildSlot(h, i, child) { if (hasList(tmplOf[h]))
    (SLOTS[h] ??= [])[i] = child; }
/** A State of `h`'s built (or took down) the children of its slot `i`: `h`'s children follow. */
export function fillStateSlot(h, i, made) {
    SLOTS[h][i] = made;
    rebuildKids(h);
    kidsChanged(h);
    layoutKidsChanged(h);
    if (RD !== null && RD.has(h))
        afterSettle(() => showRows(h, made));
}
/** `h` waited to be built (build.ts buildWaiting) and was: its children, from its slots, and what
 *  follows them (its reach, its layout). Its surface is being made: they are shown with it. */
export function fillWaited(h) {
    if (SLOTS[h] !== undefined)
        rebuildKids(h);
    kidsChanged(h);
    layoutKidsChanged(h);
}
const HAS_LIST = new WeakMap();
function hasList(t) {
    let v = HAS_LIST.get(t);
    if (v === undefined)
        HAS_LIST.set(t, (v = t.children.some((c) => c.rows !== undefined || c.stateSlot !== undefined || c.oneOf !== undefined)));
    return v;
}
export function listParts(h, spec, classroot) {
    const rows = spec.rows;
    const path = rows.path.split(".");
    const keyPath = rows.keyPath === null ? null : rows.keyPath.split(".");
    // a record's identity (main's replicate.ts idOf): `identityKey`'s field, else its own scalar
    // `id`, else the record itself
    // `this` a stand-in on the record: what a body reads is the record's (`:kind`)
    const standOn = (rec) => Object.create(objectOf(h), { $data: { value: (p) => {
                let v = rec;
                for (const k of typeof p === "string" ? p.split(".") : p)
                    v = v !== null && typeof v === "object" ? readKey(v, k) : undefined;
                return v ?? null;
            } } });
    const scope = spec.outer ? classroot : h;
    const keyFn = rows.keyFn;
    const keyOf = (rec) => {
        if (keyFn !== undefined)
            return keyFn.call(standOn(rec), objectOf(h), objectOrNull(scope));
        if (keyPath !== null) {
            let v = rec;
            for (const k of keyPath)
                v = v !== null && typeof v === "object" ? v[k] : undefined;
            return v;
        }
        if (rec !== null && typeof rec === "object" && !Array.isArray(rec) && Object.hasOwn(rec, "id")) {
            const v = rec.id;
            if (v !== null && v !== undefined && typeof v !== "object")
                return v;
        }
        return rec;
    };
    // the template each record is built from: its class's, where `classFor` names one
    const cf = rows.classFor;
    const templateOf = cf === undefined || rows.variant === undefined ? () => spec.t : (rec) => {
        // (its `parent` is the row's: the view the list is in)
        const got = cf.call(standOn(rec), objectOf(h), objectOrNull(scope));
        const name = typeof got === "function" ? got.name : got;
        return typeof name === "string" && name !== "" ? rows.variant(name) : spec.t;
    };
    // A path that ENDS in a name after a selector (`:columns[*].items[]`) names one list per record
    // selected: `[]` replicates their records, across all of them in order (main's replicate.ts). One
    // that ends in a selector (`:rows[2:8][]`) names the records themselves.
    const plan = rows.plan;
    const spreads = plan !== undefined && typeof plan[plan.length - 1] === "string" && plan.some((g) => g !== null && typeof g === "object");
    const records = () => {
        const list = plan !== undefined ? readPlanRaw(h, plan) : readDataRaw(h, path);
        if (!Array.isArray(list))
            return [];
        // (its rows' places in their dataset are this array's and their index: engine/data.ts rowCursor)
        if (!spreads)
            noteListArray(h, list, plan !== undefined ? null : path);
        // (its order, read: a record inserted, removed or moved in the array itself wakes the list — the
        // array may be another dataset's, a derived one's contents taken whole)
        readKey(list, "length");
        return spreads ? list.flatMap((l) => Array.isArray(l) ? l : []) : list;
    };
    return { scope, records, keyOf, templateOf };
}
/** A record's content, as text (key order counts; null where JSON cannot say it: the row is built). */
function contentKey(v) {
    try {
        return JSON.stringify(unwrapValue(v));
    }
    catch {
        return null;
    }
}
/** The list slots of each view that have run (a later run builds its rows late). */
const RAN = [];
forgetAt(RAN);
/** The record a row shows. */
export const recordOfRow = (r) => recordOf(r);
/** A list's rule, as main names it: `View's replication (:rows[])`. */
export const replicationName = (h, spec) => `${tmplOf[h]?.cls.name ?? "View"}'s replication (:${spec.rows.path}[])`;
export function startRows(h, i, spec, classroot) {
    (SLOTS[h] ??= [])[i] = [];
    if (spec.oneOf !== undefined) {
        startOne(h, i, spec, classroot);
        return;
    }
    // a list that windows (`virtualize`): only the rows near the viewport (window.ts) — or, where it
    // cannot window, every row, as here
    if (spec.rows.virtualize !== false) {
        startWindow(h, i, spec, classroot);
        return;
    }
    const parts = listParts(h, spec, classroot);
    const id = addInternalRule(h, () => fullRows(h, i, spec, parts), false);
    nameRule(id, () => replicationName(h, spec));
    runEngineRule(id);
}
/** ONE CHILD OF A CLASS A VALUE NAMES (`body: PanelBody [ classFor = { parent.bodyClass } ]`): a rule
 *  on its parent reads the class, and builds the child as it, again whenever the answer changes —
 *  the old one discarded, its name moved to the new one. The answer is read with `this` and `parent`
 *  the parent (the child is what it decides), `classroot` the scope it was written in; an empty
 *  answer, or the class on its line, is that class. */
/** The template a `classFor` child is built from: the class its value names (a class, or its
 *  name), else the child's own. One answer for a child of a view and of a State (state.ts). */
export function oneTemplate(spec, view, scope) {
    const one = spec.oneOf;
    const got = one.classFor.call(objectOf(view), objectOf(view), objectOrNull(scope));
    const name = typeof got === "function" ? got.name : got;
    return typeof name === "string" && name !== "" ? one.variant(name) : spec.t;
}
function startOne(h, i, spec, classroot) {
    const scope = spec.outer ? classroot : h;
    const id = addInternalRule(h, () => {
        const t = oneTemplate(spec, h, scope);
        // (its slot holds it last, after any of another class whose going a motion carries: exit.ts)
        const was = SLOTS[h][i], now = was[was.length - 1];
        if (now !== undefined && tmplOf[now] === t && !isExiting(now))
            return;
        const back = was.find((r) => isExiting(r) && tmplOf[r] === t);
        const going = was.filter((r) => r !== back && !isExiting(r) && tmplOf[r]?.cls.family === "view" && shouldHold(r));
        const stay = was.filter((r) => r !== back && (isExiting(r) || going.includes(r)));
        for (const r of was)
            if (r !== back && !stay.includes(r))
                discard(r, false);
        if (back !== undefined)
            cancelExit(back);
        const k = back ?? build(t, h, scope);
        SLOTS[h][i] = [...stay, k];
        for (const r of going)
            beginExit(r, () => {
                if (alive(h)) {
                    SLOTS[h][i] = SLOTS[h][i].filter((x) => x !== r);
                    rebuildKids(h);
                    kidsChanged(h);
                    layoutKidsChanged(h);
                }
                discard(r, false);
            });
        if (spec.name !== null)
            nameBuilt(h, scope, spec.name, k);
        rebuildKids(h);
        kidsChanged(h);
        layoutKidsChanged(h);
        if (RD !== null && RD.has(h))
            afterSettle(() => showRows(h, [k]));
    }, false);
    nameRule(id, () => `${tmplOf[h]?.cls.name ?? "View"}'s ${spec.name ?? "child"} (classFor)`);
    firstRun(id);
}
/** THE FULL LIST: a row for every record, kept by its key (and class) across changes. `inited`
 *  (a list that windows at other times): the records whose membership has heard `onInit` — a row
 *  built for one of them hears none. */
/** The rows of each list going, held by their motions (engine/exit.ts): by row, its slot, key and
 *  class, so a record put back takes its row back. And the lists that have had rows. */
const LEAVING = [];
const POPULATED = [];
forgetAt(LEAVING, POPULATED);
export function fullRows(h, i, spec, parts, inited) {
    const records = parts.records();
    const leaving = LEAVING[h];
    // the list's first rows from loaded data are simply there; first rows the program writes enter
    const quiet = !(POPULATED[h]?.has(i) ?? false) && dataLanding();
    // (its first run builds as the program boots; a later one builds late: a row's throw is its own)
    const late = (RAN[h] ??= new Set()).has(i);
    RAN[h].add(i);
    const { scope, keyOf, templateOf } = parts;
    const was = SLOTS[h][i];
    // rows by key, each taken once (a key repeated in the list gets a row per occurrence)
    const byKey = new Map();
    for (const r of was) {
        if (leaving?.has(r))
            continue;
        const k = keyOf(recordOf(r));
        const l = byKey.get(k);
        if (l === undefined)
            byKey.set(k, [r]);
        else
            l.push(r);
    }
    const next = [];
    const made = [];
    // THE STRUCTURAL FALLBACK (main's, materialization.md §4): on a list with no `identityKey`, a
    // record that matches no row by identity — a derived list making fresh objects each time — takes
    // an unclaimed row whose record has the same content, so an unchanged row survives a recompute.
    // Built on the first miss, over the rows still unclaimed.
    let byContent = null;
    const contentMatch = (rec, t) => {
        // (no rows left to claim — a list built from nothing — has nothing to match)
        if (was.length === 0 || spec.rows.keyPath !== null || rec === null || typeof rec !== "object")
            return undefined;
        if (byContent === null) {
            byContent = new Map();
            for (const l of byKey.values())
                for (const r of l) {
                    const k = contentKey(recordOf(r));
                    if (k === null)
                        continue;
                    const q = byContent.get(k);
                    if (q === undefined)
                        byContent.set(k, [r]);
                    else
                        q.push(r);
                }
        }
        const k = contentKey(rec), q = k === null ? undefined : byContent.get(k);
        const at = q === undefined ? -1 : q.findIndex((r) => tmplOf[r] === t && byKey.get(keyOf(recordOf(r)))?.includes(r));
        if (at < 0)
            return undefined;
        const r = q.splice(at, 1)[0];
        const l = byKey.get(keyOf(recordOf(r)));
        l.splice(l.indexOf(r), 1);
        return r;
    };
    for (const rec of records) {
        const t = templateOf(rec);
        // a row of its key, of its class (a record whose class changed is built again as the new one)
        const same = byKey.get(keyOf(rec));
        const at = same === undefined ? -1 : same.findIndex((r) => tmplOf[r] === t);
        const kept = at < 0 ? contentMatch(rec, t) : same.splice(at, 1)[0];
        if (kept !== undefined) {
            showRecord(kept, rec);
            next.push(kept);
            continue;
        }
        // a going row whose record came back turns round, the same row
        const k = keyOf(rec);
        let back = -1;
        if (leaving !== undefined)
            for (const [r, L] of leaving)
                if (L.i === i && L.key === k && L.t === t) {
                    back = r;
                    break;
                }
        if (back >= 0) {
            leaving.delete(back);
            cancelExit(back);
            showRecord(back, rec);
            next.push(back);
            continue;
        }
        // (its record and its place in the list, before its rules first run)
        const silent = inited !== undefined && inited.has(k);
        const row = build(t, h, scope, (r) => { if (quiet)
            quietArrival(r); showRecord(r, rec); ROW_INDEX[r] = next.length; if (late)
            noteLateRow(r); }, silent);
        inited?.add(k);
        next.push(row);
        made.push(row);
    }
    // a row whose going a motion carries stays, in its place, until it has gone (engine/exit.ts)
    for (const left of byKey.values())
        for (const r of left) {
            if (tmplOf[r]?.cls.family !== "view" || !shouldHold(r)) {
                discard(r, false);
                continue;
            }
            (LEAVING[h] ??= new Map()).set(r, { i, key: keyOf(recordOf(r)), t: tmplOf[r] });
            beginExit(r, () => rowGone(h, i, r));
        }
    for (let j = 0; j < next.length; j++)
        setRowIndex(next[j], j);
    if (next.length > 0)
        (POPULATED[h] ??= new Set()).add(i);
    // each going row just after the row it followed before (first, if none it followed stays)
    const going = LEAVING[h];
    if (going !== undefined && going.size > 0) {
        const placed = new Set(next);
        let lastKept = -1;
        const after = new Map();
        for (const r of was.concat([...going.keys()].filter((x) => going.get(x).i === i && !was.includes(x)))) {
            if (placed.has(r)) {
                lastKept = r;
                continue;
            }
            if (!going.has(r) || going.get(r).i !== i)
                continue;
            const q = after.get(lastKept);
            if (q === undefined)
                after.set(lastKept, [r]);
            else
                q.push(r);
        }
        const out = [...(after.get(-1) ?? [])];
        for (const r of next) {
            out.push(r);
            out.push(...(after.get(r) ?? []));
        }
        next.length = 0;
        next.push(...out);
    }
    SLOTS[h][i] = next;
    rebuildKids(h);
    kidsChanged(h);
    layoutKidsChanged(h);
    if (RD !== null && RD.has(h))
        afterSettle(() => showRows(h, made));
}
/** A going row has gone: out of its list, and taken down. */
function rowGone(h, i, r) {
    if (LEAVING[h]?.delete(r) !== true)
        return;
    if (alive(h)) {
        const s = SLOTS[h]?.[i];
        if (Array.isArray(s)) {
            const at = s.indexOf(r);
            if (at >= 0)
                s.splice(at, 1);
        }
        rebuildKids(h);
        kidsChanged(h);
        layoutKidsChanged(h);
    }
    discard(r, false);
}
/** A list's slot holds these rows now (the window's): `h`'s children follow, and the new ones are
 *  shown. */
export function setRows(h, i, rows, made) {
    SLOTS[h][i] = rows;
    rebuildKids(h);
    kidsChanged(h);
    layoutKidsChanged(h);
    if (RD !== null && RD.has(h) && made.length > 0)
        afterSettle(() => showRows(h, made));
    else if (RD !== null && RD.has(h))
        afterSettle(() => { if (alive(h) && RD.has(h) && RD.order !== undefined)
            RD.order(h, placedHere(h)); });
}
/** The children of `h` that its own surface holds, in order. A child that paints in another view's
 *  frame (an overlay in its layer) is that view's to place: ordered here, its surface would be
 *  taken back out of the layer. */
const placedHere = (h) => kids[h].filter((x) => !paintsElsewhere(x));
/** A row's place in its list (the window sets it as it builds). */
export function setRowIndex(row, i) {
    if (ROW_INDEX[row] === i)
        return;
    ROW_INDEX[row] = i;
    const c = INDEX_CELL[row];
    if (c !== undefined && c >= 0)
        touchCell(c);
}
/** `h`'s children, in its template's order: each slot's handle, or a list's rows; then the views
 *  made in it at run time (createView), in the order they were made or raised. */
function rebuildKids(h) {
    const out = [];
    for (const s of SLOTS[h] ?? []) {
        if (s === undefined)
            continue;
        if (typeof s === "number")
            out.push(s);
        else
            out.push(...s);
    }
    const ex = EXTRA[h] ?? [];
    // (a template's child that was raised stands among those made at run time, not in its slot's place)
    if (OUT_OF_SLOT.size > 0)
        for (const k of ex)
            if (OUT_OF_SLOT.has(k)) {
                const i = out.indexOf(k);
                if (i >= 0)
                    out.splice(i, 1);
            }
    for (const k of ex)
        out.push(k);
    if (BENEATH.size > 0)
        for (const k of ex) {
            const below = BENEATH.get(k), b = below === undefined ? -1 : out.indexOf(below);
            if (b >= 0) {
                out.splice(out.indexOf(k), 1);
                out.splice(out.indexOf(below), 0, k);
            }
        }
    kids[h] = out;
}
/** The children of a template that has lists (or `exists`) that raise() took out of their slots' order,
 *  each with its parent: they are in its EXTRA too. */
const OUT_OF_SLOT = new Map();
/** Those raised to just beneath a sibling, with that sibling. */
const BENEATH = new Map();
onForget((k) => {
    const h = OUT_OF_SLOT.get(k);
    if (h !== undefined) {
        OUT_OF_SLOT.delete(k);
        const ex = EXTRA[h], i = ex?.indexOf(k) ?? -1;
        if (i >= 0)
            ex.splice(i, 1);
    }
    if (BENEATH.size > 0) {
        BENEATH.delete(k);
        for (const [x, below] of BENEATH)
            if (below === k)
                BENEATH.delete(x);
    }
});
// ── children made, gone, raised at run time ──────────────────────────────────────────────────
/** The views made in each view at run time (View.createView), after its template's children. */
const EXTRA = [];
/** `k` was made in `h` at run time: it is `h`'s last child. */
export function addChild(h, k) {
    (EXTRA[h] ??= []).push(k);
    // (made after one raised to the top, it is above that one, as it is where nothing is in front)
    // (a raise puts it last, so the last says; one raised to just beneath another is passed over)
    if (RAISED.size > 0) {
        const ks = kids[h];
        let i = ks.length - 1;
        while (i >= 0 && (ks[i] < 0 || RAISED.get(ks[i]) === false))
            i--;
        if (i >= 0 && RAISED.get(ks[i]) === true)
            RAISED.set(k, true);
    }
    if (SLOTS[h] !== undefined)
        rebuildKids(h);
    else
        ownKids(h).push(k);
    kidsChanged(h);
    layoutKidsChanged(h);
}
/** `k` takes `old`'s place among `h`'s children; `old` stays just after it (going: engine/exit.ts)
 *  until it is discarded. */
export function replaceChild(h, old, k) {
    const sl = SLOTS[h];
    if (sl !== undefined) {
        for (let i = 0; i < sl.length; i++) {
            const s = sl[i];
            if (s === old)
                sl[i] = [k, old];
            else if (Array.isArray(s)) {
                const j = s.indexOf(old);
                if (j >= 0)
                    s.splice(j, 0, k);
            }
        }
        rebuildKids(h);
    }
    else {
        const ks = ownKids(h), i = ks.indexOf(old);
        ks.splice(i < 0 ? ks.length : i, 0, k);
    }
    kidsChanged(h);
    layoutKidsChanged(h);
    if (RD !== null && RD.has(h))
        afterSettle(() => showRows(h, [k]));
}
/** `k`, made in `h` at run time, moves to just before `ref` among its children (a flight's frame takes
 *  its traveler's place: engine/match.ts). */
export function moveBefore(h, k, ref) {
    const ex = EXTRA[h];
    if (ex !== undefined) {
        const i = ex.indexOf(k);
        if (i >= 0)
            ex.splice(i, 1);
    }
    const sl = SLOTS[h];
    if (sl !== undefined) {
        for (let i = 0; i < sl.length; i++) {
            const s = sl[i];
            if (s === ref)
                sl[i] = [k, ref];
            else if (Array.isArray(s)) {
                const j = s.indexOf(ref);
                if (j >= 0)
                    s.splice(j, 0, k);
            }
        }
        rebuildKids(h);
    }
    else {
        const ks = ownKids(h);
        const at = ks.indexOf(k);
        if (at >= 0)
            ks.splice(at, 1);
        const i = ks.indexOf(ref);
        ks.splice(i < 0 ? ks.length : i, 0, k);
    }
    kidsChanged(h);
    layoutKidsChanged(h);
    if (RD !== null && RD.has(h))
        afterSettle(() => { if (alive(h) && RD.has(h) && RD.order !== undefined)
            RD.order(h, kids[h]); });
}
/** `k` (a child of `h`) was discarded on its own: out of `h`'s children. */
export function childGone(h, k) {
    const ex = EXTRA[h];
    if (ex !== undefined) {
        const i = ex.indexOf(k);
        if (i >= 0)
            ex.splice(i, 1);
    }
    const sl = SLOTS[h];
    if (sl !== undefined) {
        for (let i = 0; i < sl.length; i++) {
            const s = sl[i];
            if (s === k)
                sl[i] = -1;
            else if (Array.isArray(s)) {
                const j = s.indexOf(k);
                if (j >= 0)
                    s.splice(j, 1);
            }
        }
        rebuildKids(h);
    }
    else {
        const i = kids[h].indexOf(k);
        if (i >= 0)
            kids[h].splice(i, 1);
    }
    kidsChanged(h);
    layoutKidsChanged(h);
}
/** What paints in front among `h`'s children may have changed (a raise, a scroll behavior): said to the
 *  renderer again. */
export function frontMoved(h) {
    if (h < 0 || RD === null)
        return;
    const lifts = liftsIn(h);
    if (lifts || LIFTED.has(h))
        for (const k of kids[h])
            if (k >= 0 && inFront(k) && RD.has(k))
                RD.setOnTop?.(k, lifts);
    if (lifts)
        LIFTED.add(h);
    else
        LIFTED.delete(h);
    geometryMoved();
}
// (raised before it was first shown: said as it is)
whenShown((k) => { if (ON_TOP.size > 0 && inFront(k) && liftsIn(parentOf[k]))
    RD.setOnTop?.(k, true); });
/** The views with a child lifted, as last said to the renderer. */
const LIFTED = new Set();
forgetIn(LIFTED);
/** `k` goes to the top of its parent's children (painted last), or just beneath its sibling `below`. */
export function raiseChild(k, below) {
    const h = parentOf[k];
    if (h < 0)
        return;
    const under = below >= 0 && below !== k && kids[h].includes(below) ? below : -1;
    const move = (list) => {
        const was = list.indexOf(k);
        if (was >= 0)
            list.splice(was, 1);
        const at = under >= 0 ? list.indexOf(under) : -1;
        list.splice(at < 0 ? list.length : at, 0, k);
    };
    const ex = EXTRA[h];
    if (SLOTS[h] !== undefined) {
        if (ex === undefined || !ex.includes(k))
            OUT_OF_SLOT.set(k, h);
        move(EXTRA[h] ??= []);
        if (under >= 0)
            BENEATH.set(k, under);
        else
            BENEATH.delete(k);
        rebuildKids(h);
    }
    else {
        if (ex !== undefined && ex.includes(k))
            move(ex);
        move(kids[h]);
    }
    if (under < 0)
        RAISED.set(k, true);
    else if (ON_TOP.has(under) || RAISED.has(under))
        RAISED.set(k, false);
    else if (RAISED.delete(k) && RD !== null && RD.has(k))
        RD.setOnTop?.(k, inFront(k));
    kidsChanged(h);
    layoutKidsChanged(h);
    if (RD === null || !RD.has(h))
        return;
    // (a raise is asked for: the raised view's surface goes to its place at once — main's is — even
    // where the model's order already had it there and the surface had drifted)
    frontMoved(h);
    if (RD.has(k)) {
        const ks = kids[h], i = ks.indexOf(k);
        let next = null;
        for (let j = i + 1; j < ks.length && next === null; j++)
            if (ks[j] >= 0 && RD.has(ks[j]))
                next = ks[j];
        RD.insert(h, k, next);
    }
    afterSettle(() => {
        if (!alive(h) || !RD.has(h))
            return;
        const order = placedHere(h);
        if (RD.order !== undefined)
            RD.order(h, order);
        else
            for (const x of order)
                RD.insert(h, x, null);
    });
}
/** New rows of a shown view: realized, and the view's children put in their order. */
function showRows(h, made) {
    if (!alive(h) || !RD.has(h))
        return;
    // (a row of this list still: one taken down since and its handle given to a view elsewhere is not)
    for (const r of made)
        if (alive(r) && parentOf[r] === h && !RD.has(r))
            realize(r, null);
    const order = placedHere(h);
    if (RD.order !== undefined)
        RD.order(h, order);
    else
        for (const k of order)
            RD.insert(h, k, null);
}
/** Forget `h`'s slots and place (its discard). */
export function forgetSlots(h) {
    SLOTS[h] = undefined;
    ROW_INDEX[h] = undefined;
    EXTRA[h] = undefined;
    const c = INDEX_CELL[h];
    if (c !== undefined && c >= 0) {
        disownCell(c);
        kernel().freeCell(c);
        INDEX_CELL[h] = -1;
    }
}
// ── a row's place ────────────────────────────────────────────────────────────────────────────
/** Each row's place in its list, written at each reconcile; and the cell its readers subscribe to
 *  (the row's own), made on the first tracked
 *  read and touched when the row moves. */
const ROW_INDEX = [];
const INDEX_CELL = [];
/** `h`'s place in its list (`rowIndex`, tracked), or -1. */
export function rowIndexOf(h) {
    const i = ROW_INDEX[h];
    if (i === undefined)
        return -1;
    if (isTracking()) {
        let c = INDEX_CELL[h];
        if (c === undefined || c < 0)
            INDEX_CELL[h] = c = ownCell(kernel().addCell(0, false), h);
        trackCell(c);
    }
    return i;
}
/** How many records `h`'s lists hold, or null: it has none. */
/** How many records a windowed list holds (window.ts provides it: a list of 30,000 builds 30). */
// (hoisted, uninitialized: registered by a module that may load first — the engine's modules import
// one another in a cycle; an initializer would overwrite the registration)
// eslint-disable-next-line no-var
var WINDOWED_COUNT;
export function provideWindowedCount(f) { WINDOWED_COUNT = f; }
export function recordsListedOf(h) {
    const wc = WINDOWED_COUNT?.(h);
    if (wc !== undefined)
        return wc;
    const slots = SLOTS[h];
    if (slots === undefined)
        return null;
    let n = null;
    for (const s of slots)
        if (Array.isArray(s))
            n = (n ?? 0) + s.length;
    return n;
}
//# sourceMappingURL=replicate.js.map