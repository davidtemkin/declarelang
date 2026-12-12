// The jfblite page on the kernel-first core: the program compiled here, embedded as
// JSON, booted by core/surfaces.ts through the DOM renderer.  node bench/cases/jfblite/core/build.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import * as esbuild from "esbuild";
const root = new URL("../../", import.meta.url).pathname, CASE = process.argv[2], SRC = process.argv[3];
const { compile } = await import(root + "compiler/dist/compile-node.js");
const src = readFileSync(SRC, "utf8");
const r = await compile(src, { originDir: SRC.replace(/[^/]*$/, "") });
if (r.errors.length) throw new Error(r.errors.map((e) => e.message).join("\n"));
const out = root + `bench/dist/${CASE}/${process.env.CORE_OUT ?? "core"}/`;   // CORE_OUT: another page beside it (a variant)
mkdirSync(out, { recursive: true });
const program = JSON.stringify(r.program);
// the programs its islands run (`islands = [ "../calendar/calendar", … ]`), and theirs: compiled
// here, keyed by repository-relative path; each one's files copied beside the page, its asset base
const path = await import("node:path"), { existsSync, readdirSync, cpSync } = await import("node:fs");
const rel = (f) => path.relative(root, f).split(path.sep).join("/");
const PROGS = {}, ASSETS = {};
async function islandsOf(text, dir) {
  // the islands list, and any island's literal `program = "…"`
  const m = /\bislands\s*=\s*\[([^\]]*)\]/.exec(text);
  const names = [...(m === null ? [] : m[1].matchAll(/"([^"]+)"/g)), ...text.matchAll(/\bprogram\s*=\s*"([^"]+)"/g)];
  for (const q of names) {
    const file = path.resolve(dir, q[1] + ".declare"), key = rel(file).replace(/\.declare$/, "");
    if (PROGS[key] !== undefined || !existsSync(file)) continue;
    const t = readFileSync(file, "utf8");
    const c = await compile(t, { originDir: path.dirname(file) + "/" });
    if (c.errors.length) { console.warn("island", key, "did not compile:", c.errors[0].message); continue; }
    PROGS[key] = c.program;
    const fdir = path.dirname(file) + "/", served = "islands/" + rel(fdir) + "/";
    for (const f of readdirSync(fdir)) if (!/\.(declare|html|ts)$/.test(f) && !f.startsWith("BUILD") && f !== "tests") cpSync(fdir + f, out + served + f, { recursive: true });
    ASSETS[key] = served;
    await islandsOf(t, path.dirname(file));
  }
}
await islandsOf(src, path.dirname(SRC));
// a program's demos (a page whose live examples name their program at run time): each one there
{ const demos = path.dirname(SRC) + "/demos/";
  if (existsSync(demos)) for (const f of readdirSync(demos)) {
    if (!f.endsWith(".declare")) continue;
    const key = rel(demos + f).replace(/\.declare$/, "");
    if (PROGS[key] !== undefined) continue;
    try { const c = await compile(readFileSync(demos + f, "utf8"), { originDir: demos }); if (!c.errors.length) { PROGS[key] = c.program; ASSETS[key] = "islands/" + rel(demos) + "/"; } } catch { /* not a whole program */ }
  }
  if (existsSync(demos)) for (const f of readdirSync(demos)) if (!/\.(declare|html|ts)$/.test(f)) cpSync(demos + f, out + "islands/" + rel(demos) + "/" + f, { recursive: true });
}
const DIR = rel(path.dirname(SRC) + "/") + "/";
// CORE_FLAGS=a,b: globals the runtime reads at load (\`__coreNoNative\`…), set before it loads (A/B)
writeFileSync(out + "flags.gen.js", (process.env.CORE_FLAGS ?? "").split(",").filter(Boolean).map((f) => `globalThis.${f} = true;`).join("\n") + "\n");
writeFileSync(out + "entry.gen.js", `
import "./flags.gen.js";
import { hydrateProgram } from ${JSON.stringify(root + "runtime/dist/hydrate.js")};
import { bootCoreSurfaces } from ${JSON.stringify(root + "runtime/dist/core/surfaces.js")};
import { domRenderer } from ${JSON.stringify(root + "runtime/dist/core/dom-renderer.js")};
import ${JSON.stringify(root + "runtime/dist/core/fallback.js")};
import { kernelReady } from ${JSON.stringify(root + "runtime/dist/reactive.js")};
const PROGRAM = hydrateProgram(${program});
await kernelReady();
const PROGRAMS = { ${Object.entries(PROGS).map(([k, p]) => JSON.stringify(k) + ": hydrateProgram(" + JSON.stringify(p) + ")").join(", ")} };
const ASSETS = ${JSON.stringify(Object.fromEntries(Object.entries(ASSETS).map(([k, v]) => [k, "/" + CASE + "/" + (process.env.CORE_OUT ?? "core") + "/" + v])))};
window.__app = bootCoreSurfaces(PROGRAM, document.getElementById("host"), domRenderer(), { programs: PROGRAMS, dir: ${JSON.stringify(DIR)}, assets: ASSETS });
`);
await esbuild.build({ entryPoints: [out + "entry.gen.js"], bundle: true, minify: !process.env.NOMIN, format: "esm", outfile: out + "app.js", logLevel: "error",
  define: { __DECLARE_DEV_SWITCHES__: "false", __DECLARE_NATIVE_KERNEL__: "false", __DECLARE_PRODUCTION__: "true", __DECLARE_ACCESSIBILITY__: process.env.NOA11Y ? "false" : "true" } });
writeFileSync(out + "index.html", `<!doctype html><meta charset="utf-8"><title>core</title><style>html,body{margin:0;height:100%}</style><div id="host"></div><script type="module" src="./app.js"></script>`);
// the program's data files beside it (issues.json …)
{ const { readdirSync, cpSync } = await import("node:fs"); const dir = SRC.replace(/[^/]*$/, "");
  // everything beside the program but its sources and pages: data, images, fonts
  // …beside the page, and under the app's own folder name beside it too, as a program that names
  // its files from its folder (`../homepage/fonts/…`) finds them; and the docs it may fetch
  const app = dir.replace(/\/$/, "").replace(/^.*\//, ""), mirror = out + "../" + app + "/";
  for (const f of readdirSync(dir)) if (!/\.(declare|html|ts)$/.test(f) && !f.startsWith("BUILD") && f !== "tests") { cpSync(dir + f, out + f, { recursive: true }); cpSync(dir + f, mirror + f, { recursive: true }); }
  // a file it includes from another app's folder (`../homepage/fonts.declare`) names its assets from
  // there: that folder's files too, where the page resolves them
  const { readFileSync: rd } = await import("node:fs");
  for (const m of rd(SRC, "utf8").matchAll(/"\.\.\/([^/".][^/"]*)\/[^"]*\.declare"/g)) {
    const other = dir + "../" + m[1] + "/";
    for (const f of readdirSync(other)) if (!/\.(declare|html|ts)$/.test(f) && !f.startsWith("BUILD") && f !== "tests") cpSync(other + f, out + "../" + m[1] + "/" + f, { recursive: true });
  }
  mkdirSync(root + "bench/dist/docs", { recursive: true }); cpSync(root + "docs/declare.md", root + "bench/dist/docs/declare.md"); }
console.log("built", out, (readFileSync(out + "app.js").length / 1024).toFixed(0) + " KB");
