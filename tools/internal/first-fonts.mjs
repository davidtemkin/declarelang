// first-fonts — which web font files a program's first look asks for, found by building that look with
// no page: a child process of its own (declarec.mjs firstFonts), since it runs the program's code.
//
//   stdin: the program, as JSON      last line out: ["https://…/face.woff2", …]
//
// A font loads when text first reaches it (runtime classes/font.ts), so what the first look needs is
// asked of the first look, not read off the program: a face another theme uses, or a page not yet
// opened, is not in it. Asked at a desktop's size and a phone's; a face is given only if both want it.
import { readFileSync } from "node:fs";
import { instantiate, settle, HeadlessBackend, provideMeasurer } from "../../runtime/dist/index.js";
import { setFontHost } from "../../runtime/dist/font-loading.js";
import { provideTransport } from "../../runtime/dist/data.js";
import { provideAssetBase } from "../../runtime/dist/asset-base.js";

const json = readFileSync(0, "utf8"), base = process.argv[2];
const never = new Promise(() => {});
const asked = new Set();
// (every family a list names before a web font counts as one this machine has — a width of its own is
// how that is told, font-loading.ts — so a face that only stands in where a system font is missing is
// not asked for on the machines that have it)
provideMeasurer({ font: "", letterSpacing: "0px", measureText(s) { return { width: String(s).length * 8 + this.font.length, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4, actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 0 }; } });
provideTransport(() => never);   // nothing is fetched: what the look shows before its data
provideAssetBase(base);
setFontHost({ load: (_family, src) => { for (const m of src.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) asked.add(m[1]); return never; },
  add() {}, remove() {}, setTimeout: () => 0, clearTimeout() {}, available: () => true });
console.log = console.info = console.warn = console.error = () => {};
let both = null;
for (const [width, height] of [[1280, 800], [390, 844]]) {
  asked.clear();
  const app = instantiate(JSON.parse(json));
  if (!app.$given?.("width")) { try { app.width = width; app.height = height; } catch { /* the program sizes itself */ } }
  app.$attach(new HeadlessBackend(), null); settle();
  await new Promise((r) => setTimeout(r, 30));
  both = both === null ? [...asked] : both.filter((u) => asked.has(u));
}
process.stdout.write("\n" + JSON.stringify(both) + "\n", () => process.exit(0));
