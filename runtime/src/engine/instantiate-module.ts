// engine/instantiate-module — runtime/dist/instantiate.js as a headless suite sees it under
// the headless suites (test/engine-resolve.mjs): everything that module exports, with `instantiate`
// on the engine (engine/instantiate.ts).
export * from "../instantiate.js";
export { instantiate } from "./instantiate.js";
import { createView } from "../classes/view.js";
import { handleOf } from "./objects.js";
/** `createViewIn(root, tag, parent, props)` (main's): a view of `tag` made in `parent`. */
export function createViewIn(_root: unknown, tag: string, parent: unknown, props?: Record<string, unknown>): unknown {
  return createView(handleOf(parent), tag, props);
}
