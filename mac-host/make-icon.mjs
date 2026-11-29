// make-icon — build Declare.icns from the desktop's own Declare Viewer glyph.
//
//   node make-icon.mjs [origin]
//
// The icon is not redrawn by hand: it is the REAL `AppGlyph` from
// apps/desktop/desktop.declare, showing the Declare Viewer app (its plate and
// its drawn mark), as the desktop's own About window shows it, captured at a
// device scale that makes its 96 points 1056 pixels, so the plate, the corner
// ratio and the mark are whatever the program says they are. Renders through
// the DOM backend, which is the reference for the other two.
//
// The AppGlyph clips to its own rounded rect, so the four corners of the capture
// hold whatever was behind it (the window). Those pixels are discarded by an
// alpha mask built from the SAME radius the program uses (edge * 0.23) rather
// than keyed out by colour, which would fringe.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import { ORIGIN as DEV_ORIGIN } from "./app.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const ORIGIN = process.argv[2] ?? DEV_ORIGIN;
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SCALE = 11;                // the About glyph's 96 points → 1056 pixels
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

const b = await launchChrome({ headless: true, args: ["--no-sandbox"] });
const p = await b.newPage();
await p.setViewport({ width: 900, height: 700, deviceScaleFactor: SCALE });
await p.goto(`${ORIGIN}/apps/desktop/desktop.declare`, { waitUntil: "networkidle0" });
await sleep(4);

// open the viewer's About window, and find its glyph's place on the page
await p.evaluate(() => {
  const app = window.__declare.find("app");
  app.launcher.openAbout(app.launcher.viewer);
});
// …once it has finished opening: nothing on the page still moving
for (let i = 0; i < 50 && await p.evaluate(() => window.__declare.moving().length > 0); i++) await sleep(0.2);
await sleep(0.5);
const box = await p.evaluate(() => {
  const app = window.__declare.find("app");
  let art = null;
  const walk = (v) => { if (art !== null || v == null) return;
    if (v.constructor?.name === "AboutWindow") { art = v.body.col.art; return; }
    for (const c of v.children ?? []) walk(c); };
  walk(app);
  let x = 0, y = 0;
  // a view's x and y are inside its parent's padding
  for (let v = art; v != null && v !== app; v = v.parent) {
    const pad = v.parent?.padding;
    x += v.x + (Array.isArray(pad) ? pad[3] : 0);
    y += v.y + (Array.isArray(pad) ? pad[0] : 0);
  }
  return { x, y, w: Math.round(art.width), h: Math.round(art.height) };
});

const raw = path.join(HERE, ".icon-art.png");
await p.screenshot({ path: raw, clip: { x: box.x, y: box.y, width: box.w, height: box.h } });
await b.close();
console.log(`  captured ${box.w}x${box.h} points at scale ${SCALE} -> ${raw}`);

// ── compose the 1024 canvas and mask the corners ────────────────────────────
// macOS rounded-rect icons are inset in the 1024 grid rather than full-bleed;
// 824/1024 is the standard proportion, which is why the icon is not scaled to
// the full canvas here.
const py = `
from PIL import Image, ImageDraw
art = Image.open(${JSON.stringify(raw)}).convert("RGBA")
S, INSET = 1024, 824
art = art.resize((INSET, INSET), Image.LANCZOS)
# the program's own corner ratio, applied at icon scale
r = int(INSET * 0.23)
mask = Image.new("L", (INSET, INSET), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, INSET - 1, INSET - 1], radius=r, fill=255)
art.putalpha(mask)
canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
canvas.paste(art, ((S - INSET) // 2, (S - INSET) // 2), art)
canvas.save(${JSON.stringify(path.join(HERE, ".icon-1024.png"))})
print("  composed 1024x1024 with alpha, artwork inset to %d" % INSET)
`;
execFileSync("python3", ["-c", py], { stdio: "inherit" });

const iconset = path.join(HERE, "Declare.iconset");
if (existsSync(iconset)) rmSync(iconset, { recursive: true });
mkdirSync(iconset);
const src = path.join(HERE, ".icon-1024.png");
for (const [px, name] of [[16, "icon_16x16"], [32, "icon_16x16@2x"], [32, "icon_32x32"],
                          [64, "icon_32x32@2x"], [128, "icon_128x128"], [256, "icon_128x128@2x"],
                          [256, "icon_256x256"], [512, "icon_256x256@2x"], [512, "icon_512x512"],
                          [1024, "icon_512x512@2x"]]) {
  execFileSync("/usr/bin/sips", ["-z", String(px), String(px), src, "--out",
                                 path.join(iconset, name + ".png")], { stdio: "ignore" });
}
execFileSync("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", path.join(HERE, "Declare.icns")]);
rmSync(iconset, { recursive: true });
rmSync(raw);
rmSync(src);
console.log("  wrote mac-host/Declare.icns");
