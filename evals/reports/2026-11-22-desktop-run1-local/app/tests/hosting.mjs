// Swatches in a window (§11, §12): name up, values down, places both ways, links out, keys, popups, live thumbnails.
import { recs, front, pathOf, titleOf, boxOf, shot } from "./helpers.mjs";
export default async ({ drive, expect, page }) => {
  await drive.click("app.dock.row.2");
  await drive.wait(1000); await drive.settleMotion(); await drive.waitReal(3000);
  const id = await front(page);
  let W = await pathOf(page, id);
  // A-46, A-47
  expect(await drive.read(W + ".win.title")).toBe("Swatches");
  await expect(page.getByText("148 colors · served from swatches/")).toBeVisible();
  expect([await drive.read(W + ".canBack"), await drive.read(W + ".canForward")]).toEqual([false, false]);
  // A-50: typing rs in the filter is the program's
  await page.getByPlaceholder("Filter").click();
  await page.keyboard.type("rs");
  expect([await drive.read("app.tilted"), await drive.read("app.scaled")]).toEqual([false, false]);
  await page.keyboard.press("Escape");
  expect(await page.getByPlaceholder("Filter").inputValue()).toBe("");
  // A-48: scroll the list, open a color, then a nearest color; back, back, forward
  const b = await boxOf(page, W);
  await page.mouse.move(b.x + 300, b.y + 300);
  await page.mouse.wheel({ deltaY: 2000 });
  await drive.waitReal(800);
  await page.mouse.click(b.x + 300, b.y + 300);
  await drive.waitReal(800);
  const first = await drive.read(W + ".win.title");
  expect(first == "Swatches").toBe(false);
  await page.getByText("Nearest colors").waitFor();
  await page.mouse.click(b.x + 60, b.y + 35 + 40 + 24 + 160 + 16 + 40 + 72 + 40 + 14);
  await drive.waitReal(800);
  const second = await drive.read(W + ".win.title");
  expect(second == first || second == "Swatches").toBe(false);
  await drive.click(W + ".win.chrome.arrows.back"); await drive.waitReal(800);
  expect(await drive.read(W + ".win.title")).toBe(first);
  await drive.click(W + ".win.chrome.arrows.back"); await drive.waitReal(1200);
  expect(await drive.read(W + ".win.title")).toBe("Swatches");
  await shot(page, "h-back-to-list");     // the list as it was scrolled
  expect(await drive.read(W + ".canBack")).toBe(false);
  await drive.click(W + ".win.chrome.arrows.forward"); await drive.waitReal(800);
  expect(await drive.read(W + ".win.title")).toBe(first);
  // A-50: ⌘F from a color page: the list, the filter focused
  await drive.key("Mod+F"); await drive.waitReal(600);
  expect(await drive.read(W + ".win.title")).toBe("Swatches");
  await page.keyboard.type("rebecca");
  await drive.waitReal(300);
  await page.getByText("rebeccapurple", { exact: true }).click({ force: true });
  await drive.waitReal(800);
  expect(await drive.read(W + ".win.title")).toBe("rebeccapurple");
  // A-49: a separate window, titled palette until it reports; Show in Swatches; MDN
  await page.getByText("Open in a separate window").click({ force: true });
  await drive.wait(50);
  let r = await recs(page);
  expect([r.at(-1).program, r.at(-1).app]).toEqual(["extra/palette", "swatches"]);
  expect(["palette", "rebeccapurple"]).toContain(r.at(-1).title);   // "palette" until the program reports its name
  await drive.waitReal(3000); await drive.settleMotion();
  const pid = r.at(-1).id;
  expect(await titleOf(page, pid)).toBe("rebeccapurple");
  await page.getByText("Show in Swatches").last().click({ force: true });
  await drive.waitReal(800);
  expect(await front(page)).toBe(id);
  // A-47: appearance re-themes every Swatches window
  await drive.key("Mod+K"); await drive.waitReal(500);
  const dark = await page.evaluate(() => [...document.querySelectorAll("[data-declare-slot]")].map((el) => { const c = el.__childApp; return c ? c.dark : null; }));
  expect(dark.every((d) => d === true)).toBe(true);
  await drive.key("Mod+K");
  // A-51: at minimum height the Sort menu hangs below the window
  expect(await front(page)).toBe(id);
  await drive.key("Mod+F"); await drive.waitReal(500);
  W = await pathOf(page, id);     // the stack has changed since
  const r2 = await boxOf(page, W);
  await page.mouse.move(r2.x + r2.w / 2, r2.y + r2.h + 3); await page.mouse.down();
  await page.mouse.move(r2.x + r2.w / 2, r2.y + 20, { steps: 6 }); await page.mouse.up();
  await drive.settleMotion();
  expect(await drive.read(W + ".recH")).toBe(120);
  await page.getByText("Sort: Name ▾").click({ force: true });
  await drive.waitReal(300);
  await shot(page, "h-sort-min");
  const menuBottom = await page.evaluate(() => { const m = [...document.querySelectorAll("[role=menu]")].at(-1); const r = m.getBoundingClientRect(); return r.bottom; });
  expect(menuBottom > r2.y + 120).toBe(true);
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  await drive.waitReal(300);
  await expect(page.getByText("Sort: Hue ▾")).toBeVisible();
  // A-52: in a background Swatches window, the first click only raises
  await drive.click("app.dock.row.3"); await drive.settleMotion();   // the note forward
  const pb = await boxOf(page, await pathOf(page, pid));
  await page.mouse.click(pb.x + pb.w - 20, pb.y + pb.h - 30);   // a list row only this window covers
  await drive.waitReal(400);
  expect(await front(page)).toBe(pid);
  expect(await titleOf(page, pid)).toBe("rebeccapurple");
  // A-41, A-43: minimize the palette window; the thumbnail is live
  await drive.click((await pathOf(page, pid)) + ".win.chrome.lights.1");
  await drive.settleMotion();
  const tile = await drive.read((await pathOf(page, pid)) + ".tile");
  expect([Math.round(tile.w), Math.round(tile.h)]).toEqual([64, 41]);
  expect(await drive.read((await pathOf(page, pid)) + ".badge.visible")).toBe(true);
  await drive.key("Mod+K"); await drive.waitReal(400);
  await shot(page, "h-thumb-dark");
  await drive.key("Mod+K");
  // A-45: Quit Swatches closes its windows, minimized ones too
  await drive.click("app.dock.row.2"); await drive.settleMotion();
  await drive.key("Mod+Q"); await drive.settleMotion();
  expect((await recs(page)).filter((w) => w.app == "swatches").length).toBe(0);
};
