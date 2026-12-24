// dev-build-walk — a program as the dev server serves it and as `declarec` builds it, used side by side.
//
//   node test/dev-build-walk.mjs [--steps 40] [--seeds 1] [--jobs 4] [--phone] [--render canvas] [program …]
//
// Both pages are given the same presses, keys, typing, wheel, drags, resizes and change of appearance,
// chosen at random from what is on the page, and after each step every element's box, text, role and
// look must be the same, and so must the page's, where it was sent, and what was reported. Where they
// differ, the development page is walked again against itself: a program that differs from itself
// proves nothing there, and is said to be unsteady rather than different.
//
// What may differ is listed in tools/internal/dev-build.mjs. The walk is not part of a run of the
// tests: test/dev-build.test.mjs asks for it when a file that decides a difference has changed, and
//
//   node test/dev-build-walk.mjs --record
//
// walks every app (desktop and phone sizes, and the canvas renderer) and notes it in test/dev-build-walked.json.
import http from "node:http";
import path from "node:path";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDeclareServer } from "../server/create.mjs";
import { buildProduction } from "../tools/declarec.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { WALKED_FOR } from "../tools/internal/dev-build.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The files that decide a difference, as they are now. */
export const walkedFor = () => Object.fromEntries(WALKED_FOR.map((f) => [f, createHash("sha256").update(readFileSync(path.join(ROOT, f))).digest("hex").slice(0, 16)]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** THE PAGE'S CLOCK, HELD BY THE WALK: time, frames and timers move only when `__turn(n)` moves them,
 *  the same n in both pages, and never while something asked for is still on its way — so a program
 *  that never stops moving is at the same moment in both. Random numbers are one sequence. */
const SAME = () => {
  let s = 7; Math.random = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const T0 = 1797890400000, D = Date, realFrame = requestAnimationFrame.bind(window), realNow = performance.now.bind(performance), realFetch = window.fetch.bind(window);
  let T = 0, ids = 1, away = 0; const timers = new Map(); let frames = new Map();
  performance.now = () => T;
  globalThis.Date = new Proxy(D, { construct: (t, a) => a.length === 0 ? new t(T0 + T) : new t(...a), get: (t, k) => k === "now" ? () => T0 + T : Reflect.get(t, k), apply: () => new D(T0 + T).toString() });
  Object.defineProperty(Event.prototype, "timeStamp", { get: () => T });
  window.requestAnimationFrame = (f) => { frames.set(ids, f); return ids++; }; window.cancelAnimationFrame = (i) => { frames.delete(i); };
  const later = (again) => (f, ms = 0, ...a) => { ms = Math.max(0, Number(ms) || 0); timers.set(ids, { at: T + ms, every: again ? Math.max(1, ms) : 0, f: () => f(...a) }); return ids++; };
  window.setTimeout = later(false); window.setInterval = later(true); window.clearTimeout = window.clearInterval = (i) => { timers.delete(i); };
  window.requestIdleCallback = (f) => later(false)(() => f({ didTimeout: false, timeRemaining: () => 50 }), 1); window.cancelIdleCallback = window.clearTimeout;
  window.fetch = async (...a) => { away++; try { const r = await realFetch(...a), b = await r.arrayBuffer(); const out = new Response([101, 204, 205, 304].includes(r.status) ? null : b, { status: r.status, statusText: r.statusText, headers: r.headers }); Object.defineProperty(out, "url", { value: r.url }); return out; } finally { realFrame(() => away--); } };
  // (a picture asked for before it is put on the page is on its way too)
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", { ...src, set(v) {
    src.set.call(this, v);
    if (this.complete || this.loading === "lazy") return;
    away++; let on = true; const here = () => { if (on) { on = false; realFrame(() => away--); } };
    this.addEventListener("load", here, { once: true }); this.addEventListener("error", here, { once: true });
  } });
  const waiting = () => away > 0 || document.fonts.status === "loading" || [...document.images].some((i) => !i.complete);
  const run = (f, ...a) => { try { f(...a); } catch (e) { reportError(e); } };
  const moment = (dt) => { T += dt; for (const [i, t] of [...timers].filter(([, t]) => t.at <= T).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])) { if (!timers.has(i)) continue; if (t.every > 0) t.at = T + t.every; else timers.delete(i); run(t.f); } const now = frames; frames = new Map(); for (const f of now.values()) run(f, T); };
  // (n frames of 16 ms; `still`: none of them moves time — what a boot does before it is up)
  globalThis.__turn = (n, still = false) => new Promise((done) => { const t0 = realNow(); const step = () => { if (waiting() && realNow() - t0 < 15000) return realFrame(step); if (n-- <= 0) return done(); moment(still ? 0 : 16); realFrame(step); }; realFrame(step); });
  globalThis.__went = []; window.open = (u) => { __went.push("open " + u); return null; };
};
/** Every element of the program's, as a person and a screen reader have it. */
const LOOK = () => {
  const out = [], r1 = (n) => Math.round(n * 10) / 10, at = (u) => u.replace(location.origin, "").replace(/\.built\.html/, ".declare").replace(/\?render=\w+/, "");
  const h = getComputedStyle(document.documentElement), b = getComputedStyle(document.body);
  // (page-title, tools/internal/dev-build.mjs: a program that does not name itself)
  out.push(["PAGE", document.title.replace(/ · Declare$/, ""), at(location.href), h.color, h.colorScheme, document.querySelector("meta[name=color-scheme]")?.content ?? "", b.backgroundColor, h.backgroundColor, b.height, r1(scrollX), r1(scrollY), document.documentElement.scrollHeight, __went.map(at).join()].join("|"));
  // what a canvas has painted (a drawing's, and the whole program's under render=canvas): its mean color
  // in each cell of a grid, compared to within a shade (`differ`) — two paintings of one thing in
  // another order can come out a level or two apart at a few pixels
  const painted = (e) => { if (e.tagName !== "CANVAS" || e.width === 0 || e.height === 0) return "";
    const w = Math.min(120, e.width), h = Math.min(80, e.height), c = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true }); c.imageSmoothingQuality = "high";
    try { c.drawImage(e, 0, 0, w, h); return `${e.width}x${e.height} painted ${[...c.getImageData(0, 0, w, h).data].join(" ")}`; } catch { return "unread"; } };
  for (const e of document.querySelectorAll("#host, #host *")) {
    const b = e.getBoundingClientRect(), c = getComputedStyle(e);
    const own = painted(e) || (e.childElementCount === 0 ? (e.value ?? e.textContent ?? "") : "");
    out.push([e.tagName, r1(b.x), r1(b.y), r1(b.width), r1(b.height), own.slice(0, 60), e.getAttribute("role") ?? "", [...e.attributes].filter((a) => /^aria-|^href$|^src$|^tabindex$|^type$|^autocomplete$/.test(a.name)).map((a) => a.name + "=" + at(a.name === "href" || a.name === "src" ? e[a.name] ?? a.value : a.value).slice(0, 80)).join(),
      c.color, c.backgroundColor, c.backgroundImage.length, c.opacity, c.visibility, c.display, c.colorScheme, c.cursor, c.font, c.borderRadius, c.boxShadow, c.transform, c.filter, c.clipPath, c.zIndex, c.pointerEvents, e === document.activeElement ? "focused" : "", r1(e.scrollTop), r1(e.scrollLeft)].join("|"));
  }
  return out;
};
/** What can be pressed, in order. */
const PRESSABLE = () => [...document.querySelectorAll('[role=button],[role=tab],[role=radio],[role=checkbox],[role=switch],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=combobox],[role=row],[role=slider],[role=spinbutton],input,textarea,a')]
  .map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 3 && r.height > 3 && r.x + r.width / 2 > 0 && r.y + r.height / 2 > 0 && r.x + r.width / 2 < innerWidth && r.y + r.height / 2 < innerHeight)
  .map(([e, r]) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2, field: /^(INPUT|TEXTAREA)$/.test(e.tagName), out: e.tagName === "A" && e.origin !== location.origin, is: `${e.getAttribute("role") ?? e.tagName.toLowerCase()} "${(e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24)}"` }));

export async function walker({ steps = 40, phone = false, jobs = 4, render } = {}) {
  const built = new Map();   // the directory's URL → the build's files, served beside the source as dev's are
  const declare = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
  const server = http.createServer((q, r) => {
    const p = decodeURIComponent(q.url.split("?")[0]), f = built.get(p);
    if (f !== undefined) { r.writeHead(200, { "content-type": p.endsWith(".html") ? "text/html" : p.endsWith(".js") ? "application/javascript" : p.endsWith(".wasm") ? "application/wasm" : "application/json", "cache-control": "no-store" }); return r.end(f); }
    return declare.handler(q, r);
  });
  server.on("upgrade", declare.upgrade);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, browser = await launchChrome({ headless: true, args: ["--no-sandbox"] });

  /** Build `file` and serve the build under its own directory, so what it names beside it is found. */
  async function build(file) {
    const dir = path.dirname(file), name = path.basename(file, ".declare"), at = "/" + path.relative(ROOT, dir).split(path.sep).join("/") + "/";
    const out = await buildProduction(readFileSync(file, "utf8"), { name, originDir: dir, render });
    if (!out.ok) return { refused: (out.errors ?? []).map((e) => e.message).join("; ").slice(0, 200) };
    for (const f of out.files) built.set(at + (f.name === "index.html" ? name + ".built.html" : f.name), f.contents);
    return { dev: `${base}${at}${name}.declare${render ? "?render=" + render : ""}`, build: `${base}${at}${name}.built.html` };
  }
  async function open(url) {
    const ctx = await browser.createBrowserContext(), p = await ctx.newPage(), said = [];
    p.on("console", (m) => { if (m.type() === "error" && /\[Declare/.test(m.text())) said.push(m.text().slice(0, 160)); }); p.on("pageerror", (e) => said.push("threw " + String(e).slice(0, 160)));
    await p.setViewport(phone ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1200, height: 800 });
    await p.evaluateOnNewDocument(SAME);
    // (an address the program goes to is noted, and not gone to: the walk stays on the program)
    let up = false; await p.setRequestInterception(true);
    p.on("request", (r) => { if (up && r.isNavigationRequest() && r.frame() === p.mainFrame()) { const u = r.url(); void p.evaluate((u) => { __went.push("go " + u); }, u).catch(() => {}); return void r.abort("aborted"); } void r.continue(); });
    await p.goto(url, { waitUntil: "load", timeout: 60000 }); up = true;
    const pg = { p, said, close: () => ctx.close() }, t = Date.now();
    while (Date.now() - t < 60000 && !(await p.evaluate(() => __turn(2, true).then(() => globalThis.__declare !== undefined)))) await sleep(20);
    await turn(pg, 90);
    return pg;
  }
  const turn = ({ p }, n) => p.evaluate((n) => __turn(n), n);
  /** The next thing to do, from what page `a` shows. */
  async function choose({ p }, rnd) {
    const n = rnd(20), pick = (xs) => xs[rnd(xs.length)], size = p.viewport();
    const spot = { x: 20 + rnd(size.width - 40), y: 20 + rnd(size.height - 40) };
    if (n < 11) { // (the Viewer's Sizes tab has the dev server build the program and weigh it: STEPS.hosting)
      const c = (await p.evaluate(PRESSABLE)).filter((x) => x.is !== 'radio "Sizes"'); if (c.length > 0) { const t = pick(c); return { ...t, do: t.field ? "type" : "press", say: `press ${t.is}`, text: pick(["a", "re", "12", "x y"]) }; } return { do: "press", ...spot, say: `press at ${spot.x},${spot.y}` }; }
    if (n < 14) { const k = pick(["Tab", "Tab", "Enter", "Escape", "ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Space", "Home", "End"]); return { do: "key", key: k, say: `key ${k}` }; }
    if (n < 17) { const dy = pick([300, 700, -400, 2000]); return { do: "wheel", ...spot, dy, say: `wheel ${dy} at ${spot.x},${spot.y}` }; }
    if (n === 17) { const to = { x: spot.x + rnd(160) - 80, y: spot.y + rnd(160) - 80 }; return { do: "drag", ...spot, to, say: `drag ${spot.x},${spot.y} to ${to.x},${to.y}` }; }
    if (n === 18 && !phone) { const w = pick([1200, 900, 640, 420, 1400]); return { do: "size", w, say: `resize to ${w}` }; }
    return { do: "dark", say: "change light and dark" };
  }
  async function act(pg, s) {
    const { p } = pg, m = p.mouse;
    if (s.do === "press" || s.do === "type") { if (phone) await p.touchscreen.tap(s.x, s.y); else await m.click(s.x, s.y); if (s.do === "type") await p.keyboard.type(s.text); }
    else if (s.do === "key") await p.keyboard.press(s.key);
    else if (s.do === "wheel") { await m.move(s.x, s.y); await m.wheel({ deltaY: s.dy }); }
    else if (s.do === "drag") { await m.move(s.x, s.y); await m.down(); for (let i = 1; i <= 6; i++) { await m.move(s.x + (s.to.x - s.x) * i / 6, s.y + (s.to.y - s.y) * i / 6); await turn(pg, 2); } await m.up(); }
    else if (s.do === "size") await p.setViewport({ width: s.w, height: 800 });
    else { pg.dark = !pg.dark; await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: pg.dark ? "dark" : "light" }]); }
  }
  const PAINT = / painted ([\d ]+)/;
  const alike = (p, q) => { if (p === q) return true; const x = PAINT.exec(p ?? ""), y = PAINT.exec(q ?? ""); if (x === null || y === null || p.replace(PAINT, "") !== q.replace(PAINT, "")) return false; const m = x[1].split(" "), n = y[1].split(" "); return m.length === n.length && m.every((v, i) => Math.abs(v - n[i]) <= 3); };
  const differ = (a, b) => { let n = 0, first = ""; for (let i = 0; i < Math.max(a.length, b.length); i++) if (!alike(a[i], b[i])) { n++; first ||= `${(a[i] ?? "(nothing)").slice(0, 420)}\n         ${(b[i] ?? "(nothing)").slice(0, 420)}`; } return { n, first }; };

  /** Walk two pages together; `script`: the steps of an earlier walk, to be done again. */
  async function together(urlA, urlB, seed, script = null) {
    let s = seed * 7919 + 11; const rnd = (n) => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return (s >>> 12) % n; };
    const [a, b] = await Promise.all([open(urlA), open(urlB)]), done = []; let late = 0;
    try {
      for (let i = 0; i <= steps; i++) {
        if (i > 0) { const st = script !== null ? script[i - 1] : await choose(a, rnd); if (st === undefined) break; done.push(st); await Promise.all([a, b].map(async (g) => { await act(g, st); await turn(g, 45); })); }
        const [x, y] = await Promise.all([a.p.evaluate(LOOK), b.p.evaluate(LOOK)]);
        const d = differ(x, y);
        // (what is only late in one of them is the same a moment later; what is missing is not)
        if (d.n > 0) for (let k = 0; k < 4; k++) { await Promise.all([turn(a, 60), turn(b, 60)]); const [x2, y2] = await Promise.all([a.p.evaluate(LOOK), b.p.evaluate(LOOK)]); const d2 = differ(x2, y2); if (d2.n === 0) { late++; d.n = 0; break; } Object.assign(d, d2); }
        if (d.n > 0) return { ok: false, at: i, done, d, said: [a.said, b.said] };
        if (a.said.length !== b.said.length) return { ok: false, at: i, done, d: { n: 0, first: `reported ${JSON.stringify(a.said.slice(-1))}\n         reported ${JSON.stringify(b.said.slice(-1))}` }, };
      }
      return { ok: true, done, late };
    } finally { await a.close(); await b.close(); }
  }
  async function walk(file, seed = 1) {
    const u = await build(file); if (u.refused) return { file, verdict: "not built", why: u.refused };
    const r = await together(u.dev, u.build, seed);
    if (r.ok) return { file, seed, verdict: "same", steps: r.done.length, late: r.late };
    // (is the dev page the same as itself, over the same steps? asked twice)
    for (let k = 0; k < 2; k++) { const self = await together(u.dev, u.dev, seed, r.done); if (!self.ok) return { file, seed, verdict: "unsteady", at: r.at, step: r.done.at(-1)?.say ?? "start", self: self.at, d: r.d }; }
    // (…and once more against the build: a difference that is one comes back)
    const again = await together(u.dev, u.build, seed, r.done);
    return { file, seed, verdict: again.ok ? "once" : "DIFFERENT", at: r.at, step: r.done.at(-1)?.say ?? "start", trail: r.done.slice(-5).map((x) => x.say), d: r.d };
  }
  async function all(files, seeds, each) { const q = files.flatMap((f) => Array.from({ length: seeds }, (_, i) => [f, i + 1])), out = []; await Promise.all(Array.from({ length: jobs }, async () => { for (let j; (j = q.shift()) !== undefined;) { let r; try { r = await walk(...j); } catch (e) { r = { file: j[0], seed: j[1], verdict: "failed", why: String(e.message ?? e).slice(0, 200) }; } out.push(r); each?.(r); } })); return out; }
  return { all, walk, build, open, turn, act, look: ({ p }) => p.evaluate(LOOK), pressable: ({ p }) => p.evaluate(PRESSABLE), close: async () => { await browser.close(); server.close(); declare.close?.(); } };
}

const APPS = ["tracker", "calendar", "todo", "birds", "weather", "marketmap", "sampler", "desktop", "homepage", "swatchbook", "docs", "model-tour", "lzx-calendar", "lzx-dashboard", "lzx-weather"].map((a) => path.join(ROOT, `apps/${a}/${a}.declare`)).filter(existsSync);
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf("--" + n); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v; };
  const steps = Number(opt("steps", 40)), seeds = Number(opt("seeds", 1)), jobs = Number(opt("jobs", 4)), render = opt("render"), phone = argv.includes("--phone"), demos = argv.includes("--demos");
  const named = argv.filter((a) => !a.startsWith("--")).map((a) => path.resolve(a));
  const files = named.length > 0 ? named : demos ? readdirSync(path.join(ROOT, "apps/docs/demos")).filter((f) => f.endsWith(".declare")).map((f) => path.join(ROOT, "apps/docs/demos", f)) : APPS;
  const say = (r) => console.log(`${r.verdict.padEnd(10)} ${path.basename(r.file, ".declare")}${seeds > 1 ? " #" + r.seed : ""}  ` + (r.verdict === "same" ? `${r.steps} steps${r.late > 0 ? `, ${r.late} settled later in one than the other` : ""}` : r.why ?? `at step ${r.at}: ${r.step}${r.trail ? `\n       after: ${r.trail.join(" · ")}` : ""}\n     dev ${r.d.first.replace("\n         ", "\n   build ")}${r.d.n > 1 ? `\n       (${r.d.n} elements differ)` : ""}`));
  const record = argv.includes("--record"), before = walkedFor(), n = {};
  for (const [name, o] of record ? [["desktop", {}], ["phone", { phone: true }], ["canvas", { render: "canvas" }]] : [["", { phone, render }]]) {
    if (name !== "") console.log(`── ${name}`);
    const w = await walker({ steps, jobs, ...o });
    for (const r of await w.all(files, seeds, say)) n[r.verdict] = (n[r.verdict] ?? 0) + 1;
    await w.close();
  }
  console.log(JSON.stringify(n));
  const ok = !n.DIFFERENT && !n.failed && !n["not built"];
  if (record && ok) writeFileSync(path.join(ROOT, "test/dev-build-walked.json"), JSON.stringify({ walks: n, files: before }, null, 1) + "\n");
  process.exit(ok ? 0 : 1);
}
