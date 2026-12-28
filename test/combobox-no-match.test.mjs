// combobox-no-match — a Combobox's list closes when what is typed matches nothing. It used to stay
// open with no rows, a short empty popup (the airline eval, run 1). A list that offers a new choice
// keeps it. In Chrome, through declare-verify.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-combobox-no-match-");
writeFileSync(join(DIR, "pick.declare"), `App [ width = 600, height = 400,
    city: Combobox [ x = 20, y = 20, width = 240, accessibilityLabel = "City", items = ["Boston", "Berlin", "Bern"] ],
    tag: Combobox [ x = 300, y = 20, width = 240, accessibilityLabel = "Tag", creates = true, items = ["red", "green"] ] ]`);
writeFileSync(join(DIR, "probe.mjs"), `export default async ({ drive, page }) => {
  const shown = (n) => page.evaluate((n) => { const c = window.__declare.find("app")[n]; return c.list != null && c.list.visible === true && (c.list.items ?? []).length; }, n);
  const r = {};
  await drive.click("app.city"); await page.keyboard.type("Be"); await drive.settleMotion();
  r.matching = await shown("city");
  await page.keyboard.type("qz"); await drive.settleMotion();
  r.noMatch = await shown("city");
  await page.keyboard.press("Escape"); await drive.settleMotion();
  await drive.click("app.tag"); await page.keyboard.type("blue"); await drive.settleMotion();
  r.offersNew = await shown("tag");
  console.log("RESULT " + JSON.stringify(r));
};
`);

await test("a Combobox's list closes when nothing matches, and stays for a new choice it offers", () => {
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), join(DIR, "pick.declare"), "--assert", join(DIR, "probe.mjs")], { cwd: ROOT, encoding: "utf8" });
  const m = (p.stdout ?? "").match(/RESULT (.*)/);
  assert.ok(m, (p.stdout ?? "") + (p.stderr ?? ""));
  const r = JSON.parse(m[1]);
  assert.equal(r.matching, 2, "two cities match 'Be'");
  assert.equal(r.noMatch, false, "nothing matches 'Beqz': no list");
  assert.equal(r.offersNew, 1, "a list that creates keeps its one row, the new choice");
});

summarize("combobox-no-match");
