// Opening the Inspector on a page: its keys, `?inspector`, a program that uses the same keys itself, and
// what is behind it (the program, seen: the Inspector lies over the page and has no background of its own).
import assert from "node:assert/strict";
import http from "node:http";
import { writeFileSync } from "node:fs";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { createDeclareServer } from "../server/create.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".."), DIR = tempDir("declare-inspector-open-"), MAC = process.platform === "darwin";
const app = (more) => `App [ fill = #112233, heard: number = 0, hear() { heard = heard + 1 }, ${more} Text [ text = "a page" ] ]`;
// (Declare's names for the same keys: Ctrl is the Mac's ⌘, MacCtrl its Control)
const KEYS = MAC ? "MacCtrl+Ctrl+I" : "Ctrl+Alt+I";
const PROGRAMS = {
  plain: app(""),
  binding: app(`keyBindings = { [ ({ key: "${KEYS}", command: "hear" }) ] },`),
  glyphs: app(`keyBindings = { [ ({ key: "${MAC ? "⌃⌘I" : KEYS}", command: "hear" }) ] },`),
  focused: app(`f: TextInput [ y = 40, width = 200, keyBindings = { [ ({ key: "${KEYS}", command: "mine" }) ] }, mine() { app.hear() } ],`),
  shortcuts: app(`keys: Shortcuts [ title = "Own", items = { [ ({ id: "x", key: "${KEYS}", label: "Mine" }) ] }, picked(id: string) { app.hear() } ],`),
};
for (const [n, s] of Object.entries(PROGRAMS)) writeFileSync(join(DIR, n + ".declare"), s);
const s = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const server = http.createServer(s.handler);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const chrome = await launchChrome({ headless: true });

async function open(name, query = "") {
  const page = await chrome.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/${relative(ROOT, DIR)}/${name}.declare${query}`);
  await page.waitForFunction(() => window.__app !== undefined || window.__declare?.find?.("app") != null, { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 500));
  return page;
}
const mods = MAC ? ["Control", "Meta"] : ["Control", "Alt"];
const keys = async (page) => { for (const m of mods) await page.keyboard.down(m); await page.keyboard.press("KeyI"); for (const m of mods) await page.keyboard.up(m); };
const shown = (page, want) => page.waitForFunction((w) => (window.__inspector?.shown === true) === w, { timeout: 20000 }, want);
const inspectors = (page) => page.evaluate(() => document.querySelectorAll("#declare-inspector").length);

await test("its keys open it, close it and open it again", async () => {
  const page = await open("plain");
  await keys(page); await shown(page, true);
  await keys(page); await shown(page, false);
  await keys(page); await shown(page, true);
  await page.close();
});
await test("pressed again while it loads, one opens, and stays open", async () => {
  const page = await open("plain");
  await keys(page); await keys(page); await shown(page, true);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(await inspectors(page), 1);
  assert.equal(await page.evaluate(() => window.__inspector.shown), true);
  await page.close();
});
await test("?inspector opens it, and the program is seen behind it", async () => {
  const page = await open("plain", "?inspector");
  await shown(page, true);
  await new Promise((r) => setTimeout(r, 500));
  const png = await page.screenshot({ encoding: "base64", clip: { x: 5, y: 560, width: 1, height: 1 } });
  const rgb = await page.evaluate(async (b) => { const i = new Image(); i.src = "data:image/png;base64," + b; await i.decode(); const c = document.createElement("canvas").getContext("2d"); c.drawImage(i, 0, 0); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); }, png);
  assert.ok(Math.abs(rgb[0] - 0x11) < 24 && Math.abs(rgb[1] - 0x22) < 24 && Math.abs(rgb[2] - 0x33) < 24, "the program's own color, near enough under the window's shadow: " + rgb);
  await page.close();
});
for (const [name, what] of [["binding", "the App binds"], ["glyphs", "the App binds by the Mac's glyphs"], ["focused", "a focused field binds"], ["shortcuts", "a Shortcuts lists"]])
  await test(`keys ${what} are the program's: it hears them, and the Inspector stays closed`, async () => {
    const page = await open(name);
    if (name === "focused") await page.mouse.click(50, 50);
    await keys(page); await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await page.evaluate(() => (window.__app ?? window.__declare.find("app")).heard), 1);
    assert.equal(await inspectors(page), 0);
    await page.close();
  });

await chrome.close();
server.close();
summarize("inspector-open");
