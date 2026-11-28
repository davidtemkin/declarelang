// On a phone: the 800-wide stage pans under the finger; a tap is a click; a
// press-and-hold on a title bar picks the window up. Taps are made by screen
// point, through the browser's own panned viewport.
export const device = { width: 390, height: 844, touch: true };
const centerOf = (page, path) => page.evaluate((path) => { const v = window.__declare.find(path); const o = v.rootOrigin(); return [o.x + v.width / 2 - visualViewport.pageLeft, o.y + v.height / 2 - visualViewport.pageTop]; }, path);
const tap = async (page, drive, path) => { const [x, y] = await centerOf(page, path); await page.touchscreen.tap(x, y); await drive.waitReal(150); await drive.settleMotion(); };
export default async ({ drive, expect, page }) => {
  page.on("console", (m) => { if (m.type() == "error") console.log("PAGE", m.text().slice(0, 300)); });
  expect(await drive.read("app.width")).toBe(800);
  await page.screenshot({ path: "/tmp/dtest/phone-boot.png" });
  // swipe the page across: the browser pans the stage
  await page.touchscreen.touchStart(300, 650);
  for (let i = 1; i <= 8; i++) await page.touchscreen.touchMove(300 - i * 20, 650);
  await page.touchscreen.touchEnd();
  await drive.waitReal(400);
  expect(await page.evaluate(() => visualViewport.pageLeft) > 300).toBe(true);   // the browser panned the stage
  expect(await drive.read("app.desk.front")).toBe(2);                           // and the swipe was not the window's
  // tap Jots in the dock: a new note
  await tap(page, drive, "app.dock.row.3");
  expect(await drive.read("app.desk.front")).toBe(1);   // Jots' note comes forward
  await page.screenshot({ path: "/tmp/dtest/phone-jot.png" });
  // tap the Files window's title bar: it comes forward
  const fp = await page.evaluate(() => "app.winLayer." + window.__declare.find("app").desk.value.wins.findIndex(w => w.id == 2));
  const [cx, cy] = await centerOf(page, fp + ".win.chrome");
  await page.touchscreen.tap(Math.max(10, cx - 200 + 50), cy);
  await drive.waitReal(150); await drive.settleMotion();
  expect(await drive.read("app.desk.front")).toBe(2);
  // press and hold that title bar, then drag it
  const before = await page.evaluate(() => { const w = window.__declare.find("app").desk.byId(2); return [w.x, w.y]; });
  const [hx, hy] = [Math.max(10, cx - 150), cy];
  await page.touchscreen.touchStart(hx, hy);
  await drive.wait(700);
  for (let i = 1; i <= 6; i++) { await page.touchscreen.touchMove(hx + i * 10, hy + i * 5); await drive.wait(16); }
  await page.touchscreen.touchEnd();
  await drive.waitReal(200); await drive.settleMotion();
  const after = await page.evaluate(() => { const w = window.__declare.find("app").desk.byId(2); return [w.x, w.y]; });
  expect([after[0] - before[0], after[1] - before[1]]).toEqual([60, 30]);
  await page.screenshot({ path: "/tmp/dtest/phone-end.png" });
};
