// script-map — which of the program's files a line of its script code is in, for
// the profiler: the program's own script blocks run as one function named
// `declare-scripts` (expr.ts evalScript), and a bundle of what they import as
// one named `declare-scripts/bundle` (compile.ts). Each registers, as it loads,
// the runs of its lines and the file each came from (a block's own file, a file
// it imports, `node_modules/<package>/…`), and how many lines of its own come
// before them (`lead`).
//
// Where a function's body starts in `new Function` code is the engine's: V8 puts
// two lines of header before it. It is measured once, not assumed.

interface ScriptRuns { lead?: number; runs?: ([number, string] | [number, string, number])[] }
const MAP = (): Record<string, ScriptRuns> => {
  const g = globalThis as { __declareScriptMap?: Record<string, ScriptRuns> };
  return (g.__declareScriptMap ??= {});
};

let header = -1;
/** The line (0-based) a `new Function` body starts on, in this engine. */
function headerLines(): number {
  if (header >= 0) return header;
  header = 2;
  try {
    const stack = String((new Function("return new Error().stack\n//# sourceURL=declare-calibrate") as () => string)());
    const m = /declare-calibrate:(\d+)/.exec(stack);
    if (m !== null) header = Number(m[1]) - 1;
  } catch { /* the usual two */ }
  return header;
}

/** Note how many lines the function named `url` has before its code starts. */
export function noteScriptLead(url: string, lead: number): void {
  const m = MAP();
  m[url] = { ...(m[url] ?? {}), lead };
}

/** The file a line (0-based, in the function's own source) of `url` is in, and
 *  the line there (1-based) for the program's own files; null when unknown. */
export function scriptFileAt(url: string, line: number): { file: string; line: number | null } | null {
  const e = MAP()[url];
  if (e === undefined || e.runs === undefined || e.runs.length === 0) return null;
  const rel = line - headerLines() - (e.lead ?? 0);
  let run = e.runs[0];
  for (const r of e.runs) { if (r[0] > rel) break; run = r; }
  return { file: run[1], line: run[2] !== undefined ? run[2] + (rel - run[0]) : null };
}

/** A file's package, when it is one (`@firebase/database`, `idb`), else null. */
export function packageOf(file: string): string | null {
  return /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file)?.[1] ?? null;
}

/** The script functions on a stack, innermost first: `{ fn, file, pkg }` (V8's
 *  `at f (url:line:col)` and JavaScriptCore's `f@url:line:col` alike). */
export function scriptFrames(stack: string): { fn: string; file: string; line: number | null; pkg: string | null }[] {
  const out: { fn: string; file: string; line: number | null; pkg: string | null }[] = [];
  for (const l of stack.split("\n")) {
    // V8: `at f (declare-scripts/bundle:3:5)`, or for `new Function` code
    // `at f (eval at g (url:1:2), declare-scripts/bundle:3:5)`; JavaScriptCore: `f@declare-scripts/bundle:3:5`
    const loc = /(declare-scripts(?:\/bundle)?):(\d+):\d+\)?\s*$/.exec(l);
    if (loc === null) continue;
    const name = /^\s*at (.*?) \(/.exec(l)?.[1] ?? /^([^@\s]*)@/.exec(l)?.[1] ?? "";
    const m = [l, name, loc[1], loc[2]];
    const at = scriptFileAt(m[2], Number(m[3]) - 1);
    const file = at?.file ?? "the program's script";
    // V8 names an unnamed function in `new Function` code `eval`: no name
    // V8 adds an alias for a function called as a property: `f [as fn]`
    const fn = (m[1] ?? "").replace(/\s*\[as [^\]]*\]$/, "").replace(/^(async |new |Object\.)/, "").replace(/^.*\./, "");
    out.push({ fn: fn === "" || fn === "eval" || fn === "anonymous" || fn === "<anonymous>" ? "" : fn, file, line: at?.line ?? null, pkg: packageOf(file) });
  }
  return out;
}
