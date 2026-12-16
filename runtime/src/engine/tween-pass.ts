// engine/tween-pass — a TweenLayout's arrangement: its children glide between two whole layouts
// through one animated `t`.
//
//   child.x = from.x + (to.x − from.x) · t        (and y, width, height)
//
// `to` is the layout's own `place()` (a subclass's, in Declare: one box per laid child); `from` is
// where each child stood when the layout last retargeted — wherever it was, mid-glide included. A
// child the layout has never placed starts at its destination, hidden, and appears when the glide
// lands. `visible` changes at the landing (t = 1), not along the way.
//
// Two rules of the arranged view:
//   WATCH  — reads place()'s answer and the laid children. The first answer is a snap; a later
//            answer that differs is a glide, once the settle that changed it closes; a change of
//            the children (a list's rows) retargets at once, gliding those it knows.
//   APPLY  — reads `t` and the two snapshots, and writes every laid child's box: one run a frame.
//
// `retarget(animate)` is the program's own entry (a change place() cannot see: snap or slide). The
// glide is `duration` ms on OpenLaszlo's both-ways curve, on the shared clock.
//
//   TWEEN[m]   a TweenLayout member's snapshots, the children it has placed, its glide

import { alive, onForget, type Handle } from "./store.js";
import { read, value, write } from "./values.js";
import { addInternalRule } from "./rules.js";
import { laidOf, arrange, mayPlace, LAYOUT_OFF } from "./place-pass.js";
import { afterSettle, untracked, settleIfIdle } from "../reactive.js";
import { sharedClock, type Ticker } from "../animate.js";
import { motionToken, sample } from "../easing.js";

interface Full { x: number; y: number; w: number; h: number; vis: boolean }
interface Tween {
  view: Handle;
  from: Full[];
  to: Full[];
  /** which of each child's x, y, w, h place() gives (the rest stay the child's own) */
  has: { x: boolean; y: boolean; w: boolean; h: boolean }[];
  placed: Set<Handle>;
  /** each child's own box before the layout first placed it (what a box that leaves a key out keeps) */
  own: Map<Handle, { x: number; y: number; w: number; h: number }>;
  seen: string | null;
  kids: string;
  glide: { start: number; ticker: Ticker } | null;
}
const TWEEN = new Map<Handle, Tween>();
/** The layout state each child is recorded in (`placed`, `own`): a child that goes leaves it, so the
 *  view its handle is given next arrives as a child the layout has not placed. */
const RECORDED_IN: (Tween | undefined)[] = [];
onForget((h) => {
  const r = RECORDED_IN[h];
  if (r !== undefined) { RECORDED_IN[h] = undefined; r.placed.delete(h); r.own.delete(h); }
  if (TWEEN.size === 0) return;
  const s = TWEEN.get(h);
  if (s === undefined) return;
  if (s.glide != null) sharedClock.remove(s.glide.ticker);
  TWEEN.delete(h);
});
// (made on first use: a program with no tween never reaches the curves — a production build that
// leaves them out, declarec's capabilities, must not trip at load)
let MOTION_LB: NonNullable<ReturnType<typeof motionToken>> | null = null;
const laszloBoth = (): NonNullable<ReturnType<typeof motionToken>> => (MOTION_LB ??= motionToken("laszloBoth")!);

const keyOf = (bs: readonly { x?: number; y?: number; w?: number; h?: number; vis?: boolean }[]): string => bs.map((b) => `${b.x},${b.y},${b.w},${b.h},${b.vis !== false}`).join(";");

/** Arrange `h`'s children by the TweenLayout member `m`. */
export function bindTweenPass(h: Handle, m: Handle): void {
  const s: Tween = { view: h, from: [], to: [], has: [], placed: new Set(), own: new Map(), seen: null, kids: "", glide: null };
  TWEEN.set(m, s);
  // WATCH
  addInternalRule(h, () => {
    if (LAYOUT_OFF.has(h)) return;
    const laid = laidOf(h);
    const key = keyOf(arrange(m).boxes);
    const kids = laid.join(",");
    untracked(() => {
      const was = s.seen, wasKids = s.kids;
      s.seen = key; s.kids = kids;
      if (was === null) { snapshot(m, s, false); return; }
      if (kids !== wasKids) { snapshot(m, s, laid.some((c) => s.placed.has(c))); return; }
      // (still this layout's state: a layout taken down and its handle given to another meanwhile is not)
      if (key !== was && key !== keyOf(s.to)) afterSettle(() => { if (TWEEN.get(m) === s) snapshot(m, s, true); });
    });
  });
  // APPLY
  addInternalRule(h, () => {
    if (LAYOUT_OFF.has(h)) return;
    const t = Number(read(m, "t"));
    read(m, "$gen");
    untracked(() => {
      laidOf(h).forEach((c, i) => {
        const f = s.from[i], g = s.to[i], has = s.has[i];
        if (f === undefined || g === undefined || has === undefined) return;
        for (const [key, slot] of [["x", "x"], ["y", "y"], ["w", "width"], ["h", "height"]] as const) {
          if (!has[key] || !mayPlace(h, m, c, slot)) continue;
          const a = f[key], b = g[key];
          write(c, slot, a === b ? a : a + (b - a) * t);
        }
        if (mayPlace(h, m, c, "visible")) write(c, "visible", f.vis === g.vis ? f.vis : t < 1 ? f.vis : g.vis);
      });
    });
  });
}

/** Snap or glide to place()'s answer now, from where each child stands. */
function snapshot(m: Handle, s: Tween, animate: boolean): void {
  const kids = laidOf(s.view);
  for (const c of kids) if (!s.placed.has(c) && !s.own.has(c)) { s.own.set(c, { x: num(c, "x"), y: num(c, "y"), w: num(c, "width"), h: num(c, "height") }); RECORDED_IN[c] = s; }
  const raw = arrange(m).boxes;
  s.has = raw.map((b) => ({ x: b.x !== undefined, y: b.y !== undefined, w: b.w !== undefined, h: b.h !== undefined }));
  s.to = raw.map((b, i) => {
    const o = kids[i] !== undefined ? s.own.get(kids[i]) : undefined;
    return { x: b.x ?? o?.x ?? 0, y: b.y ?? o?.y ?? 0, w: b.w ?? o?.w ?? 0, h: b.h ?? o?.h ?? 0, vis: b.vis === undefined ? true : b.vis };
  });
  s.from = kids.map((c, i) => (s.placed.has(c) || s.to[i] === undefined
    ? { x: num(c, "x"), y: num(c, "y"), w: num(c, "width"), h: num(c, "height"), vis: value(c, "visible") !== false }
    : { ...s.to[i], vis: false }));
  for (const c of kids) { s.placed.add(c); RECORDED_IN[c] = s; }
  write(m, "$gen", Number(value(m, "$gen")) + 1);
  if (s.glide !== null) { sharedClock.remove(s.glide.ticker); s.glide = null; }
  if (!animate) { write(m, "t", 1); return; }
  write(m, "t", 0);
  const duration = Number(value(m, "duration")) || 0;
  const glide = { start: sharedClock.now(), ticker: null as unknown as Ticker };
  glide.ticker = {
    perpetual: false,
    $moving: () => [m],
    $tick(now: number): boolean {
      if (!alive(m) || s.glide !== glide) return false;
      const p = duration > 0 ? Math.min(1, (now - glide.start) / duration) : 1;
      write(m, "t", sample(laszloBoth(), p, 1));
      if (p >= 1) s.glide = null;
      settleIfIdle();
      return p < 1;
    },
  } as Ticker;
  s.glide = glide;
  sharedClock.add(glide.ticker);
}
const num = (h: Handle, a: string): number => Number(value(h, a)) || 0;

/** `retarget(animate)`: snap or glide to place()'s answer now. */
export function retarget(m: Handle, animate: boolean): void {
  const s = TWEEN.get(m);
  if (s !== undefined) snapshot(m, s, animate === true);
}
/** The two snapshots, as a program reads them (`from`, `to`). */
export const snapshotsOf = (m: Handle, which: "from" | "to"): readonly Full[] => TWEEN.get(m)?.[which] ?? [];
