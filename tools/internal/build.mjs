// build.mjs — `npm run build`: Declare, built. `npm run build -- --publish`: the repository, ready to push.
//
// TWO JOBS. To USE Declare — run programs, build an app, try an engine change — what has to be
// built is Declare: the runtime, the compiler, and the bundles a browser loads. That is this
// command, a few seconds, and all that a fork, or a project that builds its app with this checkout,
// ever needs. This repository is also Declare's website, published by a push: its docs, their live
// examples, every demo made ready, the measured figures. `--publish` builds those as well, and is
// for a push to the published repository; its other options are derive.mjs's (`--all`, `--dry`,
// `--timing`, …), which does the work of both.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2), publish = args.includes("--publish");
const rest = args.filter((a) => a !== "--publish");
const p = spawnSync(process.execPath, [fileURLToPath(new URL("derive.mjs", import.meta.url)),
  ...(publish ? rest : ["--only", "tsc,bundles", "--no-stage", "--as-build", ...rest])], { stdio: "inherit" });
process.exit(p.status ?? 1);
