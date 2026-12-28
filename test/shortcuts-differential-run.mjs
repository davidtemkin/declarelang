// One program for shortcuts-differential.test.mjs: started headless, its data served from disk,
// settled; every view still waiting to be shown built (as a read of it would); with ACT=1, each
// control pressed in tree order (up to 30), a digest of the state after each; then every view's
// attributes printed, one per line, keyed by its place in the tree. DECLARE_SLOW (set by the parent)
// says which of the engine's shortcuts are off (runtime/src/engine/slow.ts).
import { compileProgram } from "../compiler/dist/declarec.js";
import { approximateMeasurer } from "../compiler/dist/headless.js";
import { HeadlessBackend, provideMeasurer, provideTransport, settle, buildProgram } from "../runtime/dist/index.js";
import { kernelReady } from "../runtime/dist/reactive.js";
import { handleOf, objectOf } from "../runtime/dist/engine/objects.js";
import { createHash } from "node:crypto";
import { kids, tmplOf, alive } from "../runtime/dist/engine/store.js";
import { value } from "../runtime/dist/engine/values.js";
import { membersOf, buildWaiting, waitingToBuild } from "../runtime/dist/engine/build.js";
import { shown } from "../runtime/dist/engine/host.js";
import { readFileSync, existsSync } from "node:fs"; import { resolve, dirname, join } from "node:path";
await kernelReady(); provideMeasurer(approximateMeasurer());
const f = resolve(process.argv[2]), dir = dirname(f);
provideTransport(async (url) => { const p = join(dir, String(url).replace(/^\.\//, "").split("?")[0]); return existsSync(p) ? new Response(readFileSync(p)) : new Response("", { status: 404 }); });
const b = await compileProgram(readFileSync(f, "utf8"), { originDir: dir, mainId: f, stripPos: false });
if (b.program === null) { console.log("NOPROGRAM"); process.exit(0); }
const said = console.error; console.error = () => {}; console.warn = () => {};
// A CLOCK THIS RUNNER TURNS: timers, animation frames and the time of day follow it, so a run is the
// same however fast the machine runs it — the shortcuts-on and shortcuts-off runs see one sequence of
// time — and motion runs (Node has no frames of its own). Each tick is 50 ms of it; what falls due
// runs in time order, the settle after each, and the program's promises between.
const realImmediate = setImmediate;
const yieldReal = () => new Promise((r) => realImmediate(r));
let vnow = 0, nextTimer = 1;
const timers = new Map();
globalThis.setTimeout = (fn, ms = 0, ...a) => { const id = nextTimer++; timers.set(id, { t: vnow + Math.max(0, Number(ms) || 0), fn: () => fn(...a) }); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); };
globalThis.setInterval = (fn, ms = 0, ...a) => { const id = nextTimer++; const step = Math.max(1, Number(ms) || 0); const arm = (t) => timers.set(id, { t, fn: () => { arm(t + step); fn(...a); } }); arm(vnow + step); return id; };
globalThis.clearInterval = (id) => { timers.delete(id); };
globalThis.requestAnimationFrame = (cb) => globalThis.setTimeout(() => cb(vnow), 16);
globalThis.cancelAnimationFrame = (id) => { timers.delete(id); };
performance.now = () => vnow;
const epoch = 1.7e12; Date.now = () => epoch + vnow;
// (and a program's own random draws the same sequence in every run: a die rolled in one run rolls
// the same in the other, so what differs is the shortcuts', never the dice's)
let seed = 0x9e3779b9;
Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const tick = async () => {
  const end = vnow + 50;
  for (let guard = 0; guard < 10000; guard++) {
    let id = -1, due = null;
    for (const [k, t] of timers) if (t.t <= end && (due === null || t.t < due.t || (t.t === due.t && k < id))) { id = k; due = t; }
    if (due === null) break;
    vnow = due.t; timers.delete(id);
    try { due.fn(); } catch { }
    try { settle(); } catch { }
    await yieldReal();
  }
  vnow = end;
  await yieldReal();
};
let app;
try { app = buildProgram(b.program); app.$attach(new HeadlessBackend(), null); settle(); } catch (e) { console.log("BOOTFAIL " + String(e?.message ?? e).slice(0, 200)); process.exit(0); }
for (let k = 0; k < 30; k++) { await tick(); try { settle(); } catch {} }
const root = handleOf(app);
// every view still waiting: built, as a read of it would build it, until none is left — once the
// presses are done, before the dump (the presses meet the program as the page has it, waiting views
// and all; the dump compares everything, built)
const buildAllWaiting = async () => {
  for (let pass = 0; pass < 20; pass++) {
    let built = 0;
    const walk = (h) => { if (!alive(h)) return; if (waitingToBuild(h)) { try { if (buildWaiting(h)) built++; } catch {} } for (const k of kids[h] ?? []) if (k >= 0) walk(k); for (const m of membersOf(h)) walk(m); };
    walk(root);
    try { settle(); } catch {}
    if (built === 0) break;
  }
  for (let k = 0; k < 10; k++) { await tick(); try { settle(); } catch {} }
};
// ACT: press each control shown, in tree order (a Control's press(), a view's onClick) — what a person
// could press: a control on a page not shown yet is not one, built or waiting — settling after each;
// a digest of the state after each press goes out with the final dump
const steps = [];
// A Menu in a theme whose menus do not grow (`_grows` false) has a spring that carries nothing in: built
// late it stands at its end, built at the start, before the theme came to it, at its beginning. Nothing
// reads its `openT` there, and neither listing says it.
const idle = (h, a) => a === "openT" && tmplOf[h].cls.name === "Menu" && value(h, "_grows") === false;
// (what is shown, and what it holds: a view that waits until shown is not built yet while the shortcuts
// are on, and built at once while they are off — what neither run shows is no difference. `shown`: it
// has been; a page that fetches as it is first shown has had its loading text up, one built at once not)
const snapshot = () => { const lines = []; const seen = new Set(); const v = (h) => { if (!alive(h) || seen.has(h)) return; if (tmplOf[h].cls.family === "view" && (!shown(h) || value(h, "visible") === false)) return; seen.add(h); for (const a of Object.keys(tmplOf[h].cls.attrs)) { if (a.startsWith("$") || idle(h, a)) continue; let x; try { x = value(h, a); } catch { x = "T"; } lines.push((process.env.SNAPLINES === "1" ? tmplOf[h].cls.name + "#" + (tmplOf[h].name ?? "") + " " : "") + a + "=" + (typeof x === "number" ? Math.round(x * 1000) / 1000 : typeof x === "object" && x !== null ? (handleOf(x) >= 0 ? "view" : (() => { try { return JSON.stringify(x, (k, y) => k.startsWith("$") ? undefined : (y && typeof y === "object" && handleOf(y) >= 0) ? "view" : y)?.slice(0, 200); } catch { return "o"; } })()) : String(x))); } for (const k of kids[h] ?? []) if (k >= 0) v(k); for (const m of membersOf(h)) v(m); }; v(root); const kept = lines.filter((l) => !/^(now|second|minute|hour|millis)=/.test(l)).map((l) => l.replace(/declare-font-\d+-\d+/g, "declare-font")); globalThis.__snapN = (globalThis.__snapN ?? -1) + 1; if (process.env.SNAPLINES === "1" && globalThis.__snapN === Number(process.env.SNAPSTEP ?? 0) && !globalThis.__snapShown) { globalThis.__snapShown = true; process.stderr.write(kept.join("\n") + "\n"); } return createHash("sha1").update([...kept].sort().join("\n")).digest("hex").slice(0, 10); };   // (as a set: the order a view's members were made in is not a value)
if (process.env.ACT === "1") {
  const presses = [];
  const find = (h) => { if (!alive(h) || presses.length >= 30) return; const o = objectOf(h); if (o && (typeof o.press === "function" || typeof o.onClick === "function") && tmplOf[h].cls.family === "view" && shown(h)) presses.push([h, o]); for (const k of kids[h] ?? []) if (k >= 0) find(k); for (const m of membersOf(h)) find(m); };
  find(root);
  // (each with the object it was: a handle freed by an earlier press is handed to whatever is made
  // next, and the order things are made in is no difference)
  for (const [h, was] of presses) {
    if (!alive(h) || objectOf(h) !== was) { steps.push("gone"); continue; }
    const o = objectOf(h);
    if (process.env.PRESSLOG === "1") process.stderr.write(`press ${steps.length}: ${tmplOf[h].cls.name} ${(o.label ?? o.text ?? o.accessibilityLabel ?? "")}\n`);
    try { if (typeof o.press === "function") o.press(); else o.onClick({ x: 0, y: 0 }); } catch (e) { steps.push("threw"); }
    try { settle(); } catch {}
    for (let k = 0; k < 3; k++) { await tick(); try { settle(); } catch {} }
    steps.push(snapshot());
  }
}
await buildAllWaiting();
const pathOf = new Map();
const norm = (v) => {
  if (v === undefined) return "undefined";
  if (typeof v === "function") return "fn";
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : String(v);
  if (v !== null && typeof v === "object") { const h = handleOf(v); if (h >= 0) return "view:" + (pathOf.get(h) ?? "?"); try { return JSON.stringify(v, (k, x) => k.startsWith("$") ? undefined : typeof x === "number" ? Math.round(x * 1000) / 1000 : (x && typeof x === "object" && handleOf(x) >= 0) ? "view" : x).slice(0, 300); } catch { return "obj"; } }
  return JSON.stringify(v);
};
const out = [];
const visit = (h, path) => {
  if (!alive(h)) return;
  pathOf.set(h, path);
  const ks = (kids[h] ?? []).filter((k) => k >= 0), ms = membersOf(h);
  ks.forEach((k, i) => visit(k, `${path}/${i}:${tmplOf[k].cls.name}`));
  // (a member by its name, or its class and its count among those: the order members were made in —
  // a view built when shown makes its States then — is not a difference)
  const seenCls = new Map();
  ms.forEach((m) => { const t = tmplOf[m]; const key = t.name ?? (() => { const n = seenCls.get(t.cls.name) ?? 0; seenCls.set(t.cls.name, n + 1); return t.cls.name + "#" + n; })(); visit(m, `${path}/m:${key}:${t.cls.name}`); });
};
visit(root, "app");
for (const [h, path] of pathOf) {
  const attrs = Object.keys(tmplOf[h].cls.attrs).sort();
  for (const a of attrs) { if (idle(h, a)) continue; let v; try { v = value(h, a); } catch { v = "THREW"; } out.push(`${path}.${a}=${norm(v)}`); }
}
console.error = said;
// (written whole before the process ends: a pipe takes a large write in parts, and an exit at once cut
// it short — the parent then compared a dump cut at an arbitrary line)
process.stdout.write((steps.length ? "STEPS=" + steps.join(",") + "\n" : "") + out.join("\n").replace(/declare-font-\d+-\d+/g, "declare-font") + "\n", () => process.exit(0));
