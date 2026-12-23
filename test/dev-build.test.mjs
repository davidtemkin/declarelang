// test/dev-build.test.mjs — what may differ between a development page and a production build is
// the list in tools/internal/dev-build.mjs, and nothing else.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { test, summarize } from "./harness.mjs";
import { webFlags, PRODUCTION_ONLY, STEPS, ENTRY_IMPORTS, WALKED_FOR } from "../tools/internal/dev-build.mjs";
import { bootBuildOptions } from "../tools/internal/build-boot.mjs";
import { buildProduction } from "../tools/declarec.mjs";
import { runWrapper } from "../browser/serve-core.js";
import { CAPABILITIES } from "../compiler/dist/capabilities.js";
import { CLASS_MODULES } from "../runtime/dist/engine/classes.js";
import { walkedFor } from "./dev-build-walk.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const sources = (dir, ext) => readdirSync(path.join(ROOT, dir), { recursive: true }).map(String).filter((f) => f.endsWith(ext) && !f.endsWith(".d.ts")).map((f) => path.join(dir, f));
const RUNTIME = sources("runtime/src", ".ts"), HOST = sources("browser", ".js");
const rel = (f) => path.relative(ROOT, path.resolve(ROOT, f)).split(path.sep).join("/");
console.log("a development page and a production build");

const opts = bootBuildOptions({ write: false, metafile: true });
const page = Object.keys((await build(opts)).metafile.inputs).map(rel);
const BUILDS = [];
for (const app of ["calendar", "desktop"]) {
  const dir = path.join(ROOT, "apps", app);
  BUILDS.push({ app, ...(await buildProduction(readFileSync(path.join(dir, `${app}.declare`), "utf8"), { name: app, originDir: dir })) });
}

await test("both bundles take their flags from the one list, and every flag is on it", () => {
  assert.deepEqual(opts.define, webFlags("page"));
  const listed = new Set([...Object.keys(webFlags("page")), ...Object.keys(webFlags("build", { accessibility: true, renderer: "DomBackend" }))]);
  const sidecar = new Set(["__DECLARE_KERNEL_FILE__", "__DECLARE_KERNEL_BYTES__"]);   // (read only where __DECLARE_INLINE_KERNEL__ is false: neither bundle)
  for (const f of [...RUNTIME, ...HOST]) for (const [flag] of read(f).matchAll(/__DECLARE_[A-Z_]+__/g)) assert.ok(listed.has(flag) || sidecar.has(flag), `${f} reads ${flag}, which webFlags does not list`);
  for (const f of ["tools/declarec.mjs", "tools/internal/build-boot.mjs"]) assert.ok(!/__DECLARE_[A-Z_]+__\s*:/.test(read(f)), `${f} sets a flag itself: webFlags does`);
});

await test("every line that asks whether this is production is listed", () => {
  const found = {};
  for (const f of [...RUNTIME, ...HOST]) {
    const n = read(f).split("\n").filter((l) => l.includes("__DECLARE_PRODUCTION__") && !/^\s*(\/\/|\*)/.test(l)).length;
    if (n > 0) found[rel(f)] = n;
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(PRODUCTION_ONLY).map(([f, [n]]) => [f, n])), "a line that behaves otherwise in a build: say in PRODUCTION_ONLY what a build leaves out there");
});

await test("nothing but the loader of built bodies asks whether a body was built", () => {
  // (the token a built body is named by begins with a NUL: a decision made on it is made in a build alone)
  const asks = [...RUNTIME, ...HOST].filter((f) => /charCodeAt\(0\)\s*[!=]==?\s*0\b|["'`]\\0|\\u0000|\\x00/.test(read(f)) && /charCodeAt\(0\)\s*[!=]==?\s*0\b/.test(read(f))).map(rel);
  assert.deepEqual(asks, [STEPS.bodies[0]]);
});

await test("a build starts as a development page does: its entry only hands the program to the one boot", () => {
  const classes = new Set(Object.values(CLASS_MODULES).map((m) => "runtime/dist/" + m));
  for (const b of BUILDS) {
    const [, entry] = Object.entries(b.metafile.inputs).find(([f]) => f.endsWith(".entry.js"));
    for (const i of entry.imports.filter((i) => !i.external)) assert.ok(ENTRY_IMPORTS.includes(rel(i.path)) || classes.has(rel(i.path)), `${b.app}: the build's entry imports ${rel(i.path)}`);
    assert.ok(entry.imports.some((i) => rel(i.path) === "browser/boot-page.js"), `${b.app}: the build boots through browser/boot-page.js`);
  }
});

await test("a build carries no module a development page does not", () => {
  const has = new Set([...page, "runtime/dist/stand-in.js", "runtime/dist/kernel-js.js"]);   // (what a stand-in refuses with; the kernel a page has beside its bundle)
  for (const b of BUILDS) for (const f of Object.entries(Object.values(b.metafile.outputs)[0].inputs).filter(([f, i]) => i.bytesInOutput > 0 && !f.endsWith(".entry.js")).map(([f]) => rel(f))) assert.ok(has.has(f), `${b.app}: ${f} runs only in a build`);
  // (…and a module replaced by a stand-in is one the capabilities name)
  assert.ok(existsSync(path.join(ROOT, STEPS.capabilities[0])) && CAPABILITIES.length > 0);
});

await test("a build's page is the page every host writes", () => {
  // what is a producer's own: the title, the script that boots, and the fonts asked for early
  const own = (html) => html.replace(/<title>.*?<\/title>\n/, "").replace(/<script type="module">[\s\S]*?<\/script>\n?/, "").replace(/<link rel="preload" as="font"[^>]*>\n/g, "").trim();
  for (const b of BUILDS) {
    const html = String(b.files.find((f) => f.name === "index.html").contents);
    const color = /background:(#[0-9a-f]+)/.exec(html)?.[1] ?? null;
    assert.equal(own(html), own(runWrapper({ name: b.app, bootUrl: "x", main: "x", pageColor: color })));
  }
});

await test("the two have been used side by side since what differs last changed", () => {
  const was = JSON.parse(read("test/dev-build-walked.json")), now = walkedFor();
  const changed = WALKED_FOR.filter((f) => was.files[f] !== now[f]);
  assert.deepEqual(changed, [], "run `node test/dev-build-walk.mjs --record` (some minutes): it uses every app as its development page and as its build, side by side, and records that they are the same");
});

summarize("a development page and a production build");
