// test/probe/neutral-rt.js — a page's way in, for a browser test that runs on either runtime: the
// program booted by the page host (browser/host-client.js bootHost: the engine when the page asks
// for it, as the dev server's pages do with window.__declareEngine), and the services every runtime
// shares — the reactive core's settle, the focus service, a view's element.
export { settle, kernelReady } from "../../runtime/dist/reactive.js";
export { Focus } from "../../runtime/dist/focus.js";
export { elementOfView } from "../../runtime/dist/view-facts.js";
import { bootHost } from "../../browser/host-client.js";
/** Boot `program` in `host` (a box of the page's), as a page would. */
export async function boot(program, host) { return bootHost({ program, host }); }
