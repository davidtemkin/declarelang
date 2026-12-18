import { type Handle } from "./store.js";
import type { Template } from "./template.js";
/** A block of `n` cells for `h`. */
export declare function takeBlock(h: Handle, n: number): number;
/** Give back `h`'s block of `n` cells, cleared, for the next instance of that size. */
export declare function freeBlock(at: number, n: number): void;
/** The handle whose block holds `cell`, or -1. */
export declare function ownerOfCell(cell: number): Handle;
/** What re-links a view whose extension moved: its parent's layout and extent (layout.ts, extent.ts;
 *  the list is store.ts's, which every module loads first). */
export declare function onExtensionMoved(f: (h: Handle) => void): void;
/** Give a new view of `t` its extension (build.ts make). */
export declare function placeExtension(h: Handle, t: Template): void;
/** `h` holds its own extension from now on (a view whose kernel visibility rule writes there). */
export declare function ownExtensionNow(h: Handle): void;
/** Give back `h`'s own extension (its discard). */
export declare function freeExtension(h: Handle): void;
/** The template and attribute a shared extension cell stands for. */
export declare const sharedExtOf: (cell: number) => [Template, string] | undefined;
/** The attribute `h`'s cell `c` holds: in its block, or its own extension. */
export declare function attrOfCell(h: Handle, c: number): string | undefined;
/** `h`'s cell for block attribute `name`, or -1 (not in its block: not a block attribute of its
 *  class, or one its template holds as a constant). */
export declare function cellOf(h: Handle, name: string): number;
/** The template and attribute `cell` stands for, if it is a template's cell. */
export declare const constCellOf: (cell: number) => [Template, string] | undefined;
/** Not worked out for the read: the stored value is the answer. */
export declare const NOT_PULLED: unique symbol;
/** How deep in working out values for a read (a formula that reads another's): a write meanwhile is
 *  a formula writing, refused (`write`). */
export declare const PULL: {
    depth: number;
};
type PullHook = (h: Handle, name: string, computed: boolean) => unknown;
export declare function providePull(f: PullHook): void;
/** Building a subtree (build.ts: making it, binding and first running its rules — not its `onInit`):
 *  the runtime's reads then are its own, of what it is making, and read as stored. */
export declare const BUILDING: {
    depth: number;
};
/** A read now, in a handler whose writes are not settled yet? */
export declare const readAfterWrites: () => boolean;
/** A program's formula running (rules.ts runRuleNow): what it computes is its value, and a write
 *  meanwhile — from the formula, or a method or script it calls — is refused (`write`), wherever
 *  the formula runs: in a settle, at its first run, or worked out for a handler's read. */
export declare const FORMULA: {
    depth: number;
};
export declare function formulaRefuses(what: string): boolean;
/** `h`'s value of `name`, without subscribing. */
/** A reader for `name` on `t`'s instances when the table holds it — a slot of its block, or of a
 *  view's extension — made once per template: `read(h, name)` with the slot already found (an
 *  object's attribute getter, read wherever script and the tools read a view — a hit walk reads a
 *  dozen a view). Null: `read` itself answers (a computed value, a record, a side value). */
export declare function slotReader(t: Template, name: string): ((h: Handle) => unknown) | null;
/** `h`'s `name` as the table holds it, for a reader that runs once the settle is done (every rule has
 *  run: nothing is due, nothing to settle first) and asks often — a walk over many views (the scroll
 *  anchor's pick, on every scroll event). A value the table does not hold is `value`'s answer. */
export declare function settledValue(h: Handle, name: string): unknown;
export declare function value(h: Handle, name: string, settleFirst?: boolean): unknown;
/** `h`'s value of `name` as a number (`dflt` when it is not one). */
export declare function num(h: Handle, name: string, dflt?: number): number;
/** The names of the record slots any program declares (lower.ts): a read checks its spec only
 *  for these — most programs declare none, and a read is the hottest path there is. */
export declare const RECORD_SLOTS: Set<string>;
/** `h`'s value of `name`, subscribing the running rule to it. */
export declare function read(h: Handle, name: string): unknown;
export declare function provideSideWriter(f: (h: Handle, name: string) => number): void;
/** A rule now computes `h`'s side value `name`: its cell, if it has one yet, names it as its writer. */
export declare function sideWriterIs(h: Handle, name: string, rule: number): void;
export declare function provideGeometryMark(f: (v: null) => void): void;
declare let WRITE_NOTER: ((h: Handle, name: string, from: unknown, to: unknown) => void) | null;
export declare function setWriteNoter(f: typeof WRITE_NOTER): void;
export declare function landOwn(h: Handle, name: string, v: unknown): void;
export declare function write(h: Handle, name: string, v: unknown): void;
/** EVERY WRITE IN A ROW, HEARD ONCE (plans.ts): the view's own value from now on (it no longer takes
 *  that attribute from its list's shared rule), and each shared rule that read it there leaves that
 *  row. Whatever path a write takes — a cell, a side value, a class's own setter — it comes here. */
export declare function rowsHear(h: Handle, name: string): void;
/** A rule bound at run time (a State's override) landed `name` on `h` before `h` was shown: kept for
 *  its first show, as a write's value is (build.ts realize pushes EARLY). */
export declare function landedBeforeShown(h: Handle, name: string): void;
/** The kernel landed rule values in these cells (its push hook, after a settle): each changed
 *  attribute's host write. */
export declare function landed(cells: Uint32Array): void;
/** Forget `h`'s side cells (its discard). */
export declare function forgetValues(h: Handle): void;
export {};
