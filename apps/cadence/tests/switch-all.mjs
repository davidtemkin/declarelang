// The switcher, walked through all twelve brands by tapping, on a phone, from
// the year with a window pulled open: each switch keeps the place, and a page
// error anywhere fails the run.
export const device = { width: 390, height: 844, touch: true };
const ORDER = ["cadence", "fahrplan", "gx", "rotulo", "hanko", "zine", "fell", "maison", "sticker", "marine", "rehab", "kav", "zellij", "cadence"];

export default async ({ drive, expect, page }) => {
  await drive.set("app", "screen", "year");
  await drive.call("app", "glideTo", 20380, 30);
  await drive.settleMotion();
  const place = async () => [await drive.read("app.screen"), Math.round(await drive.read("app.yStart")), Math.round(await drive.read("app.ySpan"))];
  const p0 = await place();
  for (const id of ORDER.slice(1)) {
    const name = await page.evaluate((id) => window.__declare.find("app").brandOf(id).brandName, id);
    await page.getByRole("button", { name: "Brands", exact: true }).first().click();
    await drive.settleMotion();
    await page.getByRole("option", { name: new RegExp("^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " — ") }).click();
    await drive.settleMotion();
    expect(await drive.read("app.look.brandId")).toBe(id);
    expect(await place()).toEqual(p0);
    console.log("→", id, "|", await drive.read("app.weekLine"), "|", await drive.read("app.periodTitle"));
  }
};
