// test/mac-history.test.mjs — app.location and app.history on the Mac host: the
// program's own moves are follows, the window's trail walks them back and forward,
// and the program's own Back and Forward (app.history) move that trail, within the
// program. The browser's counterpart is history.test.mjs's "how the user got here".
//
// Like mac-shell, it never takes the foreground: everything goes through the
// control channel (`eval`).

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { CTL_IN, CTL_OUT, hostBinary, NO_HOST, stopStrayHosts } from "../mac-host/app.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = hostBinary();
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

if (process.platform !== "darwin" || BIN === null) {
  console.log("mac-history: " + NO_HOST + " — skipped");
  process.exit(0);
}

stopStrayHosts(CTL_IN);
await sleep(1);

const server = createDeclareServer({
  mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }],
  mode: "distro",
});
const httpServer = http.createServer(server.handler).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const PROBE = `http://127.0.0.1:${httpServer.address().port}/test/probe/waypoint.declare`;

const host = spawn(BIN, [], { detached: true, stdio: "ignore", env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_URL: PROBE } });

async function ctl(cmd, tries = 150) {
  if (existsSync(CTL_OUT)) unlinkSync(CTL_OUT);
  writeFileSync(CTL_IN, cmd + "\n");
  for (let i = 0; i < tries; i++) {
    await sleep(0.02);
    if (existsSync(CTL_OUT)) return readFileSync(CTL_OUT, "utf8").trim();
  }
  return null;
}
const evaluate = async (js) => ctl(`eval ${js}`);
const facts = async () => JSON.parse(await evaluate(
  `JSON.stringify({ by: __app.location.reachedBy, back: __app.history.canGoBack, fwd: __app.history.canGoForward, loc: __app.location.address })`) ?? "null");
/** A move, then the settle, the trail's answer and the program's — polled until it agrees. */
async function until(want) {
  let last = null;
  for (let i = 0; i < 60; i++) {
    last = await facts();
    if (last !== null && Object.entries(want).every(([k, v]) => last[k] === v)) return last;
    await sleep(0.05);
  }
  return last;
}

try {
  await test("the host comes up on the probe", async () => {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { up = (await ctl("ping", 10)) === "ok"; if (!up) await sleep(0.1); }
    assert.equal(up, true, "host never answered ping");
    await ctl("attach mac-history");
    for (let i = 0; i < 100 && (await evaluate("typeof __app")) !== "object"; i++) await sleep(0.1);
  });

  await test("how the user got here, and the program's own Back and Forward, move the window's trail", async () => {
    assert.deepEqual(await until({ by: "address" }), { by: "address", back: false, fwd: false, loc: "" }, "opened: by its address, nowhere to go");
    await evaluate(`(__app.location.address = "one", "ok")`);
    await until({ loc: "one" });
    await evaluate(`(__app.followLink("#two"), "ok")`);
    assert.deepEqual(await until({ loc: "two", back: true }), { by: "follow", back: true, fwd: false, loc: "two" }, "the program's own moves are follows");
    await evaluate(`(__app.history.back(), "ok")`);
    assert.deepEqual(await until({ loc: "one", fwd: true }), { by: "back", back: true, fwd: true, loc: "one" }, "app.history.back() walks the window's trail");
    await evaluate(`(__app.history.forward(), "ok")`);
    assert.deepEqual(await until({ loc: "two", fwd: false }), { by: "forward", back: true, fwd: false, loc: "two" });
    await evaluate(`(__app.history.back(), "ok")`);
    await until({ loc: "one" });
    await evaluate(`(__app.history.back(), "ok")`);
    assert.deepEqual(await until({ loc: "", back: false }), { by: "back", back: false, fwd: true, loc: "" }, "the program's first entry: no Back of its own");
    await evaluate(`(__app.history.back(), "ok")`);
    await sleep(0.3);
    assert.equal((await facts()).loc, "", "and back() goes no further than the program's own entries");
  });

  // LAST: it leaves the probe. A program that another has replaced in the window is let go: whatever
  // stayed wired to the window would hold it, whole, for the window's life (60 opened, 60 kept).
  await test("a program another has replaced leaves nothing of its own on the window", async () => {
    // (its environment's: the input router's listeners take themselves off at their next event)
    const wired = () => evaluate("String((window._l.get('resize')?.size ?? 0) + (window._l.get('pointerout')?.size ?? 0) + (document._l?.get('visibilitychange')?.size ?? 0))");
    const again = async () => {
      await evaluate(`(globalThis.__was = __app, __declareBoot(__declareMain ?? __declareBase), "ok")`);
      for (let i = 0; i < 100 && (await evaluate("String(__app !== __was)")) !== "true"; i++) await sleep(0.1);
      await ctl("waitload 20", 1200);
      await sleep(0.3);
    };
    await again();
    const once = Number(await wired());
    assert.ok(once >= 2, `it is wired: ${once}`);
    await again(); await again();
    assert.equal(Number(await wired()), once, "as many after three programs as after one");
  });

  // (a finished web build opened so: test/anchor-arrival.test.mjs)
  await test("opened at an anchor in a page not built yet, that page shows, there", async () => {
    await ctl(`newwindow ${new URL("anchor-arrival.declare#near", PROBE).href}`);
    await ctl("waitload 20", 1200);
    let at = null;
    for (let i = 0; i < 100; i++) { at = await evaluate("JSON.stringify([__app.location.address, Math.round(__app.scrollY)])"); if (at === '["far@near",1200]') break; await sleep(0.1); }
    assert.equal(at, '["far@near",1200]');
  });
} finally {
  try { process.kill(host.pid, 0); process.kill(host.pid, "SIGKILL"); } catch { /* gone */ }
  httpServer.close();
}

summarize("mac-history");
