// RuntimeMetrics (guide chapter 5, "Measuring a running program"; memory.md):
// the report a program reads about itself, its checkpoints and growth, the
// member's fact and alerts — and the owners under it: every program built after
// the page's first is its own owner, and what a discarded one still holds is swept.
import assert from "node:assert/strict";
import { compile, settleHeadless } from "../compiler/dist/compile-node.js";
import { settle, Constraint } from "../runtime/dist/reactive.js";
import { setTimeHost } from "../runtime/dist/wallclock.js";
import { sweepProgram, programs, holdingsOf, ownerOfRoot } from "../runtime/dist/owners.js";
import { View } from "../runtime/dist/view.js";

// every view in a program's tree now, counted by hand: what the report's memory.views should say
function liveViews() {
  let n = 0;
  const visit = (v) => { if (v instanceof View) n++; for (const c of v.children) visit(c); };
  for (const p of programs()) visit(p.root);
  return n;
}
import { test, summarize } from "./harness.mjs";

async function build(src) {
  const r = await compile(src);
  assert.deepEqual((r.errors ?? []).map((e) => e.message), [], "compiles");
  return settleHeadless(r.program);
}
async function errorsOf(src) {
  const r = await compile(src);
  return (r.errors ?? []).map((e) => e.message);
}

/** A hand-driven clock: timers queue; `advance(ms)` runs what falls due. */
const clock = (() => {
  const h = {
    t: 1_000_000, timers: [],
    now: () => h.t,
    setTimeout: (fn, ms) => { const id = { fn, at: h.t + ms }; h.timers.push(id); return id; },
    clearTimeout: (id) => { h.timers = h.timers.filter((x) => x !== id); },
    advance: (ms) => {
      const end = h.t + ms;
      for (;;) {
        h.timers.sort((a, b) => a.at - b.at);
        const next = h.timers[0];
        if (next === undefined || next.at > end) break;
        h.timers.shift(); h.t = next.at; next.fn();
      }
      h.t = end;
    },
  };
  return h;
})();
setTimeHost(clock);

// The page's own program: owner 0. Rows of a list are views; `grow` adds one and
// marks the state the program returns to.
const app = await build(`
class Row extends View [ height = 10, width = 50 ]
App [ width = 200, height = 400,
  d: Dataset { { "items": [ { "n": 0 } ] } },
  alerts: number = 0,
  lastAlert: string = "",
  shown: string = { "" + app.metrics.report.memory.views },
  metrics: RuntimeMetrics [ tick = 1000, onAlert(a: RuntimeAlert) { app.alerts = app.alerts + 1; app.lastAlert = a.message } ],
  list: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ],
    Row [ datapath = :items[] ] ],
  grow() {
    const n = d.value.items.length;
    d.insert(["items"], n, { n });
    RuntimeMetrics.checkpoint("list");
  },
  same() { RuntimeMetrics.checkpoint("list") },
  report(): RuntimeReport { return RuntimeMetrics.report() } ]`);
settle();

await test("the page's first program is owner 0, and everything in its tree is its own", () => {
  assert.equal(ownerOfRoot(app), 0);
  assert.equal(ownerOfRoot(app.list.$root), 0);
  assert.equal(programs()[0].root, app);
});

await test("a report: memory in bytes, views by class with their source, the runtime's own counters", () => {
  const r = app.report();
  const m = r.memory;
  assert.ok(m.used > 0 && m.peak >= m.used && m.reserved >= m.peak, JSON.stringify(m));
  assert.equal(m.views, liveViews());
  assert.equal(m.outOfTree, 0, "every live view is in a tree");
  assert.deepEqual(m.programs, []);
  assert.ok(m.byClass.some((c) => c.className === "Row" && c.views === 1 && /\d+:\d+$/.test(c.source)), JSON.stringify(m.byClass));
  assert.equal(m.byClass.reduce((a, c) => a + c.views, 0), m.views, "the walk reached every live view");
  assert.deepEqual(r.growth, []);
  assert.ok(r.at >= 0);
  const t = r.internals.tables;
  for (const k of ["cells", "rules", "edges", "views", "code", "consts"]) {
    assert.ok(t[k].live <= t[k].highWater && t[k].highWater <= t[k].capacity, `${k}: ${JSON.stringify(t[k])}`);
  }
  assert.ok(/change/.test(r.internals.note), "internals says it is unpromised");
});

await test("the member's report: idle until read, then refreshed every tick", () => {
  assert.ok(Number(app.shown) > 0, "the fact stands from the first settle");
  clock.advance(1000); settle();
  const before = Number(app.shown);
  assert.equal(before, liveViews(), "a tracked read armed the tick, which caught up");
  app.grow(); settle();             // a row more (the first return to "list"); the fact waits for its tick
  assert.equal(Number(app.shown), before);
  clock.advance(1000); settle();
  assert.equal(Number(app.shown), before + 1, "refreshed at the tick");
  assert.equal(app.metrics.report.memory.views, liveViews(), "an untracked read reports now");
});

await test("growth: a class larger on three returns in a row, named, alerted once", () => {
  app.grow(); settle();
  app.grow(); settle();
  assert.equal(app.alerts, 0, "two returns that grew are not yet growth");
  app.grow(); settle();
  assert.equal(app.alerts, 1, `onAlert fires on the third: ${app.lastAlert} / ${JSON.stringify(app.report().growth)}`);
  assert.match(app.lastAlert, /^on each of the last 3 returns to "list": views: Row \(\d+:\d+\) \+1, records \+1$/);
  const g = app.report().growth.filter((e) => e.what.startsWith("views"));
  assert.equal(g.length, 1, JSON.stringify(g));
  assert.ok(app.report().growth.some((e) => e.what === "records" && e.perVisit === 1), "the records grew too");
  assert.equal(g[0].checkpoint, "list");
  assert.match(g[0].what, /^views: Row/);
  assert.equal(g[0].perVisit, 1, JSON.stringify(g));
  assert.equal(g[0].visits, 3, JSON.stringify(g));
  app.grow(); settle();
  assert.equal(app.alerts, 1, "alerted once");
  assert.equal(app.report().growth[0].visits, 4, "and kept up to date");
  app.same(); settle();             // a return that grew nothing ends the run
  app.grow(); settle();
  assert.equal(app.alerts, 1, `${app.lastAlert} / ${JSON.stringify(app.report().growth)}`);
});

await test("a view live but in no tree is counted", () => {
  const before = app.report().memory.outOfTree;
  const lost = [];
  for (let i = 0; i < 3; i++) {
    const v = app.list.children[0];
    lost.push(v);
    app.list.$removeChild(v);       // removed, never torn down: a leak
  }
  assert.equal(app.report().memory.outOfTree, before + 3);
  assert.match(app.report().memory.outOfTreeClasses.join(" | "), /Row \(\d+:\d+\) ×3/, "named by class, counted");
  for (const v of lost) v.$teardown();
  assert.equal(app.report().memory.outOfTree, before);
});

// A second program: its own owner. What its teardown frees, it frees; the sweep
// finds nothing, unless something was left behind.
const guest = await build(`App [ width = 100, height = 100, n: number = 1,
  Text [ text = { "" + app.n } ], View [ width = { app.n * 10 } ] ]`);
settle();

await test("a program built after the page's has its own owner, and the page's report lists it", () => {
  const owner = ownerOfRoot(guest);
  assert.notEqual(owner, 0);
  assert.ok(programs().some((p) => p.owner === owner && p.root === guest));
  const h = holdingsOf(owner);
  assert.ok(h.views >= 3 && h.rules >= 1 && h.cells > 0, JSON.stringify(h));
  const m = app.report().memory;
  assert.equal(m.programs.length, 1);
  assert.ok(m.programs[0].views === h.views && m.programs[0].bytes > 0, JSON.stringify(m.programs));
  assert.equal(m.views, liveViews(), "the page's count is every view live, what it hosts included");
  assert.ok(m.views >= h.views + 3);
});

await test("after a discard nothing is attributed to the program; a leaked rule of its own is swept", () => {
  const owner = ownerOfRoot(guest);
  // a rule one of its views holds, never disposed: the sweep ends it
  const leaked = new Constraint("leaked", () => guest.n, () => {}); leaked.owner = guest.children[0]; leaked.run();
  // a rule a shared service made while the program ran: the page's, left alone
  const service = new Constraint("service", () => guest.n, () => {}); service.run();
  guest.discard();
  const left = sweepProgram(guest);
  assert.deepEqual(left, { views: 0, rules: 1 }, "only the deliberate leak was left");
  assert.equal(leaked.id, -1, "and it was ended");
  assert.ok(service.id >= 0, "a rule with no node of the program's is not the sweep's");
  service.dispose();
  assert.deepEqual(holdingsOf(owner), { views: 0, cells: 0, rules: 0 });
  assert.ok(!programs().some((p) => p.owner === owner));
});

await test("RuntimeMetrics is checked: its report is read-only, its alert typed, its statics known", async () => {
  const errs = await errorsOf(`App [ m: RuntimeMetrics [ ], go() { m.report = null } ]`);
  assert.ok(errs.some((e) => /report/.test(e)), errs.join("\n"));
  assert.ok((await errorsOf(`App [ go() { const r = RuntimeMetrics.report(); console.log(r.memory.usd) } ]`)).some((e) => /usd/.test(e)), "a misspelled field is caught");
  assert.deepEqual(await errorsOf(`App [ m: RuntimeMetrics [ onAlert(a: RuntimeAlert) { console.log(a.kind, a.message, a.value) } ] ]`), []);
  assert.deepEqual(await errorsOf(`App [ go() { const r = RuntimeMetrics.report(); console.log(r.memory.used, r.growth.length, r.internals); RuntimeMetrics.checkpoint("x") } ]`), []);
});

summarize("runtime-metrics");
