// A trackpad: its pinch zooms the photo (it arrives on the wheel); the carousel's dots turn pages.
const SHOTS = process.env.MOTION_SHOTS ?? "";
export default async ({ drive, expect, page }) => {
  await drive.set("app.location", "address", "gestures");
  await drive.settleMotion();
  const P = "app.main.pages.0";
  const pz = `${P}.8`;
  await drive.reveal(`${pz}.stage.surface`);
  await drive.pinch(`${pz}.stage.surface`, 2);
  await drive.settleMotion();
  expect((await drive.read(`${pz}.zoom`)) > 1.5).toBe(true);
  await drive.wheel(`${pz}.stage.surface`, 60, 40);
  await drive.settleMotion();
  expect((await drive.read(`${pz}.panX`)) != 0).toBe(true);
  if (SHOTS) await page.screenshot({ path: SHOTS + "/pinched.png" });
  // the shelf: a horizontal wheel scrolls it and it rests on a card's edge
  await drive.set("app.location", "address", "scrolling");
  await drive.settleMotion();
  const shelf = "app.main.pages.0.7.stage.shelf";
  await drive.reveal(shelf);
  await drive.wheel(shelf, 0, 150);
  await drive.waitReal(700);
  expect([122, 244].includes(Math.round(await drive.read(`${shelf}.scrollX`)))).toBe(true);
  await drive.set("app.location", "address", "gestures");
  await drive.settleMotion();
  // the dots
  await drive.click(`${P}.5.stage.deck._dots.2`);
  await drive.settleMotion();
  expect(await drive.read(`${P}.5.page`)).toBe(2);
  if (SHOTS) await page.screenshot({ path: SHOTS + "/dots.png" });
};
