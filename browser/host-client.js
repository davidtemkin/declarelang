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
import { mapUrl } from "../runtime/dist/asset-base.js";
import { observe } from "../runtime/dist/reactive.js";
import { CanvasBackend } from "../runtime/dist/canvas-backend.js";

/**
 * @param cfg {{
 *   program: object,             // the compiled main program — the OBJECT form (never text)
 *   backend?: "DomBackend"|"CanvasBackend",
 *   pageWeight?: number, sourceLines?: number,
 *   seeds?: Record<string,string>,        // { <demo>: editorSeedSource, __page__: rawPageSource }
 *   islandBase?: string,                  // abs URL of the page program's folder; an island with no seed fetches <islandBase><program>.declare on demand
 *   compile?: (source: string, name: string) => Promise<{program:object}|{report:string}|null>,  // live recompile (server/in-browser); null = keep last
 *   canCompile?: boolean,        // false: no compiler on this host (a production build) — an island with no artifact is an error, not a retry
 *   location?: string,           // initial app.location when it is NOT in the URL fragment — the host's ?view= → initial-location translation (docs/system-design/location.md §4); a real fragment still wins
 *   dataBase?: string,           // abs/page-relative URL of the VIEWED program's directory: a source page's <base> points at the Viewer, so the island's relative DataSource urls (its data lives beside its file) are re-based here via the transport seam
 *   assetBase?: string,          // the same rule for the island child's BITMAPS and web FACES (asset-base.ts): a "__"-named live-edit island (the Viewer's edit pane) has no path of its own, so the host states the viewed program's directory. A named island derives its own from islandBase.
 * }}
 */
/** The page's handle on an app it booted (`boot()` resolves to it). */
const TENANTS = new WeakMap();
export function tenantOf(app) { return TENANTS.get(app) ?? null; }

/** THE ENGINE (runtime/src/engine; docs/system-design/engine.md): the program on the engine,
 *  drawn by the DOM's own renderer or the canvas backend, with the engine's `__declare`. */
export async function bootEngineHost(cfg) {
  const [{ bootEnginePage }, { engineBridge }, { objectOf }, { provideIslandPrograms, remountIsland, onTenantMounted }, { rootOf }, { assetBaseFor }] = await Promise.all([
    import("../runtime/dist/engine/page.js"), import("../runtime/dist/engine/bridge.js"), import("../runtime/dist/engine/objects.js"),
    import("../runtime/dist/engine/islands.js"), import("../runtime/dist/engine/store.js"), import("../runtime/dist/asset-base.js"),
    import("../runtime/dist/engine/all-classes.js")]);
  const backend = cfg.backend === "CanvasBackend" ? new CanvasBackend() : undefined;
  const host = cfg.host ?? document.getElementById("host") ?? document.body;
  // (the program's own folder: its bitmaps, faces and islands' default; a host that shows another
  // program's file — the Viewer — names that file's folder as the base its island children read)
  const given = cfg.mainAssetBase || cfg.assetBase || null;
  const base = given === null ? null : new URL(given, document.baseURI).href;
  const seeds = cfg.seeds ?? {};
  let app = null;
  // `compile` hot-swaps for the real one once a static host warm-loads it (as bootHost's)
  let compile = cfg.compile ?? null;
  provideIslandPrograms(async (name, island) => {
    // beside the program that names it: the page's own islands, the page program's folder; an
    // island in a tenant, that tenant's
    // (islands mount as the program boots: before it is the page's, any island is the page's own)
    const owner = objectOf(rootOf(island));
    const ownBase = app === null || owner === app ? null : assetBaseFor(owner);
    const dir = ownBase ? new URL(".", ownBase).href : null;
    const assetBase = name.startsWith("__") ? (base ?? null) : new URL(name + ".declare", new URL(dir ?? cfg.islandBase ?? base ?? document.baseURI, document.baseURI)).href;
    if (dir === null && typeof cfg.prewarm === "function") {
      const warm = await cfg.prewarm(name).catch(() => null);
      if (warm?.program) return { program: warm.program, assetBase };
    }
    if (name.startsWith("__") && seeds[name] == null) return null;
    if (compile === null || cfg.canCompile === false) {
      console.error(`[Declare] island '${name}' names a program this build did not compile — a build compiles the programs its islands name as literals; a computed name is declared at the top of the program: ship [ islands = ["${name}"] ] — then rebuild`);
      return null;
    }
    let src = dir === null ? seeds[name] : undefined;
    if (src == null) {
      const from = dir ?? cfg.islandBase;
      if (!from) return null;
      const res = await fetch(mapUrl(new URL(name + ".declare", new URL(from, document.baseURI)).href), { cache: "no-cache" }).catch(() => null);
      if (res === null || !res.ok) { console.error(`[Declare] island '${name}': no such program (${from})`); return null; }
      src = await res.text();
      if (dir === null) seeds[name] = src;
    }
    const out = await compile(src, name, dir);
    return out?.program ? { program: out.program, assetBase } : null;
  });
  // (islands mount as the program boots: a tenant mounted before live editing is installed waits)
  let live = null;
  const early = [];
  onTenantMounted((child, box, undo) => { if (live === null) early.push([child, box, undo]); else { live.watchChild(child, box, undo); live.watchAll(); } });
  const root = await bootEnginePage(cfg.program, host, backend, {
    provides: cfg.provides, onPost: cfg.onPost, onNavigate: cfg.onNavigate, location: cfg.location,
    // (an address the program opens is relative to the program, as its assets are — App.openURL;
    // without a stated folder, the page's base, which a page sets to its program's)
    navBase: cfg.mainAssetBase ? new URL(cfg.mainAssetBase, document.baseURI).href : null,
    assetBase: cfg.mainAssetBase ? new URL(cfg.mainAssetBase, document.baseURI).href : null, dataBase: cfg.dataBase ? new URL(cfg.dataBase, document.baseURI).href : base,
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
