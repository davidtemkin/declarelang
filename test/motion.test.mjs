// Motion (runtime/src/classes/spring.ts, momentum.ts, velocity.ts, drag-autoscroll.ts): a Spring
// said by duration and bounce, the hand on it (hold), the speed of a hand carried
// into the motion after it, and the drag's own speed and prediction.

import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compile } from "../compiler/dist/compile-node.js";
import { buildProgram, settle, DeclareErrors } from "../runtime/dist/index.js";
import { Clock, setClock } from "../runtime/dist/animate.js";
import { VelocityTracker, gestureBegan, gestureEnded, COAST_K } from "../runtime/dist/velocity.js";
import { dragDeltas } from "../runtime/dist/drag-autoscroll.js";
import { pointerOff } from "../runtime/dist/interaction.js";
import { ScrollPhysics } from "../runtime/dist/scroll-physics.js";
import { pinchFromWheel, pinchFromGesture, END_MS } from "../runtime/dist/trackpad-pinch.js";
import { ScrollBuilders as Scroll } from "../runtime/dist/scroll-value.js";
import { RD } from "../runtime/dist/engine/host.js";

// SwipeRow and ReorderableList are the motion app's parts, not the library's (not yet reviewed for it)
const COMPONENTS = new URL("../apps/motion/components", import.meta.url).pathname;
/** The renderer's surface object for a view (a headless run's: the test's own). */
const surfaceOf = (v) => RD.objectOf(handleOf(v));
import { write } from "../runtime/dist/engine/values.js";
import { handleOf } from "../runtime/dist/engine/objects.js";
import { isFlying, isStandInHidden } from "../runtime/dist/engine/match.js";

/** Boot like a page does: attached (to a renderer that answers any call), so the first settle
 *  closes and the app is running. */
async function running(src) {
  const app = buildProgram(await compiled(src));
  const surface = () => new Proxy({}, { get: () => () => {} });
  app.$attach({ createSurface: surface, attachRoot: () => {} }, null);
  settle();
  return app;
}

async function compiled(src) {
  const r = await compile(src);
  if (r.errors.length > 0) throw new DeclareErrors(r.errors);
  return r.program;
}
async function errorsOf(src) { return (await compile(src)).errors.map((e) => e.message); }
/** A driven clock: frames(n) advances n frames of 1/60 s and settles after each. */
function drivenClock() {
  const c = { t: 0, pending: null };
  setClock(new Clock({ now: () => c.t, request: (cb) => { c.pending = cb; return 1; }, cancel: () => { c.pending = null; } }));
  c.frames = (n) => { for (let i = 0; i < n; i++) { c.t += 1000 / 60; const cb = c.pending; c.pending = null; if (cb) cb(c.t); settle(); } };
  c.done = () => setClock(new Clock());
  return c;
}

// ── Spring: duration and bounce ─────────────────────────────────────────────

await test("a spring of any duration and bounce lands exactly on its target at any frame rate, in a Spring and in a Momentum's glide", async () => {
  const c = { t: 0, pending: null };
  setClock(new Clock({ now: () => c.t, request: (cb) => { c.pending = cb; return 1; }, cancel: () => { c.pending = null; } }));
  const app = await running(`App [ width = 100, height = 100, to: number = 0, d: number = 480, b: number = 0, x0: number = 0, x1: number = 0,
    s: Spring [ attribute = x0, to = { app.to }, duration = { app.d }, bounce = { app.b } ],
    m: Momentum [ attribute = x1, min = 0, max = 100, duration = { app.d }, bounce = { app.b } ] ]`);
  try {
    let to = 0;
    for (const d of [0, 1, 5, 10, 16, 17, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100, 480])
      for (const b of [-1, -0.9, -0.5, -0.1, 0, 0.16, 0.5, 0.8, 0.95, 1])
        for (const gap of [8, 16, 64]) {
          const say = `duration ${d}, bounce ${b}, a frame every ${gap} ms`, from = to;
          app.d = d; app.b = b; settle();
          to = to === 0 ? 100 : 0; app.to = to; app.m.glideTo(to); settle();
          let frames = 0, far = 0;
          for (; frames < (b === 1 ? 400 : 40000) && (app.s.running || app.m.running); frames++) {
            c.t += gap; const cb = c.pending; c.pending = null; if (cb) cb(c.t); settle();
            far = Math.max(far, Math.abs(app.x0 - to), Math.abs(app.x1 - to));
          }
          // (never farther off than it began: a swing past the target is less than the way there)
          assert.ok(far <= Math.abs(to - from) * (1 + 1e-9), `${say}: ${far} off`);
          if (b === 1 && d > 16) {                       // undamped: it swings on, no wider, until it is stopped
            assert.ok(app.s.running, say);
            app.s.stop(); app.m.stop(); app.b = 0; app.d = 0; settle(); app.to = 50; app.m.glideTo(50); settle();
            for (let i = 0; i < 6; i++) { c.t += 16; const cb = c.pending; c.pending = null; if (cb) cb(c.t); settle(); }
            app.to = to; app.m.glideTo(to); settle();
            for (let i = 0; i < 6; i++) { c.t += 16; const cb = c.pending; c.pending = null; if (cb) cb(c.t); settle(); }
          }
          assert.deepEqual([app.x0, app.x1, app.s.running, app.m.running], [to, to, false, false], say);
        }
  } finally { app.discard(); setClock(new Clock()); }
});

await test("a spring's path is its own, however the time is cut into frames", async () => {
  const { springAt } = await import("../runtime/dist/velocity.js");
  for (const d of [20, 50, 480]) for (const b of [-0.9, -0.3, -1e-9, 0, 1e-9, 0.16, 0.9, 1]) {
    const whole = springAt(-80, 900, 0.096, d, b);
    for (const n of [2, 6, 24]) {
      let s = [-80, 900];
      for (let i = 0; i < n; i++) s = springAt(s[0], s[1], 0.096 / n, d, b);
      assert.ok(Math.abs(s[0] - whole[0]) < 1e-6 && Math.abs(s[1] - whole[1]) < 1e-3, `duration ${d}, bounce ${b}, in ${n}: ${s} for ${whole}`);
    }
  }
});

await test("Spring by duration and bounce: bounce 0 never overshoots, bounce 0.5 does, and the main swing takes about its duration", async () => {
  const c = drivenClock();
  try {
    const run = async (bounce) => {
      const app = buildProgram(await compiled(`App [ width = 100, height = 100, go: boolean = false, x0: number = 0,
        Spring [ attribute = x0, to = { app.go ? 100 : 0 }, duration = 500, bounce = ${bounce} ] ]`));
      app.go = true; settle();
      let peak = 0, at90 = null;
      for (let f = 1; f <= 240; f++) { c.frames(1); peak = Math.max(peak, app.x0); if (at90 === null && app.x0 >= 90) at90 = f * 1000 / 60; }
      const end = app.x0; app.discard();
      return { peak, at90, end };
    };
    const flat = await run(0), lively = await run(0.5);
    assert.ok(flat.peak <= 100.01, `bounce 0 never passes its target (peak ${flat.peak})`);
    assert.ok(lively.peak > 105, `bounce 0.5 overshoots (peak ${lively.peak})`);
    assert.equal(flat.end, 100, "and both come to rest on it");
    assert.ok(flat.at90 > 200 && flat.at90 < 600, `the main swing takes about its duration (90% at ${flat.at90} ms for 500)`);
  } finally { c.done(); }
});

await test("Spring: the old constants are refused, with the same motion said in duration and bounce", async () => {
  const errs = await errorsOf(`App [ width = 100, height = 100, x0: number = 0,
    Spring [ attribute = x0, to = 10, stiffness = 300, damping = 20 ] ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /described by 'duration' .* and 'bounce'/);
  assert.match(errs[0], /duration = 363, bounce = 0\.42/, errs[0]);
});

await test("Spring: Animator's timed members are refused, each saying what a spring does instead", async () => {
  for (const [attr, said] of [["from = 0", /starts from where its attribute is/], ["easing = linear", /set by 'duration' and 'bounce'/], ["repeat = 2", /use an Animator with repeat/], ["started = true", /gate it in 'to'/]]) {
    const errs = await errorsOf(`App [ width = 100, height = 100, x0: number = 0, Spring [ attribute = x0, to = 10, ${attr} ] ]`);
    assert.equal(errs.length, 1, `${attr}: ${errs.join("; ")}`);
    assert.match(errs[0], /Spring has no '\w+' — a Spring follows its 'to' live/, errs[0]);
    assert.match(errs[0], said, errs[0]);
  }
  assert.deepEqual(await errorsOf(`App [ width = 100, height = 100, x0: number = 0, Spring [ attribute = x0, to = 10, duration = 300, bounce = 0.2 ] ]`), [], "duration and bounce are its words");
});

// ── The hand on a spring ────────────────────────────────────────────────────

await test("Spring.hold(v): the hand puts the value where it is and the spring rests; when the gesture ends it carries on at the hand's speed", async () => {
  const c = drivenClock();
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, off: number = 0,
      home: Spring [ attribute = off, to = 0, duration = 400, bounce = 0 ] ]`));
    try {
      gestureBegan("drag");
      // the hand moves at 600 units/s for a while (10 per frame)
      for (let i = 1; i <= 12; i++) { app.home.hold(i * 10); c.frames(1); }
      assert.equal(app.off, 120, "held exactly where the hand put it, frame after frame");
      assert.equal(app.home.running, false, "resting while held, though its target is 0");
      gestureEnded("drag");
      settle();
      const before = app.off;
      c.frames(1);
      const step = app.off - before;
      // the same spring let go from rest at the same place drops ~4 in its first
      // frame; carrying the hand's 600/s outward, it barely moves back at first
      assert.ok(step > -1.5, `it carries the hand's speed outward against its pull (${step.toFixed(2)} in the first frame)`);
      c.frames(240);
      assert.equal(app.off, 0, "then comes home to its target");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("Spring.hold(v) outside any gesture ends with its settle, and a single write is no throw", async () => {
  const c = drivenClock();
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, off: number = 0,
      home: Spring [ attribute = off, to = 0, duration = 400, bounce = 0 ] ]`));
    try {
      app.home.hold(80);
      settle();
      assert.equal(app.home.velocity, 0, "one write carries no speed");
      c.frames(1);
      assert.ok(app.off < 80 && app.off > 70, `it starts home from rest (off ${app.off})`);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("Spring.velocity: readable in flight, and writing it starts the next step from that speed", async () => {
  const c = drivenClock();
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, x0: number = 50,
      s: Spring [ attribute = x0, to = 50, duration = 400, bounce = 0 ] ]`));
    try {
      app.s.velocity = 1000;
      settle();
      c.frames(2);
      assert.ok(app.x0 > 55, `a kick moves it (x0 ${app.x0})`);
      assert.ok(app.s.velocity !== 0, "its speed is readable while it moves");
      c.frames(240);
      assert.equal(app.x0, 50, "and it returns to its target");
      assert.equal(app.s.velocity, 0, "at rest, still");
    } finally { app.discard(); }
  } finally { c.done(); }
});


// ── Momentum ────────────────────────────────────────────────────────────────

await test("Momentum: a throw coasts and slows, to rest where its speed runs out (x + v/k)", async () => {
  const c = drivenClock();
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, x0: number = 0,
      m: Momentum [ attribute = x0 ] ]`));
    try {
      app.m.velocity = 1000;
      settle();
      assert.equal(app.m.rest, 1000 / COAST_K, "it says where it will stop");
      c.frames(600);
      assert.ok(Math.abs(app.x0 - 1000 / COAST_K) < 0.5, `rests at v/k (x0 ${app.x0})`);
      assert.equal(app.m.arrived, true);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("Momentum: snap lands exactly on the nearest resting point; max hands it to a spring back to the bound", async () => {
  const c = drivenClock();
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, x0: number = 0, y0: number = 0,
      m: Momentum [ attribute = x0, snap = { [0, 300, 600] } ],
      e: Momentum [ attribute = y0, max = 200 ] ]`));
    try {
      app.m.velocity = 700;   // natural rest 350: the nearest point is 300
      app.e.velocity = 1500;  // natural rest 750, far past the bound
      settle();
      let peak = 0;
      for (let i = 0; i < 600; i++) { c.frames(1); peak = Math.max(peak, app.y0); }
      assert.equal(app.x0, 300, "exactly on the snap point");
      assert.ok(peak > 200, `it ran past the bound (peak ${peak.toFixed(1)})`);
      assert.equal(app.y0, 200, "and was carried back to it");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("Momentum.hold(v): it coasts at the hand's speed when the hold ends; its timed members and 'to' are refused", async () => {
  const c = drivenClock();
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, x0: number = 0,
      m: Momentum [ attribute = x0 ] ]`));
    try {
      gestureBegan("drag");
      for (let i = 1; i <= 10; i++) { app.m.hold(i * 5); c.frames(1); }  // 300 units/s
      gestureEnded("drag");
      settle();
      assert.ok(app.m.running, "coasting");
      // released a frame after the last move, as a real release is: the hand's
      // speed reads a little under its 300/s
      assert.ok(app.m.rest > 50 + 200 / COAST_K && app.m.rest < 50 + 320 / COAST_K, `towards x + v/k (rest ${app.m.rest})`);
    } finally { app.discard(); }
  } finally { c.done(); }
  const errs = await errorsOf(`App [ width = 100, height = 100, x0: number = 0, Momentum [ attribute = x0, to = 10 ] ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /Momentum has no 'to' — a Momentum coasts from its speed; it has no target/);
});

await test("Momentum.glideTo(v): carried to a chosen point on its spring; an aim the bounds hold back waits for them to open", async () => {
  const c = drivenClock();
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, x0: number = 0, reach: number = 0,
      m: Momentum [ attribute = x0, min = { -app.reach }, max = { app.reach }, duration = 300 ] ]`));
    try {
      app.reach = 500; settle();
      app.m.glideTo(200); settle();
      assert.equal(app.m.rest, 200, "it says where it is going");
      c.frames(120);
      assert.ok(Math.abs(app.x0 - 200) < 0.5, `it glides there (x0 ${app.x0})`);
      assert.equal(app.m.arrived, true);
      // the bounds closed when the glide begins, opening as it goes (a zoom growing under a pan)
      app.reach = 0; app.x0 = 0; settle();
      app.m.glideTo(-150); settle();
      for (let i = 0; i < 8; i++) { c.frames(1); app.reach = Math.min(300, app.reach + 40); settle(); }
      c.frames(120);
      assert.ok(Math.abs(app.x0 + 150) < 0.5, `it waited for the bounds and reached its aim (x0 ${app.x0})`);
    } finally { app.discard(); }
  } finally { c.done(); }
});


// ── The drag's speed ────────────────────────────────────────────────────────

await test("a drag's payload carries the hand's speed and where a throw would rest; a hand that stopped reads 0", () => {
  const c = drivenClock();
  try {
    const view = {};
    dragDeltas(view, { deltaX: 0, deltaY: 0 }, "dragStart");
    let last;
    for (let i = 1; i <= 6; i++) { c.t += 1000 / 60; last = dragDeltas(view, { deltaX: i * 10, deltaY: 0 }, "drag"); }
    assert.ok(Math.abs(last.velocityX - 600) < 1, `600 px/s (${last.velocityX})`);
    assert.ok(Math.abs(last.predictedDeltaX - (60 + 600 / COAST_K)) < 1, `predicted ${last.predictedDeltaX}`);
    c.t += 200;
    const still = dragDeltas(view, { deltaX: 60, deltaY: 0 }, "dragEnd");
    assert.equal(still.velocityX, 0, "a hand that stopped before letting go reads no speed");
    assert.equal(still.predictedDeltaX, 60, "and rests where it is");
  } finally { c.done(); }
  const t = new VelocityTracker();
  t.add(0, 0); assert.deepEqual(t.velocity(0), { x: 0, y: 0 }, "one sample: no speed");
});


// ── Coming and going ────────────────────────────────────────────────────────

const NOTE = `App [ width = 300, height = 200, show: boolean = true, label: string = "first",
    note: View [ enterAnimation = presence, exitAnimation = presence, visible = { app.show }, width = 100, height = 40, opacity = 0,
        presence: Spring [ attribute = opacity, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ],
        words: Text [ text = { app.label } ] ] ]`;

await test("exitAnimation: a view hidden by its condition is held, shown, inert and showing what it showed, until its motion is back at its start", async () => {
  const c = drivenClock();
  try {
    const app = await running(NOTE);
    try {
      assert.equal(app.note.opacity, 1, "at boot it simply is where it is going");
      app.show = false; settle();
      assert.equal(app.note.visible, false, "it reads as the program asked");
      assert.equal(app.note.exiting, true, "and is still there: it says it is going");
      assert.equal(pointerOff(app.note.words), true, "presses pass through it and all it holds");
      app.label = "second"; settle();
      assert.equal(app.note.words.text, "first", "it shows what it showed");
      c.frames(6);
      assert.ok(app.note.opacity < 1 && app.note.opacity > 0, `its motion runs back (opacity ${app.note.opacity})`);
      c.frames(120);
      assert.equal(app.note.visible, false, "gone once its motion is back at its start");
      assert.equal(app.note.exiting, false);
      assert.equal(app.note.opacity, 0);
      app.show = true; settle();
      c.frames(3);
      assert.ok(app.note.opacity > 0 && app.note.opacity < 1, `shown again, it enters from its start (opacity ${app.note.opacity})`);
      assert.equal(app.note.words.text, "second", "showing what is now so");
      c.frames(120);
      assert.equal(app.note.opacity, 1);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a timed Animator carries a view out and in: it runs its way out by what it reads of exiting, and plays again when the view is shown", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, show: boolean = true,
    note: View [ enterAnimation = arrive, exitAnimation = arrive, visible = { app.show }, width = 100, height = 40, t: number = 1, opacity = { this.t },
        arrive: Animator [ attribute = t, from = { exiting ? 1 : 0 }, to = { exiting ? 0 : 1 }, duration = 200 ] ] ]`);
    try {
      app.show = false; settle();
      c.frames(4);
      assert.ok(app.note.t < 1 && app.note.t > 0, `it runs out, from 1 toward 0 (t ${app.note.t})`);
      c.frames(60);
      assert.equal(app.note.visible, false, "gone at the end of its run");
      assert.equal(app.note.t, 0);
      app.show = true; settle();
      assert.equal(app.note.t, 0, "shown again, it stands at its start before any frame is drawn");
      c.frames(4);
      assert.ok(app.note.t > 0 && app.note.t < 1, `shown again, it plays in (t ${app.note.t})`);
      c.frames(60);
      assert.equal(app.note.t, 1);
    } finally { app.discard(); }
  } finally { c.done(); }
});

// ── visible, given any way ──────────────────────────────────────────────────
const LEAVES = `width = 50, height = 50, t: number = 1, opacity = { this.t }, exitAnimation = go, go: Animator [ attribute = t, from = { exiting ? 1 : 0 }, to = { exiting ? 0 : 1 }, duration = 300 ]`;

await test("exitAnimation: a view hidden by assignment is held as one hidden by its formula is, showing what it showed, and turns round when shown again", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, word: string = "first",
      v: View [ ${LEAVES}, enterAnimation = go, said: Text [ text = { app.word } ] ] ]`);
    try {
      app.v.visible = false; app.word = "second"; settle();
      assert.deepEqual([app.v.visible, app.v.exiting, app.v.said.text], [false, true, "first"], "held, showing what it showed, though that changed in the same handler");
      c.frames(6);
      assert.ok(app.v.t > 0 && app.v.t < 1, `on its way out (t ${app.v.t})`);
      app.v.visible = true; settle();
      assert.deepEqual([app.v.visible, app.v.exiting, app.v.said.text], [true, false, "second"], "turned round");
      c.frames(60);
      assert.equal(app.v.t, 1);
      app.v.visible = false; settle(); c.frames(60);
      assert.deepEqual([app.v.visible, app.v.exiting], [false, false], "gone when its motion is at rest");
      app.v.visible = true; settle(); c.frames(4);
      assert.ok(app.v.visible === true && app.v.t > 0 && app.v.t < 1, `shown, it enters (t ${app.v.t})`);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: assigned false and then true in one handler is no exit and no entrance; and a handler reads visible as it left it", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, read: string = "",
      v: View [ ${LEAVES}, enterAnimation = go ], plain: View [ width = 5, height = 5 ],
      flick() { app.v.visible = false; app.v.visible = true },
      hide() { app.v.visible = false; app.plain.visible = false; app.read = app.v.visible + " " + app.plain.visible } ]`);
    try {
      app.flick(); settle(); c.frames(3);
      assert.deepEqual([app.v.visible, app.v.exiting, app.v.t], [true, false, 1]);
      app.hide();
      assert.equal(app.read, "false false", "as any attribute reads back what a handler wrote");
      settle();
      assert.deepEqual([app.v.visible, app.v.exiting], [false, true]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: a formula still owns visible — an assignment over it is refused, as on any view", async () => {
  const app = await running(`App [ width = 300, height = 200, on: boolean = true, v: View [ ${LEAVES}, visible = { app.on } ] ]`);
  try { assert.throws(() => { app.v.visible = false; }, /visible is bound by a constraint/); settle(); assert.equal(app.v.visible, true); } finally { app.discard(); }
});

await test("exitAnimation: a State that hides its view holds it too, by a literal or a formula, and lifted while it goes it turns round", async () => {
  for (const said of ["visible = false", "visible = { app.never }"]) {
    const c = drivenClock();
    try {
      const app = await running(`App [ width = 300, height = 200, away: boolean = false, never: boolean = false,
        v: View [ ${LEAVES}, State [ applied = { app.away }, ${said} ] ] ]`);
      try {
        app.away = true; settle();
        assert.deepEqual([app.v.visible, app.v.exiting], [false, true], said);
        c.frames(5); app.away = false; settle();
        assert.deepEqual([app.v.visible, app.v.exiting], [true, false], said + ", lifted");
        app.away = true; settle(); c.frames(60);
        assert.equal(app.v.visible, false, said + ", gone");
        app.away = false; settle();
        assert.equal(app.v.visible, true, said + ", back");
      } finally { app.discard(); }
    } finally { c.done(); }
  }
});

await test("exitAnimation and a literal visible, wherever each is written: the class, its subclass or the use site", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Hidden [ width = 50, height = 50, visible = false, t: number = 1, opacity = { this.t } ]
      class HiddenGoes extends Hidden [ exitAnimation = go, go: Animator [ attribute = t, from = 1, to = 0, duration = 300 ] ]
      class Goes [ ${LEAVES} ]
      class GoesHidden extends Goes [ visible = false ]
      App [ width = 300, height = 200, a: HiddenGoes [ ], b: GoesHidden [ ], c: Goes [ visible = false ], d: HiddenGoes [ visible = true ] ]`);
    try {
      assert.deepEqual([app.a, app.b, app.c, app.d].map((v) => [v.visible, v.exiting]), [[false, false], [false, false], [false, false], [true, false]], "each starts as it was written, with no exit");
      for (const v of [app.a, app.b, app.c]) v.visible = true;
      settle(); c.frames(60);
      for (const v of [app.a, app.b, app.c, app.d]) { assert.equal(v.visible, true); v.visible = false; }
      settle();
      assert.deepEqual([app.a, app.b, app.c, app.d].map((v) => [v.visible, v.exiting]), [[false, true], [false, true], [false, true], [false, true]]);
      c.frames(60);
      assert.deepEqual([app.a, app.b, app.c, app.d].map((v) => v.visible), [false, false, false, false]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

// ── a timed motion turned round ─────────────────────────────────────────────
const TIMED = `enterAnimation = go, exitAnimation = go, go: Animator [ attribute = opacity, from = { exiting ? 1 : 0 }, to = { exiting ? 0 : 1 }, duration = 300, onStart() { app.log = app.log + "start " }, onStop() { app.log = app.log + "stop " } ]`;
/** Frame by frame, the most the value moved in one. */
const steps = (c, n, at) => { let most = 0, was = at(); for (let i = 0; i < n; i++) { c.frames(1); const v = at(); most = Math.max(most, Math.abs(v - was)); was = v; } return most; };

await test("a timed exit turned round carries on from where it is and rests where it should: the attribute plain, with a formula of its own, or set by a State", async () => {
  // (what the attribute holds with nothing moving it, and where it must rest when the view is back)
  const KINDS = {
    "plain": ["", "", 1],
    "with a formula of its own": [", opacity = { app.dim ? 1 : 0.8 }", "", 0.8],
    "set by an applied State": ["", ", State [ applied = { app.st }, opacity = 0.6 ]", 0.6],
  };
  for (const [kind, [attr, state, rest]] of Object.entries(KINDS)) for (const by of ["app.show", "assigned"]) {
    const c = drivenClock();
    try {
      const app = await running(`App [ width = 300, height = 200, show: boolean = true, dim: boolean = false, st: boolean = true, log: string = "",
        v: View [ width = 50, height = 50${attr}${by === "app.show" ? ", visible = { app.show }" : ""}, ${TIMED.replaceAll("? 0 : 1 }", `? 0 : ${rest} }`).replace("? 1 : 0 }", `? ${rest} : 0 }`)}${state} ] ]`);
      const show = (on) => { if (by === "app.show") app.show = on; else app.v.visible = on; settle(); };
      const op = () => app.v.opacity, what = `${kind}, ${by}`;
      try {
        assert.ok(Math.abs(op() - rest) < 1e-9, `${what}: starts at ${rest}, not ${op()}`);
        show(false); c.frames(8);
        const at = op();
        assert.ok(at > 0.05 && at < rest - 0.05, `${what}: on its way out (${at})`);
        app.log = "";
        show(true);
        assert.ok(Math.abs(op() - at) < 1e-9, `${what}: no jump as it turns (${at} → ${op()})`);
        assert.ok(steps(c, 5, op) < 0.12, `${what}: nor on the frames after`);
        // …and round twice more in the one run
        show(false); c.frames(2); show(true); c.frames(2);
        assert.equal(app.log, "", `${what}: it has not stopped, nor started again`);
        c.frames(60);
        assert.ok(Math.abs(op() - rest) < 1e-9, `${what}: at rest at ${rest}, not ${op()}`);
        assert.deepEqual([app.v.visible, app.v.exiting, app.log], [true, false, "stop "], what);
        // hidden while it comes in: it goes out from where it is, and is gone only then
        show(false); c.frames(60); assert.equal(app.v.visible, false, what);
        show(true); c.frames(6); const up = op(); show(false);
        assert.ok(up > 0 && up < rest && Math.abs(op() - up) < 1e-9 && app.v.exiting, `${what}: hidden as it enters, it turns where it is (${up} → ${op()})`);
        c.frames(3); assert.ok(op() < up, `${what}: and goes out`);
        c.frames(60); assert.equal(app.v.visible, false, what);
      } finally { app.discard(); }
    } finally { c.done(); }
  }
});

await test("a group carrying a view out, turned round: each member goes back from where it is, together or in sequence, and what it held is given back once", async () => {
  for (const process of ["simultaneous", "sequential"]) {
    const c = drivenClock();
    try {
      const app = await running(`App [ width = 300, height = 200, show: boolean = true, log: string = "",
        v: View [ width = 50, height = 50, visible = { app.show }, t: number = 1, u: number = 1, enterAnimation = go, exitAnimation = go,
          go: AnimatorGroup [ process = ${process}, onStop() { app.log = app.log + "stop " },
            Keep [ attribute = rotation, value = 9 ],
            Animator [ attribute = t, from = { exiting ? 1 : 0 }, to = { exiting ? 0 : 1 }, duration = 200 ],
            Animator [ attribute = u, from = { exiting ? 1 : 0 }, to = { exiting ? 0 : 1 }, duration = 200 ] ] ] ]`);
      try {
        app.show = false; settle(); c.frames(process === "sequential" ? 18 : 6);
        const t = app.v.t, u = app.v.u;
        assert.ok(u > 0 && u < 1, `${process}: part way (t ${t}, u ${u})`);
        assert.equal(app.v.rotation, 9);
        app.show = true; settle();
        assert.ok(Math.abs(app.v.t - t) < 1e-9 && Math.abs(app.v.u - u) < 1e-9, `${process}: no jump (t ${t} → ${app.v.t}, u ${u} → ${app.v.u})`);
        assert.ok(steps(c, 60, () => app.v.t) < 0.16, `${process}: t never jumps`);
        assert.deepEqual([app.v.t, app.v.u, app.v.rotation, app.v.visible, app.log], [1, 1, 0, true, "stop "], process);
        app.show = false; settle(); c.frames(60);
        assert.deepEqual([app.v.t, app.v.u, app.v.visible], [0, 0, false], process + ", and out again");
      } finally { app.discard(); }
    } finally { c.done(); }
  }
});

await test("exitAnimation on one use of a class changes no other use of it: a State of the class that hides it still hides the plain ones", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class C [ width = 20, height = 20, State [ applied = { app.away }, visible = false ] ]
      class D extends C [ ${LEAVES} ]
      App [ width = 300, height = 200, away: boolean = false, p: C [ ], q: C [ ${LEAVES} ], r: C [ ], d: D [ ], e: C [ ] ]`);
    try {
      const all = [app.p, app.q, app.r, app.d, app.e];
      app.away = true; settle();
      assert.deepEqual(all.map((v) => [v.visible, v.exiting]), [[false, false], [false, true], [false, false], [false, true], [false, false]]);
      c.frames(60); assert.deepEqual(all.map((v) => v.visible), [false, false, false, false, false]);
      app.away = false; settle(); assert.deepEqual(all.map((v) => v.visible), [true, true, true, true, true]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a view made hidden plays no exit: by createView's props, or by the handler that made it", async () => {
  const app = await running(`class C [ ${LEAVES} ]
    App [ width = 300, height = 200, a: any = null, b: any = null, make() { a = app.createView("C", ({ visible: false })); b = app.createView("C", ({ })); b.visible = false } ]`);
  try {
    app.make(); settle();
    assert.deepEqual([app.a.visible, app.a.exiting, app.b.visible, app.b.exiting], [false, false, false, false]);
    app.b.visible = true; settle(); app.b.visible = false; settle();
    assert.deepEqual([app.b.visible, app.b.exiting], [false, true], "later, it does");
  } finally { app.discard(); }
});

await test("a layout may hide a child that names an exit, and a handler reads what the layout decided", async () => {
  const app = await running(`class Hide extends Layout [ off: boolean = false, place() { return this.laid().map((v) => ({ x: 0, y: 0, vis: !this.off })) } ]
    App [ width = 300, height = 200, n: number = 0, read: string = "", box: View [ layout: Hide [ ], v: View [ ${LEAVES} ] ], look() { app.n = app.n + 1; app.read = "" + app.box.v.visible } ]`);
  try {
    app.box.layout.off = true; settle();
    assert.equal(app.box.v.visible, false);
    app.look(); assert.equal(app.read, "false");
    app.box.layout.off = false; settle(); assert.equal(app.box.v.visible, true);
  } finally { app.discard(); }
});

await test("a State that hides a view that names an exit may hold children of its own, on one use of its class or many", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class C [ width = 20, height = 20, State [ applied = { app.away }, visible = false, z: View [ width = 4, height = 4 ] ] ]
      App [ width = 300, height = 200, away: boolean = false, p: C [ ], q: C [ ${LEAVES} ],
        v: View [ ${LEAVES}, State [ applied = { app.away }, visible = false, z: View [ width = 4, height = 4 ] ] ] ]`);
    try {
      const all = [app.p, app.q, app.v];
      app.away = true; settle();
      assert.deepEqual(all.map((v) => [v.visible, v.exiting, v.childViews.length]), [[false, false, 1], [false, true, 1], [false, true, 1]]);
      c.frames(60); assert.deepEqual(all.map((v) => v.visible), [false, false, false]);
      app.away = false; settle(); assert.deepEqual(all.map((v) => [v.visible, v.childViews.length]), [[true, 0], [true, 0], [true, 0]]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("under a layout that answers for every child's `vis`, a child that names an exit is hidden and shown by assignment as any child is", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Every extends Layout [ off: boolean = false, place() { return this.laid().map((v, i) => ({ x: 0, y: i * 20, vis: !this.off })) } ]
      App [ width = 300, height = 200, box: View [ layout: Every [ ], plain: View [ width = 9, height = 9 ], v: View [ ${LEAVES} ] ] ]`);
    try {
      for (const v of [app.box.plain, app.box.v]) {
        const seen = [];
        for (const on of [false, true, false, true]) { v.visible = on; settle(); c.frames(60); seen.push(v.visible); }
        app.box.layout.off = true; settle(); c.frames(60); seen.push(v.visible);
        app.box.layout.off = false; settle(); c.frames(60); seen.push(v.visible);
        assert.deepEqual(seen, [false, true, false, true, false, true], v === app.box.v ? "with an exit" : "plain");
      }
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a windowed list's rows put away read as hidden, exit or none; and a view made with its condition, which the same handler turns false, plays no exit", async () => {
  const c = drivenClock();
  try {
    for (const exit of ["", ", " + LEAVES.replace("width = 50, height = 50, ", "")]) {
      const app = await running(`class Row [ width = 100%, height = 20, n: number = { :n }${exit} ]
        class C [ width = 9, height = 9, visible = { app.on }${exit} ]
        App [ width = 200, height = 200, on: boolean = true, made: any = null, make() { made = app.createView("C", ({ })); app.on = false },
          d: Dataset [ contents = { { items: Array.from({ length: 500 }, (_, i) => ({ n: i })) } } ],
          pane: View [ width = 200, height = 200, scrolls = y, datapath = { app.d.value }, list: View [ width = 100%, layout: SimpleLayout [ axis = y ], Row [ datapath = :items[], virtualize = true ] ] ] ]`);
      try {
        c.frames(5);
        for (const y of [3000, 100, 8000, 0]) {
          app.pane.scrollY = y; settle(); c.frames(40);
          for (const r of app.pane.list.children.filter((r) => r.n !== undefined)) assert.equal(r.visible, r.rowIndex >= 0, `row ${r.n} at ${y}`);
        }
        app.make(); settle(); assert.deepEqual([app.made.visible, app.made.exiting], [false, false]);
      } finally { app.discard(); }
    }
  } finally { c.done(); }
});

await test("while a view goes, `visible` reads as the program last asked: a toggle brings it back, what follows it follows the asking, and a layout still keeps its place", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Kept extends Layout [ place() { let y = 0; return this.laid().map((v) => { const at = y; if (v.visible) y = y + v.height; return { x: 0, y: at } }) } ]
      App [ width = 300, height = 200, log: string = "", col: View [ layout: Kept [ ], v: View [ ${LEAVES} ], below: View [ width = 10, height = 10 ] ],
        follows: boolean = { app.col.v.visible }, there: boolean = { app.col.v.visible || app.col.v.exiting },
        w: Node [ on: boolean = { app.col.v.visible }, trackChanges = ["on"], onChange() { app.log = app.log + this.on + " " } ],
        toggle() { app.col.v.visible = !app.col.v.visible } ]`);
    const at = () => [app.col.v.visible, app.col.v.exiting, app.follows, app.there, app.col.below.y];
    try {
      assert.deepEqual(at(), [true, false, true, true, 50]);
      app.toggle(); settle(); c.frames(5);
      assert.deepEqual(at(), [false, true, false, true, 50], "going");
      const t = app.col.v.t; assert.ok(t > 0 && t < 1);
      app.toggle(); settle(); c.frames(1);
      assert.deepEqual(at(), [true, false, true, true, 50], "pressed again, it is brought back");
      c.frames(60); assert.equal(app.col.v.t, 1);
      app.toggle(); settle(); c.frames(60);
      assert.deepEqual(at(), [false, false, false, false, 0], "gone, its place with it");
      app.toggle(); settle(); assert.deepEqual(at(), [true, false, true, true, 50]);
      assert.equal(app.log, "false true false true ");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("an exit whose condition is a formula over a formula: it plays, whatever its animation's target reads, and what it shows is held with what it showed", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Fades [ width = 9, height = 9, amount: number = 1, word: string = "", visible = { classroot.amount > 0 }, enterAnimation = fade, exitAnimation = fade,
        opacity = 0, fade: Spring [ attribute = opacity, to = { exiting ? 0 : classroot.amount }, duration = 480, bounce = 0 ], says: Text [ text = { classroot.word } ] ]
      class Swaps [ word: string = "", Text [ identityKey = { classroot.word }, text = { classroot.word }, enterAnimation = fade, exitAnimation = fade,
        opacity = 0, fade: Spring [ attribute = opacity, to = { exiting ? 0 : 1 }, duration = 480, bounce = 0 ] ] ]
      App [ width = 300, height = 200, sel: string = "one", amount: number = { app.sel == "" ? 0 : 1 },
        v: Fades [ amount = { app.amount }, word = { app.sel } ], w: Swaps [ word = { app.sel } ] ]`);
    const texts = () => app.w.children.filter((k) => k.text !== undefined).map((k) => [k.text, k.exiting]);
    try {
      app.sel = "two"; settle(); assert.deepEqual(texts().sort(), [["one", true], ["two", false]]);
      c.frames(80); assert.deepEqual(texts(), [["two", false]]);
      app.sel = ""; settle(); assert.deepEqual([app.v.visible, app.v.exiting, app.v.says.text], [false, true, "two"]);
      c.frames(8); assert.ok(app.v.exiting && app.v.opacity > 0.1 && app.v.opacity < 0.9, `on its way: ${app.v.opacity}`);
      c.frames(80); assert.deepEqual([app.v.visible, app.v.exiting, app.v.opacity], [false, false, 0]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a view built when it is first shown may name its exit: shown by assignment, a handler's toggle, a State or a formula, it is built, enters and goes", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Late [ width = 9, height = 9, visible = false, buildWhenShown = true, enterAnimation = go, exitAnimation = go, t: number = 0,
        go: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ], kid: View [ width = 1, height = 1 ] ]
      App [ width = 300, height = 200, on: boolean = false, flip() { toggled.visible = !toggled.visible },
        assigned: Late [ ], toggled: Late [ ], stated: Late [ State [ applied = { app.on }, visible = true ] ], bound: Late [ visible = { app.on } ] ]`);
    const all = [app.assigned, app.toggled, app.stated, app.bound], turn = (on) => { app.assigned.visible = on; app.flip(); app.on = on; settle(); };
    try {
      assert.deepEqual(all.map((v) => v.visible), [false, false, false, false]);
      assert.equal(app.assigned.childViews.length, 0, "nothing in it is built yet");
      for (const again of [1, 2]) {
        turn(true); assert.deepEqual(all.map((v) => [v.visible, v.childViews.length]), all.map(() => [true, 1]), `shown ${again}`);
        c.frames(3); for (const v of all) assert.ok(v.t > 0 && v.t < 1, `entering ${again}: ${v.t}`);
        c.frames(60); assert.deepEqual(all.map((v) => v.t), [1, 1, 1, 1]);
        turn(false); c.frames(3); assert.deepEqual(all.map((v) => [v.visible, v.exiting]), all.map(() => [false, true]));
        c.frames(60); assert.deepEqual(all.map((v) => [v.visible, v.exiting]), all.map(() => [false, false]));
      }
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a Spring of no duration lands in the settle that moved its target, and says so once; a view it carries comes and goes in that settle too", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, o: boolean = false, on: boolean = false, log: string = "", p: number = 0,
      slide: Spring [ attribute = p, to = { app.on ? 100 : 0 }, duration = 0, onStop() { app.log = app.log + "stop " } ],
      a: View [ visible = { app.o }, t: number = 0, enterAnimation = s, exitAnimation = s, s: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 0 ] ] ]`);
    try {
      app.on = true; settle(); assert.deepEqual([app.p, app.slide.running, app.slide.arrived, app.log], [100, false, true, "stop "]);
      app.on = false; settle(); assert.deepEqual([app.p, app.log], [0, "stop stop "]);
      app.o = true; settle(); assert.deepEqual([app.a.visible, app.a.t], [true, 1]);
      app.o = false; settle(); assert.deepEqual([app.a.visible, app.a.exiting, app.a.t], [false, false, 0]);
      app.o = true; settle(); assert.deepEqual([app.a.visible, app.a.t], [true, 1], "and again");
      c.frames(3); assert.deepEqual([app.p, app.a.t, app.log], [0, 1, "stop stop "]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a Spring of no duration whose onStop turns it round lands once a settle, then once a frame: a pulse under less motion", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 9, height = 9, on: boolean = false, turns: number = 0, k: number = 0,
      s: Spring [ attribute = k, to = { app.on ? 1 : 0 }, duration = 0, onStop() { app.turns = app.turns + 1; app.on = !app.on } ] ]`);
    try {
      app.on = true; settle(); assert.equal(app.turns, 1);
      c.frames(10); assert.ok(app.turns >= 9 && app.turns <= 12, `about one a frame: ${app.turns}`);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a closed overlay that names an exit is not an open overlay once it has gone", async () => {
  const c = drivenClock();
  try {
    const { anyOverlayOpen } = await import("../runtime/dist/outside.js");
    const app = await running(`App [ width = 300, height = 200, a: View [ visible = false, outsidePress = dismiss, ${LEAVES} ] ]`);
    const turn = (v, on) => { v.visible = on; settle(); c.frames(60); };
    try {
      turn(app.a, true); assert.equal(anyOverlayOpen(), true);
      turn(app.a, false); assert.equal(anyOverlayOpen(), false);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a timed entrance does not play as the program starts, or as its page is shown: its view is simply there, where the entrance ends", async () => {
  const c = drivenClock();
  try {
    const IN = "width = 9, height = 9, enterAnimation = go, t: number = 0, go: Animator [ attribute = t, from = 0, to = 1, duration = 300 ]";
    const app = await running(`App [ width = 300, height = 200, on: boolean = false, start: View [ ${IN} ], page: View [ visible = { app.on }, kid: View [ ${IN} ], late: View [ ${IN}, buildWhenShown = true ] ] ]`);
    try {
      assert.equal(app.start.t, 1);
      app.on = true; settle(); c.frames(3); assert.deepEqual([app.page.kid.t, app.page.late.t], [1, 1]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("hidden and shown again in an onChange handler is no turn either: nothing moves", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, k: number = 0, v: View [ ${LEAVES}, enterAnimation = go ],
      w: Node [ k: number = { app.k }, trackChanges = ["k"], onChange() { app.v.visible = false; app.v.visible = true } ] ]`);
    try {
      app.k = 1; settle();
      let low = 1; for (let i = 0; i < 30; i++) { c.frames(1); low = Math.min(low, app.v.t); }
      assert.deepEqual([low, app.v.visible, app.v.exiting], [1, true, false]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("nothing enters as the program starts: a view shown by onInit is simply there; and arrive() before showing a view later makes it so too", async () => {
  const c = drivenClock();
  try {
    const IN = `t: number = 0, enterAnimation = s, exitAnimation = s, s: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ]`;
    const app = await running(`App [ width = 300, height = 200, o: boolean = false, p: boolean = false, onInit() { o = true },
      a: View [ visible = { app.o }, ${IN} ], b: View [ visible = { app.p }, ${IN} ], show(at: boolean) { if (at) app.b.s.arrive(); app.p = true } ]`);
    try {
      assert.equal(app.a.t, 1); c.frames(3); assert.equal(app.a.t, 1);
      app.show(true); settle(); c.frames(1); assert.equal(app.b.t, 1, "arrive(): simply there");
      app.p = false; settle(); c.frames(60); assert.equal(app.b.visible, false);
      await new Promise((r) => setTimeout(r, 5));
      app.show(false); settle(); c.frames(3); assert.ok(app.b.t > 0 && app.b.t < 1, `else it enters (${app.b.t})`);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: a condition reached through other formulas holds its view as a plain one does, though it was shown by onInit", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Pane [ name: string = "", open: boolean = { app.value == this.name }, body: View [ width = 20, height = 20, visible = { classroot.open }, t: number = 0, enterAnimation = s, exitAnimation = s,
        s: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ] ] ]
      App [ width = 300, height = 200, value: string = "", onInit() { value = "one" }, one: Pane [ name = "one" ], two: Pane [ name = "two" ] ]`);
    try {
      app.value = "two"; settle(); c.frames(6);
      const t = app.one.body.t;
      assert.ok(t > 0 && t < 1 && app.one.body.exiting, `one is on its way out (${t})`);
      assert.ok(app.two.body.t > 0 && app.two.body.t < 1, "and two on its way in");
      c.frames(60); assert.deepEqual([app.one.body.visible, app.two.body.t], [false, 1]);
      // hidden while it comes in, it goes back to its start and stays there, out of sight
      app.value = "one"; settle(); c.frames(5); app.value = "two"; settle(); c.frames(120);
      assert.deepEqual([app.one.body.visible, app.one.body.t, app.two.body.t], [false, 0, 1]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a relative exit turned round comes back by as much as it went, and one that shares its attribute with another motion disturbs it by nothing", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, show: boolean = true,
      r: View [ width = 9, height = 9, x = 100, visible = { app.show }, exitAnimation = go, go: Animator [ attribute = x, relative = true, to = { exiting ? -60 : 60 }, duration = 300 ] ],
      s: View [ width = 9, height = 9, x = 0, visible = { app.show }, exitAnimation = go, go: Animator [ attribute = x, relative = true, to = { exiting ? -60 : 60 }, duration = 300 ],
        drift: Animator [ attribute = x, relative = true, to = 100, duration = 900 ] ] ]`);
    try {
      app.s.drift.start(); settle();
      app.show = false; settle(); c.frames(9);
      const at = app.r.x; assert.ok(at < 100 && at > 40);
      app.show = true; settle(); assert.equal(app.r.x, at, "no jump");
      assert.ok(steps(c, 20, () => app.s.x) < 14, "nor for the pair");
      c.frames(90);
      assert.ok(Math.abs(app.r.x - 100) < 1e-6, `back where it began (${app.r.x})`);
      assert.ok(Math.abs(app.s.x - 100) < 1e-6, `and the other motion landed whole (${app.s.x})`);
    } finally { app.discard(); }
  } finally { c.done(); }
});

// ── States beside what holds a value ────────────────────────────────────────

await test("a State applied, or lifted, on a view that is going: it keeps showing what it showed, though an Animator on the same attribute ends meanwhile", async () => {
  for (const first of [false, true]) {
    const c = drivenClock();
    try {
      const app = await running(`App [ width = 300, height = 200, show: boolean = true, hot: boolean = ${first}, w: number = 50,
        v: View [ width = { app.w }, height = 50, visible = { app.show }, t: number = 1, opacity = { this.t }, exitAnimation = go,
          go: Animator [ attribute = t, from = 1, to = 0, duration = 600 ],
          grow: Animator [ attribute = width, to = 90, duration = 100 ],
          State [ applied = { app.hot }, width = { app.w + 100 } ] ] ]`);
      try {
        app.v.grow.start(); settle(); c.frames(2);
        app.show = false; settle();
        app.hot = !first; app.w = 10; settle();
        c.frames(12);
        assert.equal(app.v.exiting, true, "still going");
        const held = app.v.width;
        assert.ok(held !== 10 && held !== 110, `it does not take up the new value (${held}), hot first ${first}`);
        c.frames(5); assert.equal(app.v.width, held, "nor later on its way");
        app.show = true; settle(); c.frames(60);
        assert.equal(app.v.width, first ? 10 : 110, `wanted back, it shows what is now so, hot first ${first}`);
      } finally { app.discard(); }
    } finally { c.done(); }
  }
});

await test("a State that follows `exiting` dresses the going, and lifts when the view is wanted back", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, show: boolean = true,
      v: View [ width = 50, height = 50, visible = { app.show }, t: number = 1, opacity = { this.t }, exitAnimation = go,
        go: Animator [ attribute = t, from = 1, to = { exiting ? 0 : 1 }, duration = 300 ], State [ applied = { parent.exiting }, rotation = 5 ] ] ]`);
    try {
      app.show = false; settle(); assert.equal(app.v.rotation, 5);
      c.frames(4); app.show = true; settle(); assert.equal(app.v.rotation, 0);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a State applied while a group runs waits for the group's end, then has the attribute; lifted, what was there is back", async () => {
  for (const process of ["sequential", "simultaneous"]) {
    const c = drivenClock();
    try {
      const app = await running(`App [ width = 300, height = 200, hot: boolean = false, base: number = 20,
        v: View [ width = { app.base }, height = 50, u: number = 0,
          go: AnimatorGroup [ process = ${process},
            Animator [ attribute = width, to = 80, duration = 100 ],
            Animator [ attribute = u, to = 1, duration = 400 ] ],
          State [ applied = { app.hot }, width = { app.base + 200 } ] ] ]`);
      try {
        app.v.go.start(); settle(); c.frames(3);
        app.hot = true; settle();
        c.frames(8);
        assert.ok(app.v.go.running && app.v.u < 1, `${process}: the group still runs`);
        c.frames(60);
        assert.equal(app.v.go.running, false);
        assert.equal(app.v.width, 220, `${process}: the State has it at the end`);
        app.base = 30; settle(); assert.equal(app.v.width, 230, `${process}: and goes on having it`);
        app.hot = false; settle(); assert.equal(app.v.width, 30, `${process}: lifted, its own formula is back`);
      } finally { app.discard(); }
    } finally { c.done(); }
  }
});

await test("a State's classFor child, replaced and asked for again while it goes: A, B, A is the same A turned round, in a State as in a view", async () => {
  for (const where of ["State [ applied = true, k: View [ classFor = { app.b ? B : A } ] ]", "k: View [ classFor = { app.b ? B : A } ]"]) {
    const c = drivenClock();
    try {
      const FADES = `width = 20, height = 20, t: number = 0, opacity = { this.t }, enterAnimation = go, exitAnimation = go, go: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ]`;
      const app = await running(`class A [ ${FADES}, tag: string = "A" ]
        class B [ ${FADES}, tag: string = "B" ]
        App [ width = 300, height = 200, b: boolean = false, box: View [ ${where} ] ]`);
      try {
        const kids = () => app.box.children.filter((x) => x.tag !== undefined).map((x) => x.tag + (x.exiting ? " going" : ""));
        const a = app.box.k;
        assert.deepEqual(kids(), ["A"], where);
        app.b = true; settle(); c.frames(4);
        assert.deepEqual([...kids()].sort(), ["A going", "B"], where);
        app.b = false; settle();
        assert.deepEqual([...kids()].sort(), ["A", "B going"], where);
        assert.equal(app.box.k, a, `${where}: the same A`);
        c.frames(90);
        assert.deepEqual(kids(), ["A"], where);
        assert.equal(app.box.k.t, 1);
      } finally { app.discard(); }
    } finally { c.done(); }
  }
});

await test("a State's children going, applied again: the same views turn round; applied and lifted for good, they are gone and nothing stays behind", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Note [ width = 20, height = 20, t: number = 1, opacity = { this.t }, exitAnimation = go, go: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ] ]
      App [ width = 300, height = 200, on: boolean = true, box: View [ State [ applied = { app.on }, one: Note [ ], two: Note [ ] ] ] ]`);
    try {
      const one = app.box.one, two = app.box.two;
      app.on = false; settle(); c.frames(4);
      assert.equal(one.exiting && two.exiting, true);
      assert.equal(app.box.one, undefined, "gone by name at once");
      app.on = true; settle();
      assert.ok(app.box.one === one && app.box.two === two, "the same views");
      assert.equal(one.exiting, false);
      app.on = false; settle(); c.frames(90);
      assert.equal(app.box.childViews.length, 0);
    } finally { app.discard(); }
  } finally { c.done(); }
});

// ── what goes with what: the view it is painted in ──────────────────────────
const GOES = `width = 50, height = 50, t: number = 1, opacity = { this.t }, exitAnimation = go, go: Animator [ attribute = t, from = 1, to = 0, duration = 300 ]`;

await test("exitAnimation: a view that paints in a layer of its own carries itself out, though the view it is declared in is going too", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, on: boolean = true, words: string = "first",
      layer: View [ width = 300, height = 200 ],
      box: View [ ${GOES}, visible = { app.on },
        inner: View [ ${GOES}, visible = { app.on } ],
        pop: View [ ${GOES}, visible = { app.on }, paintsIn = { app.layer } ],
        stays: View [ width = 20, height = 20, paintsIn = { app.layer }, said: Text [ text = { app.words } ] ],
        said: Text [ text = { app.words } ] ] ]`);
    try {
      app.on = false; settle();
      assert.equal(app.box.exiting, true);
      assert.equal(app.box.pop.exiting, true, "the one in its own layer plays its own exit");
      assert.equal(app.box.inner.exiting, false, "one painted inside goes with what holds it");
      app.words = "second"; settle();
      assert.equal(app.box.said.text, "first", "what goes shows what it showed");
      assert.equal(app.box.stays.said.text, "second", "one still open in its own layer goes on as it was");
      c.frames(60);
      assert.equal(app.box.visible, false);
      assert.equal(app.box.pop.visible, false);
      assert.equal(app.box.pop.exiting, false);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("a view open in a layer of its own is still pressed, and Tab still reaches it, though the view it is declared in is going; one that goes with it is not", async () => {
  const { Focus, Keys, deliverKeys } = await import("../runtime/dist/index.js"), { hitAt } = await import("../runtime/dist/interaction.js");
  const c = drivenClock();
  try {
    const BTN = (y) => `Control [ y = ${y}, width = 40, height = 20, focusable = true, press() { } ]`;
    const app = await running(`App [ width = 300, height = 300, on: boolean = true,
      dlg: View [ ${GOES}, visible = { app.on }, in: ${BTN(0)}, pop: View [ paintsIn = { app.layer }, width = 100, height = 60, b: ${BTN(10)} ] ],
      first: ${BTN(250)},
      layer: View [ y = 100, width = 300, height = 100 ] ]`);
    Focus.reset(); Focus.setRoot(app); deliverKeys(Keys, Focus);
    try {
      const at = (x, y) => { let v = hitAt(app, x, y); while (v && v !== app.dlg.in && v !== app.dlg.pop.b) v = v.parent; return v === app.dlg.in ? "in the dialog" : v === app.dlg.pop.b ? "in the popover" : "neither"; };
      const reached = () => { const got = new Set(); Focus.focus(app.first); for (let i = 0; i < 6; i++) { const e = { key: "Tab", code: "Tab", shift: false, ctrl: false, alt: false, meta: false, repeat: false }; Keys.keyDown(e); settle(); Keys.keyUp(e); settle(); const f = Focus.getFocus(); got.add(f === app.dlg.in ? "in the dialog" : f === app.dlg.pop.b ? "in the popover" : "other"); } return [...got].filter((x) => x !== "other").sort(); };
      assert.equal(pointerOff(app.dlg.pop.b), false);
      assert.deepEqual([at(5, 5), at(5, 115)], ["in the dialog", "in the popover"]);
      assert.deepEqual(reached(), ["in the dialog", "in the popover"]);
      app.on = false; settle();
      assert.equal(app.dlg.exiting, true);
      assert.deepEqual([pointerOff(app.dlg.in), pointerOff(app.dlg.pop.b)], [true, false]);
      assert.equal(at(5, 115), "in the popover", "pressed as before");
      assert.notEqual(at(5, 5), "in the dialog");
      assert.deepEqual(reached(), ["in the popover"], "Tab reaches what stays, not what goes");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: a view painted in a layer that is itself going goes with it", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, on: boolean = true, open: boolean = true,
      win: View [ ${GOES}, visible = { app.on }, layer: View [ width = 50, height = 50 ],
        side: View [ pop: View [ ${GOES}, visible = { app.open }, paintsIn = { app.win.layer } ] ] ] ]`);
    try {
      app.on = false; settle(); c.frames(3);
      app.open = false; settle();
      assert.equal(app.win.exiting, true);
      assert.equal(app.win.side.pop.exiting, false, "it fades with its window, not a second time by itself");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: what a motion has put in another layer for its run still goes with its view", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, on: boolean = false, word: string = "first",
      page: View [ width = 100, height = 100, visible = { app.on }, enterAnimation = fly, exitAnimation = fly,
        fly: AnimatorGroup [ process = simultaneous, target = { this.parent.pic },
          Keep [ attribute = paintsIn, value = { app } ], Animator [ attribute = x, to = { exiting ? 0 : 80 }, duration = 400 ] ],
        pic: View [ width = 20, height = 20, said: Text [ text = { app.word } ] ] ] ]`);
    try {
      app.on = true; settle(); c.frames(6);
      assert.ok(app.page.pic.paintsIn !== null, "in flight, above every clip");
      app.on = false; settle();
      app.word = "second"; settle();
      assert.equal(app.page.exiting, true);
      assert.equal(app.page.pic.said.text, "first", "it flies back showing what it showed");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: an overlay stops taking the presses and scrolls outside it as it begins to go", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, on: boolean = true,
      o: View [ ${GOES}, visible = { app.on }, outsidePress = { app.on ? "dismiss" : "none" }, scrollBelow = { app.on ? "block" : "none" } ] ]`);
    try {
      app.on = false; settle();
      assert.equal(app.o.exiting, true);
      assert.deepEqual([app.o.outsidePress, app.o.scrollBelow], ["none", "none"]);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: shown again while it goes, it turns round as the same view", async () => {
  const c = drivenClock();
  try {
    const app = await running(NOTE);
    try {
      const view = app.note;
      app.show = false; settle();
      c.frames(5);
      const low = app.note.opacity;
      app.show = true; settle();
      assert.equal(app.note.exiting, false, "no longer going");
      assert.equal(pointerOff(app.note.words), false, "and pressable again");
      c.frames(3);
      assert.ok(app.note.opacity > low, `it turns round from where it was (${low} → ${app.note.opacity})`);
      assert.equal(app.note, view, "the same view");
      c.frames(120);
      assert.equal(app.note.visible, true);
      assert.equal(app.note.opacity, 1);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("enterAnimation and exitAnimation with exists: the view stays until its motion lands, then is gone; one built later enters, and a view inside it comes along", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, on: boolean = false,
      box: View [ width = 300, height = 200,
        panel: View [ enterAnimation = presence, exitAnimation = presence, exists = { app.on }, width = 100, height = 40, t: number = 0,
            presence: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ],
            inner: View [ enterAnimation = presence, exitAnimation = presence, width = 10, height = 10, u: number = 0,
                presence: Spring [ attribute = u, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ] ] ] ] ]`);
    try {
      app.on = true; settle();
      const panel = app.box.children.find((k) => k.t !== undefined);
      assert.ok(panel !== undefined, "built");
      assert.equal(panel.t, 0, "built in a running app, it starts at its start");
      assert.equal(panel.inner.u, 1, "a view built with it comes along: no entrance of its own");
      c.frames(4);
      assert.ok(panel.t > 0 && panel.t < 1, `it enters (t ${panel.t})`);
      c.frames(120);
      app.on = false; settle();
      assert.ok(app.box.children.includes(panel), "still there while it goes");
      c.frames(3);
      assert.ok(panel.t < 1 && panel.t > 0, `going back to its start (t ${panel.t})`);
      assert.equal(panel.exiting, true);
      c.frames(120);
      assert.ok(!app.box.children.includes(panel), "gone once it has");
    } finally { app.discard(); }
  } finally { c.done(); }
});


await test("enterAnimation and exitAnimation in a list: the first rows are simply there; a row added later enters; a removed row stays in its place while it goes; put back, it turns round", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Row [ enterAnimation = presence, exitAnimation = presence, width = 200, height = 30, t: number = 0,
        presence: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ],
        Text [ text = :name ] ]
      App [ width = 300, height = 300,
        tasks: Dataset { { "items": [ { "id": "a", "name": "A" }, { "id": "b", "name": "B" }, { "id": "c", "name": "C" } ] } },
        list: View [ width = 300, datapath = { app.tasks.value }, layout: SimpleLayout [ axis = y ],
            Row [ datapath = :items[] ] ] ]`);
    try {
      const rows = () => app.list.children.filter((k) => k.t !== undefined);
      assert.deepEqual(rows().map((r) => r.t), [1, 1, 1], "the first rows are simply there");
      const b = rows()[1];
      app.tasks.set("/items", [{ id: "a", name: "A" }, { id: "c", name: "C" }]);
      settle();
      assert.deepEqual(rows().map((r) => r.words?.text ?? r.children.find((k) => k.text !== undefined)?.text), ["A", "B", "C"], "B stays in its place while it goes");
      assert.equal(b.exiting, true);
      c.frames(4);
      assert.ok(b.t < 1 && b.t > 0, `going (t ${b.t})`);
      app.tasks.set("/items", [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }]);
      settle();
      assert.equal(rows()[1], b, "put back, it is the same row");
      assert.equal(b.exiting, false, "turned round");
      c.frames(120);
      assert.equal(b.t, 1);
      app.tasks.set("/items", [{ id: "a", name: "A" }, { id: "c", name: "C" }]);
      settle(); c.frames(120);
      assert.equal(rows().length, 2, "gone once its motion is back at its start");
      app.tasks.set("/items", [{ id: "a", name: "A" }, { id: "c", name: "C" }, { id: "d", name: "D" }]);
      settle();
      const d = rows()[2];
      assert.equal(d.t, 0, "a row added later starts at its start");
      c.frames(4);
      assert.ok(d.t > 0 && d.t < 1, `and enters (t ${d.t})`);
    } finally { app.discard(); }
  } finally { c.done(); }
});


await test("a list's first rows: loaded data's are simply there; the ones the program writes into an empty list after boot enter", async () => {
  const c = drivenClock();
  const realFetch = globalThis.fetch;
  try {
    let release;
    globalThis.fetch = () => new Promise((res) => { release = () => res({ ok: true, json: async () => ({ items: [{ id: "a" }, { id: "b" }] }) }); });
    const app = await running(`class Row [ enterAnimation = presence, width = 100, height = 20, t: number = 0,
        presence: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ] ]
      App [ width = 300, height = 300,
        src: DataSource [ url = "/rows.json", autoFetch = false ],
        mine: Dataset { { "items": [] } },
        loaded: View [ datapath = { app.src.value }, Row [ datapath = :items[] ] ],
        written: View [ datapath = { app.mine.value }, Row [ datapath = :items[] ] ] ]`);
    try {
      const rows = (v) => v.children.filter((k) => k.t !== undefined);
      const done = app.src.fetch(); settle();
      for (let i = 0; i < 20 && release === undefined; i++) await new Promise((r) => setTimeout(r, 0));
      release(); await done;
      for (let i = 0; i < 20 && app.src.value == null; i++) await new Promise((r) => setTimeout(r, 0));
      settle();
      assert.deepEqual(rows(app.loaded).map((r) => r.t), [1, 1], "loaded: simply there");
      app.mine.set(["items"], [{ id: "x" }, { id: "y" }]); settle();
      assert.deepEqual(rows(app.written).map((r) => r.t), [0, 0], "written: they start at their start");
      c.frames(4);
      assert.ok(rows(app.written).every((r) => r.t > 0 && r.t < 1), "and enter");
    } finally { app.discard(); }
  } finally { globalThis.fetch = realFetch; c.done(); }
});

await test("an entrance whose value starts where it ends is refused: the view would come in without moving", async () => {
  await assert.rejects(running(`App [ width = 200, height = 200,
    v: View [ enterAnimation = p, width = 50, height = 50, t: number = 1,
        p: Spring [ attribute = t, to = { exiting ? 0 : 1 } ], opacity = { this.t } ] ]`), /starts at 1, which is where p takes it/);
});

await test("an exit chosen as it goes: a { } names the animation, or null, and with none the view simply goes", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 200, height = 200, on: boolean = true, quiet: boolean = false,
    v: View [ visible = { app.on }, exitAnimation = { app.quiet ? null : fade }, width = 50, height = 50, t: number = 0,
        fade: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ] ] ]`);
    try {
      c.frames(60);
      app.on = false; settle();
      assert.equal(app.v.exiting, true, "with its fade named, it is held while it goes");
      c.frames(120);
      assert.equal(app.v.visible, false);
      app.on = true; settle(); c.frames(60);
      app.quiet = true; app.on = false; settle();
      assert.equal(app.v.exiting, false, "with none chosen in the same step it goes, it is not held");
      assert.equal(app.v.visible, false, "it simply goes");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: a view whose datapath is computed keeps its record while it goes, though the value it was computed from is gone", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200,
    birds: Dataset { { "items": [ { "slug": "crow" } ] } },
    bird: object = null,
    page: View [ visible = { app.bird != null }, datapath = { app.bird }, exitAnimation = arrive, t: number = 0,
        arrive: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ],
        key: string = { "k:" + (:slug ?? "") } ] ]`);
    try {
      app.bird = app.birds.value.items[0]; settle(); c.frames(60);
      assert.equal(app.page.key, "k:crow");
      app.bird = null; settle();
      assert.equal(app.page.exiting, true);
      assert.equal(app.page.key, "k:crow", "its own state still reads the record it showed");
      c.frames(120);
      assert.equal(app.page.visible, false);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("exitAnimation: a view leaving by visible, exists or a State shows what it showed, though what it read changed in the same step", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Leaver [ width = 200, height = 30, enterAnimation = presence, exitAnimation = presence, t: number = 0,
        presence: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ],
        fill = { app.sel == "" ? 0x000000 : 0xE34234 } ]
      App [ width = 400, height = 300, sel: string = "Vermilion", on: boolean = true,
        vis: Leaver [ visible = { app.sel != "" }, label: Text [ text = { "vis " + app.sel } ] ],
        ex: Leaver [ exists = { app.on }, label: Text [ text = { "ex " + app.sel } ] ],
        st: State [ applied = { app.on }, sc: Leaver [ label: Text [ text = { "st " + app.sel } ] ] ] ]`);
    try {
      c.frames(30);
      const views = [app.vis, app.children.find((k) => k.label?.text?.startsWith("ex")), app.sc];
      app.sel = ""; app.on = false; settle();
      c.frames(3);
      for (const v of views) {
        assert.equal(v.exiting, true, "leaving");
        assert.match(v.label.text, /Vermilion$/, `still shows what it showed (${v.label.text})`);
        assert.equal(v.fill, 0xE34234, "its fill too");
      }
    } finally { app.discard(); }
  } finally { c.done(); }
});


await test("enterAnimation and exitAnimation are separate: an exit alone holds the view and lets it appear at once; an entrance alone plays in and lets it go at once", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 200, a: boolean = true, b: boolean = true,
        outOnly: View [ visible = { app.a }, exitAnimation = fade, width = 50, height = 50,
            t: number = 1,
            fade: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ] ],
        inOnly: View [ visible = { app.b }, enterAnimation = fade, width = 50, height = 50,
            t: number = 0,
            fade: Spring [ attribute = t, to = { app.b ? 1 : 0 }, duration = 300, bounce = 0 ] ] ]`);
    try {
      // exit only: the hide waits for the animation
      app.a = false; settle(); c.frames(3);
      assert.equal(app.outOnly.exiting, true, "held in Leaving");
      assert.equal(app.outOnly.visible, false, "as asked");
      c.frames(80);
      assert.equal(app.outOnly.visible, false, "gone once it rests");
      // …and comes back at once: no entrance
      app.a = true; settle(); c.frames(1);
      assert.equal(app.outOnly.visible, true);
      assert.ok(app.outOnly.t > 0.95, `appears at once (t ${app.outOnly.t})`);
      // entrance only: the hide is immediate
      app.b = false; settle();
      assert.equal(app.inOnly.visible, false, "gone at once: nothing holds it");
      c.frames(80);
      app.b = true; settle(); c.frames(3);
      assert.ok(app.inOnly.t > 0 && app.inOnly.t < 1, `plays in (t ${app.inOnly.t})`);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("enterAnimation and exitAnimation name the view's own animations; anything else is refused", async () => {
  const bad = await compile(`App [ v: View [ exitAnimation = nope, w: View [ ] ], u: View [ exitAnimation = w, w: View [ ] ] ]`);
  const msgs = bad.errors.map((e) => e.message).join(" | ");
  assert.match(msgs, /no member named 'nope'/);
  assert.match(msgs, /'w' is a View, not an animation/);
  const ok = await compile(`App [ v: View [ visible = true, exitAnimation = [a, b], t: number = 0, u: number = 0,
      a: Spring [ attribute = t, to = 1 ], b: Animator [ attribute = u, to = 1, duration = 100 ] ] ]`);
  assert.deepEqual(ok.errors.map((e) => e.message), []);
});


await test("glides: a list's rows glide to their new places when the order changes, and follow a moving size at once", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 400, grow: boolean = false, h0: number = 30,
        tasks: Dataset { { "items": [ { "id": "a" }, { "id": "b" }, { "id": "c" } ] } },
        Spring [ attribute = h0, to = { app.grow ? 80 : 30 }, duration = 300, bounce = 0 ],
        list: View [ width = 300, datapath = { app.tasks.value },
            layout: SimpleLayout [ axis = y, spacing = 10, glides = true, duration = 300 ],
            View [ datapath = :items[], width = 100, height = { rowIndex == 0 ? app.h0 : 30 }, tag: string = { :id } ] ] ]`);
    try {
      const byName = (n) => app.list.children.find((k) => k.tag === n);
      assert.deepEqual(["a", "b", "c"].map((n) => byName(n).y), [0, 40, 80], "placed");
      const a = byName("a");
      app.tasks.set("/items", [{ id: "c" }, { id: "b" }, { id: "a" }]);
      settle();
      c.frames(3);
      assert.ok(a.y > 0 && a.y < 80, `a glides toward its new place (y ${a.y})`);
      c.frames(60);
      assert.equal(a.y, 80, "and lands there");
      assert.equal(byName("c").y, 0);
      // a size that moves is followed at once: the rows below never trail it
      app.grow = true; settle();
      for (let i = 0; i < 6; i++) { c.frames(1); const first = byName("c"); assert.equal(byName("b").y, first.height + 10, `follows the sprung height (frame ${i})`); }
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("glides: a layout's own attribute moved by a spring is followed frame by frame, not glided after", async () => {
  const c = drivenClock();
  try {
    const app = await running(`class Shift extends Layout [ glides = true, duration = 500, off: number = 0,
        place() { return this.laid().map((k) => ({ x: this.off, y: 20 })) } ]
      App [ width = 400, height = 120, target: number = 0, off: number = 0,
        Spring [ attribute = off, to = { app.target }, duration = 400, bounce = 0 ],
        row: View [ width = 400, height = 80, layout: Shift [ off = { app.off } ],
            box: View [ width = 40, height = 40 ] ] ]`);
    try {
      app.target = 300; settle();
      for (let i = 0; i < 8; i++) { c.frames(2); assert.ok(Math.abs(app.row.box.x - app.off) < 0.5, `follows (off ${app.off}, x ${app.row.box.x})`); }
    } finally { app.discard(); }
  } finally { c.done(); }
});


await test("glides are seen through the pane: a scroll the program makes during a glide is added to where the children glide from", async () => {
  const c = drivenClock();
  try {
    const app = await running(`
      class Cols extends Layout [ cols: number = 1,
          place() { const w = this.contentExtent("width"); return this.laid().map((k, i) => ({ x: (i % this.cols) * w / this.cols, y: Math.floor(i / this.cols) * 100, w: w / this.cols, h: 100 })) } ]
      App [ width = 300, height = 300,
        pane: View [ width = 300, height = 300, scrolls = y, scrollAnchor = none,
            layout: Cols [ cols = 1, glides = true, duration = 500 ],
            View [ ], View [ ], View [ ], View [ ], View [ ], View [ ] ] ]`);
    try {
      const sixth = app.pane.childViews[5];
      assert.equal(sixth.y, 500);
      app.pane.layout.cols = 2; settle();
      write(handleOf(app.pane), "scrollY", 120); settle();       // the program's scroll, in the step the glide starts
      c.frames(1);
      // it starts from 500 in the content; the pane moved 120, so on screen it starts where it was: 500 + 120
      assert.ok(sixth.y > 560, `it glides from where it was seen (${sixth.y.toFixed(1)})`);
      c.frames(60);
      assert.equal(sixth.y, 200, "and lands on its new place");
    } finally { app.discard(); }
  } finally { c.done(); }
});


await test("rootRect: where a view is in the app, live, from the first read", async () => {
  const app = await running(`App [ width = 300, height = 300,
      box: View [ x = 20, y = 30, width = 200, height = 200,
          inner: View [ x = 10, y = 5, width = 40, height = 20 ] ],
      probe: View [ width = { app.box.inner.rootRect.x }, height = 10 ] ]`);
  try {
    const r = app.box.inner.rootRect;
    assert.deepEqual([r.x, r.y, r.width, r.height], [30, 35, 40, 20]);
    assert.equal(app.probe.width, 30);
    app.box.x = 60; settle();
    assert.equal(app.box.inner.rootRect.x, 70, "follows its parent");
    assert.equal(app.probe.width, 70, "a rule reading it reruns");
  } finally { app.discard(); }
});

await test("identityKey on a single view: a new value is a new view; the old one goes, held by its motion", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 300, height = 100, status: string = "Saved",
        msg: Text [ enterAnimation = presence, exitAnimation = presence, text = { app.status }, identityKey = { app.status }, opacity = 0,
            presence: Spring [ attribute = opacity, to = { exiting ? 0 : 1 }, duration = 200, bounce = 0 ] ] ]`);
    try {
      const first = app.msg;
      assert.equal(first.text, "Saved"); assert.equal(first.opacity, 1, "present at boot, no entrance");
      app.status = "Sending"; settle();
      const second = app.msg;
      assert.notEqual(second, first, "a new view");
      assert.equal(second.text, "Sending");
      assert.equal(first.exiting, true, "the old one is going");
      assert.equal(first.text, "Saved", "and shows what it showed");
      c.frames(4);
      assert.ok(second.opacity > 0 && second.opacity < 1, `the new one enters (${second.opacity})`);
      assert.ok(first.opacity < 1, "the old one fades");
      c.frames(80);
      assert.equal(first.parent, null, "the old one is gone");
      assert.equal(second.opacity, 1);
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("identityKey = { … } on a replicated view: an expression of the record's fields", async () => {
  const app = await running(`App [ width = 300, height = 300,
      people: Dataset { { "items": [ { "first": "Ada", "last": "Byron" }, { "first": "Alan", "last": "Turing" } ] } },
      list: View [ datapath = { app.people.value }, layout: SimpleLayout [ axis = y ],
          Text [ datapath = :items[], identityKey = { :last + "," + :first }, text = :first ] ] ]`);
  try {
    const before = app.list.children.filter((k) => k.text !== undefined);
    app.people.set("/items", [{ first: "Alan", last: "Turing" }, { first: "Ada", last: "Byron" }]);
    settle();
    const after = app.list.children.filter((k) => k.text !== undefined);
    assert.equal(after[0], before[1], "the same row, by its key, reordered");
    assert.equal(after[1], before[0]);
  } finally { app.discard(); }
});

await test("matchKey: a view coming in flies from where its stand-in is, its place held, and lands; going, it flies back", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 400, height = 400, open: boolean = false,
        tile: View [ x = 20, y = 300, width = 40, height = 40, fill = #2E6FE0, matchKey = "coin:1" ],
        detail: View [ enterAnimation = presence, exitAnimation = presence, x = 100, y = 20, width = 280, height = 240, visible = { app.open }, t: number = 0,
            presence: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ],
            layout: SimpleLayout [ axis = y, spacing = 10 ],
            Text [ text = "Coin" ],
            big: View [ width = 200, height = 120, fill = #2E6FE0, matchKey = "coin:1" ],
            Text [ text = "below" ] ] ]`);
    try {
      const big = app.detail.big;
      app.open = true; settle();
      c.frames(1);
      assert.equal(isFlying(big), true, "it flies");
      assert.equal(big.paintsIn, app, "in the app's own layer");
      const below = app.detail.children.filter((k) => k.text === "below")[0];
      c.frames(3);
      assert.ok(big.width > 40 && big.width < 200, `between the two sizes (${big.width})`);
      assert.ok(big.y > 20 && big.y < 300, `between the two places (${big.y})`);
      assert.ok(below.y > 120, `its place is held: what follows stays below its frame (${below.y})`);
      c.frames(80);
      assert.equal(isFlying(big), false, "landed");
      assert.equal(big.paintsIn, null);
      assert.equal(big.width, 200); assert.equal(big.height, 120);
      assert.equal(app.detail.children.filter((k) => k !== big && k.text === undefined && k.matchKey === "").length, 0, "the frame is gone");
      // going: it flies back to the tile
      app.open = false; settle();
      c.frames(4);
      assert.equal(isFlying(big), true, "it flies back");
      assert.ok(big.width < 200, `shrinking toward the tile (${big.width})`);
      c.frames(120);
      assert.equal(app.detail.visible, false, "the detail has gone");
      assert.equal(isFlying(big), false);
    } finally { app.discard(); }
  } finally { c.done(); }
});



await test("a view flown from while it is leaving stays hidden once the flight has landed, until it has gone; opened again, it is shown", async () => {
  const c = drivenClock();
  try {
    // a page closing slowly into the grid as another screen, with a row for the same thing, opens fast
    const app = await running(`App [ width = 400, height = 400, open: boolean = true, visit: boolean = false,
        grid: View [ width = 400, height = 400, visible = { !app.visit }, tile: View [ x = 20, y = 300, width = 40, height = 40, matchKey = "p:1" ] ],
        list: View [ width = 400, height = 400, visible = { app.visit }, t: number = 0, enterAnimation = come, come: Spring [ attribute = t, to = 1, duration = 200, bounce = 0 ],
            row: View [ x = 300, y = 20, width = 60, height = 60, matchKey = "p:1" ] ],
        page: View [ width = 400, height = 400, visible = { app.open }, t: number = 0, enterAnimation = go, exitAnimation = go,
            go: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 1500, bounce = 0 ],
            pic: View [ x = 20, y = 20, width = 300, height = 200, matchKey = "p:1" ] ] ]`);
    try {
      c.frames(300);
      const leave = () => { app.open = false; settle(); c.frames(4); app.visit = true; settle(); c.frames(3); };
      leave();
      assert.equal(isFlying(app.list.row), true, "the row comes from the page's picture");
      assert.equal(isStandInHidden(app.page.pic), true);
      let landed = -1;
      for (let i = 0; i < 400 && app.page.exiting; i++) {
        if (landed < 0 && !isFlying(app.list.row)) landed = i;
        assert.equal(isStandInHidden(app.page.pic), true, `frame ${i}, landed ${landed}: the picture is not back over what replaced it`);
        c.frames(1);
      }
      assert.ok(landed >= 0 && !app.page.exiting, "the row landed first, and then the page went");
      c.frames(2);
      assert.equal(isStandInHidden(app.page.pic), false, "gone, it is itself again");
      // turned round after the row has landed, before the page has gone
      app.visit = false; app.open = true; settle(); c.frames(300);
      leave(); for (let i = 0; i < 100 && isFlying(app.list.row); i++) c.frames(1);
      assert.equal(app.page.exiting, true); assert.equal(isStandInHidden(app.page.pic), true);
      app.open = true; settle(); c.frames(300);
      assert.equal(isStandInHidden(app.page.pic), false, "opened again: shown");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("matchCopy: a copy flies, and the view it flies from stays shown", async () => {
  const c = drivenClock();
  try {
    const app = await running(`App [ width = 400, height = 400, open: boolean = false,
        tile: View [ x = 20, y = 300, width = 40, height = 40, matchKey = "p:1" ],
        copy: View [ x = 300, y = 20, width = 20, height = 20, visible = { app.open }, matchKey = "p:1", matchCopy = true,
            enterAnimation = fly, t: number = 0, fly: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ] ],
        other: View [ x = 300, y = 200, width = 20, height = 20, visible = { app.open }, matchKey = "p:2",
            enterAnimation = fly, t: number = 0, fly: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300, bounce = 0 ] ],
        tile2: View [ x = 80, y = 300, width = 40, height = 40, matchKey = "p:2" ] ]`);
    try {
      app.open = true; settle();
      c.frames(2);
      assert.equal(isFlying(app.copy), true, "it flies");
      assert.equal(isStandInHidden(app.tile), false, "the tile stays shown");
      assert.equal(isFlying(app.other), true, "a view that is no copy flies too");
      assert.equal(isStandInHidden(app.tile2), true, "and the view it flies from is hidden in paint while it does");
      c.frames(80);
      assert.equal(isStandInHidden(app.tile2), false, "until it lands");
    } finally { app.discard(); }
  } finally { c.done(); }
});

await test("AnimatorGroup as a choreography: springs take their turn, members move views they name, what they move is held for the run, a Keep gives its value back", async () => {
  const c = drivenClock();
  const app = await running(`App [ width = 300, height = 300,
      a: View [ x = 10, width = 40, height = 40 ],
      b: View [ x = { 20 + 5 }, width = 40, height = 40 ],
      g: AnimatorGroup [ process = sequential,
          Keep [ target = { app.a }, attribute = opacity, value = 0 ],
          Spring [ target = { app.a }, attribute = x, from = 0, to = 100, duration = 200 ],
          Spring [ target = { app.b }, attribute = x, from = 0, to = 200, duration = 200 ] ] ]`);
  try {
    c.frames(3);
    assert.equal(app.a.x, 10, "a spring in a group waits for its group: nothing moves at boot");
    app.g.start(); settle();
    assert.equal(app.a.opacity, 0, "the Keep holds as its turn comes");
    c.frames(2);
    assert.ok(app.a.x > 0 && app.a.x < 100, `the first spring moves its target (${app.a.x})`);
    assert.equal(app.b.x, 25, "the second waits its turn");
    for (let i = 0; i < 300 && app.a.x !== 100; i++) c.frames(1);
    assert.equal(app.b.x, 25, "still waiting while the first comes to rest");
    c.frames(3);
    assert.ok(app.b.x >= 0 && app.b.x < 200 && app.b.x !== 25, `then the second moves the view it names, from its from (${app.b.x})`);
    c.frames(300);
    assert.equal(app.g.running, false);
    assert.equal(app.g.arrived, true, "the run lasts until its springs rest");
    assert.equal(app.a.opacity, 1, "the Keep gives its value back at the run's end");
    assert.equal(app.a.x, 100, "a value set outright stays where the spring put it");
    assert.equal(app.b.x, 25, "a rule the run held comes back when the run ends");
  } finally { app.discard(); c.done(); }
});


await test("Easing in a body: tokens as members, at, stagger, keyframes", async () => {
  const app = await running(`App [ width = 100, height = 100, t: number = 0.5,
      a: number = { Easing.at(app.t, Easing.quadOut) },
      b: number = { Easing.at(app.t * 2, Easing.linear) },
      s0: number = { Easing.stagger(app.t, 0, 3, 0) },
      s2: number = { Easing.stagger(app.t, 2, 3, 0) },
      k: number = { Easing.keyframes(app.t, [[0, 10], [0.25, 20], [1, 0, Easing.linear]]) } ]`);
  try {
    assert.equal(app.a, 0.75);
    assert.equal(app.b, 1, "clamped");
    assert.equal(app.s0, 1, "the first of three is done at a half");
    assert.equal(app.s2, 0, "the last has not begun");
    assert.equal(app.k, 20 + (0 - 20) * (0.25 / 0.75));
    app.t = 1; settle();
    assert.equal(app.s2, 1, "the last finishes with t");
  } finally { app.discard(); }
});

await test("scrollSnap: a scroller's resting points (pages, start edges, centers); a coast lands exactly on one", async () => {
  const app = await running(`App [ width = 300, height = 200,
      pages: View [ width = 300, height = 200, scrolls = x, scrollSnap = page,
          layout: SimpleLayout [ axis = x ],
          View [ width = 300, height = 200 ], View [ width = 300, height = 200 ], View [ width = 300, height = 200 ] ],
      shelf: View [ width = 300, height = 200, scrolls = x, scrollSnap = children,
          layout: SimpleLayout [ axis = x, spacing = 10 ],
          View [ width = 120, height = 100 ], View [ width = 120, height = 100 ], View [ width = 120, height = 100 ], View [ width = 120, height = 100 ] ],
      wheel: View [ width = 300, height = 100, scrolls = y, scrollSnap = centers, padding = [40, 0, 40, 0],
          layout: SimpleLayout [ axis = y ],
          View [ width = 300, height = 20 ], View [ width = 300, height = 20 ], View [ width = 300, height = 20 ] ] ]`);
  try {
    assert.deepEqual(app.pages.$snapPoints(), { x: [0, 300, 600], y: null });
    // rows 20 tall below 40 of padding, in a pane 100 tall: a row's center at 50 takes 0, 20, 40
    assert.deepEqual(app.wheel.$snapPoints().y, [0, 20, 40], "centers: each child's center at the pane's center");
    // 4 × 120 + 3 × 10 = 510 wide in 300: the start edges 0, 130, 260, 390, clamped to the end (210)
    assert.deepEqual(app.shelf.$snapPoints().x, [0, 130, 210], "start edges, the last clamped to the end");
  } finally { app.discard(); }
  const ph = new ScrollPhysics({ contentWidth: 900, contentHeight: 200, viewportWidth: 300, viewportHeight: 200 });
  ph.snapX = [0, 300, 600];
  let t = 0;
  ph.handleFingerEvent({ type: "down", x: 250, y: 100, time: t });
  for (let i = 1; i <= 6; i++) ph.handleFingerEvent({ type: "move", x: 250 - i * 12, y: 100, time: (t = i * 16) });
  ph.handleFingerEvent({ type: "up", x: 250 - 72, y: 100, time: t + 8 });
  for (let i = 0; i < 400 && ph.isAnimating(); i++) ph.step(16);
  const rest = ph.getState().contentOffsetX;
  assert.ok([300, 600].includes(rest), `rests on a page (${rest})`);
});


await test("Scroll.changes: entries pair a scroll position with values; a malformed list is refused with its fix", () => {
  assert.throws(() => Scroll.changes([{ scrollY: 0, y: 1 }, { progress: 1, y: 2 }]), /one kind of key/);
  assert.throws(() => Scroll.changes([{ scrollY: 100, y: 1 }, { scrollY: 50, y: 2 }]), /increasing order/);
  assert.throws(() => Scroll.changes([{ scrollY: 0, fill: 1 }]), /constraints reading scrollY/);
  assert.throws(() => Scroll.changes([{ progress: 0, y: 1 }]), /need 'over'/);
  assert.throws(() => Scroll.stays("middle"), /"top", "bottom"/);
  assert.throws(() => Scroll.ignores({ behind: true }), /no option 'behind'/);
  assert.equal(Scroll.changes([{ scrollY: 0, y: 40 }, { scrollY: "end", y: 6 }]).entries[1].key, "end");
});

await test("Scroll.changes: the values follow the last reported scroll; switched off, the view's own values return", async () => {
  const app = await running(`App [ width = 300, height = 300, on: boolean = true,
      pane: View [ width = 300, height = 300, scrolls = y,
          bar: View [ scrollBehavior = ignores, width = 300, height = 100,
              title: Text [ text = "T", y = 40, scale = 1,
                  scrollBehavior = { app.on ? Scroll.changes([ { scrollY: 0, y: 40, scale: 1 }, { scrollY: 120, y: 6, scale: 0.5 } ]) : Scroll.follows } ] ],
          View [ y = 100, width = 300, height = 1000 ] ] ]`);
  try {
    const t = app.pane.bar.title;
    assert.deepEqual([t.y, t.scale], [40, 1], "at the top");
    write(handleOf(app.pane), "scrollY", 60); settle();
    assert.deepEqual([t.y, t.scale], [23, 0.75], "halfway: half the change");
    write(handleOf(app.pane), "scrollY", 500); settle();
    assert.deepEqual([t.y, t.scale], [6, 0.5], "past the last entry, it holds");
    app.on = false; settle();
    assert.deepEqual([t.y, t.scale], [40, 1], "the change off: the view's own values");
    assert.equal(app.pane.bar.ignoreScroll, true, "a bar that ignores the scroll stands still");
  } finally { app.discard(); }
});

await test("scrollBehavior: a change can't move a view a layout places; the refusal names the fix", async () => {
  await assert.rejects(running(`App [ width = 300, height = 300, layout: SimpleLayout [ axis = y ],
      row: View [ width = 300, height = 40, scrollBehavior = { Scroll.changes([ { scrollY: 0, y: 0 }, { scrollY: 100, y: 20 } ]) } ],
      View [ width = 300, height = 2000 ] ]`), /placed by its parent's layout.*a view inside it/s);
});

await test("scrollBehavior: a change inside a parent sized by its content is refused; a parent with a size of its own, by class or percent, is not", async () => {
  await assert.rejects(running(`App [ width = 300, height = 300, layout: SimpleLayout [ axis = y ],
      holder: View [ width = 300,
          inner: View [ width = 100, height = 40, scrollBehavior = { Scroll.changes([ { scrollY: 0, y: 0 }, { scrollY: 100, y: 20 } ]) } ] ],
      View [ width = 300, height = 2000 ] ]`), /takes its size from its content/);
  const app = await running(`class Row [ width = 100%, height = 64,
        card: View [ width = 100%, height = 56, scrollBehavior = { Scroll.changes([ { scrollY: 0, y: 8 }, { scrollY: 100, y: 0 } ]) } ] ]
      App [ width = 300, height = 300, layout: SimpleLayout [ axis = y ], Row [ ], View [ width = 300, height = 2000 ] ]`);
  app.discard();
});

await test("Scroll.stays: the surface is handed the stretch of scroll its section passes, from layout alone", async () => {
  const app = buildProgram(await compiled(`App [ width = 300, height = 300,
      pane: View [ width = 300, height = 300, scrolls = y, layout: SimpleLayout [ axis = y ],
          View [ width = 300, height = 200 ],
          sec: View [ width = 300, layout: SimpleLayout [ axis = y ],
              heading: View [ width = 300, height = 36, scrollBehavior = { Scroll.stays("top") } ],
              View [ width = 300, height = 400 ] ],
          View [ width = 300, height = 1000 ] ] ]`));
  const surface = () => { const rec = {}; return new Proxy(rec, { get: (_, k) => k === "setScrollPlan" ? (p) => { rec.plan = p; return true; } : k === "setOnTop" ? (b) => { rec.onTop = b; } : k === "__rec" ? rec : () => {} }); };
  app.$attach({ createSurface: surface, attachRoot: () => {} }, null);
  settle();
  try {
    const rec = surfaceOf(app.pane.sec.heading).__rec;
    assert.equal(rec.onTop, true, "it paints above its siblings");
    const { from, to, shift0, shift1, axis } = rec.plan;
    assert.deepEqual({ from, to, shift0, shift1, axis }, { from: 200, to: 600, shift0: 0, shift1: 400, axis: "y" }, "held from 200 until its foot meets the section's end, 636");
  } finally { app.discard(); }
});


await test("Scroll.stays held straight in the pane: its section is all the pane scrolls, not the window it shows", async () => {
  const app = buildProgram(await compiled(`App [ width = 300, height = 300,
      pane: View [ width = 300, height = 300, scrolls = y, layout: SimpleLayout [ axis = y ],
          heading: View [ width = 300, height = 40, scrollBehavior = { Scroll.stays("top") } ],
          View [ width = 300, height = 2000 ] ] ]`));
  const surface = () => { const rec = {}; return new Proxy(rec, { get: (_, k) => k === "setScrollPlan" ? (p) => { rec.plan = p; return true; } : k === "__rec" ? rec : () => {} }); };
  app.$attach({ createSurface: surface, attachRoot: () => {} }, null);
  settle();
  try {
    const { from, to } = surfaceOf(app.pane.heading).__rec.plan;
    assert.deepEqual({ from, to }, { from: 0, to: 2000 }, "held through the whole scroll, 2040 of content");
  } finally { app.discard(); }
});

await test("Scroll.stays in a padded pane: the stretch counts the pane's padding, where the heading is drawn", async () => {
  const app = buildProgram(await compiled(`App [ width = 300, height = 300,
      pane: View [ width = 300, height = 300, scrolls = y, padding = [60, 0, 0, 0], layout: SimpleLayout [ axis = y ],
          View [ width = 300, height = 200 ],
          sec: View [ width = 300, layout: SimpleLayout [ axis = y ],
              heading: View [ width = 300, height = 36, scrollBehavior = { Scroll.stays("top", { inset: 60 }) } ],
              View [ width = 300, height = 400 ] ],
          View [ width = 300, height = 1000 ] ] ]`));
  const surface = () => { const rec = {}; return new Proxy(rec, { get: (_, k) => k === "setScrollPlan" ? (p) => { rec.plan = p; return true; } : k === "__rec" ? rec : () => {} }); };
  app.$attach({ createSurface: surface, attachRoot: () => {} }, null);
  settle();
  try {
    const { from, to } = surfaceOf(app.pane.sec.heading).__rec.plan;
    // drawn at 60 + 200 = 260 in the content; it reaches the inset (60 below the top) at scroll 200
    // its section is drawn from 260 to 696; it leaves as the section's foot meets it: 696 - 36 - 60
    assert.deepEqual({ from, to }, { from: 200, to: 600 }, "held from where it is drawn, the padding counted");
  } finally { app.discard(); }
});


await test("a trackpad's pinch is a pinch: start, cumulative scale, an end after a pause; Safari's gesture wins over its wheel copies", async () => {
  const seen = [];
  const sink = (type, x, y, extra) => seen.push([type, Math.round(extra.scale * 1000) / 1000, x, y]);
  const key = {};
  pinchFromWheel(key, sink, 10, 20, -10);
  pinchFromWheel(key, sink, 12, 20, -10);
  assert.deepEqual(seen.map((s) => s[0]), ["pinchStart", "pinch", "pinch"]);
  assert.equal(seen[2][1], Math.round(Math.exp(0.2) * 1000) / 1000, "the scale is cumulative");
  assert.equal(seen[2][2], 12, "the center is the pointer");
  await new Promise((r) => setTimeout(r, END_MS + 40));
  assert.equal(seen.at(-1)[0], "pinchEnd", "a pause ends it");
  // Safari: its gesture events are the source; the wheel's copies are ignored meanwhile
  seen.length = 0;
  const k2 = {};
  pinchFromGesture(k2, sink, "start", 1, 0, 5, 5);
  pinchFromWheel(k2, sink, 5, 5, -10);
  pinchFromGesture(k2, sink, "change", 1.5, 10, 5, 5);
  pinchFromGesture(k2, sink, "end", 1.6, 12, 5, 5);
  pinchFromWheel(k2, sink, 5, 5, -10);
  assert.deepEqual(seen.map((s) => s[0] + ":" + s[1]), ["pinchStart:1", "pinch:1.5", "pinchEnd:1.6"]);
});


await test("ReorderableList: a lifted row follows the finger, moves its record as it passes neighbors, and lands home", async () => {
  const c = drivenClock();
  try {
    const app = await running(`include [ "${COMPONENTS}/reorderablelist.declare" ]
    App [ width = 320, height = 400,
        d: Dataset { { "items": [ { "id": 1, "t": "a" }, { "id": 2, "t": "b" }, { "id": 3, "t": "c" }, { "id": 4, "t": "d" } ] } },
        list: ReorderableList [ width = 280, spacing = 10, datapath = { app.d.value },
            moved(from: number, to: number) { app.d.move("/items", from, to) },
            ReorderRow [ datapath = :items[], View [ width = 100%, height = 40, tag: string = { :t } ] ] ] ]`);
    try {
      const rows = () => app.list.children.filter((k) => k.face !== undefined);
      const order = () => app.d.value.items.map((r) => r.t).join("");
      const a = rows()[0];
      assert.equal(a.y, 0);
      a.onDragStart({ x: 10, y: 10, rootX: 10, rootY: 10, deltaX: 0, deltaY: 0 }); settle();
      a.onDrag({ x: 10, y: 10, rootX: 10, rootY: 70, deltaX: 0, deltaY: 60 }); settle();
      assert.equal(order(), "bacd", "past the second row's middle, the record moved");
      assert.equal(a.face.paintsIn, app.list, "the face is lifted into the list's layer");
      assert.equal(a.face.y, 60, "and stands under the finger");
      a.onDrag({ x: 10, y: 10, rootX: 10, rootY: 115, deltaX: 0, deltaY: 105 }); settle();
      assert.equal(order(), "bcad");
      a.onDragEnd({ x: 10, y: 10, rootX: 10, rootY: 115, deltaX: 0, deltaY: 105, canceled: false }); settle();
      c.frames(90);
      assert.equal(a.face.paintsIn, null, "home again");
      assert.equal(a.y, 100, "in its new place");
      a.moveUp(); settle();
      assert.equal(order(), "bacd", "Alt+Up moves it one place");
    } finally { app.discard(); }
  } finally { c.done(); }
});


await test("Sheet: motionDuration and motionBounce are its spring's, per direction with exiting", async () => {
  const app = await running(`App [ width = 300, height = 300,
      f: Sheet [ motionDuration = { exiting ? 380 : 400 }, motionBounce = { exiting ? -0.15 : 0 }, Text [ text = "x" ] ] ]`);
  try {
    // (an overlay is built the first time it opens: its spring is there from then on)
    app.f.open(); settle();
    assert.equal(app.f._motion.duration, 400);
    assert.equal(app.f._motion.bounce, 0);
  } finally { app.discard(); }
});

await test("Sheet: dismissible = false never puts itself away; below modalFrom it lets what is behind it live", async () => {
  const app = await running(`App [ width = 402, height = 700, theme: Cupertino [ ],
      s: Sheet [ detents = [0.2, 0.5, 1], dismissible = false, modalFrom = 2, View [ width = 100%, height = 900 ] ] ]`);
  try {
    app.s.open(); settle();
    assert.equal(app.s.pressPolicy, "ignore", "low: presses pass");
    assert.equal(app.s.scrollPolicy, "allow");
    assert.equal(app.s.focusScope, "none");
    app.s._settle(0); settle();
    assert.equal(app.s.visible, true, "a throw down rests it at its lowest detent");
    assert.equal(app.s.detent, 0);
    app.s.escape(); settle();
    assert.equal(app.s.visible, true, "Escape leaves it");
    app.s.detent = 2; settle();
    assert.equal(app.s.pressPolicy, "block", "at the top it is modal, and still not put away by a press");
    assert.equal(app.s.focusScope, "modal");
  } finally { app.discard(); }
});


await test("SwipeRow: leadingActions open the other way; fullSwipe runs a side's first action", async () => {
  const c = drivenClock();
  const app = await running(`include [ "${COMPONENTS}/swiperow.declare" ]
  App [ width = 320, height = 200, theme: SanFrancisco [ ], last: string = "",
      r: SwipeRow [ width = 300, actions = { [ ({ id: "delete", label: "Delete" }) ] }, leadingActions = { [ ({ id: "pin", label: "Pin" }) ] },
          fullSwipe = true, picked(id: string) { app.last = id },
          View [ width = 100%, height = 56 ] ] ]`);
  try {
    const face = app.r.face;
    const end = (dx) => { face.onDragStart({ deltaX: 0 }); face.onDrag({ deltaX: dx }); face.onDragEnd({ canceled: false, predictedDeltaX: dx }); settle(); };
    end(70);
    assert.equal(app.r.open, true); assert.equal(app.r.side, "leading", "a short swipe toward the end opens the leading side");
    app.r.close(); settle(); c.frames(60);
    end(-60);
    assert.equal(app.r.open, true); assert.equal(app.r.side, "trailing");
    app.r.close(); settle(); c.frames(60);
    end(250);
    assert.equal(app.last, "pin", "a long swipe runs the leading side's first action");
    assert.equal(app.r.open, false);
  } finally { app.discard(); c.done(); }
});


// (a list row's first read of `pressed` makes a rule inside the row's formula, and that run hands over
// what landed before it: the waiting panel's wish among them)
await test("a condition that lands while another view's formula runs is not that formula's write, and is read as it is", async () => {
  for (const on of [false, true]) {
    const said = [], was = console.error;
    console.error = (...a) => { said.push(String(a[0])); };
    let app;
    try {
      app = await running(`class Panel [ width = 100, height = 100, visible = false, buildWhenShown = true, enterAnimation = go, exitAnimation = go,
          t: number = 0, go: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300 ] ]
      App [ width = 300, height = 300, on: boolean = ${on}, rows: Dataset { { "list": [ { "id": 1 }, { "id": 2 } ] } },
          p: Panel [ visible = { app.on } ],
          list: View [ datapath = { app.rows.value }, View [ datapath = :list[], width = 20, height = 20,
              fill = { this.pressed ? 0xff0000 : 0x0000ff }, seen: boolean = { this.pressed || app.p.visible } ] ] ]`);
      const seen = () => app.list.children.map((r) => r.seen);
      assert.deepEqual(said, []);
      assert.equal(app.p.visible, on); assert.deepEqual(seen(), [on, on]);
      app.on = !on;
      assert.equal(app.p.visible, !on, "in the handler that turned it");
      settle();
      assert.equal(app.p.visible, !on); assert.deepEqual(seen(), [!on, !on]);
      assert.deepEqual(said, []);
    } finally { console.error = was; app?.discard(); }
  }
});


await test("visible assigned reads back as assigned on the next line, in every handler, built or waiting, with an exit or without", async () => {
  for (const wait of [true, false]) for (const exit of [true, false]) for (const from of ["onInit", "onReady", "afterSettle", "onClick"]) for (const start of [false, true]) {
    const body = `const out: boolean[] = []; d.visible = ${!start}; out.push(d.visible); d.visible = ${start}; out.push(d.visible); d.visible = ${!start}; out.push(d.visible); log = out.join(" ")`;
    const app = await running(`class Q [ width = 50, height = 50, visible = ${start}, buildWhenShown = ${wait}, t: number = 0, ${exit ? "enterAnimation = go, exitAnimation = go," : ""}
        go: Spring [ attribute = t, to = { exiting ? 0 : 1 } ], View [ width = 5, height = 5 ] ]
      App [ width = 300, height = 300, log: string = "", d: Q [ ],
        turn() { ${body} },
        ${from === "afterSettle" ? "onReady() { afterSettle(() => this.turn()) }" : `${from}() { this.turn() }`} ]`);
    try {
      if (from === "onClick") app.onClick();
      settle(); settle();
      const at = `${from}, ${wait ? "waiting" : "built"}, ${exit ? "an exit" : "no exit"}, from ${start}`;
      assert.equal(app.log, [!start, start, !start].join(" "), at);
      assert.equal(app.d.visible, !start, at + ": and after");
    } finally { app.discard(); }
  }
});

// (what a layout says of its child stands over the child's own wish)
await test("a view shown in onReady whose layout hides it reads hidden once the layout has run", async () => {
  const app = await running(`class Hides extends Layout [ place() { return this.laid().map(() => ({ x: 0, y: 0, vis: false })) } ]
    App [ width = 300, height = 300, box: View [ width = 100, height = 100, layout: Hides [ ],
        d: View [ width = 5, height = 5, t: number = 0, exitAnimation = go, go: Spring [ attribute = t, to = { exiting ? 0 : 1 } ] ] ],
      seen: boolean = { this.box.d.visible }, onReady() { box.d.visible = true } ]`);
  try { settle(); assert.equal(app.box.d.visible, false); assert.equal(app.seen, false); } finally { app.discard(); }
});


await test("a bar that ignores the scroll is in front of what scrolls, to the eye and to the pointer; raise() still brings a view over it, shown yet or not", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
      bar: View [ scrollBehavior = ignores, width = 200, height = 40 ],
      page: View [ width = 200, height = 900 ],
      under: View [ ignoreLayout = true, width = 200, height = 40 ],
      later: View [ ignoreLayout = true, visible = false, width = 200, height = 40 ] ]`));
  const made = [];
  const surface = () => { const lifted = { on: false }; made.push(lifted); return new Proxy({ setOnTop(on) { lifted.on = on; } }, { get: (o, n) => n === "$lifted" ? lifted.on : o[n] ?? (() => {}) }); };
  app.$attach({ createSurface: surface, attachRoot: () => {} }, null); settle();
  try {
    const lifted = (v) => surfaceOf(v).$lifted;
    const over = () => ["bar", "page", "under", "later"].filter((n) => app[n].hovered).join(" ");
    app.pointerHovering = true; app.pointerX = 20; app.pointerY = 20; settle();
    assert.equal(over(), "bar", "declared first, and in front"); assert.equal(lifted(app.bar), true); assert.equal(lifted(app.under), false);
    app.under.raise(); settle();
    assert.equal(over(), "under", "raised over it"); assert.equal(lifted(app.under), true);
    app.later.raise(); app.later.visible = true; settle();
    assert.equal(over(), "later", "raised while hidden"); assert.equal(lifted(app.later), true);
    app.later.visible = false; app.under.raise(app.bar); settle();
    assert.equal(over(), "bar", "raised to just beneath it");
    app.later.raise(app.page); app.under.raise(app.page); settle();
    assert.equal(lifted(app.under), false, "beneath what scrolls: no longer in front");
    const made1 = app.createView("View", ({ width: 200, height: 40 })); settle();
    assert.equal(lifted(made1), false, "made after one raised to beneath it: in its declared place"); made1.discard();
    app.under.raise(app.bar); settle();
    const made2 = app.createView("View", ({ width: 200, height: 40 })); settle();
    assert.equal(over(), "bar", "nor after one just beneath the bar"); made2.discard();
    app.under.raise(); const made3 = app.createView("View", ({ width: 200, height: 40 })); settle();
    assert.equal(made3.hovered, true, "made after one raised to the top: above it, as with no bar"); assert.equal(over(), ""); made3.discard();
    app.under.raise(); app.bar.scrollBehavior = null; settle();
    assert.equal(over(), "under"); assert.equal(lifted(app.bar), false, "it follows the scroll again");
  } finally { app.discard(); }
});


await test("an exit turned round takes its easing as it starts does: a curve named in a { }", async () => {
  const path = async (easing) => {
    const c = drivenClock();
    const app = await running(`App [ width = 200, height = 200, on: boolean = true, quick: boolean = true,
        v: View [ width = 10, height = 10, visible = { app.on }, t: number = 0, enterAnimation = go, exitAnimation = go,
            go: Animator [ attribute = t, to = { exiting ? 0 : 1 }, duration = 320, easing = ${easing} ] ] ]`);
    try {
      c.frames(40); const at = [];
      app.on = false; settle(); for (let i = 0; i < 8; i++) { c.frames(1); at.push(+app.v.t.toFixed(4)); }
      app.on = true; settle(); for (let i = 0; i < 24; i++) { c.frames(1); at.push(+app.v.t.toFixed(4)); }
      return at;
    } finally { app.discard(); c.done(); }
  };
  const named = await path('{ app.quick ? "cubicOut" : "cubicIn" }');
  assert.ok(named.every(Number.isFinite), named.join(" ")); assert.equal(named.at(-1), 1);
  assert.deepEqual(named, await path("cubicOut"));
});


await test("a view that waits to be built plays its entrance when it arrives by exists, a State or a record, as one built at once does; one there at the start, or come with its page, does not", async () => {
  const c = drivenClock();
  for (const waits of [false, true]) for (const [what, tree, go] of [
    ["exists", "v: P [ exists = { app.on } ]", (a) => { a.on = true; }],
    ["a State", "State [ applied = { app.on }, P [ ] ]", (a) => { a.on = true; }],
    ["a record", "list: View [ datapath = { app.d.value }, P [ datapath = :rows[] ] ]", (a) => { a.d.set("/rows/-", { id: 9 }); }],
    ["its page", "v: View [ exists = { app.on }, P [ ] ]", (a) => { a.on = true; }],
    ["the start", "P [ ]", () => {}],
  ]) {
    const app = await running(`class P [ width = 20, height = 20, buildWhenShown = ${waits}, t: number = 0, openT: number = { t }, onInit() { app.last = this },
        go: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 300 ], enterAnimation = go, exitAnimation = go, Text [ text = "x" ] ]
      App [ width = 300, height = 300, on: boolean = false, last: P? = null, d: Dataset { { "rows": [ ] } }, ${tree} ]`);
    try {
      c.frames(2); go(app); settle();
      const at = [app.last.t]; for (let i = 0; i < 3; i++) { c.frames(1); at.push(app.last.t); }
      const moves = what !== "its page" && what !== "the start", say = `${what}, ${waits ? "waiting" : "built at once"}: ${at.map((v) => v.toFixed(2)).join(" ")}`;
      if (moves) { assert.equal(at[0], 0, say); assert.ok(at[1] > 0 && at[1] < 0.5 && at[3] < 1, say); } else assert.deepEqual(at, [1, 1, 1, 1], say);
    } finally { app.discard(); }
  }
  c.done();
});


await test("what a waiting view holds comes with it: a list's rows are simply there when it is first shown, by visible and by exists", async () => {
  const c = drivenClock();
  const app = await running(`class Rw [ width = 100, height = { 20 * this.t }, t: number = 0, _c: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 424 ], enterAnimation = _c, exitAnimation = _c ]
    class L [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ], Rw [ datapath = :rows[] ] ]
    App [ width = 600, height = 500, on: boolean = false, d: Dataset { { "rows": [{ "id": 1 }, { "id": 2 }] } },
      vis: View [ buildWhenShown = true, visible = { app.on }, a: L [ ] ], ex: View [ exists = { app.on }, a: L [ ] ], exw: View [ exists = { app.on }, buildWhenShown = true, a: L [ ] ] ]`);
  try {
    c.frames(2); app.on = true; settle();
    const tall = () => ["vis", "ex", "exw"].map((k) => Math.round(app[k].a.height));
    assert.deepEqual(tall(), [40, 40, 40]); c.frames(3); assert.deepEqual(tall(), [40, 40, 40]);
    // one that comes to a list already shown enters
    app.d.set("/rows/-", { id: 3 }); settle(); c.frames(3);
    const now = tall(); assert.ok(now.every((h) => h > 40 && h < 60), String(now));
  } finally { app.discard(); c.done(); }
});

await test("a part of a leaving view keeps what it was handed, so a count that rolls stays; the view's own state, and a part that reads exiting, go on", async () => {
  const c = drivenClock();
  const app = await running(`class Roll extends Text [ n: number = 0, anim: number = 0, Spring [ attribute = anim, to = { n }, duration = 482, bounce = 0 ], text = { "" + Math.round(anim) } ]
    class Dot [ up: boolean = false, k: number = 0, Spring [ attribute = k, to = { up ? 1 : 0 }, duration = 200 ] ]
    App [ width = 300, height = 300, sel: number[] = [1, 2, 3], c: number = { app.sel.length },
        bar: View [ visible = { app.c > 1 }, enterAnimation = rise, exitAnimation = rise, lift: number = 0, own: number = { app.c },
            rise: Spring [ attribute = lift, to = { exiting ? 0 : 1 }, duration = 390 ],
            a: Roll [ n = { app.c } ], e: Dot [ up = { !app.bar.exiting } ] ] ]`);
  try {
    c.frames(80); assert.equal(app.bar.a.text, "3");
    app.sel = []; settle(); c.frames(8);
    assert.equal(app.bar.exiting, true); assert.equal(app.bar.a.n, 3); assert.equal(app.bar.a.text, "3", "it counts nothing down as it goes");
    assert.equal(app.bar.own, 0, "its own state is as it is"); assert.ok(app.bar.e.k < 0.6, "a part told by exiting moves");
    app.sel = [1, 2, 3, 4]; settle(); assert.equal(app.bar.a.n, 4, "turned round, it hears again"); c.frames(80); assert.equal(app.bar.a.text, "4");
    app.sel = []; settle(); c.frames(90); app.sel = [1, 2]; settle(); c.frames(80); assert.equal(app.bar.a.text, "2");
  } finally { app.discard(); c.done(); }
});


// A group sets a formula aside for its run and gives the attribute back to it at the end. A formula the
// view's CLASS writes gave way to a spring's first step for good (as to an assignment), so nothing was
// given back: a photo flown in from its tile stayed where it landed when its viewer paged on.
await test("a spring in a group gives an attribute back to the formula its class wrote, as to one written where the view is used", async () => {
  const c = drivenClock();
  const app = await running(`class Placed extends View [ x = { 10 + app.at * 100 }, y = 5, width = { 50 + app.at * 10 }, height = 20 ]
App [ width = 600, height = 400, at: number = 0, open: boolean = false,
    byClass: Placed [ visible = { app.open }, go: AnimatorGroup [ process = simultaneous,
            Spring [ attribute = x, from = 300, to = 10, duration = 200 ], Spring [ attribute = width, from = 5, to = 50, duration = 200 ] ],
        enterAnimation = [go] ],
    byContent: View [ visible = { app.open }, y = 100, height = 20, part: View [ width = { 80 + app.at * 10 }, height = 20 ],
        go3: AnimatorGroup [ process = simultaneous, Spring [ attribute = width, from = 5, to = 80, duration = 200 ] ], enterAnimation = [go3] ],
    byUse: View [ visible = { app.open }, x = { 10 + app.at * 100 }, width = 50, height = 20,
        go2: AnimatorGroup [ process = simultaneous, Spring [ attribute = x, from = 300, to = 10, duration = 200 ] ], enterAnimation = [go2] ]
    ]`);
  app.open = true; settle(); c.frames(3); assert.ok(app.byClass.x > 20 && app.byUse.x > 20, "on their way: " + app.byClass.x);
  c.frames(90); assert.deepEqual([app.byClass.x, app.byClass.width, app.byUse.x, app.byContent.width], [10, 50, 10, 80], "there");
  app.at = 1; settle(); assert.deepEqual([app.byClass.x, app.byClass.width, app.byUse.x, app.byContent.width], [110, 60, 110, 90], "and following again");
});

await test("a group stopped midway, or stopped and started again, gives its attributes back; one the program assigns meanwhile is the program's, with no formula to come back", async () => {
  const c = drivenClock();
  const SRC = `class Placed extends View [ x = { 10 + app.at * 100 }, width = { 50 + app.at * 10 }, height = 20 ]
App [ width = 600, height = 400, at: number = 0, p: Placed [ go: AnimatorGroup [ process = simultaneous,
    Spring [ attribute = x, from = 300, to = 10, duration = 300 ], Spring [ attribute = width, from = 5, to = 50, duration = 300 ] ] ] ]`;
  const at = (a) => [a.p.x, a.p.width];
  let a = await running(SRC); a.p.go.start(); settle(); c.frames(5); a.p.go.stop(); settle(); c.frames(1); assert.deepEqual(at(a), [10, 50], "stopped: where its formulas say"); a.at = 1; settle(); assert.deepEqual(at(a), [110, 60]);
  a = await running(SRC); a.p.go.start(); settle(); c.frames(5); a.p.go.stop(); a.p.go.start(); settle(); c.frames(3); assert.ok(a.p.x > 20, "running again"); c.frames(90); a.at = 1; settle(); assert.deepEqual(at(a), [110, 60]);
  a = await running(SRC); a.p.go.start(); settle(); c.frames(5); a.p.x = 200; settle(); c.frames(90); a.at = 1; settle(); assert.deepEqual(at(a), [10, 60], "x assigned: the run ends where it goes, and no formula moves it after; width follows");
});

summarize("motion");
