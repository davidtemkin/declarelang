// test/mac-shell.test.mjs — the Mac host's SHELL: several windows at once,
// closing them, and the host surviving that.
//
// Deliberately fast. The gates are long and this is not one of them: ONE launch
// (~6s, the only real cost), then every assertion over the control channel, and
// no program heavier than a probe. It exists because three of these behaviors
// cannot fail visibly in a screenshot — they fail as a crash, a hang, or a
// window that does not go away.
//
// It never takes the foreground: a window closes through the control channel's
// `closewindow` — `performClose`, the path ⌘W takes — so the suite runs while
// someone uses the machine. (The key equivalents themselves are not pinned:
// menu wiring is hard to break unnoticed.)
//
// THE REGRESSION THIS PINS: an NSWindow created in code is released when it
// closes, which under ARC is one release too many. With a single never-closed
// window it was invisible; the first working ⌘W segfaulted the app inside
// `-[_NSWindowTransformAnimation dealloc]`, a frame that names nothing. So the
// test closes windows and then keeps talking to the host — a corpse cannot
// answer `ping`.

import assert from "node:assert/strict";
import { CTL_IN, CTL_OUT, APP_NAME } from "../mac-host/app.mjs";
import http from "node:http";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, writeFileSync, readFileSync, unlinkSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { hostBinary, NO_HOST, stopStrayHosts } from "../mac-host/app.mjs";
import { channel, openLane } from "../mac-host/channel.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// THE INSTALLED APP, not a bare binary reading the tree — see mac-host/app.mjs.
const BIN = hostBinary();
const IN = CTL_IN, OUT = CTL_OUT;
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

if (process.platform !== "darwin" || BIN === null) {
  console.log("mac-shell: " + NO_HOST + " — skipped");
  process.exit(0);
}

// A stray host listening on this control pipe would answer for the one under
// test: stopped by PID, and only if it is one (app.mjs stopStrayHosts).
stopStrayHosts(IN);
await sleep(1);

const server = createDeclareServer({
  mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }],
  mode: "distro",
});
const httpServer = http.createServer(server.handler).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${httpServer.address().port}`;
const PROBE = `${B}/test/probe/arc.declare`;

const host = spawn(BIN, [], {
  detached: true, stdio: "ignore",
  env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_URL: PROBE },
});

async function ctl(cmd, tries = 150) {
  if (existsSync(OUT)) unlinkSync(OUT);
  writeFileSync(IN, cmd + "\n");
  for (let i = 0; i < tries; i++) {
    await sleep(0.02);
    if (existsSync(OUT)) return readFileSync(OUT, "utf8").trim();
  }
  return null;
}

/** Wait for the host to come up rather than sleeping a guessed amount. */
async function ready() {
  for (let i = 0; i < 100; i++) {
    if ((await ctl("ping", 10)) === "ok") return true;
    await sleep(0.1);
  }
  return false;
}

const alive = () => { try { process.kill(host.pid, 0); return true; } catch { return false; } };
/// Close the front window and wait for the count to settle (polled, not slept).
async function closeFrontWindow(expected) {
  assert.match(await ctl("closewindow"), /^ok/);
  for (let i = 0; i < 40 && (await countWindows()) !== expected; i++) await sleep(0.1);
}
const countWindows = async () => {
  const out = await ctl("windows");
  return out === "(none)" || out === null ? 0 : out.split("\n").length;
};

try {
  await test("the host comes up with one window", async () => {
    assert.equal(await ready(), true, "host never answered ping");
    // the title bar says who is driving the host (Automation.swift)
    assert.match(await ctl("attach mac-shell"), /^ok/);
    assert.equal(await countWindows(), 1);
  });

  // THE REGRESSION THIS PINS: bundle.sh signed the app with a path that did not
  // exist, codesign failed into a suppressed error, and the fallback signed
  // WITHOUT com.apple.security.cs.allow-jit. Every app built the documented way
  // ran an interpreter-only JavaScriptCore — 44x slower — for weeks, and nothing
  // said so: an mmap(MAP_JIT) probe reports success either way.
  //
  // Two halves, because they can fail independently:
  //   • the ENGINE, measured. `ctl jit` times a Math.imul loop, which separates
  //     the two populations by ~90x. This covers the bare binary the suite runs.
  //   • the SIGNATURE of any bundled app on this machine — which is the thing
  //     that actually broke, and which the bare binary cannot tell us about (it
  //     is not hardened-runtime signed, so it JITs regardless).
  await test("JavaScriptCore is compiling, not interpreting", async () => {
    const line = await ctl("jit");
    assert.match(line ?? "", /^JIT: compiling/, `the engine is not compiling — ${line}`);
  });

  // THE REGRESSION THIS PINS: the prelude declared structuredClone for every
  // host, and the Mac's environment (browser/mac-env.js) did not install it, so
  // a program that called it ran in the browser and stopped half-booted here —
  // Stargate's power-on, 2026-10-12. Every value the prelude promises must be
  // on the host.
  await test("every host function the prelude promises is here", async () => {
    const { HOST_VALUE_GLOBALS } = await import("../compiler/dist/scaffold.js");
    const names = [...HOST_VALUE_GLOBALS];
    const out = await ctl(`eval JSON.stringify(${JSON.stringify(names)}.filter((n) => typeof globalThis[n] === "undefined"))`);
    assert.deepEqual(JSON.parse(out ?? "null"), [], "missing on the Mac host — install them in browser/mac-env.js");
  });

  await test("a bundled app carries the JIT entitlement", async () => {
    const apps = [`/Applications/${APP_NAME}.app`, `${process.env.HOME}/Applications/${APP_NAME}.app`,
                  path.join(ROOT, `mac-host/${APP_NAME}.app`)].filter((p) => existsSync(p));
    if (apps.length === 0) { console.log("    (no bundled app on this machine — skipped)"); return; }
    for (const app of apps) {
      let ents = "";
      try {
        ents = execFileSync("/usr/bin/codesign", ["-d", "--entitlements", "-", app],
                            { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) { ents = String(e.stdout ?? "") + String(e.stderr ?? ""); }
      assert.match(ents, /com\.apple\.security\.cs\.allow-jit/,
                   `${app} is signed without the JIT entitlement — rebuild with mac-host/bundle.sh`);
    }
  });

  await test("a second program opens in its own window", async () => {
    assert.match(await ctl(`newwindow ${PROBE}`), /^ok windows=2/);
    assert.equal(await countWindows(), 2);
    // One window is front, and the control channel addresses it.
    const list = await ctl("windows");
    assert.equal(list.split("\n").filter((l) => l.startsWith("*")).length, 1, "exactly one front window");
  });

  await test("closing the front window leaves the other", async () => {
    await closeFrontWindow(1);
    assert.equal(await countWindows(), 1);
  });

  await test("closing a window does not take the app with it", async () => {
    // The over-release crash lands on a LATER Core Animation commit, not on the
    // close, so proving survival means asking again after the app has drawn.
    await sleep(0.7);
    assert.equal(alive(), true, "host died after a window closed");
    assert.equal(await ctl("ping"), "ok", "host stopped answering after a close");
  });

  await test("the last window can close and leave the app running", async () => {
    await closeFrontWindow(0);
    assert.equal(await countWindows(), 0);
    assert.equal(alive(), true, "closing the last window quit the app");
    assert.equal(await ctl("ping"), "ok");
    // Window-less, the host still answers what it can and refuses the rest
    // plainly rather than trapping.
    assert.equal(await ctl("geom"), "no window");
  });

  await test("a window still opens after the last one closed", async () => {
    assert.match(await ctl(`newwindow ${PROBE}`), /^ok windows=1/);
    assert.equal(await countWindows(), 1);
  });

  // A drawing whose arithmetic went NaN reached Core Animation as a NaN layer
  // position, which throws — the whole app went down with it.
  await test("a drawing with NaN coordinates does not take the app down", async () => {
    assert.match(await ctl(`newwindow ${B}/test/probe/nan-draw.declare`), /^ok windows=2/);
    await ctl("waitload 20", 1100);
    for (let i = 0; i < 10; i++) await sleep(0.1);
    assert.equal(alive(), true, "the host process exited");
    assert.equal(await ctl("ping"), "ok");
  });

  // LANES: a window with a channel of its own (Control.swift). Two at once, each
  // answering about its own program, its own session and its own close — what
  // lets a rig measure several programs side by side without crossing replies.
  await test("a focus ring first shown in a pane is that pane's: it scrolls with it, under what ignores the scroll there", async () => {
    await ctl(`newwindow ${B}/test/probe/ring-in-pane.declare`);
    await ctl("waitload 20", 1200);
    for (let i = 0; i < 40 && (await ctl("eval typeof __app?.pane?.page?.q")) !== "object"; i++) await sleep(0.1);
    // the surfaces just wider than the button in focus, in the pane and in the page
    const ring = () => ctl(`eval ((a) => { const q = a.pane.page.q, P = a.pane.$surface; let R = P; while (R.parent) R = R.parent; const near = (s) => s.children.filter((c) => c.width > q.width && c.width - q.width < 14 && Math.abs(c.height - q.height) < 14).map((c) => (c.onTop ? "on top" : "plain")); return JSON.stringify([a.focusedView?.label, near(P), near(R)]); })(__app)`);
    await ctl("key Tab shift");
    await sleep(0.6);
    assert.equal(await ring(), JSON.stringify(["Scrolls under", ["plain"], []]));
    await ctl("closewindow");
  });

  await test("a link to a web page, mail, a call or a message goes to the system and the program stays; one to a program opens it", async () => {
    await ctl(`newwindow ${PROBE}`);
    await ctl("waitload 20", 1200);
    const follow = async (js) => { await ctl(`eval (${js}, __declareSettle(), 1)`); await sleep(0.5); return ctl("opened"); };
    const front = async () => (await ctl("windows")).split("\n").find((l) => l.startsWith("*")) ?? "";
    for (const to of ["https://example.com/a/page?x=1#there", "mailto:someone@example.com", "tel:+15550100", "sms:+15550100"]) {
      assert.equal(await follow(`__app.openURL(${JSON.stringify(to)})`), to);
      assert.match(await front(), /arc\.declare/, `${to}: the program is still there`);
    }
    const count = await countWindows();
    assert.equal(await follow(`__app.openWindow("https://example.com/other")`), "https://example.com/other");
    assert.equal(await countWindows(), count, "and no window of ours opens for it");
    await follow(`__app.openURL("blur.declare")`);
    for (let i = 0; i < 40 && !/blur\.declare/.test(await front()); i++) await sleep(0.1);
    assert.match(await front(), /blur\.declare/, "a program's address, beside this one: opened here");
    assert.equal(await ctl("opened"), "https://example.com/other", "not handed over");
    await ctl("waitload 20", 1200);
    await ctl("closewindow");
  });

  await test("a window's first program leaves a page nobody has opened unbuilt, and builds it when it is shown", async () => {
    // the FIRST program of a window: a later one finds the renderer the first left, and waited anyway
    await ctl(`newwindow ${B}/test/probe/waits.declare`);
    await ctl("waitload 20", 1200);
    for (let i = 0; i < 40 && (await ctl("eval typeof __app?.first")) !== "object"; i++) await sleep(0.1);
    assert.equal(await ctl("eval __app.later.childViews.length"), "0", "not opened: nothing in it is made");
    await ctl("eval (__app.open = true, __declareSettle(), 1)");
    assert.equal(await ctl("eval __app.later.childViews.map((v) => v.text).join()"), "one,two", "opened: built");
    await ctl("closewindow");
  });

  await test("raise() paints a scrolling view over one that ignores the scroll, on the page and in a pane", async () => {
    assert.match(await ctl(`newwindow ${B}/test/probe/raise-pinned.declare`), /^(ok|opened)/);
    await ctl("waitload 20", 1200);
    for (let i = 0; i < 40 && (await ctl("eval typeof __app?.pane?.under")) !== "object"; i++) await sleep(0.1);
    // the 40-tall views' layers at the bar, front to back; the first is what shows
    const front = async (does) => {
      await ctl(`eval ((a) => { ${does} })(__app), __declareSettle(), 1`);
      await sleep(0.3);
      const at = async (x) => /^#(\d+) .*\{\d+, 40\}\} hidden=false clippedOut=false/m.exec(await ctl(`who ${x} 20`))?.[1];
      return [await at(20), await at(320)];
    };
    const bars = await front(""), raised = await front("a.under.raise(); a.pane.under.raise()");
    assert.ok([...bars, ...raised].every(Boolean), JSON.stringify([bars, raised]));
    assert.ok(raised[0] !== bars[0] && raised[1] !== bars[1], `another in front of each bar: ${bars} then ${raised}`);
    assert.deepEqual(await front("a.scrollTo(100); a.pane.scrollTo(100); a.under.y = 100; a.pane.under.y = 100"), raised, "and scrolled");
    assert.deepEqual(await front("a.under.raise(a.bar); a.pane.under.raise(a.pane.bar)"), bars, "raised to just beneath it");
    await ctl("closewindow");
  });

  await test("two lanes run two programs, each driven through its own channel", async () => {
    const main = channel();
    const [a, b] = await Promise.all([
      openLane(`shell${process.pid}a`, `${B}/test/probe/arc.declare`, main),
      openLane(`shell${process.pid}b`, `${B}/test/probe/blur.declare`, main),
    ]);
    assert.equal(await a.send("waitload 20", 25000), "ok");
    assert.equal(await b.send("waitload 20", 25000), "ok");
    const rows = (await ctl("windows")).split("\n");
    const row = (lane) => rows.find((r) => r.includes(`#${lane.window} `)) ?? "";
    assert.match(row(a), new RegExp(`arc\\.declare lane=${a.name}$`), `lane a runs its own program: ${row(a)}`);
    assert.match(row(b), new RegExp(`blur\\.declare lane=${b.name}$`), `lane b runs its own program: ${row(b)}`);
    assert.match(await a.send("geom"), /^content \d+x\d+ layers=\d+/, "a lane answers program verbs");
    assert.match(await a.send("attach lane-a"), /name=lane-a/);
    assert.match(await b.send("automation"), /^none|name=-/, "a's session is not b's");
    assert.match(await a.send("newwindow"), /^error/, "a lane drives only its own window");
    const before = await countWindows();
    assert.match(await a.send("closewindow"), /^ok/);
    assert.match(await b.send("closewindow"), /^ok/);
    for (let i = 0; i < 40 && (await countWindows()) !== before - 2; i++) await sleep(0.1);
    assert.equal(await countWindows(), before - 2, "closing a lane's window closes only that window");
    assert.equal(await ctl("ping"), "ok");
  });

} finally {
  if (alive()) { try { process.kill(host.pid, "SIGKILL"); } catch { /* gone */ } }
  httpServer.close();
}

summarize("mac-shell");
