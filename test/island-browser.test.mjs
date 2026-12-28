// The island boundary END TO END (test/probe/bridge-host.declare + bridge-tenant.declare), on
// every renderer. The DOM mounts the tenant into the island's box; the others mount it by
// SURFACE COMPOSITION (mountEmbeddedApp — no element anywhere). Same program, same boundary,
// same pins:
//   - the tenant mounts and the link forms;
//   - tenant→host: the tenant's exposed `pos` crossed at link, host text shows it;
//   - host→tenant: writing the host's `vol` re-derives the tenant's hostProvided read;
//   - verbs round-trip: host post → tenant onPost bumps what it exposes and acks →
//     host sees both the new pos and the ack;
//   - where the tenant is crosses both ways: it starts at the island's address,
//     and its openURL() comes to the island's onNavigate, not the page.
//
// Written against the conformance driver (conform/driver.mjs):
//   node test/island-browser.test.mjs           DOM + canvas
//   … --gpu / --mac                             + render=gpu / + the native host
// A foreign (DOMIsland) tenant is a page script's contract — the browsers'.

import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { openHosts } from "./conform/hosts.mjs";
import { settledOn, until } from "./conform/driver.mjs";

const hosts = await openHosts({ suite: "island-browser" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const APP = `globalThis.__declare.find("app")`;
const PROBE = "test/probe/bridge-host.declare";

async function run(r) {
  const d = await hosts.open(r, PROBE);
  // the DOM keeps the tenant on the island's box element; the others on the island view
  const tenantOf = r === "dom"
    ? `document.querySelector('[data-declare-slot^="run:"]')?.__childApp`
    : `globalThis.__declare?.find("app.player")?.__childApp`;
  try {
    await d.drive(["resize", 600, 400]);
    // the tenant mounts asynchronously (compile ladder) — wait for the link
    await until(d, `${tenantOf} != null`, "the tenant", 30000);
    await settledOn(d, { beat: 0.2 });

    await test(`${r}: the tenant mounted and its exposed value crossed at link`, async () => {
      const s = await d.ask(`({
        pos: ${APP}.player.exposed("pos", 0),
        hostText: globalThis.__declare.evaluate("app.posOut", "text").value ?? ${APP}.posOut.text,
        tenantVol: ${tenantOf}.volume,
      })`);
      assert.equal(s.pos, 3, "tenant's initial pos crossed (exposes)");
      assert.equal(s.hostText, "pos=3", "…and the host's reader re-derived");
      assert.equal(s.tenantVol, 0.7, "the host's volume crossed the other way");
    });

    await test(`${r}: a host write re-derives the tenant's hostProvided read`, async () => {
      await d.ask(`(${APP}.vol = 0.2, true)`);
      await sleep(100);
      assert.equal(await d.ask(`${tenantOf}.volume`), 0.2);
      assert.equal(await d.ask(`${tenantOf}.volT.text`), "v0.2", "the tenant's own constraint saw it");
    });

    await test(`${r}: verbs round-trip — post bumps the exposed value, the ack comes home`, async () => {
      await d.ask(`(${APP}.player.post("go", 1), true)`);
      await sleep(150);
      const s = await d.ask(`({ pos: ${APP}.player.exposed("pos", 0), log: ${APP}.log })`);
      assert.equal(s.pos, 4, "tenant's onPost bumped its exposed value and the bump crossed");
      assert.equal(s.log, "ack;", "…and the tenant's post landed on the island's onPost");
    });

    await test(`${r}: the tenant starts at the island's address, and its navigation comes to the island`, async () => {
      const s = await d.ask(`({ at: ${tenantOf}.location.address, nav: ${APP}.nav })`);
      assert.equal(s.at, "start", "the island's address seeded the tenant's");
      assert.equal(s.nav, "other|there|false", "the tenant's openURL() reached onNavigate, broken into program and place");
      if (d.page) assert.ok((await d.page.evaluate(() => location.pathname)).endsWith("bridge-host.declare"), "the page did not navigate");
    });

    if (r === "dom") await test(`${r}: the place the tenant left comes back with it`, async () => {
      const page = d.page;
      const box = `document.querySelector('[data-declare-slot^="run:"]')`;
      await page.evaluate(`${box}.scrollTop = 150`);
      await sleep(100);
      await page.evaluate(`window.__app.player.address = "elsewhere"`);    // the tenant leaves "start"
      await sleep(150);
      const left = await page.evaluate(`window.__app.player.departedPlace`);
      assert.equal(JSON.parse(left).s, 150, "departedPlace holds the box's scroll at the moment of leaving");
      await page.evaluate(`${box}.scrollTop = 0`);
      await page.evaluate(`(() => { const i = window.__app.player; i.place = ${JSON.stringify(left)}; i.address = "start" })()`);
      await sleep(300);
      const s = await page.evaluate(`({ at: ${tenantOf}.location.address, y: ${box}.scrollTop, place: window.__app.player.place })`);
      assert.equal(s.at, "start");
      assert.equal(s.y, 150, "the box scrolled back to where it was left");
      assert.equal(s.place, "", "the place was taken");
    });

    if (d.errors) await test(`${r}: no page errors`, async () => {
      assert.deepEqual(d.errors, []);
    });
  } finally { await d.close(); }
}

// The FOREIGN handle: on the DOM the island IS an element; on canvas and GPU it realizes as a
// positioned overlay over the drawn surface (the editable field's own mechanism), and under GPU
// its verbs cross to the worker. Discovery, the provided value read and watched, an exposed
// value host constraints re-derive from, and the verb into the island's onPost — a page script
// finds the box the same way on each: by data-declare-slot.
async function foreignRun(r) {
  await test(`${r}: a foreign tenant works the same boundary through __declareIsland`, async () => {
    const d = await hosts.open(r, PROBE);
    const page = d.page;
    try {
      await page.waitForFunction(`document.querySelector('[data-declare-slot="note"]')?.__declareIsland != null`, { timeout: 30000 });
      const s = await page.evaluate(`(() => {
        const h = document.querySelector('[data-declare-slot="note"]').__declareIsland;
        const seen = [];
        window.__watched = seen;
        h.watchProvided("volume", (v) => seen.push(v));
        h.expose("txt", "from raw JS");
        h.post("hello", null);
        return { names: h.provides(), vol: h.hostProvided("volume"), missing: h.hostProvided("nope") };
      })()`);
      assert.deepEqual(s.names, ["volume"], "discovery lists what the host provides");
      assert.equal(s.vol, 0.7, "the provided value reads");
      assert.equal(s.missing, undefined, "a name the island does not provide reads undefined");
      await sleep(120);
      await d.ask(`(${APP}.vol = 0.4, true)`);
      await sleep(200);
      const after = { ...(await d.ask(`({ out: ${APP}.noteOut.text, log: ${APP}.log })`)), seen: await page.evaluate(`window.__watched`) };
      assert.deepEqual(after.seen, [0.7, 0.4], "watchProvided: the value now, then each change");
      assert.equal(after.out, "from raw JS", "host constraints re-derived from the foreign expose");
      assert.ok(after.log.includes("note:hello;"), "the foreign post fired the island's onPost");
    } finally { await d.close(); }
  });
}

try {
  for (const r of hosts.renders) {
    await run(r);
    if (r !== "mac") await foreignRun(r);
  }
} finally {
  await hosts.close();
}

summarize("island-browser");
