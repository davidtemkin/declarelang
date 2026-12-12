// engine/host — the renderer the engine draws through, and what every class's host writes share.
//
// One renderer per program's mount (renderer.ts: the DOM's, or a surface-object backend reached
// through objectRenderer). A class's `put` (describe.ts) writes through `RD`, for a view the
// renderer has a surface for (`shown(h)`): a view not yet realized gets its whole state written
// when it is (build.ts `realize`), so its puts before then do nothing.

import type { Renderer } from "./renderer.js";
import { tmplOf, type Handle } from "./store.js";
import { sinkOf, wantsOf } from "./input.js";
import { kernel, kernelLoaded, trackCell, touchCell, isTracking } from "../reactive.js";

/** The renderer of the program being built or run. */
export let RD: Renderer = null as unknown as Renderer;

/** Is there a renderer (tracked)? A text measures once there is one, as main's Text installs its
 *  measuring at attach: a headless program with none measures nothing (and needs no document). */
let RD_CELL = -1;
export function rendererPresent(): boolean {
  if (isTracking() && kernelLoaded()) { if (RD_CELL < 0) RD_CELL = kernel().addCell(0, false); trackCell(RD_CELL); }
  return RD !== null;
}

export function useRenderer(r: Renderer): void {
  RD = r;
  if (RD_CELL >= 0) touchCell(RD_CELL);
  // the router asks for a view's sink on the first event that reaches it (engine/input.ts)
  r.resolveInput = (h) => tmplOf[h] === undefined ? null : { sink: sinkOf(h), wants: wantsOf(tmplOf[h]!) };
  // a view the renderer gave a new kind of surface (the root's page surface) is written whole again
  r.rewrite = (h) => { const t = tmplOf[h]; if (t !== undefined) for (const spec of Object.values(t.cls.attrs)) spec.put?.(h); };
}

/** Does `h` have a surface to write to? */
export function shown(h: Handle): boolean { return RD !== null && RD.has(h); }

/** What a module writes for a view as it is first shown, beyond its attributes (a drawing).
 *  (Modules register at load, and the engine's modules import one another in a cycle: a module
 *  this one's own imports load first may register before this body has run. So the list is made
 *  on first use — a `var`, hoisted, never in its temporal dead zone.) */
// eslint-disable-next-line no-var
var SHOWN: ((h: Handle) => void)[] | undefined;
export function whenShown(f: (h: Handle) => void): void { (SHOWN ??= []).push(f); }
export function justShown(h: Handle): void { if (SHOWN !== undefined) for (const f of SHOWN) f(h); }
