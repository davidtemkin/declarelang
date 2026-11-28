// Files: the tree, the path, the glide, double-clicks, folder windows, the context menu, seams, ⌘O.
import { recs, front, pathOf, frontPath, titleOf, shot } from "./helpers.mjs";
export default async ({ drive, expect, page }) => {
  let W = "app.winLayer.1", F = W + ".win.content.strip.cols";
  const fresh = async () => { await drive.key("Mod+N"); await drive.settleMotion(); W = await frontPath(page); F = W + ".win.content.strip.cols"; };
  const lastFiles = async () => (await recs(page)).filter((w) => w.kind == "files").at(-1);
  // A-21
  const top = await page.evaluate(() => window.__declare.find("app").library.value.browse.map((n) => n.name));
  expect(top).toEqual(["Language", "Guide", "Reference", "Vocabulary", "Operational"]);
  await drive.click(`${F}.0.pane.list.Reference`); await drive.wait(600);
  await drive.click(`${F}.1.pane.list.Controls`); await drive.wait(600);
  const x0 = await drive.read(W + ".win.content.strip.scrollX");
  await drive.click(`${F}.2.pane.list.Button`);
  expect(await drive.read(W + ".win.content.strip.scrollX")).toBe(x0);   // nothing moves at the click
  expect(await titleOf(page, 2)).toBe("Button");
  await drive.wait(440); await drive.waitReal(500);
  expect(await drive.read(W + ".win.content.strip.scrollX") > x0).toBe(true);   // then it glides to show the detail
  await expect(page.getByText("Class", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open" })).toBeVisible();
  await shot(page, "f-button");
  // A-23: Button opens on its inline text, titled with its name
  await page.getByRole("button", { name: "Open" }).click();
  await drive.settleMotion();
  let r = await recs(page);
  expect([r.at(-1).kind, r.at(-1).title, r.at(-1).path]).toEqual(["viewer", "Button", ""]);
  await drive.key("Mod+W"); await drive.settleMotion();
  // A-22: two clicks 600 ms apart don't open; a double-click does; on a folder, a folder window
  await fresh();
  await drive.click(`${F}.0.pane.list.Vocabulary`); await drive.wait(600);
  await drive.click(`${F}.1.pane.list.Enums`); await drive.wait(600);
  await drive.click(`${F}.1.pane.list.Enums`);
  expect((await recs(page)).filter((w) => w.kind == "viewer").length).toBe(0);
  await drive.wait(600);
  await drive.dblclick(`${F}.1.pane.list.Enums`);
  await drive.settleMotion();
  r = await recs(page);
  expect([r.at(-1).kind, r.at(-1).title]).toEqual(["viewer", "Enums"]);
  await drive.key("Mod+W"); await drive.settleMotion();
  await fresh();
  await drive.click(`${F}.0.pane.list.Reference`); await drive.wait(600);
  await drive.dblclick(`${F}.1.pane.list.Controls`);
  await drive.wait(440); await drive.waitReal(500); await drive.settleMotion();
  r = await recs(page);
  expect([r.at(-1).kind, r.at(-1).sel, r.at(-1).folderDepth]).toEqual(["files", ["Reference", "Controls"], 1]);
  expect(await titleOf(page, r.at(-1).id)).toBe("Controls");
  expect(await drive.read((await frontPath(page)) + ".win.content.strip.scrollX") > 0).toBe(true);
  await shot(page, "f-folderwin");
  await drive.key("Mod+W"); await drive.settleMotion();
  // A-23: a file opens titled with its file's name
  await fresh();
  await drive.click(`${F}.0.pane.list.Language`); await drive.wait(600);
  await drive.dblclick(`${F}.1.pane.list."The language"`);
  await drive.settleMotion();
  r = await recs(page);
  expect([r.at(-1).title, r.at(-1).path]).toEqual(["declare.md", "docs/declare.md"]);
  await drive.key("Mod+W"); await drive.settleMotion();
  // A-24: the context menu on a guide chapter, and on Button
  await fresh();
  await drive.click(`${F}.0.pane.list.Guide`); await drive.wait(600);
  await drive.click(`${F}.1.pane.list.0`); await drive.wait(600);
  await drive.click(`${F}.2.pane.list.0`, { button: "right" });
  expect(await page.evaluate((W) => window.__declare.find(W + ".rowMenu").items.map((i) => [i.label, i.enabled ?? true]), W)).toEqual([["Open", true], ["Open as Text", true]]);
  expect(await drive.read(`${F}.2.pane.list.0.menuOn`)).toBe(true);
  const selBefore = (await lastFiles()).sel;
  await page.mouse.click(60, 600);
  expect(await drive.read(W + ".rowMenu.shown")).toBe(false);
  expect((await lastFiles()).sel).toEqual(selBefore);
  // "Open as Text" opens the chapter's file
  await drive.click(`${F}.2.pane.list.0`, { button: "right" });
  await drive.click(W + '.rowMenu."Open as Text"');
  await drive.settleMotion();
  r = await recs(page);
  expect([r.at(-1).kind, r.at(-1).path.startsWith("docs/guide/")]).toEqual(["viewer", true]);
  await drive.key("Mod+W"); await drive.settleMotion();
  // A-26: the seam, 150 to 460, and deeper columns move with it
  await fresh();
  await drive.click(`${F}.0.pane.list.Language`);
  await drive.drag(W + ".win.content.strip.seams.0", 80, 0);
  expect(await drive.read(`${F}.0.width`)).toBe(330);
  expect(await drive.read(`${F}.1.x`)).toBe(330);
  await drive.drag(W + ".win.content.strip.seams.0", 400, 0);
  expect(await drive.read(`${F}.0.width`)).toBe(460);
  await drive.drag(W + ".win.content.strip.seams.0", -600, 0);
  expect(await drive.read(`${F}.0.width`)).toBe(150);
  // A-27: ⌘O on a folder, then on a document
  await drive.click(`${F}.0.pane.list.Vocabulary`);
  await drive.key("Mod+O"); await drive.settleMotion();
  r = await recs(page);
  expect([r.at(-1).kind, r.at(-1).sel]).toEqual(["files", ["Vocabulary"]]);
  await drive.key("Mod+W"); await drive.settleMotion();
  await fresh();
  await drive.click(`${F}.0.pane.list.Vocabulary`); await drive.wait(600);
  await drive.click(`${F}.1.pane.list.Enums`);
  await drive.key("Mod+O"); await drive.settleMotion();
  r = await recs(page);
  expect([r.at(-1).kind, r.at(-1).title]).toEqual(["viewer", "Enums"]);
  await drive.key("Mod+W"); await drive.settleMotion();
  // A-25: by keyboard — into the first column, ↓, → drills, ← returns, Enter opens
  await fresh();
  await drive.click(`${F}.0.pane.list.Reference`);
  await drive.key("ArrowRight");
  expect((await lastFiles()).sel).toEqual(["Reference", "Language forms"]);
  await drive.key("ArrowLeft");
  expect((await lastFiles()).sel).toEqual(["Reference", "Language forms"]);
  await drive.key("ArrowRight");
  await drive.key("ArrowDown");
  await drive.key("ArrowRight");
  await drive.key("Enter");
  await drive.settleMotion();
  r = await recs(page);
  expect(r.at(-1).kind).toBe("viewer");
};
