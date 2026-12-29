// browser/boot-uniform.js — UNIFORM browser-compile boot for a dumb static host
// (GitHub Pages). The deployed `.declare` SOURCE is the single source of truth:
// there is no committed precompiled artifact. This is the browser counterpart
// closure.ts calls "deferred" — it does what the OL5 static-deploy client does
// (compiler/src/browser.ts + cache-browser.ts): compile once, cache the compiled
// program in the browser, and on every later load REUSE the cache unless a
// dependency changed.
//
//   PREWARM    (optional, curated): a COMMITTED precompiled artifact shipped in
//              the tree (bundles/cache/, tools/internal/prewarm.mjs). Tried FIRST; if it
//              validates against the deployed source (content-hash re-probe,
//              prewarm-cache.js) it renders with NO compiler and NO recompile.
//              Additive — never required, never trusted; a stale/absent artifact
//              falls through to the tiers below.
//   FAST PATH  (cache hit + closure still fresh): render the cached compiled
//              program immediately — NO compiler download, NO recompile, one
//              cheap conditional HEAD to revalidate. As fast as the old
//              precompiled-artifact path.
//   SLOW PATH  (no cache, or the source changed): fetch source (+ the auto-
//              include library), compile IN-BROWSER, render, and write the
//              compiled program + its dependency CLOSURE back to the cache.
//
// Two independent freshness gates, exactly mirroring OL5:
//   • PLATFORM — BUILD_ID (bundles/version.json), the content hash the commit hook
//     (tools/internal/stamp-version.mjs) stamps over the runtime + compiler bundle +
//     web client. It NAMES the cache bucket AND salts the key, so a runtime/compiler
//     change drops every cached compile at once (old buckets pruned on boot). The
//     runtime/compiler BUNDLE is gated ONLY here — never in a per-app closure — just
//     as OL5 keeps the LFC out of the closure: it is a load-time artifact, not a
//     compiled-in source dep.
//   • APP SOURCE — the compile's dependency CLOSURE: the main source AND every file
//     it read (its includes and the auto-included component SOURCES it resolved —
//     the referenced set only), each an ETag / Last-Modified / FNV-1a-hash validator
//     (closure.ts). isUpToDate() re-probes it; an edit to the app OR to a component
//     it uses busts just that program's cache, no re-stamp needed. A component is
//     compile-time source, so it lives here — the same gate on both hosts.
//
// Relative imports resolve against THIS module's URL (…/browser/) → subpath-portable.
import "../runtime/dist/engine/all-classes.js";   // (a page given any program: every built-in class)
import { bootPage, perfStage, perfDone, errorPanel } from "./boot-page.js";
import { prewarmIsland } from "./prewarm-island.js";
// The embedder's notification half (guide ch. 18): `observe(read, cb)` from the
// SAME runtime instance the booted apps run on — a page that imported a second
// runtime copy would register its constraints in a graph the apps never notify.
export { observe } from "../runtime/dist/reactive.js";
// what the running program could read from RuntimeMetrics.report(), for the page's own script
export { pageReport as runtimeMetrics } from "../runtime/dist/runtime-metrics-core.js";
// the Viewer's page (boot-source.js) boots on this same bundle, which a visitor who came from
// any page of the site already holds, in place of the runtime's two hundred modules
export { viewSource as $viewSource } from "./view-source.js";
import { registerServiceWorker } from "./register-sw.js";
import { invalidFlagValues } from "../runtime/dist/flags.js";
import { loadCompiler, ensureLibrary } from "./compiler-client.js";
import { loadBuild, relativize } from "./prewarm-cache.js";
import { prewarmedEntry } from "./prewarm-manifest.js";
import { isEntryPage, launchTarget } from "./serve-core.js";
import { fnv1a, isUpToDate, lookupKey } from "../compiler/dist/closure.js";
import { hydrateProgram } from "../runtime/dist/hydrate.js";
import { externalValue } from "../runtime/dist/external-value.js";

const ROOT = new URL("../", import.meta.url);

// Platform version the commit hook stamps. Absent (un-stamped dev tree) → "dev":
// the closure check alone still gates freshness. Salts the key + names the bucket.
async function platformBuild() {
  // The page ALREADY carries the build id: every host shell loads this bundle
  // as `declare-boot.js?v=BUILD_ID` — the cache-buster the SW sets on its
  // synthesized pages (service-worker.js hostPageResponse) and stamp-version
  // writes into index.html. Reading it off our own module URL is free.
  //
  // The fetch below is the fallback, and it is not cheap: `no-cache` forces a
  // network revalidation on EVERY boot, warm or cold, and it is SERIAL in front
  // of the prewarm lookup — the key can't be computed until the build is known.
  // On a host with ~200ms TTFB that is a round trip before anything can paint.
  //
  // Getting it wrong cannot ship a wrong program: the build id is a cache
  // NAMESPACE, never a correctness gate. The prewarm key is content-addressed
  // (prewarmKey = main + kind + props, no build) and the artifact is validated
  // by content hash besides, so prewarm is unaffected by a stale stamp. What a
  // stale one costs is CacheStorage reuse — reads and writes land in
  // `declare-compiled-<wrong>`, and pruneBuckets drops the real bucket, so the
  // next boot recompiles once. Slower, never wrong. (Verified: a deliberately
  // bogus `?v` still renders the calendar from prewarm.)
  const stamped = new URL(import.meta.url).searchParams.get("v");
  if (stamped) return stamped;
  try {
    const r = await fetch(new URL("bundles/version.json", ROOT), { cache: "no-cache" });
    if (r.ok) return (await r.json()).build || "dev";
  } catch {}
  return "dev";
}

// ── validators (closure.ts model, OL5 cache-browser.ts::validatorFromResponse) ──
// Prefer the strong HTTP validators; always carry the FNV-1a content hash as the
// universal floor. Size is deliberately omitted — it is the compressed length on a
// gzip host and would fight the decoded-body hash (the ETag-authoritative rule in
// validatorsEqual exists for exactly this).
function validatorFromResponse(res, text) {
  const v = { hash: fnv1a(text) };
  const etag = res.headers.get("etag");
  const lm = res.headers.get("last-modified");
  if (etag) v.etag = etag;
  if (lm) v.lastModified = lm;
  return v;
}

/** A closure entry's id back to a FETCHABLE url. The closure speaks two
 *  namespaces and they resolve against different bases — the reason a cached
 *  compile could never validate. Fetching every id as DOCUMENT-relative 404s
 *  the library entries, so `probe` reported them missing, every entry failed
 *  `isUpToDate`, and the fast path recompiled forever while writing a cache it
 *  would never accept.
 *
 *  ONE RULE now, because closure ids are deploy-relative on both producers —
 *  the browser compile (compiler-client passes the program's deploy-relative
 *  `originDir`) and `tools/internal/prewarm.mjs` (`path.relative(ROOT, id)`).
 *  Before 2026-08-13 the browser keyed an app's own includes relative to the
 *  PROGRAM and only library ids to the distro, so this needed a prefix test to
 *  tell them apart — and `library/simplelayout.declare` under a program at
 *  `/apps/weather/` had to be talked out of meaning `/apps/weather/library/…`.
 *  The main entry is still an absolute URL (boot passes `mainId`), which needs
 *  no resolving at all. */
function closureUrl(id) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(id)) return id;                 // already absolute
  return new URL(id, ROOT).href;
}

/** Re-probe one dependency, ANSWERING IN THE CURRENCY THE STORED VALIDATOR
 *  SPEAKS. A cheap HEAD reads ETag/Last-Modified with no body, and that is
 *  enough only when the stored validator carries one of them too: freshness is
 *  proven by a SHARED field, and `validatorsEqual` treats "no comparable field"
 *  as stale rather than guess. Only the main entry is recorded from an HTTP
 *  response (boot's `validatorFromResponse`); every include and library
 *  component is recorded as a content hash by the compiler, which no headers-
 *  only probe can ever match — so for those we must GET and re-hash. Skipping
 *  that is why a cached compile could never validate: the cache was written on
 *  every load and refused on every load. */
async function probe(url, stored) {
  const canHead = stored !== undefined
    && (stored.etag !== undefined || stored.lastModified !== undefined);
  try {
    if (canHead) {
      const head = await fetch(url, { method: "HEAD", cache: "no-cache" });
      if (!head.ok) return { missing: true };
      const etag = head.headers.get("etag"), lm = head.headers.get("last-modified");
      if (etag || lm) return { ...(etag ? { etag } : {}), ...(lm ? { lastModified: lm } : {}) };
    }
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) return { missing: true };
    const text = await res.text();
    const etag = res.headers.get("etag"), lm = res.headers.get("last-modified");
    // carry every field this response can answer with — the hash is the floor
    // that a hash-only stored validator needs, the headers are free alongside
    return { hash: fnv1a(text), ...(etag ? { etag } : {}), ...(lm ? { lastModified: lm } : {}) };
  } catch { return { missing: true }; }
}

async function closureFresh(closure) {
  if (!closure || !Array.isArray(closure.entries)) return false;
  const current = {};
  await Promise.all(closure.entries.map(async (e) => {
    current[e.id] = await probe(closureUrl(e.id), e.v);
  }));
  return isUpToDate(closure, closure.props, (e) => current[e.id] ?? { missing: true });
}

// ── compiled-output cache (CacheStorage, OL5 cache-browser.ts::CacheStorageKv) ──
const bucketName = (build) => "declare-compiled-" + build;
const cacheKeyUrl = (key) => location.origin + "/__declare-compiled__/" + key;   // synthetic key, never fetched

async function readCache(build, key) {
  try {
    const hit = await (await caches.open(bucketName(build))).match(cacheKeyUrl(key));
    return hit ? await hit.json() : null;                         // { program, source, closure }
  } catch { return null; }
}
async function writeCache(build, key, value) {
  try {
    await (await caches.open(bucketName(build))).put(cacheKeyUrl(key),
      new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } }));
  } catch {}
}
async function pruneBuckets(build) {
  try {
    const keep = bucketName(build);
    for (const n of await caches.keys()) if (n.startsWith("declare-compiled-") && n !== keep) await caches.delete(n);
  } catch {}
}

/** `?clear` — drop EVERY Declare cache in this browser, then run.
 *
 *  Honored on an ENTRY PAGE only: `/`, or any `…/index.html`. This is a GLOBAL verb,
 *  and every program address in Declare names one program — so a flag on
 *  `calendar.declare` could not honestly mean "and every other program too." An entry
 *  page is the one address in the system that is about the HOST rather than about a
 *  program, which makes it the only honest place to put one. (Clearing a single
 *  program was tried and removed: it is not worth a URL surface.)
 *
 *  Why it exists at all. Every cache here is keyed to a platform identity and drops
 *  itself when that identity moves — the browser's buckets on BUILD_ID, the dev
 *  server's on its toolchain fingerprint — and every read re-checks the stored
 *  closure, so an ordinary stale entry is found and recompiled with nobody asking.
 *  What none of that covers is a closure that is INCOMPLETE: a compile that read a
 *  file the tracker did not record stays "fresh" forever against an edit to that
 *  file, the platform identity has not moved, and on a deployed host the only
 *  recovery was DevTools → Application → Clear storage.
 *
 *  It does NOT touch a committed BUILD (bundles/cache): a deployment artifact, not a
 *  cache. Nothing about it goes stale behind your back, and dropping it would only
 *  mean fetching the compiler to rebuild what was already correct. */

async function clearAllCaches() {
  let dropped = 0;
  try {
    for (const n of await caches.keys()) {
      if (n.startsWith("declare-compiled-") || n.startsWith("declare-assets-")) {
        await caches.delete(n);
        dropped++;
      }
    }
  } catch {}
  console.log(`[Declare] ?clear — dropped ${dropped} cache bucket(s); this load recompiles`);
}

// ── The LAUNCHER entry URL (`index.html?apps/calendar`) ──────────────────────
// One shareable URL that works COLD on a static host: a bare-path query on an
// entry page names a target program; the page installs the service worker
// FIRST, then navigates — so the `.declare` (or directory-program) URL arrives
// with the SW already in control and becomes a run page instead of raw source.
// The same URL is consistent under the dev server: the server marks its HTML
// (`__declareServer`), no SW is wanted, and the launcher redirects immediately
// (the server answers the target directly). Gated on cfg.launcher so ordinary
// run pages never reinterpret their own query params (?render, ?viewer…).

// The grammar itself lives in serve-core.js (launchTarget), pure and therefore
// testable without a browser — test/serve-parity.test.mjs pins it.


/** Install the SW (static host), then hand the navigation over. Under the dev
 *  server (marker) or with no SW support, redirect at once — the server serves
 *  the target directly. `ready` never rejects, so a bounded race keeps a
 *  broken registration (private mode, plain-http LAN) from hanging the launch:
 *  on timeout we navigate anyway — no worse than today's cold link. */
async function launchTo(url) {
  document.title = "Declare · launching…";
  if (!window.__declareServer && "serviceWorker" in navigator) {
    registerServiceWorker();
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  }
  location.replace(url.href);
}

// Compile ON THE SERVER, via POST /compile. The dev server stamps
// window.__declareServer on every page it emits (browser/register-sw.js); when it
// is set, the Node compiler is right there — already demand-driven over the
// component library and closure-tracking (compiler/src/include-node.ts) — so the
// browser hands it the source and gets back the compiled program without ever
// downloading the ~1 MB compiler bundle or preloading the library. A static host
// has no server, so it keeps the in-browser compile path. This is the ONE point
// where .declare handling deliberately differs between the two hosts: same request
// surface, only WHERE the compile runs. `?main=` names the program so the server
// resolves its `include`s and bare-tag library files against the right directory.
// The returned shape ({ program, report }) is the PROGRAM form the in-browser
// compileProgram yields too, so callers are agnostic to which path produced it.
async function serverCompile(mainUrl, source) {
  const r = await fetch("/compile?main=" + encodeURIComponent(mainUrl.pathname),
    { method: "POST", body: source, headers: { "content-type": "text/plain" } });
  return r.json();
}

/**
 * @param cfg {{
 *   main: string,                  // page's .declare, relative to the page (e.g. "./calendar.declare")
 *   backend?: "DomBackend"|"CanvasBackend"|"GpuBackend",
 *   pageWeight?: number, sourceLines?: number,
 *   launcher?: boolean,            // entry page: a bare-path query launches that program (see launchTarget)
 *   program?: { program: object, deps?: any, source?: string },
 *                                  // the program ALREADY IN HAND — a site module (tools/declarec.mjs, the
 *                                  // production build of a prewarmed page) carries its own parsed, checked
 *                                  // program, so the boot makes neither of its two requests: no build to
 *                                  // load, no source to resolve. Everything after that point is this same
 *                                  // boot, unchanged. `source` (the raw text) is absent for a site module:
 *                                  // the page's own source is read by the Viewer (its own page, boot-source),
 *                                  // never by a run page.
 * }}
 */
// The cfg of the boot in progress — so `showError` can boot the error page
// through this same entry with the same hosting settings (backend, location…).
let currentCfg = null;

export default async function boot(cfg) {
  currentCfg = cfg;
  if (cfg.launcher) {
    const target = launchTarget(location.href);
    if (target !== null) { await launchTo(target); return; }
  }
  registerServiceWorker();

  const mainUrl = new URL(cfg.main, location.href);
  const mainId = mainUrl.href;
  // a flag given a value it does not take (`?render=cavas`) is a mistake to show, not to run past
  // on the default — the page would look right and be the wrong renderer
  const badFlags = showingErrorPage ? null : invalidFlagValues(location.search);
  if (badFlags !== null) return failed(badFlags, mainUrl.href);
  // The renderer the REQUEST names (`?render=`), if it names one; otherwise the
  // program's own default decides (its `defaultFlags [ render = … ]`, below) — known only once the
  // program is in hand, so a request that names none compiles and caches as such.
  const props = cfg.backend === undefined ? {} : { render: { CanvasBackend: "canvas", GpuBackend: "gpu" }[cfg.backend] ?? "dom" };
  const sVersion = perfStage("version");
  const build = await platformBuild();
  sVersion.end();
  if (isEntryPage(location.pathname) && new URLSearchParams(location.search).has("clear")) await clearAllCaches();
  pruneBuckets(build);
  const key = lookupKey(mainId, props, build);

  // The program OBJECT — parsed, checked, its dependencies applied — is the
  // one currency every path below yields: an artifact's, a cached compile's,
  // the server's, the in-browser worker's (compiler/src/program-build.ts).
  // The boot never parses; the page instantiates (host-client buildApp).
  let programObj = null, pageSource = null, path = "slow", toCache = null, stamp = null;

  // LOAD A BUILD — the first of the two requests this boot can make, and a
  // different question from the one below it (docs/system-design/hosting.md).
  // The manifest says whether this program ships precompiled, from a list bundled
  // into this very file — so the answer costs NO request, and a program that is
  // not on the list never asks. If it is on the list, the artifact is fetched and
  // rendered: no compiler download, no recompile, and no validation round trips.
  //
  // NOT on the dev server. There the source on disk is the truth and an edit must
  // show on the next reload, so the dev loop always resolves the source (below) —
  // the one place the two hosts genuinely differ, and they differ in WHICH REQUEST
  // IS MADE, not in what either request means.
  const relMain = relativize(mainUrl, ROOT);
  const built = window.__declareServer ? null : prewarmedEntry(relMain, cfg.backend === undefined ? undefined : props);
  if (built !== null) {
    const sPrewarm = perfStage("prewarm");
    const warm = await loadBuild({ root: ROOT, relMain, kind: "run", props: built.props ?? {}, fetchImpl: fetch });
    sPrewarm.end();
    if (warm && warm.programJson) {
      programObj = hydrateProgram(warm.programJson);
      path = "prewarm";
    }
  }

  // FAST PATH — a cached in-browser compile whose closure still validates.
  if (programObj === null) {
    const sCache = perfStage("cache-read");
    const cached = await readCache(build, key);
    sCache.end();
    if (cached) {
      const sClosure = perfStage("closure-check");
      const fresh = await closureFresh(cached.closure);
      sClosure.end();
      if (fresh && cached.programJson) {
        programObj = hydrateProgram(cached.programJson);           // deps already applied; hydrate restores the compaction
        pageSource = cached.source;
        path = "fast";
      }
    }
  }

  // SLOW PATH — nothing precompiled to render, so compile now. TWO hosts:
  //   • dev server (window.__declareServer): POST the source to /compile and let
  //     the SERVER compile it — no compiler download, no library preload. The
  //     server recompiles on every reload (localhost round trip is sub-100ms and
  //     always fresh), so no client cache is written; the dev loop wants exactly
  //     that. This is where the two hosts diverge (serverCompile, above).
  //   • static host: compile IN-BROWSER in a module worker (off the main thread;
  //     identical output by construction), inline otherwise, and cache the result
  //     + its closure for the fast path. The auto-include library is registered as
  //     the compiler's default (ensureLibrary) so bare tags resolve with no
  //     per-call ceremony. compileTracked records the REAL closure (the main source
  //     plus every include AND every component SOURCE the host resolved — the
  //     referenced set); only the runtime/compiler bundle stays out, gated by
  //     BUILD_ID. The main entry carries the RESPONSE's validators (ETag /
  //     Last-Modified + content hash) for the cheap headers-only re-probe.
  if (programObj === null) {
    const onServer = !!window.__declareServer;
    const sSource = perfStage("source-fetch");
    const sCompiler = onServer ? null : perfStage("compiler+library");
    const [client, { res, source }] = await Promise.all([
      onServer ? Promise.resolve(null)
               : loadCompiler().then(ensureLibrary).then((c) => { sCompiler.end(); return c; }),
      fetch(mainUrl, { cache: "no-cache" })
        .then(async (r) => ({ res: r, source: await r.text() }))
        .then((x) => { sSource.end(); return x; }),
    ]);
    // a program that isn't there is said as that, not compiled: a 404's own page
    // read as Declare reported "unexpected character" at a line no one wrote
    if (!res.ok) return failed(`no program at ${mainUrl.pathname} — the server answered ${res.status}${res.status === 404 ? " (not found): check the path; a program in a folder of its own is <folder>/<name>.declare" : ""}`, mainUrl.href);
    pageSource = source;
    const sCompile = perfStage("compile");
    const out = onServer
      ? await serverCompile(mainUrl, source)
      : await client.compileProgram(source, { mainId, mainValidator: validatorFromResponse(res, source), props });
    sCompile.end();
    if (!out.program) {
      // The compile's own rendered report — the ONE renderer's output (code,
      // line/col, hint), identical bytes whether the CLI, the server, or the
      // in-browser worker produced it.
      return failed(out.report || "compile failed", mainUrl.href);
    }
    programObj = out.program;
    // Only the in-browser compile has a closure to cache; a server compile is
    // re-run each reload, so there is nothing (and no reason) to persist. The
    // program is stored as it came — JSON, the object form — and hydrated on
    // the fast path like an artifact.
    if (!onServer) toCache = { programJson: out.program, source, closure: out.closure };
    // The BUILD STAMP (server/create.mjs): when, from which files, by which
    // server. One console line on every load, so "is this my edit?" is
    // answered by reading, not by clearing caches — and the same record is
    // __declare.build once the app is up.
    if (out.build) {
      stamp = out.build;
      const when = new Date(stamp.at).toLocaleTimeString();
      const n = stamp.files.length;
      console.log(`[Declare] built ${when} from ${stamp.main ?? "(source)"}${n > 0 ? ` + ${n} included file${n === 1 ? "" : "s"}` : ""} · dev server pid ${stamp.server.pid} · root ${stamp.server.root}`);
    }
  }

  // The renderer: the request's, else the program's own default, else the DOM.
  const renderer = cfg.backend ?? { canvas: "CanvasBackend", gpu: "GpuBackend" }[programObj.flags?.render];
  // render=gpu: the program, resolved as above, runs in a worker drawing on WebGPU
  // (runtime/dist/gpu/). Loaded by address, so none of it is in this bundle. The error page
  // itself runs in the DOM.
  if (!showingErrorPage && renderer === "GpuBackend") {
    if (!("gpu" in navigator)) return failed("render=gpu draws with WebGPU, which this browser does not offer.", mainUrl.href);
    let shell;
    try { shell = await import(new URL("../runtime/dist/gpu/shell.js", import.meta.url).href); }
    catch (e) { return failed("render=gpu could not load its renderer:\n\n" + ((e && e.stack) || e), mainUrl.href); }
    // the error page, if the program fails in its worker before it is up, runs in the DOM
    currentCfg = { ...cfg, backend: undefined };
    return shell.bootGpu({ program: programObj, main: mainUrl.href, host: cfg.host, provides: cfg.provides, externalValue,
      onPost: cfg.onPost, onNavigate: cfg.onNavigate,
      // (where this distro has the class library: a library class's own files, an island's
      // program named by a library path)
      library: new URL("library/", ROOT).href,
      onError: (msg) => failed("boot failed — the program compiled but did not come up:\n\n" + msg, mainUrl.href),
      island: { prewarm: (u) => prewarmIsland(u, ROOT), serverCompile, compiler: () => loadCompiler().then(ensureLibrary) } });
  }

  // THE PAGE — from here the boot is browser/boot-page.js, the one every host
  // runs: the program is in hand, and this host adds what the DISTRO can offer
  // a page: its own
  // compile for a live edit on the dev server (the server's, not the browser's
  // bundle), islands from the builds it ships, and the error PAGE — a program,
  // booted through this same entry — in place of the bare panel.
  // (the error page always runs in the DOM)
  const backend = renderer === "GpuBackend" ? undefined : renderer;
  currentCfg = { ...cfg, backend };

  let app;
  try {
    app = await bootPage({
      ...cfg, backend,
      program: programObj, pageSource, path,
      compile: window.__declareServer ? (src, origin) => serverCompile(origin, src) : undefined,
      // no build request on the dev server, for the same reason the page boot makes none
      prewarm: window.__declareServer ? undefined : (u) => prewarmIsland(u, ROOT),
      onError: (msg, subject) => failed(msg, subject),
    });
  } catch (e) {
    console.error("[Declare] boot failed:", e);
    return failed("boot failed — the program compiled but did not come up:\n\n" + ((e && e.stack) || e), mainUrl.href);
  }
  if (app === null) return null;
  // The stamp lands on the bridge (runtime/src/inspect.ts declares the slot;
  // only a host that compiled can fill it).
  if (stamp !== null && window.__declare) window.__declare.build = stamp;
  if (toCache) await writeCache(build, key, toCache);              // durable before we signal readiness
  window.__declareBoot = { path, build, key };                     // freshness/debug signal (also aids the SW)
  // Warm the compiler + library for the first live edit — but ONLY on a static
  // host. Under the dev server, live edits compile on the server (serverCompile),
  // so pulling the compiler bundle here would defeat the whole point.
  //
  // OFF BY DEFAULT (DT, 2026-09-17: "It really should happen on demand. the
  // homepage itself uses the compiler — if the user edits the samples. Otherwise
  // the pre-compiled versions load and that's it."). `?warm=1` asks for it.
  //
  // Nothing is lost by waiting: the live-edit path loads the compiler ITSELF
  // (liveCompile → loadCompiler().then(ensureLibrary) below, awaited by
  // host-client's watchLive), so a first edit still compiles — it pays the fetch
  // then, which is the moment the bytes are actually wanted.
  // What it costs is real and was not visible until it was instrumented: the
  // fetch starts at the first frame (measured on the live site: first-frame and
  // compiler-worker both at 628 ms on the homepage, 319 ms on the calendar), so it
  // is not deferred behind the page's own content — it beat the hero video by 5 ms
  // — and it pulls 1.21 MB of compiler plus 78 KB of library onto pages whose
  // programs are precompiled precisely so that no compiler is needed. Against that,
  // it buys a first edit that answers in ~322 ms instead of ~700+.
  //
  // The switch exists because those two numbers are the whole argument and neither
  // was measurable before. It is a boot knob, not a compile modifier: it changes
  // WHEN the compiler is fetched, never what a compile produces.
  const warm = new URLSearchParams(location.search).get("warm");
  if (!window.__declareServer && (warm === "1" || warm === "true")) {
    loadCompiler().then(ensureLibrary).catch(() => {});
  }
  return app;
}

// THE ERROR PAGE IS A PROGRAM. The same library/platform-apps/error/error.declare the Mac host
// opens into its window — ONE error page for both hosts — booted through this
// very entry with the failed boot's own hosting settings, the diagnostics and
// the failed address PROVIDED to it as its host (`hostProvided("errors", …)` —
// the mac's `?errors=&subject=` contract arrives the same way, so
// `error.declare` reads both identically). Only if IT cannot come up — the
// platform itself is broken, not the program — does the hand-built panel below
// render: the last resort that needs no compiler. `showingErrorPage` keeps a
// failing error page from recursing into itself, and `panelShown` keeps the
// nested failure and the outer fallback from stacking two panels.
let showingErrorPage = false;
/** A boot that cannot bring its program up shows why — the error page in its
 *  place — and resolves to null: the page's handle is on ITS program or nothing,
 *  never on the error page standing in for it. */
async function failed(msg, subject) {
  await showError(msg, subject);
  return null;
}

async function showError(msg, subject) {
  console.error("[Declare] " + msg);
  const host = document.getElementById("host");
  if (!showingErrorPage && currentCfg !== null) {
    showingErrorPage = true;
    try {
      if (host) host.textContent = "";                 // a half-mounted failed boot leaves nothing behind
      const app = await boot({ ...currentCfg, main: new URL("../library/platform-apps/error/error.declare", import.meta.url).href, launcher: false,
        provides: { errors: String(msg), subject: subject ?? "" } });
      if (app) return app;
    } catch (e) {
      console.error("[Declare] the error page itself failed — falling back to the plain panel:", e);
    }
  }
  errorPanel(msg);
}
