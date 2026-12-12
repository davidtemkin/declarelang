// The Inspector over a program on the engine: the engine's `Inspect` in body scope, the
// Inspector's program booted on the engine as a chrome program in its own fixed overlay, beside
// the subject. Engine modules only — a package built for the engine with `ship [ inspector = true ]`
// carries this, and none of the object model (inspector-boot.js hands an engine subject here).

import { bootEnginePage } from "../runtime/dist/engine/page.js";
import { setEngineInspectionTarget, EngineInspect } from "../runtime/dist/engine/inspect-service.js";
import { addBodyServices } from "../runtime/dist/expr.js";
import { objectOf } from "../runtime/dist/engine/objects.js";
import { provideEvalParser } from "../runtime/dist/evaluate-core.js";
import { loadCompilerInline, ensureLibrary } from "./compiler-client.js";

const ROOT = new URL("../", import.meta.url);

let mounted = null;

// The Inspector's program compiled ahead (a package's programs/<hash>.json), when the build
// carries it: otherwise it compiles itself from source, the compiler being there.
let provided = null;
export function provideInspectorProgram(load) { provided = load; }

/** Mount (or reveal, re-targeted) the Inspector over `subject`. `origin`: the subject's root on the
 *  page — {0,0} for a top-level app, an island's box for an embedded one. */
export async function openEngineInspector(subject, origin = undefined) {
  if (mounted !== null) {
    setEngineInspectionTarget(subject, origin);
    mounted.app.shown = true;
    mounted.app.sel = "app";
    mounted.app.selAttr = "";
    return mounted.app;
  }
  const host = document.createElement("div");
  host.id = "declare-inspector";
  host.style.cssText =
    "position:fixed;inset:0;z-index:2147483000;pointer-events:none;" +
    "font:13px/1.4 ui-sans-serif,system-ui,sans-serif";
  document.body.appendChild(host);
  // the subject named, and the service in scope, before the Inspector's first settle
  setEngineInspectionTarget(subject, origin);
  addBodyServices({ Inspect: EngineInspect });
  // the evaluate strip reads view literals: the parser, when the compiler is aboard
  const parserReady = loadCompilerInline().then(ensureLibrary).then((c) => { provideEvalParser(c.parseProgram); return c; });
  let program;
  if (provided !== null) { parserReady.catch(() => {}); program = await provided(); }
  else {
    const [client, src] = await Promise.all([
      parserReady,
      fetch(new URL("library/platform-apps/inspector/inspector.declare", ROOT), { cache: "no-cache" })
        .then((r) => { if (!r.ok) throw new Error(r.status + " fetching the Inspector"); return r.text(); }),
    ]);
    const out = await client.compileProgram(src);
    if (!out.program) throw new Error("Inspector failed to compile: " + (out.report || ""));
    program = out.program;
  }
  const app = objectOf(await bootEnginePage(program, host, undefined, { chrome: true }));
  mounted = { app, host };
  window.__inspector = app;
  return app;
}

export function closeEngineInspector() {
  if (mounted !== null) mounted.app.shown = false;
}

/** The toggle: ⌥⌘D anywhere (unless the program took the press), and open at once when the page's
 *  address carries `?inspector`. */
export function wireEngineInspector(subject) {
  addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    if (e.altKey && e.metaKey && (e.key === "d" || e.key === "D" || e.code === "KeyD")) {
      e.preventDefault();
      if (mounted !== null && mounted.app.shown) closeEngineInspector();
      else openEngineInspector(subject).catch((err) => console.error("[Declare] Inspector:", err));
    }
  });
  if (new URLSearchParams(location.search).has("inspector")) {
    openEngineInspector(subject).catch((err) => console.error("[Declare] Inspector:", err));
  }
}
