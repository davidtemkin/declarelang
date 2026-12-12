// The jfblite page on the kernel-first core: the program compiled here, embedded as
// JSON, booted by core/dom.ts.  node bench/cases/jfblite/core/build.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import * as esbuild from "esbuild";
const here = new URL(".", import.meta.url).pathname, root = new URL("../../../../", import.meta.url).pathname;
const { compile } = await import(root + "compiler/dist/compile-node.js");
const src = readFileSync(here + "../declare/jfblite.declare", "utf8");
const r = await compile(src, {});
if (r.errors.length) throw new Error(r.errors.map((e) => e.message).join("\n"));
const out = root + "bench/dist/jfblite/core/";
mkdirSync(out, { recursive: true });
const program = JSON.stringify({ classes: (r.program.classes instanceof Map ? [...r.program.classes.values()] : r.program.classes).map((c) => ({ name: c.name, base: c.base, body: c.body })), root: r.program.root });
writeFileSync(here + "entry.gen.js", `
import { View, App } from ${JSON.stringify(root + "runtime/dist/view.js")};
import { Text } from ${JSON.stringify(root + "runtime/dist/text.js")};
import { bootCoreDom } from ${JSON.stringify(root + "runtime/dist/core/dom.js")};
import { kernelReady } from ${JSON.stringify(root + "runtime/dist/reactive.js")};
const PROGRAM = ${program};
await kernelReady();
window.__app = bootCoreDom(PROGRAM, { View, Text, App }, document.getElementById("host"));
`);
await esbuild.build({ entryPoints: [here + "entry.gen.js"], bundle: true, minify: !process.env.NOMIN, format: "esm", outfile: out + "app.js", logLevel: "error",
  define: { __DECLARE_DEV_SWITCHES__: "false", __DECLARE_NATIVE_KERNEL__: "false", __DECLARE_PRODUCTION__: "true", __DECLARE_ACCESSIBILITY__: "true" } });
writeFileSync(out + "index.html", `<!doctype html><meta charset="utf-8"><title>jfblite core</title><style>html,body{margin:0;height:100%}</style><div id="host"></div><script type="module" src="./app.js"></script>`);
console.log("built", out, (readFileSync(out + "app.js").length / 1024).toFixed(0) + " KB");
