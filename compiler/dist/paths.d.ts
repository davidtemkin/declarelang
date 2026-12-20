/** One file or folder a `ResourcePath(…, true)` call names, for the build that must carry it. */
export interface PathReference {
    /** The path as the compiled program writes it: from the app folder, or a
     *  library path (`declare-library:…`). A prefix when `folder` is true. */
    path: string;
    /** The file or folder it names, as the compile's host names files. */
    target: string;
    /** The call names a folder: its path is computed at run time
     *  (`ResourcePath("plates/" + :file, true)`), so a build carries the folder its
     *  leading literal names. This reading decides what a build carries, never
     *  what the program means. */
    folder: boolean;
    /** It is in the class library. */
    library: boolean;
    /** For a folder: how the computed file names begin (`"icon-" + kind` → `icon-`), `` for any. */
    stem: string;
    /** It may name something that is no file — a `url` (an endpoint: `api/items?limit=5`) or a
     *  `link` (a page a server routes: `about`): nothing is reported when no file is there. */
    address: boolean;
}
/** One source file's span in the merged program text. */
export interface FileSpan {
    start: number;
    end: number;
    id: string;
}
/** Where a host serves a folder, when that differs from where it is on disk. */
export interface Served {
    dir: string;
    prefix: string;
}
/** The folder of a file key (`a/b/c.declare` → `a/b`; a bare name → ``). */
export declare function folderOf(id: string): string;
/** `rest` joined to `dir`, with `.` and `..` worked out (a scheme and host kept whole). */
export declare function joinPath(dir: string, rest: string): string;
/** The path from folder `from` to folder `to`, ending in `/` (`` when they are the same): what
 *  written before a file's name in `to` names it from `from`. Null when nothing connects them (one
 *  is a full address on another host, or only one of the two is absolute). */
export declare function folderPath(from: string, to: string): string | null;
export declare class SourcePaths {
    /** The included files' spans in the merged text, in order; a position past them all is the
     *  program's own file. */
    private readonly files;
    private readonly served;
    private readonly appDir;
    private readonly libraryRoot;
    /** (`program`: written outside an attribute's value, where it may be an island's program, named
     *  without its `.declare`.) */
    readonly references: (PathReference & {
        offset: number;
        written: string;
        program: boolean;
    })[];
    constructor(originDir: string, here: string | undefined, libraryRoot: string | undefined, 
    /** The included files' spans in the merged text, in order; a position past them all is the
     *  program's own file. */
    files: readonly FileSpan[], served?: readonly Served[]);
    /** Is this file key in the class library? */
    isLibrary(id: string): boolean;
    /** The source file a position of the merged text is in: null for the program's own. */
    fileAt(offset: number): string | null;
    /** Is the file at `offset` outside the app folder — a file other apps may include, where a
     *  plain path names a different file in each? */
    outside(offset: number): boolean;
    /** The file at `offset`, as a message names it. */
    nameAt(offset: number): string;
    /** A folder as the host serves it, where that is not where it is on disk (a dev server's
     *  mounts): the path between two served folders is the one a browser would follow. */
    private address;
    /** The folder to supply a call written at `offset`: `` in the program's own file, the path from
     *  the app folder in another file, a library path in a library file — each ending in `/` unless
     *  empty, so the call's path follows it directly. (A file whose folder cannot be reached from
     *  the app folder as a path — another site — is its folder's address.) */
    folderAt(offset: number): string;
    /** Note what a `ResourcePath(…, true)` call written at `offset` names, for the missing-file
     *  report and the build. `literal` is the call's first argument when it is quoted text, or the
     *  literal a computed one begins with (`folder` true: the build carries that literal's folder,
     *  for names that begin as its last part does). `suffix` completes a name the attribute leaves
     *  short (an island's `program`: `.declare`). A full address names nothing here. */
    note(offset: number, literal: string, folder: boolean, opts?: {
        suffix?: string;
        address?: boolean;
        program?: boolean;
    }): void;
}
/** A string literal of a `{ }` body, in the body's own offsets. */
export interface BodyString {
    /** The literal's text. */
    text: string;
    /** Where its opening quote is, and where the literal ends. */
    quote: number;
    end: number;
    /** The literal is the expression's value or the start of it: the whole body, a branch of a
     *  `? :`, either side of `||` or `??`, the leftmost operand of a `+`, an item of a list that is
     *  the value — not a comparison's operand, an argument, a later piece of a concatenation.
     *  Only such a literal is the path the attribute is given (the plain-path warning reads these
     *  alone): any other string in the body is a string (`kind == "none"`). */
    leading: boolean;
}
/** Every string literal of an expression body: plain strings, templates with no `${ }`, and the
 *  head of a template that has them. Null when the body does not parse (the checker reports it). */
export declare function bodyStrings(src: string): BodyString[] | null;
/** Is this written value a path relative to the app folder — not empty, not a full,
 *  root-relative or protocol-relative address, not a `#place`, a query or a library path? */
export declare function isPlainPath(text: string): boolean;
/** One `ResourcePath(…)` call of a body, in the body's own offsets. */
export interface PathCall {
    /** Where the folder goes: after the second argument. -1: nothing to supply (one argument, so
     *  the path is the app folder's; or a third is already there — text compiled once before). */
    insertAt: number;
    /** The second argument is the literal `false`: the call is the plain path. */
    plain: boolean;
    /** The first argument, when it is quoted text; else the literal a computed one begins with (a
     *  `+` chain's leftmost operand, a template's head), null when it begins with none. */
    literal: string | null;
    /** The first argument is computed. */
    computed: boolean;
    /** Where the call is. */
    at: number;
}
/** Every call of `ResourcePath` in a body — an expression (`{ }` value) or statements (a method,
 *  a script block; TypeScript or the JavaScript it was stripped to). Null when the body does not
 *  parse (the checker reports it). A body that binds the name itself (a parameter, a local) is
 *  the program's own function: its calls are not these. */
export declare function pathCalls(src: string, expression: boolean): PathCall[] | null;
