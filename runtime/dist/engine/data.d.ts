import { type Cursor } from "../data.js";
import { type Handle } from "./store.js";
/** `h` shows `record` (a row's, or its datapath's answer); undefined hands it back to its ancestor. */
export declare function showRecord(h: Handle, record: unknown): void;
/** Is `cell` the one a view's readers of the record it shows track (the tools name it `datapath`)? It
 *  carries no attribute name of its own: a row's plans read it as the row's record, not an attribute. */
export declare function isRecordCell(cell: number): boolean;
/** The record `h` shows ITSELF — a row's, or its own datapath's answer (tracked) — or null: it shows
 *  its ancestor's (the script-facing `datapath`: "does this view stand on a record of its own?"). */
export declare function ownRecord(h: Handle): unknown;
export declare function anchoring<T>(h: Handle, fn: () => T): T;
export declare function recordOf(h: Handle): unknown;
/** `:a.b` from `h`'s record, tracked step by step; undefined where the path runs out. A record or a
 *  list it answers is its tracked view: a body reading its fields further (`app.passes(:@)`) is
 *  subscribed to each, as main's `$data` is. */
export declare function readDataRaw(h: Handle, path: readonly string[]): unknown;
/** A `:path` with selectors (a compiled PLAN: names, `{ i }` an index counted from the end when
 *  negative, `{ s }` a slice, `{ w }` every member; a computed key arrives as its value; `@` first
 *  is the record itself), read from `h`'s record, each step tracked. A plan that selects many (a
 *  slice, a wildcard) answers the list of what it selected — `[]` when nothing matches; a singular
 *  one, the value or undefined. */
export declare function readPlanRaw(h: Handle, plan: readonly unknown[]): unknown;
/** `owner`'s list read `arr`, at `segs` below the record it shows (null: a path with selectors). */
export declare function noteListArray(owner: Handle, arr: unknown[], segs: readonly string[] | null): void;
/** Row `row`'s cursor from its list's array (`rec` at `index` there), or undefined: not found there. */
export declare function rowCursor(row: Handle, rec: unknown, index: number): Cursor | null | undefined;
/** Forget what `h` shows (its discard). */
export declare function forgetRecord(h: Handle): void;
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
export declare let METHOD_DEPTH: number;
export declare function inMethod<T>(f: () => T): T;
/** (the same, without a closure: a method call is a hot path) */
export declare function enterMethod(): void;
export declare function leaveMethod(): void;
export declare function outsideMethods<T>(f: () => T): T;
export declare function readData(h: Handle, path: readonly string[]): unknown;
/** `:a.b = v` in a handler (the compiler's `this.$cell([...]).value = v`, as main's view.ts cursor
 *  write): the field of the record `h` stands on, written in its dataset where the record is now.
 *  A record no longer in its dataset (its row's record has left) writes nowhere. */
export declare function writeData(h: Handle, path: readonly string[], v: unknown): void;
export declare function readPlan(h: Handle, plan: readonly unknown[]): unknown;
