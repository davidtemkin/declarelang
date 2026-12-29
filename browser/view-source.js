// browser/view-source.js — the Viewer as a page: library/platform-apps/viewer/ booted on one
// `.declare` file, seeded with what highlight() made of it, through the host→app seed channel
// (cfg.seeds → app.demoSources). Part of the boot bundle; browser/boot-source.js is the page's
// own script, and calls it.
import { bootEngineHost as bootHost } from "./host-client.js";
import { hydrateProgram } from "../runtime/dist/hydrate.js";
import { registerServiceWorker } from "./register-sw.js";
import { loadCompiler, ensureLibrary, loadLibraryOnce } from "./compiler-client.js";
import { loadBuild } from "./prewarm-cache.js";
import { prewarmedEntry } from "./prewarm-manifest.js";

const ROOT = new URL("../", import.meta.url);

/** Show `target` (an absolute URL) in the Viewer, on the tab `mode` ("" — its own default). `raw`
 *  and `index` are promises the page started before this module was here: the file's text, and what
 *  it answers a reader (highlight.js readerAnswer); `held`, the files that read, by address. */
export async function viewSource({ target, mode, raw: rawP, index: indexP, held }) {
  registerServiceWorker();
  const host = document.getElementById("host");
  try {
    // THE COMPILER IS FOR THE EDIT TAB, and is fetched when that first compiles: over a megabyte
    // on the wire, which a page opened to be read must not wait behind.
    let clientP = null;
    const compiler = () => (clientP ??= loadCompiler().then(ensureLibrary));

    // The viewer app itself: LOAD ITS BUILD (bundles/cache/ — the committed
    // precompiled artifact), so a reader/source tab paints with NO compiler
    // download. The manifest says whether that build exists, at no request cost;
    // an absent or malformed artifact falls through to compiling the viewer
    // source. NOTE the two paths on this one page, which is the clearest example
    // of why they are separate questions: the VIEWER is a build, and the file it
    // is displaying is source, fetched raw above.
    // The `__declareServer` guard is belt-and-braces: this module is reached only
    // through the service worker, which boot-uniform does not register under the
    // dev server — so today it cannot run there. It states the same rule
    // boot-uniform states anyway, so that if this module is ever reached on the
    // dev server it resolves the viewer's SOURCE rather than serving a build an
    // edit to the viewer would not show up in.
    const VIEWER_MAIN = "library/platform-apps/viewer/viewer.declare", VIEWER_PROPS = { render: "dom" };
    let program = null;
    const wantBuild = !window.__declareServer && prewarmedEntry(VIEWER_MAIN, VIEWER_PROPS) !== null;
    const warm = wantBuild
      ? await loadBuild({ root: ROOT, relMain: VIEWER_MAIN, kind: "run", props: VIEWER_PROPS, fetchImpl: fetch })
      : null;
    if (warm) {
      // the artifact's program OBJECT: instantiated directly, no parse (host-client buildApp)
      program = hydrateProgram(warm.programJson);
    } else {
      const viewerSrc = await fetch(new URL("library/platform-apps/viewer/viewer.declare", ROOT), { cache: "no-cache" })
        .then((r) => { if (!r.ok) throw new Error(r.status + " fetching the code viewer"); return r.text(); });
      // (compiled as its own file: its includes and `./` paths are read from its folder, not this page's)
      const out = await (await compiler()).compileProgram(viewerSrc, { mainId: new URL(VIEWER_MAIN, ROOT).href });
      if (!out.program) {
        // The compile's own rendered report — the ONE renderer's output.
        return showError(host, out.report || "the code viewer failed to compile");
      }
      program = out.program;
    }
    // The prose/code SEGMENTS the viewer renders, the file's line count (and the whole app's), and
    // where each class lives; __raw__ = the verbatim file (the plain-text toggle — segments can't
    // reconstruct it faithfully); __path__ = the tree-relative path shown in the head. The viewer
    // reads them off app.demoSources.
    const [raw, { segments, ...index }] = await Promise.all([rawP, indexP]);
    const relPath = new URL(target).pathname.replace(new URL(ROOT).pathname, "");
    // What this page has read already, for the compiler: an edit changes the file shown and no
    // other, and asking for the rest again is a round trip each, for every keystroke's compile.
    // (by address, and by path from the root: compile-browser.ts names a file either way)
    const files = Object.fromEntries(Object.entries(held).flatMap(([u, t]) => [[u, t], ...(u.startsWith(ROOT.href) ? [[u.slice(ROOT.href.length), t]] : [])]));
    const viewedDir = new URL(".", target).href;    // the file's own folder: where the program run in the edit pane resolves its paths
    document.title = (relPath.split("/").pop() || "source") + " — source";
    document.getElementById("wait")?.remove();   // (the page's own word that it is loading: service-worker.js sourcePageResponse)
    const app = await bootHost({
      program,
      // The `?viewer=reader|source|edit` request selects the opening tab; the host
      // translates it into the viewer's INITIAL location (docs/system-design/location.md §4).
      // A real URL fragment still wins, so a shared `…#source` deep link holds.
      location: mode,
      // The Viewer is an app like any other: its own paths resolve in its own folder,
      // wherever this page is (`mainAssetBase`). The file it shows runs in the edit pane,
      // an island with no file of its own, so the page states that program's folder
      // (`assetBase`): its data, bitmaps and web faces are read from beside the viewed file.
      mainAssetBase: new URL("library/platform-apps/viewer/", ROOT).href, assetBase: viewedDir,
      // (`__root__`: the deploy root as the Viewer addresses it — the paths it is seeded with,
      // and the files it follows to, are written from there)
      seeds: { __source__: JSON.stringify(segments), __raw__: raw, __path__: relPath, __root__: ROOT.href,
        __metrics__: JSON.stringify(index.metrics), __defs__: JSON.stringify(index.defs) },
      // the live-edit mode's recompile seam — the warm-loading client above,
      // reporting failure as `{ report }` so the viewer's diagnostics pane fills
      // (the edited text is the viewed file's: compiled as that file, so its includes and `./`
      // paths are read from its folder)
      compile: async (s) => {
       if (app) app.compiling = true;            // (the Viewer says it is loading while this lasts)
       try {
        // …but the file as it is, where the site ships its build, runs from that, and the
        // compiler comes while it is read, ready for the first edit
        if (s === raw) {
          const props = { render: "dom" };
          const ready = window.__declareServer || prewarmedEntry(relPath, props) === null ? null
            : await loadBuild({ root: ROOT, relMain: relPath, kind: "run", props, fetchImpl: fetch });
          if (ready !== null) {
            // …with the library files its compile read, all at once
            compiler().catch(() => {});
            for (const { id } of ready.closure?.entries ?? []) if (id.startsWith("library/") && files[id] === undefined) {
              fetch(new URL(id, ROOT), { cache: "no-cache" }).then((r) => (r.ok ? r.text() : undefined)).then((t) => { if (t !== undefined) files[id] = t; }).catch(() => {});
            }
            return { program: hydrateProgram(ready.programJson) };
          }
        }
        const o = await Promise.all([compiler(), loadLibraryOnce()]).then(([c, lib]) => c.compileProgram(s, { mainId: new URL(target).href, ...lib, files }));
        return o.program ? { program: o.program } : { report: o.report || "compile failed" };
       } finally { if (app) app.compiling = false; }
      },
    });
  } catch (e) {
    showError(host, (e && e.message) ? e.message : String(e));
  }
}

// A clean error panel over the host area — a broken/absent target shows why, not a blank page.
export function showError(host, msg) {
  document.getElementById("wait")?.remove();
  const p = document.createElement("div");
  p.setAttribute("role", "alert");
  p.style.cssText = "position:fixed;inset:0;margin:0;padding:24px;background:#1E1E20;color:#E8E8EA;"
    + "overflow:auto;box-sizing:border-box;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace";
  const h = document.createElement("div");
  h.textContent = "Declare — source view error";
  h.style.cssText = "font:600 15px/1.4 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#FF6B6B;margin:0 0 12px";
  const m = document.createElement("div");
  m.style.whiteSpace = "pre-wrap";
  m.textContent = String(msg);
  p.appendChild(h); p.appendChild(m);
  (host || document.body).appendChild(p);
  console.error("[Declare] " + msg);
}
