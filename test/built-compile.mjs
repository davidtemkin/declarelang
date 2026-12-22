// compileProgram, answering with the program as a build ships it (built-form.mjs says why).
import { transformSync } from "esbuild";
import * as real from "../compiler/dist/declarec.js";
import { precompileBodies, compactValue } from "../tools/declarec.mjs";
import { providePrecompiled } from "../runtime/dist/expr.js";
import { hydrateProgram } from "../runtime/dist/hydrate.js";

export * from "../compiler/dist/declarec.js";

// A page has one built program, its bodies numbered from 0; a test process has many. Each program's
// numbers here follow the last one's, so a body's token names one body in the process as in a page.
const PROGRAMS = [];   // { at, count, make }
const SCRIPTS = [], KEYED = [];
const all = ($d, $s) => ({ map: (wrap) => {
  const built = new Map();
  return new Proxy([], { get(_, key) {
    const n = Number(key), p = PROGRAMS.find((x) => n >= x.at && n < x.at + x.count);
    if (p === undefined) return undefined;
    if (!built.has(p)) built.set(p, p.make($d, $s).map((f, i) => wrap(f, p.at + i)));
    return built.get(p)[n - p.at];
  } });
} });
function renumber(v, bodies, scripts) {
  const moved = (t, by) => typeof t === "string" && t.charCodeAt(0) === 0 ? "\u0000" + (Number(t.slice(1)) + by) : t;
  for (const s of v.scripts ?? []) s.src = moved(s.src, scripts);
  const walk = (x) => {
    if (x === null || typeof x !== "object") return;
    if (x.kind === "code") x.src = moved(x.src, bodies);
    if (Array.isArray(x.methods)) for (const m of x.methods) if (m !== null && typeof m === "object") m.body = moved(m.body, bodies);
    for (const k of Object.keys(x)) if (k !== "scripts") walk(x[k]);
  };
  walk(v);
}

export async function compileProgram(source, opts) {
  const b = await real.compileProgram(source, opts);
  if (!b.program) return b;
  const shipped = JSON.parse(JSON.stringify(b.program)), made = {};
  const js = await precompileBodies(shipped, made);
  if (js === null) return b;   // (a script that imports modules ships as text)
  const at = PROGRAMS.length === 0 ? 0 : PROGRAMS.at(-1).at + PROGRAMS.at(-1).count, scriptsAt = SCRIPTS.length;
  new Function("providePrecompiled", transformSync(js, { minify: true }).code)((make, scripts, keyed) => {
    PROGRAMS.push({ at, count: made.fns.length, make });
    SCRIPTS.push(...scripts); KEYED.push(...keyed.map((k) => k + at));
  });
  renumber(shipped, at, scriptsAt);
  providePrecompiled(all, SCRIPTS, KEYED);
  return { ...b, program: hydrateProgram(JSON.parse(JSON.stringify(shipped, compactValue))) };
}
