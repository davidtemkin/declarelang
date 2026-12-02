// worker — the program, off the page's thread (render=gpu).
//
// The page (shell.ts) hands this worker the program, already resolved by the ordinary
// boot, and a port to the compositor worker (compositor.ts), which owns the canvas; from
// then on the page relays what the person does. Here the runtime — the same one every
// renderer runs — builds the program and drives MacBackend, the retained-layer backend,
// whose host is in the compositor: its commits go there through the port (remote-host.ts),
// and what the compositor's scroll process moved comes back as facts. Nothing in this worker
// touches the page; what the page must do goes back as a message.
import { win, setPage, setVisible, pointer, touch, key, windowEvent, busy, busyLog, rafTicks, tickCallbacks, timed, setAfterTick, STARTED, setImageSink, setImageBase, imageSizes } from "./env.js";
import { buildProgram, mountApp, settle, kernelReady, provideMeasurer, provideTransport, provideAssetBase, fontsReady, Focus, Keys, deliverKeys, bridgeFor, setFontHost, observe, inspect, islandProvisions, linkIslandTenant, islandNavigation, mountEmbeddedApp, provideHostServices, setAppAssetBase, App, } from "../index.js";
import { feedPointer } from "../feed-pointer.js";
import { declarationsOf } from "../attributes.js";
import { setDeclared } from "./fonts.js";
import { seedAddress, wireAddress } from "./address.js";
import { mediaEvent, clipEvent } from "./media.js";
import { mapUrl, assetBaseFor } from "../asset-base.js";
import { MacBackend, flushOps, macWheel, macScrollFacts, provideHitPath, islandViewById, macEditInput, macEditFocus, macEditEnter } from "../mac-backend.js";
import init, { Engine } from "../../engine/engine.js";
import { RemoteHost } from "./remote-host.js";
import { BUNDLED, setRegistered } from "./fonts.js";
/** The program a production build carries in this worker (declarec's worker entry); the page
 *  sends none then. On the dev server the page resolves the program and sends it. */
let baked = null;
export function provideProgram(p) { baked = p; }
const post = (m, transfer = []) => self.postMessage(m, transfer);
let host = null;
let port = null;
const toCompositor = (m, transfer = []) => port?.postMessage(m, transfer);
let TRACE = false;
let address = null;
const islandHandles = new Map();
const islandUndo = new Map();
const plain = (v) => { try {
    return JSON.parse(JSON.stringify(v ?? null));
}
catch {
    return null;
} };
/** A value as the page's handle on the app holds it: data, copied. A view or any other object of
 *  a class stays in the worker — the page could do nothing with a copy, and copying one walks
 *  everything it reaches. */
const dataOnly = (v) => {
    if (v === null || typeof v !== "object")
        return plain(v);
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
const islandWaits = new Map();
const islandProgram = (url) => new Promise((resolve) => {
    const req = islandReq++;
    islandWaits.set(req, resolve);
    post({ t: "compile-island", req, url });
});
const reported = new Set();
/** The distro's root (host-client's DISTRO_ROOT): what a navigation resolves against. */
const DISTRO_ROOT = new URL("../../", import.meta.url);
const navServices = {
    navigate: (u) => post({ t: "navigate", url: new URL(u, DISTRO_ROOT).href, newWindow: false }),
    openWindow: (u) => post({ t: "navigate", url: new URL(u, DISTRO_ROOT).href, newWindow: true }),
};
const resolveNav = (u) => new URL(u, DISTRO_ROOT).href;
async function mountAppIsland(id, slot, mainDir) {
    const view = islandViewById(id);
    if (view === undefined || view.__childApp != null || mountingIslands.has(view))
        return;
    const name = slot.slice(4);
    // beside the app the island sits in: the page's own program, or an embedded app's
    let dir = mainDir.href;
    if (view.$root != null && view.$root !== app) {
        const b = assetBaseFor(view.$root);
        if (b)
            dir = new URL(".", b).href;
    }
    const url = new URL(name + ".declare", dir).href;
    mountingIslands.add(view);
    const got = await islandProgram(url);
    mountingIslands.delete(view);
    if (got?.program == null) {
        if (!reported.has(url)) {
            reported.add(url);
            console.error(got?.missing ? `[Declare] island '${name}': no such program (${url})` : `[Declare] island '${name}' did not compile`, got?.report ?? "");
        }
        return;
    }
    if (view.__childApp != null || view.$surface == null)
        return; // raced a re-mark / detached
    try {
        const linked = typeof view.post === "function";
        const child = buildProgram(got.program, { provides: linked ? islandProvisions(view) : undefined });
        setAppAssetBase(child, url);
        if (linked) {
            try {
                child.__unlink = linkIslandTenant(view, child);
            }
            catch (e) {
                console.error(`[Declare] ${name}: ${e.message}`);
            }
        }
        mountEmbeddedApp(child, view);
        feedPointer(child, view); // the pointer, in the island's frame; the tenant lives as long as the page
        provideHostServices(child, islandNavigation(view, resolveNav, navServices));
        view.__childApp = child;
        settle();
        flushOps();
    }
    catch (e) {
        console.error(`[Declare] island '${name}' failed to mount`, e);
    }
}
const mountingIslands = new WeakSet();
function islandSlot(id, slot) {
    for (const u of islandUndo.get(id) ?? [])
        u();
    islandUndo.delete(id);
    islandHandles.delete(id);
    if (slot === "") {
        post({ t: "island", id, slot: "" });
        return;
    }
    const view = islandViewById(id);
    const h = view?.$foreignHandle?.();
    if (h === undefined)
        return;
    islandHandles.set(id, h);
    const names = h.provides();
    // what the island's `source` names, for the page to show in its box (island-source.ts)
    const src = view?.$sourceUrl?.() ?? "";
    const source = src === "" ? "" : new URL(src, mainDirOf()).href;
    post({ t: "island", id, slot, provides: names, source });
    const undo = [];
    for (const name of names)
        undo.push(h.watchProvided(name, (v) => post({ t: "island-provided", id, name, v: plain(v) })));
    undo.push(h.onPost((msg) => post({ t: "island-msg", id, topic: msg.topic, payload: plain(msg.payload) })));
    islandUndo.set(id, undo);
}
// ── timing (read by gpu/bench.ts through the "stats" message) ─────────────────
/** Per event type: how long each took to reach this worker from the page's handler. */
const arrivals = new Map();
/** Each input as it arrived: type, the page's timestamp, the arrival (both timeOrigin-based). */
const inputs = [];
function arrived(m) {
    if (typeof m.ts !== "number")
        return;
    const now = performance.timeOrigin + performance.now();
    if (inputs.length < 20000 && m.t !== "stats" && m.t !== "page")
        inputs.push({ type: m.t === "pointer" || m.t === "key" || m.t === "touch" ? String(m.type) : m.t, ts: m.ts, at: now });
    const key = m.t === "pointer" || m.t === "key" || m.t === "touch" ? `${m.t}:${String(m.type)}` : m.t;
    let a = arrivals.get(key);
    if (a === undefined) {
        a = [];
        arrivals.set(key, a);
    }
    if (a.length < 20000)
        a.push(now - m.ts);
    if (host !== null && m.t !== "stats" && m.t !== "page")
        host.inputArrived(m.ts);
}
const summary = (a) => {
    if (a.length === 0)
        return null;
    const s = [...a].sort((x, y) => x - y);
    const q = (p) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2);
    return { n: a.length, median: q(0.5), p95: q(0.95), max: +s[s.length - 1].toFixed(2), mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) };
};
/** The stats: this worker's (the runtime's time, the inputs' crossings, the frame clock) with
 *  the compositor's (frames, their encode and GPU times, the census, the painter's counts).
 *  `busy` is both workers' together; `busyRuntime` and `busyCompositor` each. */
let statsWait = null;
async function stats(clear) {
    const part = await new Promise((res) => { statsWait = res; toCompositor({ t: "stats", clear }); });
    const hs = part.host;
    const t = (hs?.timing ?? []).map(([id, start, encode, done, inputToSubmit]) => ({ id, start, encode, done, inputToSubmit }));
    const intervals = t.slice(1).map((r, i) => r.start - t[i].start);
    const compositorBusy = part.busy;
    const out = {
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
    if (clear) {
        arrivals.clear();
        inputs.length = 0;
        busyLog.length = 0;
        rafTicks.length = 0;
        tickCallbacks.length = 0;
        busy.ms = 0;
    }
    return out;
}
let app = null;
/** The same file in this worker's own font set, by the engine's name for it, so a 2D
 *  context here (a drawing rastered whole, drawing.ts) draws the face the engine draws. */
async function workerFace(name, bytes, d) {
    try {
        const f = new FontFace(name, bytes.slice().buffer, d);
        self.fonts.add(f);
        await f.load();
    }
    catch { /* the engine still has it */ }
}
/** Register the bundled families; answers family → file URL, for the page's fields. */
async function loadFonts(engine, base) {
    const faces = [];
    await Promise.all(Object.keys(BUNDLED).map(async (cat) => {
        for (const file of BUNDLED[cat]) {
            const url = new URL(file, base).href;
            const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
            const names = engine.add_font(bytes).split("\n").filter(Boolean);
            if (names.length === 0)
                continue;
            if (!file.includes("Italic"))
                setRegistered(cat, names[0]);
            faces.push([names[0], url]);
            await workerFace(names[0], bytes, { style: file.includes("Italic") ? "italic" : "normal", weight: "100 900" });
        }
    }));
    return faces;
}
/** The boot's milestones, absolute ms (timeOrigin-based), for the startup timeline. */
const marks = { workerStart: STARTED };
const mark = (k) => { marks[k] = performance.timeOrigin + performance.now(); };
/** The compositor is up (its engine and GPU ready), with its own milestones. */
let compositorUp = () => { };
const compositorReady = new Promise((r) => { compositorUp = r; });
/** Where the program's file is: what an island's program resolves against. */
let mainDirUrl = null;
const mainDirOf = () => mainDirUrl ?? new URL(".", self.location.href);
/** The backend the program mounts on (its root is where a finger's claim is looked up). */
let backend = null;
/** The canvas renderer's claim (claimAt): whether the views under a finger take it (touch, or a
 *  drag that is not a hold), so it does not scroll. */
function claimAt(x, y) {
    const root = backend?.root;
    const t = root?.hit(x, y) ?? null;
    for (let s = t !== null ? t.key : null; s !== null; s = s.parent) {
        if (s.wants?.wantsTouch === true)
            return true;
        if (s.wants?.wantsDrag === true && s.wants?.wantsHold !== true)
            return true;
    }
    return false;
}
const takesFinger = (s) => s.wants?.wantsTouch === true || (s.wants?.wantsDrag === true && s.wants?.wantsHold !== true);
const claimants = new Set();
const claimsAdded = new Set(), claimsRemoved = new Set();
function noteClaim(s) {
    const on = takesFinger(s);
    if (on === claimants.has(s.id))
        return;
    if (on) {
        claimants.add(s.id);
        claimsAdded.add(s.id);
        claimsRemoved.delete(s.id);
    }
    else {
        claimants.delete(s.id);
        claimsRemoved.add(s.id);
        claimsAdded.delete(s.id);
    }
}
function followTouchClaims() {
    const root = backend?.root;
    if (root == null)
        return;
    const proto = Object.getPrototypeOf(root);
    const set = proto.setInput;
    proto.setInput = function (...a) { set.apply(this, a); noteClaim(this); };
    const walk = (s) => { noteClaim(s); for (const c of s.children ?? [])
        walk(c); };
    walk(root);
}
function sendTouchClaims() {
    if (claimsAdded.size === 0 && claimsRemoved.size === 0)
        return;
    toCompositor({ t: "touch-claims", add: [...claimsAdded], remove: [...claimsRemoved] });
    claimsAdded.clear();
    claimsRemoved.clear();
}
async function boot(m) {
    mark("initReceived");
    const page = m.page;
    setPage(page);
    win.location = new URL(m.href);
    TRACE = new URL(m.href).searchParams.has("trace");
    port = m.port;
    port.onmessage = timed((e) => onMessage(e.data));
    const t0 = performance.now();
    // fetched as bytes: a host may serve .wasm under any type (the dev server does)
    await init({ module_or_path: await (await fetch(m.engine)).arrayBuffer() });
    // this worker's engine measures (the compositor's draws): the same fonts, no GPU
    const engine = new Engine();
    mark("engine");
    const faces = await loadFonts(engine, new URL(m.fonts));
    mark("fonts");
    post({ t: "fonts", faces });
    const tFonts = performance.now();
    host = new RemoteHost(engine, port);
    globalThis.__declareMacHost = host;
    // a shape clip's hit test: the path as the 2D context reads it
    const hitCtx = new OffscreenCanvas(1, 1).getContext("2d");
    const hitPaths = new Map();
    provideHitPath((d, x, y) => {
        let p = hitPaths.get(d);
        if (p === undefined) {
            p = new Path2D(d);
            if (hitPaths.size > 256)
                hitPaths.clear();
            hitPaths.set(d, p);
        }
        return hitCtx.isPointInPath(p, x, y);
    });
    provideMeasurer(host.measurer());
    const mainDir = new URL(".", m.main);
    mainDirUrl = mainDir;
    // a decoded image goes to the compositor's engine under its handle (a clone: this worker keeps
    // the bitmap for a drawing rastered here), ahead of any drawing that shows it
    setImageBase(mainDir.href);
    setImageSink((handle, bmp) => toCompositor({ t: "image", handle, bitmap: bmp }));
    provideTransport((url, init) => fetch(mapUrl(new URL(url, mainDir).href), init));
    provideAssetBase(mainDir.href);
    // A program's own fonts: each face's file goes to both engines, and the generation's name
    // (font.ts: declare-font-N-G) resolves to the family the file says it is. Adding is
    // registering here, so a face never added is never seen; the engines keep what they loaded.
    setFontHost({
        load: async (family, src, d) => {
            const url = /url\(\s*(["']?)([^"')]+)\1\s*\)/.exec(src)?.[2] ?? src;
            const r = await fetch(mapUrl(new URL(url, mainDir).href));
            if (!r.ok)
                throw new Error(`${r.status} ${url}`);
            const bytes = new Uint8Array(await r.arrayBuffer());
            const names = engine.add_font(bytes).split("\n").filter(Boolean);
            if (names.length === 0)
                throw new Error(`no face in ${url}`);
            toCompositor({ t: "font", bytes: bytes.slice() });
            await workerFace(names[0], bytes, d);
            return { family, name: names[0] };
        },
        add: (h) => { const f = h; setDeclared(f.family, f.name); toCompositor({ t: "font-declared", family: f.family, name: f.name }); },
        remove: () => { },
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h),
    });
    await kernelReady();
    mark("kernel");
    const built = buildProgram((m.program ?? baked), { provides: (m.provides ?? {}) });
    app = built;
    mark("built");
    const seed = (m.address ?? { fragment: "", state: null, traversed: false });
    const initial = seedAddress(built, seed);
    try {
        await fontsReady(built);
    }
    catch { /* faces the engine cannot load fall back */ }
    const stub = {
        closest: () => null, get clientWidth() { return win.innerWidth; }, get clientHeight() { return win.innerHeight; },
        style: {}, appendChild() { }, querySelectorAll: () => [], querySelector: () => null,
        addEventListener() { }, removeEventListener() { }, isConnected: true, ownerDocument: globalThis.document,
    };
    // A view that attaches hidden waits with a stand-in until first shown, as under the DOM
    // (deferred-surface.ts): its drawing is not recorded, nor its surface made, while nobody can
    // see it. `&eagerhidden` makes every surface at once, for an A/B.
    const eager = new URL(m.href).searchParams.has("eagerhidden");
    backend = eager ? new MacBackend() : new (class extends MacBackend {
        defersHidden = true;
    })();
    mountApp(built, stub, backend);
    followTouchClaims();
    setAfterTick(() => {
        if (TRACE)
            console.time("gpu:flush");
        flushOps();
        host?.flush();
        sendTouchClaims();
        if (TRACE)
            console.timeEnd("gpu:flush");
    });
    globalThis.__declare = bridgeFor(built);
    Focus.setRoot(built);
    Keys.listen(() => app !== null);
    deliverKeys(Keys, Focus);
    settle();
    flushOps();
    if (m.embedded !== true)
        address = wireAddress(built, initial, seed, post);
    provideHostServices(built, navServices);
    // the app's postToHost goes to the page, which hands it to boot({ onPost })
    built.$hostSink = { message: (topic, payload) => post({ t: "tenant-post", topic, payload: plain(payload) }) };
    mark("firstFrameSubmitted");
    const tUp = performance.now();
    // the page hears the program is up once the compositor is too (it draws the first frame)
    const compMarks = await compositorReady;
    for (const [k, v] of Object.entries(compMarks))
        marks["compositor:" + k] = v;
    // what page code reads first, before any watch it asks for answers: the app's own values —
    // and the attributes the program declares on its App kept current on the page from now on,
    // so the page's handle reads them synchronously (boot()'s `app`), each read current
    let values = {};
    try {
        values = JSON.parse(JSON.stringify(inspect(built).attrs ?? {}));
    }
    catch { /* none */ }
    const platform = new Set(Object.keys(declarationsOf(Object.create(App.prototype))));
    const declared = Object.keys(declarationsOf(built)).filter((k) => !platform.has(k));
    for (const name of declared) {
        values[name] = dataOnly(built[name]);
        mirror(name);
    }
    post({ t: "ready", title: built.appName ?? "", ms: { engine: tFonts - t0, gpu: 0, program: tUp - tFonts }, marks, values, mirrored: declared });
}
/** App attributes the page's handle follows, and their changes since the last message: sent
 *  together, once per turn, however many changed or how often. */
const mirrored = new Set();
let changed = null;
function mirror(name) {
    if (mirrored.has(name))
        return;
    mirrored.add(name);
    const read = () => app?.[name];
    observe(read, (v) => {
        if (changed === null) {
            changed = {};
            queueMicrotask(() => { const vals = changed; changed = null; post({ t: "app-vals", vals }); });
        }
        changed[name] = dataOnly(v);
    }, "gpu:page-mirror");
}
// what goes wrong in here is reported to the page, which a harness can read
self.addEventListener("error", (e) => post({ t: "error", msg: `${e.message} (${e.filename}:${e.lineno})` }));
self.addEventListener("unhandledrejection", (e) => post({ t: "error", msg: "unhandled: " + String(e.reason?.stack ?? e.reason) }));
function onMessage(m) {
    arrived(m);
    switch (m.t) {
        case "init":
            boot(m).catch((err) => { console.error(err); post({ t: "error", msg: String((err && err.stack) || err) }); });
            return;
        case "page": {
            const p = m.page;
            setPage(p);
            settle();
            flushOps();
            return;
        }
        case "visible":
            setVisible(m.v === true);
            return;
        // a pointer the compositor's scrollbar did not take
        case "pointer":
            pointer(m.type, m.p);
            return;
        case "touch": {
            if (m.type === "touchstart") {
                address?.userScrolled();
                const ts = m.p.touches ?? [];
                if (ts.length === 1)
                    toCompositor({ t: "touch-claim", claimed: claimAt(ts[0].clientX, ts[0].clientY) });
            }
            touch(m.type, m.p);
            return;
        }
        // a wheel the compositor saw: an `onWheel` view's stream is the program's
        case "wheel":
            address?.userScrolled();
            if (m.claim === true)
                macWheel(m.x, m.y, m.dx, m.dy, m.pinch === true);
            return;
        case "key":
            key(m.type, m.p);
            return;
        case "window":
            windowEvent(m.type);
            return;
        case "edit-input":
            macEditInput(m.id, m.value);
            settle();
            flushOps();
            return;
        case "edit-focus":
            macEditFocus(m.id, m.on === true);
            settle();
            flushOps();
            return;
        case "edit-enter":
            macEditEnter(m.id);
            settle();
            flushOps();
            return;
        case "probe": {
            // app:a.b.c reads a value from the running program; anything else asks the host
            const text = String(m.text);
            if (text.startsWith("app:")) {
                let v = app;
                for (const k of text.slice(4).split("."))
                    v = v == null ? v : v[k];
                let out;
                try {
                    out = JSON.parse(JSON.stringify(v ?? null));
                }
                catch {
                    out = String(v);
                }
                post({ t: "probe", nodes: [out] });
            }
            else
                toCompositor({ t: "probe", text });
            return;
        }
        case "media-ev":
            mediaEvent(m.id, m.type, m.a, m.b, m.c);
            settle();
            flushOps();
            return;
        case "media-size":
            imageSizes.set(m.key, { w: m.w, h: m.h });
            return;
        case "clip-ev":
            clipEvent(m.id, m.type, m.a);
            settle();
            flushOps();
            return;
        // the page's stand-in for the app (shell.ts): a value it reads, followed; a value it writes
        case "app-watch": {
            // a value the page asked for by name (one the program did not declare on its App)
            const name = String(m.name);
            post({ t: "app-vals", vals: { [name]: dataOnly(app?.[name]) } });
            mirror(name);
            return;
        }
        case "provide":
            if (app !== null) {
                app.$provideHostValue(String(m.name), m.v);
                settle();
                flushOps();
            }
            return;
        // the page's message to the app (the tenant handle's post): its onHostMessage
        case "host-post":
            if (app !== null) {
                app.$receiveHostMessage(String(m.topic), m.payload);
                settle();
                flushOps();
            }
            return;
        case "island-program": {
            const f = islandWaits.get(m.req);
            islandWaits.delete(m.req);
            f?.(m.result);
            return;
        }
        case "app-set":
            if (app !== null) {
                app[String(m.name)] = m.v;
                settle();
                flushOps();
            }
            return;
        // a DOMIsland's foreign content, on the page, speaking through its handle
        case "island-expose":
            islandHandles.get(m.id)?.expose(String(m.name), m.v);
            settle();
            flushOps();
            return;
        case "island-post":
            islandHandles.get(m.id)?.post(String(m.topic), m.payload);
            settle();
            flushOps();
            return;
        case "ask": {
            // a question about the running program (the conformance run's: an expression over
            // `__declare`), answered in this worker, where the program is
            let value, error;
            try {
                value = JSON.parse(JSON.stringify((0, eval)(`(() => (${String(m.expr)}))()`) ?? null));
            }
            catch (e) {
                error = String(e?.message ?? e);
            }
            post({ t: "answer", req: m.req, value, error });
            return;
        }
        case "keep":
            address?.keep();
            return;
        case "pop":
            address?.pop(m.state, m.fragment);
            flushOps();
            return;
        case "stats":
            stats(m.clear === true).then(post, (err) => post({ t: "error", msg: "stats: " + String(err?.stack ?? err) }));
            return;
        // ── from the compositor ──
        case "up":
            compositorUp(m.marks);
            return;
        case "stats-part": {
            const f = statsWait;
            statsWait = null;
            f?.(m);
            return;
        }
        // what the scroll process moved reaches the program after the frame that showed it
        case "facts":
            macScrollFacts(m.rows);
            settle();
            flushOps();
            return;
        case "three":
            host?.setThree(m.ids);
            return;
        // a DOMIsland's slot opened or closed, an AppIsland named its program (after the commit that did)
        case "island":
            islandSlot(m.id, m.slot);
            return;
        case "app-island":
            void mountAppIsland(m.id, m.slot, mainDirOf());
            return;
    }
}
self.onmessage = timed((e) => onMessage(e.data));
//# sourceMappingURL=worker.js.map