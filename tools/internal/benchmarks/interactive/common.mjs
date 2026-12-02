// What every renderer's adapter shares: CPU per process from ps, frame gaps, the window's
// settled end, WindowServer's idle rate, and the stamp that identifies a run.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A gap between frames longer than this is a hitch: two or more refreshes missed at 120 Hz. */
export const HITCH = 17.5;

/** Every process's accumulated CPU seconds, parent and command, from ps. */
export function procs() {
  const out = execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,time=,comm="], { encoding: "utf8" });
  const m = new Map();
  for (const line of out.split("\n")) {
    const t = line.trim().match(/^(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/);
    if (!t) continue;
    const parts = t[3].split(":").map(Number);
    const secs = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    m.set(Number(t[1]), { ppid: Number(t[2]), secs, comm: t[4] });
  }
  return m;
}

/** `root` and every process descended from it. */
export function descendants(m, root) {
  const out = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [p, v] of m) if (!out.has(p) && out.has(v.ppid)) { out.add(p); grew = true; }
  }
  return [...out];
}

/** Each thread's CPU ms for `pids`, by process: [{ pid, handle, name, ms }], from
 *  threads.py (proc_pidinfo — named, every thread, no privileges for one's own processes). */
export function threadCpu(pids) {
  if (pids.length === 0) return [];
  let raw = "{}";
  try { raw = execFileSync("/usr/bin/python3", ["-I", path.join(path.dirname(new URL(import.meta.url).pathname), "threads.py"), ...pids.map(String)], { encoding: "utf8" }); } catch { /* none */ }
  const out = [];
  for (const [pid, rows] of Object.entries(JSON.parse(raw))) for (const [handle, name, ms] of rows) out.push({ pid: Number(pid), handle, name, ms });
  return out;
}

/** The CPU each thread spent between two threadCpu readings (threads born in between
 *  count from zero). */
export function threadDelta(a, b) {
  const before = new Map(a.map((t) => [`${t.pid}:${t.handle}`, t.ms]));
  return b.map((t) => ({ ...t, ms: t.ms - (before.get(`${t.pid}:${t.handle}`) ?? 0) })).filter((t) => t.ms > 0);
}

export const windowServer = (m) => [...m].find(([, v]) => /WindowServer$/.test(v.comm))?.[0];

/** CPU ms spent by `pids` between two ps readings. */
export const cpuMs = (m0, m1, pids) => 1000 * pids.reduce((s, p) => s + Math.max(0, (m1.get(p)?.secs ?? 0) - (m0.get(p)?.secs ?? 0)), 0);

/** WindowServer's CPU rate (ms per second) with nothing of ours moving: read over `ms`. */
export async function windowServerIdle(ms = 600) {
  const a = procs(), t0 = performance.now();
  await sleep(ms);
  const b = procs(), ws = windowServer(b);
  return ws ? cpuMs(a, b, [ws]) / ((performance.now() - t0) / 1000) : 0;
}

/** Waits from the measuring window's nominal end until the renderer's processes go quiet —
 *  so work deferred past the last input (raster, compositing) is inside the window. Quiet
 *  is under `quietPct`% of a core over a `stepMs` reading; `capMs` bounds the wait. */
export async function settle(pidsOf, { stepMs = 100, quietPct = 10, capMs = 1500 } = {}) {
  const start = performance.now();
  let prev = procs();
  while (performance.now() - start < capMs) {
    await sleep(stepMs);
    const cur = procs();
    if (cpuMs(prev, cur, pidsOf(cur)) < stepMs * quietPct / 100) return performance.now() - start;
    prev = cur;
  }
  return performance.now() - start;
}

/** Frames shown from `t0` to `t1` (ms, one clock), with the frame rate and the gaps
 *  between frames over the input window `[t0, tInput]`. */
export function frameStats(times, t0, tInput, t1) {
  const ts = times.filter((t) => t >= t0 && t <= t1).sort((a, b) => a - b);
  // smoothness is judged while the input runs: after it, a late frame (a scrollbar fading)
  // is not a stall
  const during = ts.filter((t) => t <= tInput);
  let gapMax = 0, hitches = 0;
  for (let i = 1; i < during.length; i++) { const g = during[i] - during[i - 1]; gapMax = Math.max(gapMax, g); if (g > HITCH) hitches++; }
  const span = during.length ? during[during.length - 1] - t0 : 0;
  return { frames: ts.length, fps: span > 0 ? +(1000 * during.length / span).toFixed(1) : 0, gapMax: +gapMax.toFixed(1), hitches };
}

/** A content hash over a tree's built runtime (the GPU renderer and its engine included) and compiler: two trees with the
 *  same hash run the same platform code. */
export function treeBuild(root) {
  const h = createHash("sha256");
  for (const dir of ["runtime/dist", "runtime/dist/gpu", "runtime/engine", "compiler/dist"]) {
    const d = path.join(root, dir);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).sort()) {
      const p = path.join(d, f);
      if (statSync(p).isFile() && /\.(js|wasm)$/.test(f)) h.update(f).update(readFileSync(p));
    }
  }
  let version = "";
  try { version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version; } catch { /* none */ }
  return { root, version, build: h.digest("hex").slice(0, 12) };
}

/** The machine, its OS and its load. */
export function machine() {
  const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8" }).trim(); } catch { return ""; } };
  return {
    model: sh("/usr/sbin/sysctl", ["-n", "hw.model"]),
    chip: sh("/usr/sbin/sysctl", ["-n", "machdep.cpu.brand_string"]),
    cores: os.cpus().length,
    macOS: sh("/usr/bin/sw_vers", ["-productVersion"]),
    node: process.version,
  };
}

export const load = () => os.loadavg().map((v) => +v.toFixed(2));

export const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n === 0 ? null : n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };

/** The expression a renderer evaluates in the program's realm to find a point inside a view
 *  — by path or label (`"Volume"`), at fractions of its width and height — in page
 *  coordinates, through every scroll and transform above it (the inspect bridge's
 *  rootPoint, the conformance driver's). Answers JSON: {x, y}, or null. */
export const locateExpr = (path, fx = 0.5, fy = 0.5) =>
  `(() => { const d = globalThis.__declare; const v = d && d.find(${JSON.stringify(path)}); if (!v) return null; ` +
  `const p = d.rootPoint(${JSON.stringify(path)}, v.width * ${fx}, v.height * ${fy}); return p ? JSON.stringify({ x: Math.round(p.x), y: Math.round(p.y) }) : null; })()`;

/** A step aimed at a view, made concrete: `clickView` and `dragView` become a click and a
 *  drag at the points the renderer itself reports for that view. */
export async function resolveStep(step, locate) {
  const at = async (path, fx, fy) => {
    const raw = await locate(locateExpr(path, fx, fy));
    const p = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!p || typeof p.x !== "number") throw new Error(`no view ${path} to aim at`);
    return p;
  };
  if (step[0] === "clickView") { const p = await at(step[1], 0.5, 0.5); return ["click", p.x, p.y]; }
  if (step[0] === "dragView") {
    const [, path, f0, f1, n] = step;
    const a = await at(path, f0, 0.5), b = await at(path, f1, 0.5);
    return ["drag", a.x, a.y, b.x, a.y, n];
  }
  return step;
}
