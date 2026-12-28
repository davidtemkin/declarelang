import { type Handle } from "./store.js";
import type { ChildSpec, Template } from "./template.js";
/** `h`'s child slot `i` holds this plain child. */
/** What `h`'s child spec `i` built: its handle, a list's rows, or undefined. */
export declare function childSlot(h: Handle, i: number): Handle | Handle[] | undefined;
export declare function setChildSlot(h: Handle, i: number, child: Handle | Handle[]): void;
/** A State of `h`'s built (or took down) the children of its slot `i`: `h`'s children follow. */
export declare function fillStateSlot(h: Handle, i: number, made: Handle[]): void;
/** `h` waited to be built (build.ts buildWaiting) and was: its children, from its slots, and what
 *  follows them (its reach, its layout). Its surface is being made: they are shown with it. */
export declare function fillWaited(h: Handle): void;
/** Start `h`'s list in child slot `i`: its rows follow the records at `spec.rows.path`. */
/** What a list needs of its spec, for the reconcile here and the window (window.ts): where its
 *  records are, a record's identity, and the template each record is built from. */
export interface ListParts {
    scope: Handle;
    records(): readonly unknown[];
    keyOf(rec: unknown): unknown;
    templateOf(rec: unknown): Template;
}
export declare function listParts(h: Handle, spec: ChildSpec, classroot: Handle): ListParts;
/** The record a row shows. */
export declare const recordOfRow: (r: Handle) => unknown;
/** A list's rule, as main names it: `View's replication (:rows[])`. */
export declare const replicationName: (h: Handle, spec: ChildSpec) => string;
export declare function startRows(h: Handle, i: number, spec: ChildSpec, classroot: Handle): void;
/** ONE CHILD OF A CLASS A VALUE NAMES (`body: PanelBody [ classFor = { parent.bodyClass } ]`): a rule
 *  on its parent reads the class, and builds the child as it, again whenever the answer changes —
 *  the old one discarded, its name moved to the new one. The answer is read with `this` and `parent`
 *  the parent (the child is what it decides), `classroot` the scope it was written in; an empty
 *  answer, or the class on its line, is that class. */
/** The template a `classFor` child is built from: the class its value names (a class, or its
 *  name), else the child's own. One answer for a child of a view and of a State (state.ts). */
export declare function oneTemplate(spec: ChildSpec, view: Handle, scope: Handle): Template;
export declare function fullRows(h: Handle, i: number, spec: ChildSpec, parts: ReturnType<typeof listParts>, inited?: Set<unknown>): void;
/** A list's slot holds these rows now (the window's): `h`'s children follow, and the new ones are
 *  shown. */
export declare function setRows(h: Handle, i: number, rows: Handle[], made: readonly Handle[]): void;
/** A row's place in its list (the window sets it as it builds). */
export declare function setRowIndex(row: Handle, i: number): void;
/** `k` was made in `h` at run time: it is `h`'s last child. */
export declare function addChild(h: Handle, k: Handle): void;
/** `k` takes `old`'s place among `h`'s children; `old` stays just after it (going: engine/exit.ts)
 *  until it is discarded. */
export declare function replaceChild(h: Handle, old: Handle, k: Handle): void;
/** `k`, made in `h` at run time, moves to just before `ref` among its children (a flight's frame takes
 *  its traveler's place: engine/match.ts). */
export declare function moveBefore(h: Handle, k: Handle, ref: Handle): void;
/** `k` (a child of `h`) was discarded on its own: out of `h`'s children. */
export declare function childGone(h: Handle, k: Handle): void;
/** What paints in front among `h`'s children may have changed (a raise, a scroll behavior): said to the
 *  renderer again. */
export declare function frontMoved(h: Handle): void;
/** `k` goes to the top of its parent's children (painted last), or just beneath `below`. A view
 *  made at run time moves among those; a template's child keeps its place among its template's. */
export declare function raiseChild(k: Handle, below: Handle): void;
/** Forget `h`'s slots and place (its discard). */
export declare function forgetSlots(h: Handle): void;
/** `h`'s place in its list (`rowIndex`, tracked), or -1. */
export declare function rowIndexOf(h: Handle): number;
export declare function provideWindowedCount(f: (h: Handle) => number | undefined): void;
export declare function recordsListedOf(h: Handle): number | null;
