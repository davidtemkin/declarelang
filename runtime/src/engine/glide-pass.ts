// engine/glide-pass — a layout that glides (`glides = true`, any layout: SimpleLayout or one of the
// program's): its children glide to their new places when the arrangement changes discretely — a
// child arriving, leaving or moving in the order, or the layout's own declared state changing — and
// follow a change that is itself moving (a size, the room, a state a motion is driving) at once, so
// they never trail it.
//
//   child.x = from.x + (to.x − from.x) · t        (and y, width, height)
//
// `to` is the layout's place() (arrange); `from` is where each child stood when the glide began,
// mid-glide included. A child the layout has not placed before is placed where it belongs (it
// enters there, through its own motion if it has one). A glide is what the person sees: a scroll the
// program makes in the step a glide starts (a scrollTo, a pane keeping its anchor) is added to where
// each child glides from, so it starts from where it was on screen. The glide is `duration` ms,
// easing out; with the person's reduced-motion setting, the children are placed at once.
//
// Two rules of the arranged view:
//   WATCH  — reads place()'s answer, the laid children and the layout's declared state;
//   APPLY  — reads `$glideT` and `$glideV`, and writes every laid child's box.
//
//   GLIDE[m]   a gliding layout member's snapshots, the children it has placed, its glide

import { alive, onForget, parentOf, tmplOf, rootOf, type Handle } from "./store.js";
import { read, value, write, cellOf } from "./values.js";
import { addInternalRule, followsDriven } from "./rules.js";
import { laidOf, arrange, mayPlace, LAYOUT_OFF } from "./place-pass.js";
import { afterSettle, untracked, settleIfIdle } from "../reactive.js";
import { sharedClock, drivenCells, type Ticker } from "../animate.js";
import type { ClassDesc } from "./describe.js";

interface Full { x: number; y: number; w: number; h: number }
type Has = { x: boolean; y: boolean; w: boolean; h: boolean };
interface Glide {
  view: Handle;
  from: Full[];
  to: Full[];
  has: Has[];
  placed: Set<Handle>;
  /** where a child stood when the last glide left it */
  stood: Map<Handle, Full>;
  state: string | null;
  boxes: string | null;
  kids: string;
  live: boolean;
  start: number;
  ticker: Ticker | null;
  /** the panes the children are seen through, their scroll at the glide's start, and the scroll
   *  added since (sampled once a frame) */
  paneX: Handle; paneY: Handle; sx0: number; sy0: number; dx: number; dy: number;
}
const GLIDE = new Map<Handle, Glide>();
/** The glide each child is recorded in (`placed`, `stood`): a child that goes leaves it, so the view
 *  its handle is given next arrives as a child the layout has not placed. */
const RECORDED_IN: (Glide | undefined)[] = [];
onForget((h) => {
  const r = RECORDED_IN[h];
  if (r !== undefined) { RECORDED_IN[h] = undefined; r.placed.delete(h); r.stood.delete(h); }
  if (GLIDE.size === 0) return;
  const g = GLIDE.get(h);
  if (g === undefined) return;
  if (g.ticker != null) sharedClock.remove(g.ticker);
  GLIDE.delete(h);
});

/** The attributes a program's classes declare on the layout (its state): what its class has that
 *  the nearest built-in class does not, but its glide's own. */
const DECLARED = new WeakMap<ClassDesc, readonly string[]>();
function stateOf(cls: ClassDesc): readonly string[] {
  let c = DECLARED.get(cls);
  if (c !== undefined) return c;
  let b: ClassDesc | null = cls;
  while (b !== null && b.declared) b = b.base;
  const builtIn = b?.attrs ?? {};
  c = Object.keys(cls.attrs).filter((n) => !(n in builtIn) && n !== "glides" && n !== "duration");
  DECLARED.set(cls, c);
  return c;
}

const scrollsOn = (x: Handle, axis: "x" | "y"): boolean => {
  const s = value(x, "scrolls");
  // (the root scrolls vertically unless it says otherwise)
  return s === "both" || s === axis || (axis === "y" && parentOf[x] < 0 && s !== "none" && s !== "x");
};
function paneOn(h: Handle, axis: "x" | "y"): Handle {
  for (let x = h; x >= 0; x = parentOf[x]) if (scrollsOn(x, axis)) return x;
  return -1;
}
const num = (h: Handle, a: string): number => Number(value(h, a)) || 0;
const keyOf = (bs: readonly { x?: number; y?: number; w?: number; h?: number }[]): string => bs.map((b) => `${b.x},${b.y},${b.w},${b.h}`).join(";");

/** Arrange `h`'s children by the gliding layout member `m`. */
export function bindGlidePass(h: Handle, m: Handle): void {
  const g: Glide = { view: h, from: [], to: [], has: [], placed: new Set(), stood: new Map(), state: null, boxes: null, kids: "",
    live: false, start: 0, ticker: null, paneX: paneOn(h, "x"), paneY: paneOn(h, "y"), sx0: 0, sy0: 0, dx: 0, dy: 0 };
  GLIDE.set(m, g);
  const own = stateOf(tmplOf[m]!.cls);
  // WATCH
  addInternalRule(h, () => {
    if (LAYOUT_OFF.has(h)) return;
    const laid = laidOf(h);
    const state = JSON.stringify(own.map((n) => read(m, n)));
    const boxes = keyOf(arrange(m).boxes);
    const kids = laid.join(",");
    untracked(() => {
      const was = g.state, wasBoxes = g.boxes, wasKids = g.kids;
      g.state = state; g.boxes = boxes; g.kids = kids;
      if (was === null) { snapshot(m, g, false); return; }
      // a child arriving, leaving or moving in the order: a glide of those it placed before
      if (kids !== wasKids) { snapshot(m, g, laid.some((c) => g.placed.has(c))); return; }
      if (boxes === wasBoxes) return;
      // a change of its own state glides, unless what changed is moving already (a spring's value,
      // a thrown dial): that is followed, as a size or the room is
      const moving = state !== was && followsDriven(own.map((n) => cellOf(m, n)).filter((c) => c >= 0), drivenCells());
      // (still this layout's glide: a layout taken down and its handle given to another meanwhile is not)
      if (state !== was && !moving) afterSettle(() => { if (GLIDE.get(m) === g) snapshot(m, g, true); });
      else follow(m, g);
    });
  });
  // APPLY
  addInternalRule(h, () => {
    if (LAYOUT_OFF.has(h)) return;
    const t = Number(read(m, "$glideT"));
    read(m, "$glideV");
    untracked(() => {
      laidOf(h).forEach((c, i) => {
        const f = g.from[i], to = g.to[i], has = g.has[i];
        if (f === undefined || to === undefined || has === undefined) return;
        for (const [key, slot] of [["x", "x"], ["y", "y"], ["w", "width"], ["h", "height"]] as const) {
          if (!has[key] || !mayPlace(h, m, c, slot)) continue;
          const shift = !g.live ? 0 : key === "x" ? g.dx : key === "y" ? g.dy : 0;
          const a = f[key] + shift, b = to[key];
          write(c, slot, a === b || t >= 1 ? b : a + (b - a) * t);
        }
      });
    });
  });
}

function full(h: Handle, m: Handle): { to: Full[]; has: Has[] } {
  const kids = laidOf(h), raw = arrange(m).boxes;
  return {
    has: raw.map((b) => ({ x: b.x !== undefined, y: b.y !== undefined, w: b.w !== undefined, h: b.h !== undefined })),
    to: raw.map((b, i) => {
      const c = kids[i];
      return { x: b.x ?? (c !== undefined ? num(c, "x") : 0), y: b.y ?? (c !== undefined ? num(c, "y") : 0),
        w: b.w ?? (c !== undefined ? num(c, "width") : 0), h: b.h ?? (c !== undefined ? num(c, "height") : 0) };
    }),
  };
}

/** A change that is itself moving (a size, the room): its new places at once, mid-glide too. */
function follow(m: Handle, g: Glide): void {
  const f = full(g.view, m);
  g.to = f.to; g.has = f.has;
  if (!g.live) g.from = f.to;
  write(m, "$glideV", Number(value(m, "$glideV")) + 1);
}

/** Glide (or snap) to place()'s answer now, from where each child stands. */
function snapshot(m: Handle, g: Glide, animate: boolean): void {
  const kids = laidOf(g.view);
  const f = full(g.view, m);
  // where each child stood (a child it never placed is placed where it belongs)
  g.from = kids.map((c, i) => !g.placed.has(c) ? f.to[i] ?? { x: 0, y: 0, w: 0, h: 0 }
    : g.stood.get(c) ?? { x: num(c, "x"), y: num(c, "y"), w: num(c, "width"), h: num(c, "height") });
  g.to = f.to; g.has = f.has;
  for (const c of kids) { g.placed.add(c); g.stood.delete(c); RECORDED_IN[c] = g; }
  g.sy0 = g.paneY >= 0 ? num(g.paneY, "scrollY") : 0;
  g.sx0 = g.paneX >= 0 ? num(g.paneX, "scrollX") : 0;
  g.dx = 0; g.dy = 0;
  if (g.ticker !== null) { sharedClock.remove(g.ticker); g.ticker = null; }
  const duration = Number(value(m, "duration")) || 0;
  // the person's reduced-motion setting: what the runtime moves on its own is placed at once
  const settings = value(rootOf(g.view), "accessibilitySettings") as { reduceMotion?: boolean } | null;
  if (!animate || duration <= 0 || settings?.reduceMotion === true) {
    g.live = false;
    write(m, "$glideT", 1);
    write(m, "$glideV", Number(value(m, "$glideV")) + 1);
    return;
  }
  g.live = true;
  g.start = sharedClock.now();
  write(m, "$glideT", 0);
  write(m, "$glideV", Number(value(m, "$glideV")) + 1);
  const ticker: Ticker = {
    perpetual: false,
    $moving: () => [m],
    $tick(now: number): boolean {
      if (!alive(m) || g.ticker !== ticker) return false;
      // the scroll is sampled once a frame, never read live: a pane that keeps its reader's place
      // corrects its scroll inside the step a glide moves its children, and a live read answering
      // it would move them again
      if (g.paneY >= 0 && value(g.paneY, "userScrolling") !== true) g.dy = num(g.paneY, "scrollY") - g.sy0;
      if (g.paneX >= 0 && value(g.paneX, "userScrolling") !== true) g.dx = num(g.paneX, "scrollX") - g.sx0;
      const p = Math.min(1, Math.max(0, (now - g.start) / duration));
      write(m, "$glideT", 1 - Math.pow(1 - p, 3));
      if (p >= 1) {
        g.live = false; g.ticker = null;
        for (const c of laidOf(g.view)) g.stood.delete(c);
      }
      write(m, "$glideV", Number(value(m, "$glideV")) + 1);
      settleIfIdle();
      return p < 1;
    },
    $rebase(d: number): void { g.start += d; },
  } as Ticker;
  g.ticker = ticker;
  sharedClock.add(ticker);
}
