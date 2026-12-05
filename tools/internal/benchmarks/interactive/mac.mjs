// The Mac host's adapter. The host is spawned from a given app bundle with its control
// channel and its main-thread trace on (DECLARE_CONTROL and DECLARE_MAINTRACE, dev switches
// only; INTERACTIVE_BENCH, which the host ignores, marks the hosts this tool started). Its
// own timers make the paced input; frames shown are its Core Animation commits; its runtime
// thread's CPU is Declare's, and its main thread's (AppKit and the commit) the platform's
// page work, both read per thread (threads.py). BENCH_DEBUG=1 logs each control
// command.

import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scratchDir } from "../../scratch.mjs";
import { sleep, procs, windowServer, cpuMs, windowServerIdle, settle, frameStats, threadCpu, threadDelta, resolveStep } from "./common.mjs";

/** An app bundle's executable, control pipe and toolchain stamp, from its Info.plist. */
export function macApp(appPath) {
  const plist = path.join(appPath, "Contents/Info.plist");
  if (!existsSync(plist)) throw new Error(`no app at ${appPath}`);
  const key = (k) => { try { return execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${k}`, plist], { encoding: "utf8" }).trim(); } catch { return ""; } };
  const exe = key("CFBundleExecutable");
  // a measurement build stamps its channel; any other app is given one at launch
  const slug = exe.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^declare-mac-?/, "");
  const pipe = key("DeclareCtlPipe") || path.join(scratchDir("mac"), slug === "" ? "ctl.in" : `${slug}-ctl.in`);
  return { app: appPath, binary: path.join(appPath, "Contents/MacOS", exe), name: exe, pipe, out: pipe.replace(/\.in$/, "") + ".out", toolchain: key("DeclareToolchain") };
}

export function channel(app) {
  let queue = Promise.resolve();
  async function now(cmd, ms) {
    if (existsSync(app.out)) unlinkSync(app.out);
    writeFileSync(app.pipe, cmd + "\n");
    for (const until = Date.now() + ms; Date.now() < until;) {
      await sleep(10);
      if (existsSync(app.out)) { const t = readFileSync(app.out, "utf8").trim(); if (t) return t; }
    }
    throw new Error(`the host did not answer ${cmd.slice(0, 50)}`);
  }
  // one command at a time: calls queue behind each other
  const t0 = Date.now();
  const log = process.env.BENCH_DEBUG ? (c, a) => console.error(`  [${Date.now() - t0}ms] ${c.slice(0, 40)} → ${String(a).split("\n")[0].slice(0, 60)}`) : () => {};
  return (cmd, ms = 30000) => { const r = queue.then(() => now(cmd, ms)).then((a) => { log(cmd, a); return a; }, (e) => { log(cmd, e.message); throw e; }); queue = r.catch(() => {}); return r; };
}

/** Stops a host left running from `app`'s binary on its pipe — by PID, only that binary. */
export function stopStray(app) {
  let pids = [];
  try { pids = execFileSync("/usr/bin/pgrep", ["-x", app.name], { encoding: "utf8" }).trim().split("\n").filter(Boolean); } catch { return; }
  for (const pid of pids) {
    let cmd = "";
    try { cmd = execFileSync("/bin/ps", ["-E", "-ww", "-o", "command=", "-p", pid], { encoding: "utf8" }); } catch { continue; }
    if (cmd.startsWith(app.binary) && /\bDECLARE_CONTROL=1\b/.test(cmd) && /\bINTERACTIVE_BENCH=1\b/.test(cmd)) {
      try { process.kill(Number(pid)); } catch { /* gone */ }
    }
  }
}

async function act(ctl, step, every) {
  const [k, ...v] = step, hz = 1000 / every;
  if (k === "wait") await sleep(v[0]);
  else if (k === "click") { await ctl(`move ${v[0]} ${v[1]}`); await ctl(`down ${v[0]} ${v[1]}`); await ctl(`up ${v[0]} ${v[1]}`); }
  else if (k === "drag") {
    const [x0, y0, x1, y1, n] = v;
    if (y0 !== y1) throw new Error("the Mac host's paced drags are horizontal");
    await ctl(`move ${x0} ${y0}`); await ctl(`down ${x0} ${y0}`);
    await ctl(`sweep ${x0} ${x1} ${y0} ${n + 1} ${hz}`);
    await sleep((n + 1) * every + 30);
    await ctl(`up ${x1} ${y1}`);
  } else if (k === "wheel") {
    const [x, y, dy, n] = v;
    await ctl(`wheelsweep ${n} ${hz} ${dy} ${x} ${y}`);
    await sleep(n * every + 50);
  }
}

/** One scenario on the Mac host from `app`, loading programs from `origin`. */
export async function macRun({ origin, scenario: sc, app, size: [W, H], inputEvery }) {
  const r = { renderer: "mac" };
  const ctl = channel(app);
  stopStray(app);
  for (const f of [app.pipe, app.out]) if (existsSync(f)) unlinkSync(f);
  // WebKit's helper processes are launchd's children, not the host's: the host's are those
  // that appear after it starts
  const isWebKit = ([, v]) => /com\.apple\.WebKit/.test(v.comm);
  const othersWebKit = new Set([...procs()].filter(isWebKit).map(([p]) => p));
  const host = spawn(app.binary, [], { detached: true, stdio: "ignore",
    env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_CTL_PIPE: app.pipe, INTERACTIVE_BENCH: "1", DECLARE_APPEARANCE: "light",
      DECLARE_MAINTRACE: "1", DECLARE_URL: `${origin}/${sc.app}${sc.app.includes("?") ? "&" : "?"}render=mac` } });
  host.unref();
  let exited = null;
  host.on("exit", (code, sig) => { exited = `the host quit (code ${code}, signal ${sig})`; });
  try {
    for (let i = 0; ; i++) { try { await ctl("ping", 300); break; } catch { if (i > 150) throw new Error("the host did not start"); } }
    await ctl("waitload 60", 70000);
    await ctl("occlusion ignore");
    await ctl(`resize ${W} ${H}`);
    await sleep(sc.warm ?? 2500);
    // setup the scenario needs first (a tab opened, a list scrolled back), unmeasured
    const locate = async (expr) => { const a = await ctl(`eval ${expr}`); return a === "null" || a === "undefined" ? null : a; };
    if (sc.before?.length) { for (const s of sc.before) await act(ctl, await resolveStep(s, locate), inputEvery); await sleep(1000); }
    const steps = [];
    for (const s of sc.steps) steps.push(await resolveStep(s, locate));
    const wsIdle = await windowServerIdle();
    await ctl("statsreset");
    const t0 = Number(await ctl("eval performance.now()"));
    const helpers = (m) => [...m].filter(isWebKit).map(([p]) => p).filter((p) => !othersWebKit.has(p));
    const ours = (m) => [host.pid, ...helpers(m)];
    const m0 = procs(), w0 = performance.now(), th0 = threadCpu(ours(m0));
    const nominal = sleep(sc.window);
    for (const s of steps) await act(ctl, s, inputEvery);
    await nominal;
    r.settleMs = Math.round(await settle(ours));
    const m1 = procs(), w1 = performance.now(), th1 = threadCpu(ours(m1));
    if (exited) throw new Error(exited);
    const t1 = t0 + (w1 - w0);
    // a measurement only on the display's clock: a locked or sleeping screen stops it, and the
    // host's stand-in clock (Bridge.swift) paces frames no display shows
    const clock = await ctl("clock");
    if (clock !== "display") throw new Error(`no measurement: the Mac host ran on its stand-in clock (${clock} ticks) — a locked or sleeping screen. Wake and unlock it, then run again.`);
    // the frames the host committed, on its clock (the runtime's performance.now()): each
    // commit batch applied, and each frame of its own scroll process
    const shown = [];
    for (const line of (await ctl("maintrace", 60000)).split("\n")) {
      const f = line.trim().split(/\s+/);
      if (f[0] === "A") shown.push(Number(f[2]) * 1000);
      else if (f[0] === "T" && f[6] === "1") shown.push(Number(f[4]) * 1000);
    }
    Object.assign(r, frameStats(shown, t0, t0 + sc.window, t1));
    // the host's threads: its runtime thread is Declare's; its main thread (the first) and the
    // system's threads in it — Core Animation, JavaScriptCore's helpers, AppKit — and any
    // WebKit helper processes are the platform's; unnamed threads are unattributed
    const mainHandle = th1.find((t) => t.pid === host.pid)?.handle;
    const seg = { declare: 0, page: 0, compositor: null, gpu: null, other: 0 };
    const threads = [];
    for (const t of threadDelta(th0, th1)) {
      const isMain = t.pid === host.pid && t.handle === mainHandle;
      const rl = t.name === "com.davidtemkin.declare.runtime" ? "declare" : isMain || t.name !== "" || t.pid !== host.pid ? "page" : "other";
      seg[rl] += t.ms;
      threads.push({ name: t.pid !== host.pid ? `${t.name || "unnamed"} (WebKit)` : isMain ? "main thread" : t.name === "com.davidtemkin.declare.runtime" ? "runtime thread" : t.name || "unnamed", ms: +t.ms.toFixed(2) });
    }
    threads.sort((a, b) => b.ms - a.ms);
    const ws = windowServer(m1), wsMs = ws ? cpuMs(m0, m1, [ws]) : 0;
    for (const k of ["declare", "page", "other"]) seg[k] = +seg[k].toFixed(2);
    seg.windowserver = +Math.max(0, wsMs - wsIdle * (w1 - w0) / 1000).toFixed(2);
    r.seg = seg;
    r.windowMs = +(w1 - w0).toFixed(1);
    r.wsRawMs = +wsMs.toFixed(1);
    r.wsIdlePerSec = +wsIdle.toFixed(1);
    r.threads = threads.slice(0, 10);
  } catch (e) { r.error = String(e.message ?? e); }
  finally { try { process.kill(host.pid); } catch { /* gone */ } await sleep(800); }
  return r;
}
