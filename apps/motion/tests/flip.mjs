// A card turns over to show its code, and back.
const SHOTS = process.env.MOTION_SHOTS ?? "";
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
export default async ({ drive, expect, page }) => {
  await drive.settleMotion();
  const C = "app.main.pages.0.0";
  await drive.click(`${C}.face.front.head.Code`);
  await drive.wait(220);
  await shot(page, "flip-turning");
  await drive.settleMotion();
  await shot(page, "flip-code");
  expect(await drive.read(`${C}.flipped`)).toBe(true);
  const code = await drive.read(`${C}.face.back.code.0.text`);
  expect(code.startsWith("// A note fades in and out")).toBe(true);
  expect(code.includes("class FadeCard extends Specimen")).toBe(true);
  expect(code.includes("class KindsCard")).toBe(false);
  await drive.click(`${C}.face.back.head.Example`);
  await drive.settleMotion();
  expect(await drive.read(`${C}.flipped`)).toBe(false);
};
