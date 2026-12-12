// engine/instantiate — main's `instantiate(program)` on the engine: the program built and settled at
// once (the kernel loaded now, as main's is), its App answered as the script sees it. What the
// headless suites call (test/engine-hooks.mjs serves this module in place of
// runtime/dist/index.js).

import type { Element, Program } from "../parser.js";
import { bootProgramNow } from "./boot.js";
import { objectOf, handleOf, provideAttach, classValue } from "./objects.js";
import { engineBridge } from "./bridge.js";
import { rootOf } from "./store.js";
import { pathOf } from "../node-path.js";
import { useRenderer } from "./host.js";
import { objectRenderer } from "./renderer.js";
import { realize } from "./build.js";
import { settle } from "../reactive.js";
import "./all-classes.js";
import "./inspect-scope.js";
import { currentStartingHost, currentHostProvides } from "../starting-host.js";
import { provideHostValue } from "../classes/app.js";
import { DomBackend } from "../dom-backend.js";
import { wireSemantics } from "./semantics.js";
import { View as ViewClass } from "../classes/view.js";
import { mountEnginePage } from "./page.js";
import type { RenderBackend } from "../backend.js";

export * from "../index.js";
export { deferralProblems, deferralStats } from "./deferral.js";
export { linkIslandTenant, islandProvisionsOf as islandProvisions } from "./islands.js";
// the runtime's own entries, answered by the engine: a program built (main's buildProgram — not yet
// shown anywhere), and the bridge a tool asks of it
export { engineBridge as bridgeFor } from "./bridge.js";
// the introspection entries, answered over the engine's views (main's inspect.ts names)
export { explain } from "./bridge.js";
import { builtIn } from "./describe.js";
/** The methods a program can call on an instance of the built-in class `name`, up its bases (its
 *  `$`-names are the runtime's own), or null: no such class — what the compiler's method table
 *  (runtime-methods.ts) is pinned against. */
export function runtimeMethodNames(name: string): Set<string> | null {
  const c = builtIn(name);
  if (c === undefined) return null;
  const out = new Set<string>();
  for (let x: typeof c | null = c; x !== null; x = x.base) for (const n of Object.keys(x.methods)) if (!n.startsWith("$")) out.add(n);
  return out;
}
export function stats(root: object): unknown { return (engineBridge(root).stats as () => unknown)(); }
export function slotsOf(node: object): unknown {
  const root = objectOf(rootOf(handleOf(node)));
  return (engineBridge(root).slots as (p: string) => unknown)(pathOf(root as never, node as never));
}
export function buildProgram(program: Program): unknown { return instantiate(program); }
/** A program built and mounted in `host` on `backend` (main's renderProgram), on the engine. */
export function renderProgram(program: Program, host: HTMLElement, backend: RenderBackend): unknown {
  return objectOf(mountEnginePage(program, host, backend));
}
// the built-in classes as values, as the runtime's index names them: what `x instanceof View`
// asks of an engine object (objects.ts classValue: the engine's class chain)
export const Node = classValue("Node"), View = classValue("View"), App = classValue("App"), Text = classValue("Text"),
  Image = classValue("Image"), Dataset = classValue("Dataset"), DataSource = classValue("DataSource"), DOMIsland = classValue("DOMIsland"),
  Animator = classValue("Animator"), AnimatorGroup = classValue("AnimatorGroup"), Layout = classValue("Layout");

// `app.$attach(backend, host)`: the program shown on a surface backend (a HeadlessBackend's, in a
// headless run) through the object renderer
provideAttach((h, backend, host) => {
  useRenderer(objectRenderer(backend as Parameters<typeof objectRenderer>[0]));
  // (a backend of the page's elements: assistive technology reads them as it does the page's own —
  // engine/semantics.ts)
  if ((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) && backend instanceof DomBackend && typeof document !== "undefined") wireSemantics(document, ViewClass.methods.$leafRole);
  realize(h, (host ?? null) as HTMLElement | null);
  settle();
});

export function instantiate(input: Element | Program): unknown {
  const program: Program = "root" in input ? input
    : ({ classes: [], themes: [], styles: [], fonts: [], includes: [], includeSpans: [], uses: [], scripts: [], root: input } as unknown as Program);
  // (the host's size the build starts from, where one is set: starting-host.ts)
  const host = currentStartingHost(), provides = currentHostProvides();
  return objectOf(bootProgramNow(program, host !== null && host.width > 0 ? host : undefined,
    provides === null ? undefined : (r) => { for (const [n, v] of Object.entries(provides)) provideHostValue(r, n, v); }));
}
