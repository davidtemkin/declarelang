// profile-time — where ALL the time went, from Chrome's trace (declare-profile,
// drive.profile).
//
// The page's main thread, sample by sample (the JavaScript engine's sampler, every
// millisecond: the DevTools Profiler, on the trace's clock), each sample's time
// given to whoever owns the code running then:
//
//   Declare        the program's rules and handlers (`declare/Class.member`), the
//                  runtime (its bundles), the kernel (WebAssembly)
//   your scripts   the program's script code (`declare-scripts`, and a bundle of what
//                  it imports, `declare-scripts/bundle`), by the file each line came
//                  from (compile.ts records it, runtime script-map.ts reads it)
//   libraries      in that bundle, each package by name; a script from another
//                  origin, by its file
//   the browser    no JavaScript running: what the trace says the thread was doing —
//                  style, layout, paint, garbage collection, compiling code, decoding
//                  images, or its other work
//
// A sample in a function with no file of its own (a built-in such as JSON.parse) is
// its caller's, as any profiler charges a system library to the code that called it.
// The lines add up to the time the main thread was busy; the rest of what was
// recorded it was idle. Requests: each one's time from sending to its last byte,
// and how much of that the page waited with nothing else to do.

const ms1 = (n) => n.toFixed(1);
const msText = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms < 10 ? ms1(ms) : Math.round(ms)} ms`);

const NATIVE = [
  [/^(UpdateLayoutTree|RecalculateStyles|ParseAuthorStyleSheet|Document::updateStyle)$/, "render", "style"],
  [/^(Layout|UpdateLayout|LocalFrameView::layout)$/, "render", "layout"],
  [/^(Paint|PrePaint|Layerize|UpdateLayer|UpdateLayerTree|CompositeLayers|PaintImage)$/, "render", "paint"],
  [/^(MajorGC|MinorGC|V8\.GC|BlinkGC|ThreadState::)/, "gc", null],
  [/^(v8\.(compile|parse|produce|deserialize)|V8\.(Compile|Parse)|CompileScript|v8\.wasm\.|wasm\..*[Cc]ompile|CacheScript)/, "code", null],
  [/^(Decode Image|ImageDecodeTask|Decode LazyPixelRef|Draw LazyPixelRef|ImageResource)/, "decode", null],
];
const nativeKind = (name) => { for (const [re, g, part] of NATIVE) if (re.test(name)) return { group: g, part }; return null; };

/** The package a node_modules path belongs to: `@firebase/database`, `idb`. */
const pkgOf = (path) => /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1] ?? null;
const fileOf = (u) => { try { const p = new URL(u).pathname; return p.slice(p.lastIndexOf("/") + 1) || p; } catch { return u; } };
const PLATFORM = /^(\/[^/]+)?\/(bundles|runtime|browser|compiler|library|gpu)\//;

/** The file a line (0-based, in its function's source) of the program's script
 *  code is in, from the map the code registered as it loaded (runtime
 *  script-map.ts): V8 puts two lines of `new Function` header before the body. */
export function scriptFile(map, url, line) {
  const e = map?.[url];
  if (e === undefined || !Array.isArray(e.runs) || e.runs.length === 0) return null;
  const rel = line - 2 - (e.lead ?? 0);
  let run = e.runs[0];
  for (const r of e.runs) { if (r[0] > rel) break; run = r; }
  return run[1];
}
/** The same, with the line in the program's own file (1-based), else null. */
export function scriptWhere(map, url, line) {
  const e = map?.[url];
  if (e === undefined || !Array.isArray(e.runs) || e.runs.length === 0) return null;
  const rel = line - 2 - (e.lead ?? 0);
  let run = e.runs[0];
  for (const r of e.runs) { if (r[0] > rel) break; run = r; }
  return run[2] !== undefined ? `${run[1]}:${run[2] + (rel - run[0])}` : run[1];
}

/** Who owns code at `url`, its function starting on `line`. */
function ownerOf(url, line, ctx) {
  if (url === "declare-scripts/bundle" || url === "declare-scripts") {
    const file = scriptFile(ctx.scriptMap, url, line);
    // the glue around a bundle of imports: what it does is compile and start the bundle
    if (file === null) return url === "declare-scripts" ? { group: "code", part: null } : { group: "scripts", part: "the program's script" };
    const pkg = pkgOf(file);
    return pkg !== null ? { group: "libraries", part: pkg } : { group: "scripts", part: file };
  }
  if (url.startsWith("declare/")) return { group: "declare", part: "your rules and handlers" };
  if (url.startsWith("wasm://")) return { group: "declare", part: "the kernel" };
  if (url.startsWith("pptr:")) return { group: "driver", part: null };
  let u;
  try { u = new URL(url); } catch { return { group: "scripts", part: url }; }
  const pkg = pkgOf(u.pathname);
  if (pkg !== null) return { group: "libraries", part: pkg };
  if (u.origin === ctx.origin && PLATFORM.test(u.pathname)) return { group: "declare", part: "the runtime" };
  if (u.pathname.startsWith("/__verify__/")) return { group: "driver", part: null };   // verify's own page
  if (u.pathname === "/compile" || u.pathname.startsWith("/__")) return { group: "declare", part: "the runtime" };   // the dev server's own (compiling, its identity)
  if (u.pathname.endsWith(".declare")) return { group: "declare", part: "the runtime" };   // the dev server's page for a program, booting it
  if (u.origin !== ctx.origin) return { group: "libraries", part: `${fileOf(url)} (${u.host})` };
  return { group: "scripts", part: u.pathname.replace(/^\//, "") || "the page" };
}

/** The page's renderer and its main thread: where Declare marked its settles, else
 *  the busiest renderer main thread. */
function pageThread(events, pid) {
  const names = {};
  for (const e of events) if (e.name === "thread_name") names[`${e.pid}:${e.tid}`] = e.args?.name ?? "";
  const mains = Object.entries(names).filter(([, n]) => n === "CrRendererMain").map(([k]) => k.split(":").map(Number));
  const main = mains.find(([p]) => p === pid) ?? mains[0];
  return main === undefined ? null : { pid: main[0], tid: main[1] };
}

/** `analyzeTime(events, profile, { pid, modules, origin })` → the account, or null
 *  when there is nothing to read. `events`: the trace; `profile`: the Profiler's
 *  (`Profiler.stop`) for the page's main thread, on the trace's clock. */
export function analyzeTime(events, profile, { pid = null, scriptMap = {}, origin = null } = {}) {
  const th = pageThread(events, pid);
  if (th === null || profile == null) return null;
  const on = (e) => e.pid === th.pid && e.tid === th.tid;
  const nodes = new Map(), samples = [];
  for (const n of profile.nodes ?? []) nodes.set(n.id, n);
  const parentOf = new Map();   // the Profiler lists children; the walk goes up
  for (const n of profile.nodes ?? []) for (const c of n.children ?? []) parentOf.set(c, n.id);
  let t = profile.startTime ?? 0;
  (profile.samples ?? []).forEach((id, i) => { t += profile.timeDeltas?.[i] ?? 0; samples.push([t, id]); });
  // the sampler's deltas can step back a little: in time order, so no sample's span is negative
  samples.sort((a, b) => a[0] - b[0]);
  if (samples.length < 2) return null;
  // what the thread was doing when no JavaScript ran: its innermost native event
  const busy = [], natives = [];
  for (const e of events) {
    if (!on(e) || e.ph !== "X" || !e.dur) continue;
    if (e.name === "ThreadControllerImpl::RunTask" || e.name === "RunTask") busy.push([e.ts, e.ts + e.dur]);
    const k = nativeKind(e.name);
    if (k !== null) natives.push([e.ts, e.ts + e.dur, k]);
  }
  busy.sort((a, b) => a[0] - b[0]); natives.sort((a, b) => a[0] - b[0]);
  const pageOrigin = origin ?? (() => { for (const e of events) if (e.name === "ResourceSendRequest" && e.pid === th.pid && e.args?.data?.resourceType === "Document") { try { return new URL(e.args.data.url).origin; } catch { /* next */ } } return null; })();
  const ctx = { scriptMap, origin: pageOrigin };
  const owners = new Map();
  const owner = (id) => {
    if (owners.has(id)) return owners.get(id);
    let o = null;
    for (let n = nodes.get(id); n !== undefined && o === null; n = nodes.get(parentOf.get(n.id))) {
      const f = n.callFrame ?? {};
      if (f.functionName === "(garbage collector)") o = { group: "gc", part: null };
      else if (f.functionName === "(idle)") o = { group: "idle", part: null };
      else if (f.functionName === "(program)" || f.functionName === "(root)") o = { group: "native", part: null };
      else if (f.url) o = ownerOf(f.url, f.lineNumber ?? 0, ctx);
    }
    o ??= { group: "native", part: null };
    owners.set(id, o);
    return o;
  };
  // sweep the samples in time, with the intervals open at each
  const step = [];
  for (let i = 0; i < samples.length; i++) step.push((samples[i + 1]?.[0] ?? samples[i][0]) - samples[i][0]);
  const typical = [...step].sort((a, b) => a - b)[Math.floor(step.length / 2)] ?? 0;
  step[step.length - 1] = typical;
  const cls = [];   // per sample: { group, part }
  let bi = 0, ni = 0;
  const open = [];
  for (let i = 0; i < samples.length; i++) {
    const [at, id] = samples[i];
    let o = owner(id);
    if (o.group === "native") {
      while (bi < busy.length && busy[bi][1] < at) bi++;
      const inTask = bi < busy.length && busy[bi][0] <= at;
      while (ni < natives.length && natives[ni][0] <= at) open.push(natives[ni++]);
      for (let k = open.length - 1; k >= 0; k--) if (open[k][1] < at) open.splice(k, 1);
      // the innermost: the latest to start among those open
      const inner = open.length > 0 ? open.reduce((a, b) => (b[0] >= a[0] ? b : a)) : null;
      o = inner !== null ? inner[2] : inTask ? { group: "other", part: null } : { group: "idle", part: null };
    }
    cls.push(o);
  }
  const account = (a = -Infinity, b = Infinity) => {
    const by = new Map();
    let busyUs = 0, idleUs = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i][0];
      if (s < a || s >= b) continue;
      const o = cls[i], d = step[i];
      if (o.group === "idle") { idleUs += d; continue; }
      busyUs += d;
      const g = by.get(o.group) ?? { group: o.group, us: 0, parts: new Map() };
      g.us += d;
      if (o.part !== null) g.parts.set(o.part, (g.parts.get(o.part) ?? 0) + d);
      by.set(o.group, g);
    }
    const groups = [...by.values()].map((g) => ({ group: g.group, ms: g.us / 1000, parts: [...g.parts].map(([part, us]) => ({ part, ms: us / 1000 })).sort((x, y) => y.ms - x.ms) })).sort((x, y) => y.ms - x.ms);
    return { busyMs: busyUs / 1000, idleMs: idleUs / 1000, groups };
  };
  const all = account();
  const start = samples[0][0], end = samples[samples.length - 1][0] + typical;
  // requests: sent → last byte; and the part of it the page had nothing else to do
  const sent = new Map(), requests = [];
  for (const e of events) {
    if (e.pid !== th.pid) continue;
    const d = e.args?.data;
    if (e.name === "ResourceSendRequest" && d?.requestId) sent.set(d.requestId, { url: d.url ?? "", at: e.ts });
    else if (e.name === "ResourceFinish" && d?.requestId && sent.has(d.requestId)) {
      // the network's own finish (`finishTime`, seconds on the trace's clock), not when the
      // main thread got round to it: a busy page makes a fast answer look slow
      const r = sent.get(d.requestId); sent.delete(d.requestId);
      const end = typeof d.finishTime === "number" && d.finishTime > 0 ? d.finishTime * 1e6 : e.ts;
      requests.push({ url: r.url, at: r.at, end, ms: (end - r.at) / 1000, failed: d.didFail === true });
    }
  }
  for (const [, r] of sent) requests.push({ url: r.url, at: r.at, end: end, ms: (end - r.at) / 1000, unfinished: true });
  // Declare's own files (the runtime's modules, the checking tool's page) apart from the program's requests
  const ours = (r) => { const o = ownerOf(r.url, 0, ctx); return o.group === "declare" || o.group === "driver"; };
  const program = requests.filter((r) => !ours(r));
  const flights = [];
  for (const r of [...requests].sort((x, y) => x.at - y.at)) { const l = flights[flights.length - 1]; if (l && r.at <= l[1]) l[1] = Math.max(l[1], r.end); else flights.push([r.at, r.end]); }
  let waitedIdleUs = 0, fi = 0;
  for (let i = 0; i < samples.length; i++) {
    if (cls[i].group !== "idle") continue;
    const s = samples[i][0];
    while (fi < flights.length && flights[fi][1] < s) fi++;
    if (fi < flights.length && flights[fi][0] <= s) waitedIdleUs += step[i];
  }
  // functions, by self and total time: the program's and its libraries' by name,
  // file and line; Declare's and the browser's as one line each (its parts are in
  // the account above, and the turns below say what in the program caused them)
  const fns = new Map();
  const keyOf = (n) => {
    const f = n.callFrame ?? {};
    const o = owner(n.id);
    if (o.group === "scripts" || o.group === "libraries") {
      const where = (f.url === "declare-scripts/bundle" || f.url === "declare-scripts") ? scriptWhere(ctx.scriptMap, f.url, f.lineNumber ?? 0) ?? o.part : `${fileOf(f.url)}:${(f.lineNumber ?? 0) + 1}`;
      const name = f.functionName && f.functionName !== "eval" ? f.functionName : "(a function)";
      return { key: `${name}@${where}`, name, where, owner: o.part };
    }
    return null;
  };
  for (let i = 0; i < samples.length; i++) {
    if (cls[i].group === "idle") continue;
    const d = step[i];
    const seen = new Set();
    let first = true;
    for (let n = nodes.get(samples[i][1]); n !== undefined; n = nodes.get(parentOf.get(n.id))) {
      // a built-in (no file) is its caller's: skip it, keeping its time as self for the caller
      const cf = n.callFrame ?? {};
      if (!cf.url && !/^\(/.test(cf.functionName ?? "")) continue;
      const k = keyOf(n);
      if (k === null) { first = false; continue; }
      const e = fns.get(k.key) ?? { ...k, selfMs: 0, totalMs: 0 };
      if (first) e.selfMs += d / 1000;
      if (!seen.has(k.key)) { e.totalMs += d / 1000; seen.add(k.key); }
      fns.set(k.key, e);
      first = false;
    }
  }
  return {
    functions: [...fns.values()].sort((a, b) => b.selfMs - a.selfMs || b.totalMs - a.totalMs).slice(0, 40),
    recordedMs: (end - start) / 1000, busyMs: all.busyMs, idleMs: all.idleMs, groups: all.groups,
    network: { requests: program.length, declareFiles: requests.length - program.length, longest: [...program].sort((x, y) => y.ms - x.ms).slice(0, 3), waitedIdleMs: waitedIdleUs / 1000 },
    /** The same account over a stretch of the trace (a frame's main-thread time). */
    within: (a, b) => account(a, b),
  };
}

const GROUP = {
  declare: "Declare",
  render: "the browser drawing it",
  scripts: "your scripts",
  libraries: "libraries",
  code: "loading code (parsing and compiling JavaScript)",
  gc: "garbage collection",
  decode: "decoding images",
  other: "the browser's other work (tasks, input, loading the page)",
  driver: "the checking tool's own calls into the page",
};

/** One group as a line: `libraries 230 ms: @firebase/database 190 · idb 4`. */
export function groupText(g) {
  const parts = g.parts.filter((p) => p.ms >= 0.05).slice(0, 6);
  return `${GROUP[g.group] ?? g.group} ${msText(g.ms)}${parts.length > 0 ? `: ${parts.map((p) => `${p.part} ${msText(p.ms)}`).join(" · ")}` : ""}`;
}

/** One group inside a frame's line: its parts by name where it has them
 *  (`@firebase/database 28.4`), else the group (`garbage collection 4.0`). */
export function frameGroupText(g) {
  const parts = g.parts.filter((p) => p.ms >= 0.1);
  if (parts.length === 0) return `${GROUP[g.group] ?? g.group} ${ms1(g.ms)}`;
  return parts.slice(0, 3).map((p) => `${p.part} ${ms1(p.ms)}`).join(" · ");
}

/** The account as the profile's first lines. */
export function timeText(t) {
  if (t == null) return null;
  const out = [`where the time went: ${msText(t.recordedMs)} recorded · the main thread busy ${msText(t.busyMs)}, idle ${msText(t.idleMs)}`];
  for (const g of t.groups) if (g.ms >= 0.05) out.push(`  ${groupText(g)}`);
  const n = t.network;
  if (n.requests > 0 || n.declareFiles > 0) {
    const name = (r) => { try { const u = new URL(r.url); return (u.pathname.slice(u.pathname.lastIndexOf("/") + 1) || u.host) + (u.search ? "?…" : ""); } catch { return r.url.slice(0, 60); } };
    const list = n.longest.map((r) => `${name(r)} ${msText(r.ms)}${r.unfinished ? " (unfinished)" : r.failed ? " (failed)" : ""}`).join(" · ");
    out.push(`  waiting on the network: ${n.requests} request${n.requests === 1 ? "" : "s"} from the program${n.requests > 0 ? `, the longest ${list}` : ""}${n.declareFiles > 0 ? `; ${n.declareFiles} for Declare's own files` : ""}${n.waitedIdleMs >= 1 ? ` — the page had nothing else to do for ${msText(n.waitedIdleMs)} of it all` : ""}`);
  }
  out.push("  (the JavaScript engine's samples, each given to whoever owns the code running then, a built-in to the code that called it. Sampling slows JavaScript, as in any profiler: --no-samples for true times)");
  return out.join("\n");
}

// ── the browser's part of the timeline ──────────────────────────────────────
// What only a browser knows, on the page's clock (performance.now), for the
// runtime's timeline (profile.ts): when the page loaded, the program's requests the
// runtime did not make itself — a script's fetch, a library's — each named by the
// code that started it (its initiator's stack), and websocket traffic, in bursts.
// From the DevTools Network domain, whose clock converts through any request's
// wall time.

/** `net`: [method, params] Network events; `page`: { timeOrigin, origin, response,
 *  dcl, load, fcp }; `scriptMap`: the program's (script-map.ts); `from`: the page
 *  clock's time recording began. → [{ at, text }]. */
export function browserTimeline(net, page, scriptMap, from = 0) {
  const out = [];
  if (page == null) return out;
  let off = null;
  for (const [m, p] of net) if (m === "Network.requestWillBeSent" && typeof p.wallTime === "number") { off = p.wallTime * 1000 - p.timestamp * 1000; break; }
  const at = (ts) => (off === null ? null : ts * 1000 + off - page.timeOrigin);
  const add = (t, text) => { if (t !== null && t >= from - 1) out.push({ at: t, text }); };
  if (from <= 1) {
    if (page.response != null) add(page.response, "the page's HTML arrived");
    if (page.fcp != null) add(page.fcp, "the first paint with content");
    if (page.dcl != null) add(page.dcl, "the page's document was parsed (DOMContentLoaded)");
    if (page.load != null) add(page.load, "the page loaded (load)");
  }
  const ctx = { scriptMap, origin: page.origin };
  // who started it: the innermost frame of the program's script code, and the library it was in
  const startedBy = (init) => {
    const frames = [];
    for (let st = init?.stack; st != null; st = st.parent) for (const f of st.callFrames ?? []) frames.push(f);
    let mine = null, lib = null, declare = false;
    for (const f of frames) {
      if (!f.url) continue;
      const o = ownerOf(f.url, f.lineNumber ?? 0, ctx);
      if (o.group === "declare") { if (mine === null && lib === null) declare = true; continue; }
      if (o.group === "libraries" && lib === null) lib = o.part;
      if (o.group === "scripts" && mine === null) { const w = scriptWhere(ctx.scriptMap, f.url, f.lineNumber ?? 0) ?? o.part; mine = f.functionName && f.functionName !== "eval" ? `${f.functionName} (${w})` : `a function at ${w}`; }
    }
    return { mine, lib, declare };
  };
  const reqs = new Map(), sockets = new Map();
  for (const [m, p] of net) {
    if (m === "Network.requestWillBeSent") {
      if (p.type === "Document" || /^data:|^blob:/.test(p.request?.url ?? "")) continue;
      let u; try { u = new URL(p.request.url); } catch { continue; }
      const own = u.origin === page.origin && (PLATFORM.test(u.pathname) || u.pathname.startsWith("/__verify__/") || u.pathname.endsWith(".declare"));
      if (own) continue;
      const who = startedBy(p.initiator);
      // the runtime's own requests (a data source, an image) are in its timeline already
      if (who.declare || (p.initiator?.type === "script" && who.mine === null && who.lib === null)) continue;
      reqs.set(p.requestId, { url: p.request.url, at: at(p.timestamp), end: null, bytes: 0, failed: false, who, type: p.type });
    } else if (m === "Network.loadingFinished" && reqs.has(p.requestId)) { const r = reqs.get(p.requestId); r.end = at(p.timestamp); r.bytes = p.encodedDataLength ?? 0; }
    else if (m === "Network.loadingFailed" && reqs.has(p.requestId)) { const r = reqs.get(p.requestId); r.end = at(p.timestamp); r.failed = true; }
    else if (m === "Network.webSocketCreated") sockets.set(p.requestId, { url: p.url, at: null, who: startedBy(p.initiator), frames: [] });
    else if ((m === "Network.webSocketFrameReceived" || m === "Network.webSocketFrameSent") && sockets.has(p.requestId)) {
      const s = sockets.get(p.requestId);
      s.frames.push({ at: at(p.timestamp), got: m.endsWith("Received"), bytes: (p.response?.payloadData ?? "").length });
    }
  }
  const name = (u) => { try { const x = new URL(u); return (x.pathname.slice(x.pathname.lastIndexOf("/") + 1) || x.host) + (x.search ? "?…" : ""); } catch { return u.slice(0, 60); } };
  const whoText = (w) => w.mine !== null ? `, started by ${w.mine}${w.lib !== null ? ` in ${w.lib}` : ""}` : w.lib !== null ? `, started by ${w.lib}` : "";
  const kb = (b) => (b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`);
  for (const r of reqs.values()) {
    add(r.at, `${name(r.url)} requested (${(r.type ?? "").toLowerCase() || "request"})${whoText(r.who)}`);
    if (r.end !== null) add(r.end, `  ↳ ${name(r.url)} ${r.failed ? "failed" : "answered"} after ${ms1(r.end - r.at)} ms${r.bytes > 0 ? ` (${kb(r.bytes)})` : ""}`);
  }
  for (const s of sockets.values()) {
    const host = (() => { try { return new URL(s.url).host; } catch { return s.url; } })();
    const first = s.frames[0]?.at ?? null;
    add(first, `websocket ${host} in use${whoText(s.who)}`);
    // received frames, in bursts (a gap of a quarter second or more starts another)
    let burst = null;
    const flush = () => { if (burst !== null) add(burst.a, `  ↳ ${host}: ${burst.n} frame${burst.n === 1 ? "" : "s"} received, ${kb(burst.bytes)}${burst.b - burst.a >= 1 ? `, until ${Math.round(burst.b)}` : ""}`); burst = null; };
    for (const f of s.frames) {
      if (!f.got || f.at === null) continue;
      if (burst !== null && f.at - burst.b > 250) flush();
      burst ??= { a: f.at, b: f.at, n: 0, bytes: 0 };
      burst.b = f.at; burst.n++; burst.bytes += f.bytes;
    }
    flush();
  }
  return out;
}

/** The program's and its libraries' functions, by self time, as text. */
export function functionsText(t) {
  if (t == null) return null;
  const list = t.functions.filter((f) => f.totalMs >= 0.5).slice(0, 25);
  if (list.length === 0) return "functions: none of the program's or its libraries' took a measurable time";
  const out = ["functions, the program's and its libraries', by self time (self · total, with what they called · where)"];
  for (const f of list) out.push(`  ${ms1(f.selfMs).padStart(7)} ${ms1(f.totalMs).padStart(7)}  ${f.name}  ${f.where}${f.owner !== f.where && !f.where.startsWith(f.owner) ? `  (${f.owner})` : ""}`);
  out.push("  (Declare's own work, and the browser's, are in the account above by part; the turns say what in the program caused them)");
  return out.join("\n");
}
