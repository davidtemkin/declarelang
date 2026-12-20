// server/create.mjs — the Declare dev server as a FACTORY.
//
// server/index.mjs used to be the server. Now it is this factory's first caller,
// with every mount pointing at the distro (distro mode). The behavior there is
// byte-identical to before; everything new rides on the mount table
// (server/mounts.mjs) and a proxy (server/proxy.mjs).
//
// Two jobs, same as ever (no live channel, no persistent connection, no data API):
//   1. serve the mounted trees statically
//   2. turn a PROGRAM-URL navigation (…/<name>.declare) into a run page — the
//      SAME address the static host's service worker runs (browse-to-run). The
//      page boots the platform bundle and compiles IN THE BROWSER; the Node
//      compiler runs for ?viewer=, ?extract, ?build, and POST /compile.
// The full request + modifier surface is docs/system-design/requests.md.
//
// createDeclareServer(config) → { handler, upgrade, mounts, proxy, buildCache }
//   handler(req, res)              — the http request listener
//   upgrade(req, socket, head)     — the WebSocket upgrade listener (proxy only)
// The caller owns the http.Server, so this same handler mounts inside another
// Node server unchanged (the "back end in front" topology, packaging-options §4b).

import path from "node:path";
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { requestType, REQ, viewerTab, runWrapper, programName, directoryProgram } from "../browser/serve-core.js";
import { createToolchain } from "./toolchain.mjs";
import { parseFlags, DEFAULT_FLAGS, FLAG_NAMES } from "../compiler/dist/flags.js";
// A base that names no flag: what a request leaves out, the program decides.
const UNSET = Object.fromEntries(FLAG_NAMES.map((n) => [n, undefined]));
import { rebuildStale, BUNDLES } from "../tools/internal/bundle-freshness.mjs";
import { createMounts, describeMounts } from "./mounts.mjs";
import { createProxy } from "./proxy.mjs";
import { PLATFORM_DIR } from "./config.mjs";
import { generationDir, storeDir, touch, trimCaches } from "../tools/internal/scratch.mjs";

// The dev server's compiled-program cache — the server-side half of Path B (see
// POST /compile). Keyed by toolchain fingerprint + file + body hash; the value
// carries the dependency CLOSURE that freshness is checked against. Bounded and
// cleared wholesale rather than evicted one at a time: this is a dev-loop cache
// over a handful of programs, and a clear costs one recompile.
const COMPILE_CACHE = new Map();
const COMPILE_CACHE_MAX = 64;
// The generation this cache belongs to. Cleared WHOLESALE when the toolchain
// fingerprint moves — the dev-server twin of the browser dropping its
// `declare-compiled-<BUILD_ID>` bucket on a platform change (boot-uniform's
// pruneBuckets). Without this, a `tsc` rebuild leaves every entry keyed to a
// fingerprint that can never match again: not wrong answers, but dead weight
// occupying a bounded cache until it overflows.
let COMPILE_CACHE_FP = null;

const MIME = {
  ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html",
  ".json": "application/json", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".gif": "image/gif", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".avif": "image/avif",
  ".mp4": "video/mp4", ".webm": "video/webm",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
  ".declare": "text/plain; charset=utf-8",
};
const mime = (p) => MIME[path.extname(p).toLowerCase()] ?? "application/octet-stream";
const esc = (s) => s.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"));

// A program's url answers two ways — its page to a navigation, its source to the
// runtime's own fetch — so each answer says what it depends on, and the source is
// never kept: a browser going Back to a page it reloads takes what it has cached for
// the url without asking, whatever the answer varied on, and must not find the source.
const NEGOTIATED = { vary: "accept, sec-fetch-mode" };
const SOURCE = { ...NEGOTIATED, "cache-control": "no-store" };

const send = (res, code, body, type, extra) => {
  res.writeHead(code, { "content-type": type ?? "text/html; charset=utf-8", ...(extra ?? {}) });
  res.end(body);
};

// BYTE RANGES (RFC 9110 §14) — for every static file, not just media.
//
// A server that answers `Range: bytes=0-1` with 200-and-the-whole-body is
// telling the client it cannot seek. Chrome shrugs and plays anyway; SAFARI
// REFUSES — a <video> stays blank with no error, no console message and
// nothing in the network tab that looks wrong. That asymmetry is why the gap
// survived: everything works until someone opens the other browser.
//
// One range per request. `multipart/byteranges` buys a dev server nothing, and
// a client that asks for several is happy with the whole file (200) instead.
function sendFile(req, res, abs, body) {
  const buf = body ?? readFileSync(abs);
  const type = mime(abs);
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? "").trim());
  if (m === null) {
    // VALIDATORS (2026-09-12). Without an ETag or Last-Modified a browser has
    // nothing to revalidate against, so every reload re-downloaded and
    // re-decoded every asset — 30 MB of badge PNGs on the All Access mirror,
    // where the site it mirrors answered 304s from cache. `no-cache` keeps the
    // dev server's freshness (an edit shows on the next load); an unchanged
    // file now costs one round trip and no bytes.
    let etag = null;
    try { const st = statSync(abs); etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`; } catch { /* a synthesized body: no validator */ }
    // a program's source: the other answer its url gives (NEGOTIATED)
    const vary = abs.endsWith(".declare") ? SOURCE : {};
    if (etag !== null && String(req.headers["if-none-match"] ?? "") === etag) {
      res.writeHead(304, { etag, "cache-control": "no-cache", ...vary });
      return res.end();
    }
    res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": buf.length,
      ...(etag !== null ? { etag, "cache-control": "no-cache" } : {}), ...vary });
    return res.end(buf);
  }
  // `bytes=N-` runs to the end; `bytes=-N` is the LAST n bytes (suffix form)
  const last = buf.length - 1;
  const suffix = m[1] === "";
  let start = suffix ? buf.length - Number(m[2]) : Number(m[1]);
  let end = suffix || m[2] === "" ? last : Number(m[2]);
  start = Math.max(0, start);
  end = Math.min(last, end);
  if (buf.length === 0 || !isFinite(start) || !isFinite(end) || start > end) {
    res.writeHead(416, { "content-range": `bytes */${buf.length}`, "accept-ranges": "bytes" });
    return res.end();
  }
  res.writeHead(206, {
    "content-type": type,
    "accept-ranges": "bytes",
    "content-range": `bytes ${start}-${end}/${buf.length}`,
    "content-length": end - start + 1,
  });
  res.end(buf.subarray(start, end + 1));
}

// Compress text responses when the client offers gzip. Production hosts all
// compress; without this the dev server costs ~3× production's bytes on the
// wire (declare-boot.js: 278KB raw, 88KB gzipped) — which reads as a slow
// BOOT on a phone hitting the LAN. Buffered bodies only: install AFTER the
// proxy short-circuit (proxied responses stream via pipe) — every other
// route here writes head-then-end with the whole body.
const GZ_TYPES = /^(text\/|application\/(javascript|json)|image\/svg)/;
function enableGzip(req, res) {
  if (!/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) return;
  const writeHead = res.writeHead.bind(res);
  const end = res.end.bind(res);
  let code = 200;
  let headers = null;
  res.writeHead = (c, h) => { code = c; headers = h ?? {}; return res; };
  res.end = (body) => {
    const type = String(headers?.["content-type"] ?? "");
    const buf = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(body);
    // never on a 206: the range was computed against the IDENTITY bytes, so a
    // compressed body would contradict its own content-range and content-length
    if (code !== 206 && buf !== null && buf.length >= 1024 && GZ_TYPES.test(type) && headers["content-encoding"] === undefined) {
      // DROP any content-length the caller set: it measured the IDENTITY bytes,
      // and the body about to go out is the compressed ones. Keeping it is an
      // ERR_CONTENT_LENGTH_MISMATCH — the response truncates, and for
      // declare-boot.js that means nothing on the page boots at all.
      const { "content-length": _drop, ...rest } = headers;
      writeHead(code, { ...rest, "content-encoding": "gzip", vary: "accept-encoding" });
      return end(gzipSync(buf));
    }
    writeHead(code, headers ?? {});
    return end(body);
  };
}

export function createDeclareServer(config = {}) {
  const mounts = createMounts(config.mountSpecs ?? [
    { prefix: "/", dir: PLATFORM_DIR, name: "root" },
    { prefix: "/declare/", dir: PLATFORM_DIR, name: "platform", platform: true },
  ]);
  const proxy = createProxy(config.proxy ?? {});
  // Builds go in declare-cache/ beside the install (scratch.mjs), one generation per
  // toolchain, held to its size limit with the other caches. `buildCache` names
  // another folder — a test's own, kept apart from the real one.
  const ownCache = config.buildCache ? path.resolve(config.buildCache) : null;
  const buildCache = ownCache ?? storeDir("builds");
  const watch = !!config.watch;
  const canRebuildBundles = config.mode !== "workspace";   // node_modules platform has no sources to rebuild
  // The RELOADABLE toolchain realm (toolchain.mjs): every compile-consuming
  // operation goes through this handle, which respawns its worker whenever the
  // dist fingerprint changes — the server never compiles with a stale schema.
  const toolchain = createToolchain(PLATFORM_DIR);

  // A proxied prefix must not shadow a declared mount — a startup check, so the
  // routing is unambiguous rather than order-dependent at request time.
  for (const r of proxy.routes)
    if (mounts.named.some((m) => r.prefix + "/" === m.prefix || m.prefix.startsWith(r.prefix + "/")))
      throw new Error(`proxy prefix ${r.prefix} shadows a mount; give them disjoint prefixes`);

  const PLAT = mounts.platformPrefix;                      // e.g. "/declare/"
  // Where each folder is served, for the compiler: a `./` path in a file under one mount,
  // included by an app under another, is written as the path between the two ADDRESSES — the
  // path between the folders on disk is not the one a browser follows. Left out when every
  // mount serves one tree (the distro), where the two are the same path.
  const SERVED = mounts.list.some((m) => m.dir !== mounts.root.dir && !m.dir.startsWith(mounts.root.dir + path.sep))
    ? { served: mounts.list.map((m) => ({ dir: m.dir, prefix: m.prefix })) } : {};
  const platURL = (rel) => PLAT + rel;                     // platform asset → its URL
  // The RUN page boots the platform from the ROOT prefix when the platform IS the
  // root (distro mode: "/" and "/declare/" are the same directory). boot-uniform
  // derives its ROOT — the base for prewarm keys and library fetches — from where
  // declare-boot.js is served, and the committed prewarm's relMain is relative to
  // the deploy root where apps/ and bundles/ are siblings. Booting from "/declare/"
  // would put ROOT at "/declare/" while the apps are served at "/", so relativize()
  // can't strip the prefix and the prewarm key never matches — every distro app
  // would needlessly recompile. In workspace mode the platform is a DISTINCT mount,
  // so its own prefix is correct (and a workspace app has no committed prewarm
  // anyway, so it compiles regardless).
  const bootPrefix = mounts.platform.dir === mounts.root.dir ? "/" : PLAT;
  const bootURL = (rel) => bootPrefix + rel;               // platform boot asset → its ROOT-consistent URL
  const VIEWER_DIR = path.join(PLATFORM_DIR, "library", "platform-apps", "viewer");

  // ── this server's IDENTITY ─────────────────────────────────────────────────
  // Who is answering: pid, the root it serves, when it started. Printed in the
  // banner, carried into every page's marker (window.__declareServer), answered
  // at GET /__identity, and stamped on every compile. This exists because a
  // page that faithfully renders a fresh compile of the WRONG TREE is
  // indistinguishable from a stale build — and two dev servers can share a
  // port number (one on 127.0.0.1, one on 0.0.0.0), each serving a different
  // checkout, with curl reaching one and a remote browser the other. Six agents
  // lost ~25 minutes to exactly that (field report 2026-08-21); a stamp makes
  // it one glance.
  const identity = Object.freeze({
    pid: process.pid,
    root: mounts.root.dir,
    platform: PLATFORM_DIR,
    started: new Date().toISOString(),
  });
  const describeIdentity = () => ({ ...identity, toolchain: toolchain.fingerprint() });

  // ── the no-SW marker ───────────────────────────────────────────────────────
  // Every HTML page the server emits carries a marker that short-circuits the
  // service worker's registration — under this server the SW is redundant and
  // would cache-fight the edit loop. A dumb static host serves pages verbatim
  // (no marker) → the SW registers there, where it is the only browse-to-run.
  // The marker's value is the identity above (truthy, as every reader expects),
  // so the page can say which server it came from without a second request.
  const SERVER_MARKER = `<script>window.__declareServer=${JSON.stringify(identity).replace(/</g, "\\u003c")}</script>\n`;
  function withServerMarker(html) {
    const s = typeof html === "string" ? html : html.toString("utf8");
    const i = s.indexOf('<script type="module"');
    if (i >= 0) return s.slice(0, i) + SERVER_MARKER + s.slice(i);
    const b = s.search(/<\/body>/i);
    if (b >= 0) return s.slice(0, b) + SERVER_MARKER + s.slice(b);
    return s + SERVER_MARKER;
  }

  // ── the SW eviction stub ───────────────────────────────────────────────────
  // The marker keeps a worker from REGISTERING under this server; it cannot
  // remove one already controlling the origin — registered when this port was
  // served statically — and such a worker generates its own markerless run
  // pages, so register-sw's eviction branch never executes in a session that
  // only browses .declare URLs. The one channel the browser guarantees into
  // that session is its update re-fetch of the registered script URL. So the
  // server answers /service-worker.js with a worker whose only job is to
  // remove itself: changed bytes → install → activate drops the caches and
  // unregisters. A static host serves the real file verbatim; this divergence
  // exists only where the server — which makes the worker redundant — does.
  const KILL_WORKER = `// Served by the Declare dev server IN PLACE of service-worker.js: a
// self-evicting stub (see server/create.mjs). Under the dev server no worker
// should control this origin; one that does is a leftover from a static serve
// of the same port, and this is the update channel telling it to leave.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  // Open pages keep their current controller until they navigate — the
  // no-auto-reload rule holds even for eviction.
})()));
`;

  // ── DIAG(probe) — TEMPORARY, REMOVE ────────────────────────────────────────
  // Gesture diagnostics for the phone/iPad pinch-zoom-scroll investigation:
  // a `?probe` query injects tools/internal/measure/probe.js into the served
  // page (homepage and program pages); the page POSTs event batches to
  // /__probe, which appends them server-stamped to
  // tools/internal/measure/probe.jsonl. Served bytes without `?probe` are
  // untouched. Remove together: this helper, its two probeTag() call sites,
  // the /__probe route in handler(), the appendFileSync import above, and
  // tools/internal/measure/probe.js itself.
  const PROBE_LOG = path.join(mounts.root.dir, "tools/internal/measure/probe.jsonl");
  function probeTag(html, req) {
    try { if (!new URL(req.url, "http://x").searchParams.has("probe")) return html; }
    catch { return html; }
    const tag = '<script src="/tools/internal/measure/probe.js"></script>';
    const b = html.search(/<\/body>/i);
    return b >= 0 ? html.slice(0, b) + tag + html.slice(b) : html + tag;
  }

  // ── the VIEWER (reader / source / edit) ────────────────────────────────────
  /** `flags`: the build flags the request named (`render=canvas`), which the Viewer's Sizes
   *  tab asks its `?sizes` with, so it weighs the build the page was opened for. */
  async function serveSource(res, absPath, relPath, rt, backendClass, flags = "") {
    let source;
    try { source = readFileSync(absPath, "utf8"); }
    catch { return send(res, 404, "not found: " + relPath, "text/plain"); }
    let segments;
    try { segments = await toolchain.highlight(source); }
    catch (e) { return send(res, 500, String((e && e.message) || e), "text/plain"); }
    // the file's line count (and the whole app's when it declares the App),
    // and where each of the program's classes lives
    const { metrics, defs } = await toolchain.index(source, absPath, path.join(PLATFORM_DIR, "library"));
    if (rt === REQ.SEGMENTS)
      return send(res, 200, JSON.stringify({ path: relPath, segments, metrics, defs }), "application/json");
    const mode = viewerTab(rt);
    return send(res, 200, withServerMarker(await sourcePage(relPath, segments, source, metrics, defs, backendClass, mode, flags)));
  }


  /** tag → library file, from library/autoincludes.json (the `$provide` rules
   *  dropped). Read per page — the file is small and a library edit shows. */
  function libraryManifest() {
    try {
      const m = JSON.parse(readFileSync(path.join(PLATFORM_DIR, "library", "autoincludes.json"), "utf8"));
      const out = {};
      for (const [k, v] of Object.entries(m)) if (!k.startsWith("$") && typeof v === "string") out[k] = v;
      return out;
    } catch { return {}; }
  }

  async function sourcePage(relPath, segments, rawSource, metrics, defs, backendClass, mode = "", flags = "") {
    // the PROGRAM form — the page instantiates it with no parser of its own
    const r = await toolchain.compileProgram(readFileSync(path.join(VIEWER_DIR, "viewer.declare"), "utf8"), { originDir: VIEWER_DIR, mainId: path.join(VIEWER_DIR, "viewer.declare") });
    if (r.program === null) {
      return `<!doctype html><meta charset="utf-8"><title>viewer — compile errors</title>
<pre style="color:#c33;font:13px/1.5 ui-monospace,monospace;padding:20px;white-space:pre-wrap">${esc(r.report)}</pre>`;
    }
    const title = relPath.split("/").pop();
    const cfg = {
      backend: backendClass, program: r.program, location: mode,
      // The file it shows runs in the edit pane, an island with no file of its own, so this
      // page states that program's folder: its data (the Tracker's issues.json), bitmaps and
      // web faces are read from beside the viewed file. The Viewer's own paths resolve in
      // its own folder, this page's <base>.
      assetBase: "/" + relPath.replace(/^\/+/, "").replace(/[^/]*$/, ""),
      // (`__root__`: the server's root as the Viewer addresses it — the path it is seeded
      // with, and the files it follows to, are written from there)
      seeds: { __source__: JSON.stringify(segments), __raw__: rawSource, __path__: relPath, __root__: "/",
        __metrics__: JSON.stringify(metrics), __defs__: JSON.stringify(defs), __flags__: flags,
        // the class library's tag → file manifest, with the URL the files are
        // served at, so the viewer can link a bare `Button [` to button.declare
        __library__: JSON.stringify({ base: platURL("library/"), manifest: libraryManifest() }) },
    };
    // The editor's live recompile carries the file's own url as ?main= so the
    // Node compiler resolves includes and relative data against the file being
    // edited, not against nothing (the originDir fix, embeddable-server.md §7.1).
    const mainQuery = "/" + relPath.replace(/^\/+/, "");
    return `<!doctype html><meta charset="utf-8"><title>${esc(title)} — source</title>
<base href="${platURL("library/platform-apps/viewer/")}">
<style>html,body{margin:0;padding:0}</style>
<div id="host"></div>
<script type="module">
import { bootHost } from "${platURL("browser/host-client.js")}";
const cfg = ${JSON.stringify(cfg)};
const MAIN = ${JSON.stringify(mainQuery)};
cfg.compile = async (s) => { try { const r = await (await fetch("/compile?main=" + encodeURIComponent(MAIN), { method: "POST", body: s })).json(); return r.program ? { program: r.program } : { report: r.report || "compile failed" }; } catch (e) { return null; } };
bootHost(cfg);
</script>`;
  }

  // ── ?extract — the static-extraction document ──────────────────────────────
  async function serveExtract(res, absPath, relPath) {
    let source;
    try { source = readFileSync(absPath, "utf8"); }
    catch { return send(res, 404, "not found: " + relPath, "text/plain"); }
    let r;
    try { r = await toolchain.extract(source, path.dirname(absPath), { document: true, fallbackTitle: relPath.split("/").pop() }); }
    catch (e) { return send(res, 422, String((e && e.message) || e), "text/plain; charset=utf-8"); }
    if (!r.ok) return send(res, 422, r.report, "text/plain; charset=utf-8");
    return send(res, 200, r.doc);
  }

  // ── the RUN wrapper ────────────────────────────────────────────────────────
  // The SHARED shell (browser/serve-core.runWrapper), identical to the one the SW
  // serves for a .declare navigation. The only host-specific parts are the two
  // PARAMETERS serve-parity.test locks down — bootUrl and iconBase — now built
  // from the platform mount's prefix so a workspace app boots the platform from
  // /declare/ while its own resources resolve from /.
  // `crawler` is the request's ?crawler=…, or undefined: then the program's own
  // flags decide.
  async function declareRunPage(urlPath, crawler) {
    let staticBlock = "";
    let title = "";
    let pageColor = null;
    let abs = null, source = null;
    try {
      const hit = mounts.resolve(urlPath);
      if (hit && existsSync(hit.abs)) { abs = hit.abs; source = readFileSync(abs, "utf8"); }
      if (crawler === undefined && source !== null) crawler = (await toolchain.flags(source, path.dirname(abs)))?.crawler;
      if (source !== null) pageColor = await toolchain.pageColor(source);
    } catch (e) { console.error("run page: could not read the program's flags:", e.message); }
    if (crawler && source !== null) {
      try {
        const ex = await toolchain.extract(source, path.dirname(abs));
        // display:none INLINE — a following <script> hider is too late on a
        // slow device (Safari can paint mid-parse, flashing the crawl text
        // before the script runs); crawlers read text nodes regardless, and
        // the <noscript> unhide keeps the block as the JS-off fallback.
        if (ex.ok) { staticBlock = `<noscript><style>#declare-static{display:block !important}</style></noscript><div id="declare-static" style="display:none">\n${ex.html}\n</div>`; title = ex.title; }
      } catch (e) { console.error("crawler embed failed:", e.message); }
    }
    return runWrapper({
      name: programName(urlPath), bootUrl: bootURL("bundles/declare-boot.js"),
      staticBlock, iconBase: bootURL("assets/"), main: urlPath, title, pageColor,
    });
  }

  function serveFrom(req, res, baseDir, rel) {
    const abs = path.join(baseDir, rel.replace(/^\/+/, ""));
    if (!(abs === baseDir || abs.startsWith(baseDir + path.sep))) return send(res, 403, "forbidden", "text/plain");
    if (existsSync(abs) && statSync(abs).isFile()) return sendFile(req, res, abs);
    return send(res, 404, "not found", "text/plain");
  }

  // ── the BUILD request (declarec), ONE cache keyed by IDENTITY ───────────────
  // A build is addressed by the program's own URL path — /build/<program-dir>/ —
  // so it is unique by construction (urls are), fixing the basename collision
  // where /my-apps/lzx-weather?build and /apps/lzx-weather?build both meant "weather".
  // The cache is one machine-level store keyed by the source's ABSOLUTE PATH plus
  // the build props plus the toolchain fingerprint — not the basename, and not
  // the url (so distro mode's two aliases of one file share a single entry).
  // (embeddable-server.md §1, §5)
  const prodMem = new Map();
  // `flags` are the flags the request named (the registry's names), each
  // undefined when it named none: then the program's own flags decide, which the
  // build resolves (declarec buildProduction) and keys as "program".
  const asKeyed = (flags) => Object.fromEntries(FLAG_NAMES.map((n) => [n, flags[n] === undefined ? "program" : String(flags[n])]));
  function buildKey(srcPath, flags, toolchain) {
    const keyed = asKeyed(flags);
    return createHash("sha256")
      .update([`main=${srcPath}`, ...FLAG_NAMES.map((n) => `${n}=${keyed[n]}`), `slim=true`, `stripPos=true`, `typecheck=true`, `tc=${toolchain}`].join("\n"))
      .digest("hex").slice(0, 16);
  }

  const prodInflight = new Map();   // key → the build running for it
  async function ensureProdBuild(srcPath, flags) {
    if (!existsSync(srcPath)) return null;
    const source = readFileSync(srcPath, "utf8");
    const name = path.basename(srcPath).replace(/\.declare$/, "");
    const dir = path.dirname(srcPath);
    const tc = toolchain.fingerprint();
    const key = buildKey(srcPath, flags, tc);
    const outDir = path.join(ownCache ?? generationDir("builds", tc), key);
    const manPath = path.join(outDir, "manifest.json");
    const propsNow = { ...asKeyed(flags), slim: "true", stripPos: "true", typecheck: "true", toolchain: tc };
    const fresh = async (m) => {
      if (!m || !m.closure || !m.moduleName || !existsSync(path.join(outDir, m.moduleName))) return false;
      try { return await toolchain.fresh(m.closure, propsNow); } catch { return false; }
    };
    let man = prodMem.get(key);
    if (await fresh(man)) { touch(outDir); return man; }
    if (existsSync(manPath)) {
      try { const d = JSON.parse(readFileSync(manPath, "utf8")); if (await fresh(d)) { prodMem.set(key, d); touch(outDir); return d; } } catch { /* rebuild */ }
    }
    // ONE build per key at a time: a page and the assets it asks for arrive
    // together, each found no fresh build, and each started one into the same
    // directory — the second failed (EEXIST on the build's data/), and the page's
    // images came back 500 (test/prod-parity, lzx-calendar, 2026-11-01). Later
    // requests wait on the build already running.
    let pending = prodInflight.get(key);
    if (pending === undefined) {
      pending = (async () => {
        const built = await toolchain.production({ source, name, srcDir: dir, outDir, ...flags, props: { toolchain: tc } });
        if (!built.ok) return { error: built.errors, report: built.report };
        const m = { closure: built.closure, dir: outDir, moduleName: built.moduleName, sizes: built.sizes,
          assets: built.assets, used: built.usedClasses, source: srcPath, builtAt: null };
        mkdirSync(outDir, { recursive: true });
        writeFileSync(manPath, JSON.stringify(m, null, 2));
        prodMem.set(key, m);
        if (!ownCache) trimCaches({ keep: outDir });
        return m;
      })().finally(() => prodInflight.delete(key));
      prodInflight.set(key, pending);
    }
    return pending;
  }

  // ── the SIZES request: what the production build is made of, as JSON ───────
  // The same build as ?build, run in memory with its report on and nothing
  // written; kept while every file it read is unchanged, as a build is.
  const sizesMem = new Map();
  async function serveSizes(res, srcPath, flags) {
    const tc = toolchain.fingerprint();
    const key = buildKey(srcPath, flags, tc);
    const propsNow = { ...asKeyed(flags), slim: "true", stripPos: "true", typecheck: "true", toolchain: tc };
    let hit = sizesMem.get(key);
    if (hit === undefined || !(await toolchain.fresh(hit.closure, propsNow).catch(() => false))) {
      const name = path.basename(srcPath).replace(/\.declare$/, "");
      const built = await toolchain.sizes({ source: readFileSync(srcPath, "utf8"), name, originDir: path.dirname(srcPath), ...flags, props: { toolchain: tc } });
      if (!built.ok) return send(res, 422, built.report ?? "compile failed", "text/plain");
      hit = { closure: built.closure, json: JSON.stringify(built.sizes) };
      sizesMem.set(key, hit);
    }
    return send(res, 200, hit.json, "application/json");
  }

  // /build/<program-dir>/ — resolve the program url this mirrors, find its
  // <name>.declare, build and serve. The url after /build is a program-directory
  // url in the mount space, so it composes with every mount identically.
  // `req` rides along because everything static now goes out through sendFile,
  // which answers byte ranges — and a range is a property of the REQUEST.
  async function serveBuild(req, res, buildPath, urlPath, flags) {
    // buildPath = "/build/my-apps/lzx-weather/foo.js" → the PROGRAM directory is
    // the longest prefix holding its own <dir>/<dir>.declare (the directory-
    // program rule), and everything after it is the tail — which may be a
    // nested asset path ("data/events.json"), so a split at the last slash
    // would misread the program dir.
    const afterBuild = buildPath.replace(/^\/build/, "") || "/";
    const parts = afterBuild.split("/").filter(Boolean);
    let hit = null;
    let tail = "";
    for (let k = parts.length; k >= 1; k--) {
      const dir = "/" + parts.slice(0, k).join("/") + "/";
      const h = mounts.resolve(dir + parts[k - 1] + ".declare");
      if (h && existsSync(h.abs) && statSync(h.abs).isFile()) { hit = h; tail = parts.slice(k).join("/"); break; }
    }
    if (hit === null) return send(res, 404, "no such program under: " + afterBuild, "text/plain");

    // A file named by its contents (app.<hash>.js, programs/<hash>.json) is the
    // same file in whichever build holds it, and a build's page imports it by a
    // relative path, which leaves the page's ?render= or ?kernel= behind: look
    // for it in every build of this program before building the default one.
    const named = tail.replace(/^\/+/, "");
    if (/(^|[./])[0-9a-f]{8,}\.[a-z]+$/.test(named)) {
      for (const m of prodMem.values()) {
        if (m.source !== hit.abs || m.dir === undefined) continue;
        const gen = path.join(m.dir, named);
        if (gen.startsWith(m.dir + path.sep) && existsSync(gen) && statSync(gen).isFile()) return serveFrom(req, res, m.dir, named);
      }
    }

    const man = await ensureProdBuild(hit.abs, flags);
    if (man === null) return send(res, 404, "no such program", "text/plain");
    if (man.error) return send(res, 500, "declarec build failed:\n" + (man.report ?? man.error.map((e) => e.message).join("\n")), "text/plain");
    const t = tail.replace(/^\/+/, "");
    if (t === "" || t === "index.html") {
      if (!urlPath.endsWith("/")) { res.writeHead(302, { location: urlPath + "/" }); return res.end(); }
      return serveFrom(req, res, man.dir, "index.html");
    }
    if (t === "manifest.json") return send(res, 200, JSON.stringify(man.sizes, null, 2), "application/json");
    // A generated file from the artifact, else the app's OWN asset (data/…,
    // resources/…) from its source directory — the split the build states:
    // the CLI copies assets into a deploy; the server serves them from where
    // they live, so `/build/<app>/data/x.json` resolves like the dev page's.
    const gen = path.join(man.dir, t);
    if (gen.startsWith(man.dir + path.sep) && existsSync(gen) && statSync(gen).isFile())
      return serveFrom(req, res, man.dir, t);
    return serveFrom(req, res, path.dirname(hit.abs), t);
  }

  // ── the request handler ────────────────────────────────────────────────────
  function handler(req, res) {
    let p;
    try { p = decodeURIComponent(new URL(req.url, "http://x").pathname); }
    catch { return send(res, 400, "bad request", "text/plain"); }

    // `?clear` — the manual escape hatch (docs/system-design/requests.md), honored on
    // an ENTRY PAGE only: `/`, or any `…/index.html`. Not on a program URL, because
    // this is a GLOBAL operation and every program address names one program — a flag
    // on `calendar.declare` cannot honestly mean "and every other program too." An
    // entry page is the one address in the system that is about the host rather than
    // about a program, so it is where a host-wide verb belongs.
    //
    // The caches drop themselves whenever the platform identity moves, and every read
    // re-checks its closure, so this exists for the one case neither covers: a closure
    // that is INCOMPLETE, where a compile stays "fresh" forever against an edit to a
    // file it read but did not record. The browser clears its own buckets on the same
    // flag (browser/boot-uniform.js).
    if (/^\/(index\.html)?$|\/index\.html$/.test(p) && new URL(req.url, "http://x").searchParams.has("clear")) {
      if (COMPILE_CACHE.size > 0) console.log(`  ?clear — dropped ${COMPILE_CACHE.size} cached compile(s)`);
      COMPILE_CACHE.clear();
    }

    // Who is answering (see `identity` above). The one request that tells a
    // browser, a curl, and tools/reload-dev.mjs whether they are talking to the
    // SAME server — and to the checkout they think they are.
    if (p === "/__identity") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify(describeIdentity()));
    }

    // The SW eviction stub (defined above, beside the marker it completes) —
    // matched at the distro root and at the platform mount, before any static
    // file handling can serve the real worker's bytes. `no-cache` so the
    // browser's update check always sees the stub, never an HTTP-cached copy.
    if (p === "/service-worker.js" || p === PLAT + "service-worker.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" });
      return res.end(KILL_WORKER);
    }

    // DIAG(probe) — TEMPORARY, REMOVE: short aliases for the latch experiment
    // pages, so they are typeable on a device.
    if (p === "/latch-doc" || p === "/latch-pane") {
      res.writeHead(302, { location: `/tools/internal/measure${p}.html` });
      return res.end();
    }

    // DIAG(probe) — TEMPORARY, REMOVE (see probeTag above): the recorder.
    if (req.method === "POST" && p === "/__probe") {
      let body = "";
      // Decode as ONE utf-8 stream, not chunk by chunk: `body += c` turned each
      // Buffer into a string separately, so a multi-byte character split across two
      // network chunks became U+FFFD — an intermittent "declaration’s" →
      // "declaration���s" in compiled programs, depending on where the TCP
      // segments happened to fall.
      req.setEncoding("utf8");
      req.on("data", (c) => { body += c; if (body.length > 4e6) req.destroy(); });
      req.on("end", () => {
        try {
          const { sid, events } = JSON.parse(body);
          const at = new Date().toISOString();
          const lines = (events ?? []).map((e) => JSON.stringify({ at, sid, ...e })).join("\n");
          if (lines) appendFileSync(PROBE_LOG, lines + "\n");
        } catch { /* diagnostics must never fail a request */ }
        send(res, 204, "", "text/plain");
      });
      return;
    }

    // SSE fixture (streams.md §4, the browser tier): a deterministic
    // text/event-stream an EventStream can point at — browser tests and
    // hand-driven dev checks. /__sse?data=a,b,c&interval=25&event=delta —
    // each item is one message with an incrementing id; `event=` names them
    // (the `listen` attribute's test case); the stream closes when done.
    // Registered ABOVE enableGzip: an event stream must never be buffered.
    if (p === "/__sse") {
      const q = new URL(req.url, "http://x").searchParams;
      const items = (q.get("data") ?? "one,two,three").split(",");
      const interval = Math.min(Number(q.get("interval") ?? 25) || 25, 1000);
      const event = q.get("event");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      let i = 0;
      const timer = setInterval(() => {
        if (i >= items.length) { clearInterval(timer); res.end(); return; }
        res.write((event ? `event: ${event}\n` : "") + `id: ${i + 1}\ndata: ${items[i]}\n\n`);
        i++;
      }, interval);
      req.on("close", () => clearInterval(timer));
      return;
    }

    // PROXY first — a matched prefix leaves the file system entirely.
    const route = proxy.match(req.url);
    if (route) return proxy.forward(req, res, route);

    // Everything below buffers its whole body — safe to compress.
    enableGzip(req, res);

    // POST /compile — RESOLVE A SOURCE, the dev server's half of the two-request
    // model (browser/prewarm-cache.js). `?main=<url>` (boot and the editor both
    // send it) names the file so includes and relative data resolve against its
    // directory; absent, it compiles context-free.
    //
    // CACHED, and the cache lives HERE rather than in the browser. Same algorithm
    // as the static host's — "if the closure is still fresh, reuse the compile;
    // else recompile and store" — with the two parts that legitimately differ
    // substituted: the compiler runs in Node, and freshness is answered from the
    // DISK (isUpToDate over diskProbe, inside the worker realm), so a reload costs
    // ONE request and no dependency probing at all. The browser's CacheStorage
    // tier is the static host's answer to the same question and is deliberately
    // idle here (boot-uniform's `if (!onServer)`).
    //
    // Until 2026-08-12 there was no cache on this path: the worker's `project()`
    // dropped the closure, so nothing could be checked for freshness and every
    // reload recompiled. The response shape is unchanged — the client never sees
    // the closure, because on this host the closure is not its business.
    if (req.method === "POST" && p === "/compile") {
      let body = "";
      // Decode as ONE utf-8 stream, not chunk by chunk: `body += c` turned each
      // Buffer into a string separately, so a multi-byte character split across two
      // network chunks became U+FFFD — an intermittent "declaration’s" →
      // "declaration���s" in compiled programs, depending on where the TCP
      // segments happened to fall.
      req.setEncoding("utf8");
      req.on("data", (c) => { body += c; if (body.length > 4e6) req.destroy(); });
      req.on("end", async () => {
        let originDir, mainAbs;
        try {
          const q = new URL(req.url, "http://x").searchParams;
          const main = q.get("main");
          if (main) { const hit = mounts.resolve(main); if (hit) { mainAbs = hit.abs; originDir = path.dirname(hit.abs); } }
        } catch { /* no main → context-free */ }
        // The key is the FINGERPRINT of the toolchain (its BUILD_ID twin — a new
        // compiler invalidates every entry), the file being compiled, and a hash
        // of the exact bytes posted. Hashing the body is what keeps an unsaved
        // editor buffer from ever colliding with the file on disk: a live edit is
        // simply a different key, compiled and cached under its own identity.
        const fp = toolchain.fingerprint();
        if (fp !== COMPILE_CACHE_FP) { COMPILE_CACHE.clear(); COMPILE_CACHE_FP = fp; }
        const key = mainAbs === undefined ? null
          : mainAbs + "\0" + createHash("sha256").update(body).digest("hex").slice(0, 16);
        let out = null;
        const hit = key === null ? undefined : COMPILE_CACHE.get(key);
        if (hit !== undefined) {
          // The body matched, so only the INCLUDES and classes can have moved.
          // That is exactly what the stored closure answers, from disk.
          try { if (await toolchain.fresh(hit.closure, {})) out = hit.out; }
          catch { /* fall through and recompile */ }
        }
        if (out === null) {
          try {
            // the PROGRAM form: the page instantiates it with no parser of its own
            const r = await toolchain.compileProgram(body, { ...(originDir ? { originDir } : {}), ...(mainAbs ? { mainId: mainAbs } : {}), ...SERVED });
            // The BUILD STAMP: when this program was compiled, from which main
            // file, reading which other files, by which server. It rides with the
            // compile (a cache hit keeps its original stamp — that IS when the
            // program was built), reaches the page console and `__declare.build`,
            // and is the page's answer to "am I looking at my edit?".
            const files = (r.closure?.entries ?? []).filter((e) => e.kind === "file").map((e) => e.id);
            const build = {
              at: new Date().toISOString(),
              main: mainAbs ?? null,
              files: files.filter((f) => f !== mainAbs),
              server: { pid: identity.pid, root: identity.root, started: identity.started },
            };
            out = { program: r.program, diagnostics: r.diagnostics, report: r.report, build };
            // Only a SUCCESSFUL compile is worth remembering: a failing one is the
            // state the author is actively fixing, and its closure is incomplete.
            if (key !== null && r.program !== null && r.closure) {
              if (COMPILE_CACHE.size >= COMPILE_CACHE_MAX) COMPILE_CACHE.clear();
              COMPILE_CACHE.set(key, { out, closure: r.closure });
            }
          } catch (e) {
            out = { program: null, diagnostics: [], report: String((e && e.message) || e) };
          }
        }
        send(res, 200, JSON.stringify(out), "application/json");
      });
      return;
    }

    try {
      // the homepage — the ONE curated HTML entry, from the ROOT mount
      if (p === "/") {
        const idx = path.join(mounts.root.dir, "index.html");
        // probeTag: DIAG(probe), temporary — a no-op without `?probe`
        if (existsSync(idx)) return send(res, 200, probeTag(withServerMarker(readFileSync(idx, "utf8")), req));
        return send(res, 404, "not found", "text/plain");
      }

      // /build/… → the cached declarec artifact, addressed by program url
      if (p === "/build" || p.startsWith("/build/")) {
        const q = new URL(req.url, "http://x").searchParams;
        // a flag the request does not name, the program's own flags decide
        const flags = parseFlags(q, UNSET);
        serveBuild(req, res, p, p, flags).catch((e) => {
          if (!res.headersSent) send(res, 500, String((e && e.stack) || e), "text/plain");
        });
        return;
      }

      // the DIRECTORY-PROGRAM rule: …/name/ ≡ …/name/name.declare when it exists
      if (!p.endsWith(".declare")) {
        const cand = directoryProgram(p);
        if (cand !== null) {
          const chit = mounts.resolve(cand);
          if (chit && existsSync(chit.abs) && statSync(chit.abs).isFile()) {
            if (!p.endsWith("/")) {
              res.writeHead(301, { location: p + "/" + new URL(req.url, "http://x").search });
              return res.end();
            }
            p = cand;
          }
        }
      }

      if (p.endsWith(".declare")) {
        const params = new URL(req.url, "http://x").searchParams;
        const rt = requestType(params);
        const hit = mounts.resolve(p);
        const real = hit && existsSync(hit.abs) && statSync(hit.abs).isFile();
        if (real) {
          if (rt === REQ.READER || rt === REQ.SOURCE || rt === REQ.EDIT || rt === REQ.SIZES_TAB || rt === REQ.SEGMENTS) {
            serveSource(res, hit.abs, hit.rel, rt, "DomBackend",
              FLAG_NAMES.filter((n) => params.has(n)).map((n) => `${n}=${encodeURIComponent(params.get(n))}`).join("&"))
              .catch((e) => { if (!res.headersSent) send(res, 500, String((e && e.stack) || e), "text/plain"); });
            return;
          }
          if (rt === REQ.EXTRACT) {
            serveExtract(res, hit.abs, hit.rel).catch((e) => { if (!res.headersSent) send(res, 500, String((e && e.stack) || e), "text/plain"); });
            return;
          }
          if (rt === REQ.SIZES) {
            serveSizes(res, hit.abs, parseFlags(params, UNSET))
              .catch((e) => { if (!res.headersSent) send(res, 500, String((e && e.stack) || e), "text/plain"); });
            return;
          }
          if (rt === REQ.BUILD) {
            // build lives at a directory address mirroring the program url
            const dirUrl = p.replace(/[^/]*\.declare$/, "");
            res.writeHead(302, { location: "/build" + dirUrl }); return res.end();
          }
          const navigate = req.headers["sec-fetch-mode"] === "navigate" || (req.headers.accept ?? "").includes("text/html");
          if (rt === REQ.RUN && navigate) {
            declareRunPage(p, parseFlags(params, { ...DEFAULT_FLAGS, crawler: undefined }).crawler)
              // probeTag: DIAG(probe), temporary — a no-op without `?probe`
              .then((page) => send(res, 200, probeTag(withServerMarker(page), req), "text/html;charset=utf-8", { ...NEGOTIATED, "cache-control": "no-cache" }))
              .catch((e) => { if (!res.headersSent) send(res, 500, String((e && e.stack) || e), "text/plain"); });
            return;
          }
        }
        // else fall through to the raw-bytes handler below
      }

      // a platform BUNDLE → rebuild if stale, but only when the platform is a
      // real distro checkout (a node_modules platform has no sources to rebuild).
      // The list is bundle-freshness's BUNDLES. The Mac app's bundles are not
      // among them: the app carries its own, built in when it is built.
      if (canRebuildBundles && BUNDLES.some((b) => p === platURL(b.out) || p === "/" + b.out)) {
        const bundleRel = p.startsWith(PLAT) ? p.slice(PLAT.length) : p.slice(1);
        try { rebuildStale(PLATFORM_DIR, { only: [bundleRel] }); } catch (e) { console.error("bundle rebuild failed:", e.message); }
      }

      // otherwise: a static file in whichever mount owns this url
      const hit = mounts.resolve(p);
      if (!hit) return send(res, 403, "forbidden", "text/plain");
      if (existsSync(hit.abs) && statSync(hit.abs).isFile()) {
        if (hit.abs.endsWith(".html")) return send(res, 200, withServerMarker(readFileSync(hit.abs, "utf8")));
        return sendFile(req, res, hit.abs);
      }
    } catch (e) {
      return send(res, 500, String((e && e.stack) || e), "text/plain");
    }
    send(res, 404, `not found: ${p} → ${mounts.resolve(p)?.abs ?? "(no mount)"}`, "text/plain");
  }

  // the WebSocket upgrade listener — proxy traffic only (Declare needs no socket)
  function upgrade(req, socket, head) {
    const route = proxy.match(req.url);
    if (route) return proxy.forwardUpgrade(req, socket, head, route);
    socket.destroy();
  }

  return { handler, upgrade, mounts, proxy, buildCache, watch, describeMounts, toolchain, identity: describeIdentity };
}
