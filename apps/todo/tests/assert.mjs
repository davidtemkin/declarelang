// The to-do app's behaviour, driven as a person would:
//   npx declare-verify apps/todo/todo.declare --assert apps/todo/tests/assert.mjs
//
// The list holds only the lines that show, so a line is found by its record:
// a task by its title, a heading by its label. One that doesn't show isn't there.

const count = "app.main.col.top.titleRow";
const tasks = (drive) => drive.page.evaluate(() => window.__declare.find("app").tasks.all().map((t) => ({ id: t.id, done: t.done, important: t.important })));
const at = (drive, name) => drive.page.evaluate((n) => window.__declare.find("app").lines.value.lines.findIndex((l) => l.title == n || l.label == n), name);
const L = async (drive, name) => "app.main.col.list." + (await at(drive, name));
const shows = async (drive, expect, name, yes) => expect.equal((await at(drive, name)) >= 0, yes, `${name} ${yes ? "shows" : "does not show"}`);

export default async ({ drive, expect }) => {
  await drive.settleData();
  await drive.settleMotion();

  // Today: overdue and today only
  await expect.approx(await L(drive, "Reply to the venue about dates"), "height", 56, 1);
  await shows(drive, expect, "Pay the electricity bill", false);     // due next week
  await shows(drive, expect, "Later", false);                        // the heading of a group with none showing

  // Important: only flagged tasks
  await drive.set("app.location", "address", "important");
  await drive.settleMotion();
  await expect.approx(await L(drive, "Renew the car registration"), "height", 56, 1);
  await shows(drive, expect, "Reply to the venue about dates", false);

  // All
  await drive.set("app.location", "address", "all");
  await drive.settleMotion();
  await expect.approx(await L(drive, "Pay the electricity bill"), "height", 56, 1);
  await expect.text(count, "13");

  // Open a task in place, then close it
  const memo = await L(drive, "Draft the Q4 planning memo");
  await drive.click(memo + ".face.opener");
  await drive.settleMotion();
  await expect.exists(memo + ".card");
  await drive.key("Escape");
  await drive.settleMotion();
  await expect.approx(memo, "height", 56, 1);

  // Tick "Reply to the venue": it leaves Overdue for the (closed) Done group
  await drive.click((await L(drive, "Reply to the venue about dates")) + ".face.check");
  await drive.settleMotion();
  await shows(drive, expect, "Reply to the venue about dates", false);
  await expect.text(count, "12");

  // Add from the New task panel: Return adds the task and closes the panel
  await drive.click("app.toolbar.plus");
  await drive.settleMotion();
  await drive.type("Buy milk");
  await drive.key("Enter");
  await drive.settleMotion();
  await expect.text(count, "13");
  await expect.attr("app", "adding", false);

  // Delete it from its open card, and undo
  const milk = await L(drive, "Buy milk");
  await drive.click(milk + ".face.opener");
  await drive.settleMotion();
  await expect.text(milk, "Buy milk");
  await drive.click(milk + ".card.foot.0");
  await drive.settleMotion();
  await expect.text(count, "12");
  await drive.key("Meta+z");
  await drive.settleMotion();
  await expect.text(count, "13");

  // A list is a place
  await drive.set("app.location", "address", "work");
  await drive.settleMotion();
  await expect.text(count, "Work");
  await shows(drive, expect, "Renew the car registration", false);   // an errand

  // On a phone (the app loads again, fresh): a finger swipes "Call Mum" done,
  // swipes "Reply" important, and the round button opens the add sheet
  await drive.device({ width: 390, height: 844, touch: true });
  await drive.settleData();
  await drive.set("app.location", "address", "all");           // the reload kept the URL's #work
  await drive.settleMotion();
  // On a phone an unflagged row has no flag control at all, so a tap at the
  // end of the row can't flag it
  const mum = await L(drive, "Call Mum about Sunday");
  await expect.hidden(mum + ".face.flag");
  await drive.drag(mum + ".face", 160, 0);
  await drive.settleMotion();
  await expect.equal((await tasks(drive)).find((t) => t.id == 2).done, true);
  await drive.drag((await L(drive, "Reply to the venue about dates")) + ".face", -160, 0);
  await drive.settleMotion();
  await expect.equal((await tasks(drive)).find((t) => t.id == 4).important, true);

  // The round button opens the add sheet. With no name, Add can't be
  // pressed and Return adds nothing; with one, Add adds and the sheet goes.
  await drive.click("app.fabDock.fab");
  await drive.settleMotion();
  await expect.attr("app", "adding", true);
  await expect.attr("app.addSheet.entry.top.add", "disabled", true);
  await drive.click("app.addSheet.entry.top.field");    // on a phone you tap the field first
  await drive.key("Enter");
  await drive.settleMotion();
  await expect.attr("app", "adding", true);
  await drive.type("Call the bank");
  await expect.attr("app.addSheet.entry.top.add", "disabled", false);
  await drive.click("app.addSheet.entry.top.add");
  await drive.settleMotion();
  await expect.attr("app", "adding", false);
  await expect.equal((await tasks(drive)).some((t) => t.id == 17), true);
};
