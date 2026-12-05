// app — the ONE place the native rigs ask "where is the host?".
//
// There used to be two answers, and that was the problem. The gates and the
// conformance suite drove an INSTALLED "Declare Mac.app"; mac-shell.test.mjs and
// parity.mjs spawned the bare `.build/release/DeclareMac` with DECLARE_ROOT set,
// which made it read its runtime, compiler and library live from the tree. So
// half the rigs measured a configuration that nobody ships, and the two could
// disagree without anything saying so.
//
// There is now one build (tools/internal/build-mac-app.mjs) producing one app,
// and every rig launches THAT — so what the gates measure is what ships.
//
// The search order is the build's install cascade, in reverse priority: the
// build writes to the first writable of these, so a rig finds the newest app by
// looking in the same order.

import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scratchDir } from "../tools/internal/scratch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Where a build may have installed the app, best first. LaunchServices only
 *  claims the .declare extension for an app in an Applications directory, which
 *  is why /Applications leads; mac-host/ is the last resort for a checkout on a
 *  machine where neither is writable. */
/** The app's name — "Declare Mac" unless a VARIANT build says otherwise
 *  (`DECLARE_MAC_APP="Declare Mac Graphics"`): a second tree on the same
 *  machine builds, installs and drives its own app without touching the
 *  first. The control pipe follows the same knob (`DECLARE_CTL_PIPE`). */
export const APP_NAME = process.env.DECLARE_MAC_APP ?? "Declare Mac";
/** Where the rigs load programs from: main's dev server — what is tested and
 *  gated is the tree it serves (`node tools/reload-dev.mjs`). Override with
 *  DECLARE_ORIGIN, as the conformance and crossrender rigs do. */
export const ORIGIN = process.env.DECLARE_ORIGIN ?? `http://127.0.0.1:${process.env.PORT ?? "8200"}`;
// The control channel belongs to the RIG, not the app: a rig names its file when it
// starts the app (DECLARE_CTL_PIPE in the app's environment), in its own tree's
// declare-cache/tmp/mac, and the app knows no tree. A variant app's channel is named
// from the app ("Declare Mac Overlay" → overlay-ctl.in), so two hosts never share one.
const VARIANT_SLUG = APP_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^declare-mac-?/, "");
/** Whether the caller named the channel itself (a measurement build stamps that one
 *  into its app; build-mac-app.mjs). */
export const PIPE_NAMED = process.env.DECLARE_CTL_PIPE !== undefined;
/** The folder the rigs keep the host's control channel and files in. */
export const MAC_SCRATCH = PIPE_NAMED ? path.dirname(process.env.DECLARE_CTL_PIPE) : scratchDir("mac");
export const CTL_IN = process.env.DECLARE_CTL_PIPE
  ?? path.join(MAC_SCRATCH, VARIANT_SLUG === "" ? "ctl.in" : `${VARIANT_SLUG}-ctl.in`);
export const CTL_OUT = CTL_IN.replace(/\.in$/, "") + ".out";
// Every rig starts the app with `{ ...process.env, DECLARE_CONTROL: "1", … }`, so
// naming the channel here names it for all of them.
process.env.DECLARE_CTL_PIPE = CTL_IN;
/** The host's last window geometry, for the rigs that crop its screenshots. */
export const GEOM = path.join(path.dirname(CTL_IN), "declare-geom.txt");

export const SEARCH = [
  "/Applications",
  path.join(process.env.HOME ?? "", "Applications"),
  HERE,
];

/** The installed app bundle, or null when no build has run. */
export function hostApp() {
  for (const dir of SEARCH) {
    const app = path.join(dir, `${APP_NAME}.app`);
    if (existsSync(path.join(app, `Contents/MacOS/${APP_NAME}`))) return app;
  }
  return null;
}

/** The executable every rig spawns, or null. ⚠ "Declare Mac" WITH A SPACE — a
 *  `pkill -f DeclareMac` does not match it, which once cost an hour. */
export function hostBinary() {
  const app = hostApp();
  return app === null ? null : path.join(app, `Contents/MacOS/${APP_NAME}`);
}

/** Stop any host that would answer on `pipe` in place of the one a rig is
 *  about to launch — by PID, and only a host that IS one: this app's binary,
 *  launched with DECLARE_CONTROL, listening on `pipe`. Never by name pattern:
 *  `pkill -f "Declare Mac"` also matches every "Declare Mac …" variant app (the
 *  benchmark round's measurement hosts) and a person's own copy of the app.
 *  A rig stops the host IT launched by that child's own PID. */
export function stopStrayHosts(pipe = CTL_IN) {
  const bin = hostBinary();
  if (bin === null) return;
  let pids = [];
  try { pids = execFileSync("/usr/bin/pgrep", ["-x", APP_NAME], { encoding: "utf8" }).trim().split("\n").filter(Boolean); } catch { return; }
  for (const pid of pids) {
    let cmd = "";
    try { cmd = execFileSync("/bin/ps", ["-E", "-ww", "-o", "command=", "-p", pid], { encoding: "utf8" }); } catch { continue; }
    const listens = cmd.match(/DECLARE_CTL_PIPE=(\S+)/)?.[1] ?? CTL_IN;
    if (cmd.startsWith(bin) && /\bDECLARE_CONTROL=1\b/.test(cmd) && listens === pipe) {
      try { process.kill(Number(pid)); } catch { /* gone */ }
    }
  }
}

/** The message a rig prints when there is nothing to drive. */
export const NO_HOST =
  `no ${APP_NAME}.app found — build one with \`npm run build:mac\``;
