// engine/image-priority — a lazy Image loads when it is about to be seen.
//
// `Image.lazy = true` keeps an Image from asking for its bitmap when it is built: it waits until it
// is on screen, or within a screen of it, and the ones on screen go first. A grid of hundreds of
// photos asks for the few in view, then the ones a scroll is about to bring in, and never for those
// in a tab nobody opened. (An Image that is not lazy asks at once, as it always has.)
//
// Where it is comes from the model's own geometry (rootFrameBox, the hit walk's math: every
// ancestor's place, scale and scroll), so every renderer behaves the same, and a picture deep in a
// scrolled pane is judged by where the pane shows it. (A browser's IntersectionObserver cannot see
// "a screen away" inside a nested pane: what a pane has scrolled out is clipped, and never near.)
//
// The waiting pictures are checked once in the next frame after anything moved (interaction.ts
// markGeometry), and only while some are waiting.

import { alive, parentOf, rootOf, type Handle } from "./store.js";
import { value } from "./values.js";
import { objectOf } from "./objects.js";
import { shown } from "./host.js";
import { rootFrameBox, onGeometryMarked, type InteractionView } from "../interaction.js";

type Waiter = { h: Handle; start: (onScreen: boolean) => void };
const WAITING = new Set<Waiter>();
let asked = false;

function schedule(): void {
  if (asked || WAITING.size === 0) return;
  asked = true;
  const raf = (globalThis as { requestAnimationFrame?: (f: () => void) => number }).requestAnimationFrame;
  if (typeof raf === "function") raf(check); else setTimeout(check, 16);
}
onGeometryMarked(schedule);

/** Shown: it and every view it is inside are visible. */
function seen(h: Handle): boolean {
  for (let a = h; a >= 0; a = parentOf[a]) if (value(a, "visible") === false) return false;
  return true;
}
const num = (h: Handle, a: string): number => Number(value(h, a)) || 0;

function check(): void {
  asked = false;
  const onScreen: Waiter[] = [], near: Waiter[] = [];
  for (const w of WAITING) {
    const h = w.h;
    if (!alive(h)) { WAITING.delete(w); continue; }
    if (!shown(h) || !seen(h)) continue;
    const root = rootOf(h);
    const W = num(root, "hostWidth") > 0 ? num(root, "hostWidth") : num(root, "width");
    const H = num(root, "hostHeight") > 0 ? num(root, "hostHeight") : num(root, "height");
    const b = rootFrameBox(objectOf(h) as unknown as InteractionView);
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
    // a picture sized by its own bitmap has no box until it loads: judged as the point where it stands
    const bw = Math.max(1, b.width), bh = Math.max(1, b.height);
    // the App's own page scroll moves everything it holds
    const x = b.x - num(root, "scrollX"), y = b.y - num(root, "scrollY");
    if (x < W && x + bw > 0 && y < H && y + bh > 0) onScreen.push(w);
    else if (x < 2 * W && x + bw > -W && y < 2 * H && y + bh > -H) near.push(w);
  }
  for (const w of onScreen) { WAITING.delete(w); w.start(true); }
  for (const w of near) { WAITING.delete(w); w.start(false); }
}

/** Wait until `h` is on screen or near it, then call `start` (with whether it is on screen now,
 *  which decides its priority). Returns the cancel. */
export function waitNear(h: Handle, start: (onScreen: boolean) => void): () => void {
  const w: Waiter = { h, start };
  WAITING.add(w);
  schedule();
  return () => { WAITING.delete(w); };
}
