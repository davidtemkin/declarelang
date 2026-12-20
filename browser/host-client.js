// browser/host-client.js — the shared client that boots a Declare host page in EITHER
// hosting mode from one code path:
//
//   • dynamic  — a Node dev server compiles the program and delegates live
//                recompiles to POST /compile (cfg.compile fetches it);
//   • static   — a committed precompiled artifact supplies the program;
//                cfg.compile is the in-browser compiler (or a no-op until it's wired).
// Either way the program arrives as an OBJECT — parsed, checked, its
// dependencies applied — and this module instantiates it; it never parses.
//
// The page passes a config; this module renders the app, seeds the Declare editors,
// wires the live demo previews (embedded child apps — no iframe), the whole-page
// editor, and the app→host navigation channel. Moving it out of the server's HTML
// template also kills the template-escaping traps that plagued the inline version.
//
// Relative import so the whole tree is subpath-portable (GitHub Pages project
// pages live under /<repo>/): resolved against THIS module's URL, not the page's.
import { installLiveEdit } from "./live-edit.js";
import { mapUrl, provideLibraryBase, libraryBaseNow } from "../runtime/dist/asset-base.js";
import { observe } from "../runtime/dist/reactive.js";
import { CanvasBackend } from "../runtime/dist/canvas-backend.js";

/**
 * @param cfg {{
 *   program: object,             // the compiled main program — the OBJECT form (never text)
 *   backend?: "DomBackend"|"CanvasBackend",
 *   pageWeight?: number, sourceLines?: number,
 *   seeds?: Record<string,string>,        // { <demo>: editorSeedSource, __page__: rawPageSource }
 *   islandBase?: string,                  // abs URL of the page program's folder; an island with no seed fetches <islandBase><program>.declare on demand
 *   compile?: (source: string, name: string, dir?: string|null, at?: string|null) => Promise<{program:object}|{report:string}|null>,  // live recompile (server/in-browser); null = keep last. `dir`: the folder of the tenant an island is in (null: the page's own); `at`: an island program's own address
 *   canCompile?: boolean,        // false: no compiler on this host (a production build) — an island with no artifact is an error, not a retry
 *   location?: string,           // initial app.location when it is NOT in the URL fragment — the host's ?view= → initial-location translation (docs/system-design/location.md §4); a real fragment still wins
 *   mainAssetBase?: string,      // the page program's own folder: every relative path it writes (assets and data alike) resolves there (asset-base.ts). Unset: the page's base, which a page sets to its program's.
 *   assetBase?: string,          // the folder of a "__"-named live-edit island (the Viewer's edit pane): it has no file of its own, so the host states the viewed program's folder, and the program run there resolves its paths in it. A named island's folder is its own program's (islands.ts tenantBaseOf).
 *   libraryBase?: string,        // where the class library is served (a library class's own files); unset: beside this module's folder
 * }}
 */
/** The page's handle on an app it booted (`boot()` resolves to it). */
const TENANTS = new WeakMap();
export function tenantOf(app) { return TENANTS.get(app) ?? null; }

/** THE ENGINE (runtime/src/engine; docs/system-design/engine.md): the program on the engine,
 *  drawn by the DOM's own renderer or the canvas backend, with the engine's `__declare`. */
export async function bootEngineHost(cfg) {
  const [{ bootEnginePage }, { engineBridge }, { objectOf }, { provideIslandPrograms, remountIsland, onTenantMounted, tenantBaseOf }, { rootOf }] = await Promise.all([
    import("../runtime/dist/engine/page.js"), import("../runtime/dist/engine/bridge.js"), import("../runtime/dist/engine/objects.js"),
    import("../runtime/dist/engine/islands.js"), import("../runtime/dist/engine/store.js"),
    import("../runtime/dist/engine/all-classes.js")]);
  // where this host has the class library: beside this module's folder (`browser/` and `library/`
  // are siblings in a distro, as `bundles/` and `library/` are), unless the page says (a package)
  if (cfg.libraryBase) provideLibraryBase(new URL(cfg.libraryBase, document.baseURI).href);
  else if (libraryBaseNow() === null) provideLibraryBase(new URL("../library/", import.meta.url).href);
  const backend = cfg.backend === "CanvasBackend" ? new CanvasBackend() : undefined;
  const host = cfg.host ?? document.getElementById("host") ?? document.body;
  // (the folder a live-edit island's program runs in: it has no file of its own, so a host that
  // shows another program's file — the Viewer — names that file's folder)
  // (the page program's own folder is another thing — `own`, below: taken for this one, a program
  // shown in the Viewer's edit pane on a static site read its data from the Viewer's folder)
  const given = cfg.assetBase || null;
  const base = given === null ? null : new URL(given, document.baseURI).href;
  // (the page program's own folder: where its relative paths resolve, and its islands' programs
  // are found — stated by the page, else the page's base)
  const own = cfg.mainAssetBase || cfg.islandBase || null;
  const pageBase = own === null ? null : new URL(own, document.baseURI).href;
  const seeds = cfg.seeds ?? {};
  let app = null;
  // `compile` hot-swaps for the real one once a static host warm-loads it (as bootHost's)
  let compile = cfg.compile ?? null;
  provideIslandPrograms(async (name, island) => {
    // An island's program is a path in the folder of the app that names it, and its own folder is
    // that program's: ONE rule, the runtime's (islands.ts tenantBaseOf), for where the program is
    // fetched from here and where its paths resolve once it runs. A live-edit channel (`__raw__`)
    // has no file: its source is seeded, and it runs in the folder the page states.
    // (islands mount as the program boots: before it is the page's, any island is the page's own)
    const owner = objectOf(rootOf(island));
    const pages = app === null || owner === app;
    const channel = name.startsWith("__");
    const at = channel ? null : tenantBaseOf(island, name) ?? new URL(name + ".declare", pageBase ?? base ?? document.baseURI).href;
    // (the folder an island inside a tenant compiles from; null: the page's own)
    const dir = pages || at === null ? null : new URL(".", at).href;
    const assetBase = channel ? (base ?? null) : null;
    if (dir === null && typeof cfg.prewarm === "function") {
      const warm = await cfg.prewarm(name, at).catch(() => null);
      if (warm?.program) return { program: warm.program, assetBase };
    }
    if (channel && seeds[name] == null) return null;
    if (compile === null || cfg.canCompile === false) {
      console.error(`[Declare] island '${name}' names a program this build did not compile — a build compiles the programs its islands name as literals; a computed name is declared at the top of the program: ship [ islands = ["${name}"] ] — then rebuild`);
      return null;
    }
    let src = dir === null ? seeds[name] : undefined;
    if (src == null) {
      if (at === null) return null;
      const res = await fetch(mapUrl(at), { cache: "no-cache" }).catch(() => null);
      if (res === null || !res.ok) { console.error(`[Declare] island '${name}': no such program (${at})`); return null; }
      src = await res.text();
      if (dir === null) seeds[name] = src;
    }
    // (`at`: the program's own address — a library path's is not its name joined to a folder)
    const out = await compile(src, name, dir, at);
    return out?.program ? { program: out.program, assetBase } : null;
  });
  // (islands mount as the program boots: a tenant mounted before live editing is installed waits)
  let live = null;
  const early = [];
  onTenantMounted((child, box, undo) => { if (live === null) early.push([child, box, undo]); else { live.watchChild(child, box, undo); live.watchAll(); } });
  const root = await bootEnginePage(cfg.program, host, backend, {
    provides: cfg.provides, onPost: cfg.onPost, onNavigate: cfg.onNavigate, location: cfg.location,
    // (the page program's folder: its assets, its data and the addresses it opens all resolve
    // there — asset-base.ts; without a stated folder, the page's base, which a page sets to its program's)
    navBase: pageBase, assetBase: pageBase,
  });
  app = objectOf(root);
  app.__setCompile = (fn) => { if (typeof fn === "function") compile = fn; };
  // LIVE EDITS (browser/live-edit.js), as the object model's boot has them: an editor's published
  // edit recompiled and put in its island, on the page's program and on every program an island holds
  live = installLiveEdit({
    app, host, compile: () => compile ?? (async () => null),
    renderChild: (box, r, name) => { void remountIsland(box, r.program, name, name.startsWith("__") ? (base ?? null) : null); },
    hasProgram: (r) => r != null && r.program != null, observe, isStopped: () => false, undo: [],
  });
  for (const [child, box, undo] of early.splice(0)) live.watchChild(child, box, undo);
  live.watchAll();
  // the host→app seed channel (interim, as the object model's boot): every editor seeds from it
  app.demoSources = seeds;
  // (top-level only: an embedded program owns its box, not the page's debug handles — nor the
  // Inspector, which is the page program's tool)
  if (window.__app === app) {
    window.__declare = engineBridge(app);
    import("./inspector-boot.js").then((m) => m.wireInspector(app)).catch(() => {});
  }
  if (host.__declareTenant) TENANTS.set(app, host.__declareTenant);
  return app;
}
/** Boot a program on the page (every host page's one entry): the engine. */
export async function bootHost(cfg) { return bootEngineHost(cfg); }
