// The desk case from the brief's "what done looks like": read the week, push
// back through the autumn on the year, pull a stretch open, land on a session
// from October, come back, and log a forgotten ride from the keyboard — then
// remove it again.
export const device = { width: 1280, height: 860, touch: false };

export default async ({ drive, expect, page }) => {
  const brand = process.env.BRAND ?? "cadence";
  await drive.set("app", "location", brand);
  await drive.settleMotion();
  const read = (p) => drive.read(p);
  const surface = process.env.SURFACE ?? "app.stage.brand";
  const counts0 = [await read("app.sessions.weekCount"), await read("app.sessions.weekMinutes"), await read("app.sessions.streak")];
  console.log("week, minutes, streak:", counts0.join(", "));

  // the year: everything at first
  const span0 = await read("app.ySpan");
  console.log("window:", await read("app.periodTitle"), "|", await read("app.periodLine"));
  expect(span0 > 400).toBe(true);

  // squeeze toward a season and push back into the autumn
  await drive.call("app", "showSpan", 91);
  await drive.settleMotion();
  for (let i = 0; i < 6; i++) await drive.call("app", "glideBy", -0.5);
  await drive.settleMotion();
  console.log("season:", await read("app.periodTitle"), "|", await read("app.periodLine"));

  // pull it open on October with a trackpad pinch, then step with the keyboard
  await drive.call("app", "glideTo", 20362, 20);     // 2025-10-01 is day 20362
  await drive.settleMotion();
  console.log("fortnight-ish:", await read("app.periodTitle"), "|", await read("app.periodLine"));
  expect(await read("app.period.from")).toBe(20362);

  // a session from October, picked from the stretch's list
  const rows = await read("app.periodRows.value");
  const pick = rows.rows.find((s) => s.date.startsWith("2025-10")) ?? rows.rows[0];
  console.log("picking", JSON.stringify(pick));
  // its row, by the name the brand gives it
  const rowName = await page.evaluate((s) => {
    const app = window.__declare.find("app"), t = app.look, n = Math.round(Date.parse(s.date + "T00:00:00Z") / 86400000);
    return t.sportName(s.sport) + ", " + t.relDay(n, app.sessions.todayN) + ", " + t.dur(s.minutes);
  }, pick);
  console.log("row:", rowName);
  await page.getByRole("button", { name: rowName, exact: true }).first().click();
  await drive.settleMotion();
  const open = await read("app.openRec");
  console.log("opened", JSON.stringify(open));
  expect(open != null).toBe(true);
  await expect.visible("app.sessionSheet");
  await drive.key("Escape");
  await drive.settleMotion();
  expect(await read("app.openId")).toBe("");

  // yesterday's ride, forgotten: n, the keyboard, Return
  await drive.key("n");
  await drive.settleMotion();
  await expect.visible("app.addSheet.entry");
  const words = await page.evaluate(() => {
    const app = window.__declare.find("app"), t = app.look, n = app.sessions.todayN;
    return { ride: t.sportName("ride"), yesterday: t.relShort(n - 1, n), duration: t.wDuration };
  });
  console.log("words:", JSON.stringify(words));
  await page.getByRole("option", { name: words.ride, exact: true }).click();
  await page.getByRole("option", { name: words.yesterday, exact: true }).click();
  const minutes = page.getByLabel(words.duration, { exact: true });
  await minutes.fill("75");
  await minutes.press("Enter");
  await drive.settleData();
  await drive.settleMotion();
  const added = await read("app.sessions.last");
  const counts1 = [await read("app.sessions.weekCount"), await read("app.sessions.weekMinutes"), await read("app.sessions.streak")];
  console.log("after:", counts1.join(", "), "|", await read("app.weekLine"), "|", await read("app.streakLine"));
  expect((await read("app.sessions.value")).sessions.some((s) => s.date === "2026-08-04" && s.sport === "ride" && s.minutes === 75)).toBe(true);
  expect(counts1[0]).toBe(counts0[0] + 1);
  expect(counts1[1]).toBe(counts0[1] + 75);

  // and away again
  const mine = (await read("app.sessions.value")).sessions.find((s) => s.date === "2026-08-04" && s.sport === "ride" && s.minutes === 75);
  await drive.call("app", "remove", mine.id);
  await drive.settleData();
  await drive.settleMotion();
  expect(await read("app.sessions.weekCount")).toBe(counts0[0]);
};
