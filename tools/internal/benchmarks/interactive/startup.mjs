#!/usr/bin/env node
// Startup, the same way every time: each program in scenarios.json's `startup` list opened
// on the DOM, canvas and GPU renderers in Chrome and on the Mac host, with the compiled
// program already cached — startup excludes compiling — cold (nothing else cached) and then
// warm (a second open, every cache in place). See README.md.
//
//   node tools/internal/benchmarks/interactive/startup.mjs [options]
//
//   --renderers dom,canvas,gpu,mac   which renderers (default: all four)
//   --apps calendar,tracker          startup ids, or their prefixes (default: all)
//   --rounds 3                       rounds; the order alternates each round
//   --app "Declare Mac Next"         the Mac app: a name in /Applications or a path
//   --out dir                        where startup.json and startup.html go
//
// For each open it records, from the moment it began (Chrome: the navigation, in a browser
// already running; the Mac host: the launch of its process):
//   firstFrame   the first frame with the program in it (Chrome: the first shown after the
//                runtime's own first frame; the Mac host: its first commit)
//   settled      the last frame shown before everything went quiet
//   runtime      the runtime's own first-frame figure, where it reports one (DOM and canvas:
//                declare:first-frame; GPU: firstFrameSubmitted), ms from navigation
//   cpuMs        CPU of every process involved until then (all of Chrome's; the host and its
//                WebKit helpers), and wsMs, WindowServer's above its idle rate
// The Mac host's figures include launching its process; Chrome's don't include launching
// the browser. The empty program is the baseline that shows that difference.

import http from "node:http";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sleep, procs, descendants, windowServer, cpuMs, windowServerIdle, treeBuild, machine, load, median } from "./common.mjs";
import { openChrome, fitWindow, closeChrome } from "./chrome.mjs";
import { macApp, channel, stopStray } from "./mac.mjs";
import { runDir } from "../../scratch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../../..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const spec = JSON.parse(readFileSync(path.join(HERE, "scenarios.json"), "utf8"));
const wanted = opt("--apps", "");
const items = spec.startup.filter((s) => wanted === "" || wanted.split(",").some((w) => s.id.startsWith(w)));
const renderers = opt("--renderers", "dom,canvas,gpu,mac").split(",");
const rounds = Number(opt("--rounds", 3));
const SIZE = spec.size;

/** Waits until `pidsOf`'s processes have been quiet — under `quietPct`% of a core — for
 *  `quietMs`, after at least `minMs`; `capMs` bounds it. Returns whether it went quiet. */
async function quiet(pidsOf, { stepMs = 100, quietMs = 400, quietPct = 8, minMs = 600, capMs = 20000 } = {}) {
  const start = performance.now();
  let prev = procs(), calm = 0;
  while (performance.now() - start < capMs) {
    await sleep(stepMs);
    const cur = procs();
    calm = cpuMs(prev, cur, pidsOf(cur)) < stepMs * quietPct / 100 ? calm + stepMs : 0;
    prev = cur;
    if (calm >= quietMs && performance.now() - start >= minMs) return true;
  }
  return false;
}

/** First and last frame after `t0`, up to the moment the quiet began (`t1` less the quiet). */
function span(frames, t0, t1) {
  const f = frames.filter((t) => t >= t0 && t <= t1).sort((a, b) => a - b);
  return f.length === 0 ? { frames: 0, firstFrame: null, settled: null }
    : { frames: f.length, firstFrame: +(f[0] - t0).toFixed(1), settled: +(f[f.length - 1] - t0).toFixed(1) };
}

async function chromeStartup({ origin, item, renderer, scratch }) {
  const r = { renderer, app: item.id };
  let c = null;
  try {
    c = await openChrome({ scratch, size: SIZE });
    const { browser, pid, page } = c;
    r.chrome = await browser.version();
    await fitWindow(page, SIZE);
    await sleep(1500);
    const url = `${origin}/${item.app}${item.app.includes("?") ? "&" : "?"}render=${renderer}`;
    // the compiled program is cached first — startup excludes compiling — and then the HTTP
    // cache (scripts, fonts, data, and V8's code cache with them) is emptied: cold
    await page.goto(url, { waitUntil: "load", timeout: 60000 }).catch(() => {});
    await quiet((m) => descendants(m, pid));
    await page.goto("about:blank");
    const net = await page.createCDPSession();
    await net.send("Network.clearBrowserCache");
    await sleep(1500);
    // ONE trace for both opens, each marked: a second tracing session in a browser leaves it
    // busy afterwards (its I/O and pool threads), and the warm open never went quiet
    const traceFile = path.join(scratch, `startup-${Date.now()}.json`);
    await page.tracing.start({ path: traceFile, categories: ["disabled-by-default-display.framedisplayed", "devtools.timeline"] });
    const all = (m) => descendants(m, pid);
    // quiet is judged on the renderer processes, where the page runs: from a second open on,
    // Chrome's GPU and browser processes can stay busy for seconds with their own upkeep
    // (writing the GPU shader cache, it appears: no requests, GPU process I/O) whatever the
    // program does. Their CPU still counts, up to the moment the page went quiet.
    const pages = (m) => all(m).filter((p) => /Renderer/.test(m.get(p)?.comm ?? ""));
    const phases = {};
    for (const phase of ["cold", "warm"]) {
      if (phase === "warm") { await page.goto("about:blank"); await sleep(1500); }
      const wsIdle = await windowServerIdle();
      await page.evaluate((m) => console.timeStamp(m), `startup-${phase}`);
      const m0 = procs(), w0 = performance.now();
      const nav = page.goto(url, { waitUntil: "load", timeout: 60000 }).catch((e) => e);
      const calm = await quiet(pages);
      await nav;
      const m1 = procs(), w1 = performance.now();
      const boot = await page.evaluate(() => ({ path: window.__declarePerf?.path ?? null,
        compile: performance.getEntriesByName("declare:compile")[0]?.duration ?? null })).catch(() => ({ path: null, compile: null }));
      const runtime = await page.evaluate(() => {
        const e = performance.getEntriesByName("declare:first-frame")[0];
        if (e) return e.startTime + e.duration;
        const g = window.__declareGpu?.marks?.firstFrameSubmitted;
        return typeof g === "number" ? g : null;
      }).catch(() => null);
      const ws = windowServer(m1), wsMs = ws ? cpuMs(m0, m1, [ws]) : 0;
      phases[phase] = { span: w1 - w0, boot, runtime, calm, cpu: cpuMs(m0, m1, all(m1)), ws: Math.max(0, wsMs - wsIdle * (w1 - w0) / 1000) };
    }
    await page.tracing.stop();
    const ev = JSON.parse(readFileSync(traceFile, "utf8"));
    try { unlinkSync(traceFile); } catch { /* gone */ }
    const evs = Array.isArray(ev) ? ev : ev.traceEvents;
    const shown = evs.filter((e) => e.name === "Display::FrameDisplayed").map((e) => e.ts / 1000);
    for (const [phase, p] of Object.entries(phases)) {
      const t0 = evs.find((e) => e.name === "TimeStamp" && e.args?.data?.message === `startup-${phase}`)?.ts / 1000;
      if (!(t0 > 0)) throw new Error(`no ${phase} marker in the trace`);
      // the first frame with the program in it: the first shown once the runtime had made one
      // (the frames before it are the blank page's)
      const sp = span(shown, t0, t0 + p.span);
      if (p.runtime !== null) { const c = shown.filter((t) => t >= t0 + p.runtime).sort((a, b) => a - b)[0]; sp.firstFrame = c === undefined ? null : +(c - t0).toFixed(1); }
      r[phase] = { ...sp, runtime: p.runtime === null ? null : +p.runtime.toFixed(1), bootPath: p.boot.path,
        compileMs: p.boot.compile === null ? null : +p.boot.compile.toFixed(1),
        cpuMs: +p.cpu.toFixed(1), wsMs: +p.ws.toFixed(1), quiet: p.calm };
    }
  } catch (e) { r.error = String(e.message ?? e); }
  finally { if (c) await closeChrome(c); }
  return r;
}

async function macStartup({ origin, item, app }) {
  const r = { renderer: "mac", app: item.id };
  const ctl = channel(app);
  const isWebKit = ([, v]) => /com\.apple\.WebKit/.test(v.comm);
  const launch = (url) => {
    for (const f of [app.pipe, app.out]) if (existsSync(f)) unlinkSync(f);
    const h = spawn(app.binary, [], { detached: true, stdio: "ignore",
      env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_CTL_PIPE: app.pipe, INTERACTIVE_BENCH: "1", DECLARE_APPEARANCE: "light", DECLARE_MAINTRACE: "1", DECLARE_URL: url } });
    h.unref();
    return h;
  };
  const up = async () => { for (let i = 0; ; i++) { try { await ctl("ping", 300); return; } catch { if (i > 150) throw new Error("the host did not start"); } } };
  try {
    stopStray(app);
    const url = `${origin}/${item.app}${item.app.includes("?") ? "&" : "?"}render=mac`;
    for (const phase of ["cold", "warm"]) {
      if (phase === "cold") {
        // the compiled program cached first, by opening it once: startup excludes compiling
        const h = launch(url);
        try { await up(); await ctl("waitload 60", 70000); await sleep(500); } finally { try { process.kill(h.pid); } catch { /* gone */ } }
        await sleep(1000);
      }
      const wsIdle = await windowServerIdle();
      const others = new Set([...procs()].filter(isWebKit).map(([p]) => p));
      const m0 = procs();
      const n0 = Number(process.hrtime.bigint()) / 1e6;
      const host = launch(url);
      try {
        const ours = (m) => [host.pid, ...[...m].filter(isWebKit).map(([p]) => p).filter((p) => !others.has(p))];
        const calm = await quiet(ours);
        const m1 = procs(), n1 = Number(process.hrtime.bigint()) / 1e6;
        // the host's clock against this one: its performance.now(), bracketed
        const a = Number(process.hrtime.bigint()) / 1e6;
        const hostNow = Number(await ctl("eval performance.now()"));
        const b = Number(process.hrtime.bigint()) / 1e6;
        const offset = hostNow - (a + b) / 2;
        const t0 = n0 + offset, t1 = n1 + offset;
        const shown = [];
        for (const line of (await ctl("maintrace", 60000)).split("\n")) {
          const f = line.trim().split(/\s+/);
          if (f[0] === "A") shown.push(Number(f[2]) * 1000);
          else if (f[0] === "T" && f[6] === "1") shown.push(Number(f[4]) * 1000);
        }
        const ws = windowServer(m1), wsMs = ws ? cpuMs(m0, m1, [ws]) : 0;
        r[phase] = { ...span(shown, t0, t1), runtime: null, cpuMs: +cpuMs(m0, m1, ours(m1)).toFixed(1),
          wsMs: +Math.max(0, wsMs - wsIdle * (n1 - n0) / 1000).toFixed(1), quiet: calm, clockError: +((b - a) / 2).toFixed(1) };
      } finally { try { process.kill(host.pid); } catch { /* gone */ } await sleep(800); }
    }
  } catch (e) { r.error = String(e.message ?? e); }
  return r;
}

// ── the report ───────────────────────────────────────────────────────────────
const RN = { dom: "DOM", canvas: "Canvas", gpu: "GPU", mac: "Mac" };
export function summarizeStartup({ meta, results }) {
  const rows = [];
  for (const it of meta.items) for (const rd of meta.renderers) {
    const runs = results.filter((r) => r.app === it.id && r.renderer === rd && !r.error);
    const m = (ph, k) => { const xs = runs.map((r) => r[ph]?.[k]).filter((x) => typeof x === "number"); return xs.length ? median(xs) : null; };
    rows.push({ app: it.id, name: it.name, renderer: rd, n: runs.length,
      cold: { firstFrame: m("cold", "firstFrame"), settled: m("cold", "settled"), runtime: m("cold", "runtime"), cpuMs: m("cold", "cpuMs"), wsMs: m("cold", "wsMs") },
      warm: { firstFrame: m("warm", "firstFrame"), settled: m("warm", "settled"), runtime: m("warm", "runtime"), cpuMs: m("warm", "cpuMs"), wsMs: m("warm", "wsMs") },
      notQuiet: runs.filter((r) => r.cold?.quiet === false || r.warm?.quiet === false).length });
  }
  return rows;
}

function text(rows) {
  const f = (x) => x === null ? "    —" : String(Math.round(x)).padStart(5);
  const lines = ["startup, ms from the start (medians): cold first/settled/cpu · warm first/settled/cpu"];
  for (const r of rows) lines.push(`${r.app.padEnd(11)} ${r.renderer.padEnd(6)} cold ${f(r.cold.firstFrame)} ${f(r.cold.settled)} ${f(r.cold.cpuMs)}   warm ${f(r.warm.firstFrame)} ${f(r.warm.settled)} ${f(r.warm.cpuMs)}${r.notQuiet ? `   (${r.notQuiet} never went quiet)` : ""}`);
  return lines.join("\n");
}

export function writeStartupReport(data, file, { bare = false, title = null } = {}) {
  const rows = summarizeStartup(data);
  const html = `${bare ? "" : `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n`}<title>${title ?? "Startup Benchmark"}</title>
<style>
:root { --bg:#f6f6f3; --surface:#fcfcfb; --fg:#161614; --fg2:#55544f; --muted:#8a8983; --rule:#e2e1dc; --grid:#ecebe6; --cold:#2a78d6; --warm:#eb6834;
  --sans: system-ui, -apple-system, "Helvetica Neue", sans-serif; --mono: ui-monospace, Menlo, monospace; color-scheme: light }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#121211; --surface:#1a1a19; --fg:#f0efec; --fg2:#c3c2b7; --muted:#8d8c85; --rule:#2e2e2b; --grid:#262624; --cold:#3987e5; --warm:#d95926; color-scheme: dark } }
:root[data-theme="dark"] { --bg:#121211; --surface:#1a1a19; --fg:#f0efec; --fg2:#c3c2b7; --muted:#8d8c85; --rule:#2e2e2b; --grid:#262624; --cold:#3987e5; --warm:#d95926; color-scheme: dark }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.55 var(--sans) }
main { max-width:1040px; margin:0 auto; padding-block:36px 56px; padding-left:max(16px, env(safe-area-inset-left, 0px)); padding-right:max(16px, env(safe-area-inset-right, 0px)); display:grid; gap:28px }
h1 { font-size:28px; font-weight:600; margin:0 0 8px } h2 { font-size:18px; font-weight:600; margin:0 } p { margin:0; max-width:70ch; color:var(--fg2) } section { display:grid; gap:12px }
.legend { display:flex; gap:18px; font-size:13px; color:var(--fg2) } .legend i { display:inline-block; width:12px; height:12px; border-radius:3px; margin-right:6px; vertical-align:-1px }
.panels { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 470px), 1fr)); gap:14px }
.panel { background:var(--surface); border:1px solid var(--rule); border-radius:10px; padding:12px 16px 6px; min-width:0 } .panel h3 { font-size:14px; margin:0 }
svg { width:100%; height:auto; display:block } svg text { font-family:var(--sans); fill:var(--fg2); font-size:12px } svg .v { font-family:var(--mono); fill:var(--fg); font-size:11px } svg .t { font-family:var(--mono); fill:var(--muted); font-size:10.5px }
.tablewrap { overflow-x:auto; border:1px solid var(--rule); border-radius:10px; background:var(--surface) }
table { border-collapse:collapse; width:100%; font-size:12.5px; font-variant-numeric:tabular-nums } th, td { padding:6px 10px; text-align:right; border-bottom:1px solid var(--grid); white-space:nowrap }
th { font-weight:500; color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.05em } td { font-family:var(--mono) } .l { text-align:left; font-family:var(--sans) } tr.first td { border-top:1px solid var(--rule) }
</style>
<main>
<header><h1>Startup</h1><p>Each program opened ${data.meta.rounds} times on each renderer with its compiled program already cached, so compiling is excluded: cold (nothing else cached) and then warm (opened again, every cache in place). The bar runs to the last frame before everything went quiet. Chrome's times start at the navigation, in a browser already running; the Mac host's start at the launch of its process, so they include it. The empty program shows that difference.</p></header>
<section><div class="legend"><span><i style="background:var(--cold)"></i>Cold</span><span><i style="background:var(--warm)"></i>Warm</span></div><div class="panels" id="p"></div></section>
<section><h2>All figures</h2><p>Milliseconds, medians. First frame and settled are from the start; CPU is every process involved, until settled.</p><div class="tablewrap"><table id="t"></table></div></section>
</main>
<script>
const ROWS=${JSON.stringify(rows)};const RN=${JSON.stringify(RN)};const NS="http://www.w3.org/2000/svg";
const el=(t,a={},p)=>{const e=document.createElementNS(NS,t);for(const k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e;};
const f=(x)=>x===null?"—":Math.round(x);
const apps=[...new Set(ROWS.map((r)=>r.app))];
for(const a of apps){const rs=ROWS.filter((r)=>r.app===a&&r.n>0);if(!rs.length)continue;
  const p=document.createElement("div");p.className="panel";p.innerHTML="<h3>"+rs[0].name+"</h3>";
  const W=470,lw=56,vw=90,pw=W-lw-vw,rh=34,H=8+rs.length*rh+20;
  const max=Math.max(...rs.flatMap((r)=>[r.cold.settled??0,r.warm.settled??0]))*1.05||1;const nice=[100,200,250,500,1000,1500,2000,2500,3000,4000,5000,8000,10000,15000,20000].find((s)=>s>=max)??max;
  const x=(v)=>lw+v/nice*pw;const svg=el("svg",{viewBox:"0 0 "+W+" "+H},p);
  const step=nice<=500?100:nice<=1000?250:nice<=3000?500:nice<=5000?1000:2500;
  for(let t=0;t<=nice+1e-9;t+=step){el("line",{x1:x(t),x2:x(t),y1:4,y2:H-16,stroke:"var(--grid)"},svg);el("text",{x:x(t),y:H-3,"text-anchor":"middle",class:"t"},svg).textContent=t>=1000?(t/1000)+"s":t;}
  rs.forEach((r,i)=>{const y=8+i*rh;el("text",{x:0,y:y+12},svg).textContent=RN[r.renderer];
    el("rect",{x:x(0),y:y+2,width:Math.max(1,x(r.cold.settled??0)-x(0)),height:11,rx:2,fill:"var(--cold)"},svg);
    el("rect",{x:x(0),y:y+15,width:Math.max(1,x(r.warm.settled??0)-x(0)),height:11,rx:2,fill:"var(--warm)"},svg);
    el("text",{x:W-vw+8,y:y+11,class:"v"},svg).textContent=f(r.cold.settled)+" ms";el("text",{x:W-vw+8,y:y+24,class:"v"},svg).textContent=f(r.warm.settled)+" ms";});
  document.getElementById("p").appendChild(p);}
const t=document.getElementById("t");
t.innerHTML="<thead><tr><th class='l'>Program</th><th class='l'>Renderer</th><th>Cold first frame</th><th>Cold settled</th><th>Cold CPU</th><th>Warm first frame</th><th>Warm settled</th><th>Warm CPU</th><th>Runtime's own first frame (cold)</th></tr></thead><tbody>"+
  ROWS.map((r,i)=>"<tr"+(i===0||ROWS[i-1].app!==r.app?" class='first'":"")+"><td class='l'><b>"+(i===0||ROWS[i-1].app!==r.app?r.name:"")+"</b></td><td class='l'>"+RN[r.renderer]+"</td><td>"+f(r.cold.firstFrame)+"</td><td>"+f(r.cold.settled)+"</td><td>"+f(r.cold.cpuMs)+"</td><td>"+f(r.warm.firstFrame)+"</td><td>"+f(r.warm.settled)+"</td><td>"+f(r.warm.cpuMs)+"</td><td>"+f(r.cold.runtime)+(r.notQuiet?" *":"")+"</td></tr>").join("")+"</tbody>";
</script>`;
  writeFileSync(file, html);
  return text(rows);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (args[0] && args[0].endsWith(".json")) {
    // a report from saved results
    const data = JSON.parse(readFileSync(args[0], "utf8"));
    const t = args.indexOf("--title");
    console.log(writeStartupReport(data, opt("--out", path.join(path.dirname(args[0]), "startup.html")), { bare: args.includes("--bare"), title: t > 0 ? args[t + 1] : null }));
    process.exit(0);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = path.resolve(opt("--out", path.join(ROOT, "my-apps/bench-results", `startup-${stamp}`)));
  mkdirSync(outDir, { recursive: true });
  const scratch = runDir("bench-");
  const appName = opt("--app", process.env.DECLARE_MAC_APP ?? "Declare Mac");
  const mac = renderers.includes("mac") ? macApp(appName.includes("/") ? path.resolve(appName) : path.join("/Applications", appName.endsWith(".app") ? appName : `${appName}.app`)) : null;
  const { createDeclareServer } = await import(pathToFileURL(path.join(ROOT, "server/create.mjs")).href);
  const server = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
  const hs = http.createServer(server.handler).on("upgrade", server.upgrade);
  await new Promise((r) => hs.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${hs.address().port}`;
  const meta = { tool: "startup", scenariosVersion: spec.version, started: new Date().toISOString(), machine: machine(), loadBefore: load(), rounds, renderers,
    items: items.map(({ id, name, app }) => ({ id, name, app })), tree: treeBuild(ROOT), mac: mac ? { app: mac.app, toolchain: mac.toolchain } : null };
  const results = [];
  const save = () => writeFileSync(path.join(outDir, "startup.json"), JSON.stringify({ meta, results }, null, 1));
  // one unmeasured open of each program on each Chrome renderer first: the dev server
  // compiles a program on its first request, and that is not the renderer's cost
  for (const item of items) for (const rd of renderers.filter((x) => x !== "mac")) {
    const w = await chromeStartup({ origin, item, renderer: rd, scratch });
    console.error(`warm-up ${item.id} ${rd}${w.error ? ` ERROR ${w.error}` : ""}`);
  }
  for (let round = 1; round <= rounds; round++) {
    for (const item of items) {
      const order = round % 2 ? renderers : [...renderers].reverse();
      for (const rd of order) {
        const before = load();
        const r = rd === "mac" ? await macStartup({ origin, item, app: mac }) : await chromeStartup({ origin, item, renderer: rd, scratch });
        Object.assign(r, { round, loadBefore: before, loadAfter: load() });
        if (r.chrome && !meta.chrome) meta.chrome = r.chrome;
        results.push(r); save();
        const p = (x) => x ? `first ${x.firstFrame} settled ${x.settled} cpu ${x.cpuMs}${x.quiet ? "" : " (never quiet)"}` : "";
        console.error(`r${round} ${item.id.padEnd(11)} ${rd.padEnd(6)} ` + (r.error ? `ERROR ${r.error}` : `cold ${p(r.cold)}  ·  warm ${p(r.warm)}`));
      }
    }
  }
  meta.finished = new Date().toISOString(); meta.loadAfter = load(); save();
  hs.close();
  console.log(writeStartupReport({ meta, results }, path.join(outDir, "startup.html")));
  console.log(`\n${outDir}/startup.json\n${outDir}/startup.html`);
}
