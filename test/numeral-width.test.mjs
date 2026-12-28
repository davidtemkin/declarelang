// numeral-width — `numeralWidth = tabular` reaches the page: digits of one width, measured and
// painted, in the system face by either of its names.
import http from "node:http";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { scratchDir } from "../tools/internal/scratch.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(scratchDir("tests"), "numeral-width");
mkdirSync(DIR, { recursive: true });
const FACES = { ui: "system-ui", apple: "-apple-system" };
const texts = Object.entries(FACES).flatMap(([n, f]) => ["regular", "bold"].flatMap((w) => ["1111111111", "0000000000"].map((t, i) =>
  `${n}${w}${i}: Text [ fontFamily = ["${f}"], fontWeight = ${w}, fontSize = 24, numeralWidth = tabular, text = "${t}" ]`)));
writeFileSync(join(DIR, "digits.declare"), `App [ width = 600, height = 900, layout: SimpleLayout [ axis = y ], ${texts.join(",\n  ")},
  plain: Text [ fontFamily = ["system-ui"], fontSize = 24, text = "1111111111" ] ]`);
const s = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const server = http.createServer(s.handler);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await launchChrome({ headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}${DIR.slice(ROOT.length)}/digits.declare`);
  await page.waitForFunction(() => window.__app !== undefined, { timeout: 60000 });
  await page.waitForFunction(() => Math.abs(__app.uiregular0.width - __app.uiregular1.width) < 0.5, { timeout: 5000 }).catch(() => {});
  const got = await page.evaluate((names) => {
    const painted = (t) => { const e = [...document.querySelectorAll("#host *")].filter((x) => !x.childElementCount && x.textContent === t.text); return e.map((x) => { const r = document.createRange(); r.selectNodeContents(x); return r.getBoundingClientRect().width; }); };
    return { widths: Object.fromEntries(names.map((n) => [n, __app[n].width])), ones: painted(__app.uiregular0), noughts: painted(__app.uiregular1), plain: __app.plain.width };
  }, Object.keys(FACES).flatMap((n) => ["regular0", "regular1", "bold0", "bold1"].map((x) => n + x)));
  if (process.platform === "darwin") await test("numeralWidth = tabular: ones as wide as noughts, in the system face by either name, plain and bold", () => {
    for (const n of Object.keys(FACES)) for (const w of ["regular", "bold"]) assert.ok(Math.abs(got.widths[`${n}${w}0`] - got.widths[`${n}${w}1`]) < 0.5, `${FACES[n]} ${w}: ${got.widths[`${n}${w}0`]} and ${got.widths[`${n}${w}1`]}`);
    assert.ok(got.widths.uiregular0 - got.plain > 5, `wider than its plain ones (${got.plain})`);
    // painted as measured: the first texts of ones and of noughts are system-ui at its regular weight
    assert.ok(Math.abs(got.ones[0] - got.noughts[0]) < 0.5, `painted ${got.ones[0]} and ${got.noughts[0]}`);
  });
} finally { await browser.close(); server.close(); }
summarize("numeral-width");
