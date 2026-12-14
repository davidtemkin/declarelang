// node bench/harness/network.mjs [--apps homepage,docs] [--runs 3] [--nobuild] — production builds over a
// real-shaped network: compressed as a host serves them, through a throttled connection (a slow phone
// link and a fast one), loaded cold in a fresh context each run. Each app as built, and with the fonts
// and images it fetches at startup preloaded from its HTML. Per load: first paint, the program drawn,
// fonts done (its text in its own faces), everything done.
import { execFileSync } from "node:child_process";
import http from "node:http";
import zlib from "node:zlib";
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chrome, median } from "./lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "bench/dist/net");
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const APPS = opt("--apps", "homepage,docs,weather,birds,sampler").split(",");
const RUNS = Number(opt("--runs", "3"));
const NETS = {
  slow: { latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 0.75e6 / 8 },   // a slow phone link
  fast: { latency: 40, downloadThroughput: 10e6 / 8, uploadThroughput: 5e6 / 8 },
  far: { latency: 300, downloadThroughput: 20e6 / 8, uploadThroughput: 10e6 / 8 },     // fast, but far away
};
const NET_PICK = opt("--nets", "slow,fast,far").split(",");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".md": "text/markdown", ".declare": "text/plain",
  ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".wasm": "application/wasm" };
const COMPRESS = new Set([".html", ".js", ".json", ".md", ".declare", ".css", ".svg"]);

// ── build: as built, and the same with its startup fetches preloaded ─────────────
function build(app) {
  const dir = path.join(OUT, app);
  if (!argv.includes("--nobuild")) {
    mkdirSync(dir, { recursive: true });
    execFileSync("node", [path.join(ROOT, "tools/declarec.mjs"), path.join(ROOT, "apps", app, `${app}.declare`), "-o", path.join(dir, "base"), "--quiet"], { stdio: "inherit" });
  }
  return dir;
}

// ── serve: compressed, as a host would ───────────────────────────────────────────
function serve() {
  const cache = new Map();
  const server = http.createServer((req, res) => {
    let f = path.join(OUT, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (existsSync(f) && statSync(f).isDirectory()) f = path.join(f, "index.html");
    if (!f.startsWith(OUT) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
    const ext = path.extname(f), gz = COMPRESS.has(ext) && /gzip/.test(req.headers["accept-encoding"] ?? "");
    let body = readFileSync(f);
    if (gz) { const k = f + ":" + statSync(f).mtimeMs; body = cache.get(k) ?? (cache.set(k, zlib.gzipSync(body, { level: 9 })), cache.get(k)); }
    res.writeHead(200, { "content-type": TYPES[ext] ?? "application/octet-stream", "cache-control": "no-store", ...(gz ? { "content-encoding": "gzip" } : {}) });
    res.end(body);
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

/** One cold load: timings from navigation, ms. */
async function load(browser, url, net) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const cdp = await page.createCDPSession();
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  if (net) await cdp.send("Network.emulateNetworkConditions", { offline: false, ...net });
  await page.goto(url, { waitUntil: "load", timeout: 120000 });
  await page.waitForFunction(() => (window.__app?.width ?? 0) > 0, { timeout: 120000, polling: 20 });
  const drawn = await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now())))));
  // quiet: no resource has finished for a second
  let last = -1;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const n = await page.evaluate(() => performance.getEntriesByType("resource").length);
    if (n === last) break; last = n;
  }
  const t = await page.evaluate(() => {
    const res = performance.getEntriesByType("resource");
    const end = (f) => Math.max(0, ...res.filter(f).map((e) => e.responseEnd));
    return {
      firstPaint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? NaN,
      fonts: end((e) => /\.woff2?(\?|$)/.test(e.name)),
      all: end(() => true),
      fetched: res.filter((e) => /\.(woff2?|png|jpe?g|webp|svg)(\?|$)/.test(e.name)).map((e) => ({ url: new URL(e.name).pathname, start: e.startTime, end: e.responseEnd, kind: /woff/.test(e.name) ? "font" : "image" })),
    };
  });
  await ctx.close();
  return { drawn, ...t };
}

const browser = await chrome();
const { server, base } = await serve();
try {
  for (const app of APPS) {
    const dir = build(app);
    // what it fetches at startup (a fast, unthrottled load): before it is drawn, and within its first second after
    const probe = await load(browser, `${base}/${app}/base/`, null);
    const early = probe.fetched.filter((f) => f.start <= probe.drawn + 1000 && (!argv.includes("--fonts-only") || f.kind === "font"));
    mkdirSync(path.join(dir, "pre"), { recursive: true });
    execFileSync("cp", ["-R", path.join(dir, "base") + "/.", path.join(dir, "pre")]);
    const baseHref = `/${app}/base/`;
    const links = early.map((f) => {
      const href = path.posix.relative(baseHref, f.url);
      return f.kind === "font" ? `<link rel="preload" as="font" type="font/woff2" href="${href}" crossorigin>` : `<link rel="preload" as="image" href="${href}">`;
    }).join("\n");
    const html = readFileSync(path.join(dir, "base/index.html"), "utf8").replace(/(<meta name="viewport"[^>]*>\n)/, `$1${links}\n`);
    writeFileSync(path.join(dir, "pre/index.html"), html);
    console.log(`${app}: preloads ${early.length} (${early.filter((f) => f.kind === "font").length} fonts, ${early.filter((f) => f.kind === "image").length} images)`);
    for (const [netName, net] of Object.entries(NETS).filter(([n]) => NET_PICK.includes(n))) {
      const res = { base: [], pre: [] };
      for (let r = 0; r < RUNS; r++) for (const arm of r % 2 ? ["pre", "base"] : ["base", "pre"]) res[arm].push(await load(browser, `${base}/${app}/${arm}/`, net));
      const f = (arm, k) => median(res[arm].map((x) => x[k])).toFixed(0).padStart(5);
      console.log(`  ${netName.padEnd(5)} first paint ${f("base", "firstPaint")} → ${f("pre", "firstPaint")}   drawn ${f("base", "drawn")} → ${f("pre", "drawn")}   fonts done ${f("base", "fonts")} → ${f("pre", "fonts")}   all done ${f("base", "all")} → ${f("pre", "all")} ms`);
    }
  }
} finally { await browser.close(); server.close(); }
