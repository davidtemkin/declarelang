// Menus and the keyboard: Tab, the bar by arrows, type-to-select, F6, shortcuts, the easter eggs, hold-⌘.
import { recs, front, shot } from "./helpers.mjs";
const focusIs = (page) => page.evaluate(() => { const f = window.__declare.find("app").focusedView; let n = f, s = []; while (n && n.parent) { s.push(n.constructor.name); n = n.parent; } return s.reverse().join(">"); });
export default async ({ drive, expect, page }) => {
  // A-5: File drops below its title; tracking onto Edit
  await drive.click("app.bar.row.2");
  expect(await drive.read("app.bar.openId")).toBe("file");
  const menuY = await drive.read("app.bar.menu.y");
  expect(Math.round(menuY)).toBe(32 - 4 + 4);      // the title's bottom (28) + 4
  await drive.hover("app.bar.row.3");
  expect(await drive.read("app.bar.openId")).toBe("edit");
  expect(await page.evaluate(() => window.__declare.find("app.bar.menu").items.filter((r) => !r.divider).every((r) => r.enabled == false))).toBe(true);
  await drive.key("Escape");
  expect(await drive.read("app.bar.menu.shown")).toBe(false);
  // A-7: keyboard only
  await page.mouse.click(60, 600);
  await drive.key("Tab");
  expect(await focusIs(page)).toContain("MenuBar");
  await drive.key("ArrowRight"); await drive.key("ArrowRight"); await drive.key("ArrowDown");
  expect(await drive.read("app.bar.openId")).toBe("file");
  await drive.key("ArrowDown"); await drive.key("ArrowDown");
  await drive.key("ArrowRight");
  expect(await drive.read("app.bar.openId")).toBe("edit");
  await drive.key("ArrowLeft");
  expect(await drive.read("app.bar.openId")).toBe("file");
  await drive.key("Escape");
  expect(await drive.read("app.bar.menu.shown")).toBe(false);
  expect(await focusIs(page)).toContain("MenuBar");
  await drive.key("ArrowLeft"); await drive.key("ArrowLeft"); await drive.key("Enter");
  expect(await drive.read("app.bar.openId")).toBe("brand");
  await drive.type("d");
  await shot(page, "k-brand-d");
  await drive.type("d");
  await shot(page, "k-brand-dd");
  await drive.key("Escape");
  // A-54: Tab into Files, F6 to the note, the dock, round to the bar
  await drive.key("Tab");
  expect(await focusIs(page)).toContain("FilesWin");
  await drive.key("ArrowDown");
  expect((await recs(page)).find((w) => w.id == 2).sel).toEqual(["Guide"]);
  await drive.key("F6");
  expect(await front(page)).toBe(1);
  await drive.key("F6");
  expect(await focusIs(page)).toContain("DockIcon");
  await drive.key("ArrowRight");
  await drive.key("F6");
  expect(await focusIs(page)).toContain("MenuBar");
  // A-9, A-11: shortcuts
  await drive.key("Mod+K");
  expect(await drive.read("app.dark")).toBe(true);
  await drive.key("Mod+K");
  expect(await drive.read("app.dark")).toBe(false);
  await drive.click((await page.evaluate(() => "app.winLayer." + window.__declare.find("app").desk.value.wins.findIndex((w) => w.id == 2))) + ".win.chrome");
  expect(await front(page)).toBe(2);
  const n0 = (await recs(page)).length;
  await drive.key("Mod+N"); await drive.settleMotion();
  expect((await recs(page)).at(-1).kind).toBe("files");
  expect((await recs(page)).length).toBe(n0 + 1);
  await drive.key("Mod+Q");   // Files has no Quit
  expect((await recs(page)).filter((w) => !w.closing).length).toBe(n0 + 1);
  await drive.key("Mod+W"); await drive.settleMotion();
  expect((await recs(page)).length).toBe(n0);
  expect(await front(page)).toBe(0);
  await drive.key("Mod+W"); await drive.settleMotion();
  expect((await recs(page)).length).toBe(n0);
  // A-8: with the note front, Quit Jots is there and its key works
  await drive.click("app.winLayer.0.win.veil");
  await drive.click("app.bar.row.1");
  expect(await page.evaluate(() => window.__declare.find("app.bar.menu").items.map((r) => r.label ?? "-"))).toEqual(["About Jots", "-", "Quit Jots"]);
  await drive.key("Escape");
  // A-3, A-20: the wallpaper and the easter eggs
  await page.mouse.click(60, 600);
  await drive.key("`");
  expect(await drive.read("app.seed")).toBe(8);
  await drive.key("r"); await drive.settleMotion();
  const t = await drive.read("app.winLayer.0.tilt");
  expect(Math.abs(t) > 0 && Math.abs(t) <= 30).toBe(true);
  await drive.key("Shift+R"); await drive.settleMotion();
  expect(await drive.read("app.winLayer.0.tilt")).toBe(0);
  await drive.key("s"); await drive.settleMotion();
  const s = await drive.read("app.winLayer.0.egg");
  expect(s >= 0.55 && s < 1.45).toBe(true);
  await drive.key("Shift+S"); await drive.settleMotion();
  expect(await drive.read("app.winLayer.0.egg")).toBe(1);
  // A-56: hold ⌘ alone; another key hides it
  const panel = () => page.evaluate(() => window.__declare.find("app").children.find((c) => c.constructor.name.includes("ShortcutsPanel")).shown);
  await page.keyboard.down("Meta"); await drive.wait(800);
  expect(await panel()).toBe(true);
  await page.keyboard.down("Shift");
  expect(await panel()).toBe(false);
  await page.keyboard.up("Shift"); await page.keyboard.up("Meta");
  // A-10: the Help field takes typing, and r s ` do nothing to the desktop there
  await drive.click("app.bar.row.5");
  await page.getByPlaceholder("Search").click();
  await page.keyboard.type("rs`");
  expect(await page.getByPlaceholder("Search").inputValue()).toBe("rs`");
  expect(await drive.read("app.tilted")).toBe(false);
  expect(await drive.read("app.seed")).toBe(8);
};
