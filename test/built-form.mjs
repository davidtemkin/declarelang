// The suites that compile a program and run it, run again on what a BUILD of it carries:
//
//   node --import ./test/built-form.mjs test/overlays.test.mjs
//
// A build replaces every formula, method and script with a compiled function, minified, and ships the
// program as compacted JSON. Whatever the runtime decides from a body's text it can then no longer
// decide: the dialog whose buttons lay outside it was right in every test, all of which ran the text.
// Here a test's own `compileProgram` answers with the built form, made by the build's own steps.
import { registerHooks } from "node:module";

const WRAPPER = new URL("./built-compile.mjs", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context);
    return r.url.endsWith("/compiler/dist/declarec.js") && /\/test\/[^/]+\.mjs$/.test(context.parentURL ?? "") && context.parentURL !== WRAPPER ? { ...r, url: WRAPPER } : r;
  },
});
