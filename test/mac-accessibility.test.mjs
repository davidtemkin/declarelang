// A program as assistive technology is given it on the Mac (docs/system-design/accessibility.md §5.4):
// the runtime's semantic tree as NSAccessibility elements (mac-host Accessibility.swift), and the
// requests that come back. Pins:
//   - the platform's tree is the runtime's: the same nodes, in the same order, by the same names —
//     controls, a long list, a whole document with its table and links;
//   - every request does what the keyboard would: press, step, focus, follow a link, bring into view;
//     what is disabled refuses;
//   - an open dialog is all there is while it is open;
//   - a program in an island is read where the island is, and is let go of when it closes.
// Read inside the host, through the calls a client's questions arrive at (`ax`, Control.swift): from
// another process the platform answers only an unlocked session and a permission this test cannot give.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { CTL_IN, hostBinary, NO_HOST, stopStrayHosts } from "../mac-host/app.mjs";
import { channel } from "../mac-host/channel.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = hostBinary();
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
if (process.platform !== "darwin" || BIN === null) {
  console.log("mac-accessibility: " + NO_HOST + " — skipped");
  process.exit(0);
}
stopStrayHosts(CTL_IN);
await sleep(1);

const server = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const httpServer = http.createServer(server.handler);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const at = (p) => `http://127.0.0.1:${httpServer.address().port}/test/probe/${p}.declare`;
const host = spawn(BIN, [], { detached: true, stdio: "ignore", env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_APPEARANCE: "light", DECLARE_URL: at("accessible") } });

const c = channel();
const ask = async (expr) => { const t = await c.send(`eval JSON.stringify((() => (${expr}))())`, 20000); try { return JSON.parse(t); } catch { return t; } };
/** Ask until it holds, or give what it last was. */
async function until(get, ok, s = 8) {
  let v;
  for (let t = 0; t < s; t += 0.15) { v = await get(); if (ok(v)) return v; await sleep(0.15); }
  return v;
}
const open = async (p) => { await c.send(`eval __declareBoot(${JSON.stringify(at(p))}); 'ok'`); await sleep(0.5); await c.send("waitload 30", 40000); await sleep(0.4); };
const ax = (...a) => c.send(["ax", ...a].join(" "));
/** The platform's tree as [depth, role, name], a text by its words. */
const platform = async () => { const t = await ax("list"); try { return JSON.parse(t); } catch { return []; } };
/** The runtime's own, the same way. */
const RUNTIME = `(() => { const out = []; const go = (n, d) => { out.push([d, n.role, n.name]); n.children.forEach((k) => go(k, d + 1)); }; __declare.semantics("app", true).children.forEach((k) => go(k, 0)); return out; })()`;
const ROLE = { button: "AXButton", switch: "AXCheckBox", slider: "AXSlider", textField: "AXTextField", status: "AXGroup", list: "AXList", listItem: "AXGroup",
  heading: "AXHeading", text: "AXStaticText", link: "AXLink", grid: "AXTable", row: "AXRow", cell: "AXCell", dialog: "AXGroup", group: "AXGroup" };
async function agrees() {
  await ax();
  const mine = (await ask(RUNTIME)).map(([d, r, n]) => [d, ROLE[r] ?? r, n]);
  const theirs = await until(platform, (t) => JSON.stringify(t) === JSON.stringify(mine));
  assert.deepEqual(theirs, mine);
  return theirs;
}

try {
  await test("the host comes up with the probe", async () => {
    const up = await until(() => c.send("ping", 1000).catch(() => null), (v) => v === "ok", 20);
    assert.equal(up, "ok");
    await c.send("waitload 30", 40000);
  });

  await test("the platform's tree is the runtime's: controls, a list longer than what is built, a document and its link", async () => {
    const t = await agrees();
    assert.ok(t.some(([, r, n]) => r === "AXCheckBox" && n === "Wi-Fi") && t.some(([, r, n]) => r === "AXLink" && n === "the guide"), JSON.stringify(t.slice(0, 8)));
    const full = await ax();
    assert.match(full, /AXSlider "Volume" = 40 \{increment,decrement\}/);
    assert.match(full, /AXButton "Locked" disabled \[/, "what is disabled offers nothing");
    assert.match(full, /AXGroup\/AXApplicationStatus "Pressed 0"/);
    for (const m of full.matchAll(/\[(\d+)x(\d+)\]/g)) assert.ok(+m[1] > 0 && +m[2] > 0, "each has a place: " + full);
  });

  await test("requests do what the keyboard would, and the tree follows", async () => {
    assert.equal(await ax("press", "Save"), "asked");
    assert.equal(await until(() => ask(`__declare.find("app").saves`), (v) => v === 1), 1);
    assert.match(await until(() => ax(), (t) => /Pressed 1/.test(t)), /AXApplicationStatus "Pressed 1"/);
    assert.equal(await ax("press", "Locked"), "refused");
    await ax("press", "Wi-Fi");
    assert.equal(await until(() => ask(`__declare.find("app.wifi").checked`), (v) => v === false), false);
    await ax("increment", "Volume"); await ax("increment", "Volume"); await ax("decrement", "Volume");
    assert.equal(await until(() => ask(`__declare.find("app.volume").value`), (v) => v === 50), 50);
    await ax("press", "the guide");
    assert.equal(await until(() => ask(`__declare.find("app").went`), (v) => v !== ""), "https://example.com/guide");
    await ax("focus", "Name");
    assert.equal(await until(() => ask(`__declare.find("app.who").focused`), (v) => v === true), true);
    assert.match(await until(() => ax(), (t) => /"Name".*focused/.test(t)), /AXTextField "Name" = Ada focused/);
  });

  await test("a list brings into view what is asked for, and builds the rows after it", async () => {
    const lastRow = async () => Math.max(...[...(await ax()).matchAll(/"Row (\d+)"/g)].map((m) => +m[1]));
    const before = await lastRow();
    await ax("scroll", `Row ${before}`);
    assert.ok((await until(lastRow, (v) => v > before)) > before, "rows past the last built");
  });

  await test("an open dialog is all there is, its first button has the focus, and closing gives the program back", async () => {
    await ask(`(__declare.find("app.ask").open(), 1)`);
    await until(() => ax(), (s) => /AXDialog "Sure\?"/.test(s) && /focused/.test(s));
    const t = await platform();
    assert.deepEqual(t.map(([, , n]) => n), ["Sure?", "Yes", "No"]);
    await ax("escape", "Sure?");
    assert.ok((await until(platform, (l) => l.some(([, , n]) => n === "Save"))).length > 10);
    assert.equal(await ask(`__declare.find("app").went`), "no", "Escape is the cancelling answer");
  });

  await test("a whole document: headings, lists, a table and the program's views in its lines", async () => {
    await open("rich-document");
    const t = await agrees();
    assert.equal(t.filter(([, r]) => r === "AXTable").length, 2);
  });

  await test("the language a program says it is in is on every element of it, follows a change, and is not said where the program does not", async () => {
    await open("accessible");
    assert.doesNotMatch(await until(() => ax(), (t) => /"Save"/.test(t)), /lang=/, "App's own default is no one's word");
    await ask(`(__declare.find("app").language = "de", __declareSettle(), 1)`);
    const t = await until(() => ax(), (v) => /lang=de/.test(v));
    for (const l of t.split("\n")) assert.match(l, / lang=de /, l);
    await ask(`(__declare.find("app").language = "he-IL", __declareSettle(), 1)`);
    assert.match(await until(() => ax(), (v) => /lang=he-IL/.test(v)), /AXButton "Save".* lang=he-IL /);
    await open("island-open-close");
    await ax();
    await ask(`(__declare.find("app").on = true, __declareSettle(), 1)`);
    const isle = await until(() => ax(), (v) => /"Count"/.test(v));
    assert.match(isle, /AXButton "Count".* lang=fr /, "a program in an island says its own");
    assert.doesNotMatch(isle.split("\n").find((l) => /"Outside"/.test(l)), /lang=/);
  });

  await test("a program in an island is read where the island is, and let go of when it closes", async () => {
    await open("island-open-close");
    await ax();
    const live = `(globalThis.__children?.() ?? []).length`;
    for (let i = 0; i < 3; i++) {
      await ask(`(__declare.find("app").on = true, __declareSettle(), 1)`);
      assert.equal(await until(() => ask(live), (v) => v === 1), 1);
      const s = await until(() => ax(), (v) => /"Count"/.test(v));
      assert.match(s, /AXButton "Outside"[^]*AXGroup "Tenant" lang=fr \[300x200\]\n +AXButton "Count"/);
      if (i === 0) {
        await ax("press", "Count");
        assert.equal(await until(() => ask(`globalThis.__children()[0].count`), (v) => v === 1), 1, "its button is pressed in it");
      }
      await ask(`(globalThis.__kid = globalThis.__children()[0], __declare.find("app").on = false, __declareSettle(), 1)`);
      assert.equal(await until(() => ask(live), (v) => v === 0), 0);
      assert.equal(await until(() => ask(`globalThis.__kid.more == null`), (v) => v === true), true, "the closed program is discarded");
      assert.doesNotMatch(await until(() => ax(), (v) => !/"Count"/.test(v)), /"Count"/);
    }
  });

  await test("a program is told of the person: their attention, languages and display settings, live, in an island too", async () => {
    await open("island-open-close");
    await ask(`(__declare.find("app").on = true, __declareSettle(), 1)`);
    await until(() => ask(`(globalThis.__children?.() ?? []).length`), (v) => v === 1);
    const facts = () => ask(`[__app, globalThis.__children()[0]].map((a) => [a.windowActive, a.systemLanguages.join(), ["reduceMotion", "increaseContrast", "reduceTransparency"].filter((k) => a.accessibilitySettings[k]).join(), a.hasMouse, a.touchFirst])`);
    const both = async (want) => assert.deepEqual(await until(facts, (v) => JSON.stringify(v) === JSON.stringify([want, want])), [want, want]);
    await both([true, "en", "", true, false]);
    await c.send("person active 0"); await both([false, "en", "", true, false]);
    await c.send("person languages he-IL en"); await both([false, "he-IL,en", "", true, false]);
    await c.send("person prefers motion transparency"); await both([false, "he-IL,en", "reduceMotion,reduceTransparency", true, false]);
    await c.send("person active 1"); await c.send("person prefers"); await both([true, "he-IL,en", "", true, false]);
  });
} finally {
  try { process.kill(host.pid); } catch { /* gone */ }
  httpServer.close();
}
summarize("mac-accessibility");
process.exit(process.exitCode ?? 0);
