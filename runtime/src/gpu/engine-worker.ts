// engine-worker — render=gpu's program worker, on the engine (docs/system-design/engine.md):
// the program built by the engine and drawn through MacBackend (objectRenderer), its host the
// compositor worker. Everything else — the page's messages, the compositor's facts, the fonts,
// the stats — is the GPU host's own and the same as the object model's worker (worker.ts),
// which this replaces once the engine is the runtime.
//
// NOT YET: a tenant's pointer in its island's frame (feedPointer); the start-up font gate
// (fontsReady); the page's script handle (bridgeFor) beyond the app; scroll places on Back.

import { win, setPage, setVisible, pointer, touch, key, windowEvent, busy, busyLog, rafTicks, tickCallbacks, timed, setAfterTick, STARTED, setImageSink, setImageBase, imageSizes } from "./env.js";
import { settle, kernelReady, observe } from "../reactive.js";
import { provideMeasurer } from "../measure.js";
import { provideTransport } from "../data.js";
import { provideAssetBase, provideLibraryBase } from "../asset-base.js";
import { setFontHost, fontsSettled } from "../font-loading.js";
import { Focus, deliverKeys } from "../focus.js";
import { Keys } from "../keys.js";
import { bootProgram } from "../engine/boot.js";
import { realize } from "../engine/build.js";
import { useRenderer } from "../engine/host.js";
import { objectRenderer } from "../engine/renderer.js";
import { objectOf, handleOf, callHandler } from "../engine/objects.js";
import { tmplOf, alive, type Handle } from "../engine/store.js";
import { takeVerb } from "../engine/page-location.js";
import { engineBridge } from "../engine/bridge.js";
import { setNavigationBase, composeIsland, provideIslandPrograms, providePageNavigation, provideIslandSettle, tenantBaseOf } from "../engine/islands.js";
import { App, provideHost, provideHostValue } from "../classes/app.js";
import { wireColorScheme, wireAccessibilitySettings, wireVisibility, wireInputFacts, wireSafeArea, wireWindow, type EnvApp } from "../page-environment.js";
import { setDeclared } from "./fonts.js";
import { seedAddress, wireAddress, type AddressSeed } from "./address.js";
import { mediaEvent, clipEvent } from "./media.js";
import { mapUrl } from "../asset-base.js";
import { MacBackend, flushOps, macWheel, macScrollFacts, provideHitPath, islandViewById, macEditInput, macEditFocus, macEditEnter } from "../mac-backend.js";
import init, { Engine } from "../../engine/engine.js";
import { RemoteHost } from "./remote-host.js";
import { BUNDLED, setRegistered } from "./fonts.js";

type Msg = Record<string, unknown> & { t: string };

/** The program a production build carries in this worker (declarec's worker entry); the page
 *  sends none then. On the dev server the page resolves the program and sends it. */
let baked: unknown = null;
export function provideProgram(p: unknown): void { baked = p; }
const post = (m: Msg, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(m, transfer);

let host: RemoteHost | null = null;
let port: MessagePort | null = null;
const toCompositor = (m: Msg, transfer: Transferable[] = []): void => port?.postMessage(m, transfer);
let TRACE = false;
let address: { pop(state: unknown, fragment: string): void; userScrolled(): void; keep(): void } | null = null;

/** The foreign handles of open DOMIslands (island.ts $foreignHandle), by node id: the page's
 *  element gets a stand-in (shell.ts) whose every verb crosses to the real one here. */
interface ForeignHandle {
  provides(): string[];
  watchProvided(name: string, cb: (v: unknown) => void): () => void;
  expose(name: string, v: unknown): void;
  post(topic: string, payload?: unknown): void;
  onPost(cb: (m: { topic: string; payload: unknown }) => void): () => void;
}
const islandHandles = new Map<number, ForeignHandle>();
const islandUndo = new Map<number, (() => void)[]>();
const plain = (v: unknown): unknown => { try { return JSON.parse(JSON.stringify(v ?? null)); } catch { return null; } };
/** A value as the page's handle on the app holds it: data, copied. A view or any other object of
 *  a class stays in the worker — the page could do nothing with a copy, and copying one walks
 *  everything it reaches. */
const dataOnly = (v: unknown): unknown => {
  if (v === null || typeof v !== "object") return plain(v);
  const proto = Object.getPrototypeOf(v);
  return Array.isArray(v) || proto === Object.prototype || proto === null ? plain(v) : null;
};
// ── AppIslands: the tenant is a Declare program, mounted by SURFACE COMPOSITION — its root
// surface a child of the island's (boot.ts mountEmbeddedApp, the canvas renderer's and the
// Mac host's own pattern), so the paint and hit walks reach it like any subtree. Its program
// comes from the page (shell.ts compile-island: the island ladder — prewarmed build, else
// compiled), resolved beside the app the island sits in. Then the same bridge as everywhere:
// the boundary linked, the navigation verbs handed over. ──
let islandReq = 1;
const islandWaits = new Map<number, (r: unknown) => void>();
const islandProgram = (url: string): Promise<unknown> => new Promise((resolve) => {
  const req = islandReq++;
  islandWaits.set(req, resolve);
  post({ t: "compile-island", req, url });
});
const reported = new Set<string>();
/** An address the program opens resolves against the program's folder, as its assets do
 *  (App.openURL). */
const navServices = {
  navigate: (u: string) => post({ t: "navigate", url: new URL(u, mainDirOf()).href, newWindow: false }),
  openWindow: (u: string) => post({ t: "navigate", url: new URL(u, mainDirOf()).href, newWindow: true }),
};
/** An AppIsland's program, found beside its host's (the island's own folder for a tenant's tenant),
 *  compiled by the page: islands.ts composes it into the island's surface (composeIsland). */
provideIslandPrograms(async (name, h) => {
  // (the tenant folder rule, islands.ts: the program is a path in the folder of the app that names it)
  const url = tenantBaseOf(h, name) ?? new URL(name + ".declare", mainDirOf().href).href;
  const got = await islandProgram(url) as { program?: unknown; report?: unknown; missing?: boolean } | null;
  if (got?.program == null) {
    if (!reported.has(url)) {
      reported.add(url);
      console.error(got?.missing ? `[Declare] island '${name}': no such program (${url})` : `[Declare] island '${name}' did not compile`, got?.report ?? "");
    }
    return null;
  }
  return { program: got.program as never };
});
// (leaving, from a tenant whose island does not decide its links: the page's, through its message;
// and each island change sent on to the compositor)
providePageNavigation(navServices);
provideIslandSettle(() => { settle(); flushOps(); });

function islandSlot(id: number, slot: string): void {
  for (const u of islandUndo.get(id) ?? []) u();
  islandUndo.delete(id); islandHandles.delete(id);
  if (slot === "") { post({ t: "island", id, slot: "" }); return; }
  const view = islandViewById(id) as { $foreignHandle?: () => ForeignHandle; $sourceUrl?: () => string } | undefined;
  const h = view?.$foreignHandle?.();
  if (h === undefined) return;
  islandHandles.set(id, h);
  const names = h.provides();
  // what the island's `source` names, for the page to show in its box (island-source.ts)
  const src = view?.$sourceUrl?.() ?? "";
  const source = src === "" ? "" : new URL(src, mainDirOf()).href;
  post({ t: "island", id, slot, provides: names, source });
  const undo: (() => void)[] = [];
  for (const name of names) undo.push(h.watchProvided(name, (v) => post({ t: "island-provided", id, name, v: plain(v) })));
  undo.push(h.onPost((msg) => post({ t: "island-msg", id, topic: msg.topic, payload: plain(msg.payload) })));
  islandUndo.set(id, undo);
}

// ── timing (read by gpu/bench.ts through the "stats" message) ─────────────────
/** Per event type: how long each took to reach this worker from the page's handler. */
const arrivals = new Map<string, number[]>();
/** Each input as it arrived: type, the page's timestamp, the arrival (both timeOrigin-based). */
const inputs: { type: string; ts: number; at: number }[] = [];
function arrived(m: Msg): void {
  if (typeof m.ts !== "number") return;
  const now = performance.timeOrigin + performance.now();
  if (inputs.length < 20000 && m.t !== "stats" && m.t !== "page") inputs.push({ type: m.t === "pointer" || m.t === "key" || m.t === "touch" ? String(m.type) : m.t, ts: m.ts, at: now });
  const key = m.t === "pointer" || m.t === "key" || m.t === "touch" ? `${m.t}:${String(m.type)}` : m.t;
  let a = arrivals.get(key);
  if (a === undefined) { a = []; arrivals.set(key, a); }
  if (a.length < 20000) a.push(now - m.ts);
  if (host !== null && m.t !== "stats" && m.t !== "page") host.inputArrived(m.ts);
}
const summary = (a: number[]) => {
  if (a.length === 0) return null;
  const s = [...a].sort((x, y) => x - y);
  const q = (p: number) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2);
  return { n: a.length, median: q(0.5), p95: q(0.95), max: +s[s.length - 1].toFixed(2), mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) };
};

/** The stats: this worker's (the runtime's time, the inputs' crossings, the frame clock) with
 *  the compositor's (frames, their encode and GPU times, the census, the painter's counts).
 *  `busy` is both workers' together; `busyRuntime` and `busyCompositor` each. */
let statsWait: ((part: Msg) => void) | null = null;
async function stats(clear: boolean): Promise<Msg> {
  const part = await new Promise<Msg>((res) => { statsWait = res; toCompositor({ t: "stats", clear }); });
  const hs = part.host as { frames: number; log: number[]; timing: number[][]; ops: Record<string, number>;
    counts: Record<string, number>; damage: Record<string, number>; census: unknown[] } | null;
  const t = (hs?.timing ?? []).map(([id, start, encode, done, inputToSubmit]) => ({ id, start, encode, done, inputToSubmit }));
  const intervals = t.slice(1).map((r, i) => r.start - t[i].start);
  const compositorBusy = part.busy as number;
  const out: Msg = {
    t: "stats", frames: hs?.frames ?? 0, busy: +(busy.ms + compositorBusy).toFixed(1), log: hs?.log ?? [],
    busyRuntime: +busy.ms.toFixed(1), busyCompositor: +compositorBusy.toFixed(1),
    arrivals: Object.fromEntries([...arrivals].map(([k, v]) => [k, summary(v)])),
    encode: summary(t.map((r) => r.encode)),
    gpu: summary(t.filter((r) => r.done > 0).map((r) => r.done - r.start - r.encode)),
    inputToSubmit: summary(t.filter((r) => r.inputToSubmit >= 0 && r.inputToSubmit < 1000).map((r) => r.inputToSubmit)),
    frameInterval: summary(intervals),
    longGaps: intervals.filter((x) => x > 50).map((x) => +x.toFixed(1)).slice(0, 40),
    // raw, for per-interaction analysis: frames as [start, encode, gpu] (absolute ms), inputs
    frames_raw: t.map((r) => [+(performance.timeOrigin + r.start).toFixed(2), +r.encode.toFixed(2), r.done > 0 ? +(r.done - r.start - r.encode).toFixed(2) : -1]),
    inputs_raw: inputs.map((i) => [i.type, +i.ts.toFixed(2), +i.at.toFixed(2)]),
    busy_raw: busyLog.map(([a, b]) => [+(performance.timeOrigin + a).toFixed(2), +b.toFixed(2)]),
    raf_raw: rafTicks.map((t) => +(performance.timeOrigin + t).toFixed(2)),
    raf_callbacks: [...tickCallbacks],
    ops: hs?.ops ?? {},
    counts: hs?.counts ?? null,
    damage: hs?.damage ?? null,
    census: hs?.census ?? [],
    paint: part.paint, gpuCalls: part.gpuCalls, gpuExec: part.gpuExec, gpuStages: part.gpuStages, tex: part.tex, gpuMem: part.gpuMem, gpuMade: part.gpuMade,
  };
  if (clear) { arrivals.clear(); inputs.length = 0; busyLog.length = 0; rafTicks.length = 0; tickCallbacks.length = 0; busy.ms = 0; }
  return out;
}
let app: Record<string, unknown> | null = null;
let ROOT: Handle = -1;

/** The same file in this worker's own font set, by the engine's name for it, so a 2D
 *  context here (a drawing rastered whole, drawing.ts) draws the face the engine draws. */
async function workerFace(name: string, bytes: Uint8Array, d: FontFaceDescriptors): Promise<void> {
  try {
    const f = new FontFace(name, bytes.slice().buffer, d);
    (self as unknown as { fonts: { add(f: FontFace): void } }).fonts.add(f);
    await f.load();
  } catch { /* the engine still has it */ }
}

/** Register the bundled families; answers family → file URL, for the page's fields. */
async function loadFonts(engine: Engine, base: URL): Promise<[string, string][]> {
  const faces: [string, string][] = [];
  await Promise.all((Object.keys(BUNDLED) as (keyof typeof BUNDLED)[]).map(async (cat) => {
    for (const file of BUNDLED[cat]) {
      const url = new URL(file, base).href;
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      const names = engine.add_font(bytes).split("\n").filter(Boolean);
      if (names.length === 0) continue;
      if (!file.includes("Italic")) setRegistered(cat, names[0]);
      faces.push([names[0], url]);
      await workerFace(names[0], bytes, { style: file.includes("Italic") ? "italic" : "normal", weight: "100 900" });
    }
  }));
  return faces;
}

/** The boot's milestones, absolute ms (timeOrigin-based), for the startup timeline. */
const marks: Record<string, number> = { workerStart: STARTED };
const mark = (k: string): void => { marks[k] = performance.timeOrigin + performance.now(); };

/** The compositor is up (its engine and GPU ready), with its own milestones. */
let compositorUp: (marks: Record<string, number>) => void = () => {};
const compositorReady = new Promise<Record<string, number>>((r) => { compositorUp = r; });

/** Where the program's file is: what an island's program resolves against. */
let mainDirUrl: URL | null = null;
const mainDirOf = (): URL => mainDirUrl ?? new URL(".", self.location.href);

/** The backend the program mounts on (its root is where a finger's claim is looked up). */
let backend: MacBackend | null = null;
/** The canvas renderer's claim (claimAt): whether the views under a finger take it (touch, or a
 *  drag that is not a hold), so it does not scroll. */
function claimAt(x: number, y: number): boolean {
  type S = { parent: S | null; wants?: { wantsTouch?: boolean; wantsDrag?: boolean; wantsHold?: boolean } };
  const root = (backend as unknown as { root?: { hit(x: number, y: number): { key: S } | null } } | null)?.root;
  const t = root?.hit(x, y) ?? null;
  for (let s: S | null = t !== null ? t.key : null; s !== null; s = s.parent) {
    if (s.wants?.wantsTouch === true) return true;
    if (s.wants?.wantsDrag === true && s.wants?.wantsHold !== true) return true;
  }
  return false;
}

/** The views that take a finger (claimAt's rule), followed as their input wants change and
 *  sent to the compositor with each flush: the page needs their boxes to tell, the moment a
 *  finger lands, whether the browser may pan the page under it (compositor.ts page map). */
type Claimant = { id: number; parent: Claimant | null; children?: Claimant[]; wants?: { wantsTouch?: boolean; wantsDrag?: boolean; wantsHold?: boolean } };
const takesFinger = (s: Claimant): boolean => s.wants?.wantsTouch === true || (s.wants?.wantsDrag === true && s.wants?.wantsHold !== true);
const claimants = new Set<number>();
const claimsAdded = new Set<number>(), claimsRemoved = new Set<number>();
function noteClaim(s: Claimant): void {
  const on = takesFinger(s);
  if (on === claimants.has(s.id)) return;
  if (on) { claimants.add(s.id); claimsAdded.add(s.id); claimsRemoved.delete(s.id); }
  else { claimants.delete(s.id); claimsRemoved.add(s.id); claimsAdded.delete(s.id); }
}
function followTouchClaims(): void {
  const root = (backend as unknown as { root?: Claimant } | null)?.root;
  if (root == null) return;
  const proto = Object.getPrototypeOf(root) as { setInput: (this: Claimant, ...a: unknown[]) => void };
  const set = proto.setInput;
  proto.setInput = function (this: Claimant, ...a: unknown[]) { set.apply(this, a); noteClaim(this); };
  const walk = (s: Claimant): void => { noteClaim(s); for (const c of s.children ?? []) walk(c); };
  walk(root);
}
function sendTouchClaims(): void {
  if (claimsAdded.size === 0 && claimsRemoved.size === 0) return;
  toCompositor({ t: "touch-claims", add: [...claimsAdded], remove: [...claimsRemoved] });
  claimsAdded.clear(); claimsRemoved.clear();
}

async function boot(m: Msg): Promise<void> {
  mark("initReceived");
  const page = m.page as { width: number; height: number; dpr: number; dark: boolean; coarse: boolean };
  setPage(page);
  win.location = new URL(m.href as string);
  TRACE = new URL(m.href as string).searchParams.has("trace");
  port = m.port as MessagePort;
  port.onmessage = timed((e: MessageEvent<Msg>) => onMessage(e.data));
  const t0 = performance.now();
  // fetched as bytes: a host may serve .wasm under any type (the dev server does)
  await init({ module_or_path: await (await fetch(m.engine as string)).arrayBuffer() });
  // this worker's engine measures (the compositor's draws): the same fonts, no GPU
  const engine = new Engine();
  mark("engine");
  const faces = await loadFonts(engine, new URL(m.fonts as string));
  mark("fonts");
  post({ t: "fonts", faces });
  const tFonts = performance.now();

  host = new RemoteHost(engine, port);
  (globalThis as unknown as { __declareMacHost: RemoteHost }).__declareMacHost = host;
  // a shape clip's hit test: the path as the 2D context reads it
  const hitCtx = new OffscreenCanvas(1, 1).getContext("2d")!;
  const hitPaths = new Map<string, Path2D>();
  provideHitPath((d, x, y) => {
    let p = hitPaths.get(d);
    if (p === undefined) { p = new Path2D(d); if (hitPaths.size > 256) hitPaths.clear(); hitPaths.set(d, p); }
    return hitCtx.isPointInPath(p, x, y);
  });
  provideMeasurer(host.measurer() as CanvasRenderingContext2D);

  const mainDir = new URL(".", m.main as string);
  mainDirUrl = mainDir;
  setNavigationBase(mainDir.href);
  // a decoded image goes to the compositor's engine under its handle (a clone: this worker keeps
  // the bitmap for a drawing rastered here), ahead of any drawing that shows it
  setImageBase(mainDir.href);
  setImageSink((handle, bmp) => toCompositor({ t: "image", handle, bitmap: bmp }));
  provideTransport((url: string, init?: RequestInit) => fetch(mapUrl(new URL(url, mainDir).href), init));
  provideAssetBase(mainDir.href);
  // (where the page has the class library: a library class's own files — asset-base.ts)
  provideLibraryBase(typeof m.library === "string" ? m.library : null);
  // A program's own fonts: each face's file goes to both engines, and the generation's name
  // (font.ts: declare-font-N-G) resolves to the family the file says it is. Adding is
  // registering here, so a face never added is never seen; the engines keep what they loaded.
  setFontHost({
    load: async (family, src, d) => {
      const url = /url\(\s*(["']?)([^"')]+)\1\s*\)/.exec(src)?.[2] ?? src;
      const r = await fetch(mapUrl(new URL(url, mainDir).href));
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      const names = engine.add_font(bytes).split("\n").filter(Boolean);
      if (names.length === 0) throw new Error(`no face in ${url}`);
      toCompositor({ t: "font", bytes: bytes.slice() });
      await workerFace(names[0], bytes, d);
      return { family, name: names[0] };
    },
    add: (h) => { const f = h as { family: string; name: string }; setDeclared(f.family, f.name); toCompositor({ t: "font-declared", family: f.family, name: f.name }); },
    remove: () => {},
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  });
  await kernelReady();
  mark("kernel");

  const stub = {
    closest: () => null, get clientWidth() { return win.innerWidth; }, get clientHeight() { return win.innerHeight; },
    style: {}, appendChild() {}, querySelectorAll: () => [], querySelector: () => null,
    addEventListener() {}, removeEventListener() {}, isConnected: true, ownerDocument: (globalThis as { document?: unknown }).document,
  };
  const eager = new URL(m.href as string).searchParams.has("eagerhidden");
  backend = eager ? new MacBackend() : new (class extends MacBackend { readonly defersHidden = true; })();
  useRenderer(objectRenderer(backend));
  // the program, built with what its page provides (an embedded one: its host's values)
  const root = await bootProgram((m.program ?? baked) as never, { width: Number(win.innerWidth) || 0, height: Number(win.innerHeight) || 0 },
    (r) => provideHost(r, navServices, (m.provides ?? {}) as Record<string, unknown>));
  ROOT = root;
  const built = objectOf(root) as unknown as Record<string, unknown> & { appName?: string };
  app = built;
  // the page it runs in, as the page's thread relays it (env.ts's window and document)
  const env = built as unknown as EnvApp;
  wireColorScheme(env); wireAccessibilitySettings(env); wireVisibility(env); wireInputFacts(env);
  wireSafeArea(env, win as unknown as Window); wireWindow(env, win as unknown as Window);
  settle();
  mark("built");
  const seed = (m.address ?? { fragment: "", state: null, traversed: false }) as AddressSeed;
  const initial = seedAddress(built as never, seed);
  // (the faces the program declared, within their wait, before its first frame: main's fontsReady)
  try { await fontsSettled(); } catch { /* faces the engine cannot load fall back */ }
  realize(root, stub as unknown as HTMLElement);
  followTouchClaims();
  setAfterTick(() => {
    if (TRACE) console.time("gpu:flush");
    flushOps();
    host?.flush();
    sendTouchClaims();
    if (TRACE) console.timeEnd("gpu:flush");
  });
  // the program's answers to a tool or a test (engine/bridge.ts), asked here by the page's `ask`
  // (a build without the bridge says so, as a page does: engine/page.ts)
  let bridge: unknown;
  try { bridge = engineBridge(built); } catch (e) { bridge = { stub: String((e as Error)?.message ?? e) }; }
  (globalThis as { __declare?: unknown }).__declare = bridge;
  Focus.setRoot(built as never);
  Keys.listen(() => app !== null);
  deliverKeys(Keys, Focus);
  settle();
  flushOps();
  if (m.embedded !== true) address = wireAddress(built as never, initial, seed, post, null, takeVerb);
  // what it posts to the page that embeds it
  provideHost(root, { ...navServices, post: (topic: string, payload: unknown) => post({ t: "tenant-post", topic, payload: plain(payload) }) });
  mark("firstFrameSubmitted");
  const tUp = performance.now();
  // the page hears the program is up once the compositor is too (it draws the first frame)
  const compMarks = await compositorReady;
  for (const [k, v] of Object.entries(compMarks)) marks["compositor:" + k] = v;
  // what page code reads first, before any watch it asks for answers: the app's own values —
  // and the attributes the program declares on its App kept current on the page from now on,
  // so the page's handle reads them synchronously (boot()'s `app`), each read current
  const values: Record<string, unknown> = {};
  // its own attributes — the program's, not the App's
  const declared = Object.keys(tmplOf[root]!.cls.attrs).filter((k) => App.attrs[k] === undefined);
  for (const name of declared) { values[name] = dataOnly((built as unknown as Record<string, unknown>)[name]); mirror(name); }
  post({ t: "ready", title: built.appName ?? "", ms: { engine: tFonts - t0, gpu: 0, program: tUp - tFonts }, marks, values, mirrored: declared });
}

/** App attributes the page's handle follows, and their changes since the last message: sent
 *  together, once per turn, however many changed or how often. */
const mirrored = new Set<string>();
let changed: Record<string, unknown> | null = null;
function mirror(name: string): void {
  if (mirrored.has(name)) return;
  mirrored.add(name);
  const read = (): unknown => (app as Record<string, unknown> | null)?.[name];
  observe(read, (v: unknown) => {
    if (changed === null) { changed = {}; queueMicrotask(() => { const vals = changed; changed = null; post({ t: "app-vals", vals }); }); }
    changed[name] = dataOnly(v);
  }, "gpu:page-mirror");
}

// what goes wrong in here is reported to the page, which a harness can read
self.addEventListener("error", (e) => post({ t: "error", msg: `${e.message} (${e.filename}:${e.lineno})` }));
self.addEventListener("unhandledrejection", (e) => post({ t: "error", msg: "unhandled: " + String((e.reason as Error)?.stack ?? e.reason) }));

function onMessage(m: Msg): void {
  arrived(m);
  switch (m.t) {
    case "init":
      boot(m).catch((err) => { console.error(err); post({ t: "error", msg: String((err && (err as Error).stack) || err) }); });
      return;
    case "page": {
      const p = m.page as { width: number; height: number; dpr: number; dark: boolean; coarse: boolean };
      setPage(p);
      settle(); flushOps();
      return;
    }
    case "visible": setVisible(m.v === true); return;
    // a pointer the compositor's scrollbar did not take
    case "pointer": pointer(m.type as string, m.p as Record<string, unknown>); return;
    case "touch": {
      if (m.type === "touchstart") {
        address?.userScrolled();
        const ts = (m.p as { touches?: { clientX: number; clientY: number }[] }).touches ?? [];
        if (ts.length === 1) toCompositor({ t: "touch-claim", claimed: claimAt(ts[0].clientX, ts[0].clientY) });
      }
      touch(m.type as string, m.p as Record<string, unknown>);
      return;
    }
    // a wheel the compositor saw: an `onWheel` view's stream is the program's
    case "wheel":
      address?.userScrolled();
      if (m.claim === true) macWheel(m.x as number, m.y as number, m.dx as number, m.dy as number, m.pinch === true);
      return;
    case "key": key(m.type as string, m.p as Record<string, unknown>); return;
    case "window": windowEvent(m.type as string); return;
    case "edit-input": macEditInput(m.id as number, m.value as string); settle(); flushOps(); return;
    case "edit-focus": macEditFocus(m.id as number, m.on === true); settle(); flushOps(); return;
    case "edit-enter": macEditEnter(m.id as number); settle(); flushOps(); return;
    case "probe": {
      // app:a.b.c reads a value from the running program; anything else asks the host
      const text = String(m.text);
      if (text.startsWith("app:")) {
        let v: unknown = app;
        for (const k of text.slice(4).split(".")) v = v == null ? v : (v as Record<string, unknown>)[k];
        let out: unknown;
        try { out = JSON.parse(JSON.stringify(v ?? null)); } catch { out = String(v); }
        post({ t: "probe", nodes: [out] });
      } else toCompositor({ t: "probe", text });
      return;
    }
    case "media-ev": mediaEvent(m.id as number, m.type as string, m.a as number, m.b as number, m.c as number); settle(); flushOps(); return;
    case "media-size": imageSizes.set(m.key as number, { w: m.w as number, h: m.h as number }); return;
    case "clip-ev": clipEvent(m.id as number, m.type as string, m.a as number); settle(); flushOps(); return;
    // the page's stand-in for the app (shell.ts): a value it reads, followed; a value it writes
    case "app-watch": {
      // a value the page asked for by name (one the program did not declare on its App)
      const name = String(m.name);
      post({ t: "app-vals", vals: { [name]: dataOnly((app as Record<string, unknown> | null)?.[name]) } });
      mirror(name);
      return;
    }
    case "provide": if (ROOT >= 0) { provideHostValue(ROOT, String(m.name), m.v); settle(); flushOps(); } return;
    // the page's message to the app (the tenant handle's post): its onHostMessage
    case "host-post": if (ROOT >= 0) { const hm = tmplOf[ROOT]?.handlers.get("onHostMessage"); if (hm !== undefined) callHandler(hm, ROOT, [{ topic: String(m.topic), payload: m.payload }]); settle(); flushOps(); } return;
    case "island-program": { const f = islandWaits.get(m.req as number); islandWaits.delete(m.req as number); f?.(m.result); return; }
    case "app-set": if (app !== null) { (app as Record<string, unknown>)[String(m.name)] = m.v; settle(); flushOps(); } return;
    // a DOMIsland's foreign content, on the page, speaking through its handle
    case "island-expose": islandHandles.get(m.id as number)?.expose(String(m.name), m.v); settle(); flushOps(); return;
    case "island-post": islandHandles.get(m.id as number)?.post(String(m.topic), m.payload); settle(); flushOps(); return;
    case "ask": {
      // a question about the running program (the conformance run's: an expression over
      // `__declare`), answered in this worker, where the program is
      let value: unknown, error: string | undefined;
      try { value = JSON.parse(JSON.stringify((0, eval)(`(() => (${String(m.expr)}))()`) ?? null)); }
      catch (e) { error = String((e as Error)?.message ?? e); }
      post({ t: "answer", req: m.req, value, error });
      return;
    }
    case "keep": address?.keep(); return;
    case "pop": address?.pop(m.state, m.fragment as string); flushOps(); return;
    case "stats":
      stats(m.clear === true).then(post, (err) => post({ t: "error", msg: "stats: " + String((err as Error)?.stack ?? err) }));
      return;
    // ── from the compositor ──
    case "up": compositorUp(m.marks as Record<string, number>); return;
    case "stats-part": { const f = statsWait; statsWait = null; f?.(m); return; }
    // what the scroll process moved reaches the program after the frame that showed it
    case "facts": macScrollFacts(m.rows); settle(); flushOps(); return;
    case "three": host?.setThree(m.ids as number[]); return;
    // a DOMIsland's slot opened or closed, an AppIsland named its program (after the commit that did)
    case "island": islandSlot(m.id as number, m.slot as string); return;
    case "app-island": { const h = handleOf(islandViewById(m.id as number)); if (h >= 0 && alive(h)) composeIsland(h, m.slot as string); return; }
  }
}
self.onmessage = timed((e: MessageEvent<Msg>): void => onMessage(e.data));
