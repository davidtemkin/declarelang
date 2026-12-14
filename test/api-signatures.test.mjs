// api-signatures — the methods the compiler declares by hand for a program to call
// (compiler/src/scaffold.ts LANGUAGE_API) take the parameters the runtime's own
// methods take. The two are written separately, and a parameter added to one and
// not the other is a documented call the compiler refuses (or an undocumented one
// it lets through). Compared by count, read with TypeScript's own parser from the
// engine's class tables.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { test, summarize } from "./harness.mjs";
import { LANGUAGE_API } from "../compiler/dist/scaffold.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLASSES = join(ROOT, "runtime/src/classes");

/** method arity per class, from the engine's class tables: each `defineClass("Name", Base, { methods:
 *  { name: (h, …params) => … } })` in runtime/src/classes, the handle first and not counted */
function runtimeMethods() {
  const out = new Map();
  const unwrap = (e) => { while (e && (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression?.(e))) e = e.expression; return e; };
  for (const f of readdirSync(CLASSES).filter((n) => n.endsWith(".ts"))) {
    const src = ts.createSourceFile(f, readFileSync(join(CLASSES, f), "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "defineClass" && n.arguments.length >= 3
        && ts.isStringLiteral(n.arguments[0]) && ts.isObjectLiteralExpression(n.arguments[2])) {
        const methods = n.arguments[2].properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(src) === "methods");
        if (methods !== undefined && ts.isObjectLiteralExpression(methods.initializer)) {
          const m = out.get(n.arguments[0].text) ?? new Map();
          for (const prop of methods.initializer.properties) {
            if (!ts.isPropertyAssignment(prop)) continue;
            const fn = unwrap(prop.initializer);
            if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) continue;
            const ps = fn.parameters.slice(1);
            const name = prop.name.getText(src).replace(/^["']|["']$/g, "");
            // (a trailing rest is how a method tells an argument given from one left out — hostProvided's
            // fallback, exposed's default: one optional parameter)
            m.set(name, { min: ps.filter((p) => p.questionToken === undefined && p.initializer === undefined && p.dotDotDotToken === undefined).length, max: ps.length });
          }
          out.set(n.arguments[0].text, m);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  return out;
}

/** method arity from one scaffold member line, e.g. "  scrollTo(y: number, glide?: …): void;" */
function scaffoldMethod(line) {
  const src = ts.createSourceFile("x.ts", `declare class X {\n${line}\n}`, ts.ScriptTarget.Latest, true);
  const cls = src.statements[0];
  const mem = cls.members[0];
  if (mem === undefined || !ts.isMethodDeclaration(mem) || !ts.isIdentifier(mem.name)) return null;
  const ps = mem.parameters;
  return { name: mem.name.text, min: ps.filter((p) => p.questionToken === undefined && p.initializer === undefined && p.dotDotDotToken === undefined).length, max: ps.some((p) => p.dotDotDotToken) ? Infinity : ps.length };
}

await test("every hand-declared method takes the parameters its runtime method takes", () => {
  const rt = runtimeMethods();
  const drift = [];
  let compared = 0;
  for (const [cls, lines] of Object.entries(LANGUAGE_API)) {
    const methods = rt.get(cls);
    if (methods === undefined) continue;
    // overloads: the widest reading, as for the runtime's
    const declared = new Map();
    for (const line of lines) {
      const s = scaffoldMethod(line);
      if (s === null) continue;
      const cur = declared.get(s.name);
      declared.set(s.name, cur === undefined ? s : { name: s.name, min: Math.min(cur.min, s.min), max: Math.max(cur.max, s.max) });
    }
    for (const s of declared.values()) {
      const r = methods.get(s.name);
      if (r === undefined) continue;
      compared++;
      if (s.max !== r.max || s.min !== r.min) drift.push(`${cls}.${s.name}: compiler takes ${s.min}–${s.max}, runtime ${r.min}–${r.max}`);
    }
  }
  assert.ok(compared > 20, `compared ${compared} methods — the reader found the classes`);
  assert.deepEqual(drift, []);
});

summarize("api-signatures");
