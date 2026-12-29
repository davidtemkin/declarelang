// mac-boot — the native client's boot and app host.
//
// A program is compiled natively: `H.compile` hands the source to the host's
// compile thread — its own JSContext, behind a source-hash cache
// (CompileService.swift) — and answers with the program object, which
// buildProgram instantiates with no parse. The in-context compiler below is the
// fallback for a host without `H.compile`; both call the same compile with the
// same options. The dev server serves the distro — the library, the compiler
// bundle, the program's source — and compiles nothing for this client.
//
// Mounting is the ordinary runtime call: buildProgram() → mountApp() with the mac
// backend. Because the runtime's environment probes are shimmed (mac-env.js),
// the SAME wireInput/wireEnvironment paths the DOM client uses run here —
// pointer capture, hover, keyboard, host sizing — and only the drawing is
// native.

// (the runtime, on the engine: engine/mac-runtime.ts — what this boot asks of it, by the app)
import { buildProgram, mountApp, useBackend, attach, surfaceOf, settle, observe, provideTransport, provideMeasurer, fontsReady, bridgeFor, kernelReadySync,
         Keys, Focus, deliverKeys, fieldBinds, setInspectionTarget, provideEvalParser, linkIslandTenant, islandProvisions,
         scrollPlaces, holdScrollPlaces, dropScrollPlaces, onDepart, historyVerb, islandNavigation, provideHostServices,
         provideFilesHost, deliverFiles, feedPointer,
         provideDeviceStore, provideClipboardHost, deliverCopy, deliverPaste, takesClipboard, arriveAs, setHistoryHost,
         provideLibraryBase, tenantBase, startSemantics, semanticRequest, wireTenant, explainKey } from "../runtime/dist/engine/mac-runtime.js";
import { invalidFlagValues } from "../runtime/dist/flags.js";
import { MacBackend, flushOps, macFrameEnd, provideHitPath, macScrollFacts, macWheel, macRichHeight, macRichLink,
         macEditInput, macEditAdmit, macEditFocus, macEditEnter, macEditSelect, embedsPending, mountEmbed, clearEmbed, surfaceById,
         publishChildName, islandViewById, macScrollTo, surfaceOrigin, createOverlaySurface, rootBox,
         countOps, peekOps, macTraceHit } from "../runtime/dist/mac-backend.js";

const H = globalThis.__declareMacHost;
const log = (m) => H.log("log", m);

// ── host seams the runtime already exposes ──────────────────────────────────
provideMeasurer(globalThis.__declareMeasurer);
provideHitPath((d, x, y) => H.pathHit(d, x, y));
// Relative data URLs resolve against the PROGRAM's directory — the web
// client's rule (boot-uniform's `new URL(url, mainDir)`), which is what makes
// `url = "../../docs/declare.md"` mean the same thing in every host.
// The person's files (runtime files.ts): Files.pick is the open panel, and
// files dragged into the window go to the view under them, by the runtime's
// own hit test. Both arrive as file records with file: URLs.
{
  let pickSeq = 1;
  const picks = new Map();
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const toBase64 = (u8) => {
    let s = "";
    for (let i = 0; i < u8.length; i += 3) {
      const a = u8[i], b = i + 1 < u8.length ? u8[i + 1] : 0, c = i + 2 < u8.length ? u8[i + 2] : 0;
      s += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)]
        + (i + 1 < u8.length ? B64[((b & 15) << 2) | (c >> 6)] : "=") + (i + 2 < u8.length ? B64[c & 63] : "=");
    }
    return s;
  };
  provideFilesHost({
    pick: (options) => new Promise((resolve) => {
      const id = pickSeq++;
      picks.set(id, resolve);
      H.pickFiles(id, JSON.stringify(options ?? {}));
    }),
    // FilePicker.save: the save panel, opening in Downloads; the bytes cross as
    // base64 and Swift writes them where the person chose
    save: (bytes, options) => new Promise((resolve) => {
      const id = pickSeq++;
      picks.set(id, resolve);
      H.saveFile(id, JSON.stringify(options), toBase64(bytes));
    }),
  });
  globalThis.__declareFileSaved = (id, ok) => {
    const resolve = picks.get(id);
    if (resolve === undefined) return;
    picks.delete(id);
    resolve(ok === true);
  };
  globalThis.__declareFilesPicked = (id, json) => {
    const resolve = picks.get(id);
    if (resolve === undefined) return;
    picks.delete(id);
    let list = [];
    try { list = JSON.parse(json); } catch { list = []; }
    resolve(list);
  };
  globalThis.__declareFilesDrag = (kind, x, y, count, json) => {
    if (currentApp === null) return;
    let list = [];
    try { list = JSON.parse(json); } catch { list = []; }
    deliverFiles(currentApp, kind, x, y, count, list);
    settle();
  };
}

// Copy, cut and paste (runtime clipboard.ts): the Edit menu asks whether a view
// takes the command ("can-…"), a copy answers what was put (JSON, or null to
// leave it to the platform), and a paste hands over the pasteboard's
// representations and files. Clipboard.copy writes through the host.
provideClipboardHost({ write: (data) => H.clipboardWrite(JSON.stringify(data)) });
// What LocalStorage keeps (runtime device-store.ts): with this app's own data (mac-host Storage.swift).
// A change is kept at once: a Mac app has no last moment, as a page has, to keep what waits. (A host
// older than this has none.)
if (typeof H.storage === "function") {
  const ask = (op, name, text = "") => {
    const [found, wrong] = H.storage(op, name, text);
    if (wrong !== null) { const e = new Error(wrong === "full" ? "there is no room on this Mac to keep it" : wrong); if (wrong === "full") e.name = "QuotaExceededError"; throw e; }
    return found;
  };
  provideDeviceStore({ get: (n) => ask("get", n), set: (n, t) => { ask("set", n, t); }, remove: (n) => { ask("remove", n); }, pause: 0, wholeAddress: true });
}
// The window entered or left full screen (its own control, ⌃⌘F, or a write of
// app.fullScreen the host carried out): the program's fact follows.
globalThis.__declareFullScreen = (on) => {
  if (currentApp === null || currentApp.fullScreen === on) return;
  currentApp.fullScreen = on;
  settle();
};
// Undo, the clipboard's keys and Select All in a native field are its own, unless the field's program
// binds one on that field: asked before the chord goes to either.
globalThis.__declareFieldBinds = (key, mods) => fieldBinds({ key, code: "Key" + key.toUpperCase(), shift: !!(mods & 1), meta: !!(mods & 2), ctrl: !!(mods & 4), alt: !!(mods & 8), repeat: false }) ? "1" : null;
// Edit > Undo and Redo with no field focused: is there a program's own to run?
globalThis.__declareCanUndo = (redo) => explainKey(redo ? "⇧⌘Z" : "⌘Z").steps?.some((s) => s.takes === "maybe") ? "1" : null;
globalThis.__declareClipboard = (kind, json) => {
  if (currentApp === null) return null;
  if (kind.startsWith("can-")) return takesClipboard(currentApp, kind.slice(4)) ? "1" : null;
  if (kind === "copy" || kind === "cut") {
    const put = deliverCopy(currentApp, kind);
    settle();
    return put === null ? null : JSON.stringify(put);
  }
  let o = {};
  try { o = JSON.parse(json); } catch { o = {}; }
  deliverPaste(currentApp, o.data ?? {}, o.files ?? []);
  settle();
  return null;
};

provideTransport((url, opts) => {
  const href = new URL(url, globalThis.__declareBase || "http://localhost/").href;
  return readerRequest(href) ?? fetch(href, opts);
});

/** THE READER'S TWO REQUESTS, answered natively.
 *
 *  The Viewer reads a program through `<program>?segments` (highlighted spans +
 *  line metrics) and `<program>?file` (the bytes). Those are DEV SERVER
 *  endpoints — `server/create.mjs serveSource` — and this host reads programs
 *  from disk (`file:`) and from any HTTP server that serves the files, where
 *  they answer nothing (a plain server ignores the query and returns the file).
 *
 *  So the host answers them itself, for every program it reads, wherever it
 *  comes from: `?file` is the read the host already does, and `?segments` is
 *  `readerAnswer()` on the compiler this app carries — the answer the dev server
 *  gives, by construction (both sides call the same functions). Only a
 *  `.declare` or `.ts` path is taken: an app's own endpoint that happens to
 *  take `?file` is left to its server.
 *
 *  `metrics` and `defs` in it: the file's
 *  line count (for a program's main file, the whole app's too) and where each
 *  of the program's classes lives — its includes read beside it, the
 *  library's left out.
 *
 *  Returns null when the request is not one of these, so the caller falls
 *  through to the ordinary fetch. */
let sizesSeq = 1;
const sizesPending = new Map();
globalThis.__declareSizesDone = (id, json) => {
  const resolve = sizesPending.get(id);
  if (resolve) { sizesPending.delete(id); resolve(json); }
};

function readerRequest(href) {
  const q = href.lastIndexOf("?");
  if (q < 0) return null;
  const kind = href.slice(q + 1);
  if (kind !== "file" && kind !== "segments" && kind !== "sizes") return null;
  const path = href.slice(0, q);
  if (!/\.(declare|ts)$/i.test(path)) return null;
  // ⚠ THE SHIM'S SHAPE, not `new Response`. There is no Response class in this
  // context — mac-env's fetch resolves a plain object with exactly these
  // members, and a synthesized reply that does not match it fails wherever a
  // real one would have worked.
  const reply = (status, body, type) => ({
    ok: status >= 200 && status < 300,
    status,
    url: href,
    headers: { get: (k) => (String(k).toLowerCase() === "content-type" ? type : null) },
    text: () => Promise.resolve(body),
    json: () => Promise.resolve(JSON.parse(body)),
  });
  return (async () => {
    const res = await fetch(path);
    if (!res.ok) return reply(404, "not found: " + path, "text/plain");
    const source = await res.text();
    if (kind === "file") return reply(200, source, "text/plain");
    // `?sizes`: what the program weighs as this host holds it — its compiled form in the
    // compile cache and the runtime the app carries (CompileService.sizesReport), in the
    // report's shape the dev server gives for a production build
    if (kind === "sizes") {
      if (typeof H.sizes !== "function") return reply(404, "this host does not weigh programs", "text/plain");
      const json = await new Promise((resolve) => {
        const id = sizesSeq++;
        sizesPending.set(id, resolve);
        H.sizes(id, path, source, path.replace(/[^/]*$/, ""), platformBase());
      });
      return json ? reply(200, json, "application/json") : reply(500, "the program does not compile", "text/plain");
    }
    // The compiler is loaded on demand; the reader is often the first thing to
    // want it in a window that booted from cache.
    if (!(await loadCompiler(platformBase()))) return reply(503, "no compiler", "text/plain");
    try {
      const C = globalThis.__declareCompiler;
      const library = new URL("library/", platformBase()).href;
      return reply(200, JSON.stringify(await C.readerAnswer(path.split("/").pop(), source, path,
        async (u) => { const r = await fetch(u); return r.ok ? r.text() : null; },
        (u) => u.startsWith(library))), "application/json");
    } catch (e) {
      return reply(500, String((e && e.message) || e), "text/plain");
    }
  })();
}

// ── loading a program ───────────────────────────────────────────────────────

/** WHERE THE LIBRARY AND THE COMPILER COME FROM: this app's baked platform,
 *  for every program, always. `H.platform` is Contents/Resources laid out like
 *  the tree (Bridge.platformBase), so the same URL joins resolve there.
 *
 *  ⚠ THE POINT IS THAT THERE IS NO CHOICE HERE. This used to pick between the
 *  baked platform, a tree named by the host's stamp, and the serving origin of
 *  an http program — three answers, resolved per program, at run time. That is
 *  how an app could pair its own runtime with some other tree's compiler, which
 *  is the mixture behind both recorded misdiagnoses on this host (2026-08-01
 *  and 2026-08-17). The platform is now decided when the app is BUILT.
 *
 *  A program's OWN includes and assets still resolve beside the program — that
 *  is the document, and it is a different question from this one. */
const platformBase = () => H.platform || "";

let compilerLoaded = false;
async function loadCompiler(distro) {
  if (compilerLoaded) return true;
  // Only reachable from a bundle with no Resources, which Bridge.assertPlatform
  // has already complained about by name.
  if (!distro) { log("no baked platform: cannot load the compiler — rebuild with mac-host/bundle.sh"); return false; }
  const url = new URL("bundles/declare-compiler-mac.js", distro).href;
  const res = await fetch(url);
  if (!res.ok) return false;
  const src = await res.text();
  H.evaluate(src, url);          // into this same JSC context
  compilerLoaded = typeof globalThis.__declareCompiler === "object";
  return compilerLoaded;
}

/** The auto-include library, exactly as the web client supplies it.
 *
 *  Required by EVERY client-side compile, not just the boot fall-through: a
 *  program compiled without it fails with `unknown component 'Button'` on every
 *  bare tag. The live-edit channel compiles in this same context, so it needs
 *  the library whether or not boot compiled here. */
async function ensureLibrary(distro) {
  if (globalThis.__declareLibLoaded) return;
  if (!distro) return;
  try {
    const manifest = await (await fetch(new URL("library/autoincludes.json", distro).href)).json();
    // The MANIFEST is what must be in hand: the auto-include pass needs the
    // tag→file table to know WHICH components a program names. The sources are
    // NOT prefetched — `origins` hands the compiler a fetch host, so it reads the
    // handful a program actually reaches, from the distro, during the walk. (The
    // web dropped its equivalent preload the same way. It also could not have
    // worked here: a program opened from disk has no origin to prefetch from.)
    globalThis.__declareCompiler.setDefaultLibrary({ manifest, libraryRoot: "library", origins: { distro } });
    globalThis.__declareLibLoaded = true;
  } catch (e) { log("client compile: library fetch failed — " + e.message); }
}

// ── the compile call ────────────────────────────────────────────────────────
//
// `H.compile` is the host's compile thread (CompileService.swift): its own
// JSContext on its own JSVirtualMachine, a source-hash cache in front of it, and
// neither on this thread. It is the whole reason a cold compile no longer stalls
// the window it is opening.
//
// The in-context path below it is a genuine fallback, not dead code: a host
// binary older than this bundle has no `H.compile`, and the two must agree about
// what a compile MEANS — so they call the same compiler with the same options.

let compileSeq = 1;
const compilesPending = new Map();
globalThis.__declareCompileDone = (id, ok, programJson, report, origin, ms) => {
  const p = compilesPending.get(id);
  if (!p) return;
  compilesPending.delete(id);
  let program = null;
  if (ok) { try { program = JSON.parse(programJson); } catch (e) { report = "the compiled program did not parse: " + e.message; } }
  p.resolve({ program, report, origin, ms });
};

/** Compile a source string. `url` identifies the program to the cache; `dir` is
 *  where its own includes resolve from. Answers `{program, report}` — `program`
 *  null when the compile failed, and the report says why. */
function compileSource(url, src, dir, distro) {
  if (packaged() !== null) return Promise.resolve({ program: null, report: "this app was built from one program, and carries no compiler" });
  if (typeof H.compile === "function") {
    return new Promise((resolve) => {
      const id = compileSeq++;
      compilesPending.set(id, { resolve });
      H.compile(id, url, src, dir, distro);
    });
  }
  return (async () => {
    if (!(await loadCompiler(distro))) return { program: null, report: "no compiler" };
    await ensureLibrary(distro);
    const out = await globalThis.__declareCompiler.compileProgram(src, { originDir: dir, stripPos: false });
    return { program: out.program ?? null, report: out.report ?? "", origin: "in-context" };
  })();
}

// The platform's request keys and compile modifiers (reqtypes.ts, flags.ts):
// what they mean on this host the window has already done (ProgramWindow
// ProgramRequest — Source mode, the Inspector); none is the program's to read,
// and none may reach the read of its source (a dev server would answer
// `?viewer` with a page, not the program).
const REQUEST_KEYS = new Set(["viewer", "inspector", "build", "extract", "sizes", "file", "segments", "render", "crawler", "kernel"]);
function withoutRequests(url) {
  const q = url.indexOf("?");
  if (q < 0) return url;
  const hash = url.indexOf("#", q);
  const params = new URLSearchParams(url.slice(q + 1, hash < 0 ? undefined : hash));
  for (const k of REQUEST_KEYS) params.delete(k);
  const rest = params.toString();
  return url.slice(0, q) + (rest ? "?" + rest : "") + (hash < 0 ? "" : url.slice(hash));
}

async function fromClient(programUrl) {
  const distro = platformBase();
  const src = await (await fetch(withoutRequests(programUrl).split("#")[0])).text();
  // The program's OWN directory, absolute — which is what makes its includes
  // resolve beside IT while the library still resolves against the distro.
  const dir = programUrl.replace(/[^/]*$/, "");
  const out = await compileSource(programUrl, src, dir, distro);
  if (out.program === null) throw new Error(out.report || "compile failed");
  log("boot: " + (out.origin === "cache" ? "compile cache hit" : "compiled")
      + (out.ms != null ? " (" + Math.round(out.ms) + "ms)" : ""));
  return { program: out.program, base: programUrl };
}

/** A program URL → its compiled program and the base its assets resolve from. */
async function resolveProgram(url) {
  const pkg = packaged();
  if (pkg === null) return fromClient(url);
  // an app built from one program: that one, or an island's compiled with it (package-mac.mjs)
  const program = await pkg.program(url.split(/[?#]/)[0]);
  if (program === null) throw new Error("this app does not carry the program at " + url + ": name it in the program's ship [ islands = … ]");
  return { program, base: url };
}
/** What an app built from one program carries (declarec --platform=mac), or null: the development app. */
function packaged() { return globalThis.__declarePackage ?? null; }

// ── mounting ────────────────────────────────────────────────────────────────

let currentApp = null;
/** What takes the window's program off all it was wired to — its environment, the window's history —
 *  run as another replaces it: what is left on holds the closed program for the window's life. */
const offs = [];
/** Does it carry its accessibility layer (`defaultFlags [ accessibility = false ]`)? */
let currentAccessible = true;
let backend = null;

export async function macBoot(url) {
  // a flag given a value it does not take (`?render=cavas`) is a mistake to show, as on the web
  const badFlags = invalidFlagValues(new URL(String(url), "file:///").search);
  if (badFlags !== null) throw new Error(badFlags);
  const { program, base } = await resolveProgram(url);
  // Assets (images, data) resolve against the program's own directory — the
  // same rule the web client uses, expressed through the transport's base.
  globalThis.__declareBase = base.replace(/[^/]*$/, "");
  // The program URL itself, for `POST /compile?main=` — the web passes its page's
  // program the same way, and it is what resolves a live edit's includes.
  globalThis.__declareMain = base;
  kernelReadySync();   // the reactive core, synchronous under JavaScriptCore (kernel.md)
  // THE BOOT URL'S QUERY IS WHAT THE NATIVE HOST PROVIDES (islands.md). On the
  // web a page provides values to its top-level app (`boot({ provides })`) and
  // an island to what it hosts; natively the window IS the host, and its launch
  // URL's query is its one channel for "run this program WITH these
  // parameters" — each one provided, read in the program with
  // `hostProvided("name", …)`, from the program's first evaluation.
  //
  // Source mode is what needed it: the window boots
  // `library/platform-apps/viewer/viewer.declare?subject=<the program>`, and the
  // Viewer reads `hostProvided("subject", "")` to know what to read.
  // ONE PROGRAM PER WINDOW. The program this one replaces is discarded before
  // it is built: its rules leave the kernel, its Time leaves the shared clock,
  // its surfaces leave the host's tree. A replaced program left standing keeps
  // running unseen — a Time's onTick, and every rule it wakes, committing
  // under the program on screen.
  if (currentApp !== null) {
    const prev = currentApp;
    note(entryId, placeOf(prev));          // the window is leaving this entry: where the user was
    currentApp = null; liveApps.delete(prev);
    try { for (const off of offs.splice(0)) off(); prev.discard(); settle(); flushOps(); }
    catch (e) { H.log("error", "discarding the previous program: " + ((e && e.message) || e)); }
  }
  // the window's size from the first evaluation (the host keeps innerWidth/Height current)
  // WHERE PATHS RESOLVE (runtime asset-base.ts). The program's folder is its own file's,
  // stated so the runtime can answer for it: where an island's program is (the tenant folder
  // rule) and what `islandPath` hands a tenant. The class library is the one this app
  // carries, so a library class's own files (`./` in a library file) are read from inside
  // the application, whatever folder the program is in.
  // (an app built from one program carries the library's files it uses beside the program)
  const files = packaged()?.base ?? platformBase();
  provideLibraryBase(files ? new URL("library/", files).href : null);
  backend = new MacBackend();
  useBackend(backend);
  const app = buildProgram(program, { provides: launchParams(base), size: { width: globalThis.innerWidth || 0, height: globalThis.innerHeight || 0 },
    assetBase: base.replace(/[?#].*$/, "") });
  currentApp = app;
  currentAccessible = program.flags?.accessibility !== false;
  // what the program asks of the window: an address opened here or in a window of its own (resolved
  // against the program), the Inspector over it
  {
    const resolve = (u) => new URL(u, globalThis.__declareMain || globalThis.__declareBase || "").href;
    provideHostServices(app, {
      navigate: (u) => H.navigate(resolve(u), false),
      openWindow: (u) => H.navigate(resolve(u), true),
      inspect: (slot) => { if (!inspectorBusy) toggleInspector(app, slot || "").catch((e) => log("inspector: " + e.message)); },
    });
  }
  // app.fullScreen, both ways: writing it asks the window (the host toggles it
  // when it differs); the window entering or leaving says so (__declareFullScreen)
  app.$fullScreenHost = (on) => { try { H.setFullScreen?.(on); } catch {} };
  // app.unsavedChanges: the window's edited mark, which also makes closing it ask
  app.$unsavedHost = (on) => { try { H.setUnsaved?.(on); } catch {} };
  globalThis.__app = app;
  liveApps.set(app, null);       // the root app can publish live edits too

  // A deep link is an initial state: seed the address BEFORE the first paint.
  // Followed as a link is, as on the web (gpu/address.ts): a bare anchor finds the page it is in.
  let hash = new URL(base).hash.slice(1);
  try { hash = decodeURIComponent(hash); } catch { /* as it is written */ }
  if (hash) { arriveAs("address", () => { app.followLink("#" + hash); }); settle(); }

  // Faces are PROCESS-wide here (one host, many programs in turn), so the
  // previous program's families must not shadow this one's.
  try { globalThis.__declareMacHost?.clearFonts?.(); } catch {}
  try { await fontsReady(app); } catch {}
  if (currentApp !== app) return app;      // another program took the window meanwhile: this one is discarded

  offs.push(mountApp(app, hostStub()));
  // wireInput (inside mountApp) treats the host stub as a TOP-LEVEL app and
  // wires everything a browser page gets: Focus root, Keys.listen, deliverKeys,
  // and `window.__declare`. Two native realities on top of that:
  //
  //   THE BRIDGE lands on the shim's `window` object, which is not JSC's
  //   global — so it is re-published on globalThis, where the control
  //   channel's `eval` (and a human at the FIFO) can reach it bare. One
  //   vocabulary, three transports.
  //
  //   RE-MOUNTING is this host's normal life — one process, many
  //   `__declareBoot`s — where a browser gets one mount per document. The
  //   runtime's wiring is idempotent for exactly this reason (keys.ts
  //   `listen` replaces the liveness probe per target; focus.ts `deliverKeys`
  //   is once per service pair): before it was, each boot stacked another
  //   listener × another delivery handler, and one Tab advanced focus N²
  //   times — measured 2026-08-01 as nextCalls 9/16/25/36 on four consecutive
  //   boots, N²'s parity alternating per boot, presenting for two days as a
  //   focus "coin toss". The alive probe below is the one per-host refinement:
  //   it tracks the CURRENT app, not the app that happened to mount first.
  globalThis.__declare = bridgeFor(app);
  Focus.setRoot(app);
  Keys.listen(() => currentApp != null && surfaceOf(currentApp) != null);
  deliverKeys(Keys, Focus);
  wireDiag();
  settle();
  flushOps();
  H.setTitle(app.appName || programName(base));
  startPumps(app);
  wireMacHistory(app);
  return app;
}

/** (app.location.address, .waypoint) ⟷ the WINDOW's trail — the same pair mirror
 *  the web host keeps against the browser's history (host-client.js
 *  wirePageLocation), aimed at the titlebar arrows instead of a URL bar.
 *
 *  OUTWARD per settle: one trail entry when either half changed (both changed
 *  = one entry, restored atomically), the verb from app.$pendingHistoryVerb —
 *  a follow whose link declared `replace = true` overwrites instead of
 *  burying Back. Each entry is named by an id the window stores and hands
 *  back on travel.
 *
 *  INWARD on an arrow press (__declareTravel — the popstate direction): the
 *  step written directly (a waypoint can never arrive from outside the app;
 *  every restored value is one this app wrote earlier), the address through
 *  `followLink` so the onFollowLink hook applies — pass, redirect, veto — and
 *  whatever the app decided is squared back to the entry (historySquare).
 *  A traversal never pushes, so a redirect rule can never trap Back in a
 *  loop.
 *
 *  WHERE THE USER WAS, per entry (runtime scroll-places has the division of
 *  labor, the same as the web host's): the root's scroll and every scrolling
 *  pane's, noted in the table below at the moment the app leaves an entry — its
 *  first location or waypoint write of a settle, a traversal, or the program
 *  being replaced — and landed by the runtime when a traversal comes back. The
 *  table outlives each program (one context per window), so Back across
 *  programs finds it. Anchor arrivals keep the reveal instead: a stored
 *  `@name` intent is the truer landing than a pixel offset (the web's rule).
 *
 *  Inert when unused: an app that writes neither pair half holds both
 *  initials, and nothing pushes — the arrows keep walking programs only. */
const places = new Map();                  // entry id → { s, v }
const reached = new Map();                 // entry id → how the user reached it, for a return to it from another program
let entryId = "";
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const placeOf = (app) => { const r = surfaceOf(app); return { s: r ? r.scrollOffset : 0, v: scrollPlaces(app) }; };
const note = (id, place) => {
  if (id === "") return;
  places.delete(id);
  places.set(id, place);                   // newest last, so the cap drops the oldest
  if (places.size > 100) places.delete(places.keys().next().value);
};

function wireMacHistory(app) {
  if (!H.historyEntry) return;             // an older host binary keeps no pair trail
  const here = app.location;
  let mirrored = here.address;
  let mirroredW = here.waypoint;
  // the entries this program minted, in order: a travel to an earlier one went
  // Back, to a later one Forward, and to one it did not mint (the window walked
  // here from another program) arrived as an address does
  const trail = [];
  // the program's own Back and Forward: the window moves its trail as its arrows
  // do, and says whether a stop of this program lies either way
  if (H.historyMove) setHistoryHost(app.history, { back: () => H.historyMove(-1), forward: () => H.historyMove(1) });
  globalThis.__declareHistoryCan = (back, forward) => { if (currentApp === app) app.history.$feed(back, forward); };
  // the boot entry learns its (deep-linked) pair and an id — the window keeps
  // the id it already has when this boot is a traversal, and says so on travel
  entryId = newId();
  trail.push(entryId);
  reached.set(entryId, here.reachedBy);
  H.historySquare(mirrored, mirroredW, entryId);
  // the app's first location or waypoint write of a settle is the moment it
  // leaves this entry: noted then, before anything later in that handler moves
  // the page (App.$departing)
  let departing = null;
  offs.push(onDepart(app, () => { departing = placeOf(app); }));
  const rootTo = (y) => {
    const r = surfaceOf(app);
    if (!r) return y;
    macScrollTo(r.id, y);
    return r.scrollOffset;
  };
  offs.push(observe(() => [here.address, here.waypoint], () => {
    if (currentApp !== app) return;        // a later boot owns the window now
    if (here.address === mirrored && here.waypoint === mirroredW) return;
    const verb = historyVerb();
    dropScrollPlaces(app);                 // the app moved on: no late landing
    if (verb === "push") {
      note(entryId, departing ?? placeOf(app));
      const at = trail.indexOf(entryId);
      entryId = newId();
      trail.splice(at + 1, trail.length, entryId);   // a new entry ends what Forward could reach
    }
    departing = null;
    reached.set(entryId, here.reachedBy);
    H.historyEntry(here.address, here.waypoint, verb, entryId);
    mirrored = here.address;
    mirroredW = here.waypoint;
  }, "host:history", true));   // once the whole settle has ended: one entry per settle
  globalThis.__declareTravel = (loc, step, id) => {
    if (currentApp !== app) return;
    // the entry just left, noted before anything changes on screen
    note(entryId, placeOf(app));
    dropScrollPlaces(app);
    const from = trail.indexOf(entryId), to = id ? trail.indexOf(id) : -1;
    // within this boot's entries, Back or Forward; to one the window walked here
    // from another program, a return: the entry comes back as the user left it
    const within = to >= 0 && from >= 0;
    const how = !within ? "address" : to > from ? "forward" : "back";
    entryId = id || newId();
    arriveAs(how, () => {
      if (here.waypoint !== step) here.waypoint = step;
      if (typeof app.followLink === "function") app.followLink("#" + loc);
      else here.address = loc;
    });
    const leftAs = within ? undefined : reached.get(entryId);
    if (leftAs !== undefined) here.$restore(leftAs);
    reached.set(entryId, here.reachedBy);
    // Square BEFORE the settle: follow decided synchronously (pass, redirect,
    // veto), and the mirror's observer runs at the settle's close — with the
    // mirror already agreeing, a traversal never pushes (the web does this
    // same dance: onPop's syncByReplace runs before the settle's observers).
    mirrored = here.address;
    mirroredW = here.waypoint;
    departing = null;
    // held before the settle, so it lands at that settle's close — after
    // anything the app does on arrival
    const p = places.get(entryId);
    if (p && loc.indexOf("@") < 0) holdScrollPlaces(app, p, rootTo);
    settle();
    H.historySquare(mirrored, mirroredW, entryId);
    flushOps();
  };
}

/** mountApp expects a host element; natively the host is the window's root
 *  layer, so this stub answers only what wireInput probes (never embedded,
 *  no ancestors). */
function hostStub() {
  return { closest: () => null, clientWidth: globalThis.innerWidth, clientHeight: globalThis.innerHeight,
           style: {}, appendChild() {}, querySelectorAll: () => [], querySelector: () => null,
           addEventListener() {}, removeEventListener() {}, isConnected: true, ownerDocument: globalThis.document };
}

/** What to call a program that does not name itself: its FILE NAME.
 *
 *  ⚠ THE PATH ONLY — no query, no fragment. This used to be a bare
 *  `split("/").pop()`, so a URL's query rode into the window title and the
 *  Viewer announced itself as `desktop.declare?render=mac`.
 *
 *  Stripped unconditionally rather than by an allowlist, because none of the
 *  three things a query can carry belongs in a title:
 *
 *    · the COMPILE MODIFIERS (`render`, `crawler`) address the host — the same
 *      document rendered natively is the same document;
 *    · the REQUEST TYPES (`viewer`, `file`, `segments`, `extract`, `build`,
 *      `program`) name a representation, and where one is showing, the titlebar
 *      already says so — the lit "View Source" chip is that statement;
 *    · anything else is a launch parameter the host provides, and a program that wants the
 *      title to reflect it has `appName`, which is reactive, formatted, and
 *      preferred over this.
 *
 *  An allowlist would also rot: reqtypes.ts is explicitly extensible ("a new
 *  artifact slots in as a new REQ value"). "The file name" needs no upkeep.
 *
 *  Percent-decoded, so a path with spaces reads as a path and not as %20. */
const programName = (u) => {
  const file = u.split(/[?#]/)[0].split("/").pop() || "app";
  let name = file.replace(/\.declare$/, "");
  try { name = decodeURIComponent(name); } catch { /* leave it as written */ }
  return name;
};

/** The boot URL's query as the values the native host provides, by name —
 *  `{}` when there is no query. Coerced (true/false/1/0 → booleans, numerics →
 *  numbers) so `hostProvided("dark", false)` reads a boolean and a scale a
 *  number, as they would from a page's `boot({ provides })`. The platform's
 *  request keys and compile modifiers (REQUEST_KEYS: `viewer`, `inspector`,
 *  `render`, …) are left out: they address the host, which has acted on them
 *  where they mean something here, and are never the program's. */
function launchParams(url) {
  const q = url.indexOf("?");
  const out = {};
  if (q < 0) return out;
  for (const [k, raw] of new URLSearchParams(url.slice(q + 1).split("#")[0])) {
    if (REQUEST_KEYS.has(k)) continue;
    out[k] = raw === "true" || raw === "1" ? true
           : raw === "false" || raw === "0" ? false
           : raw !== "" && !isNaN(Number(raw)) ? Number(raw) : raw;
  }
  return out;
}

/** Per-frame work the native host drives: settle-driven title, and the embed
 *  (AppIsland) wiring — the native peer of host-client's mountPreviews.
 *  A frame OBSERVER, not a rAF loop: a rAF re-arm demands the next frame, and
 *  that demand held the display link — and the process — awake at the display's
 *  refresh rate while the app sat idle. Everything this watches (appName, new
 *  islands, live-edit publishes) changes only under an event, a timer, or a
 *  completion, each of which already requests a frame for the observer to
 *  ride. The one H.needFrame() below covers boot itself, where islands are
 *  already pending but nothing else may ever ask for a frame. */
function startPumps(app) {
  let title = "";
  globalThis.__declareObserveFrames(() => {
    if (currentApp !== app) return false;
    if (app.appName !== title) { title = app.appName; H.setTitle(title || "Declare"); }
    wireEmbeds();
    liveTick();
    navTick(app);
    inspectTick(app);
  });
  H.needFrame();
}

/** THE TWO NAVIGATION CHANNELS, serviced. `app.openURL(url)` and
 *  `app.openWindow(url)` are SERVICE ACTIONS (capabilities.md §6): the verb
 *  writes a plain field, the host polls it on the next frame, acts, and clears
 *  it. host-client.js does exactly this for the web.
 *
 *  ⚠ NOTHING SERVICED THEM HERE. Both fields were written and never read, so
 *  every link in every program was dead on this host — silently, because a link
 *  that does nothing looks like a link you missed. Found while adding
 *  back/forward, which is what made it visible: a history with no way to travel
 *  has nothing to remember.
 *
 *  Resolved against the PROGRAM, not the platform: a link says where it is
 *  going relative to the file it is written in, the same rule its includes and
 *  assets already follow — on every host (App.openURL). */
function navTick(app) {
  const base = globalThis.__declareMain || globalThis.__declareBase || "";
  if (app.$pendingNav) {
    const u = app.$pendingNav; app.$pendingNav = "";
    H.navigate(new URL(u, base).href, false);
  }
  if (app.$pendingOpen) {
    const u = app.$pendingOpen; app.$pendingOpen = "";
    H.navigate(new URL(u, base).href, true);   // true = a window of its own
  }
}

// ── the Inspector, as chrome over the running program ───────────────────────
//
// `inspect(slot)` sets `pendingInspect` and the HOST decides what that means —
// the same discipline as openURL() and openWindow(), so a `{ }` body never
// reaches for a window. On the web `host-client` imports inspector-boot and
// appends an overlay div; here the overlay is a chrome SURFACE at the top of
// the layer tree (mac-backend createOverlaySurface) and the Inspector mounts
// into it exactly as an island tenant does.
//
// ⚠ THIS ONLY WORKS BECAUSE `pointerEvents = "none"` STOPPED SEALING SUBTREES
// (0762f6fb). The Inspector's root is transparent so presses fall through to
// the program it is inspecting, while its own window states `"auto"` and takes
// them back. Until that fix the native walk returned null at the transparent
// root, so this overlay would have rendered perfectly and been completely dead
// to input.

let inspectorOverlay = null;   // the chrome surface, while the Inspector is up
let inspectorApp = null;       // the Inspector's own app instance
let inspectorBusy = false;

function inspectTick(app) {
  // Keep the overlay on the window: the root's box is the frame, and a resize
  // moves it without anything else noticing.
  if (inspectorOverlay !== null) {
    const r = rootBox();
    if (r !== null && (inspectorOverlay.width !== r.width || inspectorOverlay.height !== r.height)) {
      inspectorOverlay.setWidth(r.width);
      inspectorOverlay.setHeight(r.height);
      if (inspectorApp !== null) { inspectorApp.hostWidth = r.width; inspectorApp.hostHeight = r.height; }
    }
  }
  if (app.$pendingInspect == null || inspectorBusy) return;
  const slot = app.$pendingInspect;
  app.$pendingInspect = null;
  toggleInspector(app, slot).catch((e) => log("inspector: " + e.message));
}

/** Open the Inspector over `subject` (or over the child app in `slot`), or —
 *  called again while it is up — take it down. A toggle, because the titlebar
 *  control and ⌥⌘I are both toggles and there is one Inspector per window. */
async function toggleInspector(subject, slot = "") {
  if (inspectorOverlay !== null) { closeInspector(); return; }
  inspectorBusy = true;
  try {
    // The subject: this app, or the tenant of a named island. An embedded
    // subject also needs its ORIGIN — every coordinate the Inspector picks or
    // highlights crosses that boundary (inspect-service), so a demo inside a
    // panel highlights in the right place.
    let target = subject, origin = undefined;
    if (slot) {
      for (const [child, sid] of childIslands) {
        const box = surfaceById(sid);
        if (box && wiredEmbeds.get(sid) === slot) { target = child; origin = surfaceOrigin(sid); break; }
      }
    }
    const compiled = await inspectorProgram();
    if (compiled === null) { log("inspector: could not load library/platform-apps/inspector"); return; }
    const ov = createOverlaySurface();
    if (ov === null) { log("inspector: no root to overlay"); return; }
    inspectorOverlay = ov;
    // ⚠ NAME THE SUBJECT BEFORE THE FIRST SETTLE — the same order, and the same
    // reason, as inspector-boot on the web. `Inspect.ready()` reads a plain
    // module variable, not a reactive cell, so a constraint that runs before
    // the target is set caches its answer and never re-derives: the Inspector
    // came up with a populated tree and "no subject" in its header, because
    // different constraints happened to run on different sides of the call.
    setInspectionTarget(target, origin);
    inspectorApp = mountCompiled(ov.id, compiled);
    if (inspectorApp === null) { closeInspector(); return; }
    settle(); flushOps(); H.needFrame();
    H.inspectorState && H.inspectorState(true);
    log("inspector: open over " + (slot || "the app"));
    // a view typed into its evaluate line needs the parser, which is the compiler's: fetched once the
    // Inspector is up, as on the web
    loadCompiler(platformBase()).then((ok) => { if (ok) provideEvalParser(globalThis.__declareCompiler.parseProgram); }).catch((e) => log("inspector: " + e.message));
  } finally { inspectorBusy = false; }
}

function closeInspector() {
  setInspectionTarget(null);
  if (inspectorOverlay !== null) {
    clearEmbed(inspectorOverlay.id);
    inspectorOverlay.destroy();
    inspectorOverlay = null;
  }
  inspectorApp = null;
  settle(); flushOps(); H.needFrame();
  H.inspectorState && H.inspectorState(false);
  log("inspector: closed");
}

/** The Inspector's own program. PLATFORM, not one of the apps: it ships inside
 *  the bundle beside the compiler and the library (bundle.sh), so a host with
 *  no Declare tree can still open it — the same self-containment the rest of
 *  the platform now has. Compiled once per process and kept. */
let inspectorCompiled = null;
async function inspectorProgram() {
  if (inspectorCompiled !== null) return inspectorCompiled;
  // The Inspector is PLATFORM, not an application: it ships inside the app at
  // the same relative path the tree uses (bundle.sh), so one URL names it.
  const base = platformBase();
  if (!base) return null;
  const url = new URL("library/platform-apps/inspector/inspector.declare", base).href;
  try {
    const src = await (await fetch(url)).text();
    const dir = url.replace(/[^/]*$/, "");
    const out = await compileSource(url, src, dir, base);
    if (out.program === null) { log("inspector: " + (out.report || "compile failed")); return null; }
    inspectorCompiled = { program: out.program };
    return inspectorCompiled;
  } catch (e) { log("inspector: " + e.message); return null; }
}

/** The host's own entry — what ⌥⌘I and the titlebar control call. */
globalThis.__declareToggleInspector = () => {
  if (currentApp) toggleInspector(currentApp).catch((e) => log("inspector: " + e.message));
};
globalThis.__declareInspectorOpen = () => inspectorOverlay !== null;

// ── AppIsland: a whole program inside a box, natively ───────────────────────
//
// The web host mounts a child app into an island's ELEMENT. Natively there is
// no element — and none is needed: the child's root surface is inserted as a
// CHILD SURFACE of the island's, so it lands in the same layer tree. Paint and
// hit-testing then reach it by the ordinary walk (no second router, no
// coordinate sync) — the embedding is strictly simpler than the web's.

const wiredEmbeds = new Map();
const embedGen = new Map();
const embedUnlinks = new Map();   // surfaceId -> the bridge unlink (islands design)
/** Every app that could publish a live edit → the island surface it lives in
 *  (null for the root app). The web watches the page app AND each embedded
 *  child, because an embedded Viewer's Edit tab publishes liveCard/liveSource on
 *  ITS OWN app; the same is true here. */
const liveApps = new Map();
/** The last (card, source) each app published, so a mount happens once per edit. */
const liveSigs = new Map();
/** Each mounted child app → the island surface it sits in. */
const childIslands = new Map();
/** Each mounted child app → what takes the environment's wiring off it (wireTenant). */
const tenantOffs = new Map();
/** Each mounted child app → what stops its pointer feed (feedPointer). */
const pointerStops = new Map();
const stopPointer = (child) => { pointerStops.get(child)?.(); pointerStops.delete(child); };
// debug handle: the mounted child apps, for `ctl.mjs eval`
globalThis.__children = () => [...liveApps.keys()].filter((a) => childIslands.has(a));

/** What an island hosts: a Declare program (`run:…`, AppIsland) or page content
 *  (DOMIsland). The one place the kind is read from the slot. */
const islandKind = (slot) => (slot.startsWith("run:") ? "program" : "page");

// ── page content: a web view, linked to its island ──────────────────────────
//
// A DOMIsland whose `source` names its content shows it in a web view the host places over
// the island's box (WebIsland.swift), as a browser shows it in the island's element
// (island.ts mountSource): a `.js` or `.mjs` source is a module whose export (after `#`,
// `default` when none) is called with the island's box, as a page mounts its tenants;
// anything else is a page to load. It resolves as an Image's source does, against the
// program's folder. An island with no `source` shows nothing here — on the web its page may
// mount content into it; a window has no page. The island's foreign handle — the same one
// `__declareIsland` is on the web — is linked across: what the island provides and its
// posts go down as messages, the page's expose and post come up through
// `__declareWebMessage`.

/** Surface id → { key, off } for each linked page island. */
const webLinks = new Map();

/** The island's content, from its `source`; null when it names none. */
function webContent(id) {
  const v = islandViewById(id);
  const src = typeof v?.$sourceUrl === "function" ? v.$sourceUrl() : "";
  if (src === "") return null;
  const u = new URL(src, globalThis.__declareBase || "file:///");
  const exp = decodeURIComponent(u.hash.slice(1));
  if (/\.m?js$/.test(u.pathname)) { u.hash = ""; return { kind: "module", url: u.href, export: exp || "default" }; }
  return { kind: "url", url: u.href };
}
/** What a page island's link is keyed by: its slot and its content, so a changed source
 *  links again. */
const webKey = (id, slot) => slot + "\n" + JSON.stringify(webContent(id));

function linkPage(id, slot) {
  const content = webContent(id);
  const h = islandViewById(id)?.$foreignHandle?.();
  if (content === null || !h) return;
  const send = (m) => H.webSend(id, JSON.stringify(m));
  H.webMount(id, JSON.stringify(content));
  const names = h.provides();
  send({ k: "provides", names });
  const offs = names.map((n) => h.watchProvided(n, (v) => send({ k: "provided", name: n, value: v })));
  offs.push(h.onPost((m) => send({ k: "post", topic: m.topic, payload: m.payload })));
  send({ k: "linked" });
  webLinks.set(id, { key: webKey(id, slot), off: () => offs.forEach((f) => { try { f?.(); } catch { /* torn down */ } }) });
}

function unlinkPage(id) {
  const w = webLinks.get(id);
  if (!w) return;
  w.off();
  webLinks.delete(id);
  wiredEmbeds.delete(id);
  H.webMount(id, "");
}

globalThis.__declareWebMessage = (id, json) => {
  const h = islandViewById(id)?.$foreignHandle?.();
  if (!h) return;
  const m = JSON.parse(json);
  if (m.k === "expose") h.expose(m.name, m.value);
  else if (m.k === "post") h.post(m.topic, m.payload);
  settle();
  flushOps();
};

function wireEmbeds() {
  const pend = embedsPending();
  for (const [id, w] of webLinks) if (!pend.some((p) => p.id === id && webKey(p.id, p.slot) === w.key)) unlinkPage(id);
  if (pend.length === 0) return;
  for (const { id, slot } of pend) {
    const key = islandKind(slot) === "page" ? webKey(id, slot) : slot;
    const prev = wiredEmbeds.get(id);
    if (prev === key) continue;
    wiredEmbeds.set(id, key);
    if (slot && islandKind(slot) === "page") { linkPage(id, slot); continue; }
    if (!slot || !slot.startsWith("run:")) continue;
    const name = slot.slice(4);
    if (!name || name.startsWith("__")) continue;      // live-edit channels: not on this path yet
    log("island mount: " + name);
    mountChild(id, name).catch((e) => log("island " + name + ": " + e.message));
  }
}

// ── the live-edit channel ───────────────────────────────────────────────────
//
// A `run:__`-named slot is NOT a fetchable file: it is a channel an editing
// surface publishes into. The Viewer's Edit tab sets `liveCard = "__raw__"` and
// `liveSource` to the text in its editor, and the island named `run:__raw__`
// shows that source COMPILED AND RUNNING. Without this the workbench's lower
// pane was simply empty natively, where the DOM ran a whole nested desktop.
//
// The web does this from an rAF loop in host-client.js (`watchLive`); this is the
// same contract, scoped the same way — the island must belong to the app that
// published, so two hosted viewers never cross wires.

/** Is `s` inside the subtree rooted at `root`? */
function within(s, root) {
  for (let c = s; c; c = c.parent) if (c === root) return true;
  return false;
}

/** The island surface for a live card, scoped to the publishing app. */
function liveIsland(card, scopeBox, appRoot) {
  for (const { id, slot } of embedsPending()) {
    if (!slot.startsWith("run:" + card)) continue;
    const s = surfaceById(id);
    if (!s) continue;
    // scoped: inside the publishing app's own surface tree
    if (scopeBox !== null && !within(s, scopeBox)) continue;
    if (scopeBox === null && appRoot && !within(s, appRoot)) continue;
    return id;
  }
  return -1;
}

function watchLive(app, scopeBox) {
  const card = typeof app.liveCard === "string" ? app.liveCard : "";
  if (card === "") return;                       // nothing published yet
  const body = typeof app.liveSource === "string" ? app.liveSource : "";
  const sig = card + "\0" + body;
  if (liveSigs.get(app) === sig) return;
  const id = liveIsland(card, scopeBox, surfaceOf(app));
  // The island may not be mounted yet — the edit pane slots its island only in
  // edit mode, and the channel can publish first. Don't burn the signature.
  if (id < 0) return;
  liveSigs.set(app, sig);
  compileLive(body).then((r) => {
    if (r && r.program) { app.liveReport = ""; mountCompiled(id, r, r.origin || undefined); }
    else if (r && r.report != null) app.liveReport = String(r.report);
    else liveSigs.delete(app);                   // compiler not warm — retry
  }).catch(() => liveSigs.delete(app));
}

/** Compile a SOURCE STRING (not a URL) — the editing surface's channel.
 *
 *  This used to `POST /compile?main=…` to the dev server, for one real reason:
 *  `?main=` is what tells the compiler where the program lives, and without it
 *  the in-context path reported ten `unknown component` errors for a file that
 *  compiles clean. That reason is gone — `originDir` says the same thing, and
 *  `ensureLibrary`/the worker's own `setDefaultLibrary` supply the auto-include
 *  manifest a bare tag needs — so a live edit now compiles exactly where boot
 *  does, and a `.declare` opened from disk (no server, no origin at all) gets a
 *  working Edit tab for the first time.
 *
 *  NOT CACHED, and deliberately: the whole point of the buffer is that it is
 *  different from what is on disk on every keystroke, so every compile is a
 *  miss. It still runs on the compile thread, which is what keeps typing smooth
 *  in the editor above it. */
async function compileLive(src) {
  const main = globalThis.__declareMain || "";
  const distro = platformBase();
  // the edited text's includes resolve against the FILE being edited: under View Source the
  // window's program is the Viewer, which names that file as its `subject`
  // (…/viewer.declare?docs=&subject=file:///…/apps/docs/docs.declare)
  let origin = main;
  try { const subject = new URL(main).searchParams.get("subject"); if (subject) origin = subject; } catch { /* not a URL */ }
  const dir = origin.replace(/[?#].*$/, "").replace(/[^/]*$/, "");
  try {
    // "" as the cache key: nothing to cache against, and the host skips the
    // cache entirely for an empty url.
    const out = await compileSource("", src, dir, distro);
    // the edited file's URL goes with the program: its relative data and assets resolve
    // against it, as they do when that file runs on its own
    return out.program !== null ? { program: out.program, origin: origin.replace(/[?#].*$/, "") }
                                : { report: out.report || "compile failed" };
  } catch (e) {
    return { report: e && e.message ? e.message : String(e) };
  }
}

function liveTick() {
  for (const [app, box] of liveApps) watchLive(app, box);
}

async function mountChild(surfaceId, name) {
  const box = surfaceById(surfaceId);
  if (!box) return;
  // `program` is a path in the folder of the app that names it: the window's program for its
  // own islands, the tenant for an island inside a tenant — the runtime's one rule (islands.ts
  // tenantBaseOf), which also places a library path in this app's library. (Without the
  // island's view, the window's program's folder: what this did for every island before.)
  const bare = name.endsWith(".declare") ? name.slice(0, -".declare".length) : name;
  const islView = islandViewById(surfaceId);
  const url = (islView ? tenantBase(islView, bare) : null)
    ?? new URL(bare + ".declare", new URL(".", globalThis.__declareBase || "")).href;
  const { program } = await resolveProgram(url);
  mountCompiled(surfaceId, { program }, url);
  log("island: " + name + " mounted");
}

/** Put an already-compiled program into an island. Shared by the URL path and
 *  the live-edit channel, which differ only in where the source came from.
 *  `assetUrl` is the child's own program URL — the base its relative assets
 *  resolve against (host-client's childAssetBase rule); the live-edit channel
 *  passes the URL of the file being edited. */
function mountCompiled(surfaceId, compiled, assetUrl) {
  const box = surfaceById(surfaceId);
  if (!box) return null;
  // One island, one tenant: evict whatever is mounted before mounting again,
  // and stamp this mount so the previous tenant's size-follow loop retires.
  const gen = (embedGen.get(surfaceId) || 0) + 1;
  embedGen.set(surfaceId, gen);
  // the previous tenant's bridge dies with it
  const priorUnlink = embedUnlinks.get(surfaceId);
  if (priorUnlink) { embedUnlinks.delete(surfaceId); try { priorUnlink(); } catch {} }
  const islView = islandViewById(surfaceId);
  if (islView && islView.__childApp) stopPointer(islView.__childApp);
  clearEmbed(surfaceId);
  kernelReadySync();
  const linkable = islView && typeof islView.post === "function";
  const child = buildProgram(compiled.program, { provides: linkable ? islandProvisions(islView) : undefined,
    // every relative path it writes — a picture, a face, its data — resolves in its own
    // program's folder, from its first fetch (which can start while it is built): a calendar
    // in a desktop window fetches its events.json, not the desktop's
    // (no island: the Inspector, over the whole window)
    size: islView ? { width: islView.width, height: islView.height } : { width: globalThis.innerWidth, height: globalThis.innerHeight }, assetBase: assetUrl || null });
  // THE ISLAND BOUNDARY (islands.md) — the native runner is a full peer of the
  // web hosts: what the island `provides` goes down, what the tenant
  // `exposes` comes up, and the post/onPost verbs. Built WITH what the island
  // provides (its first evaluation sees it) and linked before its first settle. A
  // link failure leaves the tenant mounted, unlinked, and said loudly — same
  // rule as host-client's renderChild.
  if (linkable) {
    // the box is the tenant's viewport: its scroll is where a page app scrolls
    const boxScroll = { scrollY: () => box.scrollOffset || 0, scrollTo: (y) => { box.scrollToY?.(y); return box.scrollOffset || 0; } };
    void boxScroll;   // (the engine's link keeps the tenant's own scroll places; the box's is the embed's)
    try { embedUnlinks.set(surfaceId, linkIslandTenant(islView, child)); }
    catch (e) { log("island link: " + e.message); }
  }
  attach(child);
  // The child's openURL()/openWindow(): its island first — an island that
  // declares onNavigate decides what a link inside it means (a desktop opens
  // a window) — else this window, as the window's own program's links do
  // (navTick: resolved against the program — the child's own, as its assets are).
  {
    const base = assetUrl || globalThis.__declareMain || globalThis.__declareBase || "";
    const resolve = (u) => new URL(u, base).href;
    provideHostServices(child, islandNavigation(islView ?? null, resolve, {
      navigate: (u) => H.navigate(resolve(u), false),
      openWindow: (u) => H.navigate(resolve(u), true),
    }));
  }
  // The child's RELATIVE assets live in its own program's directory, never the
  // host's (host-client's childAssetBase). Without this, birds-in-a-desktop-
  // window resolved every plate against the DESKTOP's directory — all 404.
  mountEmbed(surfaceId, surfaceOf(child));
  // The pointer, in the island's frame: the runtime's, as the canvas renderer's (feedPointer).
  if (islView) pointerStops.set(child, feedPointer(child, islView));
  child.hostWidth = box.width;
  child.hostHeight = box.height;
  // The ISLAND is a viewport — the DOM's renderChild sets `overflow: auto` on
  // the island element UNCONDITIONALLY, so any tenant taller than its box pans
  // inside the island: a size floor holding the root large, or a page app
  // whose content outruns the box (birds). The scroll RANGE is the tenant
  // root's realized height — an embedded root GROWS to its page extent along
  // its declared scroll axis (mac-backend realizeSize, the DOM's
  // applyRootSize) — and clamps to zero when the tenant fits, exactly `auto`'s
  // behavior. The old gate here (only on a declared minWidth/minHeight floor)
  // left content-tall tenants unscrollable.
  if (box.setScroll) {
    box.setScroll(true, (y) => { /* island pan — no model attribute to mirror */ });
  }
  // The OS colour scheme, as `mountApp`'s wireColorScheme gives the root app. A
  // child is ATTACHED, not mounted, so nothing wires it — and the live-edit
  // pane's nested desktop came up LIGHT against the DOM's dark. (Distinct from
  // a host's own appearance, which it PROVIDES to the child as a value.)
  tenantOffs.set(child, wireTenant(child));
  liveApps.set(child, box);          // a child can itself publish live edits
  childIslands.set(child, surfaceId);
  // The sanctioned handle (guide 18): with no element anywhere, `__childApp`
  // rides the island VIEW — the canvas convention, kept native.
  if (islView) islView.__childApp = child;
  // Keep the tenant sized to its box (the box is a constraint target that can
  // change with the window; the child re-derives from hostWidth/Height). An
  // observer, not a rAF loop, for the same reason as startPumps: the box only
  // moves under a resize, the appearance only flips under __declareEnvChanged,
  // and both already produce the frame this rides on.
  globalThis.__declareObserveFrames(() => {
    if (embedGen.get(surfaceId) !== gen) {
      liveApps.delete(child); childIslands.delete(child); stopPointer(child);
      if (islView && islView.__childApp === child) islView.__childApp = null;
      letGo(child);
      return false;                                  // a newer tenant owns this island
    }
    if (surfaceById(surfaceId) !== box) {
      liveApps.delete(child); childIslands.delete(child); stopPointer(child);
      if (islView && islView.__childApp === child) islView.__childApp = null;
      letGo(child);
      const un = embedUnlinks.get(surfaceId);
      if (un) { embedUnlinks.delete(surfaceId); try { un(); } catch {} }   // the island surface is gone — the bridge with it
      return false;
    }
    if (child.hostWidth !== box.width || child.hostHeight !== box.height) {
      child.hostWidth = box.width; child.hostHeight = box.height;
    }
    const dark = H.appearance() === "dark";
    if (child.systemDark !== dark) child.systemDark = dark;      // keep live, as the root app is

    // Reflect the tenant's name up to the island, so a hosting window can title
    // itself by what it shows (the viewer names its window by the open file).
    publishChildName(surfaceId, typeof child.appName === "string" ? child.appName : "");
  });
  settle();
  flushOps();
  return child;
}

/** A tenant whose island has closed, or shows another program now: discarded, with all it holds — after
 *  the frame that found it so. */
function letGo(child) {
  tenantOffs.get(child)?.(); tenantOffs.delete(child);
  queueMicrotask(() => { try { child.discard(); settle(); flushOps(); } catch (e) { H.log("error", "discarding an island's program: " + ((e && e.message) || e)); } });
}

// ── assistive technology ────────────────────────────────────────────────────
// The host asks at its first accessibility query, and passes on what is asked of an element
// (Accessibility.swift ↔ engine/mac-semantics.ts).
globalThis.__declareSemantics = () => startSemantics(
  { semantics: (json) => H.semantics(json), announce: (text, now) => H.announce(text, now) },
  () => currentApp === null || currentAccessible === false ? null
    : { app: currentApp, tenants: [...childIslands].filter(([a]) => liveApps.has(a)).map(([a, surface]) => ({ app: a, surface })) });
globalThis.__declareSemanticRequest = (id, action, arg) => { const did = semanticRequest(id, action, arg ?? ""); flushOps(); return did; };

// ── host → JS entry points ──────────────────────────────────────────────────

globalThis.__declareBoot = (url) => {
  // A LOAD IS STARTING. The host publishes load failures where an automated
  // caller can see them without asking (Control.swift's sidecar), and the
  // verdict has to be retired when a new attempt begins. Announced HERE rather
  // than in the Swift that happens to call this, because a rig navigates by
  // evaluating `__declareBoot` directly and would otherwise leave a stale
  // failure standing over a program that loaded perfectly well.
  H.loadStarting?.(String(url));
  return macBoot(url).catch((e) => {
  // MESSAGE FIRST, then the stack. A compile failure throws with the compiler's
  // whole rendered report as its message — naming the file, line and fix — and
  // logging `e.stack` alone threw that away, leaving a bundle offset
  // ("fromClient@…declare-mac.js:18168:37") as the entire diagnosis.
  H.log("error", "boot failed: " + ((e && e.message) || e) + (e && e.stack ? "\n  at " + e.stack : ""));
  H.bootFailed(String(e && e.message || e));
  });
};
// the host's frame is done: what it changed goes now (macFrameEnd)
globalThis.__declareFrameEnd = () => macFrameEnd();
// The wheel a CLAIMANT hears (gestures.md's desktop contract): the host's own
// walk found an onWheel view nearest under the point and delivers the stream
// here — `pinch` true for a trackpad magnify or ctrl+wheel. Scrolling itself
// is the host's process now (scrolling.md): it moves the layers and reports
// what it moved as FACTS, once per frame, after the frame that showed them.
globalThis.__declareWheel = (x, y, dx, dy, pinch) => {
  if (currentApp !== null) dropScrollPlaces(currentApp);   // the user's hand outranks a held landing
  macWheel(x, y, dx || 0, dy || 0, !!pinch);
};
globalThis.__declareScrollFacts = (batch) => { macScrollFacts(batch); settle(); flushOps(); };
globalThis.__declareTraceHit = (x, y) => macTraceHit(x, y);
globalThis.__declareRichHeight = (id, h) => { macRichHeight(id, h); settle(); flushOps(); };
globalThis.__declareRichLink = (id, href) => { macRichLink(id, href); settle(); flushOps(); };
globalThis.__declareEditInput = (id, v, checked) => { macEditInput(id, v, checked === true); settle(); flushOps(); };
globalThis.__declareEditAdmit = (id, t) => macEditAdmit(id, t);
globalThis.__declareEditFocus = (id, f) => { macEditFocus(id, f); settle(); flushOps(); };
globalThis.__declareEditEnter = (id) => { macEditEnter(id); settle(); flushOps(); };
globalThis.__declareEditSelect = (id, s, e) => { macEditSelect(id, s, e); settle(); flushOps(); };
globalThis.__declareSettle = () => { settle(); flushOps(); };

// ── benchmarks ──────────────────────────────────────────────────────────────
// The engine bench is shared code (bench-core.js); these measure the pipeline
// that is actually ours: a settle over the live app, the op buffer it produces,
// and the JSON round trip that crosses to Swift.
globalThis.__declareBench = () => {
  const app = currentApp;
  const out = { ops: 0, settleMs: 0, serializeMs: 0, settles: 0 };
  if (!app) return JSON.stringify(out);
  const t = () => H.now();

  // A settle that genuinely re-derives: nudge the app's own size, which every
  // responsive constraint in the tree depends on.
  const w = app.hostWidth, h = app.hostHeight;
  const N = 60;
  let settleTotal = 0, opTotal = 0, serTotal = 0;
  for (let i = 0; i < N; i++) {
    app.hostWidth = w + (i % 2 ? 1 : -1);
    const a = t(); settle(); settleTotal += t() - a;
    // measure the buffer this settle produced without disturbing delivery
    const b = t(); const json = peekOps(); serTotal += t() - b;
    opTotal += countOps();
    flushOps();
  }
  app.hostWidth = w; app.hostHeight = h; settle(); flushOps();
  out.settles = N;
  out.settleMs = +(settleTotal / N).toFixed(3);
  out.serializeMs = +(serTotal / N).toFixed(3);
  out.ops = Math.round(opTotal / N);
  return JSON.stringify(out);
};
/** Reset every SINGLETON service to a fresh state — the native equivalent of
 *  loading a new page.
 *
 *  `__declareBoot` rebuilds the whole tree, so per-program state goes with it.
 *  What survives is the module-level services — Focus holds the focused view
 *  and its root, Keys holds the held-set — because the host is one long-lived
 *  process where a browser would have been a new document. That carryover is
 *  why parity.mjs relaunches by default, and why the conformance suite's first
 *  keyboard run was not reproducible: successive runs inherited whichever field
 *  the previous program had left focused.
 *
 *  Resetting is cheaper than relaunching and, unlike a relaunch, is scriptable
 *  from a test between two programs. Call it BEFORE booting the next program:
 *  `Focus.setRoot` re-establishes the root on the way back up.
 */
/** Diagnostic: counters at EVERY stage of the key path, reset per boot.
 *  Counts, not booleans — the bugs chased here are accumulations — and per
 *  stage, because "where focus landed" proved un-inferable: the same end state
 *  can mean one advance from the wrong start or two from the right one.
 *    rawKeydowns   window keydown events seen (the shim's dispatch)
 *    deliveries    Keys' onKeyDown fan-out (what deliverKeys hears)
 *    nextCalls     Focus.next() invocations (the advance itself)
 *  One Tab must read 1/1/1. Any stage reading 2 names the doubling layer. */
const diag = { rawKeydowns: 0, deliveries: 0, nextCalls: 0 };
globalThis.__declareDiag = () => ({
  ...diag,
  focused: Focus.getFocus()?.constructor?.name ?? null,
});
globalThis.__declareDiagReset = () => { diag.rawKeydowns = 0; diag.deliveries = 0; diag.nextCalls = 0; return "ok"; };
let diagWired = false;
function wireDiag() {
  if (diagWired) return;
  diagWired = true;
  window.addEventListener("keydown", () => { diag.rawKeydowns++; });
  Keys.onKeyDown(() => { diag.deliveries++; });
  const origNext = Focus.next.bind(Focus);
  Focus.next = () => { diag.nextCalls++; origNext(); };
}

globalThis.__declareReset = () => {
  Focus.reset();
  Keys.clearHeld();
  return "ok";
};

globalThis.__declareEnvChanged = () => {
  globalThis.__declareAppearanceChanged?.();
  if (currentApp) { currentApp.systemDark = H.appearance() === "dark"; settle(); flushOps(); }
};
