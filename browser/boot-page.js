// browser/boot-page.js — boot ONE program as THIS page.
//
// The page boot: the program is in hand, and this makes it the page — the
// app-relative data and asset base, the demo editors the page names, the
// live-edit compile (through the lazily fetched compiler, only if an editor
// ever publishes an edit), and the host client that gives a running app its
// URL and history, its islands, and its title. Nothing here resolves a program
// or talks to a distro: no artifact ladder, no caches, no service worker, no
// launcher, no server. That is browser/boot-uniform.js's job — the distro's
// resolver — which calls this once it knows the program. A production build
// (tools/declarec.mjs) carries this module and nothing above it: a deployed
// app has no artifacts to load, no worker file, no server to ask. It is the ONE page
// boot, so a build and a development page cannot come to differ in how they start.
//
// Relative imports resolve against THIS module's URL (…/browser/) → subpath-portable.
import { bootEngineHost, tenantOf } from "./host-client.js";
import { loadCompiler, ensureLibrary, COMPILER_ABOARD } from "./compiler-client.js";
import { provideTransport } from "../runtime/dist/data.js";
import { provideAssetBase, mapUrl } from "../runtime/dist/asset-base.js";

// ── Stage instrumentation (always on — performance.mark/measure is ~free) ────
export { perfStage, perfDone } from "./boot-perf.js";
export { errorPanel } from "./boot-panel.js";
import { errorPanel } from "./boot-panel.js";
import { perfStage, perfDone } from "./boot-perf.js";

/**
 * @param cfg {{
 *   main: string,                  // the program's URL, relative to the page — its directory is what its
 *                                  //   data, assets and islands' programs resolve against, whether or not the file itself is served
 *   program: object,               // the compiled program OBJECT — parsed, checked, its dependencies applied
 *                                  //   (a build's, an artifact's, a compile's): instantiated, never parsed here
 *   pageSource?: string|null,      // the program's raw text, for the seeds (`__page__`); the build has none
 *   backend?: "DomBackend"|"CanvasBackend",   // (render=gpu boots through runtime/dist/gpu/shell.js)
 *   host?: HTMLElement, location?: string, provides?: object,
 *   pageWeight?: number, sourceLines?: number,
 *   compile?: (src: string, origin: URL) => Promise<object|null>,
 *                                  // a live edit's compile, when the host has its own (the dev server's);
 *                                  //   default: the external compiler, fetched on first use
 *   prewarm?: (programUrl: URL, name: string) => Promise<object|null>,
 *                                  // an island's program from a build already made: the distro's
 *                                  //   artifacts (boot-uniform), a package's programs/ (declarec);
 *                                  //   default: none — an island compiles through `compile`
 *   path?: string,                 // the boot path's name for the perf summary ("site", "prewarm", …)
 * }}
 * @returns the App, or null after the error panel
 */
export async function bootPage(cfg) {
  const mainUrl = new URL(cfg.main, location.href);
  const mainDir = new URL(".", mainUrl);                          // app-relative data, assets and islands resolve here
  // The app-relative data rule (docs/system-design/location.md §9), made true in the
  // LIVE browser: a relative DataSource url resolves against the PROGRAM's directory
  // — the same base diskDataResolver (Node crawl) and boot-extract (browser crawl)
  // already use. The platform default (page-relative fetch) only agrees when the
  // page IS the program URL; the root index.html boots this same app from the repo
  // root, where "language.json" would otherwise resolve a level too high.
  // Resolve relative data urls against the PROGRAM's directory — and pass
  // `init` through: the transport contract is (url, init), and dropping the
  // second argument silently degraded every DataSource POST/PUT to a bare
  // GET (found 2026-07-30 by the network-browser transport tests).
  // …through the URL map last: a package serves what its program declared in
  // `ship [ files = [ … ] ]` from its own folder, whatever address the program asked for
  provideTransport((url, init) => fetch(mapUrl(new URL(url, mainDir).href), init));
  // The same correction for BITMAPS: an <img src> resolves against the
  // document, so a relative `source` meant the entry page's directory while
  // the app's DataSources already meant the program's. One base, both.
  provideAssetBase(mainDir.href);

  // Live-edit compile ("Edit this page" + island previews): the compiler is fetched
  // the first time an editor publishes or an island has no build — never on the path
  // to first paint. A NAMED island compiles as ITS OWN file — the origin its relative
  // paths mean: an `include [ "…" ]` beside it resolves beside it, exactly as `verify`
  // reads the same file on disk. The "__"-named live-edit channels have no file and
  // keep the page as their origin. An island's `program` is a path relative to the
  // program that names it, like any address in a program: the page's own islands
  // resolve against the page program's directory, and an island inside an embedded
  // app against THAT app's (`dir`).
  const islandBase = mainDir.href;                                // where an island's program is fetched from
  const liveCompile = async (src, name, dir = null, at = null) => {
    try {
      // (`at`: the address the runtime worked out for an island's program — islands.ts tenantBaseOf)
      const origin = at ? new URL(at) : name && !name.startsWith("__") ? new URL(name + ".declare", dir || islandBase) : mainUrl;
      // The host's own compile when it has one (the dev server's); else the
      // external compiler. Either way a PROGRAM (compileProgram: parsed,
      // checked, deps applied), so the page instantiates it with no parser.
      const out = cfg.compile
        ? await cfg.compile(src, origin)
        : await loadCompiler().then(ensureLibrary).then((c) => c.compileProgram(src, { mainId: origin.href }));
      // Success is a program; a compile FAILURE hands back { report } so an editing
      // surface can show the diagnostic (the contract host-client documents and the
      // codeviewer host already honors). null stays "compiler not warm — no change".
      return out.program ? { program: out.program }
           : out.report != null ? { report: out.report } : null;
    } catch { return null; }
  };

  // The page's own source, for "Edit this page". An island's program is compiled
  // ON DEMAND: the host fetches its source from `islandBase` the first time that
  // island goes live — the in-process echo of browse-to-run, no manifest.
  const seeds = { __page__: cfg.pageSource ?? null };

  // An island's program from a build the distro ships, when the host has one to
  // offer (boot-uniform, a site page); a deployed app has none, and its islands
  // compile through `compile`.
  const prewarmChild = cfg.prewarm
    ? async (name, at) => { try { return await cfg.prewarm(at ? new URL(at) : new URL(name + ".declare", islandBase), name); } catch { return null; } }
    : async () => null;

  const sRender = perfStage("render");
  // THE PROGRAM, ON THE ENGINE (runtime/src/engine; docs/system-design/engine.md), drawn by the DOM's
  // own renderer or the canvas backend, with the engine's `__declare`.
  let app;
  try {
    // (a build carries one renderer, and says which: build-flags.d.ts)
    const canvas = typeof __DECLARE_RENDERER__ !== "undefined" ? __DECLARE_RENDERER__ === "CanvasBackend"
      : cfg.backend === "CanvasBackend" || new URL(location.href).searchParams.get("render") === "canvas";
    app = await bootEngineHost({ ...cfg, backend: canvas ? "CanvasBackend" : undefined, mainAssetBase: mainDir.href,
      seeds, islandBase, compile: liveCompile, prewarm: prewarmChild,
      // a host with its own compile (the dev server) or the compiler bundle aboard can produce any
      // program; a production build can produce none
      canCompile: !!cfg.compile || COMPILER_ABOARD });
  } catch (e) {
    // A RUNTIME boot failure gets a banner, never a blank page with an empty
    // console — the one outcome a page must never produce (field report
    // 2026-08-21: all five builders saw it). The distro's boot replaces this
    // panel with the error PAGE (boot-uniform showError); a build has no
    // compiler to raise one, so the panel is what it shows.
    console.error("[Declare] boot failed:", e);
    const msg = "boot failed — the program compiled but did not come up:\n\n" + ((e && e.stack) || e);
    if (cfg.onError) return cfg.onError(msg, mainUrl.href);
    errorPanel(msg);
    return null;
  }
  sRender.end();
  // The number every stage leads to: the first frame the compositor PAINTS
  // after render (double-rAF — the second callback runs after the first
  // frame's paint has been committed).
  const sFrame = perfStage("first-frame");
  requestAnimationFrame(() => requestAnimationFrame(() => { sFrame.end(); perfDone(cfg.path ?? "page"); }));
  return tenantOf(app) ?? app;                                     // the page's handle on the app (host-client)
}

