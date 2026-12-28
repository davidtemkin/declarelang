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
/** Does `h` share its template's extension (it holds the template's values there)? */
export declare const sharesExtension: (h: Handle) => boolean;
/** Give a new view of `t` its extension (build.ts make). */
export declare function placeExtension(h: Handle, t: Template): void;
/** `h` holds its own extension from now on (a view whose kernel visibility rule writes there). */
export declare function ownExtensionNow(h: Handle): void;
/** Give back `h`'s own extension (its discard). */
export declare function freeExtension(h: Handle): void;
/** The attribute `h`'s cell `c` holds: in its block, or its own extension. */
export declare function attrOfCell(h: Handle, c: number): string | undefined;
/** `h`'s cell for block attribute `name`, or -1 (not in its block: not a block attribute of its
 *  class, or one its template holds as a constant). */
export declare function cellOf(h: Handle, name: string): number;
/** The template and attribute `cell` stands for, if it is a template's cell. */
export declare const constCellOf: (cell: number) => [Template, string] | undefined;
/** Has `h` its own value of side value `name` (not one it inherits, derives or takes from its template)? */
export declare const ownsSide: (h: Handle, name: string) => boolean;
/** Would `value(h, name)` answer from `h` itself (a slot, a constant, a getter, a value landed on it,
 *  a literal, or a non-provided attribute's default) rather than from above? value()'s own cases. */
export declare function answersItself(h: Handle, name: string): boolean;
/** Subscribe to `h`'s own value of `name` appearing (a reader that passed `h` by): as any read of a
 *  value the view does not hold subscribes — its own cell if it has one, else its template's one
 *  cell, which the first value of its own rings. */
export declare function trackOwnValue(h: Handle, name: string): void;
/** Does no view of `t` hold the provided `name` itself (no literal, no rule of its own, and no instance
 *  given one so far)? A walk up for `name` passes such a view without asking it, and subscribes once,
 *  however many it passed (`trackGiven`). */
export declare function passesBy(t: Template, name: string): boolean;
/** Subscribe to that. */
export declare function trackGiven(name: string): void;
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
/** Has a handler written what is not settled yet: outside a settle, one is on its way; in a handler
 *  that runs as one closes (onReady, onChange, a program's afterSettle), its writes wait for the next
 *  round — for it, and for a formula worked out for its read. (The runtime's own steps at the close
 *  read what is stored.) */
export declare const writesWait: () => boolean;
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
export declare function recordDefaultFill(h: Handle, name: string, v: unknown): void;
/** `name`'s default at `h`, the value the walk ends on when nothing above answers: the default
 *  instance `h` holds for it, else its class's (the attribute's derive, else its declared default).
 *  A reader whose class does not declare the name (a layout reading `@direction`) takes the
 *  default of the nearest view above it whose class does. A View provides the text face without
 *  declaring it, so for a face name nothing declares, the default is what a run of text there
 *  would take (faceDefault); any other name has none: undefined, as before. */
export declare function defaultOf(h: Handle, name: string): unknown;
/** `name` read from above `h` (`@name` in its own definition): the nearest provider above, else
 *  `h`'s default. */
export declare function aboveOrDefault(h: Handle, name: string): unknown;
/** `h`'s value of `name` as a number (`dflt` when it is not one). */
export declare function num(h: Handle, name: string, dflt?: number): number;
/** `h`'s value of `name`, subscribing the running rule to it. */
export declare function read(h: Handle, name: string): unknown;
/** The cells a tracked read of `h`'s `name` subscribes to: its block cell, or — for a value the
 *  template holds (a fact the runtime writes, until it is written) — the template's cell and the
 *  instance's own. (A rule that read it may have subscribed to either.) */
export declare function readCellsOf(h: Handle, name: string): number[];
export declare function provideSideWriter(f: (h: Handle, name: string) => number): void;
/** A rule now computes `h`'s side value `name`: its cell, if it has one yet, names it as its writer. */
export declare function sideWriterIs(h: Handle, name: string, rule: number): void;
export declare function provideGeometryMark(f: () => void): void;
declare let WRITE_NOTER: ((h: Handle, name: string, from: unknown, to: unknown) => void) | null;
export declare function setWriteNoter(f: typeof WRITE_NOTER): void;
/** `h` holds its own value of side value `name` no longer (a State's override lifted from a provided
 *  attribute the view had never been given): it reads as it did before — from above, else its
 *  default — and its readers are woken. */
export declare function dropOwn(h: Handle, name: string): void;
export declare function landOwn(h: Handle, name: string, v: unknown): void;
export declare function write(h: Handle, name: string, v: unknown): void;
/** A rule bound at run time (a State's override) landed `name` on `h` before `h` was shown: kept for
 *  its first show, as a write's value is (build.ts realize pushes EARLY). */
export declare function landedBeforeShown(h: Handle, name: string): void;
/** Is `landed` making its puts: what a put hears of was computed by a rule, not assigned? */
export declare const LANDING: {
    depth: number;
};
/** The kernel landed rule values in these cells (its push hook, after a settle): each changed
 *  attribute's host write. */
export declare function landed(cells: Uint32Array): void;
/** Forget `h`'s side cells (its discard). */
export declare function forgetValues(h: Handle): void;
export {};
