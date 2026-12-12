// The two-way page (apps/two-way) on the kernel-first runtime: its three Declare apps compiled
// here, a `boot` of the shape the page imports (boot({ main, host }) → { app }) and `observe`
// bundled beside it; the page itself as it is, its import line pointed here.
import { readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
import * as esbuild from "esbuild";
const root = new URL("../../", import.meta.url).pathname, dir = root + "apps/two-way/", out = root + "bench/dist/twoway/core/";
const { compile } = await import(root + "compiler/dist/compile-node.js");
mkdirSync(out, { recursive: true });
const progs = {};
for (const f of ["dial", "pulse", "crossings"]) {
  const r = await compile(readFileSync(dir + f + ".declare", "utf8"), { originDir: dir });
  if (r.errors.length) throw new Error(f + ": " + r.errors.map((e) => e.message).join("\n"));
  progs["./" + f + ".declare"] = r.program;
}
writeFileSync(out + "entry.gen.js", `
import { hydrateProgram } from ${JSON.stringify(root + "runtime/dist/hydrate.js")};
import { bootCoreSurfaces } from ${JSON.stringify(root + "runtime/dist/core/surfaces.js")};
import { domRenderer } from ${JSON.stringify(root + "runtime/dist/core/dom-renderer.js")};
import { kernelReady } from ${JSON.stringify(root + "runtime/dist/reactive.js")};
export { observe } from ${JSON.stringify(root + "runtime/dist/host-api.js")};
const PROGRAMS = { ${Object.entries(progs).map(([k, p]) => JSON.stringify(k) + ": hydrateProgram(" + JSON.stringify(p) + ")").join(", ")} };
export default async function boot({ main, host }) { await kernelReady(); return { app: bootCoreSurfaces(PROGRAMS[main], host, domRenderer(), { dir: "apps/two-way/" }) }; }
`);
await esbuild.build({ entryPoints: [out + "entry.gen.js"], bundle: true, minify: !process.env.NOMIN, format: "esm", outfile: out + "core-boot.js", logLevel: "error",
  define: { __DECLARE_DEV_SWITCHES__: "false", __DECLARE_NATIVE_KERNEL__: "false", __DECLARE_PRODUCTION__: "true", __DECLARE_ACCESSIBILITY__: "true" } });
const page = readFileSync(dir + "index.html", "utf8").replace(/import boot, \{ observe \} from "[^"]+";/, 'import boot, { observe } from "./core-boot.js";');
if (!page.includes("./core-boot.js")) throw new Error("the page's boot import was not found");
writeFileSync(out + "index.html", page);
for (const f of ["tally.js", "orbit.js"]) cpSync(dir + f, out + f);
console.log("built", out);
