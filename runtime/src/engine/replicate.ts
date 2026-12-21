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
import { kids, alive, tmplOf, parentOf, ownKids, ownCell, disownCell, onForget, paintsElsewhere, type Handle } from "./store.js";
import { objectOf, objectOrNull } from "./objects.js";
import { readKey } from "../data.js";
import { addInternalRule, nameRule, noteLateRow } from "./rules.js";
import { readDataRaw, readPlanRaw, showRecord, recordOf, noteListArray } from "./data.js";
import { build, discard, realize } from "./build.js";
import { RD } from "./host.js";
import { kidsChanged } from "./extent.js";
import { startWindow } from "./window.js";
import { layoutKidsChanged } from "./layout.js";
import type { ChildSpec, Template } from "./template.js";
import { unwrapValue } from "../data.js";

type Slot = Handle | Handle[];
const SLOTS: (Slot[] | undefined)[] = [];

/** `h`'s child slot `i` holds this plain child. */
/** What `h`'s child spec `i` built: its handle, a list's rows, or undefined. */
export function childSlot(h: Handle, i: number): Handle | Handle[] | undefined { return SLOTS[h]?.[i]; }
export function setChildSlot(h: Handle, i: number, child: Handle | Handle[]): void { if (hasList(tmplOf[h]!)) (SLOTS[h] ??= [])[i] = child; }

/** A State of `h`'s built (or took down) the children of its slot `i`: `h`'s children follow. */
export function fillStateSlot(h: Handle, i: number, made: Handle[]): void {
  SLOTS[h]![i] = made;
  rebuildKids(h);
  kidsChanged(h);
  layoutKidsChanged(h);
  if (RD !== null && RD.has(h)) afterSettle(() => showRows(h, made));
}
/** `h` waited to be built (build.ts buildWaiting) and was: its children, from its slots, and what
 *  follows them (its reach, its layout). Its surface is being made: they are shown with it. */
export function fillWaited(h: Handle): void {
  if (SLOTS[h] !== undefined) rebuildKids(h);
  kidsChanged(h);
  layoutKidsChanged(h);
}
const HAS_LIST = new WeakMap<Template, boolean>();
function hasList(t: Template): boolean {
  let v = HAS_LIST.get(t);
  if (v === undefined) HAS_LIST.set(t, (v = t.children.some((c) => c.rows !== undefined || c.stateSlot !== undefined)));
  return v;
}

/** Start `h`'s list in child slot `i`: its rows follow the records at `spec.rows.path`. */
/** What a list needs of its spec, for the reconcile here and the window (window.ts): where its
 *  records are, a record's identity, and the template each record is built from. */
export interface ListParts {
  scope: Handle;
  records(): readonly unknown[];
  keyOf(rec: unknown): unknown;
  templateOf(rec: unknown): Template;
}
export function listParts(h: Handle, spec: ChildSpec, classroot: Handle): ListParts {
  const rows = spec.rows!;
  const path = rows.path.split(".");
  const keyPath = rows.keyPath === null ? null : rows.keyPath.split(".");
  // a record's identity (main's replicate.ts idOf): `identityKey`'s field, else its own scalar
  // `id`, else the record itself
  const keyOf = (rec: unknown): unknown => {
    if (keyPath !== null) {
      let v = rec;
      for (const k of keyPath) v = v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
      return v;
    }
    if (rec !== null && typeof rec === "object" && !Array.isArray(rec) && Object.hasOwn(rec, "id")) {
      const v = (rec as Record<string, unknown>).id;
      if (v !== null && v !== undefined && typeof v !== "object") return v;
    }
    return rec;
  };
  const scope = spec.outer ? classroot : h;
  // the template each record is built from: its class's, where `classFor` names one
  const cf = rows.classFor;
  const templateOf = cf === undefined || rows.variant === undefined ? () => spec.t : (rec: unknown): Template => {
    // `this` a stand-in on the record: what it reads is the record's (`:kind`)
    const stand = Object.create(objectOf(h), { $data: { value: (p: string | readonly string[]) => {
      let v: unknown = rec;
      for (const k of typeof p === "string" ? [p] : p) v = v !== null && typeof v === "object" ? readKey(v as object, k) : undefined;
      return v ?? null;
    } } }) as Record<string, unknown>;
    // (its `parent` is the row's: the view the list is in)
    const got = (cf as unknown as (this: unknown, parent: unknown, classroot: unknown) => unknown).call(stand, objectOf(h), objectOrNull(scope));
    const name = typeof got === "function" ? (got as { name?: string }).name : got;
    return typeof name === "string" && name !== "" ? rows.variant!(name) : spec.t;
  };
  // A path that ENDS in a name after a selector (`:columns[*].items[]`) names one list per record
  // selected: `[]` replicates their records, across all of them in order (main's replicate.ts). One
  // that ends in a selector (`:rows[2:8][]`) names the records themselves.
  const plan = rows.plan;
  const spreads = plan !== undefined && typeof plan[plan.length - 1] === "string" && plan.some((g) => g !== null && typeof g === "object");
  const records = (): readonly unknown[] => {
    const list = plan !== undefined ? readPlanRaw(h, plan) : readDataRaw(h, path);
    if (!Array.isArray(list)) return [];
    // (its rows' places in their dataset are this array's and their index: engine/data.ts rowCursor)
    if (!spreads) noteListArray(h, list, plan !== undefined ? null : path);
    // (its order, read: a record inserted, removed or moved in the array itself wakes the list — the
    // array may be another dataset's, a derived one's contents taken whole)
    readKey(list, "length");
    return spreads ? list.flatMap((l) => Array.isArray(l) ? l : []) : list;
  };
  return { scope, records, keyOf, templateOf };
}

/** A record's content, as text (key order counts; null where JSON cannot say it: the row is built). */
function contentKey(v: unknown): string | null {
  try { return JSON.stringify(unwrapValue(v)); } catch { return null; }
}

/** The list slots of each view that have run (a later run builds its rows late). */
const RAN: (Set<number> | undefined)[] = [];
onForget((h) => { if (RAN[h] !== undefined) RAN[h] = undefined; });

/** The record a row shows. */
export const recordOfRow = (r: Handle): unknown => recordOf(r);

/** A list's rule, as main names it: `View's replication (:rows[])`. */
export const replicationName = (h: Handle, spec: ChildSpec): string => `${tmplOf[h]?.cls.name ?? "View"}'s replication (:${spec.rows!.path}[])`;

export function startRows(h: Handle, i: number, spec: ChildSpec, classroot: Handle): void {
  (SLOTS[h] ??= [])[i] = [];
  // a list that windows (`virtualize`): only the rows near the viewport (window.ts) — or, where it
  // cannot window, every row, as here
  if (spec.rows!.virtualize !== false) { startWindow(h, i, spec, classroot); return; }
  const parts = listParts(h, spec, classroot);
  const id = addInternalRule(h, () => fullRows(h, i, spec, parts), false);
  nameRule(id, () => replicationName(h, spec));
  runEngineRule(id);
}

/** THE FULL LIST: a row for every record, kept by its key (and class) across changes. `inited`
 *  (a list that windows at other times): the records whose membership has heard `onInit` — a row
 *  built for one of them hears none. */
export function fullRows(h: Handle, i: number, spec: ChildSpec, parts: ReturnType<typeof listParts>, inited?: Set<unknown>): void {
  const records = parts.records();
  // (its first run builds as the program boots; a later one builds late: a row's throw is its own)
  const late = (RAN[h] ??= new Set()).has(i);
  RAN[h]!.add(i);
  const { scope, keyOf, templateOf } = parts;
  const was = (SLOTS[h]![i] as Handle[]);
  // rows by key, each taken once (a key repeated in the list gets a row per occurrence)
  const byKey = new Map<unknown, Handle[]>();
  for (const r of was) { const k = keyOf(recordOf(r)); const l = byKey.get(k); if (l === undefined) byKey.set(k, [r]); else l.push(r); }
  const next: Handle[] = [];
  const made: Handle[] = [];
  // THE STRUCTURAL FALLBACK (main's, materialization.md §4): on a list with no `identityKey`, a
  // record that matches no row by identity — a derived list making fresh objects each time — takes
  // an unclaimed row whose record has the same content, so an unchanged row survives a recompute.
  // Built on the first miss, over the rows still unclaimed.
  let byContent: Map<string, Handle[]> | null = null;
  const contentMatch = (rec: unknown, t: unknown): Handle | undefined => {
    // (no rows left to claim — a list built from nothing — has nothing to match)
    if (was.length === 0 || spec.rows!.keyPath !== null || rec === null || typeof rec !== "object") return undefined;
    if (byContent === null) {
      byContent = new Map();
      for (const l of byKey.values()) for (const r of l) {
        const k = contentKey(recordOf(r));
        if (k === null) continue;
        const q = byContent.get(k); if (q === undefined) byContent.set(k, [r]); else q.push(r);
      }
    }
    const k = contentKey(rec), q = k === null ? undefined : byContent.get(k);
    const at = q === undefined ? -1 : q.findIndex((r) => tmplOf[r] === t && byKey.get(keyOf(recordOf(r)))?.includes(r));
    if (at < 0) return undefined;
    const r = q!.splice(at, 1)[0];
    const l = byKey.get(keyOf(recordOf(r)))!; l.splice(l.indexOf(r), 1);
    return r;
  };
  for (const rec of records) {
    const t = templateOf(rec);
    // a row of its key, of its class (a record whose class changed is built again as the new one)
    const same = byKey.get(keyOf(rec));
    const at = same === undefined ? -1 : same.findIndex((r) => tmplOf[r] === t);
    const kept = at < 0 ? contentMatch(rec, t) : same!.splice(at, 1)[0];
    if (kept !== undefined) { showRecord(kept, rec); next.push(kept); continue; }
    // (its record and its place in the list, before its rules first run)
    const k = keyOf(rec), quiet = inited !== undefined && inited.has(k);
    const row = build(t, h, scope, (r) => { showRecord(r, rec); ROW_INDEX[r] = next.length; if (late) noteLateRow(r); }, quiet);
    inited?.add(k);
    next.push(row);
    made.push(row);
  }
  for (const left of byKey.values()) for (const r of left) discard(r, false);
  SLOTS[h]![i] = next;
  for (let j = 0; j < next.length; j++) setRowIndex(next[j], j);
  rebuildKids(h);
  kidsChanged(h);
  layoutKidsChanged(h);
  if (RD !== null && RD.has(h)) afterSettle(() => showRows(h, made));
}

/** A list's slot holds these rows now (the window's): `h`'s children follow, and the new ones are
 *  shown. */
export function setRows(h: Handle, i: number, rows: Handle[], made: readonly Handle[]): void {
  SLOTS[h]![i] = rows;
  rebuildKids(h);
  kidsChanged(h);
  layoutKidsChanged(h);
  if (RD !== null && RD.has(h) && made.length > 0) afterSettle(() => showRows(h, made));
  else if (RD !== null && RD.has(h)) afterSettle(() => { if (alive(h) && RD.has(h) && RD.order !== undefined) RD.order(h, placedHere(h)); });
}
/** The children of `h` that its own surface holds, in order. A child that paints in another view's
 *  frame (an overlay in its layer) is that view's to place: ordered here, its surface would be
 *  taken back out of the layer. */
const placedHere = (h: Handle): Handle[] => kids[h].filter((x) => !paintsElsewhere(x));
/** A row's place in its list (the window sets it as it builds). */
export function setRowIndex(row: Handle, i: number): void {
  if (ROW_INDEX[row] === i) return;
  ROW_INDEX[row] = i;
  const c = INDEX_CELL[row];
  if (c !== undefined && c >= 0) touchCell(c);
}

/** `h`'s children, in its template's order: each slot's handle, or a list's rows; then the views
 *  made in it at run time (createView), in the order they were made or raised. */
function rebuildKids(h: Handle): void {
  const out: Handle[] = [];
  for (const s of SLOTS[h] ?? []) {
    if (s === undefined) continue;
    if (typeof s === "number") out.push(s); else out.push(...s);
  }
  for (const k of EXTRA[h] ?? []) out.push(k);
  kids[h] = out;
}

// ── children made, gone, raised at run time ──────────────────────────────────────────────────

/** The views made in each view at run time (View.createView), after its template's children. */
const EXTRA: (Handle[] | undefined)[] = [];
/** `k` was made in `h` at run time: it is `h`'s last child. */
export function addChild(h: Handle, k: Handle): void {
  (EXTRA[h] ??= []).push(k);
  if (SLOTS[h] !== undefined) rebuildKids(h); else ownKids(h).push(k);
  kidsChanged(h);
  layoutKidsChanged(h);
}
/** `k` (a child of `h`) was discarded on its own: out of `h`'s children. */
export function childGone(h: Handle, k: Handle): void {
  const ex = EXTRA[h];
  if (ex !== undefined) { const i = ex.indexOf(k); if (i >= 0) ex.splice(i, 1); }
  const sl = SLOTS[h];
  if (sl !== undefined) {
    for (let i = 0; i < sl.length; i++) {
      const s = sl[i];
      if (s === k) sl[i] = -1;
      else if (Array.isArray(s)) { const j = s.indexOf(k); if (j >= 0) s.splice(j, 1); }
    }
    rebuildKids(h);
  } else {
    const i = kids[h].indexOf(k);
    if (i >= 0) kids[h].splice(i, 1);
  }
  kidsChanged(h);
  layoutKidsChanged(h);
}
/** `k` goes to the top of its parent's children (painted last), or just beneath `below`. A view
 *  made at run time moves among those; a template's child keeps its place among its template's. */
export function raiseChild(k: Handle, below: Handle): void {
  const h = parentOf[k];
  if (h < 0) return;
  const ex = EXTRA[h];
  const list = ex !== undefined && ex.includes(k) ? ex : SLOTS[h] === undefined ? kids[h] : null;
  if (list === null) return;
  list.splice(list.indexOf(k), 1);
  const at = below >= 0 ? list.indexOf(below) : -1;
  list.splice(at < 0 ? list.length : at, 0, k);
  if (list === ex && SLOTS[h] !== undefined) rebuildKids(h);
  else if (list === ex) { const i = kids[h].indexOf(k); kids[h].splice(i, 1); const b = below >= 0 ? kids[h].indexOf(below) : -1; kids[h].splice(b < 0 ? kids[h].length : b, 0, k); }
  kidsChanged(h);
  layoutKidsChanged(h);
  if (RD === null || !RD.has(h)) return;
  // (a raise is asked for: the raised view's surface goes to its place at once — main's is — even
  // where the model's order already had it there and the surface had drifted)
  if (RD.has(k)) { const ks = kids[h], i = ks.indexOf(k); let next: Handle | null = null; for (let j = i + 1; j < ks.length && next === null; j++) if (ks[j] >= 0 && RD.has(ks[j])) next = ks[j]; RD.insert(h, k, next); }
  afterSettle(() => {
    if (!alive(h) || !RD.has(h)) return;
    const order = placedHere(h);
    if (RD.order !== undefined) RD.order(h, order); else for (const x of order) RD.insert(h, x, null);
  });
}

/** New rows of a shown view: realized, and the view's children put in their order. */
function showRows(h: Handle, made: readonly Handle[]): void {
  if (!alive(h) || !RD.has(h)) return;
  // (a row of this list still: one taken down since and its handle given to a view elsewhere is not)
  for (const r of made) if (alive(r) && parentOf[r] === h && !RD.has(r)) realize(r, null);
  const order = placedHere(h);
  if (RD.order !== undefined) RD.order(h, order);
  else for (const k of order) RD.insert(h, k, null);
}

/** Forget `h`'s slots and place (its discard). */
export function forgetSlots(h: Handle): void {
  SLOTS[h] = undefined; ROW_INDEX[h] = undefined; EXTRA[h] = undefined;
  const c = INDEX_CELL[h];
  if (c !== undefined && c >= 0) { disownCell(c); kernel().freeCell(c); INDEX_CELL[h] = -1; }
}

// ── a row's place ────────────────────────────────────────────────────────────────────────────

/** Each row's place in its list, written at each reconcile; and the cell its readers subscribe to
 *  (the row's own), made on the first tracked
 *  read and touched when the row moves. */
const ROW_INDEX: (number | undefined)[] = [];
const INDEX_CELL: number[] = [];
/** `h`'s place in its list (`rowIndex`, tracked), or -1. */
export function rowIndexOf(h: Handle): number {
  const i = ROW_INDEX[h];
  if (i === undefined) return -1;
  if (isTracking()) {
    let c = INDEX_CELL[h];
    if (c === undefined || c < 0) INDEX_CELL[h] = c = ownCell(kernel().addCell(0, false), h);
    trackCell(c);
  }
  return i;
}
/** How many records `h`'s lists hold, or null: it has none. */
/** How many records a windowed list holds (window.ts provides it: a list of 30,000 builds 30). */
// (hoisted, uninitialized: registered by a module that may load first — the engine's modules import
// one another in a cycle; an initializer would overwrite the registration)
// eslint-disable-next-line no-var
var WINDOWED_COUNT: ((h: Handle) => number | undefined) | undefined;
export function provideWindowedCount(f: (h: Handle) => number | undefined): void { WINDOWED_COUNT = f; }

export function recordsListedOf(h: Handle): number | null {
  const wc = WINDOWED_COUNT?.(h);
  if (wc !== undefined) return wc;
  const slots = SLOTS[h];
  if (slots === undefined) return null;
  let n: number | null = null;
  for (const s of slots) if (Array.isArray(s)) n = (n ?? 0) + s.length;
  return n;
}
