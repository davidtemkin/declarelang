// test/fractional-viewport.test.mjs — an App fits a window a fractional number
// of CSS pixels tall (boot.ts wireEnvironment, `size`).
//
// At fractional display scaling (125%, 150% — Windows' usual settings) a window
// can be 937.6 CSS px tall, and `documentElement.clientHeight` rounds it UP, to
// 938. An App sized to that overflows by 0.4 px; with classic scrollbars (Windows,
// Linux) the page's bars come on, take 15 px, the App re-sizes inside them, the
// overflow goes, the bars go, and the page jiggles every frame (issue #41). The
// App must take the floor of the real viewport, and the page show no bars.
//
// `--force-device-scale-factor` makes the fractional window; `-AppleShowScrollBars
// Always` gives macOS Chrome the classic bars Windows and Linux have (elsewhere
// the flag is ignored and the bars are classic already).

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = createDeclareServer({
  mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }],
  mode: "distro",
});
const httpServer = http.createServer(server.handler).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${httpServer.address().port}`;

// window heights whose 125% viewport ends in .6 of a CSS pixel: the ones that round up
for (const windowSize of ["1920,1024", "1920,1028", "1919,1032"]) {
  await test(`an App fits a fractional window at 125% (${windowSize}), and the page shows no scrollbars`, async () => {
    const browser = await launchChrome({ headless: true, defaultViewport: null, ignoreDefaultArgs: ["--hide-scrollbars"],
      args: ["--no-sandbox", "-AppleShowScrollBars", "Always", "--force-device-scale-factor=1.25", `--window-size=${windowSize}`] });
    try {
      const page = (await browser.pages())[0] ?? await browser.newPage();
      await page.goto(`${B}/test/probe/fills-window.declare`, { waitUntil: "networkidle0" });
      await page.waitForFunction(() => globalThis.__declare?.find("app") != null, { timeout: 20000 });
      await new Promise((r) => setTimeout(r, 300));
      const st = await page.evaluate(() => new Promise((done) => {
        const a = globalThis.__declare.find("app"), de = document.documentElement;
        const sig = () => `${a.hostWidth}x${a.hostHeight} ${de.clientWidth}x${de.clientHeight}`;
        const seen = new Set(); let n = 0;
        const tick = () => {
          seen.add(sig());
          if (++n < 60) { requestAnimationFrame(tick); return; }
          done({ states: [...seen], host: [a.hostWidth, a.hostHeight], vv: [visualViewport.width, visualViewport.height],
            bars: [innerWidth - de.clientWidth, innerHeight - de.clientHeight], scrollbar: (() => {
              const d = document.createElement("div"); d.style.cssText = "width:50px;height:50px;overflow:scroll;position:absolute";
              document.body.append(d); const w = d.offsetWidth - d.clientWidth; d.remove(); return w;
            })() });
        };
        requestAnimationFrame(tick);
      }));
      assert.ok(st.scrollbar > 0, "this Chrome draws classic scrollbars, which take room — the condition the bug needs");
      assert.ok(st.vv[1] % 1 > 0.5, `the window is a fractional viewport that rounds up (${st.vv[1]})`);
      assert.ok(st.host[0] <= st.vv[0] && st.host[1] <= st.vv[1], `the App (${st.host}) fits the viewport (${st.vv})`);
      assert.deepEqual(st.bars, [0, 0], "the page shows no scrollbars");
      assert.equal(st.states.length, 1, `the size holds, frame to frame: ${st.states.join(" / ")}`);
    } finally { await browser.close(); }
  });
}

httpServer.close();
summarize("fractional-viewport");
