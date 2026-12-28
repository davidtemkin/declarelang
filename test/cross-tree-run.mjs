// One program for cross-tree-differential.mjs: test/shortcuts-differential-run.mjs of the tree named
// first, on the program named second, with that tree's rule runs counted (`RULERUNS total=<n>` on
// stderr as it ends) when COUNT=1.
//   node test/cross-tree-run.mjs <tree> <program.declare>
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const tree = resolve(process.argv[2]);
process.argv.splice(2, 1);   // (the run script reads its program from argv[2])
if (process.env.DECLARE_KERNEL === "js") await (await import(pathToFileURL(resolve(tree, "runtime/dist/reactive.js")).href)).loadJsKernel();
if (process.env.COUNT === "1") {
  const R = await import(pathToFileURL(resolve(tree, "runtime/dist/reactive.js")).href);
  let n = 0;
  const noop = () => {};
  R.setEngineRuleDescriber((rule) => ({ rule: { id: rule, label: "", owner: null, pushes: false, source: null, sourcePos: null, deps: [] }, cell: -1 }));
  R.setProfileHook({ begin: noop, ran: () => { n++; }, spent: noop, rastered: noop, built: noop, discarded: noop, before: noop, after: noop, origin: noop, armed: noop, request: () => -1, answered: noop });
  process.on("exit", () => { process.stderr.write(`RULERUNS total=${n}\n`); });
}
await import(pathToFileURL(resolve(tree, "test/shortcuts-differential-run.mjs")).href);
