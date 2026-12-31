// test/placeholder.test.mjs — an empty field's prompt is drawn in the theme's color for it, and follows a change of
// theme, in Chrome.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".."), DIR = tempDir("placeholder");
await test("the prompt takes the theme's textInputPlaceholderColor, else its secondary text's color", () => {
  const file = join(DIR, "prompt.declare"), script = join(DIR, "prompt.mjs");
  writeFileSync(file, `class Loud extends SanFrancisco [ textInputPlaceholderColor = #CC0066 ]
App [ width = 300, height = 100, on: boolean = false, theme = { app.on ? loud : plain }, plain: SanFrancisco [ appearance = "light" ], loud: Loud [ appearance = "light" ],
    f: TextInput [ width = 200, placeholder = "Your name" ] ]`);
  writeFileSync(script, `import assert from "node:assert/strict";
export default async ({ drive, page }) => {
  const seen = () => page.evaluate(() => { const s = getComputedStyle(document.querySelector("input"), "::placeholder"); return s.color + " " + s.opacity; });
  const muted = await page.evaluate(() => { const c = window.__declare.find("app").plain.colorTextMuted; return "rgb(" + [c >> 16 & 255, c >> 8 & 255, c & 255].join(", ") + ") 1"; });
  assert.equal(await seen(), muted);
  await page.evaluate(() => { window.__declare.find("app").on = true; }); await drive.settleMotion();
  assert.equal(await seen(), "rgb(204, 0, 102) 1");
};`);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", script, "--rung=5", "--no-boot"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(p.status, 0, (p.stdout ?? "") + (p.stderr ?? ""));
});
summarize("placeholder");
