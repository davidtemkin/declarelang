// The flights on the "Flying between places" page: a tile flies to its page and
// back; the underline flies to the chosen tab; a bird flies to the lightbox and back.
const SHOTS = process.env.MOTION_SHOTS ?? "";
export default async ({ drive, expect, page }) => {
  await drive.set("app.location", "address", "shared");
  await drive.settleMotion();
  const card = "app.main.pages.0.0.stage";
  await drive.click(`${card}.grid.0`);
  await drive.wait(120);
  const midX = await drive.read(`${card}.page.big.x`);
  const midW = await drive.read(`${card}.page.big.width`);
  if (SHOTS) await page.screenshot({ path: SHOTS + "/flight-mid.png" });
  expect(await drive.read(`${card}.page.big.paintsIn`)).toBe("(a App)");
  expect(midW > 76 && midW < 400).toBe(true);
  await drive.settleMotion();
  expect(await drive.read(`${card}.page.big.paintsIn`)).toBe(null);
  expect(await drive.read(`${card}.page.big.y`)).toBe(16);
  if (SHOTS) await page.screenshot({ path: SHOTS + "/flight-landed.png" });
  await drive.click(`${card}.page.words.Close`);
  await drive.wait(150);
  if (SHOTS) await page.screenshot({ path: SHOTS + "/flight-back.png" });
  expect(await drive.read(`${card}.page.big.paintsIn`)).toBe("(a App)");
  await drive.settleMotion();
  expect(await drive.read(`${card}.page.visible`)).toBe(false);
  void midX;

  // the underline
  const tabs = "app.main.pages.0.1.stage.bar";
  await drive.click(`${tabs}.Drafts`);
  await drive.wait(100);
  if (SHOTS) await page.screenshot({ path: SHOTS + "/underline-mid.png" });
  await drive.settleMotion();
  expect(await drive.read(`app.main.pages.0.1.sel`)).toBe(2);
};
