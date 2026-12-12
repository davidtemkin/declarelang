// projcensus — of the work a program does, how much a KERNEL-FIRST runtime could keep
// in the kernel, and how much would still call out to JavaScript: classified against
// the PROJECTED kernel (not today's bytecode), weighted by how often each thing ran.
//
//   node bench/harness/projcensus.mjs <app> [<profile.json>]
//
// The projected kernel's repertoire (what it would execute with no JS call):
//   - numbers, booleans, null, colours, enum tokens; interned STRINGS: literals,
//     templates, concatenation, comparison and the common string/number methods
//     (toUpperCase, slice, padStart, toFixed, …), String()/Number()
//   - reads through handles: this/parent/app/classroot member chains, a view's own
//     attributes by bare name, data paths (`:label`, `:@`), provided values, `?.`
//   - arithmetic, comparison, logic, `??`, the conditional, Math.*
//   - a block of `const` bindings, `if` and `return` (let-bound, no loops)
//   - script CONSTANTS (folded at compile time) and constant object/array literals
//   - the runtime's own rules: measured sizes (with the measurer a cached callout),
//     layouts, placement, springs, visibility, and the pushes (style, accessibility,
//     hover reach, page size) as DOM operations the kernel emits
// What still CALLS OUT: the program's own functions and methods, array methods that
// take a function (map, filter, reduce, find, some, every, sort, join), objects and
// arrays built per run, arrow functions, `new`, Date/Intl/JSON/locale formatting,
// loops, a replication's reconcile, change hooks, and every HANDLER.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TREE = path.resolve(HERE, "../..");
const { parseProgram, parseLibrary } = await import(path.join(TREE, "runtime/dist/parser.js"));

const STRING_METHODS = new Set(["toUpperCase", "toLowerCase", "trim", "trimStart", "trimEnd", "slice", "substring", "substr", "padStart", "padEnd", "includes", "startsWith", "endsWith", "charAt", "indexOf", "lastIndexOf", "repeat", "replace", "replaceAll", "concat", "toFixed", "toString", "toPrecision", "at", "localeCompare"]);
const CALLOUT_METHODS = new Set(["map", "filter", "reduce", "find", "findIndex", "some", "every", "sort", "join", "forEach", "flatMap", "split", "toLocaleString", "toLocaleDateString", "toLocaleTimeString"]);
const KERNEL_FUNCS = new Set(["String", "Number", "Boolean", "isNaN", "isFinite", "parseInt", "parseFloat", "provided", "__data"]);

/** One body → null (kernel) or the reason it calls out. */
function classify(src, scriptFns, scriptConsts) {
  // data paths → a placeholder call the classifier knows (`:label`, `:a.b`, `:@`, `:items[]`)
  const pre = src.replace(/(^|[\s(,\[!+\-*/%<>=?&|{:])\:(@|[A-Za-z_$][\w$]*(?:\.[\w$]+)*)(\[\])?/g, (m, a, p) => `${a}__data("${p}")`);
  const statements = /;|\breturn\b|\bconst\b|\blet\b|\bif\s*\(/.test(pre);
  const text = statements ? `(() => {${pre}})` : `(${pre})`;
  const sf = ts.createSourceFile("b.ts", text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  let why = null;
  const out = (w) => { if (why === null) why = w; };
  const constLit = (n) => n === undefined || ts.isLiteralExpression(n) || n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword || n.kind === ts.SyntaxKind.NullKeyword || (ts.isPrefixUnaryExpression(n) && ts.isNumericLiteral(n.operand)) || (ts.isIdentifier(n) && scriptConsts.has(n.text));
  let top = true;
  const visit = (n) => {
    if (why !== null) return;
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      if (statements && top) { top = false; return ts.forEachChild(n, visit); }   // the wrapper this file added
      return out("an arrow function");
    }
    if (ts.isNewExpression(n)) return out("new");
    if (ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) return out("a loop");
    if (ts.isTypeOfExpression(n)) return out("typeof");
    if (ts.isObjectLiteralExpression(n)) {
      if (n.properties.every((p) => ts.isPropertyAssignment(p) && constLit(p.initializer))) return;   // a constant record
      return out("an object built per run");
    }
    if (ts.isArrayLiteralExpression(n)) {
      if (n.elements.every((e) => constLit(e))) return;
      return out("an array built per run");
    }
    if (ts.isCallExpression(n)) {
      const c = n.expression;
      if (ts.isIdentifier(c)) {
        if (KERNEL_FUNCS.has(c.text)) return ts.forEachChild(n, visit);
        if (scriptFns.has(c.text)) return out("a program function");
        return out("a function call (" + c.text + ")");
      }
      if (ts.isPropertyAccessExpression(c) || ts.isPropertyAccessChain?.(c)) {
        const name = c.name.text;
        if (ts.isIdentifier(c.expression) && c.expression.text === "Math") return ts.forEachChild(n, visit);
        if (ts.isIdentifier(c.expression) && /^(Date|Intl|JSON|Object|Array)$/.test(c.expression.text)) return out(`${c.expression.text}.${name}`);
        if (CALLOUT_METHODS.has(name)) return out(name === "toLocaleString" || name.startsWith("toLocale") ? "locale formatting" : "an array method with a function");
        if (STRING_METHODS.has(name)) return ts.forEachChild(n, visit);
        return out("a method call (." + name + ")");
      }
      return out("a call");
    }
    if (ts.isSpreadElement(n) || ts.isSpreadAssignment(n)) return out("a spread");
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return why;
}

function scriptNames(src) {
  const fns = new Set(), consts = new Set();
  for (const m of src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)/g)) fns.add(m[1]);
  for (const m of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(\(|async|function)/g)) fns.add(m[1]);
  for (const m of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*[:=]/g)) if (!fns.has(m[1])) consts.add(m[1]);
  for (const m of src.matchAll(/^\s*theme\s+([A-Za-z_$][\w$]*)/gm)) consts.add(m[1]);
  return { fns, consts };
}

/** Every `{ }` body of a .declare file, keyed `file:line`, classified. */
function bodiesOf(file, rel, into) {
  const src = readFileSync(file, "utf8");
  let prog; try { prog = rel.startsWith("library/") ? parseLibrary(src) : parseProgram(src); } catch { try { prog = parseLibrary(src); } catch { return; } }
  const { fns, consts } = scriptNames(src);
  for (const t of prog.themes?.keys?.() ?? []) consts.add(t);
  let cls = null;
  const visitAttr = (v, name) => {
    if (v?.kind !== "code") return;
    if (cls !== null && name !== undefined) { const ck = `${cls}.${name}`; if (!byClassAttr.has(ck)) byClassAttr.set(ck, classify(v.src, fns, consts)); }
    const key = `${rel}:${v.pos?.line}`;
    const why = classify(v.src, fns, consts);
    const e = into.get(key) ?? { bodies: 0, callout: 0, why: new Map(), sample: "" };
    e.bodies++; if (why !== null) { e.callout++; e.why.set(why, (e.why.get(why) ?? 0) + 1); if (!e.sample) e.sample = v.src.trim().replace(/\s+/g, " ").slice(0, 80); }
    into.set(key, e);
  };
  const walk = (el, top = false) => { for (const a of el.attrs ?? []) visitAttr(a.value, top ? a.name : undefined); for (const d of el.decls ?? []) visitAttr(d.def, top ? d.name : undefined); for (const c of el.children ?? []) walk(c); };
  cls = null; if (prog.root) walk(prog.root);
  for (const c of prog.classes ?? []) { cls = c.name ?? c.body?.tag ?? null; walk(c.body, true); }
  cls = null;
}

const app = process.argv[2];
const profileFile = process.argv[3];
const appDir = path.join(TREE, "apps", app);
const bodies = new Map();
const byClassAttr = new Map();   // "Class.attr" → null (kernel) or the reason
const files = (d) => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? (f === "tests" ? [] : files(p)) : f.endsWith(".declare") ? [p] : []; });
for (const f of files(appDir)) bodiesOf(f, path.relative(appDir, f), bodies);
for (const f of files(path.join(TREE, "library"))) bodiesOf(f, path.relative(TREE, f), bodies);
const mainRel = `${app}.declare`;

// static: the app's own bodies
let sb = 0, sc = 0; const swhy = new Map();
for (const [k, e] of bodies) if (!k.startsWith("library/")) { sb += e.bodies; sc += e.callout; for (const [w, n] of e.why) swhy.set(w, (swhy.get(w) ?? 0) + n); }
console.log(`${app}: ${sb} bodies in the app's own source; ${sb - sc} (${((sb - sc) / sb * 100).toFixed(0)}%) kernel under the projection; callouts by reason: ${[...swhy].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w} ${n}`).join(", ")}`);
if (!profileFile || !existsSync(profileFile)) process.exit(0);

// dynamic: every rule run in the profile, by what it is
const prof = JSON.parse(readFileSync(profileFile, "utf8"));
const RUNTIME_KERNEL = /\(measured\)|Layout|arrangement|sized by|stretched by|= center|= end|%|Spring|visib|\.datapath = :| = :[\w.@]+$|pageExtent|accessibility|textStyle|interaction|reading order|rows in view|follower|reachable/;
const t = { kernel: 0, callout: 0 }; const why = new Map(); const examples = new Map();
const add = (n, kernel, w, ex) => { if (kernel) t.kernel += n; else { t.callout += n; why.set(w, (why.get(w) ?? 0) + n); if (ex && !examples.has(w)) examples.set(w, ex); } };
for (const r of prof.rules ?? []) {
  const n = r.runs ?? 0;
  if (n === 0) continue;
  let src = r.source;
  if (src && /^line \d+$/.test(src)) src = `${mainRel}:${src.slice(5)}`;
  if (src && bodies.has(src)) {
    const e = bodies.get(src);
    // a line with several bodies: their runs split as the bodies do
    const share = n * (e.callout / e.bodies);
    add(n - share, true);
    if (share > 0) add(share, false, [...e.why.keys()][0], e.sample);
    continue;
  }
  // a class-body rule the profile names by class and attribute
  const ca = /^([A-Z][\w]*)(?:\[\])?\.(\w+)$/.exec(r.label.replace(/ \(.*\)$/, ""));
  if (ca && byClassAttr.has(`${ca[1]}.${ca[2]}`)) { const w = byClassAttr.get(`${ca[1]}.${ca[2]}`); add(n, w === null, w ?? undefined, r.label); continue; }
  if (/replication/.test(r.label)) { add(n, false, "a list's reconcile (runtime)"); continue; }
  if (/trackChanges|onChange/.test(r.label)) { add(n, false, "a change hook"); continue; }
  if (r.upkeep != null || RUNTIME_KERNEL.test(r.label)) { add(n, true); continue; }
  add(n, false, "a runtime rule not projected (" + r.label.replace(/app\.[\w.…]+/g, "…").slice(0, 40) + ")");
}
for (const u of prof.upkeep ?? []) add(u.runs ?? 0, true);
const handlerCalls = (prof.handlers ?? []).reduce((s, h) => s + (h.n ?? h.calls ?? h.count ?? 0), 0);
const kernelRuns = prof.kernelRuns ?? 0;
const tot = t.kernel + t.callout;
console.log(`  ran: ${Math.round(tot)} rule runs itemized (+ ${kernelRuns} runs of the kernel's own layouts) · in the projected kernel ${Math.round(t.kernel)} (${(t.kernel / tot * 100).toFixed(1)}%) · calling out ${Math.round(t.callout)} (${(t.callout / tot * 100).toFixed(1)}%) · handler calls ${handlerCalls}`);
for (const [w, n] of [...why].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`    ${String(Math.round(n)).padStart(7)}  ${w}${examples.has(w) ? `   e.g. \`${examples.get(w)}\`` : ""}`);
