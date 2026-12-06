/** Note how many lines the function named `url` has before its code starts. */
export declare function noteScriptLead(url: string, lead: number): void;
/** The file a line (0-based, in the function's own source) of `url` is in, and
 *  the line there (1-based) for the program's own files; null when unknown. */
export declare function scriptFileAt(url: string, line: number): {
    file: string;
    line: number | null;
} | null;
/** A file's package, when it is one (`@firebase/database`, `idb`), else null. */
export declare function packageOf(file: string): string | null;
/** The script functions on a stack, innermost first: `{ fn, file, pkg }` (V8's
 *  `at f (url:line:col)` and JavaScriptCore's `f@url:line:col` alike). */
export declare function scriptFrames(stack: string): {
    fn: string;
    file: string;
    line: number | null;
    pkg: string | null;
}[];
