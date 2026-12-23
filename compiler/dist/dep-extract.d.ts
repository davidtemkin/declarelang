import type { Program } from "../../runtime/dist/parser.js";
import type { TypeOracle } from "./typecheck.js";
/** A code value (`{ }`) with the extracted deps optionally attached. */
type CodeValue = {
    kind: "code";
    src: string;
    pos?: {
        offset?: number;
    };
    deps?: readonly string[];
};
export interface ExtractedConstraint {
    tag: string;
    name: string | null;
    attr: string;
    offset: number;
    node: CodeValue | null;
    reads: string[];
    /** What it uses through the methods it calls (BODY_USES IDENTITY / UNREPEATABLE bits). */
    crossed?: number;
    /** True when the body (transitively) reads cells through a local alias or
     *  an iterator closure — reads that are REAL but not nameable as static
     *  paths. Such a constraint must stay on the runtime-tracking path: wiring
     *  its nameable reads alone would silently miss the rest (the staleness
     *  class the DYNAMIC sentinel exists for). */
    dynamic?: boolean;
    errors: {
        message: string;
        offset: number;
    }[];
}
/** Extract deps for every constraint in a RESOLVED program. */
export declare function extractProgram(program: Program, oracle?: TypeOracle | null): ExtractedConstraint[];
/** Extract deps and ATTACH them to the program AST (`attr.value.deps`), so the
 *  runtime can wire the static-constraint path. Returns residue errors (empty on
 *  the whole corpus). Mutates the program in place.
 *
 *  A RESIDUE constraint (one the extractor cannot fully analyze) is annotated
 *  with EMPTY deps, never the partial `reads` it managed to find: partial deps
 *  would be wired as if complete and silently MISS the unanalyzed read. Empty
 *  deps leave the constraint unwired, so the runtime re-discovers every read
 *  each run — the sound fallback (docs/system-design/constraints.md's "genuinely dynamic
 *  reads"). The returned `errors` name each such constraint for a caller that
 *  wants to surface or (in the design's end state) reject them. */
export declare const BODY_USES: {
    readonly IDENTITY: 1;
    readonly UNREPEATABLE: 2;
    readonly KEEPS_THIS: 4;
    readonly KEEPS_ROOT: 8;
    readonly PARENT: 16;
    readonly ROOT: 32;
    readonly PARENT_WIDTH: 64;
    readonly PARENT_HEIGHT: 128;
    readonly BRANCHES: 256;
    readonly CONTENT_SIZE: 512;
    readonly OWN_CONTENTS: 1024;
    readonly KEYBOARD: 2048;
};
export declare function bodyUses(src: string, expression?: boolean): number | null;
export declare function annotateProgram(program: Program, oracle?: TypeOracle | null): {
    errors: {
        message: string;
        offset: number;
        where: string;
    }[];
};
export {};
