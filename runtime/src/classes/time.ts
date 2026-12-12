// classes/time — Time: the clock as a member. It brings the current time into the tree as FACTS a
// `{ }` reads (`now`, `year`, `month`, `day`, `hour`, `minute`, `second`, `weekday`), and as a TICK
// its `onTick(dt)` handler takes.
//
//     clock: Time [ tick = minute ],
//     label: Text [ text = { pad(app.clock.hour) + ":" + pad(app.clock.minute) } ],
//     physics: Time [ tick = frame, onTick(dt) { classroot.step(dt) } ],
//
// TICK. `frame` rides the one shared clock (animate.ts). `second`, `minute`, `hour` and `day` are
// ALIGNED alarms: `minute` fires when the minute turns, each firing re-aimed at the next boundary
// from the real clock, so a page asleep for an hour gets one tick on its return. A number is a
// period in milliseconds, counted from the last firing. A tick's `dt` is clamped: a frame's to about
// four frames, a calendar tier's or a period's to one period.
//
// FACTS are numbers in the local zone, Temporal's conventions (month 1–12; weekday 1–7, Monday 1).
// A tracked read sees them as of the last tick, through one cell per fact, so a reader of `minute`
// wakes once a minute while `now` moves every frame; an untracked read (a handler, a method)
// samples the real clock at that moment.
//
// IDLE-ZERO. Nothing ticks until a fact is read tracked or an `onTick` exists, and while
// `running` and the page is visible (the App's `pageVisible`); on the page's return the facts catch
// up at once. A Time discarded leaves the clock and drops its alarm.
//
// A per-tick exception must not wedge the page: each throw is said with the Time named, and three
// in a row stop it (`running = false`; a program restarts it once its handler is fixed).
//
//   CLOCK[h]   a Time's state: its ticker or alarm, its last tick, its facts and their cells

import { defineClass, type AttrSpec } from "../engine/describe.js";
import { kernel, trackCell, touchCell, isTracking, noteOrigin, profileHook } from "../reactive.js";
import { sharedClock, type Ticker } from "../animate.js";
import { timeHost } from "../wallclock.js";
import { diag } from "../errors.js";
import { tmplOf, rootOf, alive, onForget, type Handle } from "../engine/store.js";
import { read, value, write } from "../engine/values.js";
import { addInternalRule } from "../engine/rules.js";
import { callHandlerRaw as callHandler } from "../engine/objects.js";
import { authoredName } from "../engine/facts.js";
import { Node } from "./node.js";

export type Tick = "frame" | "second" | "minute" | "hour" | "day" | number;

/** The largest step a per-frame onTick is handed, in seconds (~4 frames at 60 Hz). */
const MAX_FRAME_DT = 1 / 15;
/** A calendar tier's clamp: one period. */
const PERIOD_S: Record<string, number> = { frame: MAX_FRAME_DT, second: 1, minute: 60, hour: 3600, day: 86_400 };
const periodS = (tick: Tick): number => (typeof tick === "number" ? tick / 1000 : PERIOD_S[tick]);

const FACTS = ["now", "year", "month", "day", "hour", "minute", "second", "weekday"] as const;
type Fact = (typeof FACTS)[number];

/** The facts of the instant `t`, in FACTS order. */
function factsOf(t: number): number[] {
  const d = new Date(t), w = d.getDay();
  return [t, d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), w === 0 ? 7 : w];
}

/** The tier's boundary at or before `t` (a period has none: `t` is its own floor). */
export function floorTick(t: number, tick: Tick): number {
  if (tick === "frame" || typeof tick === "number") return t;
  if (tick === "second") return Math.floor(t / 1000) * 1000;
  const d = new Date(t);
  if (tick === "minute") d.setSeconds(0, 0);
  else if (tick === "hour") d.setMinutes(0, 0, 0);
  else d.setHours(0, 0, 0, 0);
  return d.getTime();
}
/** The first boundary after `t` (hour and day through Date, so a DST shift lands where it is). */
export function nextTick(t: number, tick: Tick): number {
  if (typeof tick === "number") return t + tick;
  const at = floorTick(t, tick);
  if (tick === "frame") return at;
  if (tick === "second") return at + 1000;
  if (tick === "minute") return at + 60_000;
  const d = new Date(at);
  if (tick === "hour") d.setHours(d.getHours() + 1); else d.setDate(d.getDate() + 1);
  return d.getTime();
}

interface Clock {
  ticker: Ticker;
  onClock: boolean;
  alarm: unknown;
  lastFrame: number | null;
  lastTick: number;
  started: boolean;
  demanded: boolean;
  pageVisible: boolean;
  throws: number;
  facts: number[];
  /** A cell per fact, made on its first tracked read. */
  cells: number[];
}
const CLOCK: (Clock | undefined)[] = [];
onForget((h) => {
  const c = CLOCK[h];
  if (c === undefined) return;
  disarm(c);
  for (const cell of c.cells) if (cell >= 0) kernel().freeCell(cell);
  CLOCK[h] = undefined;
});

const tickOf = (h: Handle): Tick => { const t = value(h, "tick"); return typeof t === "number" ? t : (String(t) as Tick); };
const who = (h: Handle): string => { const n = authoredName(h); return `Time${n !== null ? ` '${n}'` : ""}`; };

function wants(h: Handle, c: Clock): boolean {
  return c.started && value(h, "running") !== false && c.pageVisible && (c.demanded || tmplOf[h]!.handlers.has("onTick"));
}
function sync(h: Handle): void {
  const c = CLOCK[h];
  if (c === undefined) return;
  if (wants(h, c)) arm(h, c); else disarm(c);
}
function arm(h: Handle, c: Clock): void {
  const tick = tickOf(h);
  if (tick === "frame") {
    clearAlarm(c);
    if (!c.onClock) { c.onClock = true; c.lastFrame = null; sharedClock.add(c.ticker); }
  } else {
    leaveClock(c);
    if (c.alarm === null) { c.lastTick = floorTick(timeHost().now(), tick); schedule(h, c); }
  }
}
function disarm(c: Clock): void { leaveClock(c); clearAlarm(c); }
function leaveClock(c: Clock): void {
  if (!c.onClock) return;
  c.onClock = false; c.lastFrame = null;
  sharedClock.remove(c.ticker);
}
function clearAlarm(c: Clock): void {
  if (c.alarm === null) return;
  timeHost().clearTimeout(c.alarm);
  c.alarm = null;
}
/** Aim at the next boundary from the real clock — never an interval. */
function schedule(h: Handle, c: Clock): void {
  const now = timeHost().now(), tick = tickOf(h);
  const at = typeof tick === "number" ? c.lastTick + tick : nextTick(now, tick);
  c.alarm = timeHost().setTimeout(() => { c.alarm = null; if (alive(h)) fire(h, c); }, Math.max(0, at - now));
}
function fire(h: Handle, c: Clock): void {
  const now = timeHost().now(), tick = tickOf(h);
  // an early wake re-aims; a late one (sleep, a throttled tab) is one tick, its dt one period
  if (now < nextTick(c.lastTick, tick)) { schedule(h, c); return; }
  refresh(h, c, now);
  const dt = Math.min((now - c.lastTick) / 1000, periodS(tick));
  c.lastTick = floorTick(now, tick);
  deliver(h, c, dt);
  if (c.alarm === null && wants(h, c)) schedule(h, c);
}
/** The shared clock's call, once a frame: whether to keep ticking. */
function frame(h: Handle, c: Clock, clockNow: number): boolean {
  if (!c.onClock) return false;
  const prev = c.lastFrame;
  c.lastFrame = clockNow;
  refresh(h, c, timeHost().now());
  // both ends clamped: no enormous step after a hidden tab, no negative one at a clock handover
  if (prev !== null) deliver(h, c, Math.min(Math.max((clockNow - prev) / 1000, 0), MAX_FRAME_DT));
  return c.onClock;
}

/** The instant's facts land: each fact's readers wake only when it changed. */
function refresh(h: Handle, c: Clock, t: number): void {
  noteOrigin(`${who(h)} ticked`);
  const next = factsOf(t);
  for (let i = 0; i < next.length; i++) {
    if (c.facts[i] === next[i]) continue;
    c.facts[i] = next[i];
    if (c.cells[i] >= 0) touchCell(c.cells[i]);
  }
}

function deliver(h: Handle, c: Clock, dt: number): void {
  const m = tmplOf[h]?.handlers.get("onTick");
  if (m === undefined) return;
  const name = `onTick on ${who(h)}`;
  noteOrigin(name);
  const p = profileHook, t0 = p !== null ? (p.begin(), performance.now()) : 0;
  try {
    callHandler(m, h, [dt]);
    c.throws = 0;
    if (p !== null) p.spent("handler", name, performance.now() - t0);
  } catch (e) {
    if (p !== null) p.spent("handler", name, performance.now() - t0);
    c.throws++;
    console.error(`[Declare] ${name} threw: ${(e as Error)?.message ?? e}`, e);
    if (c.throws >= 3) {
      const how = tmplOf[h]!.rules.some((r) => r.attr === "running")
        ? diag`\`running\` is constrained, so it starts again the next time what that constraint reads changes`
        : diag`set running = true to restart it`;
      console.error(`[Declare] ${who(h)} stopped — onTick threw ${c.throws} ticks in a row; ${how}`);
      c.throws = 0;
      write(h, "running", false);
    }
  }
}

/** A Time as it is made — before any rule runs, so the first rule that reads a fact finds its clock
 *  and is tracked: its facts stand as of now. */
function make(h: Handle): void {
  const c: Clock = {
    ticker: { perpetual: true, $tick: (now) => frame(h, c, now), $rebase: (delta) => { if (c.lastFrame !== null) c.lastFrame += delta; } },
    onClock: false, alarm: null, lastFrame: null, lastTick: 0, started: true, demanded: false, pageVisible: true, throws: 0,
    facts: factsOf(timeHost().now()), cells: FACTS.map(() => -1),
  };
  CLOCK[h] = c;
}

/** …and once built: the page's visibility is watched, and its tick arms if anything wants it. */
function start(h: Handle): void {
  const c = CLOCK[h]!;
  const app = rootOf(h);
  if (app !== h && tmplOf[app]!.cls.attrs.pageVisible !== undefined) {
    addInternalRule(h, () => {
      const v = read(app, "pageVisible") !== false;
      if (v === c.pageVisible) return;
      c.pageVisible = v;
      if (v) refresh(h, c, timeHost().now());   // back on screen: the facts catch up at once
      sync(h);
    });
  }
  sync(h);
}

/** A fact: tracked, as of the last tick (and the clock is wanted from now); untracked, the real
 *  clock's now. */
const fact = (i: number): AttrSpec => ({
  def: 0, kind: "value", readOnly: true,
  get: (h) => {
    const c = CLOCK[h];
    if (c === undefined || !isTracking()) return factsOf(timeHost().now())[i];
    if (c.cells[i] < 0) c.cells[i] = kernel().addCell(0, false);
    trackCell(c.cells[i]);
    if (!c.demanded) { c.demanded = true; sync(h); }
    return c.facts[i];
  },
});

export const Time = defineClass("Time", Node, {
  make,
  attrs: {
    tick: { def: "second", kind: "value", put: (h) => { const c = CLOCK[h]; if (c !== undefined) { disarm(c); sync(h); } } },
    running: { def: true, kind: "boolean", put: sync },
    ...Object.fromEntries(FACTS.map((f: Fact, i) => [f, fact(i)])),
  },
  rules: [start],
});
