// Open the Viewer from the dock in the DOM renderer and shoot all three modes,
// so the native rendering of each can be held against the reference.
//
// Model coordinates are CSS pixels here (no title bar, no device scaling), so
// the same numbers the control channel takes apply directly.
import puppeteer from "puppeteer-core";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { writeFileSync } from "node:fs";
import { ORIGIN, MAC_SCRATCH } from "./app.mjs";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const b = await launchChrome({ executablePath: CHROME, headless: true,
  args: ["--no-sandbox", "--force-device-scale-factor=2"],
  defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 2 } });
const p = await b.newPage();
p.on("console", (m) => { const t = m.text(); if (/error|Error/.test(t)) console.log("  page:", t.slice(0, 120)); });
await p.goto(`${ORIGIN}/apps/desktop/desktop.declare?render=dom`, { waitUntil: "networkidle0" });
await new Promise((r) => setTimeout(r, 2500));

// the [ ] icon in the dock — hover first, as the dock magnifies on rollover
await p.mouse.move(497, 700);
await new Promise((r) => setTimeout(r, 300));
await p.mouse.click(497, 735);
await new Promise((r) => setTimeout(r, 12000));

const shoot = async (name) => {
  writeFileSync(`${MAC_SCRATCH}/dom-${name}.png`,
    Buffer.from(await p.screenshot({ encoding: "base64" }), "base64"));
  console.log(`shot ${MAC_SCRATCH}/dom-${name}.png`);
};

await shoot("reader");
await p.mouse.click(609, 160); await new Promise((r) => setTimeout(r, 2500));
await shoot("source");
await p.mouse.click(689, 160); await new Promise((r) => setTimeout(r, 4000));
await shoot("edit");

await b.close();
