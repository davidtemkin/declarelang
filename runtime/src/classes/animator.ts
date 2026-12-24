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

import { defineClass, descends } from "../engine/describe.js";
import { tmplOf, parentOf, alive, onForget, type Handle } from "../engine/store.js";
import { value, write, num } from "../engine/values.js";
import { ruleComputing } from "../engine/rules.js";
import { extentRule } from "../engine/extent.js";
import { membersOf } from "../engine/build.js";
import { fireHandler, objectOf } from "../engine/objects.js";
import { afterSettle, settleIfIdle } from "../reactive.js";
import { holdRule, releaseRule } from "../engine/holds.js";
import { sharedClock, DEFAULT_MOTION, type Motion, type Ticker } from "../animate.js";
import { motionToken, sample } from "../easing.js";
import { Node } from "./node.js";
import { holdPlace } from "../engine/layout.js";

const isGroup = (h: Handle): boolean => descends(tmplOf[h]?.cls ?? null, "AnimatorGroup");
const isAnimating = (h: Handle): boolean => tmplOf[h]?.cls.family === "animator";
/** Driven by a group (it never joins the clock itself). */
const grouped = (h: Handle): boolean => parentOf[h] >= 0 && isGroup(parentOf[h]);
/** The view it moves: the nearest ancestor that is not an animator. */
function targetOf(h: Handle): Handle {
  let t = parentOf[h];
  while (t >= 0 && isAnimating(t)) t = parentOf[t];
  return t;
}
const fire = (h: Handle, name: "onStart" | "onRepeat" | "onStop"): void => { fireHandler(h, name); };
const settleOutside = settleIfIdle;

// ── the ledger: who moves which attribute, and where it ends ─────────────────────────────────

interface Entry { expected: number; count: number; displaced: number }
const LEDGER = new Map<Handle, Map<string, Entry>>();
onForget((h) => { LEDGER.delete(h); });

// ── an animator's journey ────────────────────────────────────────────────────────────────────

interface Run {
  live: boolean; target: Handle; attr: string; delta: number; fromJump: number; traveled: number;
  duration: number; motion: Motion; cyclesLeft: number; elapsed: number; lastNow: number | null;
  ticker: Ticker;
}
const RUN: (Run | undefined)[] = [];
onForget((h) => { const r = RUN[h]; if (r !== undefined) { if (r.live) { sharedClock.remove(r.ticker); release(r, false); } RUN[h] = undefined; } });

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

function start(h: Handle): void {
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
  if (e === undefined) ledger.set(attr, (e = { expected: 0, count: 0, displaced: -1 }));
  if (e.count === 0) {
    // the rule that otherwise computes it waits while it moves
    const own = ruleComputing(target, attr);
    e.displaced = own >= 0 ? own : (attr === "width" || attr === "height" ? extentRule(target, attr) : -1);
    if (e.displaced >= 0) holdRule(e.displaced, true);
    // (a place its parent's layout gives it: held from the layout until it lands)
    if (attr === "x" || attr === "y") holdPlace(target, attr, true);
  }
  const pre = num(target, attr);
  const from = value(h, "from");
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
  // (written bare, a curve's name was resolved as it was compiled; chosen in a { }, it is a name)
  const easing = value(h, "easing") as Motion | string | null;
  r.motion = (typeof easing === "string" ? motionToken(easing) : easing) ?? DEFAULT_MOTION;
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

interface Group { live: boolean; active: Handle[]; cyclesLeft: number; ticker: Ticker }
const GROUP: (Group | undefined)[] = [];
onForget((h) => { const g = GROUP[h]; if (g !== undefined) { if (g.live) sharedClock.remove(g.ticker); GROUP[h] = undefined; } });
function groupOf(h: Handle): Group {
  let g = GROUP[h];
  if (g === undefined) GROUP[h] = g = { live: false, active: [], cyclesLeft: 1, ticker: { perpetual: false, $moving: () => [h], $tick: (now: number) => { const go = tickGroup(h, now, false); settleOutside(); return go; } } as Ticker };
  return g;
}
const membersIn = (h: Handle): Handle[] => membersOf(h).filter(isAnimating);
const live = (m: Handle): boolean => (isGroup(m) ? GROUP[m]?.live : RUN[m]?.live) === true;
const startOne = (m: Handle): void => (isGroup(m) ? startGroup(m) : start(m));
const tickOne = (m: Handle, now: number, frozen: boolean): boolean => (isGroup(m) ? tickGroup(m, now, frozen) : tick(m, now, frozen));

function startGroup(h: Handle): void {
  const g = groupOf(h);
  request(h, true);
  if (g.live) return;
  g.live = true;
  write(h, "running", true); write(h, "arrived", false);
  const rep = value(h, "repeat");
  g.cyclesLeft = typeof rep === "number" ? rep : 1;
  g.active = membersIn(h);
  if (!grouped(h) && value(h, "paused") !== true) sharedClock.add(g.ticker);
  fire(h, "onStart");
}
function stopGroup(h: Handle): void {
  const g = groupOf(h);
  request(h, false);
  if (!g.live) return;
  if (!grouped(h)) sharedClock.remove(g.ticker);
  for (const m of g.active) if (live(m)) (isGroup(m) ? stopGroup(m) : stop(m));
  endGroup(h, g);
}
function tickGroup(h: Handle, now: number, frozen: boolean): boolean {
  const g = GROUP[h];
  if (g === undefined || !g.live || !alive(h)) return false;
  if (frozen || value(h, "paused") === true) { for (const m of g.active) if (live(m)) tickOne(m, now, true); return true; }
  if (value(h, "process") === "sequential") {
    const head = g.active[0];
    if (head !== undefined) {
      if (!live(head)) startOne(head);   // started as it is reached: its `from` sampled now
      if (!tickOne(head, now, false)) g.active.shift();
    }
  } else {
    let i = 0;
    while (i < g.active.length) {
      const m = g.active[i];
      if (!live(m)) startOne(m);
      if (tickOne(m, now, false)) i++; else g.active.splice(i, 1);
    }
  }
  if (g.active.length > 0) return true;
  if (g.cyclesLeft > 1) { g.cyclesLeft -= 1; fire(h, "onRepeat"); g.active = membersIn(h); return true; }
  write(h, "arrived", true);
  endGroup(h, g);
  return g.live;
}
function endGroup(h: Handle, g: Group): void {
  g.live = false;
  write(h, "running", false);
  g.active = [];
  fire(h, "onStop");
}

// ── the classes ──────────────────────────────────────────────────────────────────────────────

/** One not driven by a group answers its `started` once built: from the close of the settle that
 *  built it (so it samples its `from` from the tree as built), starting then if `started` says so. */
const ANSWERS: (true | undefined)[] = [];
onForget((h) => { ANSWERS[h] = undefined; });
function autoStart(h: Handle): void {
  if (grouped(h)) return;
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
    else for (const m of GROUP[h]!.active) { const r = RUN[m]; if (r !== undefined && r.live) r.lastNow = now; }
    sharedClock.add(s.ticker);
  }
}

const motionAttrs = {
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
  methods: { start: start as never, stop: stop as never },
  rules: [autoStart],
});

export const AnimatorGroup = defineClass("AnimatorGroup", Node, {
  family: "animator",
  attrs: { ...motionAttrs, process: { def: "sequential", kind: "value" } },
  methods: { start: startGroup as never, stop: stopGroup as never },
  rules: [autoStart],
});
