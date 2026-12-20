import { type Program } from "../../runtime/dist/parser.js";
import { DeclareError } from "../../runtime/dist/errors.js";
import { type SerializedLink } from "../../runtime/dist/links.js";
import ts from "typescript";
/** The value bindings one `import` declaration introduces — default, namespace,
 *  and named (as-renamed) alike. Type-only imports bind nothing at runtime. */
export declare function importedNames(st: ts.ImportDeclaration): string[];
import { type PathReference, type Served } from "./paths.js";
export type { PathReference, Served } from "./paths.js";
import { type IncludeHost } from "../../runtime/dist/include.js";
import { type Diagnostic } from "../../runtime/dist/diagnostics.js";
/** A compile result. `source` is the resolved program (null when there are
 *  errors); `deps` is the extracted `{ }`-constraint dependency list (walk-order
 *  read-paths, docs/system-design/constraints.md §5), present exactly when `source` is — so
 *  the ONE result carries everything a renderer needs and no caller re-derives
 *  or forgets it. `warnings` (shadowing) never block. `diagnostics` is the
 *  unified, coded view of everything reported (errors + warnings, every phase —
 *  the one structured surface, diagnostics.ts); `errors`/`warnings` remain the
 *  raw DeclareError lists for existing callers. */
export interface Compiled {
    source: string | null;
    deps?: readonly (readonly string[])[];
    /** The extracted navigation relation (capabilities.md §6, links.ts) — a
     *  sparse walk-order side-list of `openURL(to)` targets, present exactly when
     *  `source` is. Rides the ONE result like `deps`; the runtime zips it back on
     *  and the static extractor turns each into an `<a href>`. */
    links?: readonly SerializedLink[];
    /** The authored link namespace (location.md §0.3, registry.ts): every shows
     *  name, and every registered anchor with the destination that gates it.
     *  Present exactly when `source` is. The crawler's seeds and the checked
     *  vocabulary for evaluated references. */
    linkRegistry?: {
        destinations: readonly string[];
        anchors: Readonly<Record<string, string>>;
    };
    errors: DeclareError[];
    warnings: DeclareError[];
    /** The third tier, below `warnings`: the program is correct and the compiler
     *  knows a shorter way to say it. Kept out of `warnings` so a caller counting
     *  warnings counts only what might be wrong. Absent on the early exits that
     *  return before the idiom passes run. */
    hints?: DeclareError[];
    diagnostics: Diagnostic[];
    /** The whole compile RENDERED (renderReport): a count summary + each
     *  diagnostic's `rendered`, one per line; "" when there is nothing to say.
     *  A CLI prints it verbatim; a rich consumer reads `diagnostics` instead —
     *  the same dual-form rule each Diagnostic itself follows. */
    report: string;
    /** What the flags quieted: by which flag, how many. Absent when nothing was. */
    quieted?: readonly {
        by: string;
        count: number;
    }[];
    /** The program this compile built — parsed, resolved, checked, its deps and
     *  kernel bytecode on its code values — present when `source` is. In-process
     *  only: non-enumerable, so JSON and structured clone drop it, and a result
     *  that crossed a boundary rebuilds from `source` (programFromCompiled).
     *  Copy a result with `carryProgram`, which a spread would lose. */
    readonly program?: Program;
    /** Every file the program was made from and how each came in: the program's
     *  own, named in an `include`, pulled for a tag it declares (`auto`), or a
     *  manifest's provided singleton. `by` is the file that brought it, null for
     *  the program's own; `name` the tag or class. The program's own file is
     *  "", as it is in a position (a compile knows no name for it). A build's account of itself
     *  (declarec --sizes) reads it. Present exactly when `source` is. */
    sources?: readonly CompiledSource[];
    /** What the program's `ResourcePath(…, true)` calls name (paths.ts): the file
     *  or folder of each, so a build can carry what is outside the app's own folder. Present
     *  exactly when `source` is. */
    resources?: readonly PathReference[];
}
export interface CompiledSource {
    file: string;
    how: "program" | "include" | "auto" | "provided";
    by: string | null;
    name?: string;
}
/** A copy of a compile result (`{ ...from, ...extra }`) that keeps its program. */
export declare function carryProgram<T extends Compiled, X extends object>(from: T, extra: X): T & X;
/** Options for compile(): the file-access host `include` resolution rides and
 *  the main file's directory. The host defaults to the Node filesystem (this
 *  is the Node-side front-end) and originDir to the process cwd — includes
 *  resolve relative to the compiling file's dir when the caller supplies it. */
export interface CompileOptions {
    host?: IncludeHost;
    originDir?: string;
    /** Bundle the program's script module — the seam that makes ES `import`
     *  inside `script { }` real (composition.md §2). Handed the concatenated
     *  script sources (TypeScript, imports included) and the directory bare
     *  and relative specifiers resolve against; returns the bundled CommonJS
     *  text, or an error to report. Node hosts (the dev server, declarec,
     *  verify) supply an esbuild-backed implementation (compile-node); the
     *  in-browser compiler has none, so a program with script imports is
     *  refused there with the reason. */
    bundleScripts?: (entry: string, resolveDir: string) => Promise<{
        code: string;
        map?: string;
    } | {
        error: string;
    }>;
    /** The `accessibility` flag a request or a command names (`--accessibility=false`):
     *  it wins over the program's own `defaultFlags`. Off, the accessibility warnings
     *  are skipped and every `accessibility…` member is compiled away
     *  (docs/system-design/accessibility.md §4.1). */
    accessibility?: boolean;
    /** The `lint` and `devices` flags for this run (a URL's, `--lint=false`):
     *  which findings to quiet. Unset, the program's own `defaultFlags` decide. */
    lint?: boolean;
    devices?: "all" | "desktop" | "mobile";
    /** The main file's path, when there is one: its name names the program in messages
     *  (a class that takes a library name is offered `<Program><Class>`). */
    mainId?: string;
    /** Where the host serves folders, when a folder's address is not its place on
     *  disk (a dev server's mounts): a `./` path in a file under one served folder,
     *  included by an app under another, is written as the path a browser follows
     *  between the two addresses. Unset: the path between the folders themselves. */
    served?: readonly Served[];
}
/** Compile a Declare source: full diagnostics (include resolve + check + scope
 *  resolution), and a SELF-CONTAINED resolved source the zero-dependency
 *  runtime consumes with NO include host. Included libraries are spliced in
 *  (each with its own `include` directives excised, dependency-first so a base
 *  is declared above its subclass) ahead of the main file (its directives
 *  excised too), producing ONE merged source: parse → check → scope-resolve →
 *  emit all run over its identical offsets, so the output contains every
 *  included class/theme/style, carries no `include` directive, and has
 *  every body — the main file's AND the included files' — bare-name-resolved.
 *
 *  Diagnostics trade-off (composition.md §1): the file-named collision /
 *  missing-file / stray-root reports come from the include walk (before the
 *  merge). Everything after — check and scope-resolution — runs on the merged
 *  source, so a type error inside an INCLUDED file is positioned within the
 *  merged text, not its own file. This is the v1 reading §1 already defers
 *  (multi-file `Pos`); it keeps the emit path drift-free — one source feeds
 *  check, the Resolver, and the output, so their offsets cannot disagree. */
/** Compile, then quiet what the run's and the program's flags say to: ONE place,
 *  after every phase and on every path out, so no phase decides it alone. What
 *  was quieted is counted in the report, never dropped silently. */
export declare function compile(source: string, opts?: CompileOptions): Promise<Compiled>;
