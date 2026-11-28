// RuntimeMetrics' areas past memory (guide chapter 5): data, text, failures and
// the network, counted where they happen and reported by area.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compile, settleHeadless } from "../compiler/dist/compile-node.js";
import { settle } from "../runtime/dist/reactive.js";
import { provideTransport } from "../runtime/dist/data.js";
import { test, summarize } from "./harness.mjs";

async function build(src) {
  const r = await compile(src);
  assert.deepEqual((r.errors ?? []).map((e) => e.message), [], "compiles");
  return settleHeadless(r.program);
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// a request answered with 2,048 bytes, as the server says
provideTransport(async () => ({ ok: true, status: 200, headers: new Map([["content-length", "2048"]]),
  json: async () => ({ rows: [{ k: "a" }, { k: "b" }] }), text: async () => JSON.stringify({ rows: [{ k: "a" }, { k: "b" }] }) }));

const app = await build(`
App [ width = 300, height = 300,
  alerts: string = "",
  metrics: RuntimeMetrics [ onAlert(a: RuntimeAlert) { app.alerts = app.alerts + a.kind + ":" + a.message + "\\n" } ],
  d: Dataset { { "items": [ { "n": 1 }, { "n": 2 }, { "n": 3 } ], "tags": [ "x", "y" ] } },
  src: DataSource [ url = "data.json" ],
  list: View [ width = 300, height = 100, scrolls = y, datapath = { app.d.value },
    View [ datapath = :items[], virtualize = true, width = 300, height = 30, Text [ text = { "row " + :n } ] ] ],
  bad: View [ onInit() { throw new Error("broken on purpose") } ],
  ghost: View [ visible = false, View [ ], Text [ text = "unseen" ] ],
  report(): RuntimeReport { return RuntimeMetrics.report() } ]`);
settle();
app.src.fetch(); for (let i = 0; i < 5; i++) await tick(); settle();

await test("data: datasets, their records, sources, and virtualized rows", () => {
  const d = app.report().data;
  assert.equal(d.datasets, 2, "the dataset and the source");
  assert.equal(d.records, 3 + 2 + 2, "items and tags in one, rows in the other");
  assert.deepEqual(d.sources, { count: 1, loading: 0, failed: 0 });
  assert.equal(d.virtualized.lists, 1);
  assert.ok(d.virtualized.rows >= 1 && d.virtualized.rows <= 3, JSON.stringify(d.virtualized));
});

await test("the network: requests answered, with the bytes the server said and the time", () => {
  const n = app.report().data.network;
  assert.ok(n.requests >= 1 && n.bytes >= 2048 && n.ms >= 0 && n.failures === 0, JSON.stringify(n));
});

await test("text: measurements made and the time they took, beside the memo's hits", () => {
  const t = app.report().text;
  assert.ok(t.measures + t.measureHits > 0, JSON.stringify(t));
  assert.ok(t.measureMs >= 0);
});

await test("failures: a handler that threw is counted, named, and alerted", () => {
  const f = app.report().failures;
  assert.equal(f.handlers, 1, JSON.stringify(f));
  assert.equal(f.total, f.rules + f.handlers + f.fetches);
  assert.equal(f.last.kind, "handler");
  assert.match(f.last.where, /onInit on app\.bad/);
  assert.equal(f.last.message, "broken on purpose");
});

await test("frames: motion frames counted, a long gap named and alerted once a run, a pause between runs no gap", async () => {
  // the real browser scheduler over a hand-cranked requestAnimationFrame: frames
  // a harness drives are not counted, so this exercises the production path
  const { Clock } = await import("../runtime/dist/animate.js");
  const { frames } = await import("../runtime/dist/metric-sources.js");
  let pending = null;
  globalThis.requestAnimationFrame = (cb) => { pending = cb; return 1; };
  globalThis.cancelAnimationFrame = () => { pending = null; };
  const clock = new Clock();
  const runFor = (times) => { let left = times.length; clock.add({ $tick: () => --left > 0 }); for (const t of times) pending?.(t); };
  const before = { ...frames }, alertsBefore = app.alerts;
  runFor([1000, 1016.7, 1033.3, 1113.3, 1130]);    // one 80 ms gap
  runFor([5000, 5016.7]);                           // a run after a pause: its first frame has no gap
  delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame;
  assert.equal(frames.motion - before.motion, 7);
  assert.equal(frames.gaps - before.gaps, 5, "the first frame of each run has no gap");
  assert.equal(frames.long - before.long, 1);
  assert.equal(frames.slow - before.slow, 1, "the 80 ms gap is slow; the 16.7 ms ones are not");
  assert.ok(Math.abs(frames.longest - 80) < 0.01);
  const r = app.report();
  assert.equal(r.frames.long, frames.long);
  assert.ok(r.frames.interval > 16 && r.frames.interval < 40, String(r.frames.interval));
  const alerts = app.alerts.slice(alertsBefore.length);
  assert.match(alerts, /^longFrame:a frame took 80 ms/m);
  assert.equal(alerts.match(/longFrame/g).length, 1);
});

await test("hidden: views held by a hidden view are counted, the hidden view itself is not", () => {
  assert.equal(app.report().memory.hidden, 2);
});

await test("activity and input: animations on the clock, overlays open; no input area without the browser's Event Timing", () => {
  const r = app.report();
  assert.deepEqual(r.activity, { animations: 0, moving: [], overlays: 0 });
  assert.equal(r.input, null, "Node has no Event Timing");
});

await test("environment: the release, the build, the host and kernel; startup has no stages headless", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const r = app.report();
  assert.deepEqual(r.environment, { version: pkg.version, build: "debug", renderer: null, kernel: r.internals.kernel, host: "headless" });
  assert.deepEqual(r.startup, { path: null, compile: null, render: null, firstFrame: null }, "no boot timeline in a headless run");
});

await test("the areas read in a body are checked", async () => {
  const r = await compile(`App [ go() { const r = RuntimeMetrics.report(); console.log(r.graphics.drawings.bytes, r.data.network.ms, r.text.measureMs, r.failures.last?.where, r.media.audio.sounds, r.environment.version, r.startup.firstFrame, r.frames.lastLong?.moving, r.input?.worst?.cause, r.activity.overlays) } ]`);
  assert.deepEqual((r.errors ?? []).map((e) => e.message), []);
});

summarize("runtime-metrics-areas");
