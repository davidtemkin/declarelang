import * as Runtime from "../../runtime/dist/engine/instantiate.js";
import type { ProgramObject } from "../../runtime/dist/engine/instantiate.js";
declare const View: Runtime.ClassValue;
type View = ProgramObject;
import { type Block } from "../../runtime/dist/md.js";
import type { Program } from "../../runtime/dist/parser.js";
import { type CompileOptions, type Compiled } from "./compile.js";
import { type Environment } from "./headless.js";
/** The shared Block tree (md.ts) as semantic HTML. Exported for tests and for
 *  any tool that already holds parsed blocks. */
export declare function blocksHtml(blocks: readonly Block[]): string;
/** Serialize a settled tree's content as HTML. The walk is document order
 *  (child order is paint order); `visible = false` subtrees are skipped; the
 *  content classes emit what their text MEANS; every other view is transparent
 *  structure (its children walk, it emits no wrapper). */
export declare function staticHtml(root: View, tenants?: ReadonlyMap<unknown, string>): string;
export interface ExtractOptions extends CompileOptions {
    env?: Environment;
}
/** Extract from a compiled program (built with its links —
 *  programFromCompiled `links`): execute it to its t=0 snapshot and serialize. */
export declare function extractFromProgram(program: Program, env?: Environment): string;
export interface Extracted {
    /** The extracted HTML fragment, or null when the compile failed. */
    html: string | null;
    diagnostics: readonly Compiled["diagnostics"][number][];
    report: string;
}
/** The one-call form: compile a source through THE compiler API (typecheck
 *  and all), then extract. The dual-form rule holds — structured diagnostics
 *  plus the rendered report ride the result. */
export declare function extractStatic(source: string, opts?: ExtractOptions): Promise<Extracted>;
/** The fragment as a complete crawler-facing document (`?extract`, and the
 *  committed-page artifact), in the program's `language`. One shape on every host. */
export declare function crawlerDocument(html: string, title: string, language: string): string;
export {};
