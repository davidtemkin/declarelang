// The production error-prose strip (tools/internal/error-codes.mjs).
//
// A shipped app carries every DeclareError message it can throw as a string
// literal — esbuild minifies names, never string contents. In a production
// build each message becomes `[Declare E42] <its runtime values>`: the throw,
// the position and every interpolated value survive, and `declare-help E42`
// gives the sentence back. Dev builds keep the prose.
//
// What these pin: the transform is faithful (values kept, prose gone, codes
// stable), the boundaries hold (dev untouched, app-renderable text untouched,
// concatenated and multiline literals left alone), and the round trip works
// (a stripped runtime throws a code the catalog can expand).

import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { stripSource, skeletonOf, codeFor, findMessages, catalogFor, HOST_SOURCES, runtimeCatalog, RUNTIME_FOLDERS } from "../tools/internal/error-codes.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

await test("a message becomes its code plus the values it interpolated — nothing computed is lost", () => {
  const src = 'throw new DeclareError(`${a}.${b} is already bound (by ${c.label}) — drop one`);';
  const { src: out, entries } = stripSource(src);
  assert.equal(entries.length, 1);
  assert.match(out, /\[Declare E[0-9A-F]{6}\]/, "the code is in the emitted literal");
  assert.ok(out.includes("${a}"), "value kept");
  assert.ok(out.includes("${b}"), "value kept");
  assert.ok(out.includes("${c.label}"), "value kept");
  assert.ok(!out.includes("already bound"), "prose gone");
  assert.ok(!out.includes("drop one"), "prose gone");
});

await test("the code is the message's identity — stable across values, different when reworded", () => {
  const a = codeFor(skeletonOf("`${x} is not a component`"));
  const b = codeFor(skeletonOf("`${somethingElse} is not a component`"));
  assert.equal(a, b, "same sentence, different value expressions → one code");
  const c = codeFor(skeletonOf("`${x} is not a COMPONENT`"));
  assert.notEqual(a, c, "reworded message → a new code (it is a different message)");
  assert.match(a, /^E[0-9A-F]{6}$/);
});

await test("nested templates inside a hole survive whole (the shape-resolve case)", () => {
  const src = 'new DeclareError(`${n} names no schema — ${t > 0 ? `declared: ${list.join(", ")}` : "none"} here`)';
  const { src: out } = stripSource(src);
  assert.ok(out.includes('${t > 0 ? `declared: ${list.join(", ")}` : "none"}'), "the whole hole came through: " + out);
  assert.ok(!out.includes("names no schema"), "outer prose gone");
});

await test("the boundaries: concatenated, multiline, and non-Declare messages are left alone", () => {
  // a literal that is only PART of the argument (prose follows via +) — coding
  // it would spend a code and ship the sentence anyway
  const concat = 'console.error("[Declare] " + buildMessage(x));';
  assert.equal(stripSource(concat).entries.length, 0, "concatenated literal skipped");
  // a plain Error is app-renderable text (a DataSource's .error) — never coded
  const plain = 'throw new Error(`the response does not match the schema — ${err}`);';
  assert.equal(stripSource(plain).entries.length, 0, "plain Error untouched");
  // ordinary logging is not a diagnostic
  const log = 'console.error(`some ordinary log about ${x}`);';
  assert.equal(stripSource(log).entries.length, 0, "non-[Declare] console.error untouched");
  // a multiline literal is left rather than mangled
  const multi = "throw new DeclareError(`line one\nline two ${x}`);";
  assert.equal(stripSource(multi).entries.length, 0, "multiline skipped");
});

await test("a [Declare] diagnostic IS coded (the contained-report path)", () => {
  const src = 'console.error(`[Declare] ${phase} a replicated ${n} instance threw: ${e}`);';
  const { src: out, entries } = stripSource(src);
  assert.equal(entries.length, 1, "coded");
  assert.ok(out.includes("${phase}") && out.includes("${e}"), "values kept");
  assert.ok(!out.includes("replicated"), "prose gone");
  // the warning level is the same report (it shipped as prose until 2026-09-15)
  const warn = stripSource('console.warn(`[Declare] app.postToHost("${topic}"): this app is not linked to a host island — message dropped`);');
  assert.equal(warn.entries.length, 1, "console.warn coded");
  assert.ok(!warn.src.includes("island"), "prose gone");
});

await test("no [Declare] sentence survives a production build — the rule, enforced over the whole runtime", async () => {
  // slim off, so every runtime module a program could reach is in the bundle;
  // DOM and canvas, so each backend's own reports are too. What may remain is a
  // bare "[Declare] " prefix joined to a coded builder's return — never words.
  const { buildProduction } = await import("../tools/declarec.mjs");
  const src = `App [ width = 100, Text [ text = "a" ] ]`;
  for (const render of ["dom", "canvas"]) {
    const out = await buildProduction(src, { slim: false, render });
    assert.ok(out.ok, `${render} build failed`);
    const app = out.files.find((f) => f.name.startsWith("app.")).contents;
    const prose = [...app.matchAll(/[`"']\[Declare\](?! E[0-9A-F]{6}\])\s*[^`"'\s][^`"']{0,60}/g)].map((m) => m[0]);
    assert.deepEqual(prose, [], `${render}: diagnostic prose ships — write it as new DeclareError / console.error|warn("[Declare] …") / diag\`…\` (CONTRIBUTING.md, Diagnostics)`);
    assert.ok(!/[`"']\[declare\]/.test(app), `${render}: a lowercase [declare] report escapes the strip — spell it [Declare]`);
  }
});

await test("a diag-tagged sentence is coded — the helper-borne diagnostic — and stays a template", () => {
  // the shape tsc emits: tag, a space, the literal
  const ret = 'function why(a, b) { return diag `${a} declares no baseline — ${b} aligns children by the baseline each declares`; }';
  const r1 = stripSource(ret);
  assert.equal(r1.entries.length, 1, "a builder's return is coded");
  assert.ok(/return diag `\[Declare E[0-9A-F]{6}\] \$\{a\}, \$\{b\}`/.test(r1.src), "tag kept, values kept, prose gone: " + r1.src);
  // no holes at all: a tag must still be followed by a TEMPLATE, never a string
  const bare = 'const COLOR = diag`a Color (a name like navy, #RGB, or null)`;';
  const r2 = stripSource(bare);
  assert.equal(r2.entries.length, 1);
  assert.ok(/diag`\[Declare E[0-9A-F]{6}\]`/.test(r2.src), "a hole-less tagged site stays a template: " + r2.src);
  // an argument to a helper — the err(…)/fail(…) shape
  const arg = 'return fail(FILL, diag`a stop is stop(offset, color) — offset 0…1, color a Color`);';
  assert.equal(stripSource(arg).entries.length, 1, "a helper argument is coded");
  // the tag is the author's word: an untagged helper argument is still left alone
  const untagged = 'return fail(FILL, `a stop is stop(offset, color)`);';
  assert.equal(stripSource(untagged).entries.length, 0, "untagged prose through a helper is not guessed at");
});

await test("the catalog covers the runtime and answers by code", () => {
  const catalog = catalogFor(resolve(ROOT, "runtime/src"));
  const codes = Object.keys(catalog);
  assert.ok(codes.length > 150, `the runtime carries many coded messages, got ${codes.length}`);
  for (const c of codes) assert.match(c, /^E[0-9A-F]{6}$/);
  // every entry names where it is thrown and what it says
  const sample = catalog[codes[0]];
  assert.ok(sample.message.length > 0 && /\.ts$/.test(sample.file) && sample.line > 0);
});

await test("the committed model carries the catalog — declare-help's source", () => {
  const model = JSON.parse(readFileSync(resolve(ROOT, "docs/declare-model.json"), "utf8"));
  const runtimeErrors = model.spine?.runtimeErrors;
  assert.ok(runtimeErrors !== undefined, "spine.runtimeErrors exists");
  const n = Object.keys(runtimeErrors).length;
  assert.ok(n > 150, `catalog is published, got ${n}`);
  // and it agrees with a fresh scan (derive keeps it fresh; this is the gate)
  const fresh = { ...catalogFor(resolve(ROOT, "browser"), (n) => HOST_SOURCES.includes(n)), ...runtimeCatalog(ROOT) };
  assert.deepEqual(
    Object.keys(runtimeErrors).sort(),
    Object.keys(fresh).sort(),
    "the committed catalog matches the runtime's messages — run `npm run derive`"
  );
});

await test("every real runtime message round-trips: strip → code → catalog", () => {
  const catalog = catalogFor(resolve(ROOT, "runtime/src"));
  const src = readFileSync(resolve(ROOT, "runtime/src/data.ts"), "utf8");
  const { entries } = stripSource(src);
  assert.ok(entries.length > 5, "data.ts has coded messages");
  for (const e of entries) {
    assert.ok(catalog[e.code] !== undefined, `${e.code} is in the catalog`);
    assert.equal(catalog[e.code].message, e.message, "same sentence both ways");
  }
});

await test("the strip shrinks the runtime it touches (the whole point)", () => {
  let before = 0, after = 0;
  for (const f of ["data.ts", "engine/objects.ts", "engine/lower.ts", "engine/place-pass.ts"]) {
    const src = readFileSync(resolve(ROOT, "runtime/src", f), "utf8");
    before += src.length;
    after += stripSource(src).src.length;
  }
  assert.ok(after < before, `stripped sources are smaller (${before} → ${after})`);
});

await test("every code a build can print is answered: the catalog reads every folder the build codes", async () => {
  const { readdirSync } = await import("node:fs");
  const answered = new Set(readFileSync(resolve(ROOT, "docs/declare-model.json"), "utf8").match(/\bE[0-9A-F]{6}\b/g));
  const missing = [];
  for (const d of RUNTIME_FOLDERS) for (const f of readdirSync(resolve(ROOT, "runtime/dist", d)).filter((n) => n.endsWith(".js"))) {
    for (const e of stripSource(readFileSync(resolve(ROOT, "runtime/dist", d, f), "utf8")).entries) {
      if (!answered.has(e.code)) missing.push(`${d}/${f}: ${e.code} ${e.message.slice(0, 60)}`);
    }
  }
  assert.deepEqual(missing, []);
});

await test("declarec --debug keeps the sentences, and the bridge; a production build codes them", async () => {
  const { spawnSync } = await import("node:child_process");
  const { readdirSync, mkdtempSync, writeFileSync, mkdirSync } = await import("node:fs");
  const base = resolve(ROOT, "declare-cache/tmp/agent"); mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(base + "/codes-");
  writeFileSync(dir + "/a.declare", `App [ width = 100, height = 40, Text [ text = "x" ] ]`);
  const js = (...flags) => {
    const out = dir + "/out" + flags.length;
    const r = spawnSync("node", [resolve(ROOT, "tools/declarec.mjs"), dir + "/a.declare", "-o", out, ...flags], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(out + "/" + readdirSync(out).find((f) => /^app\..*\.js$/.test(f)), "utf8");
  };
  const dev = js("--debug"), prod = js();
  assert.ok(!/\[Declare E[0-9A-F]{6}\]/.test(dev), "a debug build says sentences");
  assert.ok(/constraint cycle/.test(dev) && !/constraint cycle/.test(prod));
  assert.ok(/\[Declare E[0-9A-F]{6}\]/.test(prod), "a production build says codes");
});

summarize("error-codes");
