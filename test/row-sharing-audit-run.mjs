// One shard of row-sharing-audit.test.mjs: each program started, settled and taken down in turn,
// with the share audit on (set by the parent: DECLARE_SHARE=audit). Prints FOUND lines and RAN n.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProgram } from "../compiler/dist/declarec.js";
import { approximateMeasurer } from "../compiler/dist/headless.js";
import { HeadlessBackend, provideMeasurer, provideTransport, settle, buildProgram } from "../runtime/dist/index.js";
import { kernelReady } from "../runtime/dist/reactive.js";
import { programDirs, programFile } from "../tools/internal/program-dirs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
await kernelReady();
provideMeasurer(approximateMeasurer());
provideTransport(() => Promise.reject(new Error("offline")));
const folder = (dir) => existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".declare")).map((f) => resolve(dir, f)) : [];
const all = [...programDirs(ROOT).map(programFile), ...folder(resolve(ROOT, "apps/docs/demos")), ...folder(resolve(ROOT, "test/probe"))];
const files = all.filter((_, i) => i % 2 === Number(process.argv[2]));
const said = console.error;
let ran = 0;
for (const f of files) {
  let b;
  try { b = await compileProgram(readFileSync(f, "utf8"), { originDir: dirname(f), mainId: f, stripPos: false }); } catch { continue; }
  if (b.program === null) continue;
  const before = (globalThis.__declareShareAudit ?? []).length;
  console.error = () => { };
  try { const app = buildProgram(b.program); app.$attach(new HeadlessBackend(), null); settle(); app.discard(); } catch { /* starting is verify's subject */ }
  console.error = said;
  ran++;
  for (const m of (globalThis.__declareShareAudit ?? []).slice(before)) console.log(`FOUND ${relative(ROOT, f)}: ${m}`);
}
console.log(`RAN ${ran}`);
