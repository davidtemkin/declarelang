import { type Handle } from "./store.js";
import type { ChildSpec } from "./template.js";
/** Start `h`'s list in child slot `i`, which asks to window. */
export declare function startWindow(h: Handle, i: number, spec: ChildSpec, classroot: Handle): void;
/** The inspector's diagnostic (materialization.md §3.6). */
export interface MaterializationDiag {
    windowed: boolean;
    logical: number;
    materialized: number;
    retained: number;
    unit: number;
    extent: "measured" | "predicted" | null;
    fallback: string | null;
    identity: "identityKey" | "id" | "object";
}
/** A list as its tools see it: the rows realized (each with its record's logical index), how many
 *  records, a record brought into view, the diagnostic. */
export interface Block {
    logicalCount(): number;
    realized(): {
        view: unknown;
        index: number;
    }[];
    navigateTo(index: number): void;
    info(): MaterializationDiag;
}
/** The lists `view` holds, in its children's order. */
export declare function blocksOf(view: unknown): Block[];
export declare function materializationInfo(view: unknown): MaterializationDiag | null;
