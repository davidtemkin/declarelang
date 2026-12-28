// "Sequences": a stagger, steps, keyframes, phases, a skeleton, loops, press and pop.
const SHOTS = process.env.MOTION_SHOTS ?? "";
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
export default async ({ drive, expect, page }) => {
  await drive.set("app.location", "address", "sequences");
  await drive.settleMotion();
  const P = "app.main.pages.0";
  // the stagger: hide, then show, and look part way
  await drive.click(`${P}.0.stage.Hide`);
  await drive.settleMotion();
  expect(await drive.read(`${P}.0.t`)).toBe(0);
  await drive.click(`${P}.0.stage.Show`);
  await drive.wait(300);
  await shot(page, "stagger-mid");
  const k0 = await drive.read(`${P}.0.stage.list.0.k`), k4 = await drive.read(`${P}.0.stage.list.4.k`);
  expect(k0 > k4).toBe(true);
  await drive.settleMotion();
  expect(await drive.read(`${P}.0.stage.list.4.k`)).toBe(1);
  // steps
  await drive.click(`${P}.1.stage.bar.Play`);
  await drive.wait(700);
  await shot(page, "steps-mid");
  await drive.settleMotion();
  expect(await drive.read(`${P}.1.tint`)).toBe(1);
  // keyframes
  await drive.click(`${P}.2.stage.Play`);
  await drive.wait(220);
  await shot(page, "keyframes-mid");
  await drive.settleMotion();
  // phases
  await drive.click(`${P}.3.stage.bar.Trigger`);
  await drive.wait(300);
  await shot(page, "phases-mid");
  await drive.settleMotion();
  await drive.wait(1200);
  expect(await drive.read(`${P}.3.phase`)).toBe(0);
  // the skeleton
  await drive.click(`${P}.4.stage.Load`);
  await drive.wait(500);
  await shot(page, "skeleton");
  expect(await drive.read(`${P}.4.loaded`)).toBe(false);
  await drive.wait(1600);
  await drive.settleMotion();
  expect(await drive.read(`${P}.4.loaded`)).toBe(true);
  // like
  await drive.click(`${P}.6.stage.heart`);
  await drive.wait(150);
  await shot(page, "heart-burst");
  expect(await drive.read(`${P}.6.liked`)).toBe(true);
};
