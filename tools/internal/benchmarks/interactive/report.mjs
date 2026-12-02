#!/usr/bin/env node
// The report for a run of run.mjs: a text summary, and a self-contained HTML page —
// each frame's cost stacked by where the work happened, the busiest thread against the
// frame budget, every figure in a table, the paired change when two trees ran, and the
// stamps that identify the run.
//
//   node tools/internal/benchmarks/interactive/report.mjs results.json [--out report.html] [--bare] [--title "…"]

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { median } from "./common.mjs";

export const SEGMENTS = [
  ["declare", "Declare", "the program and the runtime: the page thread's script (Blink's share taken out), its workers; the Mac host's runtime thread"],
  ["page", "Platform page work", "Blink's style, layout, paint recording and commit; the engine's helper threads (V8's and JavaScriptCore's compilers and GC helpers, Chrome's thread pool); the GPU renderer's shell page; the Mac host's main thread (AppKit, the Core Animation commit) and system threads; WebKit for web islands"],
  ["compositor", "Chrome compositor and raster", "the renderer's compositor and raster threads, and the display compositor (Viz)"],
  ["gpu", "Chrome GPU process", "the rest of the GPU process: command buffers and Metal submission"],
  ["other", "Unattributed", "threads with no name"],
  ["windowserver", "WindowServer", "above its idle rate, measured just before; on the Mac it also renders the host's layers"],
];
const BUDGET = 1000 / 120;

/** What fills each segment, per renderer: the threads by the names the tool reads. */
export const WHERE = {
  columns: ["DOM and canvas (Chrome)", "GPU (Chrome)", "Mac host"],
  rows: {
    declare: [
      "The page's main thread (CrRendererMain) less Blink's share: the program and the runtime's script, and its GC pauses. The page's workers (DedicatedWorker).",
      "The workers (DedicatedWorker): the program and the runtime, the Vello engine, the frame compositor.",
      "The runtime thread (com.davidtemkin.declare.runtime): the program and the runtime."],
    page: [
      "Blink's share of the main thread: style, layout, paint recording, the commit to the compositor. The renderer's thread pool (ThreadPoolForegroundWorker): V8's compiler and GC helpers, image decoding. Its I/O thread.",
      "The shell page's main thread, which hosts the worker and any islands. The thread pool and I/O thread, as for DOM and canvas.",
      "The main thread: AppKit's input, applying the runtime's commits to the layer tree, the Core Animation commit. JavaScriptCore's compiler (JIT Worklist Helper) and GC (Heap Helper, Heap Collector, libpas scavenger). WebKit's processes, for web islands."],
    compositor: [
      "The renderer's compositor thread (Compositor) and raster threads (CompositorTileWorker); the GPU process's display compositor (VizCompositorThread).",
      "The same.",
      "None: Core Animation renders in WindowServer."],
    gpu: [
      "The GPU process's other threads (CrGpuMain and the rest): command buffers, Metal submission.",
      "The same, carrying the engine's WebGPU work.",
      "None."],
    other: ["Renderer threads with no name.", "The same.", "Host threads with no name."],
    windowserver: [
      "Its CPU above its idle rate, read just before the input: compositing Chrome's window.",
      "The same.",
      "The same: compositing the host's window, and rendering its Core Animation layers."],
  },
};

const RENDERER = { dom: "DOM", canvas: "Canvas", gpu: "GPU", mac: "Mac" };

/** Medians per scenario × renderer × tree: each segment per frame, the total, and the rest. */
export function aggregate({ meta, results }) {
  const rows = [];
  for (const sc of meta.scenarios) for (const rd of meta.renderers) for (const v of meta.variants) {
    const runs = results.filter((r) => r.scenario === sc.id && r.renderer === rd && r.variant === v.label && !r.error && r.frames > 0);
    if (runs.length === 0) { rows.push({ scenario: sc.id, renderer: rd, variant: v.label, n: 0 }); continue; }
    const per = (f) => runs.map(f);
    const seg = {};
    for (const [k] of SEGMENTS) {
      const xs = per((r) => r.seg[k]);
      seg[k] = xs.some((x) => x === null || x === undefined) ? null : median(xs.map((x, i) => x / runs[i].frames));
    }
    const totals = per((r) => Object.values(r.seg).reduce((s, x) => s + (x ?? 0), 0) / r.frames);
    const busiest = per((r) => (r.threads?.[0]?.ms ?? 0) / r.frames);
    rows.push({ scenario: sc.id, renderer: rd, variant: v.label, n: runs.length, seg,
      total: median(totals), totalRange: [Math.min(...totals), Math.max(...totals)],
      busiest: median(busiest), busiestName: runs[0].threads?.[0]?.name ?? "",
      threads: Object.fromEntries((runs[0].threads ?? []).map((t) => [t.name, median(runs.map((r) => (r.threads?.find((u) => u.name === t.name)?.ms ?? 0) / r.frames))])),
      fps: median(per((r) => r.fps)), frames: median(per((r) => r.frames)), gapMax: median(per((r) => r.gapMax)),
      hitches: median(per((r) => r.hitches)), settleMs: median(per((r) => r.settleMs)),
      browserMs: median(per((r) => r.browserMs ?? 0)), errors: results.filter((r) => r.scenario === sc.id && r.renderer === rd && r.variant === v.label && r.error).length });
  }
  return rows;
}

/** With two trees: per scenario × renderer, the change in total work per frame, B against
 *  A, paired round by round — the median of the paired changes, and their range. */
export function paired({ meta, results }) {
  if (meta.variants.length < 2) return [];
  const [A, B] = meta.variants.map((v) => v.label);
  const total = (r) => Object.values(r.seg).reduce((s, x) => s + (x ?? 0), 0) / r.frames;
  const own = (r) => total(r) - (r.seg.windowserver ?? 0) / r.frames;
  const out = [];
  for (const sc of meta.scenarios) for (const rd of meta.renderers) {
    const ch = [], chOwn = [];
    for (let round = 1; round <= meta.rounds; round++) {
      const a = results.find((r) => r.scenario === sc.id && r.renderer === rd && r.variant === A && r.round === round && !r.error && r.frames > 0);
      const b = results.find((r) => r.scenario === sc.id && r.renderer === rd && r.variant === B && r.round === round && !r.error && r.frames > 0);
      if (a && b) { ch.push(100 * (total(b) - total(a)) / total(a)); chOwn.push(100 * (own(b) - own(a)) / own(a)); }
    }
    const range = (xs) => xs.length ? [Math.min(...xs), Math.max(...xs)] : null;
    out.push({ scenario: sc.id, renderer: rd, pairs: ch.length, change: median(ch), range: range(ch), changeOwn: median(chOwn), rangeOwn: range(chOwn) });
  }
  return out;
}

const pct = (x) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}%`;

export function summarize(data) {
  const rows = aggregate(data), two = data.meta.variants.length > 1;
  const f = (x) => x === null || x === undefined ? "   —  " : x.toFixed(2).padStart(6);
  const lines = [`ms per frame shown (medians of ${data.meta.rounds} rounds)`,
    `${"".padEnd(18)}${"".padEnd(two ? 9 : 7)} total   ` + SEGMENTS.map(([k]) => k.slice(0, 6).padStart(6)).join(" ") + "   busiest thread        fps  hitch"];
  for (const r of rows) {
    if (r.n === 0) { lines.push(`${r.scenario.padEnd(18)}${(two ? r.variant + " " : "") + r.renderer.padEnd(7)} no runs`); continue; }
    lines.push(`${r.scenario.padEnd(18)}${(two ? r.variant + " " : "") + r.renderer.padEnd(7)}${f(r.total)}   ` +
      SEGMENTS.map(([k]) => f(r.seg[k])).join(" ") + `   ${f(r.busiest)} ${r.busiestName.slice(0, 14).padEnd(14)} ${String(Math.round(r.fps)).padStart(4)}  ${String(r.hitches).padStart(4)}`);
  }
  for (const p of paired(data)) if (p.change !== null)
    lines.push(`${p.scenario.padEnd(18)}${p.renderer.padEnd(7)} B vs A ${pct(p.change)} (${p.range.map(pct).join(" … ")})  without WindowServer ${pct(p.changeOwn)} (${p.rangeOwn.map(pct).join(" … ")})  ${p.pairs} pairs`);
  return lines.join("\n");
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** `bare`: no document skeleton of its own, for a host that supplies one. */
export function writeReport(data, file, { bare = false, title = null } = {}) {
  const rows = aggregate(data), pairs = paired(data);
  const { meta } = data;
  const page = `${bare ? "" : `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n`}<title>${esc(title ?? `Interactive Benchmark ${meta.started.slice(0, 10)}`)}</title>
<style>${CSS}</style>
<main>
<header><h1>Interactive benchmark</h1>
<p>The work each frame cost, stacked by where it happened. A frame at 120 Hz has ${BUDGET.toFixed(1)} ms; threads run in parallel, so a total above that need not drop frames. The busiest single thread is what sets the frame rate.</p></header>
<section><div class="legend">${SEGMENTS.map(([k, n, d], i) => `<span title="${esc(d)}"><i class="sw s-${k}"></i>${n}</span>`).join("")}</div>
<div class="panels" id="work"></div></section>
<section><h2>Busiest thread per frame</h2><p>Past the dashed line, the thread can't keep up with a 120 Hz display.</p><div class="panels" id="busy"></div></section>
${pairs.length ? `<section><h2>${esc(meta.variants[1].label)} against ${esc(meta.variants[0].label)}</h2><p>Change in work per frame, paired round by round: the median of the paired changes, and their range. WindowServer is shared with everything else on the machine and is the noisiest segment, so the renderer's own work, without it, is given too.</p><div class="tablewrap"><table id="pairs"></table></div></section>` : ""}
<section><h2>All figures</h2><p>Milliseconds per frame shown; medians of ${meta.rounds} rounds.</p><div class="tablewrap"><table id="tbl"></table></div></section>
<section class="notes"><h2>The run</h2><dl id="stamps"></dl>
</section>
<section><h2>What each segment holds</h2><p>Every thread's own CPU time is read by name and put in one segment. Chrome's browser process is left out: it carries this harness's input.</p>
<div class="tablewrap"><table class="where"><thead><tr><th class="l">Segment</th>${WHERE.columns.map((c) => `<th class="l">${esc(c)}</th>`).join("")}</tr></thead><tbody>
${SEGMENTS.map(([k, n]) => `<tr><td class="l"><i class="sw s-${k}"></i> ${n}</td>${WHERE.rows[k].map((t) => `<td class="l">${esc(t)}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div></section>
</main><div id="tip" hidden></div>
<script>const META=${JSON.stringify(meta)};const ROWS=${JSON.stringify(rows)};const PAIRS=${JSON.stringify(pairs)};const SEG=${JSON.stringify(SEGMENTS)};const RN=${JSON.stringify(RENDERER)};const BUDGET=${BUDGET};
${SCRIPT}</script>`;
  writeFileSync(file, page);
}

const CSS = `
:root { --bg:#f6f6f3; --surface:#fcfcfb; --fg:#161614; --fg2:#55544f; --muted:#8a8983; --rule:#e2e1dc; --grid:#ecebe6;
  --declare:#2a78d6; --page:#eb6834; --compositor:#1baf7a; --gpu:#eda100; --windowserver:#e87ba4; --other:#b9b8b1;
  --sans: system-ui, -apple-system, "Helvetica Neue", sans-serif; --mono: ui-monospace, Menlo, monospace; color-scheme: light }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#121211; --surface:#1a1a19; --fg:#f0efec; --fg2:#c3c2b7; --muted:#8d8c85; --rule:#2e2e2b; --grid:#262624;
  --declare:#3987e5; --page:#d95926; --compositor:#199e70; --gpu:#c98500; --windowserver:#d55181; --other:#5d5c57; color-scheme: dark } }
:root[data-theme="dark"] { --bg:#121211; --surface:#1a1a19; --fg:#f0efec; --fg2:#c3c2b7; --muted:#8d8c85; --rule:#2e2e2b; --grid:#262624;
  --declare:#3987e5; --page:#d95926; --compositor:#199e70; --gpu:#c98500; --windowserver:#d55181; --other:#5d5c57; color-scheme: dark }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.55 var(--sans) }
main { max-width:1040px; margin:0 auto; padding-block:36px 56px; padding-left:max(16px, env(safe-area-inset-left, 0px)); padding-right:max(16px, env(safe-area-inset-right, 0px)); display:grid; gap:36px }
h1 { font-size:28px; font-weight:600; margin:0 0 8px } h2 { font-size:18px; font-weight:600; margin:0 } p { margin:0; max-width:70ch; color:var(--fg2) }
section { display:grid; gap:14px }
.legend { display:flex; flex-wrap:wrap; gap:6px 18px; font-size:13px; color:var(--fg2) } .legend span { display:inline-flex; align-items:center; gap:7px; cursor:help }
.sw { width:12px; height:12px; border-radius:3px; display:inline-block }
${SEGMENTS.map(([k]) => `.s-${k}{background:var(--${k})}`).join(" ")}
.s-other { background: repeating-linear-gradient(135deg, var(--other) 0 2px, transparent 2px 5px); border:1px solid var(--other) }
.panels { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 470px), 1fr)); gap:16px }
.panel { background:var(--surface); border:1px solid var(--rule); border-radius:10px; padding:14px 16px 8px; min-width:0 }
.panel h3 { font-size:14px; font-weight:600; margin:0 0 2px } .panel .sub { font-size:12px; color:var(--muted) }
svg { width:100%; height:auto; display:block } svg text { font-family:var(--sans); fill:var(--fg2); font-size:12px }
svg .val { font-family:var(--mono); fill:var(--fg); font-size:11.5px } svg .tick { font-family:var(--mono); fill:var(--muted); font-size:10.5px }
.tablewrap { overflow-x:auto; border:1px solid var(--rule); border-radius:10px; background:var(--surface) }
table { border-collapse:collapse; width:100%; font-size:12.5px; font-variant-numeric:tabular-nums }
th, td { padding:6px 10px; text-align:right; border-bottom:1px solid var(--grid); white-space:nowrap } th { font-weight:500; color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.05em }
td { font-family:var(--mono) } td.l, th.l { text-align:left; font-family:var(--sans) } tr.first td { border-top:1px solid var(--rule) }
table.where td { white-space:normal; font-family:var(--sans); font-size:12.5px; line-height:1.45; vertical-align:top; color:var(--fg2); min-width:200px }
table.where td:first-child { color:var(--fg); font-weight:600; white-space:nowrap; min-width:0 } table.where .sw { width:10px; height:10px; vertical-align:-1px; margin-right:4px }
dl { display:grid; grid-template-columns:max-content 1fr; gap:4px 16px; margin:0; font-size:13.5px } dt { color:var(--muted) } dd { margin:0; color:var(--fg2); font-family:var(--mono); font-size:12.5px; overflow-wrap:anywhere; min-width:0 }
#tip { position:fixed; pointer-events:none; background:var(--surface); color:var(--fg); border:1px solid var(--rule); border-radius:8px; padding:8px 10px; font-size:12.5px; line-height:1.45; box-shadow:0 4px 16px rgba(0,0,0,.12); max-width:300px; z-index:5 }
#tip .k { color:var(--muted) } #tip .v { font-family:var(--mono) }
.hit { fill:transparent } .hit:focus { outline:none } .hit:focus-visible { stroke:var(--fg) }`;

const SCRIPT = `
const NS="http://www.w3.org/2000/svg";
const SHORT={declare:"Declare",page:"Platform",compositor:"Compositor",gpu:"GPU process",other:"Unattrib.",windowserver:"WindowServer"};
const el=(t,a={},p)=>{const e=document.createElementNS(NS,t);for(const k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e;};
const fmt=(v)=>v===null||v===undefined?"—":v.toFixed(v<10?2:1);
const two=META.variants.length>1;
const rowLabel=(r)=>RN[r.renderer]+(two?" "+r.variant:"");
const nice=(v)=>[2,4,5,8,10,15,20,25,30,40,50,60,80,100].find((s)=>s>=v)??Math.ceil(v/20)*20;
const tip=document.getElementById("tip");
const show=(ev,h)=>{tip.innerHTML=h;tip.hidden=false;const b=tip.getBoundingClientRect();let x=ev.clientX+14,y=ev.clientY+14;if(x+b.width>innerWidth-8)x=ev.clientX-b.width-14;if(y+b.height>innerHeight-8)y=ev.clientY-b.height-14;tip.style.left=Math.max(8,x)+"px";tip.style.top=Math.max(8,y)+"px";};
const hide=()=>{tip.hidden=true;};
const kv=(k,v)=>'<div><span class="k">'+k+'</span> <span class="v">'+v+'</span></div>';
function hover(svg,x,y,w,h,label,html){const r=el("rect",{x,y,width:w,height:h,class:"hit",tabindex:0,"aria-label":label},svg);r.addEventListener("pointermove",(e)=>show(e,html));r.addEventListener("pointerleave",hide);r.addEventListener("focus",()=>{const b=r.getBoundingClientRect();show({clientX:b.left+b.width/2,clientY:b.bottom},html);});r.addEventListener("blur",hide);}
// a hatch for the unattributed segment
function defs(svg){const d=el("defs",{},svg);const p=el("pattern",{id:"hatch",width:5,height:5,patternUnits:"userSpaceOnUse",patternTransform:"rotate(45)"},d);el("rect",{width:5,height:5,fill:"var(--surface)"},p);el("rect",{width:2,height:5,fill:"var(--other)"},p);}
function panel(host,sc,kind){
  const rows=ROWS.filter((r)=>r.scenario===sc.id&&r.n>0);
  const p=document.createElement("div");p.className="panel";
  p.innerHTML="<h3>"+sc.name+"</h3><div class='sub'>"+(kind==="work"?"ms of CPU per frame shown, by where it went":"ms per frame on the busiest thread")+"</div>";
  const W=470,lw=two?80:62,vw=kind==="work"?70:170,pw=W-lw-vw,rh=30,top=6,H=top+rows.length*rh+22;
  const max=nice(Math.max(...rows.map((r)=>kind==="work"?Math.max(r.total,r.totalRange[1]):r.busiest),kind==="work"?0:BUDGET)*1.03);
  const x=(v)=>lw+v/max*pw;
  const svg=el("svg",{viewBox:"0 0 "+W+" "+H,role:"img","aria-label":sc.name},p);defs(svg);
  const step=max<=10?2:max<=20?5:max<=50?10:20;
  for(let t=0;t<=max+1e-9;t+=step){el("line",{x1:x(t),x2:x(t),y1:top-2,y2:H-18,stroke:"var(--grid)"},svg);el("text",{x:x(t),y:H-4,"text-anchor":"middle",class:"tick"},svg).textContent=t;}
  if(kind!=="work")el("line",{x1:x(BUDGET),x2:x(BUDGET),y1:top-2,y2:H-18,stroke:"var(--fg)","stroke-width":1.5,"stroke-dasharray":"4 3"},svg);
  rows.forEach((r,i)=>{
    const y0=top+i*rh,by=y0+6,bh=16;
    el("text",{x:0,y:by+bh/2,"dominant-baseline":"middle"},svg).textContent=rowLabel(r);
    let html="<b>"+rowLabel(r)+"</b> · "+sc.name;
    if(kind==="work"){
      let at=0;
      for(const [k,n] of SEG){const v=r.seg[k];if(!v)continue;const w=x(at+v)-x(at);el("rect",{x:x(at)+(at>0?1:0),y:by,width:Math.max(0.5,w-(at>0?1:0)),height:bh,rx:2,fill:k==="other"?"url(#hatch)":"var(--"+k+")"},svg);at+=v;}
      el("text",{x:W-vw+8,y:by+bh/2,"dominant-baseline":"middle",class:"val"},svg).textContent=fmt(r.total)+" ms";
      html+=SEG.map(([k,n])=>kv(n,r.seg[k]===null?"n/a":fmt(r.seg[k])+" ms")).join("")+kv("total",fmt(r.total)+" ms ("+fmt(r.totalRange[0])+"–"+fmt(r.totalRange[1])+")")+kv("frames/s",Math.round(r.fps))+kv("hitches",r.hitches);
    }else{
      el("rect",{x:x(0),y:by,width:Math.max(1,x(r.busiest)-x(0)),height:bh,rx:2,fill:"var(--declare)",opacity:.85},svg);
      el("text",{x:W-vw+8,y:by+bh/2,"dominant-baseline":"middle",class:"val"},svg).textContent=fmt(r.busiest)+" ms";
      el("text",{x:W-vw+62,y:by+bh/2,"dominant-baseline":"middle",class:"tick"},svg).textContent=r.busiestName.replace(/ \\((renderer|GPU process)\\)/,"").slice(0,20);
      html+=Object.entries(r.threads).map(([n,v])=>kv(n,fmt(v)+" ms")).join("");
    }
    hover(svg,0,y0,W,rh,rowLabel(r),html);
  });
  host.appendChild(p);
}
for(const sc of META.scenarios){panel(document.getElementById("work"),sc,"work");panel(document.getElementById("busy"),sc,"busy");}
const name=(id)=>META.scenarios.find((s)=>s.id===id).name;
const t=document.getElementById("tbl");
t.innerHTML="<thead><tr><th class='l'>Scenario</th><th class='l'>Renderer</th><th>Total</th>"+SEG.map(([k])=>"<th>"+SHORT[k]+"</th>").join("")+"<th>Busiest thread</th><th>Frames/s</th><th>Longest gap</th><th>Hitches</th><th>Runs</th></tr></thead>";
const tb=document.createElement("tbody");let last="";
for(const r of ROWS){const tr=document.createElement("tr");if(r.scenario!==last)tr.className="first";
  tr.innerHTML="<td class='l'><b>"+(r.scenario!==last?name(r.scenario):"")+"</b></td><td class='l'>"+rowLabel(r)+"</td>"+(r.n===0?"<td colspan='"+(SEG.length+6)+"' class='l'>no runs</td>":
  "<td>"+fmt(r.total)+"</td>"+SEG.map(([k])=>"<td>"+fmt(r.seg[k])+"</td>").join("")+"<td>"+fmt(r.busiest)+"</td><td>"+Math.round(r.fps)+"</td><td>"+Math.round(r.gapMax)+"</td><td>"+r.hitches+"</td><td>"+r.n+(r.errors?" ("+r.errors+" failed)":"")+"</td>");
  last=r.scenario;tb.appendChild(tr);}
t.appendChild(tb);
const pt=document.getElementById("pairs");
if(pt){const pc=(x)=>x===null||x===undefined?"—":(x>=0?"+":"")+x.toFixed(1)+"%";
pt.innerHTML="<thead><tr><th class='l'>Scenario</th><th class='l'>Renderer</th><th>Total</th><th>Range</th><th>Without WindowServer</th><th>Range</th><th>Pairs</th></tr></thead><tbody>"+PAIRS.map((p)=>"<tr><td class='l'>"+name(p.scenario)+"</td><td class='l'>"+RN[p.renderer]+"</td><td>"+pc(p.change)+"</td><td>"+(p.range?p.range.map(pc).join(" … "):"—")+"</td><td>"+pc(p.changeOwn)+"</td><td>"+(p.rangeOwn?p.rangeOwn.map(pc).join(" … "):"—")+"</td><td>"+p.pairs+"</td></tr>").join("")+"</tbody>";}
const st=document.getElementById("stamps");const m=META.machine;
const items=[["Started",META.started],["Machine",m.model+" · "+m.chip+" · "+m.cores+" cores"],["macOS",m.macOS],["Chrome",META.chrome??"—"],
  ["Load (1/5/15 min)",META.loadBefore.join(" / ")+" before, "+(META.loadAfter??[]).join(" / ")+" after"],
  ["Scenarios","version "+META.scenariosVersion+" · "+META.size.join("×")+" · input every "+META.inputEvery+" ms · "+META.rounds+" rounds, order alternating"]];
for(const v of META.variants)items.push(["Tree"+(two?" "+v.label:""),v.tree.root+" · "+v.tree.version+" · build "+v.tree.build+(v.mac?" · Mac app "+v.mac.app+" (toolchain "+v.mac.toolchain+")":"")]);
st.innerHTML=items.map(([k,v])=>"<dt>"+k+"</dt><dd>"+String(v).replace(/[&<>]/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;"})[c])+"</dd>").join("");
`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) { console.error("usage: report.mjs results.json [--out report.html]"); process.exit(2); }
  const data = JSON.parse(readFileSync(file, "utf8"));
  const i = process.argv.indexOf("--out");
  const out = i > 0 ? process.argv[i + 1] : path.join(path.dirname(file), "report.html");
  const t = process.argv.indexOf("--title");
  writeReport(data, out, { bare: process.argv.includes("--bare"), title: t > 0 ? process.argv[t + 1] : null });
  console.log(summarize(data));
  console.log(`\n${out}`);
}
