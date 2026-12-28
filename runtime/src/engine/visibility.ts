// engine/visibility — the three facts a view reports about being seen: `onScreen`, `visibleRect`,
// `apparentScale` (main's visibility.ts). Armed at the FIRST tracked read of any of them: a fact
// nobody reads costs nothing. Armed, the view takes its own extension (values.ts: the facts are
// its extension's `$vis*` cells) and the kernel's visibility rule over it (kernel.c vis_run: the
// ancestor walk — transforms, scrolls, hidden ancestors — intersected with the root's frame, the
// scale times the device pixel ratio), which writes those cells; a reader of a fact reads its cell.
//
// A PROGRAM IN A BOX on a host page: the page's own scroll is not in the model, so the box's host
// reports what of the box the page shows (page.ts: an IntersectionObserver) — `boxSeen` — and
// every view's facts are its walk's, clipped by that.
//
// NOT YET: the "at rest" delivery of visibleRect/apparentScale (main buffers them while motion is
// in flight).
//
//   VIS[h]   a view's kernel visibility rule (armed)

import { kernel } from "../reactive.js";
import { tmplOf, rootOf, parentOf, kids, onForget, forgetIn, EXT_MOVED, viewIdOf, ownCell, type Handle } from "./store.js";
import { RD } from "./host.js";
import { read, ownExtensionNow } from "./values.js";
import { trackCell, touchCell, originWanted } from "../reactive.js";
import { objectOf } from "./objects.js";
import { rootFrameBox, rootTransform, type InteractionView } from "../interaction.js";

/** A 3D transform on the chain: the kernel's flat walk declines ($visMode 0), and the facts are
 *  main's JS walk's (visibility.ts readVisibility) — the box's projection read by the affine that
 *  agrees with it at its corners (interaction.ts rootTransform), against the root's frame. */
function projected(h: Handle): { on: boolean; rect: { x: number; y: number; width: number; height: number } | null; scale: number } {
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  const v = objectOf(h) as unknown as InteractionView;
  for (let x = h; x >= 0; x = parentOf[x]) if (read(x, "visible") === false) return { on: false, rect: null, scale: rootTransform(v).scale * dpr };
  const t = rootTransform(v), b = rootFrameBox(v), root = rootOf(h);
  const rw = Number(read(root, "width")) || 0, rh = Number(read(root, "height")) || 0;
  const ix = Math.max(b.x, 0), iy = Math.max(b.y, 0);
  const iw = Math.min(b.x + b.width, rw) - ix, ih = Math.min(b.y + b.height, rh) - iy;
  if (iw <= 0 || ih <= 0) return { on: false, rect: null, scale: t.scale * dpr };
  const k = t.scale === 0 ? 1 : t.scale;
  return { on: true, rect: { x: (ix - b.x) / k, y: (iy - b.y) / k, width: iw / k, height: ih / k }, scale: t.scale * dpr };
}

const NOWHERE = Object.freeze({ x: 0, y: 0, width: 0, height: 0 });

/** What of a root's box its page shows (its own units), or null — all of it (a top-level page). */
type Seen = { x: number; y: number; width: number; height: number } | null;
const BOX_SEEN = new Map<Handle, { seen: Seen; cell: number }>();
forgetIn(BOX_SEEN);
export function boxSeen(root: Handle, seen: Seen): void {
  let b = BOX_SEEN.get(root);
  if (b === undefined) BOX_SEEN.set(root, (b = { seen, cell: kernel().addCell(0, false) }));
  b.seen = seen;
  touchCell(b.cell);
}
function seenOf(h: Handle): Seen {
  const b = BOX_SEEN.get(rootOf(h));
  if (b === undefined) return null;
  trackCell(b.cell);
  return b.seen;
}
const clip = (r: { x: number; y: number; width: number; height: number }, h: Handle): { x: number; y: number; width: number; height: number } => {
  const s = seenOf(h);
  if (s === null || h !== rootOf(h)) return r;          // (a view inside: its own walk, the box seen or not)
  const x0 = Math.max(r.x, s.x), y0 = Math.max(r.y, s.y), x1 = Math.min(r.x + r.width, s.x + s.width), y1 = Math.min(r.y + r.height, s.y + s.height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : NOWHERE;
};
const boxShown = (h: Handle): boolean => { const s = seenOf(h); return s === null || (s.width > 0 && s.height > 0); };

const VIS = new Map<Handle, number>();
onForget((h) => { const r = VIS.get(h); if (r !== undefined) { VIS.delete(h); kernel().dispose(r); } });
// a view took its own extension: the armed walks that pass through it, its own and those of what it
// holds, read it where it is now
EXT_MOVED.push((h) => { if (VIS.size > 0) rewire(h); });
function rewire(h: Handle): void {
  const r = VIS.get(h);
  if (r !== undefined) kernel().visRewire(r);
  for (const k of kids[h] ?? []) if (k >= 0) rewire(k);
}

/** Each armed view's FACT cell: never changes, and is the view's own (store.ts ownCell: the tools
 *  name what a rule read by it). The facts' values live in the view's extension. */
const FACT = new Map<Handle, number>();
onForget((h) => { const c = FACT.get(h); if (c !== undefined) { FACT.delete(h); FACT_READ.delete(c); kernel().freeCell(c); } });
function noteFact(h: Handle, fact: string): void {
  let c = FACT.get(h);
  if (c === undefined) FACT.set(h, (c = ownCell(kernel().addCell(0, false), h)));
  trackCell(c);
  // (while the tools ask what a rule read: which fact this was — the cell serves them all)
  if (originWanted()) FACT_READ.set(c, fact);
}
const FACT_READ = new Map<number, string>();
/** The fact a read of `cell` last asked (`onScreen`), when it is a view's FACT cell and the tools were
 *  asking; else undefined (bridge.ts names a rule's reads by it). */
export function factOfCell(cell: number): string | undefined { return FACT_READ.get(cell); }

/** Arm `h`'s facts (once). */
function arm(h: Handle, fact: string): void {
  noteFact(h, fact);
  if (VIS.has(h)) return;
  const id = viewIdOf(h), root = viewIdOf(rootOf(h));
  if (id < 0 || root < 0) return;
  ownExtensionNow(h);
  const r = kernel().visAdd(id, root);
  if (r < 0) return;
  VIS.set(h, r);
  kernel().run(r);
}

/** `onScreen` (tracked): armed, its cell. */
export function onScreenOf(h: Handle): boolean {
  if (tmplOf[h]?.cls.family !== "view") return true;
  arm(h, "onScreen");
  if (!boxShown(h)) return false;
  if (!VIS.has(h)) return true;
  return read(h, "$visMode") === 0 ? projected(h).on : read(h, "$visOn") !== 0;
}
export function apparentScaleOf(h: Handle): number {
  if (tmplOf[h]?.cls.family !== "view") return 1;
  arm(h, "apparentScale");
  if (!VIS.has(h)) return 1;
  if (read(h, "$visMode") === 0) return projected(h).scale;
  // (on the page's elements, a view hidden up its chain is seen at no scale — what main's DOM reads
  // off an element that is not displayed; elsewhere, the scale it would be seen at)
  if (read(h, "$visOn") === 0 && RD !== null && RD.elementOf?.(h) != null) {
    for (let x = h; x >= 0; x = parentOf[x]) if (read(x, "visible") === false) return 0;
  }
  return Number(read(h, "$visScale")) || 0;
}
export function visibleRectOf(h: Handle): { x: number; y: number; width: number; height: number } {
  if (tmplOf[h]?.cls.family !== "view") return NOWHERE;
  arm(h, "visibleRect");
  if (!boxShown(h) || !VIS.has(h)) return NOWHERE;
  if (read(h, "$visMode") === 0) { const r = projected(h).rect; return r === null ? NOWHERE : clip(r, h); }
  if (read(h, "$visOn") === 0) return NOWHERE;
  return clip({ x: Number(read(h, "$visX")), y: Number(read(h, "$visY")), width: Number(read(h, "$visW")), height: Number(read(h, "$visH")) }, h);
}
