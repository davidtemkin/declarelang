// scratch.mjs — where Declare's tools write, and how what they write goes away.
//
// Everything a Declare tool writes for itself goes in ONE folder, `declare-cache/`,
// beside the Declare install that wrote it:
//
//   a clone of the repository        <clone>/declare-cache/
//   installed into a project         <project>/declare-cache/   (the folder holding node_modules)
//
// so deleting the clone or the project deletes everything Declare wrote for it, and
// there is no cleanup step. The folder carries its own `.gitignore`, so no project has
// to list it. Inside:
//
//   cache/<store>/<generation>/<entry>   kept between runs, bounded (below)
//   tmp/<prefix>XXXXXX/                  one run's folder: removed when the run ends
//   tmp/<name>/                          named scratch (a tool's last output, an agent's
//                                        scratch in tmp/agent/): removed after 7 days unused
//
// THE SWEEP. Nothing runs in the background: the first time any tool in a process
// touches the folder, what earlier runs left is removed (a dead run's folder, named
// scratch unused for a week).
//
// THE BOUND. The caches together are held to 256 MB (DECLARE_CACHE_LIMIT_MB overrides):
// past it, the least recently used entries go until 3/4 of the limit is left. A
// generation is one toolchain: a store's older generations can never be used again,
// and go as soon as a newer one has been in use for a while (GENERATION_GRACE, so two
// processes on either side of a rebuild do not remove each other's).
//
// Tools never call os.tmpdir() or homedir() for their own files — test/scratch.test.mjs
// holds them to that.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The Declare installation this module belongs to. */
export const DECLARE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The folder that owns the install: the project above its node_modules, else the install. */
function ownerOf(dir) {
  const parts = dir.split(sep);
  const i = parts.indexOf("node_modules");
  return i > 0 ? parts.slice(0, i).join(sep) || sep : dir;
}

/** The one folder Declare's tools write in. */
export const SCRATCH_DIR = join(ownerOf(DECLARE_DIR), "declare-cache");
const CACHE = join(SCRATCH_DIR, "cache");
const TMP = join(SCRATCH_DIR, "tmp");

const MB = 1024 * 1024;
const limitMB = Number(process.env.DECLARE_CACHE_LIMIT_MB);
/** The caches' size limit, in bytes. */
export const CACHE_LIMIT = (Number.isFinite(limitMB) && limitMB > 0 ? limitMB : 256) * MB;
const NAMED_MAX_AGE = 7 * 24 * 3600_000;
const GENERATION_GRACE = 10 * 60_000;
const OWNER = ".owner";

const README = `This folder holds what Declare's tools write for themselves: compile and build
caches (cache/, held to ${CACHE_LIMIT / MB} MB) and scratch (tmp/, removed when a run
ends, or after a week unused). Nothing in it is needed: delete it at any time.
`;

let made = false;
/** Make the folder, the first time: its README, its .gitignore, (on a Mac) out of Time
 *  Machine, and tmp/agent/, where an agent's own scratch goes. */
function ensure() {
  if (made) return;
  made = true;
  sweep();
  try { mkdirSync(join(TMP, "agent"), { recursive: true }); } catch { /* read-only */ }
  if (existsSync(join(SCRATCH_DIR, ".gitignore"))) return;
  try {
    writeFileSync(join(SCRATCH_DIR, "README.txt"), README);
    writeFileSync(join(SCRATCH_DIR, ".gitignore"), "# everything here is Declare's own scratch\n*\n");
    // (left to finish by itself: it takes about 11 seconds, and nothing here waits on it)
    if (process.platform === "darwin") spawn("tmutil", ["addexclusion", SCRATCH_DIR], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch { /* a read-only install: each caller copes with the folder missing */ }
}

// ── caches ────────────────────────────────────────────────────────────────────

/** Where a store's generations live (for showing; generationDir makes them). */
export const storeDir = (store) => join(CACHE, store);

/** The folder for one toolchain's entries in a store, made if need be. `fingerprint`
 *  is whatever identifies the toolchain the entries were made with. */
export function generationDir(store, fingerprint) {
  ensure();
  const gen = createHash("sha256").update(String(fingerprint)).digest("hex").slice(0, 12);
  const dir = join(CACHE, store, gen);
  mkdirSync(dir, { recursive: true });
  touch(dir);
  return dir;
}

/** Mark a cache entry (a file or a folder) as just used, so the bound keeps it longest. */
export function touch(path) {
  try { const t = new Date(); utimesSync(path, t, t); } catch { /* gone */ }
}

const sizeOf = (p) => {
  let st;
  try { st = statSync(p); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  let n = 0;
  try { for (const c of readdirSync(p)) n += sizeOf(join(p, c)); } catch { /* gone */ }
  return n;
};
const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return 0; } };
const remove = (p) => { try { rmSync(p, { recursive: true, force: true }); } catch { /* best effort */ } };
const list = (d) => { try { return readdirSync(d); } catch { return []; } };

let lastTrim = 0;
/** Hold the caches to the limit. Called after a write; does nothing if it ran in the
 *  last few seconds. `keep` (an entry just written) is never removed. */
export function trimCaches({ keep, force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastTrim < 5000) return;
  lastTrim = now;
  trimCacheDir(CACHE, CACHE_LIMIT, keep);
}

/** The bound itself, over a cache folder of `<store>/<generation>/<entry>`. */
export function trimCacheDir(root, limit, keep = null) {
  const now = Date.now();
  const entries = [];
  for (const store of list(root)) {
    const gens = list(join(root, store)).map((g) => ({ dir: join(root, store, g), at: mtime(join(root, store, g)) }));
    const newest = Math.max(0, ...gens.map((g) => g.at));
    for (const g of gens) {
      // an older toolchain's entries: unusable, once the newer one is established
      if (g.at < newest && now - g.at > GENERATION_GRACE && !(keep && keep.startsWith(g.dir + sep))) { remove(g.dir); continue; }
      for (const e of list(g.dir)) {
        const path = join(g.dir, e);
        entries.push({ path, at: mtime(path), size: sizeOf(path) });
      }
    }
  }
  let total = entries.reduce((a, e) => a + e.size, 0);
  if (total <= limit) return;
  entries.sort((a, b) => a.at - b.at);
  for (const e of entries) {
    if (total <= limit * 0.75) break;
    if (e.path === keep) continue;
    remove(e.path);
    total -= e.size;
  }
}

// ── scratch ───────────────────────────────────────────────────────────────────

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } };

let swept = false;
function sweep() {
  if (swept) return;
  swept = true;
  sweepTmpDir(TMP);
}

/** Remove what earlier runs left in a scratch folder: run folders whose process is
 *  gone, and named scratch unused for a week. Named folders whose tool manages its
 *  own (`chrome`) are left to it. */
export function sweepTmpDir(root) {
  const now = Date.now();
  for (const name of list(root)) {
    const path = join(root, name);
    let pid = NaN;
    try { pid = Number(readFileSync(join(path, OWNER), "utf8")); } catch { /* not a run folder */ }
    if (Number.isFinite(pid)) { if (!alive(pid) || now - mtime(path) > NAMED_MAX_AGE) remove(path); continue; }
    if (name === "chrome") continue;
    // named scratch: each thing in it goes after a week unused
    let st;
    try { st = statSync(path); } catch { continue; }
    if (!st.isDirectory()) { if (now - st.mtimeMs > NAMED_MAX_AGE) remove(path); continue; }
    for (const c of list(path)) {
      const p = join(path, c);
      const newest = Math.max(mtime(p), ...list(p).map((cc) => mtime(join(p, cc))));
      if (now - newest > NAMED_MAX_AGE) remove(p);
    }
  }
}

const RUNS = [];
let hooked = false;
function hookExit() {
  if (hooked) return;
  hooked = true;
  const clean = () => { for (const d of RUNS.splice(0)) remove(d); };
  process.on("exit", clean);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(sig, () => process.exit(130));
}

/** A fresh folder for this run, removed when the process exits (passed, failed, thrown
 *  or interrupted), or by the next tool to start if the process was killed outright. */
export function runDir(prefix = "run-") {
  ensure();
  sweep();
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(join(TMP, prefix));
  writeFileSync(join(dir, OWNER), String(process.pid));
  RUNS.push(dir);
  hookExit();
  return dir;
}

/** A named scratch folder (`tmp/<name>`), made if need be and kept between runs; what
 *  is in it goes after a week unused. For output read after a run ends. */
export function scratchDir(name) {
  ensure();
  sweep();
  const dir = join(TMP, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
