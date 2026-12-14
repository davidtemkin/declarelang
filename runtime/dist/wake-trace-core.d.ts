import type { Node } from "./view-types.js";
/** A value as the trace carries it: primitives verbatim (a string up to 120
 *  characters), anything else absent — the trace names the slot; `explain()`
 *  reads it. */
export type TraceValue = number | boolean | string | null;
/** One slot that changed: where, what, and — for a change the settle made —
 *  the rule that made it. */
export interface TraceChange {
    path: string;
    attr: string;
    from?: TraceValue;
    to?: TraceValue;
    /** The constraint that wrote the value (null: a plain write, or unknown). */
    by: {
        rule: string;
        source: string | null;
        line?: number;
        file?: string;
    } | null;
}
/** One settle. `triggers` are the writes that opened it (made by user code
 *  since the previous settle closed); `changes` are what it changed in
 *  response. `unnamed` counts cells that moved but belong to no addressable
 *  slot (a rule's internal cell, a retired instance's). */
export interface TraceSettle {
    n: number;
    /** ms since the trace started, at the settle's open */
    at: number;
    /** the settle's own duration, ms */
    ms: number;
    /** the user code that ran before this settle: "onClick on Button 'go'" */
    origin: string[];
    /** rule runs the kernel reported */
    runs: number;
    triggers: TraceChange[];
    changes: TraceChange[];
    unnamed: number;
}
/** Begin recording, keeping the last `cap` settles. Idempotent: a second
 *  start keeps what was recorded and adopts the new cap. */
export declare function startTrace(cap?: number): void;
/** Stop recording. What was recorded stays readable until `clearTrace()`. */
export declare function stopTrace(): void;
export declare function clearTrace(): void;
export declare function tracing(): boolean;
/** The recorded settles, resolved against the live tree: cells become
 *  `path.attr`, rules become their label and source. `pathOf` is the
 *  bridge's own addressing (inspect.ts), so the paths match `find()`. */
/** What a runtime names a trace's cells and writes by (the object model's in wake-trace.ts, the
 *  engine's in engine/bridge.ts). */
export interface RuleName {
    label: string;
    source: string | null;
    sourcePos: {
        line: number;
        file?: string;
    } | null;
}
export interface TraceNaming {
    /** The slot a kernel cell is: its view, its name, and `b` for a boolean. */
    slotOfCell(cell: number): {
        view: object;
        name: string;
        kind?: string;
    } | null;
    /** What computes `attr` on `obj` (a JS-store write's rule). */
    ownerOf(obj: object, attr: string): RuleName | null;
    /** The rule that owns a cell. */
    ownerOfCell(cell: number): RuleName | null;
    /** The cells that hold no number, by the node and name that own them. */
    refCells(root: Node): Map<number, {
        node: Node;
        attr: string;
    }>;
}
export declare function readTraceWith(N: TraceNaming, root: Node, pathOf: (n: Node) => string, opts?: {
    onlyTree?: boolean;
}): TraceSettle[];
/** How many settles the trace has recorded so far (0 when it is not running): a
 *  reader recording beside it (the profiler) tags its own turns with this, to
 *  find a turn's settle in the trace. */
export declare function traceSeq(): number;
/** Kernel cells as `path.attr`, against the live tree — a rule's inputs, named
 *  (cells of no addressable slot are left out). */
export declare function nameCellsWith(N: TraceNaming, root: Node, pathOf: (n: Node) => string, cells: readonly number[]): string[];
/** The cells that hold no number — a string or object slot that something
 *  tracks, a node's child list — by the node and name that own them. Built
 *  per read, from the live tree. */
export declare function refCellsOfTree(root: Node): Map<number, {
    node: Node;
    attr: string;
}>;
/** The trace as lines a person reads — one settle per line, its triggers
 *  then its changes, each change with the rule that made it. */
export declare function traceText(settles: TraceSettle[]): string;
