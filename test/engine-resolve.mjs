// the resolve hook test/engine-hooks.mjs registers: a TEST's import of the runtime's index, of its
// instantiate module, or of its island module, resolves to the engine's (runtime/dist/engine/instantiate*.js). Imports
// from inside the runtime itself are never redirected: the engine's modules import the real ones.
const ENGINE = {
  "/runtime/dist/index.js": new URL("../runtime/dist/engine/instantiate.js", import.meta.url).href,
  "/runtime/dist/instantiate.js": new URL("../runtime/dist/engine/instantiate-module.js", import.meta.url).href,
  "/runtime/dist/island.js": new URL("../runtime/dist/engine/island-module.js", import.meta.url).href,
  "/runtime/dist/boot-check.js": new URL("../runtime/dist/engine/boot-check-module.js", import.meta.url).href,
  "/runtime/dist/inspect.js": new URL("../runtime/dist/engine/inspect-module.js", import.meta.url).href,
  "/runtime/dist/profile.js": new URL("../runtime/dist/engine/profile-module.js", import.meta.url).href,
  "/runtime/dist/spring.js": new URL("../runtime/dist/engine/spring-module.js", import.meta.url).href,
  "/runtime/dist/state.js": new URL("../runtime/dist/engine/state-module.js", import.meta.url).href,
  "/runtime/dist/replicate.js": new URL("../runtime/dist/engine/replicate-module.js", import.meta.url).href,
};
export async function resolve(spec, ctx, next) {
  const r = await next(spec, ctx);
  if ((ctx.parentURL ?? "").includes("/runtime/dist/")) return r;
  for (const [tail, url] of Object.entries(ENGINE)) if (r.url.endsWith(tail)) return { ...r, url, shortCircuit: true };
  return r;
}
