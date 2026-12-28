// Pictures for a person to look at: every screen a brand has, at the size
// given by DEVICE (phone or desk). Nothing is written.
import { findKind } from "./find.mjs";
const PHONE = process.env.DEVICE !== "desk";
export const device = PHONE ? { width: 390, height: 844, touch: true } : { width: 1280, height: 860, touch: false };

export default async ({ drive, page }) => {
  const brand = process.env.BRAND ?? "cadence";
  const dir = process.env.SHOTS ?? "declare-cache/tmp/agent/review";
  const tag = `${dir}/${brand}-${PHONE ? "phone" : "desk"}`;
  const shot = async (name) => { await drive.settleMotion(); await page.screenshot({ path: `${tag}-${name}.png` }); };
  await drive.set("app", "location", brand);
  await shot("1-today");
  if (PHONE) {
    // to the year as a person goes: the brand's own tab
    const yearWord = await page.evaluate(() => window.__declare.find("app").look.wYear);
    const tabs = page.getByRole("tab");
    const n = await tabs.count();
    for (let i = 0; i < n; i++) if ((await tabs.nth(i).getAttribute("aria-selected")) !== "true") { await tabs.nth(i).click(); break; }
    if ((await drive.read("app.screen")) !== "year") await drive.set("app", "screen", "year");
  }
  const surface = await findKind(page, "YearSurface");
  await drive.drag(surface, -80, 0);
  await drive.pinch(surface, 3);
  await shot("2-year");
  await drive.call("app", "openSession", "s0102");
  await shot("3-session");
  await drive.key("Escape");
  await drive.call("app", "startAdd");
  await shot("4-add");
  await drive.key("Escape");
  await drive.set("app", "brandsOpen", true);
  await shot("5-brands");
};
