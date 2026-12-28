// scene-walk — how input finds a view in a retained scene: the press, the
// cursor, the wheel, the scroll range, for the backends that keep their own
// scene (canvas, the Mac host). The finding is THE hit walk (hit-walk.ts),
// read over the surfaces — the same walk the language's views are read with
// (interaction.ts) — asking each time a different question: which surface
// takes the press, which shows its cursor, which hears the wheel. Each surface
// supplies its geometry and its exact clip. The DOM backend has no retained
// scene: the browser's own hit-testing is its walk.

import { pageCanPan } from "./pointer-dispatch.js";
import { pinchFromWheel } from "./trackpad-pinch.js";
import type { InputSink, InputWants } from "./backend.js";
import { passesWheel, type HitTarget } from "./input.js";
import { walkHit, hitPoint, type HitAdapter, type HitAccept, type HitNote } from "./hit-walk.js";

/** What a backend's surface exposes to the walks. */
export interface SceneSurface {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
  readonly children: readonly SceneSurface[];
  readonly parent: SceneSurface | null;
  readonly sink: InputSink | null;
  readonly wants: InputWants | undefined;
  /** The authored `pointerEvents` ("" = the default). */
  readonly pe: string;
  readonly cursorStyle: string;
  readonly scrolls: boolean;
  readonly scrollsX: boolean;
  readonly scrollOffset: number;
  readonly scrollXOffset: number;
  readonly ignoresClip: boolean;
  readonly ignoresScroll: boolean;
  /** Stands above its siblings (a view that ignores the scroll or stays): painted, and hit, after them. */
  readonly onTop?: boolean;
  /** Where it is drawn, less where it is: a view that stays at an edge (scroll-behavior.ts). */
  drawnShift?(): readonly [number, number];
  /** The page's own scroller, whose wheel belongs to the browser. */
  readonly pageRoot?: boolean;
  /** A point in the parent's frame, translated already, into this surface's
   *  own untransformed coordinates. */
  invertTransform(lx: number, ly: number): [number, number];
  /** Whether this surface clips its subtree (a box clip or a shape clip). */
  clips(): boolean;
  /** Whether a local point is inside the clip; asked only when `clips()`. */
  insideClip(lx: number, ly: number): boolean;
  /** A windowed list's logical extent — the vertical scroll range's floor
   *  (0 = none). */
  extentFloor(): number;
  /** The content inset (padding) at the end of an axis: bottom for y, right for x. */
  trailingInset(axis: "x" | "y"): number;
  /** An editable text field, painted while it has no element (canvas-backend). */
  editable?(): boolean;
}

const scroller = (s: SceneSurface): boolean => s.scrolls || s.scrollsX;

/** The surfaces as the hit walk reads them. A surface's children are in its
 *  scrolled frame, except its frame chrome, which rides the frame. */
const SURFACES: HitAdapter<SceneSurface> = {
  isNode: (_c): _c is SceneSurface => true,
  children: (s) => s.children.some((k) => k.onTop === true) ? [...s.children.filter((k) => k.onTop !== true), ...s.children.filter((k) => k.onTop === true)] : s.children,
  visible: (s) => s.visible,
  width: (s) => s.width,
  height: (s) => s.height,
  scroller,
  ignoresScroll: (s) => s.ignoresScroll,
  ignoresClip: (s) => s.ignoresClip,
  clips: (s) => s.clips(),
  insideClip: (s, lx, ly) => s.insideClip(lx, ly),
  toChild: (s, c, lx, ly) => {
    const shifted = !c.ignoresScroll;
    const px = shifted && s.scrollsX ? lx + s.scrollXOffset : lx;
    const py = shifted && s.scrolls ? ly + s.scrollOffset : ly;
    const d = c.drawnShift?.();
    return c.invertTransform(px - c.x - (d?.[0] ?? 0), py - c.y - (d?.[1] ?? 0));
  },
};

/** A point in `s`'s PARENT frame, in `s`'s own. */
const local = (s: SceneSurface, px: number, py: number): [number, number] => s.invertTransform(px - s.x, py - s.y);

// The questions. A press target holds an input sink and is not
// pointer-transparent — opacity is paint, not presence, so a transparent view
// still takes a press; a surface the question passes over lets the press go on
// to the siblings beneath it. A cursor is any pointable surface's own `cursor`.
// The wheel goes to the deepest `onWheel` claimant or scroller — an
// intervening scroller keeps its wheel; the page's own scroller is the
// browser's, never this walk's.
/** Switched off for the pointer: the nearest authored `pointerEvents`, on it or
 *  above it, is `"none"` — a `"none"` reaches the whole subtree, and an
 *  `"auto"` below it switches its own part back on. */
export function pointerOff(s: SceneSurface): boolean {
  for (let u: SceneSurface | null = s; u !== null; u = u.parent) if (u.pe !== "") return u.pe === "none";
  return false;
}
const PRESS: HitAccept<SceneSurface> = (s) => (s.sink === null ? "passed over — holds no input" : pointerOff(s) ? "passed over — pointerEvents = \"none\"" : null);
/** Under the pointer at all, as the browser's hit-testing sees a view on the
 *  DOM: it takes a press, or shows a cursor of its own (the DOM gives such a
 *  view `pointer-events: auto` for its cursor alone). */
const POINTABLE: HitAccept<SceneSurface> = (s) =>
  pointerOff(s) ? "passed over — pointerEvents = \"none\"" : s.sink !== null || s.cursorStyle !== "" ? null : "neither takes a press nor shows a cursor";
/** What takes a wheel: a claimant, or a scroller along an axis it scrolls — a pane
 *  that scrolls only up and down lets a sideways wheel go on to a claimant above it
 *  (the DOM backend's rule, dom-backend.ts wheelListener). A pinch is any scroller's. */
const wheelAccept = (deltaX: number, deltaY: number, pinch: boolean): HitAccept<SceneSurface> => (s) =>
  ((s.wants?.wantsWheel === true || (pinch && s.wants?.wantsTrackpadPinch === true)) && s.sink !== null)
    || (scroller(s) && s.pageRoot !== true && (pinch || !passesWheel(s.scrolls && s.scrollsX ? "both" : s.scrollsX ? "x" : "y", deltaX, deltaY)))
    ? null : "neither claims the wheel nor scrolls along it";

/** The cursor shown at a point in `s`'s parent frame, as CSS shows it on the
 *  DOM: the topmost view there that takes a press or shows a cursor of its own
 *  shows its own, else the nearest ancestor's — `""` inherits. A view with no
 *  handler that shows a cursor (a resize edge over a window frame) is that
 *  topmost view while its press passes to the sink beneath. "" when nothing
 *  under the point names one. */
export function cursorAt(s: SceneSurface, px: number, py: number): string {
  const [lx, ly] = local(s, px, py);
  for (let u = walkHit(s, lx, ly, SURFACES, POINTABLE); u !== null; u = u.parent) if (u.cursorStyle !== "") return u.cursorStyle;
  return "";
}

/** The press target under a point in `s`'s parent frame, with the cursor
 *  shown there (cursorAt). */
export function hitWalk(s: SceneSurface, px: number, py: number): HitTarget | null {
  const [lx, ly] = local(s, px, py);
  const t = walkHit(s, lx, ly, SURFACES, PRESS);
  if (t === null) return null;
  const x = hitPoint.x, y = hitPoint.y;
  // the nearest pinch owner up the chain, the target included — the claim
  // covers a subtree, so the gesture belongs to the declaring ancestor
  // — and so do hold and the context menu: each gesture goes to the nearest
  // view that declares it (a child's click does not take its bubble's hold)
  let pinch: { key: object; sink: InputSink } | undefined;
  let hold: { key: object; sink: InputSink } | undefined;
  let context: { key: object; sink: InputSink } | undefined;
  let move: { key: object; sink: InputSink } | undefined;
  let drag: HitTarget["drag"];
  // the scroll axes from the pressed view up to its drag owner (declared: a
  // scene surface does not carry its range)
  const kept = { x: false, y: false };
  // where a finger could pan from here (input.ts HitTarget.pans): a scroller up
  // the chain along an axis no drag owner below it claims, or the page with room
  const pans = { x: false, y: false };
  let openX = true, openY = true;
  for (let p: SceneSurface | null = t; p !== null; p = p.parent) {
    if (p.pageRoot === true) {
      if (openY && (pageCanPan("y") ?? p.scrolls)) pans.y = true;
      if (openX && (pageCanPan("x") ?? p.scrollsX)) pans.x = true;
    }
    else { if (openY && p.scrolls) pans.y = true; if (openX && p.scrollsX) pans.x = true; }
    if (p.sink !== null && p.wants?.wantsDrag === true) {
      const ax = p.wants.claimAxis ?? "both";
      if (ax !== "y") openX = false;
      if (ax !== "x") openY = false;
    }
    if (drag === undefined && p.pageRoot !== true) { if (p.scrolls) kept.y = true; if (p.scrollsX) kept.x = true; }
    if (p.pageRoot === true) {
      if (openY && (pageCanPan("y") ?? p.scrolls)) pans.y = true;
      if (openX && (pageCanPan("x") ?? p.scrollsX)) pans.x = true;
    }
    else { if (openY && p.scrolls) pans.y = true; if (openX && p.scrollsX) pans.x = true; }
    if (p.sink !== null && p.wants?.wantsDrag === true) {
      const ax = p.wants.claimAxis ?? "both";
      if (ax !== "y") openX = false;
      if (ax !== "x") openY = false;
    }
    if (p.sink === null) continue;
    if (pinch === undefined && p.wants?.wantsPinch === true) pinch = { key: p, sink: p.sink };
    if (hold === undefined && p.wants?.wantsHold === true) hold = { key: p, sink: p.sink };
    if (context === undefined && p.wants?.wantsContext === true) context = { key: p, sink: p.sink };
    if (move === undefined && p.wants?.wantsMove === true) move = { key: p, sink: p.sink };
    if (drag === undefined && p.wants?.wantsDrag === true) drag = { key: p, sink: p.sink, axis: p.wants.claimAxis ?? "both", fromHold: p.wants.wantsHold === true };
  }
  return { key: t, sink: t.sink!, ...t.wants, pinch, hold, context, drag, move, kept, pans, x, y, cursor: cursorAt(s, px, py) };
}

/** The text field a press at a point in `s`'s parent frame lands on: the topmost view there
 *  that takes a press or is a field, when it is a field — a press on a view over a field
 *  stays that view's. */
const FIELD: HitAccept<SceneSurface> = (s) =>
  pointerOff(s) ? "passed over — pointerEvents = \"none\"" : s.sink !== null || s.editable?.() === true ? null : "neither takes a press nor is a field";
export function fieldWalk(s: SceneSurface, px: number, py: number): SceneSurface | null {
  const [lx, ly] = local(s, px, py);
  const t = walkHit(s, lx, ly, SURFACES, FIELD);
  return t !== null && t.editable?.() === true ? t : null;
}

/** Where a wheel goes, from a point in `s`'s parent frame: delivered to a
 *  claimant ("claimed"), left to a scroller that owns it ("scroller"), or
 *  neither (null). `root` is the point in the root's frame, which the claimant
 *  hears beside its own. */
export function wheelWalk(s: SceneSurface, px: number, py: number, deltaX: number, deltaY: number, pinch: boolean,
                          root: { x: number; y: number }): "claimed" | "scroller" | null {
  const [lx, ly] = local(s, px, py);
  const t = walkHit(s, lx, ly, SURFACES, wheelAccept(deltaX, deltaY, pinch));
  if (t === null) return null;
  // a trackpad's pinch, to a view that takes it as a pinch (trackpad-pinch.ts)
  if (pinch && t.wants?.wantsTrackpadPinch === true && t.sink !== null) {
    pinchFromWheel(t, t.sink, root.x, root.y, deltaY);
    return "claimed";
  }
  if (t.wants?.wantsWheel === true && t.sink !== null) {
    // the axis its `claim` leaves goes on, to the scroller beneath (dom-backend)
    if (!pinch && passesWheel(t.wants.claimAxis, deltaX, deltaY)) return null;
    t.sink("wheel", hitPoint.x, hitPoint.y, { deltaX, deltaY, pinch, rootX: root.x, rootY: root.y });
    return "claimed";
  }
  return "scroller";
}

/** A scroller's content extent along an axis: the furthest edge among its
 *  visible children — an unclipped child's own overflow included unless it
 *  scrolls on that axis, frame chrome included — plus the trailing inset, so a
 *  padded scroller stops a full inset after its content; floored (on y) by a
 *  windowed list's logical extent, which carries the insets already
 *  (virtualize.ts publishes rows plus the parent's padding). */
export function contentExtentOf(s: SceneSurface, axis: "x" | "y" = "y"): number {
  let max = 0;
  for (const c of s.children) {
    if (!c.visible) continue;
    const size = axis === "y" ? c.height : c.width;
    const own = c.clips() || (axis === "y" ? c.scrolls : c.scrollsX) ? size : Math.max(size, contentExtentOf(c, axis));
    const end = (axis === "y" ? c.y : c.x) + own;
    if (end > max) max = end;
  }
  if (max > 0) max += s.trailingInset(axis);
  return axis === "y" ? Math.max(max, s.extentFloor()) : max;
}

/** The press walk again, narrating each surface it visits — a diagnostic. */
export function traceWalk(s: SceneSurface, px: number, py: number, say: (line: string) => void): void {
  const [lx, ly] = local(s, px, py);
  const notes: HitNote<SceneSurface>[] = [];
  walkHit(s, lx, ly, SURFACES, PRESS, notes);
  for (const n of notes) say(`${(n.view as { id?: number }).id ?? "?"} @${n.x},${n.y} ${n.view.width}x${n.view.height} — ${n.why}`);
}

/** Whether a local point is inside a box rounded by `corners` (top-left,
 *  top-right, bottom-right, bottom-left, already fitted to the box). */
export function insideRoundedBox(lx: number, ly: number, w: number, h: number,
                                 corners: readonly [number, number, number, number]): boolean {
  if (lx < 0 || ly < 0 || lx >= w || ly >= h) return false;
  const [tl, tr, br, bl] = corners;
  const outside = (cx: number, cy: number, r: number): boolean => (lx - cx) ** 2 + (ly - cy) ** 2 > r * r;
  if (lx < tl && ly < tl) return !outside(tl, tl, tl);
  if (lx > w - tr && ly < tr) return !outside(w - tr, tr, tr);
  if (lx > w - br && ly > h - br) return !outside(w - br, h - br, br);
  if (lx < bl && ly > h - bl) return !outside(bl, h - bl, bl);
  return true;
}
