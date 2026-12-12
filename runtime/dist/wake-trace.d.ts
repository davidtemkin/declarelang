import type { Node } from "./node.js";
import { type TraceSettle } from "./wake-trace-core.js";
export { startTrace, stopTrace, clearTrace, tracing, traceSeq, traceText, type TraceValue, type TraceChange, type TraceSettle } from "./wake-trace-core.js";
/** The recorded settles, resolved against the live tree (wake-trace-core.ts readTraceWith). */
export declare function readTrace(root: Node, pathOf: (n: Node) => string, opts?: {
    onlyTree?: boolean;
}): TraceSettle[];
/** Kernel cells as `path.attr`, against the live tree. */
export declare function nameCells(root: Node, pathOf: (n: Node) => string, cells: readonly number[]): string[];
