// Run a command holding the benchmark lock, so two timed runs never share the machine.
//   node bench/harness/with-lock.mjs <command> [args…]
// The lock is a directory (atomic to create); a holder that died leaves a pid that is
// no longer running, and the lock is taken over.
import { mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const LOCK = new URL("../../declare-cache/tmp/bench.lock", import.meta.url).pathname;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
for (;;) {
  try { mkdirSync(LOCK, { recursive: false }); writeFileSync(LOCK + "/pid", String(process.pid)); break; }
  catch {
    let pid = 0; try { pid = Number(readFileSync(LOCK + "/pid", "utf8")); } catch { /* being written */ }
    if (pid > 0 && !alive(pid)) { rmSync(LOCK, { recursive: true, force: true }); continue; }
    await new Promise((r) => setTimeout(r, 2000));
  }
}
let code = 1;
try { code = spawnSync(process.argv[2], process.argv.slice(3), { stdio: "inherit" }).status ?? 1; }
finally { rmSync(LOCK, { recursive: true, force: true }); }
process.exit(code);
