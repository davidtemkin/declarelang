// "Scrolling": a header that collapses, parallax, a progress bar, reveals, cards and covers the
// scroll changes, headings that stay, a snapping shelf. What the scroll moves is run by the
// browser as it scrolls; the program's values follow the last reported scroll.
const SHOTS = process.env.MOTION_SHOTS ?? "";
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
export default async ({ drive, expect, page }) => {
  await drive.set("app.location", "address", "scrolling");
  await drive.settleMotion();
  const P = "app.main.pages.0";
  // the header: past 60 of scroll the title is small and centered, the background a strip
  await drive.wheel(`${P}.0.stage.pane`, 120);
  await drive.settleMotion();
  expect(await drive.read(`${P}.0.stage.pane.bar.title.scale`)).toBe(0.57);
  expect(await drive.read(`${P}.0.stage.pane.bar.bg.scaleY`)).toBe(0.44);
  // parallax: half the scroll
  await drive.wheel(`${P}.1.stage.pane`, 140);
  await drive.settleMotion();
  expect(await drive.read(`${P}.1.stage.pane.back.y`)).toBe(70);
  // the progress bar: full at the end of the scroll
  await drive.wheel(`${P}.2.stage.pane`, 5000);
  await drive.settleMotion();
  expect(await drive.read(`${P}.2.stage.pane.strip.bar.scaleX`)).toBe(1);
  await drive.wheel(`${P}.3.stage.pane`, 260);
  await drive.wheel(`${P}.4.stage.pane`, 200);
  await drive.wheel(`${P}.5.stage.shelf`, 230);
  await drive.wait(200);
  await shot(page, "reveal-mid");
  await drive.settleMotion();
  // the headings: 300 down is inside the second section, whose heading stays at the pane's top
  await drive.wheel(`${P}.6.stage.pane`, 300);
  await drive.settleMotion();
  await shot(page, "scrolling");
  const held = await page.evaluate((path) => {
    const pane = window.__declare.find(path);
    const secs = pane.children.filter((k) => k.heading !== undefined);
    const paneTop = pane.$surface.element.getBoundingClientRect().top;
    return secs.map((s) => Math.round(s.heading.$surface.element.getBoundingClientRect().top - paneTop));
  }, `${P}.6.stage.pane`);
  // the second section's heading is held at the pane's top
  expect(held[1]).toBe(0);
};
