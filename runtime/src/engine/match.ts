// engine/match — views that show the same thing (`matchKey`), and the flight between them.
//
// Views whose `matchKey`s are equal and not empty show one thing. When one of them comes or goes
// through an enter or exit animation (its own, or one of a view it is inside), it is the TRAVELER;
// another view with the key, shown and on screen, is the STAND-IN. While the motion runs:
//   - the traveler's place keeps its frame, empty: a blank view of its size takes its place among
//     its siblings, so its layout holds still;
//   - the traveler itself paints in the app's own layer (paintsIn's mechanism), above every clip and
//     sibling, its box moved between the stand-in's live rectangle and its frame's, by the motion's
//     progress (0 away, 1 here); it is inert while it flies;
//   - the stand-in is hidden in paint (a copy, `matchCopy`, leaves it shown) until the traveler lands.
// A view coming in may fly from a stand-in that is itself leaving (still drawn, as one screen gives
// way to the next); then only the one coming flies. No flight when no stand-in is on screen, when
// more than one is, or when the person asks for reduced motion: the traveler simply enters or exits.
//
//   BY_KEY   the views by key;  FLIGHTS   each traveler's flight

import { sharedClock } from "../animate.js";
import { afterSettle } from "../reactive.js";
import { tmplOf, parentOf, alive, rootOf, onForget, forgetIn, type Handle } from "./store.js";
import { value, write } from "./values.js";
import { objectOf, handleOf } from "./objects.js";
import { ruleComputing } from "./rules.js";
import { holdRule, releaseRule } from "./holds.js";
import { descends } from "./describe.js";
import { RD, shown } from "./host.js";
import { moveBefore } from "./replicate.js";
import { layoutMember } from "./layout.js";
import { discard } from "./build.js";
import { exitMotionsOf, enterMotionsOf, startOf, isExiting, insideExiting, provideFlight, provideLandWithin } from "./exit.js";

// ── the keys ────────────────────────────────────────────────────────────────────────────────────
const BY_KEY = new Map<string, Set<Handle>>();
const KEY_OF = new Map<Handle, string>();
onForget((h) => { const k = KEY_OF.get(h); if (k !== undefined) BY_KEY.get(k)?.delete(h); KEY_OF.delete(h); });

/** `matchKey` was put (classes/view.ts). */
export function noteMatchKey(h: Handle): void {
  const key = String(value(h, "matchKey") ?? "");
  const was = KEY_OF.get(h);
  if (was === key) return;
  if (was !== undefined) BY_KEY.get(was)?.delete(h);
  KEY_OF.set(h, key);
  if (key === "") return;
  let set = BY_KEY.get(key);
  if (set === undefined) BY_KEY.set(key, (set = new Set()));
  set.add(h);
}

// ── finding the two ends ────────────────────────────────────────────────────────────────────────
function inside(v: Handle, root: Handle): boolean {
  for (let x = v; x >= 0; x = parentOf[x]) if (x === root) return true;
  return false;
}
type Rect = { x: number; y: number; width: number; height: number };
const rectOf = (h: Handle): Rect => value(h, "rootRect") as Rect;

/** Shown and on screen: what a flight can start from or land on. A view inside one that is leaving
 *  is still drawn, so a view coming in may fly from it; one going may not land on it. */
function onScreen(v: Handle, leavingToo = false): boolean {
  if (!alive(v) || (!leavingToo && insideExiting(v))) return false;
  for (let x = v; x >= 0; x = parentOf[x]) if (value(x, "visible") === false || value(x, "opacity") === 0) return false;
  const root = rootOf(v), r = rectOf(v);
  if (r.width <= 0 || r.height <= 0) return false;
  const x0 = Number(value(root, "scrollX")) || 0, y0 = Number(value(root, "scrollY")) || 0;
  const w = Number(value(root, "width")) || 0, hh = Number(value(root, "height")) || 0;
  return r.x + r.width > x0 && r.x < x0 + w && r.y + r.height > y0 && r.y < y0 + hh;
}
const reduceMotion = (v: Handle): boolean => (value(rootOf(v), "accessibilitySettings") as { reduceMotion?: boolean } | null)?.reduceMotion === true;

/** The animation that carries `v` this way: its own enter or exit animation, or the nearest view's
 *  it is inside. */
function motionFor(v: Handle, root: Handle, how: "enter" | "exit"): Handle {
  for (let x = v; x >= 0; x = parentOf[x]) {
    if (tmplOf[x]?.cls.family === "view") {
      const m = how === "enter" ? enterMotionsOf(x) : exitMotionsOf(x);
      // a group among them carries the view as it says (fly() then stands aside)
      if (m.length > 0) return m.find((k) => descends(tmplOf[k]!.cls, "AnimatorGroup")) ?? m[0];
    }
    if (x === root) break;
  }
  return -1;
}

// ── flights ─────────────────────────────────────────────────────────────────────────────────────
const SLOTS = ["x", "y", "width", "height"] as const;
interface Flight {
  traveler: Handle; standIn: Handle; frame: Handle; motion: Handle;
  /** the motion's value at its start (away) and when present (here) */
  away: number; here: number;
  paintsIn: unknown;
  held: number[];
  literal: Partial<Record<(typeof SLOTS)[number], number>>;
  lastStand: Rect;
  /** apart from the layout, the traveler's own size: its frame marks only where it lands, with no
   *  size, so it never adds to what its parent fits round its children */
  size: { w: number; h: number } | null;
}
const FLIGHTS = new Map<Handle, Flight>();
/** The stand-ins hidden in paint while a view flies from or to them. */
const HIDDEN = new Set<Handle>();
/** Those of them flown from while leaving, whose flight has landed: hidden until they have gone, or
 *  would be back at full size over what took their place. */
const LEAVING = new Set<Handle>();
forgetIn(HIDDEN, LEAVING);
/** Shown again, once no flight has it for a stand-in. */
function showStandIn(s: Handle): void {
  LEAVING.delete(s);
  for (const f of FLIGHTS.values()) if (f.standIn === s) return;
  if (HIDDEN.delete(s) && alive(s) && shown(s) && value(s, "visible") !== false) RD.setVisible(s, true);
}
/** Is this view hidden in paint, a stand-in a view flies from or to? (tests, the inspector) */
export function isStandInHidden(v: unknown): boolean { return HIDDEN.has(typeof v === "number" ? v : handleOf(v)); }

/** The view a motion moves, and the value it is at. */
function motionTarget(m: Handle): Handle { const t = handleOf(value(m, "target")); return t >= 0 ? t : parentOf[m]; }
function valueOf(m: Handle): number {
  const v = value(motionTarget(m), String(value(m, "attribute") ?? ""));
  return typeof v === "number" ? v : NaN;
}

/** The views coming in this step: when one end comes as the other goes, the one coming flies, and
 *  the one going does not fly to it as well. */
const COMING = new Set<Handle>();
const coming = (v: Handle): boolean => { for (const r of COMING) if (inside(v, r)) return true; return false; };

/** Its view came or went (exit.ts): fly whatever in it has a stand-in. */
function flightsFor(root: Handle, how: "enter" | "exit"): void {
  if (BY_KEY.size === 0) return;
  if (how === "enter") {
    if (COMING.size === 0) queueMicrotask(() => COMING.clear());
    COMING.add(root);
  }
  afterSettle(() => {
    if (!alive(root) || reduceMotion(root)) return;
    for (const views of BY_KEY.values()) {
      for (const t of views) {
        if (!inside(t, root) || FLIGHTS.has(t)) continue;
        const motion = motionFor(t, root, how);
        if (motion < 0) continue;
        const ends = [...views].filter((o) => o !== t && !inside(o, root) && onScreen(o, how === "enter"));
        if (ends.length !== 1 || (how === "exit" && coming(ends[0]))) continue;
        fly(t, ends[0], motion, how);
      }
    }
  });
}

/** A timed Animator's away end: where it runs from as its view comes, to as it goes (a Spring notes
 *  its own start: exit.ts). */
function timedAway(m: Handle, how: "enter" | "exit"): number | undefined {
  if (typeof (tmplOf[m]!.cls.methods as Record<string, unknown>).hold === "function") return undefined;
  const end = value(m, how === "enter" ? "from" : "to");
  return typeof end === "number" && Number.isFinite(end) ? end : undefined;
}

function fly(t: Handle, s: Handle, m: Handle, how: "enter" | "exit"): void {
  // a group carries its view as it says: the pair is the group's to move (counterpart())
  if (descends(tmplOf[m]!.cls, "AnimatorGroup")) return;
  const parent = parentOf[t], root = rootOf(t);
  const tt = tmplOf[t]!;
  if (parent < 0 || tt.written.has("paintsIn") || tt.rules.some((r) => r.attr === "paintsIn")) return;
  const away = startOf(m) ?? timedAway(m, how);
  const cur = valueOf(m);
  if (away === undefined || !Number.isFinite(cur)) return;
  const to = value(m, "to");
  const here = how === "enter" ? (typeof to === "number" && Number.isFinite(to) ? to : cur) : cur;
  if (here === away) return;
  // the frame: a blank view of its size in its place, so the layout holds still; apart from the
  // layout when the traveler was
  const num = (a: string): number => Number(value(t, a)) || 0;
  // (a layout places the frame as it placed the traveler; else it stands where the traveler stood)
  const apart = value(t, "ignoreLayout") === true || layoutMember(parent) < 0;
  const fo = (objectOf(parent) as unknown as { createView(tag: string, p: Record<string, unknown>): unknown })
    .createView("View", { ...(apart ? { x: num("x"), y: num("y") } : {}), width: apart ? 0 : num("width"), height: apart ? 0 : num("height"), ignoreLayout: value(t, "ignoreLayout") === true, pointerEvents: "none" });
  const frame = handleOf(fo);
  moveBefore(parent, frame, t);
  // its box is the flight's: what computes x, y, width and height waits
  const held: number[] = [];
  const literal: Flight["literal"] = {};
  for (const slot of SLOTS) {
    const id = ruleComputing(t, slot);
    if (id < 0) literal[slot] = num(slot);
    else { holdRule(id); held.push(id); }
  }
  const f: Flight = { traveler: t, standIn: s, frame, motion: m, away, here, paintsIn: value(t, "paintsIn"), held, literal, lastStand: { ...rectOf(s) },
    size: apart ? { w: num("width"), h: num("height") } : null };
  FLIGHTS.set(t, f);
  if (LEAVING.has(t)) showStandIn(t);       // come again before it had gone: it flies, seen
  write(t, "paintsIn", objectOf(root));
  if (shown(t)) RD.setPointerEvents(t, "none");
  // a copy flies: the view it comes from (or goes to) stays shown
  if (value(t, "matchCopy") !== true) { HIDDEN.add(s); if (shown(s)) RD.setVisible(s, false); }
  place(f);
  sharedClock.add(TICKER as never);
}

/** Where the traveler lands, in the app's frame: its frame's rectangle; apart from the layout,
 *  the frame's place with the traveler's own size, scaled as the frame's parent is. */
function landingOf(f: Flight): Rect {
  const r = rectOf(f.frame);
  if (f.size === null) return r;
  const p = parentOf[f.frame], pw = p >= 0 ? Number(value(p, "width")) || 0 : 0;
  const k = p >= 0 && pw > 0 ? rectOf(p).width / pw : 1;
  return { ...r, width: f.size.w * k, height: f.size.h * k };
}

function place(f: Flight): void {
  const v = valueOf(f.motion);
  const p = Number.isFinite(v) ? (v - f.away) / (f.here - f.away) : 1;
  if (alive(f.standIn)) f.lastStand = { ...rectOf(f.standIn) };
  const a = f.lastStand, b = landingOf(f);
  const mix = (x: number, y: number): number => x + (y - x) * p;
  write(f.traveler, "x", mix(a.x, b.x));
  write(f.traveler, "y", mix(a.y, b.y));
  write(f.traveler, "width", Math.max(0, mix(a.width, b.width)));
  write(f.traveler, "height", Math.max(0, mix(a.height, b.height)));
}

/** The motion is at rest (or the traveler went): back in its place, the stand-in shown. */
function land(f: Flight): void {
  FLIGHTS.delete(f.traveler);
  const t = f.traveler, s = f.standIn;
  if (HIDDEN.has(s) && alive(s) && insideExiting(s)) LEAVING.add(s); else showStandIn(s);
  if (alive(f.frame)) discard(f.frame);
  if (!alive(t)) return;
  write(t, "paintsIn", f.paintsIn);
  for (const slot of SLOTS) { const v = f.literal[slot]; if (v !== undefined) write(t, slot, v); }
  for (const id of f.held) releaseRule(id, true);
  if (shown(t)) RD.setPointerEvents(t, isExiting(t) ? "none" : String(value(t, "pointerEvents") ?? ""));
}

const TICKER = {
  $tick(): boolean {
    for (const f of [...FLIGHTS.values()]) {
      const gone = !alive(f.traveler) || !alive(f.frame);
      if (gone || (value(f.motion, "running") !== true && !insideExiting(f.traveler))) { land(f); continue; }
      place(f);
    }
    for (const s of [...LEAVING]) if (!insideExiting(s)) showStandIn(s);
    return FLIGHTS.size > 0 || LEAVING.size > 0;
  },
  $rebase(): void {},
};

provideFlight(flightsFor);
provideLandWithin((v: Handle) => {
  for (const f of [...FLIGHTS.values()]) if (inside(f.traveler, v)) land(f);
});

/** The view inside `v` with the key, on screen first (View.matched). */
export function matched(v: Handle, key: unknown): unknown {
  if (typeof key !== "string" || key === "") return null;
  const mine = [...(BY_KEY.get(key) ?? [])].filter((o) => alive(o) && inside(o, v));
  const h = mine.find((o) => onScreen(o, true)) ?? mine[0];
  return h === undefined ? null : objectOf(h);
}
/** The one other view on screen with `v`'s key, or null (View.counterpart). */
export function counterpart(v: Handle): unknown {
  const key = KEY_OF.get(v);
  if (key === undefined || key === "") return null;
  const others = [...(BY_KEY.get(key) ?? [])].filter((o) => o !== v && onScreen(o, true));
  return others.length === 1 ? objectOf(others[0]) : null;
}

/** Is this view flying now? (tests, the inspector) */
export function isFlying(v: unknown): boolean { return FLIGHTS.has(typeof v === "number" ? v : handleOf(v)); }
