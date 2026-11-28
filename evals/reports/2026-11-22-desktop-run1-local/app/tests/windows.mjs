// Windows: the boot, drag, resize, zoom, activation, minimize and restore, About boxes, the alert.
import { recs, front, pathOf, boxOf, shot } from "./helpers.mjs";
export default async ({ drive, expect, page }) => {
  // A-1: the boot
  let r = await recs(page);
  expect(r.map((w) => [w.kind, w.x, w.y, w.w, w.h])).toEqual([["jot", 790, 120, 400, 385], ["files", 118, 72, 560, 400]]);
  expect(await front(page)).toBe(2);
  expect(await drive.read("app.running")).toEqual(["files", "jots"]);
  // A-12: drag, kept within reach
  await drive.drag("app.winLayer.1.win.chrome", 100, 50);
  expect((await recs(page))[1].x).toBe(218);
  await drive.drag("app.winLayer.1.win.chrome", -1000, -400);
  r = await recs(page);
  expect([r[1].x, r[1].y]).toEqual([-200, 0]);
  await drive.drag("app.winLayer.1.win.chrome", 318, 72);
  // A-13: right edge from 4 px outside; left edge keeps the right edge planted; the minimum holds
  const b = await boxOf(page, "app.winLayer.1");
  await page.mouse.move(b.x + b.w + 4, b.y + b.h / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.w + 104, b.y + b.h / 2, { steps: 5 }); await page.mouse.up();
  r = await recs(page); expect(r[1].w).toBe(660);
  await page.mouse.move(b.x - 2, b.y + b.h / 2); await page.mouse.down();
  await page.mouse.move(b.x + 600, b.y + b.h / 2, { steps: 5 }); await page.mouse.up();
  r = await recs(page); expect([r[1].w, r[1].x + r[1].w]).toEqual([340, b.x + 660]);
  // A-14: zoom and back
  await drive.click("app.winLayer.1.win.chrome.lights.2");
  r = await recs(page); expect([r[1].x, r[1].y, r[1].w, r[1].h]).toEqual([12, 8, 1256, 670]);
  await drive.click("app.winLayer.1.win.chrome.lights.2");
  r = await recs(page); expect(r[1].w).toBe(340);
  // A-15: a press on a background window's content only raises it
  await drive.click("app.winLayer.0.win.veil");
  expect(await front(page)).toBe(1);
  await drive.click("app.winLayer.0.win.veil");
  expect(await front(page)).toBe(2);
  expect((await recs(page)).find((w) => w.id == 2).sel).toEqual([]);
  // A-41..44: minimize, the tile, restore
  await drive.click(await pathOf(page, 2) + ".win.chrome.lights.1");
  await drive.settleMotion();
  expect(await front(page)).toBe(0);
  expect((await recs(page)).find((w) => w.id == 2).minimized).toBe(true);
  const tile = await drive.read(await pathOf(page, 2) + ".tile");
  expect([Math.round(tile.w), Math.round(tile.h)]).toEqual([54, 64]);   // a 340 × 400 window
  await shot(page, "w-minimized");
  await drive.click("app.dock.tileLayer.0");
  expect(await front(page)).toBe(2);
  await drive.wait(100);
  await drive.click("app.dock.tileLayer.0");
  await drive.settleMotion();
  r = await recs(page);
  expect(r.filter((w) => w.minimized).length).toBe(0);
  expect(r[r.length - 1].id).toBe(2);
  // A-31: About, then the wallpaper closes it
  await drive.click("app.bar.row.0");
  await drive.click('app.bar.menu."About Declare Desktop"');
  await drive.settleMotion();
  r = await recs(page); expect(r[r.length - 1].kind).toBe("about");
  expect(await drive.read("app.activeTitle")).toBe("Declare Desktop");
  await page.mouse.click(60, 600);
  await drive.settleMotion();
  expect((await recs(page)).some((w) => w.kind == "about")).toBe(false);
  // A-16: a background window's close control, without raising it
  await drive.key("Mod+N"); await drive.settleMotion();
  const n = await front(page);
  await drive.click(await pathOf(page, 2) + ".win.chrome.lights.0");
  expect(await front(page)).toBe(n);
  await drive.settleMotion();
  expect((await recs(page)).some((w) => w.id == 2)).toBe(false);
  // A-19: closing the front window leaves none front
  await drive.key("Mod+W"); await drive.settleMotion();
  expect(await front(page)).toBe(0);
  expect(await drive.read("app.activeTitle")).toBe("Files");
  // A-32: the alert
  await drive.click("app.dock.row.4");
  expect(await drive.read("app.notIncluded.shown")).toBe(true);
  await expect(page.getByText("Declare Desktop doesn't include Mail.")).toBeVisible();
  await page.mouse.click(100, 100);
  expect(await drive.read("app.notIncluded.shown")).toBe(true);
  await drive.click("app.notIncluded.face.ok");
  expect(await drive.read("app.notIncluded.shown")).toBe(false);
};
