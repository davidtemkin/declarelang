// The viewer's failure line, Swatches' footer, the focus ring.
export default async ({ drive, expect, page }) => {
  await page.evaluate(() => window.__declare.find("app").desk.open({ kind: "viewer", app: "markdown", x: 300, y: 100, w: 640, h: 300, path: "docs/no-such-file.md", title: "no-such-file.md" }, null));
  await drive.waitReal(1000); await drive.settleMotion();
  await expect(page.getByText("Could not load — try again in a moment.")).toBeVisible();
  await drive.key("Mod+W"); await drive.settleMotion();
  await drive.click("app.dock.row.2"); await drive.wait(1000); await drive.settleMotion(); await drive.waitReal(3000);
  await expect(page.getByText("148 colors · served from swatches/")).toBeVisible();
  await drive.key("Mod+K"); await drive.waitReal(400);
  const bg = await page.evaluate(() => { const el = [...document.querySelectorAll("div")].find(d => d.textContent == "148 colors · served from swatches/"); let n = el; while (n && getComputedStyle(n).backgroundColor == "rgba(0, 0, 0, 0)") n = n.parentElement; return getComputedStyle(n).backgroundColor; });
  console.log("dark swatches surface", bg);
  await drive.key("Mod+K");
  await drive.key("Mod+W"); await drive.settleMotion();
  // the focus ring, by keyboard
  await page.mouse.click(60, 600);
  await drive.key("Tab");
  await drive.settleMotion();
  await page.screenshot({ path: "/tmp/dtest/ring-bar.png", clip: { x: 0, y: 0, width: 400, height: 60 } });
  await drive.key("Tab");
  await drive.wait(250);
  await page.screenshot({ path: "/tmp/dtest/ring-mid.png" });
  await drive.settleMotion();
  await page.screenshot({ path: "/tmp/dtest/ring-files.png", clip: { x: 100, y: 90, width: 400, height: 120 } });
};
