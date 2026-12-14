import type { Node } from "./view-types.js";
import type { Program } from "./parser.js";
/** What evaluate reaches of a runtime. */
export interface EvalRuntime {
    find(root: Node, path: string): Node | null;
    isView(v: unknown): boolean;
    /** Does the node stand under a record (a datapath of its own or an ancestor's)? */
    hasCursor(node: Node): boolean;
    /** The record its `:field` reads land in. */
    cursorRecord(node: Node): unknown;
    /** Is the attribute computed by a rule (a plain write would be overwritten)? */
    held(node: Node, attr: string): boolean;
    /** Bind the attribute to `src` (a body, qualified), replacing what computed it. */
    bind(node: Node, attr: string, src: string, classroot: object | null): void;
    /** Build the parsed element as a child of `into`. */
    addView(app: Node, el: unknown, into: Node): Node;
}
export declare function provideEvalParser(parse: (src: string) => Program): void;
export interface EvalResult {
    ok: boolean;
    /** What the developer typed, echoed into the transcript. */
    input: string;
    /** Rendered result, or the error text. */
    text: string;
    /** "read" | "eval" | "set" | "bind" | "view" | "error" — the transcript styles on it. */
    verb: string;
    /** Set for `bind`: the slot is now live-bound and will NOT survive reload. */
    temporary?: boolean;
    /** For a read, a computation or a set: the result itself, as plain data a harness
     *  can use without parsing `text` — arrays and records whole (to a depth and size),
     *  a view as its name, a function left out. */
    value?: unknown;
}
/** Render an evaluated value for the transcript. */
export declare function show(v: unknown): string;
/** Evaluate `src` in the scope of the node at `path`. See EvalResult.verb for
 *  the five shapes. Compiler diagnostics are surfaced verbatim — a typo here
 *  reads exactly as it would in source. */
export declare function evaluateWith(rt: EvalRuntime, app: Node, path: string, src: string): EvalResult;
