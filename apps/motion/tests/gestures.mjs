// "Gestures": a drag springs back, a puck coasts, notices are thrown away,
// a row swipes open, cards are thrown, a carousel turns, a sheet lands on a detent.
const SHOTS = process.env.MOTION_SHOTS ?? "";
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
export default async ({ drive, expect, page }) => {
  await drive.set("app.location", "address", "gestures");
  await drive.settleMotion();
  const P = "app.main.pages.0";

  // spring back: let go, and it goes home
  const home = await drive.read(`${P}.0.stage.ball.homeX`);
  await drive.drag(`${P}.0.stage.ball`, 120, 40);
  await drive.wait(60);
  await shot(page, "springback-mid");
  expect(Math.abs((await drive.read(`${P}.0.stage.ball.x`)) - home) > 10).toBe(true);
  await drive.settleMotion();
  expect(Math.round(await drive.read(`${P}.0.stage.ball.x`))).toBe(Math.round(home));

  // the puck: a throw coasts to where it said it would
  await drive.drag(`${P}.1.stage.puck`, 80, 10);
  await drive.settleMotion();
  const rest = await drive.read(`${P}.1.stage.puck.gx.rest`);
  expect(Math.abs((await drive.read(`${P}.1.stage.puck.x`)) - rest) < 1).toBe(true);

  // swipe to dismiss: a long throw takes a notice away
  await drive.drag(`${P}.2.stage.list.0.face`, 260, 0);
  await drive.wait(100);
  await shot(page, "dismiss-mid");
  await drive.wait(400);
  await shot(page, "dismiss-closing");
  await drive.settleMotion();
  expect((await drive.read(`${P}.2.notes.value`)).items.length).toBe(3);
  // a short drag comes back
  await drive.drag(`${P}.2.stage.list.0.face`, 40, 0);
  await drive.settleMotion();
  expect((await drive.read(`${P}.2.notes.value`)).items.length).toBe(3);

  // swipe actions: a throw left opens a row; Flag picks
  await drive.drag(`${P}.3.stage.list.0`, -140, 0);
  await drive.settleMotion();
  await shot(page, "swipe-open");
  expect(await drive.read(`${P}.3.stage.list.0.open`)).toBe(true);
  await drive.click(`${P}.3.stage.list.0._tray.Flag`);
  await drive.settleMotion();
  expect(await drive.read(`${P}.3.did`)).toBe("flag: Lunch on Friday?");

  // thrown cards
  await drive.drag(`${P}.4.stage.pile.4`, 240, 30);
  await drive.wait(120);
  await shot(page, "cards-mid");
  await drive.settleMotion();
  expect(await drive.read(`${P}.4.count`)).toBe(4);

  // the carousel: a swipe goes one page
  await drive.drag(`${P}.5.stage.deck`, -200, 0);
  await drive.settleMotion();
  expect(await drive.read(`${P}.5.page`)).toBe(1);
};
