// mac-escape-wait — on the Mac: Escape leaves full screen when the program does nothing with it (App.swift
// `escape`), and a window whose program is slow to come says so (WaitingView.swift). Full screen is stood in
// for (Control.swift `escape`): the real one would take the person's screen.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { hostBinary, NO_HOST, stopStrayHosts, CTL_IN } from "../mac-host/app.mjs";
import { channel } from "../mac-host/channel.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), BIN = hostBinary(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (process.platform !== "darwin" || BIN === null) { console.log("mac-escape-wait: " + NO_HOST + " — skipped"); process.exit(0); }
const LATE = 2500;
const web = http.createServer((q, r) => { const u = q.url.split("?")[0]; if (u === "/slow-one.declare") return void setTimeout(() => r.end('App [ Text [ text = "here" ] ]\n'), LATE); if (u === "/quick.declare") return r.end("App [ ]\n"); if (u === "/slow-bad.declare") return void setTimeout(() => r.end("App [ nonsense = 1 ]\n"), LATE);
  try { r.end(readFileSync(path.join(HERE, "probe", u))); } catch { r.statusCode = 404; r.end(); } });
await new Promise((r) => web.listen(0, "127.0.0.1", r)); const B = `http://127.0.0.1:${web.address().port}/`;
stopStrayHosts(CTL_IN); await sleep(600);
const host = spawn(BIN, [], { detached: true, stdio: "ignore", env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_URL: B + "escape.declare" } }), c = channel();
const ask = async (js) => JSON.parse(await c.send(`eval JSON.stringify(${js})`)), act = async (js) => { await ask(`(${js}, __declareSettle(), 1)`); await sleep(400); };
try {
  let up = false; for (let i = 0; i < 80 && !up; i++) { try { up = (await c.send("ping", 800)) === "ok"; } catch { await sleep(100); } } assert.ok(up); await c.send("waitload 20", 25000);
  await test("Escape nothing uses leaves full screen; a listener hears it and does not keep it; a held key's repeat leaves nothing", async () => {
    assert.equal(await c.send("escape"), "left"); assert.equal(await ask("__app.heard"), 1);
    assert.equal(await c.send("escape repeat"), "stayed");
  });
  await test("a program's own binding for Escape keeps it", async () => {
    await act("__app.bound = true"); assert.equal(await c.send("escape"), "stayed"); assert.equal(await ask("__app.used"), 1); await act("__app.bound = false");
  });
  await test("an open dialog, then an open menu, takes the first Escape; the next one leaves", async () => {
    await act("__app.ask.open('Sure?')"); assert.equal(await ask("__app.ask.visible"), true); assert.equal(await c.send("escape"), "stayed"); await sleep(600); assert.equal(await ask("__app.ask.visible"), false); assert.equal(await c.send("escape"), "left");
    await act("__app.menu.openFor(__app.open)"); assert.equal(await ask("__app.menu.visible"), true); assert.equal(await c.send("escape"), "stayed"); await sleep(600); assert.equal(await ask("__app.menu.visible"), false); assert.equal(await c.send("escape"), "left");
  });
  // (it opened on nothing from 0.7.2 at the latest until 2026-12-26: sized as an island it is not in)
  await test("the Inspector opens over the window, reads the program, and closes", async () => {
    const layers = async () => Number(/layers=(\d+)/.exec(await c.send("geom"))[1]), before = await layers();
    await c.send("chrome inspector"); let on = false; for (let i = 0; i < 60 && !on; i++) { on = (await ask("__declareInspectorOpen()")) === true; await sleep(100); } assert.ok(on, "open"); await sleep(600);
    const more = await layers(); assert.ok(more > before + 60, `it has a program to show: ${before} layers, then ${more}`);
    await c.send("chrome inspector"); await sleep(600); assert.equal(await ask("__declareInspectorOpen()"), false); assert.ok(await layers() < before + 10, "gone");
  });
  await test("a view typed into the Inspector has the parser it needs", async () => { assert.equal(typeof (await ask("typeof __declareCompiler?.parseProgram")), "string"); assert.equal(await ask("typeof __declareCompiler?.parseProgram"), "function"); });
  await test("a quick program's window never says it is waiting", async () => {
    await c.send(`newwindow ${B}quick.declare`); const said = new Set(); for (let i = 0; i < 12; i++) { said.add(await c.send("waiting")); await sleep(60); } assert.deepEqual([...said], ["no"]); await c.send("closewindow");
  });
  await test("a slow one's says so, by name, at the window's own size, and then shows the program", async () => {
    await c.send(`newwindow ${B}slow-one.declare`); await sleep(250); assert.equal(await c.send("waiting"), "no", "not at once"); await sleep(900);
    assert.equal(await c.send("waiting"), "Opening Slow one…"); const size = (await c.send("windows")).split("\n").find((l) => l.startsWith("*")).split(" ")[2];
    await c.send("waitload 20", 25000); await sleep(200); assert.equal(await c.send("waiting"), "no"); assert.equal((await c.send("windows")).split("\n").find((l) => l.startsWith("*")).split(" ")[2], size); assert.equal(await c.send("lasterror"), "-"); await c.send("closewindow");
  });
  await test("a slow one that fails: the error page, in that window", async () => {
    await c.send(`newwindow ${B}slow-bad.declare`); await sleep(1300); const n = (await c.send("windows")).split("\n").length; assert.equal(await c.send("waiting"), "Opening Slow bad…"); await sleep(LATE + 1200);
    assert.equal(await c.send("waiting"), "no"); assert.notEqual(await c.send("lasterror"), "-"); assert.equal((await c.send("windows")).split("\n").length, n);
  });
} finally { try { process.kill(host.pid, "SIGKILL"); } catch { /* gone */ } web.close(); }
summarize("mac-escape-wait");
