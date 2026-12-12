// browser/inspector-boot.js — mount the Declare Inspector over a running app.
//
// The Inspector is an ordinary Declare program (library/platform-apps/inspector/inspector.declare)
// that happens to be ABOUT another program. It runs on the engine beside its subject and reads it
// through the engine's `Inspect` (inspector-boot-engine.js, loaded when it is first wanted): the
// overlay covers the viewport with `pointer-events: none`, so only the Inspector's window and
// highlight take the pointer and the program being inspected stays fully usable.
//
// Relative imports, like every other boot module — subpath-portable.

// THE INSPECTOR'S PROGRAM, COMPILED AHEAD. On the distro the Inspector compiles itself from source
// when it opens — the compiler is there, and the source with it. A package that declares
// `ship [ inspector = true ]` carries neither unless it also ships the compiler, so its entry
// provides the Inspector as a program object built at build time (programs/<hash>.json), the way an
// island's arrives.
let provided = null;
let engineBoot = null;
const load = async () => {
  engineBoot ??= await import("./inspector-boot-engine.js");
  if (provided !== null) engineBoot.provideInspectorProgram(provided);
  return engineBoot;
};
export function provideInspectorProgram(fn) { provided = fn; engineBoot?.provideInspectorProgram(fn); }

/** Mount (or reveal) the Inspector over `subject`. `origin` is the subject's root-space position on
 *  the PAGE — {0,0} for a top-level app, the island's box for an embedded one. Idempotent, and
 *  re-targetable: called again with a different subject, the running Inspector re-points. */
export async function openInspector(subject, origin = undefined) {
  return (await load()).openEngineInspector(subject, origin);
}

export function closeInspector() { engineBoot?.closeEngineInspector(); }

/** A LIVE origin for an island box — read each time it is needed, because the box moves whenever
 *  anything scrolls. Viewport coordinates, matching the Inspector's own position:fixed overlay. */
export function originOfElement(el) {
  return () => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top }; };
}

/** Wire the toggle: ⌥⌘D anywhere, and auto-open when the page URL carries `?inspector`. Called by
 *  host-client once the subject app is mounted. */
export function wireInspector(subject) {
  load().then((m) => m.wireEngineInspector(subject)).catch((err) => console.error("[Declare] Inspector:", err));
}
