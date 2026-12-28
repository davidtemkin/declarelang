// Correcting a session on a phone: open yesterday's lift from Today, Correct,
// make it longer and harder, save; this week takes it in at once. The steps
// snap to five minutes, so 52 becomes 55, then 60.
export const device = { width: 390, height: 844, touch: true };

export default async ({ drive, expect, page }) => {
  const brand = process.env.BRAND ?? "cadence";
  await drive.set("app", "location", brand);
  await drive.settleMotion();
  const read = (p) => drive.read(p);
  const word = (w) => page.evaluate((w) => window.__declare.find("app").look[w], w);
  const last = await read("app.lastRec");
  const minutes0 = await read("app.sessions.weekMinutes");
  console.log("last:", JSON.stringify(last));

  // open it from Today, by its row
  const rowName = await page.evaluate((s) => {
    const app = window.__declare.find("app"), t = app.look, n = Math.round(Date.parse(s.date + "T00:00:00Z") / 86400000);
    return t.sportName(s.sport) + ", " + t.relDay(n, app.sessions.todayN) + ", " + t.dur(s.minutes);
  }, last);
  await page.getByRole("button", { name: rowName, exact: true }).first().click();
  await drive.settleMotion();
  expect(await read("app.openId")).toBe(last.id);

  // Correct: the form opens on the session's own values
  await page.getByRole("button", { name: await word("wEdit"), exact: true }).click();
  await drive.settleMotion();
  expect(await read("app.addSheet.entry.minutes")).toBe(last.minutes);
  expect(await read("app.addSheet.entry.effort")).toBe(last.effort);
  const longer = page.getByRole("button", { name: (await word("wDuration")) + ": more", exact: true });
  await longer.click(); await longer.click();                       // +10 minutes
  await page.getByRole("option", { name: "8", exact: true }).click(); // harder
  await page.getByRole("button", { name: await word("wSaveEdit"), exact: true }).click();
  await drive.settleData();
  await drive.settleMotion();
  const want = Math.round((Math.round((last.minutes + 5) / 5) * 5 + 5) / 5) * 5;
  const fixed = await read("app.lastRec");
  console.log("corrected:", JSON.stringify(fixed), "|", await read("app.weekLine"));
  expect(fixed.minutes).toBe(want);
  expect(fixed.effort).toBe(8);
  expect(await read("app.sessions.weekMinutes")).toBe(minutes0 - last.minutes + want);

};
