const SHOTS = process.env.MOTION_SHOTS ?? "";
export default async ({ drive, expect, page }) => {
  await drive.set("app.location", "address", "scrolling");
  await drive.settleMotion();
  const pane = "app.main.pages.0.3.stage.pane";
  expect(await drive.read(`${pane}.0.t`)).toBe(1);
  expect(await drive.read(`${pane}.6.t`)).toBe(0);
  await drive.wheel(pane, 300);
  await drive.wait(150);
  if (SHOTS) await page.screenshot({ path: SHOTS + "/reveal-rising.png" });
  await drive.settleMotion();
  expect(await drive.read(`${pane}.6.t`)).toBe(1);
};
