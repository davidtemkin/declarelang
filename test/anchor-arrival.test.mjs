// A link to an anchor lands on it, whatever has been built or loaded by then: a page still waiting to be
// built (`buildWhenShown`), opened cold or by a link from another page, and one whose words come late.
// A finished build, opened as a visitor opens it. (#apps on the homepage opened a blank page, 2026-12-14
// to 2026-12-25: the anchor was looked for only among the views already built.)
import assert from "node:assert/strict";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-anchor-arrival-"), OUT = join(DIR, "out");
writeFileSync(join(DIR, "late.txt"), Array.from({ length: 60 }, (_, i) => "line " + i).join("\n"));
copyFileSync(join(ROOT, "assets/fonts/roboto/roboto-400.woff2"), join(DIR, "late.woff2"));
writeFileSync(join(DIR, "pages.declare"), `App [ location: Location [ address = "home" ], scrolls = y,
    late: DataSource [ url = "late.txt", format = "text", autoFetch = true ],
    home: View [ shows = "home", buildWhenShown = true, width = 300, height = 3000,
        View [ y = 1200, width = 100, height = 40, anchor = "near" ] ],
    face: Font [ wait = 50, FontFace [ source = "late.woff2" ] ],
    set: View [ shows = "set", buildWhenShown = true, width = 300, height = 5000, layout: SimpleLayout [ axis = y ],
        Text [ width = 300, fontSize = 30, fontFamily = { [app.face, "monospace"] }, text = { "words set in a face that comes late ".repeat(40) } ],
        below: View [ width = 100, height = 40, anchor = "below" ] ],
    note: View [ shows = "note", buildWhenShown = true, width = 300, layout: SimpleLayout [ axis = y ],
        Text [ visible = { app.late.loaded }, text = { app.late.value || "" } ],
        deep: View [ width = 100, height = 40, anchor = { "de" + "ep" } ],
        View [ visible = { app.late.loaded }, width = 100, height = 2000 ] ] ]`);
const built = spawnSync("node", [join(ROOT, "tools/declarec.mjs"), join(DIR, "pages.declare"), "-o", OUT, "--quiet"], { cwd: ROOT, encoding: "utf8" });
assert.equal(built.status, 0, built.stdout + built.stderr);

const LATE = 400;   // how long the note's words take, ms
const server = http.createServer((q, r) => {
  const name = q.url.split("?")[0].slice(1) || "index.html";
  setTimeout(() => {
    let body;
    try { body = readFileSync(join(name === "late.txt" ? DIR : OUT, name)); } catch { r.writeHead(404).end(); return; }
    r.writeHead(200, { "cache-control": "no-store", "content-type": name.endsWith(".js") ? "text/javascript" : name.endsWith(".html") ? "text/html" : "text/plain" }).end(body);
  }, name === "late.txt" ? LATE : name.endsWith(".woff2") ? 3 * LATE : 0);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;
const chrome = await launchChrome({ headless: true });

const at = (page) => page.evaluate(() => ({ at: String(window.__app.location?.address ?? window.__app.location), y: Math.round(scrollY) }));
async function open(hash) {
  const page = await chrome.newPage();
  await page.setViewport({ width: 800, height: 600 });
  await page.goto(url + hash);
  await page.waitForFunction(() => window.__app?.late.loaded === true, { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 300));
  return page;
}

await test("opened cold at an anchor in a page not built yet, that page opens there", async () => {
  const page = await open("#near");
  assert.deepEqual(await at(page), { at: "home@near", y: 1200 });
});
await test("opened cold at an anchor whose page's words come late, it lands once they are in", async () => {
  const page = await open("#deep"), got = await at(page);
  assert.equal(got.at, "note@deep");
  assert.equal(got.y, await page.evaluate(() => Math.round(window.__app.note.deep.y)));
  assert.ok(got.y > 500, "below the words: " + got.y);
});
await test("an anchor below words whose face comes late, past its wait, is landed on again once they are set in it", async () => {
  const page = await chrome.newPage();
  await page.setViewport({ width: 800, height: 600 });
  await page.goto(url + "#below", { waitUntil: "domcontentloaded" });      // (a page's load waits for its faces)
  await page.waitForFunction(() => scrollY > 0, { timeout: 20000 });
  const first = await at(page);
  assert.equal(await page.evaluate(() => window.__app.face.loaded), false, "landed before the face is in");
  await page.waitForFunction(() => window.__app.face.loaded === true, { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 300));
  const top = await page.evaluate(() => Math.round(window.__app.set.below.y));
  assert.notEqual(first.y, top, "the words moved it: " + top);
  assert.deepEqual(await at(page), { at: "set@below", y: top });
});
await test("a person who scrolls while the words load keeps where they are", async () => {
  const page = await chrome.newPage();
  await page.setViewport({ width: 800, height: 600 });
  await page.goto(url + "#deep");
  await page.waitForFunction(() => window.__app?.late.loading === true);
  await page.evaluate(() => window.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 })));
  await page.waitForFunction(() => window.__app.late.loaded === true);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await at(page)).y, 0);
});
await test("a link from another page to an anchor in one not built yet opens it there", async () => {
  const page = await open("#note");
  await page.evaluate(() => window.__app.followLink("#near"));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await at(page), { at: "home@near", y: 1200 });
});

await chrome.close();
server.close();
summarize("anchor-arrival");
