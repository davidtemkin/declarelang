// test/schema-completeness.test.mjs — every reactive slot a runtime component
// publishes is DECLARED in its schema.
//
// A runtime component is described twice: `defineAttributes(Class, { … })`
// creates the reactive cells, and `schema.ts` declares the typed surface. Two
// hand-maintained tables for one set of facts, and nothing compared them — so a
// slot could exist, be readable in a constraint, be taught in the guide, and be
// absent from every generated artifact at the same time.
//
// That is not hypothetical. `DataSource` published `status`, `error` and (as of
// 2026-08-03) `statusCode`/`errorBody` while declaring only its five settable
// attributes. `declare-model.json` is generated from the schemas and is what
// `skill/SKILL.md` calls "the single authority for these details" — so the
// reference denied attributes `declare.md` §7 and `guide/14-data.md` teach, and
// an agent reading the authority concluded they did not exist. The stated reason
// was a comment claiming read-only means omit, which is false for every other
// class in the file: `readOnly` exists precisely so a computed slot can be both
// declared and unsettable, as `View.hovered` and `Stream.status` are.
//
// NOT COVERED, deliberately: classes written in Declare (`library/*.declare` and
// any user class). They cannot have this defect — a `.declare` class declares its
// attributes in exactly one place, its own source, so there is no second table to
// fall out of step with. The duplication is specific to runtime components. The
// library's documentation debt is real and separate; this gate is about existence,
// not prose.
import ts from "typescript";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test, summarize } from "./harness.mjs";
import { SCHEMAS } from "../runtime/dist/schema.js";

/** Slots that are MACHINERY, not surface — a reactive cell exists so the runtime
 *  can react to it, which is not the same as being an attribute. Each entry is a
 *  claim that no program reads it; if one starts to, delete the line and declare
 *  the slot. The test below also fails on a STALE entry, so this cannot become a
 *  place where real omissions go to hide. */
const EXEMPT = new Map([
  ["App.demoSources", "an interim host channel the docs app reads (schema.ts notes this)"],
  ["App.liveReport", "same — the last live recompile's rendered report"],
  ["View.exposes", "declared on App, the only class a program may set it on (what a tenant offers up); the runtime stores it on View"],
  ["Layout.view", "declared to the type checker in scaffold.ts LANGUAGE_API (what place() is written against) and taught in laid()'s prose; the schema keeps a layout's settable attributes"],
]);

const CLASSES = "runtime/src/classes";

/** Every attribute name reachable on a schema, walking its base chain. */
function declared(schema) {
  const out = new Set();
  for (let c = schema; c !== null && c !== undefined; c = c.base) for (const k of Object.keys(c.attrs)) out.add(k);
  return out;
}

/** What the runtime actually publishes: each engine class's attribute table, `defineClass("Name",
 *  Base, { attrs: { name: { … }, … } })` (runtime/src/classes), read with TypeScript's parser. A `$`
 *  name is machinery by construction — a program cannot declare one, and no reference lists it — so
 *  it is not surface and needs no exemption. */
function published() {
  const out = new Map();
  const add = (cls, name) => out.set(cls, (out.get(cls) ?? new Set()).add(name));
  for (const f of readdirSync(CLASSES).filter((n) => n.endsWith(".ts"))) {
    const src = ts.createSourceFile(f, readFileSync(`${CLASSES}/${f}`, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "defineClass" && n.arguments.length >= 3
        && ts.isStringLiteral(n.arguments[0]) && ts.isObjectLiteralExpression(n.arguments[2])) {
        const attrs = n.arguments[2].properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(src) === "attrs");
        if (attrs !== undefined && ts.isObjectLiteralExpression(attrs.initializer)) {
          for (const p of attrs.initializer.properties) {
            if (!ts.isPropertyAssignment(p)) continue;
            const name = p.name.getText(src).replace(/^["']|["']$/g, "");
            if (!name.startsWith("$")) add(n.arguments[0].text, name);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  return out;
}

await test("the reader finds the engine's classes (a reader that finds none would pass everything)", () => {
  const live = published();
  assert.ok(live.size > 15 && (live.get("View")?.size ?? 0) > 50, `found ${live.size} classes, View with ${live.get("View")?.size ?? 0} attributes`);
});

await test("every published runtime slot is declared in its schema", () => {
  const missing = [];
  for (const [cls, names] of published()) {
    const schema = SCHEMAS[cls];
    if (schema === undefined) continue;             // not a documented component
    const known = declared(schema);
    for (const name of names) {
      if (known.has(name) || EXEMPT.has(`${cls}.${name}`)) continue;
      missing.push(`${cls}.${name}`);
    }
  }
  assert.deepEqual(missing, [],
    `these slots are live but declared nowhere, so they reach no generated reference.\n` +
    `      Add them to the schema's attrs — and to readOnly if a constraint may read but not set them\n` +
    `      (that is what the field is for; omitting a slot because it is read-only is the mistake\n` +
    `      this gate exists to catch). If one is genuinely machinery, add it to EXEMPT with a reason.\n` +
    `      Missing: ${missing.join(", ")}`);
});

await test("no EXEMPT entry has gone stale", () => {
  // An exemption outlives its reason silently, and then the list is where real
  // omissions hide. Each one must still name a slot that is still published and
  // still undeclared — otherwise the line is noise and should go.
  const live = published();
  const stale = [];
  for (const key of EXEMPT.keys()) {
    const [cls, name] = key.split(".");
    const isPublished = live.get(cls)?.has(name) === true;
    const isDeclared = SCHEMAS[cls] !== undefined && declared(SCHEMAS[cls]).has(name);
    if (!isPublished) stale.push(`${key} — no longer published`);
    else if (isDeclared) stale.push(`${key} — now declared, so the exemption is dead`);
  }
  assert.deepEqual(stale, [], `stale exemptions: ${stale.join("; ")}`);
});

// The attribute-prose check MOVED (2026-08-05) to the completeness registry,
// tools/internal/doc/surfaces.mjs, where every "is the public surface documented"
// question now lives in one enumerable list. It is not lost and not weakened — it
// covers both tiers there. What stays HERE is the different invariant this file was
// built for: the runtime's published surface being fully DECLARED in its schema,
// which is upstream of documentation and fails even when the docs are perfect.

summarize("schema-completeness");
