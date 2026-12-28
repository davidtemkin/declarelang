// "Details": hover and press, a check that draws, a morph, letters, a flip, reduced motion.
const SHOTS = process.env.MOTION_SHOTS ?? "";
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
export default async ({ drive, expect, page }) => {
  await drive.set("app.location", "address", "details");
  await drive.settleMotion();
  const P = "app.main.pages.0";
  await drive.hover(`${P}.0.stage.row.Second`);
  await drive.settleMotion();
  expect((await drive.read(`${P}.0.stage.row.Second.lift`)) > 0.9).toBe(true);
  await drive.click(`${P}.1.stage.mark`);
  await drive.wait(450);
  await shot(page, "check-drawing");
  await drive.settleMotion();
  expect(await drive.read(`${P}.1.done`)).toBe(true);
  await drive.click(`${P}.2.stage.button`);
  await drive.wait(120);
  await shot(page, "morph-mid");
  await drive.settleMotion();
  await drive.click(`${P}.3.stage.Replay`);
  await drive.wait(450);
  await shot(page, "letters-mid");
  await drive.settleMotion();
  await drive.click(`${P}.4.stage.card`);
  await drive.wait(200);
  await shot(page, "flip-mid");
  await drive.settleMotion();
  expect(await drive.read(`${P}.4.angle`)).toBe(180);
  await drive.click(`${P}.5.stage.bar."Reduce motion"`);
  const restX = await drive.read(`${P}.5.stage.panel.x`);
  await drive.click(`${P}.5.stage.bar.Hide`);
  await drive.wait(120);
  // with reduced motion it fades where it is: it does not travel
  expect(await drive.read(`${P}.5.stage.panel.x`)).toBe(restX);
  expect((await drive.read(`${P}.5.stage.panel.opacity`)) < 1).toBe(true);
  await drive.settleMotion();
  expect(await drive.read(`${P}.5.stage.panel.visible`)).toBe(false);
};
