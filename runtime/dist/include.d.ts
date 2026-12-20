import { type Program, type Span, type Element, type IncludeRef } from "./parser.js";
import { DeclareError } from "./errors.js";
/** One edit the splice made, in the ORIGINAL text's coordinates: the span it
 *  replaced (`was`) and the text that replaced it. `files` names each script file whose
 *  `script {` block the text holds, at its offset in `text` — so a position in
 *  the spliced source can be carried back to the line the author wrote, in the
 *  program or in the script file. */
/** One applied splice; each spliced file's block starts at `at` in `text`,
 *  its body `open` characters in (the `script … {` header and its newline). */
export interface Splice {
    start: number;
    end: number;
    was: string;
    text: string;
    files: {
        at: number;
        file: string;
        open: number;
    }[];
}
/** How a file came into a program: named in an `include` (`by` the file that
 *  names it, null for the program's own), or pulled for a tag it declares
 *  (`name`, referenced `by` that file, null for the program's own). */
export interface SourceFrom {
    how: "include" | "auto";
    by: string | null;
    name?: string;
}
export declare function spliceScriptFiles(source: string, refs: readonly IncludeRef[] | undefined, spans: readonly Span[] | undefined, fromDir: string, host: IncludeHost, errors: DeclareError[], excise?: readonly Span[], applied?: Splice[]): Promise<string>;
export declare function exciseSpans(source: string, spans: readonly Span[]): string;
/** The file-access abstraction include resolution rides (composition.md §1).
 *  `resolve` maps an include path (relative to the including file's dir) to a
 *  canonical key + the included file's own dir (for resolving ITS includes) +
 *  its source text, or null when the file does not exist. The canonical key is
 *  what include-once dedups on, so it must be stable per file (an absolute
 *  path on the fs host). */
export interface IncludeHost {
    resolve(fromDir: string, path: string): Resolved | null | Promise<Resolved | null>;
    /** The class library's folder, as this host names files: every canonical key
     *  under it is a library file. The host says it because only the host knows
     *  (an absolute folder on disk; `library` among deploy-relative keys). Absent:
     *  this host has no library. */
    libraryRoot?: string;
    /** The folder a relative `originDir` is relative to, where canonical keys are
     *  absolute (the filesystem host: the working directory). */
    here?: string;
    /** Whether a file or folder is there, by canonical key — what lets a compile
     *  report a `./` path that names nothing. Absent: this host cannot say
     *  cheaply (a fetch host would pay a request per path), and nothing is reported. */
    exists?(canonical: string): boolean | Promise<boolean>;
}
/** What a host hands back for one file. Named so the filesystem host and the
 *  fetch host state the same shape, and so `resolve` can say "or later". */
export interface Resolved {
    canonical: string;
    dir: string;
    source: string;
}
/** A host that resolves nothing — compile()'s default when it is given none:
 *  a source with no `include`s never calls it; a source WITH includes but no
 *  real host reports each as unresolvable rather than importing a filesystem
 *  into the zero-dependency graph. */
export declare const NO_INCLUDES: IncludeHost;
/** Resolve a program's `include`s (composition.md §1): recursively parse each
 *  included library relative to the including file, fold every library's
 *  top-level declarations into the accumulator (the main program's first), and
 *  return the merged program with `includes` emptied. Collisions, missing
 *  files, and library parse errors are collected (positioned), never thrown —
 *  one report per problem, in resolve order.
 *
 *  ONE traversal, two products (so the Program-merge and the source-merge
 *  cannot drift): `program` is the folded declarations build()/instantiate
 *  consume; `sources` is each visited library's own source with ITS include
 *  directives excised, in DEPENDENCY-FIRST (post-order) order — a library is
 *  emitted only after the libraries it includes, so a base is always declared
 *  above its subclass. compile() concatenates `sources` ahead of the excised
 *  main source to emit ONE self-contained program the hostless runtime runs. */
export declare function resolveIncludes(program: Program, host: IncludeHost, originDir: string): Promise<{
    program: Program;
    sources: string[];
    sourceIds: string[];
    sourceFrom: SourceFrom[];
    sourceSplices: Splice[][];
    errors: DeclareError[];
    visited: Set<string>;
}>;
export declare function autoIncludableNames(): readonly string[];
/** A host that ALSO auto-includes class libraries by bare tag — the LZX
 *  `lzx-autoincludes` mechanism, ported (composition.md §1a). Using `Gauge [ … ]`
 *  with no `include` and no inline `class Gauge` pulls in the library that
 *  declares `Gauge`. `autoincludes()` is the tag→library-path manifest;
 *  `resolveLibrary(path)` reads a library file, keyed the SAME canonical way
 *  `resolve` is so an explicit include and an auto-include of one file dedup
 *  through the shared visited set. A plain IncludeHost lacks these, so
 *  auto-include is a no-op there (single-file compiles stay byte-identical). */
export interface AutoIncludeHost extends IncludeHost {
    autoincludes(): Record<string, string>;
    resolveLibrary(path: string): Resolved | null | Promise<Resolved | null>;
}
/** The class NAMES a program STATICALLY references — its tree tags (children,
 *  including class-valued members like `layout:`/`data:`/animators/states)
 *  and every class's `extends` base. The static half of the used-set a production
 *  build keeps (the compiler adds `{ }`-body construction refs and the `use`
 *  list). The same walk `resolveAutoIncludes` trusts to pull libraries — so it is
 *  proven to see every static reference. Deduped. */
export declare function referencedClassNames(program: Program): string[];
/** Pull the libraries that define a program's bare class tags — the
 *  auto-include phase, run AFTER explicit includes (composition.md §1a). A
 *  referenced tag that is neither provided (main or explicit include) nor a
 *  built-in is looked up in the manifest; if found, its library is spliced in
 *  exactly like an explicit include — dependency-first (a library's own magic
 *  bases/children are pulled before it is emitted), include-once through the
 *  shared `visited` set. A tag absent from the manifest is left alone: it is a
 *  genuine unknown class the checker reports after the merge.
 *
 *  Backends without the auto-include methods (NO_INCLUDES, a plain fs host)
 *  make this a no-op returning the program unchanged. */
export declare function resolveAutoIncludes(program: Program, root: Element, host: IncludeHost, visited: Set<string>, 
/** The text being compiled — a library file compiled on its own (or under a
 *  verify probe) declares its own names by right. */
mainSource?: string, 
/** The program's name as a class-name prefix (`Cadence`), for the rename a
 *  refused name is offered. */
prefix?: string): Promise<{
    program: Program;
    sources: string[];
    sourceIds: string[];
    sourceFrom: SourceFrom[];
    sourceSplices: Splice[][];
    errors: DeclareError[];
    /** A name the library already has, taken by the program: refused, but the
     *  program's own declaration is whole, so the compile goes on and says the
     *  rest of what is wrong beside it. */
    squats: DeclareError[];
}>;
