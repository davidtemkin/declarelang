// D-1, D-150: the stage's floor, and following the browser's size.
export const device = { width: 700, height: 500 };
export default async ({ drive, expect, page }) => {
  expect([await drive.read("app.width"), await drive.read("app.height")]).toEqual([800, 600]);
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([800, 600]);
  const files = () => page.evaluate(() => { const w = window.__declare.find("app").desk.byId(2); return [w.x, w.y]; });
  const before = await files();
  await page.setViewport({ width: 1440, height: 900 });
  await drive.waitReal(400); await drive.settleMotion();
  expect([await drive.read("app.width"), await drive.read("app.height")]).toEqual([1440, 900]);
  expect(Math.round(await drive.read("app.dock.plateX"))).toBe((1440 - 520) / 2);
  expect(Math.round((await drive.read("app.clockText.x")) + (await drive.read("app.clockText.width")))).toBe(1440 - 14);
  expect(await files()).toEqual(before);
};
