// test/hidden-media.test.mjs — a picture, a clip or a sound is asked for as its view is made, shown or not:
// a drawing holds one in a hidden Image, and a program waits for `loaded` before it draws. And each game,
// which does both, comes to its opening screen. On a development page and in a build.
import assert from "node:assert/strict";
import path from "node:path";
import { copyFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { runDir } from "../tools/internal/scratch.mjs";
import { walker } from "./dev-build-walk.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = runDir("hidden-media");
writeFileSync(path.join(DIR, "p.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>`);
copyFileSync(path.join(ROOT, "apps/docs/resources/clip.mp4"), path.join(DIR, "clip.mp4"));
const w = await walker({ jobs: 1 });

/** `file` as each kind of page, answering `ask` once it does, or after a while. */
async function both(file, ask, args) {
  const url = await w.build(file), got = {};
  assert.equal(url.refused, undefined);
  for (const kind of ["dev", "build"]) {
    const page = await w.open(url[kind]);
    let r = null;
    for (let i = 0; i < 40 && !r; i++) { await w.turn(page, 10); r = await page.p.evaluate(ask, args); }
    got[kind] = r;
    await page.close();
  }
  return got;
}

console.log("media that is not shown, and the games that hold theirs so");
const CASES = {
  "an Image, hidden": `App [ m: Image [ visible = false, source = "p.svg" ] ]`,
  "an Image in a hidden view": `App [ v: View [ visible = false, m: Image [ source = "p.svg" ] ] ]`,
  "an Image, hidden, its source set later": `App [ s: string = "", m: Image [ visible = false, source = { app.s } ], onReady() { app.s = "p.svg" } ]`,
  "a Video, hidden": `App [ m: Video [ visible = false, source = "clip.mp4" ] ]`,
  "an Audio, hidden": `App [ m: Audio [ visible = false, source = "clip.mp4" ] ]`,
};
let n = 0;
for (const [what, source] of Object.entries(CASES)) await test(`${what}, loads`, async () => {
  const file = path.join(DIR, `case${n++}.declare`);
  writeFileSync(file, source);
  assert.deepEqual(await both(file, () => (window.__app.m ?? window.__app.v.m).loaded), { dev: true, build: true });
});
for (const game of ["asteroids", "stargate", "tempest", "vortex"]) await test(`${game} comes to its opening screen`, async () => {
  const lit = () => [...document.querySelectorAll("#host canvas")].some((e) => {
    if (e.width === 0) return false;
    const c = new OffscreenCanvas(100, 70).getContext("2d");
    c.drawImage(e, 0, 0, 100, 70);
    let on = 0;
    const d = c.getImageData(0, 0, 100, 70).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 40) on++;
    return on > 30;
  });
  assert.deepEqual(await both(path.join(ROOT, `apps/games/${game}/${game}.declare`), lit), { dev: true, build: true });
});
await w.close();
summarize("media that is not shown");
