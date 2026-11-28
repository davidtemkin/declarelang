// Timed motion: the open zoom from a dock icon, the close zoom, a New window's start, the minimize journey.
import { recs, front, pathOf } from "./helpers.mjs";
export default async ({ drive, expect, page }) => {
  await drive.click("app.dock.row.1");                // Markdown: first launch, its window at 900 ms
  await drive.wait(900);
  const id = await front(page);
  const W = await pathOf(page, id);
  const z = [];
  for (let t = 0; t <= 240; t += 20) { z.push(await drive.read(W + ".zoomT")); await drive.wait(20); }
  expect(Math.abs(z[0] - 0.15) < 0.02).toBe(true);                   // grows from 15 %
  expect((z[4] - 0.15) / 0.85 > 0.6).toBe(true);                     // most of it in the first third
  expect(z[11] > 0.99 && z[12] == 1).toBe(true);                     // home by ~230 ms, no overshoot
  expect(z.every((v, i) => i == 0 || v >= z[i - 1])).toBe(true);
  await drive.settleMotion();
  await drive.key("Mod+W");
  const c = [];
  for (let t = 0; t <= 120; t += 20) { c.push(await drive.read(W + ".zoomT")); await drive.wait(20); }
  expect(1 - c[2] < 0.1).toBe(true);                                 // slow at first
  expect(c.every((v, i) => i == 0 || v <= c[i - 1])).toBe(true);
  await drive.wait(120);
  expect((await recs(page)).some((w) => w.id == id)).toBe(false);      // gone at ~200 ms
  // a New Files window grows from 85 % about its center
  await drive.key("Mod+N");
  const N = await pathOf(page, await front(page));
  expect(await drive.read(N + ".zoomT")).toBe(0.85);
  expect([await drive.read(N + ".zoomPX"), await drive.read(N + ".zoomPY")]).toEqual([280, 200]);
  await drive.settleMotion();
  // the minimize journey: 260 ms, slow at first
  await drive.click(N + ".win.chrome.lights.1");
  const j = [];
  for (let t = 0; t <= 280; t += 40) { j.push(await drive.read(N + ".j")); await drive.wait(40); }
  // cubic-in over 260 ms: (t / 260)³, within a frame's worth
  for (let k = 0; k < 7; k++) expect(Math.abs(j[k] - Math.pow(40 * k / 260, 3)) < 0.06).toBe(true);
  expect(j[7]).toBe(1);
};
