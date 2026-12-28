// "Layouts that move": rows arrive and leave, a list reorders and is dragged,
// a grid filters, the arrangement switches, masonry reflows.
const SHOTS = process.env.MOTION_SHOTS ?? "";
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
export default async ({ drive, expect, page }) => {
  await drive.set("app.location", "address", "layouts");
  await drive.settleMotion();
  const P = "app.main.pages.0";

  // rows arrive and leave
  await drive.click(`${P}.0.stage."Add a row"`);
  await drive.wait(120);
  await shot(page, "rows-arriving");
  await drive.settleMotion();
  expect((await drive.read(`${P}.0.rows.value`)).items.length).toBe(4);
  await drive.click(`${P}.0.stage.list.0.row.2`);
  await drive.wait(120);
  await shot(page, "rows-leaving");
  await drive.settleMotion();
  expect((await drive.read(`${P}.0.rows.value`)).items.length).toBe(3);

  // a list that reorders
  await drive.click(`${P}.1.stage.bar.Sort`);
  await drive.wait(150);
  await shot(page, "reorder-mid");
  await drive.settleMotion();
  expect((await drive.read(`${P}.1.rows.value`)).items.map((r) => r.label).join(",")).toBe("Earth,Mercury,Neptune,Saturn,Venus");

  // drag to reorder: the first row down past two others
  await drive.press(`${P}.2.stage.0.0`);
  await drive.moveBy(0, 30);
  await drive.moveBy(0, 70);
  await shot(page, "drag-lifted");
  await drive.release();
  await drive.settleMotion();
  expect((await drive.read(`${P}.2.rows.value`)).items[0].label).toBe("Find the photographs");

  // a grid that filters
  await drive.click(`${P}.3.stage.0.Warm`);
  await drive.wait(160);
  await shot(page, "filter-mid");
  await drive.settleMotion();
  expect((await drive.read(`${P}.3.shown.value`)).items.length).toBe(4);
  await shot(page, "filter-done");

  // grid to list
  await drive.click(`${P}.4.stage.0.List`);
  await drive.wait(200);
  await shot(page, "switch-mid");
  await drive.settleMotion();
  await shot(page, "switch-done");
};
