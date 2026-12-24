// instantiate — a program built and settled at once on the engine (engine/instantiate.ts), and a
// view of a tag made in a parent, as a script's `createView` makes one.
export { instantiate } from "./engine/instantiate.js";
import { createView } from "./classes/view.js";
import { handleOf } from "./engine/objects.js";
/** `createViewIn(root, tag, parent, props)`: a view of `tag` made in `parent`. */
export function createViewIn(_root, tag, parent, props) {
    return createView(handleOf(parent), tag, props, true);
}
//# sourceMappingURL=instantiate.js.map