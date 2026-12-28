// The phone case: log a session in a few taps, see the week and the streak
// take it in, then open it and delete it.
// Run for a brand with BRAND=<id>; the controls are found by the brand's own words.
export const device = { width: 390, height: 844, touch: true };

const ENGLISH = ["cadence", "fahrplan", "gx", "zine", "fell", "sticker", "marine", "rehab"];

export default async ({ drive, expect, page }) => {
  const brand = process.env.BRAND ?? "cadence";
  await drive.set("app", "location", brand);
  await drive.settleMotion();
  const read = (p) => drive.read(p);
  const word = (w) => page.evaluate((w) => window.__declare.find("app").look[w], w);
  const counts = async () => [await read("app.sessions.weekCount"), await read("app.sessions.weekMinutes"), await read("app.sessions.streak")];

  const c0 = await counts();
  const week0 = await read("app.weekLine"), streak0 = await read("app.streakLine");
  console.log(brand, "before:", week0, "|", streak0);
  expect(c0).toEqual([2, 84, 2]);
  if (ENGLISH.includes(brand)) {
    expect(week0).toBe("2 sessions · 1h 24m");
    expect(streak0).toBe("2 days");
  }

  // one tap opens the form, already filled with the likely session
  const add = page.getByRole("button", { name: await word("wAdd"), exact: true });
  const n = await add.count();
  let opened = false;
  for (let i = 0; i < n && !opened; i++) {
    const b = add.nth(i);
    const box = await b.boundingBox();
    if (box && box.y >= 0 && box.y + box.height <= 844) {
      console.log("add control at", JSON.stringify(box));
      expect(box.y + box.height / 2 > 844 * 0.6).toBe(true);    // under the thumb
      expect(box.height >= 44).toBe(true);
      await b.click();
      opened = true;
    }
  }
  expect(opened).toBe(true);
  await drive.settleMotion();
  await expect.visible("app.addSheet.entry");
  const save = page.getByRole("button", { name: await word("wSave"), exact: true });
  const box = await save.boundingBox();
  console.log("save at", JSON.stringify(box), "|", await read("app.addSheet.entry.summary"));
  expect(box.y + box.height <= 844).toBe(true);           // no scrolling to reach it
  expect(box.y > 844 / 2).toBe(true);                      // in the thumb's half
  expect(box.height >= 44).toBe(true);

  // a second tap saves it
  await save.click();
  await drive.settleData();
  await drive.settleMotion();
  await expect.hidden("app.addSheet.entry");
  const c1 = await counts();
  console.log("after:", await read("app.weekLine"), "|", await read("app.streakLine"));
  expect(c1[0]).toBe(3);
  expect(c1[2]).toBe(3);
  if (ENGLISH.includes(brand)) {
    expect((await read("app.weekLine")).startsWith("3 sessions · ")).toBe(true);
    expect(await read("app.streakLine")).toBe("3 days");
  }

  // it is the last session now: open it and delete it
  const last = await read("app.lastRec");
  await drive.call("app", "openSession", last.id);
  await drive.settleMotion();
  await page.getByRole("button", { name: await word("wDelete"), exact: true }).click();
  await drive.settleData();
  await drive.settleMotion();
  expect(await counts()).toEqual(c0);
};
