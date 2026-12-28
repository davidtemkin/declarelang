// Moving a program to a new release (docs/system-design/migration.md): the "Changes
// to make" a release's notes carry, read by tools/internal/changes.mjs and listed for
// a program by declare-changes; the corpus moved in the same change as the language
// (every Find comes up empty on it); and a program's declareVersion line, checked by
// the compiler.

import assert from "node:assert/strict";
import { test, summarize, tempDir } from "./harness.mjs";
import { readFileSync, readdirSync, statSync, writeFileSync, copyFileSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readChanges, findLines } from "../tools/internal/changes.mjs";
import { releases, plan, writtenFor, nameClashes } from "../tools/declare-changes.mjs";
import { compile } from "../compiler/dist/compile-node.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const all = releases(ROOT);

await test("the reader: an entry's heading, why, Find, before and after, docs and watch-for", () => {
  const [e] = readChanges([
    "# x", "", "## Breaking changes", "", "### `a` → `b`", "Why it changed.", "", "Find: `/\\ba\\(/`", "",
    "```declare-fragment", "A [ a() { } ]", "```", "", "```declare-fragment", "A [ b() { } ]", "```", "",
    "Docs: [One](declare-docs:guide:controls@x) · [`A.b`](declare-docs:A.method.b)", "",
    "Watch for: something quiet.", "", "## After", "", "text",
  ].join("\n"));
  assert.deepEqual({ ...e, docs: e.docs.map((d) => d.href) }, {
    heading: "`a` → `b`", why: "Why it changed.", find: ["/\\ba\\(/"], findLine: " `/\\ba\\(/`", before: "A [ a() { } ]", after: "A [ b() { } ]",
    docs: ["declare-docs:guide:controls@x", "declare-docs:A.method.b"], watch: "something quiet.",
  });
});

await test("a Find is a literal or a regular expression, and may span lines", () => {
  assert.deepEqual(findLines("x(", "a\nx(1)\nb x(2)"), [2, 3]);
  assert.deepEqual(findLines("Keys [", "BrandKeys [ ]\nk: Keys [ ]"), [2], "a name is found whole, not at the end of a longer one");
  assert.deepEqual(findLines(["x(", "y["], "y[\nx(1)\nb"), [1, 2], "a list matches any of its patterns");
  assert.deepEqual(readChanges("## Breaking changes\n### a → b\nWhy.\n\nFind: `Keys [` · `Keys.isDown`\n")[0].find, ["Keys [", "Keys.isDown"]);
  assert.deepEqual(findLines("/A\\s*\\[[^\\]]*\\binput\\(/", "A [\n  input(v) { }\n]"), [1]);
});

await test("every release's entries are complete: why, a before and an after, docs, and a Find that compiles", () => {
  for (const r of all) for (const e of r.entries) {
    const at = `${r.version} '${e.heading}'`;
    assert.ok(e.why !== "", `${at}: a sentence of why`);
    assert.ok(e.before !== null && e.after !== null, `${at}: the before and after fragments`);
    assert.ok(e.docs.length > 0, `${at}: a Docs: line`);
    if (e.findLine !== null) assert.ok(e.find !== null, `${at}: its Find: line names a pattern`);
    for (const f of e.find ?? []) if (f.startsWith("/")) assert.doesNotThrow(() => findLines(f, ""), `${at}: its Find compiles`);
  }
});

await test("every new entry's Find finds its own before, and not its after", () => {
  const model = JSON.parse(readFileSync(join(ROOT, "docs/declare-model.json"), "utf8")).reference;
  const family = (c) => { const out = [c]; for (let i = 0; i < out.length; i++) for (const [id, e] of Object.entries(model)) if (!id.includes(".") && e.extends === out[i]) out.push(id); return out; };
  // (the notes waiting for a number, and every release's after 0.8.2)
  const after082 = (f) => { const [a, b, c] = (/^v(\d+)\.(\d+)\.(\d+)\.md$/.exec(f) ?? []).slice(1).map(Number); return f === "pending.md" || a > 0 || b > 8 || (b === 8 && c > 2); };
  for (const e of readdirSync(join(ROOT, "releases")).filter(after082).flatMap((f) => readChanges(readFileSync(join(ROOT, "releases", f), "utf8")))) {
    if (!e.find) continue;
    assert.ok(findLines(e.find, e.before, family).length > 0, `${e.heading}: its Find misses its own before`);
    assert.deepEqual(findLines(e.find, e.after, family), [], `${e.heading}: its Find finds its own after`);
  }
});

await test("the corpus moved with the language: no release's Find matches the apps, the library or the docs", () => {
  const roots = ["apps", "library", "docs/guide", "docs/declare.md", "docs/operational", "docs/tenets", "skill"];
  const walk = (p) => statSync(p).isDirectory()
    ? readdirSync(p).flatMap((n) => (n === "dist" || n === "node_modules" ? [] : walk(join(p, n))))
    : /\.(declare|md)$/.test(p) ? [p] : [];
  const files = roots.flatMap((r) => walk(join(ROOT, r))).map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const hits = plan({ since: null, files, all }).filter((e) => e.find !== null).flatMap((e) => e.hits.map((h) => `${h.file.slice(ROOT.length + 1)}:${h.line} — ${e.heading}`));
  assert.deepEqual(hits, [], "the corpus still spells an old form");
});

await test("declare-changes on an old program: what applies, in its own files and its includes, its own subclasses too, and nothing from the library", () => {
  const main = join(ROOT, "test/fixtures/migration/old-app.declare");
  const out = execFileSync("node", ["tools/declare-changes.mjs", main, "--since", "0.5.3", "--json"], { cwd: ROOT, encoding: "utf8" });
  const r = JSON.parse(out);
  const applies = Object.fromEntries(r.entries.filter((e) => e.hits.length > 0).map((e) => [e.heading, e.hits.map((h) => `${h.file.split("/").pop()}:${h.line}`)]));
  assert.deepEqual(applies["`onInput` → `commit`"], ["old-app.declare:14"]);
  assert.deepEqual(applies["`input(v)` → `commit(v)` on a control with a value"], ["old-app.declare:10"]);
  assert.deepEqual(applies["`initial` → `value` with a `commit` that keeps the text"], ["old-parts.declare:3"]);
  assert.deepEqual(applies["`commitOn` → `\"each\"` or `\"end\"`"], ["old-parts.declare:3"]);
  // the program's own subclasses are found where the classes they extend are
  assert.deepEqual(applies["A field's `text` → `value`"], ["old-app.declare:13", "old-parts.declare:16"]);
  assert.deepEqual(applies["A control's value from your state → `<->`, or a `commit` beside it"], ["old-app.declare:10", "old-parts.declare:17"]);
  assert.deepEqual(applies["Names a value control now has, declared by your own class"], ["old-parts.declare:7"]);
  assert.equal(r.entries.some((e) => e.hits.some((h) => h.file.includes("/library/"))), false);
});

await test("declare-changes runs through a symlink, as npx runs it from node_modules/.bin", () => {
  const dir = tempDir("declare-changes-bin-");
  symlinkSync(join(ROOT, "tools/declare-changes.mjs"), join(dir, "declare-changes"));
  const out = execFileSync("node", [join(dir, "declare-changes"), "--since", "0.5.3", "--json"], { encoding: "utf8" });
  assert.ok(JSON.parse(out).entries.length > 0, "the list, not silence");
});

await test("a class of the program's own named as a library class now is listed first, at its line, whichever release took the name", () => {
  const files = [{ path: "/p/app.declare", text: "class ChoiceItem extends View [ ]\nclass Mine extends View [ ]\n  schema Slider { }\nApp [ ]\n" }];
  assert.deepEqual(nameClashes(files).map((c) => `${c.name}:${c.line}`), ["ChoiceItem:1", "Slider:3"]);
  const first = plan({ since: "0.7.0", files })[0];
  assert.match(first.heading, /ChoiceItem/);
  assert.deepEqual(first.hits, [{ file: "/p/app.declare", line: 1 }]);
});

await test("--done writes the declareVersion line, once; a migrated program's list starts after it", () => {
  const dir = tempDir("declare-changes-");
  const f = join(dir, "app.declare");
  copyFileSync(join(ROOT, "test/fixtures/migration/old-app.declare"), f);
  execFileSync("node", [join(ROOT, "tools/declare-changes.mjs"), "--done", f], { encoding: "utf8" });
  execFileSync("node", [join(ROOT, "tools/declare-changes.mjs"), "--done", f], { encoding: "utf8" });
  const text = readFileSync(f, "utf8");
  assert.equal(writtenFor(text), VERSION);
  assert.equal(text.match(/declareVersion/g).length, 1);
  assert.equal(plan({ since: writtenFor(text), files: [{ path: f, text }], all }).length, 0);
});

const diags = async (src) => (await compile(src, { originDir: ROOT, mainId: "app.declare" })).diagnostics ?? [];
await test("declareVersion: a newer release is an error, an older one a note naming declare-changes, the same one nothing", async () => {
  const [maj, min] = VERSION.split(".").map(Number);
  const newer = await diags(`declareVersion [ "${maj}.${min + 1}" ]\nApp [ ]`);
  assert.ok(newer.some((d) => d.code === "DECLARE2008" && d.severity === "error"));
  const older = await diags(`declareVersion [ "0.1" ]\nApp [ ]`);
  assert.ok(older.some((d) => d.code === "DECLARE2009" && /declare-changes app\.declare/.test(d.message)));
  const same = await diags(`declareVersion [ "${maj}.${min}" ]\nApp [ ]`);
  assert.equal(same.some((d) => /DECLARE200[89]/.test(d.code)), false);
  const exact = await diags(`declareVersion [ "${VERSION}" ]\nApp [ ]`);
  assert.equal(exact.some((d) => /DECLARE200[89]/.test(d.code)), false);
  // three parts name one release exactly: under a step after it (0.6.4.1) the
  // program is older, and is told so
  const [, , pat] = VERSION.split(".").map(Number);
  const before = await diags(`declareVersion [ "${maj}.${min}.${pat - 1}" ]\nApp [ ]`);
  assert.ok(pat < 1 || before.some((d) => d.code === "DECLARE2009"));
  if (VERSION.split(".").length === 4) {
    const patch = await diags(`declareVersion [ "${maj}.${min}.${pat}" ]\nApp [ ]`);
    assert.ok(patch.some((d) => d.code === "DECLARE2009"), "a step is newer than its patch");
  }
  const twice = await compile(`declareVersion [ "${VERSION}" ]\ndeclareVersion [ "${VERSION}" ]\nApp [ ]`, { originDir: ROOT });
  assert.ok((twice.errors ?? []).length > 0, "a second declareVersion is refused");
});

summarize("changes");
