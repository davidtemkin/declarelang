// hosts.mjs — the hosts a behavioural suite runs a program on, behind the driver seam
// (driver.mjs): DOM and canvas always; render=gpu with `--gpu`; the native Mac host with
// `--mac`. Requested, never inferred. One server, one Chrome, one native host for the run.
//
//   const hosts = await openHosts();
//   for (const render of hosts.renders) {
//     const d = await hosts.open(render, "apps/desktop/desktop.declare");
//     await d.drive(["click", 100, 100]);
//     … await d.ask("__declare.find('app').width") …
//     await d.close();
//   }
//   await hosts.close();

import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDeclareServer } from "../../server/create.mjs";
import { launchChrome } from "../../tools/internal/chrome.mjs";
import { hostBinary, APP_NAME, NO_HOST } from "../../mac-host/app.mjs";
import { browserDriver, gpuDriver, macDriver, macLive, requestedRenders } from "./driver.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function findChrome() {
  for (const c of [process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean))
    if (existsSync(c)) return c;
  throw new Error("no Chrome found — set PUPPETEER_EXECUTABLE_PATH");
}

/** The native host renders at a fixed 1280×800 content box, so the browsers open at the same size. */
export const W = 1280, H = 800;

export async function openHosts({ renders = requestedRenders(), suite = "hosts" } = {}) {
  let server = null, origin = process.env.DECLARE_ORIGIN ?? "";
  if (!origin) {
    const declare = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
    server = http.createServer(declare.handler).on("upgrade", declare.upgrade);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${server.address().port}`;
  }

  // the native host: asked for and not running, launch one (light, behind whatever is in use);
  // asked for and absent is an error, never a quiet skip
  let ownHost = null;
  if (renders.includes("mac")) {
    if (!macLive() && hostBinary() !== null) {
      ownHost = spawn(hostBinary(), [], { detached: true, stdio: "ignore", env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_APPEARANCE: "light" } });
      for (let i = 0; i < 150 && !macLive(); i++) await new Promise((r) => setTimeout(r, 100));
    }
    if (!macLive()) {
      if (ownHost !== null) { try { process.kill(ownHost.pid); } catch { /* gone */ } }
      if (server) server.close();
      console.error(`${suite}: --mac was requested but no native host is running.\n  DECLARE_CONTROL=1 '` +
        (hostBinary() ?? `/Applications/${APP_NAME}.app/Contents/MacOS/${APP_NAME}`) + "' &\n" + (hostBinary() === null ? "  (" + NO_HOST + ")\n" : ""));
      process.exit(2);
    }
  }

  const browser = await launchChrome({ executablePath: findChrome(), headless: true, args: ["--no-sandbox"],
    defaultViewport: { width: W, height: H, deviceScaleFactor: 1 }, protocolTimeout: 120000 });
  const mac = renders.includes("mac") ? macDriver() : null;

  /** Open `rel` (a path under the root, with its own query if any) on one renderer. `wait`
   *  false: a page that is not one program (several embedded) says when it is up itself. */
  async function open(render, rel, { wait = true } = {}) {
    const url = `${origin}/${rel}`;
    if (render === "mac") {
      await mac.open(url);
      return { ...mac, label: "mac", close: async () => {} };
    }
    const page = await browser.newPage();
    // every file fresh from the server: the platform's service worker serves nothing here
    const cdp = await page.createCDPSession();
    await cdp.send("Network.setBypassServiceWorker", { bypass: true });
    const errors = [], consoleErrors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300)); });
    const sep = url.includes("?") ? "&" : "?";
    // (DECLARE_ENGINE=1: the program on the engine — browser/boot-page.js)
    await page.goto(`${url}${sep}render=${render}${process.env.DECLARE_ENGINE === "1" ? "&engine=1" : ""}`, { waitUntil: "networkidle2", timeout: 60000 });
    if (!wait) { /* the caller waits */ }
    else if (render === "gpu") await page.waitForFunction(() => globalThis.__declareGpu?.ready === true, { timeout: 30000 });
    else await page.waitForFunction(() => globalThis.__declare !== undefined, { timeout: 30000 });
    const d = render === "gpu" ? gpuDriver(page) : browserDriver(page, render);
    await d.focus?.();
    return { ...d, errors, consoleErrors, close: () => page.close() };
  }

  async function close() {
    await browser.close();
    if (server) server.close();
    if (ownHost !== null) { try { process.kill(ownHost.pid); } catch { /* gone */ } }
  }

  return { origin, browser, renders, open, close };
}
