// The dock: rest, the swell and its band, the pill, launching and its bounce, the alert, raising all.
import { recs, front, shot } from "./helpers.mjs";
export default async ({ drive, expect, page }) => {
  const W = await drive.read("app.stageW"), H = await drive.read("app.stageH");
  // A-33: at rest
  expect([Math.round(await drive.read("app.dock.plateW")), await drive.read("app.dock.plate.height")]).toEqual([520, 88]);
  for (let i = 0; i < 7; i++) expect(await drive.read(`app.dock.row.${i}.size`)).toBe(56);
  // A-34: the pointer over the 4th icon's resting center
  await page.mouse.move(W / 2, H - 40);
  await drive.wait(150); await drive.settleMotion();
  const want = [1.06, 1.18, 1.35, 1.55, 1.35, 1.18, 1.06].map((m) => 56 * m);
  for (let i = 0; i < 7; i++) expect(Math.abs((await drive.read(`app.dock.row.${i}.size`)) - want[i]) < 1).toBe(true);
  expect(Math.abs((await drive.read("app.dock.plateW")) - (520 + want.reduce((a, b) => a + b - 56, 0))) < 1).toBe(true);
  // A-37: the pill, at 151.5 above the bottom
  await shot(page, "d-swell");
  expect(await drive.read("app.dock.row.3.pill.visible")).toBe(true);
  expect(await drive.read("app.dock.row.3.pill.y")).toBe(H - 151.5);
  // A-35: up to 120 above the bottom stays swollen; past 132 it collapses
  await page.mouse.move(W / 2, H - 120); await drive.wait(150);
  expect(await drive.read("app.dock.inBand")).toBe(true);
  await page.mouse.move(W / 2, H - 140); await drive.wait(300);
  expect(await drive.read("app.dock.inBand")).toBe(false);
  expect(await drive.read("app.dock.row.3.size")).toBe(56);
  await page.mouse.move(W / 2, H - 120); await drive.wait(300);
  expect(await drive.read("app.dock.inBand")).toBe(false);
  // A-38: Swatches launches: bounces 30, opens at 900 ms, its dot then
  await drive.click("app.dock.row.2");
  await drive.wait(300);
  expect(Math.round(await drive.read("app.dock.row.2.lift"))).toBe(30);
  await drive.wait(500);
  expect((await recs(page)).some((w) => w.app == "swatches")).toBe(false);
  await drive.wait(150);
  expect((await recs(page)).some((w) => w.app == "swatches")).toBe(true);
  expect(await drive.read("app.running")).toContain("swatches");
  await drive.settleMotion();
  // A-39: a double-click on Markdown during its bounce opens one window
  await drive.click("app.dock.row.1"); await drive.wait(300); await drive.click("app.dock.row.1");
  await drive.wait(1200); await drive.settleMotion();
  expect((await recs(page)).filter((w) => w.app == "markdown").length).toBe(1);
  // A-40: two Files windows behind the viewer; the Files icon brings both forward
  await drive.key("Mod+W"); await drive.settleMotion();
  await drive.click("app.dock.row.0"); await drive.settleMotion();   // Files front
  await drive.key("Mod+N"); await drive.settleMotion();
  await drive.click("app.dock.row.1"); await drive.settleMotion();
  let r = await recs(page);
  expect(r.at(-1).app).toBe("markdown");
  const files = r.filter((w) => w.kind == "files").map((w) => w.id);
  await drive.click("app.dock.row.0"); await drive.settleMotion();
  r = await recs(page);
  expect(r.slice(-2).map((w) => w.id)).toEqual(files);
  expect(await front(page)).toBe(files[1]);
  // A-45: closing Swatches' window keeps its dot; Quit puts it out; the next open bounces
  const sw = r.find((w) => w.app == "swatches");
  await drive.click("app.dock.row.2"); await drive.settleMotion();
  expect(await front(page)).toBe(sw.id);
  await drive.key("Mod+W"); await drive.settleMotion();
  expect((await recs(page)).filter((w) => w.app == "swatches").length).toBe(0);
  expect(await drive.read("app.running")).toContain("swatches");
  await drive.click("app.dock.row.2"); await drive.settleMotion();
  expect((await recs(page)).filter((w) => w.app == "swatches").length).toBe(1);   // instant, no bounce
  await drive.key("Mod+Q"); await drive.settleMotion();
  expect(await drive.read("app.running")).not.toContain("swatches");
  expect((await recs(page)).filter((w) => w.app == "swatches").length).toBe(0);
  await drive.click("app.dock.row.2"); await drive.wait(300);
  expect(Math.round(await drive.read("app.dock.row.2.lift"))).toBe(30);
};
