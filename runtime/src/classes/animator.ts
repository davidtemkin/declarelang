// classes/animator — Animator and AnimatorGroup: an attribute moved over time (a tween), and a set
// of them run together or one after another.
//
//   Animator [ attribute = x, to = 300, duration = 400, easing = …, started = true ]
//
// AN ANIMATOR moves its `attribute` of the view it belongs to (the nearest ancestor that is not
// itself an animator) by `to` − `from` (or by `to`, when `relative`), over `duration` ms on its
// `easing`, `repeat` times; `start()`/`stop()` or `started`; `paused` holds it where it is. It says
// `running` while it moves and `arrived` once it lands; `onStart`, `onRepeat`, `onStop`.
//
// THE LEDGER. Several animators may move one attribute at once: each adds its own share of the
// change (`traveled`), and the attribute's expected end is the sum of theirs. While any moves it,
// the rule that otherwise computes the attribute is suspended; when the last lands, the attribute
// takes the expected end exactly and that rule resumes.
//
// AN ANIMATOR GROUP coordinates its members (animators and nested groups): `process =
// simultaneous` runs them together, `sequential` one after another (each started as it is reached,
// so it samples its `from` then); `repeat` cycles. Its settings a member omits — attribute, to,
// from, duration, easing, relative — the member takes from it (lowered so: lower.ts cascade).
//
// One ticker on the shared clock per running animator or group not driven by a group.
//
//   RUN[h]     an animator's journey; GROUP[h] a group's

import { arriving, isEnterMotion, entered } from "../engine/exit.js";
import { defineClass, descends } from "../engine/describe.js";
import { tmplOf, parentOf, alive, onForget, forgetIn, forgetAt, type Handle } from "../engine/store.js";
import { value, write, num, cellOf } from "../engine/values.js";
import { ruleComputing } from "../engine/rules.js";
import { extentRule } from "../engine/extent.js";
import { provideHanded, setByState, keepUnder, restate, setterRule } from "../engine/setter.js";
import { membersOf } from "../engine/build.js";
import { fireHandler, objectOf, handleOf } from "../engine/objects.js";
import { afterSettle, settleIfIdle, kernel } from "../reactive.js";
import { holdRule, releaseRule, ruleHeld } from "../engine/holds.js";
import { sharedClock, DEFAULT_MOTION, provideDrivenCells, type Motion, type Ticker } from "../animate.js";
import { motionToken, sample } from "../easing.js";
import { Node } from "./node.js";
import { holdPlace } from "../engine/layout.js";

const isGroup = (h: Handle): boolean => descends(tmplOf[h]?.cls ?? null, "AnimatorGroup");
const isAnimating = (h: Handle): boolean => tmplOf[h]?.cls.family === "animator";
/** Driven by a group (it never joins the clock itself). */
const grouped = (h: Handle): boolean => parentOf[h] >= 0 && isGroup(parentOf[h]);
/** The view it moves: the `target` it names, or the one its nearest group names (a group's target
 *  is its members' unless one names its own), else the nearest ancestor that is not an animator. */
export function targetOf(h: Handle): Handle {
  for (let x = h; x >= 0 && isAnimating(x); x = parentOf[x]) {
    const t = value(x, "target");
    if (t != null) { const k = handleOf(t); if (k >= 0) return k; }
    // a target given and empty (no tile to fly from) moves nothing
    const tt = tmplOf[x];
    if (tt !== undefined && (tt.written.has("target") || tt.rules.some((r) => r.attr === "target"))) return -1;
  }
  let t = parentOf[h];
  while (t >= 0 && isAnimating(t)) t = parentOf[t];
  return t;
}

/** What a member of a group does as its turn comes and as the run ends, by kind (a Spring takes
 *  its turn by moving to its `to`, from its `from` when the run started from rest; a Keep holds a
 *  value and gives it back): classes/spring.ts, classes/keep.ts. */
const TURNS = new Map<string, { turn: (m: Handle, fromRest: boolean) => void; ended?: (m: Handle) => void }>();
export function provideTurn(cls: string, f: { turn: (m: Handle, fromRest: boolean) => void; ended?: (m: Handle) => void }): void { TURNS.set(cls, f); }
const turnsOf = (m: Handle): { turn: (m: Handle, fromRest: boolean) => void; ended?: (m: Handle) => void } | undefined => {
  for (let c = tmplOf[m]?.cls ?? null; c !== null; c = c.base) { const f = TURNS.get(c.name); if (f !== undefined) return f; }
  return undefined;
};
/** Has `m`'s turn come in a run of its group now going? (A grouped Spring moves only then.) */
export function hasTurned(m: Handle): boolean { const g = GROUP[parentOf[m]]; return g !== undefined && g.live && g.turned.includes(m); }
/** Is `m` a member of a group (it moves only when its group runs it)? */
export const inGroup = (m: Handle): boolean => grouped(m);
const fire = (h: Handle, name: "onStart" | "onRepeat" | "onStop"): void => { fireHandler(h, name); };
const settleOutside = settleIfIdle;

// ── the ledger: who moves which attribute, and where it ends ─────────────────────────────────

/** `moved`: what sets the attribute changed hands while it moved (a State applied or lifted). */
interface Entry { expected: number; count: number; displaced: number; moved: boolean }
const LEDGER = new Map<Handle, Map<string, Entry>>();
provideHanded((h, attr) => { const e = LEDGER.get(h)?.get(attr); if (e !== undefined) e.moved = true; });
forgetIn(LEDGER);

// ── an animator's journey ────────────────────────────────────────────────────────────────────

interface Run {
  live: boolean; target: Handle; attr: string; delta: number; fromJump: number; traveled: number;
  duration: number; motion: Motion; cyclesLeft: number; elapsed: number; lastNow: number | null;
  ticker: Ticker;
}
const RUN: (Run | undefined)[] = [];
onForget((h) => { const r = RUN[h]; if (r !== undefined) { if (r.live) { sharedClock.remove(r.ticker); release(r, false); } RUN[h] = undefined; } });

// the cells its runs drive now (a layout follows them rather than gliding)
provideDrivenCells(function* () {
  for (const r of RUN) if (r !== undefined && r.live && r.target >= 0 && r.attr !== "") { const c = cellOf(r.target, r.attr); if (c >= 0) yield c; }
});

function runOf(h: Handle): Run {
  let r = RUN[h];
  if (r === undefined) {
    const made: Run = {
      live: false, target: -1, attr: "", delta: 0, fromJump: 0, traveled: 0, duration: 0, motion: DEFAULT_MOTION, cyclesLeft: 1, elapsed: 0, lastNow: null,
      ticker: { perpetual: false, $moving: () => [h], $tick: (now: number) => { const go = tick(h, now, false); settleOutside(); return go; }, $rebase: (d: number) => { if (made.lastNow !== null) made.lastNow += d; } } as Ticker,
    };
    RUN[h] = r = made;
  }
  return r;
}

/** `started` written by the verbs themselves (not where a rule computes it), so its put does not
 *  start or stop again. */
let requesting = false;
function request(h: Handle, on: boolean): void {
  if (value(h, "started") === on || grouped(h) || tmplOf[h]!.rules.some((x) => x.attr === "started")) return;
  requesting = true;
  try { write(h, "started", on); } finally { requesting = false; }
}

/** Its curve. (Written bare, a curve's name was resolved as it was compiled; chosen in a { }, it is a name.) */
function motionOf(h: Handle): Motion {
  const easing = value(h, "easing") as Motion | string | null;
  return (typeof easing === "string" ? motionToken(easing) : easing) ?? DEFAULT_MOTION;
}

function start(h: Handle, here = false): void {
  const r = runOf(h);
  request(h, true);
  if (r.live) return;
  const target = targetOf(h), attr = String(value(h, "attribute") ?? "");
  if (target < 0 || attr === "") return;
  r.target = target; r.attr = attr;
  let ledger = LEDGER.get(target);
  if (ledger === undefined) LEDGER.set(target, (ledger = new Map()));
  let e = ledger.get(attr);
  const fresh = e === undefined;
  if (e === undefined) ledger.set(attr, (e = { expected: 0, count: 0, displaced: -1, moved: false }));
  if (e.count === 0) {
    // the rule that otherwise computes it waits while it moves
    const own = ruleComputing(target, attr);
    e.displaced = own >= 0 ? own : (attr === "width" || attr === "height" ? extentRule(target, attr) : -1);
    if (e.displaced >= 0) holdRule(e.displaced, true);
    // (a place its parent's layout gives it: held from the layout until it lands)
    if (attr === "x" || attr === "y") holdPlace(target, attr, true);
  }
  const pre = num(target, attr);
  const from = here ? null : value(h, "from");
  // (a `from` moves the attribute there at once: on one another animator is moving, where that one
  // will leave it moves as far)
  r.fromJump = typeof from === "number" ? from - pre : 0;
  if (fresh) e.expected = typeof from === "number" ? from : pre; else e.expected += r.fromJump;
  const to = num(h, "to");
  r.delta = value(h, "relative") === true ? to : to - e.expected;
  e.expected += r.delta;
  e.count += 1;
  r.traveled = 0;
  r.duration = num(h, "duration");
  r.motion = motionOf(h);
  const rep = value(h, "repeat");
  r.cyclesLeft = typeof rep === "number" ? rep : 1;
  r.ticker.perpetual = r.cyclesLeft === Infinity;
  r.elapsed = 0;
  r.lastNow = sharedClock.now();
  r.live = true;
  write(h, "running", true); write(h, "arrived", false);
  if (!grouped(h) && value(h, "paused") !== true) sharedClock.add(r.ticker);
  fire(h, "onStart");
}

/** A run turned round (engine/exit.ts: a view wanted again while it goes, or hidden while it comes):
 *  it carries on from where it is toward its `to` as that is now, over a whole `duration`. The
 *  attribute stays its own throughout, given back only at the end, and neither onStop nor onStart
 *  fires: it has not stopped. */
function turn(h: Handle): void {
  const r = runOf(h), e = LEDGER.get(r.target)?.get(r.attr);
  if (!r.live || e === undefined) return;
  // what it had left to go is no longer coming; a relative one's new `to` is from where that would have
  // ended (out by 60, back by 60: where it began)
  const left = r.fromJump + r.delta - r.traveled, to = num(h, "to");
  e.expected -= left;
  r.delta = value(h, "relative") === true ? left + to : to - e.expected;
  e.expected += r.delta;
  r.fromJump = 0;
  r.traveled = 0;
  r.duration = num(h, "duration");
  r.motion = motionOf(h);
  r.elapsed = 0;
  r.lastNow = sharedClock.now();
}

function stop(h: Handle): void {
  const r = runOf(h);
  request(h, false);
  if (!r.live) return;
  if (!grouped(h)) sharedClock.remove(r.ticker);
  release(r, false);   // halted where it is
  end(h, r);
}

/** One frame: true while it keeps moving. */
function tick(h: Handle, now: number, frozen: boolean): boolean {
  const r = RUN[h];
  if (r === undefined || !r.live || !alive(h)) return false;
  if (r.lastNow === null) r.lastNow = now;
  const dt = Math.max(now - r.lastNow, 0);
  r.lastNow = now;
  if (value(h, "paused") === true || frozen) return true;
  r.elapsed += dt;
  while (r.duration > 0 && r.elapsed >= r.duration && r.cyclesLeft > 1) { r.elapsed -= r.duration; r.cyclesLeft -= 1; fire(h, "onRepeat"); }
  const t = r.duration > 0 ? Math.min(r.elapsed / r.duration, 1) : 1;
  if (t >= 1) {
    release(r, true);                 // the whole change, exactly
    write(h, "arrived", true);        // before onStop: its handler reads it landed
    end(h, r);
    return r.live;                    // an onStop that started it again keeps it on the clock
  }
  const contribution = r.fromJump + sample(r.motion, t, r.delta) * r.delta;
  write(r.target, r.attr, num(r.target, r.attr) + contribution - r.traveled);
  r.traveled = contribution;
  return true;
}

/** Its share of the attribute given up (finalize: landed whole; else halted where it is). */
function release(r: Run, finalize: boolean): void {
  if (r.target < 0) return;
  const ledger = LEDGER.get(r.target), e = ledger?.get(r.attr);
  if (ledger === undefined || e === undefined) return;
  e.count -= 1;
  if (finalize && e.count > 0) {
    write(r.target, r.attr, num(r.target, r.attr) + r.fromJump + r.delta - r.traveled);
    r.traveled = r.fromJump + r.delta;
  }
  if (e.count <= 0) {
    ledger.delete(r.attr);
    if (finalize) write(r.target, r.attr, e.expected);   // the exact end
    if (e.displaced >= 0) releaseRule(e.displaced, false, true);   // what computes it, back (when nothing else holds it)
    // (what sets it changed hands meanwhile: it is the new one's now. A State's, with where the motion
    // ended kept for when the State lifts; else the rule that computes it, if one does)
    if (e.moved) {
      if (setByState(r.target, r.attr)) { if (finalize) keepUnder(r.target, r.attr, e.expected); restate(r.target, r.attr); }
      else { const now = setterRule(r.target, r.attr); if (now >= 0 && !ruleHeld(now)) kernel().run(now); }
    }
    if (r.attr === "x" || r.attr === "y") holdPlace(r.target, r.attr, false);
  } else if (!finalize) e.expected -= r.fromJump + r.delta - r.traveled;
}
function end(h: Handle, r: Run): void {
  r.live = false;
  write(h, "running", false);
  r.target = -1;
  fire(h, "onStop");
}

// ── a group ──────────────────────────────────────────────────────────────────────────────────

interface Group {
  live: boolean;
  /** the members whose turn has not come this run, in tree order (LZX's actAnim) */
  active: Handle[];
  /** the members whose turn has come this run */
  turned: Handle[];
  /** the rules of what its members move, held for the whole run and given back together at its end
   *  (not member by member: a sequence would hand an attribute back halfway through) */
  held: number[]; holding: boolean;
  /** started from rest (not turned round while running): a member's `from` applies */
  fromRest: boolean;
  cyclesLeft: number; ticker: Ticker;
}
const GROUP: (Group | undefined)[] = [];
onForget((h) => { const g = GROUP[h]; if (g !== undefined) { if (g.live) sharedClock.remove(g.ticker); GROUP[h] = undefined; } });
function groupOf(h: Handle): Group {
  let g = GROUP[h];
  if (g === undefined) GROUP[h] = g = { live: false, active: [], turned: [], held: [], holding: false, fromRest: true, cyclesLeft: 1, ticker: { perpetual: false, $moving: () => [h], $tick: (now: number) => { const go = tickGroup(h, now, false); settleOutside(); return go; } } as Ticker };
  return g;
}
const membersIn = (h: Handle): Handle[] => membersOf(h).filter(isAnimating);
const live = (m: Handle): boolean => (isGroup(m) ? GROUP[m]?.live : RUN[m]?.live) === true;
/** Is a member moving: its run, a group's, or a motion that moves itself (a Spring) running? */
const moving = (m: Handle): boolean => live(m) || value(m, "running") === true;
const tickOne = (m: Handle, now: number, frozen: boolean): boolean => (isGroup(m) ? tickGroup(m, now, frozen) : tick(m, now, frozen));

/** A member's turn: it starts (a Spring or a Keep by its own kind's turn). */
function begin(g: Group, m: Handle): void {
  if (!g.turned.includes(m)) g.turned.push(m);
  const f = turnsOf(m);
  if (f !== undefined) f.turn(m, g.fromRest);
  else if (g.fromRest) { if (isGroup(m)) startGroup(m); else if (!live(m)) start(m); }
  // (its group turned round: from where it is)
  else if (isGroup(m)) { if (live(m)) turnGroup(m); else startGroup(m, true); }
  else if (live(m)) turn(m);
  else start(m, true);
}
/** Begin the members whose turn has come: all at once, or the next in sequence once every member
 *  before it has finished. */
function advance(h: Handle, g: Group): void {
  if (value(h, "process") === "sequential") {
    if (g.active.length > 0 && !g.turned.some(moving)) begin(g, g.active.shift()!);
  } else while (g.active.length > 0) begin(g, g.active.shift()!);
}
/** Take what every member moves: the rule that sets it now waits for the run (a place its view's
 *  layout gives is the layout's). */
function holdFor(h: Handle, g: Group): void {
  g.holding = true;
  const visit = (x: Handle): void => {
    for (const m of membersIn(x)) {
      if (isGroup(m)) { visit(m); continue; }
      const t = targetOf(m), a = String(value(m, "attribute") ?? "");
      if (t < 0 || a === "") continue;
      // (a size nothing writes is its content's to measure: that waits too)
      const own = ruleComputing(t, a), id = own >= 0 ? own : a === "width" || a === "height" ? extentRule(t, a) : -1;
      if (id >= 0 && !g.held.includes(id)) { holdRule(id); g.held.push(id); }
    }
  };
  visit(h);
}

/** A group's run turned round: its members take their turns again, each from where it is. One still
 *  on its way waits there until its turn comes; a Keep already holding goes on holding. */
function turnGroup(h: Handle): void {
  const g = groupOf(h);
  if (!g.live || !g.holding) return;   // (started in this settle: nothing has begun)
  g.fromRest = false;
  const holding = g.turned.filter((m) => turnsOf(m)?.ended !== undefined);
  g.active = membersIn(h).filter((m) => !holding.includes(m));
  g.turned = holding;
  advance(h, g);
}
const turnRound = (h: Handle): void => { if (isGroup(h)) turnGroup(h); else turn(h); };

function startGroup(h: Handle, here = false): void {
  const g = groupOf(h);
  request(h, true);
  if (g.live) return;
  g.live = true;
  write(h, "running", true); write(h, "arrived", false);
  const rep = value(h, "repeat");
  g.cyclesLeft = typeof rep === "number" ? rep : 1;
  g.active = membersIn(h);
  g.turned = [];
  g.fromRest = !here;
  g.holding = false;
  if (!grouped(h) && value(h, "paused") !== true) sharedClock.add(g.ticker);
  fire(h, "onStart");
  // it takes hold and its first members begin in the settle that started it (a frame drawn before
  // its first tick would show its views where they were), once what onStart wrote has reached what
  // its members read (a spring's `from`)
  afterSettle(() => { if (g.live && !g.holding && value(h, "paused") !== true) { holdFor(h, g); advance(h, g); } });
}
function stopGroup(h: Handle): void {
  const g = groupOf(h);
  request(h, false);
  if (!g.live) return;
  if (!grouped(h)) sharedClock.remove(g.ticker);
  for (const m of new Set([...g.turned, ...g.active])) if (moving(m)) (objectOf(m) as unknown as { stop(): void }).stop();
  endGroup(h, g);
}
function tickGroup(h: Handle, now: number, frozen: boolean): boolean {
  const g = GROUP[h];
  if (g === undefined || !g.live || !alive(h)) return false;
  if (frozen || value(h, "paused") === true) { for (const m of g.turned) if (live(m)) tickOne(m, now, true); return true; }
  if (!g.holding) holdFor(h, g);
  advance(h, g);
  // (its timed members and groups step on its frame; a Spring steps on its own)
  for (const m of g.turned) if (live(m)) tickOne(m, now, false);
  if (g.active.length > 0 || g.turned.some(moving)) return true;
  if (g.cyclesLeft > 1) { g.cyclesLeft -= 1; fire(h, "onRepeat"); g.active = membersIn(h); g.turned = []; g.fromRest = true; return true; }
  write(h, "arrived", true);
  endGroup(h, g);
  return g.live;
}
function endGroup(h: Handle, g: Group): void {
  g.live = false;
  write(h, "running", false);
  g.active = [];
  // what it took, given back together: each member's own end, then the rules
  for (const m of g.turned) turnsOf(m)?.ended?.(m);
  g.turned = [];
  const held = g.held;
  g.held = []; g.holding = false;
  for (let i = held.length - 1; i >= 0; i--) releaseRule(held[i], true);
  fire(h, "onStop");
}

// ── the classes ──────────────────────────────────────────────────────────────────────────────

/** One not driven by a group answers its `started` once built: from the close of the settle that
 *  built it (so it samples its `from` from the tree as built), starting then if `started` says so. */
const ANSWERS: (true | undefined)[] = [];
forgetAt(ANSWERS);
function autoStart(h: Handle): void {
  if (grouped(h)) return;
  // a timed motion that carries its view in runs its entrance as the view arrives in a running app
  // (engine/exit.ts); what it carries in may fly from a view showing the same thing (match)
  const view = parentOf[h];
  if (view >= 0 && isEnterMotion(h)) {
    if (arriving(view)) afterSettle(() => { if (alive(h)) { startAsOwn(h); entered(view); } });
    // (there from the start, or come with its page: where its entrance would leave it, as a spring is)
    else if (!isGroup(h) && value(view, "visible") !== false) {
      const target = targetOf(h), attr = String(value(h, "attribute") ?? ""), to = num(h, "to");
      if (target >= 0 && attr !== "" && Number.isFinite(to) && value(h, "relative") !== true && ruleComputing(target, attr) < 0) write(target, attr, to);
    }
  }
  afterSettle(() => {
    if (!alive(h) || ANSWERS[h] === true) return;
    ANSWERS[h] = true;
    // (through the instance's own `start` — a program's override of it is what starts: main's
    // autoStart calls this.start())
    if (value(h, "started") === true) startAsOwn(h);
  });
}
/** Start `h` as its program sees it: its own `start()` where it overrides the runtime's. */
function startAsOwn(h: Handle): void {
  if (tmplOf[h]!.methods.has("start")) (objectOf(h) as unknown as { start(): void }).start();
  else if (isGroup(h)) startGroup(h); else start(h);
}
/** `started` written (by the program, not the verbs): start or stop. */
function startedChanged(h: Handle): void {
  if (requesting || ANSWERS[h] !== true || grouped(h)) return;
  if (value(h, "started") === true) (isGroup(h) ? startGroup(h) : start(h)); else (isGroup(h) ? stopGroup(h) : stop(h));
}
/** `paused` written: off the clock, or back on it from now. */
function pausedChanged(h: Handle): void {
  if (grouped(h)) return;
  const s = isGroup(h) ? GROUP[h] : RUN[h];
  if (s === undefined || !s.live) return;
  if (value(h, "paused") === true) sharedClock.remove(s.ticker);
  else {
    const now = sharedClock.now();
    if (!isGroup(h)) RUN[h]!.lastNow = now;
    else for (const m of GROUP[h]!.turned) { const r = RUN[m]; if (r !== undefined && r.live) r.lastNow = now; }
    sharedClock.add(s.ticker);
  }
}

const motionAttrs = {
  // the view it moves, where that is not the one it belongs to (a group's is its members')
  target: { def: null, kind: "value" as const },
  attribute: { def: "", kind: "value" as const },
  to: { def: 0, kind: "number" as const },
  from: { def: null, kind: "number" as const, nullable: true },
  relative: { def: false, kind: "boolean" as const },
  duration: { def: 1000, kind: "number" as const },
  easing: { def: null, kind: "value" as const },
  repeat: { def: 1, kind: "number" as const },
  started: { def: false, kind: "boolean" as const, put: startedChanged },
  paused: { def: false, kind: "boolean" as const, put: pausedChanged },
  running: { def: false, kind: "boolean" as const, readOnly: true },
  arrived: { def: false, kind: "boolean" as const, readOnly: true },
};

export const Animator = defineClass("Animator", Node, {
  family: "animator",
  attrs: motionAttrs,
  methods: { start: ((h: Handle) => start(h)) as never, stop: stop as never, $turn: turnRound as never },
  rules: [autoStart],
});

export const AnimatorGroup = defineClass("AnimatorGroup", Node, {
  family: "animator",
  attrs: { ...motionAttrs, process: { def: "sequential", kind: "value" } },
  methods: { start: ((h: Handle) => startGroup(h)) as never, stop: stopGroup as never, $turn: turnRound as never },
  rules: [autoStart],
});
