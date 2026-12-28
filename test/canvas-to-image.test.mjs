// A drawing is shown on a canvas while it is large and as an image on a plain element while it is
// small (engine/dom-renderer.ts paint). One that crosses the limit either way changes element:
// a canvas left under a small drawing kept its old pixels, squeezed into the new box, with the
// image set over them as a background.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./harness.mjs";

const dir = tempDir("canvas-to-image-");
const file = join(dir, "app.declare");
const check = join(dir, "check.mjs");
writeFileSync(file, `class Stroke2 [
    draw(d: DrawContext) {
        d.strokeStyle = "#445566"
        d.lineWidth = 1.5
        d.beginPath(); d.moveTo(4, 4); d.lineTo(width - 4, height - 4); d.stroke()
        }
    ]

App [ width = 500, height = 420, theme: SanFrancisco [ ],
    size: number = 300,
    mark: Stroke2 [ x = 20, y = 60, width = { app.size }, height = { app.size } ],
    smaller: Button [ x = 20, y = 10, label = "Smaller", onClick() { app.size = app.size - 200 } ],
    larger: Button [ x = 120, y = 10, label = "Larger", onClick() { app.size = app.size + 200 } ]
    ]`);
writeFileSync(check, `export default async ({ drive, expect, page }) => {
  // the drawing's elements: each one's kind, its box, a canvas's bitmap, whether it shows an image
  const look = () => page.evaluate(() => [...document.querySelectorAll("canvas, div")]
    .filter((e) => e.getAttribute("aria-hidden") == "true" && e.style.position == "absolute" && (e.tagName == "CANVAS" || e.style.backgroundImage))
    .map((e) => ({ tag: e.tagName, box: parseFloat(e.style.width), bitmap: e.tagName == "CANVAS" ? e.width : 0, image: e.style.backgroundImage != "" })));
  const dpr = await page.evaluate(() => devicePixelRatio);
  // large: a canvas, its bitmap its box's size
  let d = await look();
  expect(d.length).toBe(1);
  expect(d[0].tag).toBe("CANVAS");
  expect(d[0].bitmap).toBe(Math.round(d[0].box * dpr));
  // small: an image on a plain element, and no canvas left
  await drive.click("app.smaller");
  await drive.settleMotion();
  d = await look();
  expect(d.length).toBe(1);
  expect(d[0].tag).toBe("DIV");
  expect(d[0].image).toBe(true);
  expect(d[0].box).toBeLessThan(110);
  // large again: a canvas of the new size, with no image over it
  await drive.click("app.larger");
  await drive.settleMotion();
  d = await look();
  expect(d.length).toBe(1);
  expect(d[0].tag).toBe("CANVAS");
  expect(d[0].image).toBe(false);
  expect(d[0].bitmap).toBe(Math.round(d[0].box * dpr));
  // and small once more: the image is shown again (the same look as before, from the cache)
  await drive.click("app.smaller");
  await drive.settleMotion();
  d = await look();
  expect(d.length).toBe(1);
  expect(d[0].tag).toBe("DIV");
  expect(d[0].image).toBe(true);
};`);
const result = spawnSync(process.execPath, ["tools/verify.mjs", file, "--assert", check], {
  cwd: new URL("../", import.meta.url), encoding: "utf8",
});
assert.equal(result.status, 0, result.stdout + result.stderr);
