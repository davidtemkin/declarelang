// node bench/harness/engine-build.mjs <case> — a case's Declare program as a page on the engine
// (runtime/src/engine/page.ts), into bench/dist/<case>/engine/: the program compiled here and
// inlined, the engine bundled with it. The proof's build; the toolchain's own (declarec) follows
// when the engine is the runtime's default.
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// a bench case's name, or a program's path (apps/calendar/calendar.declare → bench/dist/calendar/engine)
const ARG = process.argv[2] ?? "jfb";
const isPath = ARG.endsWith(".declare");
const CASE = isPath ? path.basename(ARG, ".declare") : ARG;
const dir = isPath ? path.dirname(path.resolve(ROOT, ARG)) : path.join(ROOT, "bench/cases", CASE, "declare");
const file = isPath ? path.basename(ARG) : readdirSync(dir).find((f) => f.endsWith(".declare"));
const { compile } = await import(path.join(ROOT, "compiler/dist/compile-node.js"));
const r = await compile(readFileSync(path.join(dir, file), "utf8"), { originDir: dir });
if (r.errors.length > 0) { console.error(r.errors.map((e) => e.message).join("\n")); process.exit(1); }
const out = path.join(ROOT, "bench/dist", CASE, "engine");
mkdirSync(out, { recursive: true });
const dev = process.env.DEV === "1";
const built = await esbuild.build({ metafile: process.env.META === "1",
  stdin: {
    contents: `import ${JSON.stringify(path.join(ROOT, "runtime/dist/engine/all-classes.js"))};\n` +
      `import { bootEnginePage } from ${JSON.stringify(path.join(ROOT, "runtime/dist/engine/page.js"))};\n` +
      // (CANVAS=1: drawn by the canvas backend, through objectRenderer)
      (process.env.CANVAS === "1" ? `import { CanvasBackend } from ${JSON.stringify(path.join(ROOT, "runtime/dist/canvas-backend.js"))};\n` : "") +
      `bootEnginePage(${JSON.stringify(r.program)}, document.getElementById("host")${process.env.CANVAS === "1" ? ", new CanvasBackend()" : ""});\n`,
    resolveDir: ROOT, loader: "js",
  },
  bundle: true, format: "esm", minify: !dev && process.env.NOMIN !== "1", target: "es2022", outfile: path.join(out, "app.js"),
  define: { __DECLARE_DEV_SWITCHES__: dev ? "true" : "false", __DECLARE_ACCESSIBILITY__: "true" }, logLevel: "warning",
});
writeFileSync(path.join(out, "index.html"), `<!doctype html><meta charset="utf-8"><title>${CASE}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;padding:0;height:100%}</style>
<div id="host"></div>
<script type="module" src="./app.js"></script>
`);
// what the program reads beside it: a case's assets; a program's folder (its data), less its source and tests
const beside = isPath ? readdirSync(dir).filter((f) => !f.endsWith(".declare") && f !== "tests" && f !== "index.html" && !f.endsWith(".ts")) : ["assets"];
for (const asset of beside) { const a = path.join(dir, asset); if (existsSync(a)) cpSync(a, path.join(out, asset), { recursive: true }); }
if (built.metafile) writeFileSync(path.join(ROOT, "declare-cache/tmp/agent/engine-meta.json"), JSON.stringify(built.metafile));
console.log("built", path.relative(ROOT, out));
