// The year on a phone: it stays with the hand. A sideways drag pushes it
// through the months, two fingers pull it open, a vertical drag still scrolls
// the page; then the brand changes and the place stays as it was.
import { findKind } from "./find.mjs";
export const device = { width: 390, height: 844, touch: true };

export default async ({ drive, expect, page }) => {
  const brand = process.env.BRAND ?? "cadence";
  const other = process.env.OTHER ?? "gx";
  await drive.set("app", "location", brand);
  await drive.set("app", "screen", "year");
  await drive.settleMotion();
  await drive.call("app", "handTo", 20420, 60);
  await drive.settleMotion();
  const read = (p) => drive.read(p);
  const surface = await findKind(page, "YearSurface");
  console.log("surface:", surface);
  expect(surface != null).toBe(true);

  const s0 = await read("app.yStart");
  await drive.drag(surface, -120, 0);
  const s1 = await read("app.yStart");
  console.log("drag left:", s0, "→", s1);
  expect(s1 > s0 + 5).toBe(true);                     // later in time, with the finger

  const span0 = await read("app.ySpan");
  await drive.pinch(surface, 2);
  const span1 = await read("app.ySpan");
  console.log("pinch open:", span0, "→", span1, "|", await read("app.periodTitle"));
  expect(span1 < span0 * 0.7).toBe(true);

  const y0 = await read("app.pane.scrollY");
  const before = await read("app.yStart");
  await drive.drag(surface, 0, -200);
  console.log("vertical drag: scrollY", y0, "→", await read("app.pane.scrollY"), "start", before, "→", await read("app.yStart"));
  expect(Math.abs((await read("app.yStart")) - before) < 1).toBe(true);

  // a session on the surface, pulled open far enough, can be pressed
  await drive.pinch(surface, 2.2);
  await drive.pinch(surface, 1.8);
  console.log("pinch again:", await read("app.ySpan"), "|", await read("app.periodTitle"));
  const mark = await findKind(page, "YearMark");
  console.log("mark:", mark);
  expect(mark != null).toBe(true);
  if (mark) {
    await drive.click(mark);
    await drive.settleMotion();
    expect((await read("app.openId")) != "").toBe(true);
    await drive.key("Escape");
    await drive.settleMotion();
  }

  // the brand changes; the place does not
  const place = [await read("app.screen"), Math.round(await read("app.yStartTo")), Math.round(await read("app.ySpanTo"))];
  await drive.set("app", "brandsOpen", true);
  await drive.settleMotion();
  await page.getByRole("option", { name: new RegExp("^" + (await page.evaluate((id) => window.__declare.find("app").brandOf(id).brandName, other))) }).click();
  await drive.settleMotion();
  expect(await read("app.look.brandId")).toBe(other);
  const after = [await read("app.screen"), Math.round(await read("app.yStartTo")), Math.round(await read("app.ySpanTo"))];
  console.log("place before/after switch:", JSON.stringify(place), JSON.stringify(after));
  expect(after).toEqual(place);
};
