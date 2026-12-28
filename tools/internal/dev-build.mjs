// tools/internal/dev-build.mjs — WHAT MAY DIFFER between a program's development page and its
// production build. All of it is here: anything not on this list is the same in both.
//
// The two are one path. A build is a page written by the shell every host's page is written by
// (browser/serve-core.js), booted by the boot every host uses (browser/boot-page.js), over the same
// runtime modules. What a build does otherwise is one of the entries below, and each keeps one rule:
// PRODUCTION EQUALS DEVELOPMENT BUT FOR WHAT THE DEVELOPER IS TOLD, and for what is carried.
//
// test/dev-build.test.mjs holds the code to the list: a flag, a production-only line, a module or a
// step that is not here fails it. test/dev-build-walk.mjs uses the two side by side; it is run when
// something in WALKED_FOR changes (the same test says so).

/** The build flags of a Mac bundle, the app's own and a program's built app: the kernel is the one linked
 *  into the app. (The rest are not set, and read as development: a Mac app carries the whole runtime.) */
export const macFlags = () => ({ __DECLARE_KERNEL__: '"native"' });

/** THE BUILD FLAGS of a web bundle (runtime/src/build-flags.d.ts says what each is), for the
 *  development page's bundle (build-boot.mjs) and a production build (declarec.mjs). `undefined`:
 *  not defined, which reads as development. Both bundles take their flags from here. */
export function webFlags(bundle, o = {}) {
  const build = bundle === "build";
  const flags = {
    // the same in both
    __DECLARE_DEV_SWITCHES__: o.marks === true,          // (a measurement build stamps its boot's marks; never a deploy)
    __DECLARE_NATIVE_KERNEL__: false,
    // THE KERNEL RIDES INSIDE THE BUNDLE (base64). A sibling file saved ~3 KB gzipped but cost a
    // request before first paint: one round trip on a real network (a real iPad over Wi-Fi,
    // 2026-09-18: +50–150 ms on every app's startup).
    __DECLARE_INLINE_KERNEL__: true,
    __DECLARE_KERNEL__: o.kernel ?? "wasm",
    // what the build was asked to carry; a development page carries all of it, and asks as it runs
    __DECLARE_JS_KERNEL__: build ? false : undefined,    // the debugging kernel and its switch
    __DECLARE_ACCESSIBILITY__: build ? o.accessibility : undefined,
    __DECLARE_RENDERER__: build ? o.renderer : undefined,
    // what a developer is told (PRODUCTION_ONLY, below)
    __DECLARE_PRODUCTION__: build ? o.debug !== true : undefined,
  };
  return Object.fromEntries(Object.entries(flags).filter(([, v]) => v !== undefined).map(([k, v]) => [k, JSON.stringify(v)]));
}

/** EVERY LINE OF THE RUNTIME THAT ASKS WHETHER THIS IS PRODUCTION: how many in each file, and what a
 *  build leaves out there. Each is something a developer is told, and nothing else. */
export const PRODUCTION_ONLY = {
  "runtime/src/reactive.ts": [2, "the loop a cycle error names, and where the author wrote the view an error is about"],
  "runtime/src/declare-name.ts": [2, "a JavaScript class's own name, and where a class was declared, for reports"],
  "runtime/src/engine/rules.ts": [1, "the warning that a handler read a platform value from before its own writes"],
  "runtime/src/engine/place-pass.ts": [1, "the report of a view measured from content that has no length"],
  "runtime/src/runtime-metrics-core.ts": [1, "which kind of build this is, for RuntimeMetrics to say"],
  "runtime/src/classes/view.ts": [1, "the report of an accessibility role, given in createView's props, whose contract the view does not keep"],
};

/** THE STEPS a build takes that a development page does not: what each changes, and where it is done. */
export const STEPS = {
  capabilities: ["compiler/src/capabilities.ts", "a module the program does not reach is a stand-in made from its exports; each is listed there with what brings it aboard"],
  classes: ["tools/declarec.mjs", "only the built-in classes the program uses are aboard (engine/classes.ts); one it names only as it runs is refused on every page alike (engine/lower.ts mayMake)"],
  bodies: ["runtime/src/expr.ts", "bodies and scripts are functions in the bundle, each named in the program by a token, not text compiled as the page runs; what a body reads and uses is told by the program, never by its text"],
  compact: ["runtime/src/hydrate.ts", "the program is JSON without its empty fields, put back as it is read; without source positions, unless the Inspector is aboard"],
  "error-codes": ["tools/internal/error-codes.mjs", "an error's sentence is its code and its values; `declare-help` gives the sentence back"],
  minify: ["tools/declarec.mjs", "names inside the bundle are shortened, class names too: nothing asks for one but a report (declare-name.ts)"],
  "ready-made": ["tools/declarec.mjs", "the islands' programs, shipped files and the Inspector are files beside the page, where a development page asks a host for them; an island's program compiles in the page only when the package ships the compiler, and one the program does not declare is refused on every page alike (engine/boot.ts islandPermitted)"],
  "page-title": ["tools/declarec.mjs", "until the program says its name the page is called `todo`, not `todo · Declare`"],
  early: ["tools/declarec.mjs", "the page asks for its first fonts itself, and the bundle's first line has the browser compile it as it arrives"],
  hosting: ["browser/boot-uniform.js", "what finds and compiles a program, keeps it in a cache, and answers ?viewer and ?sizes (the Viewer's Sizes tab has nothing to show in a build) is the development page's alone: a build has its program in hand"],
};

/** What an entry declarec writes may import: the program's parts, given to the one boot. */
export const ENTRY_IMPORTS = ["browser/boot-page.js", "browser/compiler-client.js", "browser/inspector-boot.js",
  "runtime/dist/hydrate.js", "runtime/dist/expr.js", "runtime/dist/asset-base.js"];   // (and the classes the program uses)

/** THE FILES THAT DECIDE A DIFFERENCE: the walk (test/dev-build-walk.mjs) is run again when one changes. */
export const WALKED_FOR = ["tools/internal/dev-build.mjs", "tools/declarec.mjs", "tools/internal/error-codes.mjs", "compiler/src/capabilities.ts",
  "runtime/src/stand-in.ts", "runtime/src/hydrate.ts", "browser/boot-page.js", "browser/host-client.js", "browser/boot-uniform.js", "browser/serve-core.js"];
