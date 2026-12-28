// slim-bypass — the ways around a signal, tried. A production build leaves out what runs an enter or
// exit animation when the program uses no animation class, the `Scroll` builders when no code names
// `Scroll`, and the picture queue with the Image class (compiler/src/capabilities.ts). Each program here
// reaches for one of those without giving its signal: by a plain object, by createView's props, from a
// State, by a value that names nothing. Whatever it gets, its build must do what its development page
// does — and, where the feature should work, it works.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { mkdirSync, writeFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { buildProduction } from "../tools/declarec.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { runDir } from "../tools/internal/scratch.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = runDir("slim-bypass"), AT = "/" + path.relative(ROOT, DIR).split(path.sep).join("/") + "/";
mkdirSync(DIR, { recursive: true });
const PIC = AT + "pic.svg";
writeFileSync(path.join(DIR, "pic.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const PANE = (head, rest = "") => `App [ width = 300, height = 300, fill = white,
    pane: View [ width = 300, height = 300, scrolls = y,
        tall: View [ width = 300, height = 2000, fill = #DDDDDD ],
        head: View [ y = 20, width = 300, height = 40, fill = #FF0000${head} ]
        ]${rest}
    ]`;
const STAYS = `{ kind: "stays" as const, edge: "top", within: null, inset: 0, onTop: true }`;
// a pane scrolled to 300: where the red view is, and how strongly it is drawn
const SCROLLED = async (p) => {
  await p.evaluate(() => { [...document.querySelectorAll("*")].find((e) => e.scrollHeight > e.clientHeight + 500 && /auto|scroll/.test(getComputedStyle(e).overflowY)).scrollTop = 300; });
  await wait(300);
  return p.evaluate(() => [...document.querySelectorAll("*")].filter((e) => getComputedStyle(e).backgroundColor === "rgb(255, 0, 0)").map((e) => ({ top: Math.round(e.getBoundingClientRect().top), opacity: +Number(getComputedStyle(e).opacity).toFixed(2) })));
};
// `app.on` turned false, and true again: is the red view on screen each time
const SHOWN = (p) => p.evaluate(() => [...document.querySelectorAll("*")].filter((e) => getComputedStyle(e).backgroundColor === "rgb(255, 0, 0)" && e.checkVisibility()).length);
const TURNED = async (p) => {
  const out = [await SHOWN(p)];
  for (const on of [false, true]) { await p.evaluate((on) => { window.__app.on = on; }, on); await wait(300); out.push(await SHOWN(p)); }
  return out;
};
// the same, and what the attribute holds: the case is no case if the value was never taken
const TOOK = async (p) => [await p.evaluate(() => { const v = window.__app.v.exitAnimation; return v === null ? "null" : typeof v; }), ...await TURNED(p)];
const HELD = async (p) => { await p.evaluate(() => { window.__app.on = false; }); await wait(300); const during = await SHOWN(p); await wait(2000); return [during, await SHOWN(p)]; };
const RED = "width = 100, height = 40, fill = #FF0000";
const moved = [{ top: 20 - 300, opacity: 1 }];

/** name, source, what is done and seen, what is expected (null: only that the two agree), modules that must be out, and in */
const CASES = [
  ["no scroll behavior: the view goes with its pane", PANE(""), SCROLLED, moved, ["scroll-value"], ["scroll-behavior"]],
  ["a scroll behavior set by a script as a plain object", PANE("", `,\n    onInit() { const b = ${STAYS}; app.pane.head.scrollBehavior = b }`), SCROLLED, [{ top: 0, opacity: 1 }], ["scroll-value"], ["scroll-behavior"]],
  ["a scroll behavior as a plain object in a State", PANE(`,\n            State [ applied = true, scrollBehavior = { (${STAYS}) as any } ]`), SCROLLED, [{ top: 0, opacity: 1 }], ["scroll-value"], ["scroll-behavior"]],
  ["a scroll behavior as a plain object in createView's props", PANE(", visible = false", `,\n    onInit() { app.pane.createView("View", { y: 20, width: 300, height: 40, fill: 0xFF0000, scrollBehavior: ${STAYS} }) }`), async (p) => (await SCROLLED(p)).filter((r) => r.top !== 0 || r.opacity !== 1).length < 2 ? SCROLLED(p) : null, null, ["scroll-value"], ["scroll-behavior"]],
  ["a change with the scroll as a plain object", PANE("", `,\n    onInit() { const b = { kind: "changes" as const, keyed: "scrollY", entries: [{ key: 0, values: { opacity: 1 }, easing: null }, { key: 100, values: { opacity: 0.25 }, easing: null }], of: null, over: null }; app.pane.head.scrollBehavior = b }`), SCROLLED, [{ top: -280, opacity: 0.25 }], ["scroll-value"], ["scroll-behavior"]],
  ["the bare word ignores", PANE(", scrollBehavior = ignores"), SCROLLED, [{ top: 20, opacity: 1 }], ["scroll-value"], ["scroll-behavior", "scroll-token"]],
  ["Scroll named: its builders are aboard", PANE(`, scrollBehavior = { Scroll.stays("top") }`), SCROLLED, [{ top: 0, opacity: 1 }], [], ["scroll-value", "scroll-behavior"]],

  ["exitAnimation null, written", `App [ on: boolean = true, View [ ${RED}, visible = { app.on }, exitAnimation = { app.on ? null : null } ] ]`, TURNED, [1, 0, 1], ["engine/exit"], []],
  ["enterAnimation and exitAnimation null, set by a script", `App [ on: boolean = true, v: View [ ${RED}, visible = { app.on } ], onInit() { app.v.exitAnimation = null; app.v.enterAnimation = null } ]`, TURNED, [1, 0, 1], ["engine/exit"], []],
  ["an exit named by a string that names nothing, from a script", `App [ on: boolean = true, pick: any = null, v: View [ ${RED}, visible = { app.on }, exitAnimation = { app.pick } ], onInit() { app.pick = "fade" } ]`, TOOK, ["string", 1, 0, 1], ["engine/exit"], []],
  ["an exit set to an object that is no animation", `App [ on: boolean = true, pick: any = null, v: View [ ${RED}, visible = { app.on }, exitAnimation = { app.pick } ], onInit() { app.pick = { running: true, attribute: "opacity", start() { }, finish() { } } } ]`, TOOK, ["object", 1, 0, 1], ["engine/exit"], []],
  ["an exit set to another view", `App [ on: boolean = true, pick: any = null, v: View [ ${RED}, visible = { app.on }, k: View [ ], exitAnimation = { app.pick } ], onInit() { app.pick = app.v.k } ]`, TOOK, ["object", 1, 0, 1], ["engine/exit"], []],
  ["an exit under exists, and in a State", `App [ on: boolean = true, View [ ${RED}, exists = { app.on }, exitAnimation = { null } ], s: State [ applied = { app.on }, View [ y = 60, ${RED}, exitAnimation = { null } ] ] ]`, TURNED, [2, 0, 2], ["engine/exit"], []],
  ["an exit on rows taken away", `App [ on: boolean = true, d: Dataset [ contents = { app.on ? [{ id: 1 }, { id: 2 }] : [] } ], View [ datapath = :d[], ${RED}, exitAnimation = { null } ] ]`, async (p) => { const r = await TURNED(p); return r; }, null, ["engine/exit"], []],
  ["an animation class asked for by a name made as it runs", `App [ on: boolean = true, pick: any = null, said: string = "", v: View [ ${RED}, visible = { app.on }, exitAnimation = { app.pick } ],
    onInit() { const n = ["Anim", "ator"].join(""); try { const m = app.v.createView(n, { attribute: "opacity", to: 0, duration: 5000 }); app.pick = m; app.said = "made" } catch (e) { app.said = "refused" } } ]`,
    async (p) => [await p.evaluate(() => window.__app.said), ...await TURNED(p)], ["refused", 1, 0, 1], ["engine/exit"], []],
  ["an animation class used: the view is held while it goes", `App [ on: boolean = true, v: View [ ${RED}, visible = { app.on }, exitAnimation = fade, fade: Animator [ attribute = opacity, to = 0, duration = 1500 ] ] ]`,
    HELD, [1, 0], [], ["engine/exit"]],
  ["an animation made by a script, its class kept with use", `use [ Animator ]
App [ on: boolean = true, pick: any = null, v: View [ ${RED}, visible = { app.on }, exitAnimation = { app.pick } ],
    onInit() { app.pick = app.v.createView("Animator", { attribute: "opacity", to: 0, duration: 1500 }) } ]`, HELD, null, [], ["engine/exit"]],
  ["an animation class only a string in a script names", `App [ said: string = "", v: View [ ], onInit() { try { app.v.createView("Animator", { attribute: "opacity" }); app.said = "made" } catch (e) { app.said = "refused" } } ]`,
    (p) => p.evaluate(() => window.__app.said), "refused", ["engine/exit"], []],

  ["a lazy picture", `App [ v: Image [ width = 40, height = 40, source = "${PIC}" ], onInit() { app.v.lazy = true } ]`, (p) => p.evaluate(() => [window.__app.v.lazy, window.__app.v.loaded]), [true, true], [], ["engine/image-priority"]],
  ["a lazy picture that starts hidden loads once it is shown, and not before", `App [ on: boolean = false, v: Image [ visible = { app.on }, width = 40, height = 40, lazy = true, source = "${PIC}" ] ]`,
    async (p) => { await wait(400); const before = await p.evaluate(() => window.__app.v.loaded); await p.evaluate(() => { window.__app.on = true; }); await wait(600); return [before, await p.evaluate(() => window.__app.v.loaded)]; }, [false, true], [], ["engine/image-priority"]],
  ["a lazy picture in a view that starts hidden loads once it is shown, and not before", `App [ on: boolean = false, g: View [ visible = { app.on }, v: Image [ width = 40, height = 40, lazy = true, source = "${PIC}" ] ] ]`,
    async (p) => { await wait(400); const before = await p.evaluate(() => window.__app.g.v.loaded); await p.evaluate(() => { window.__app.on = true; }); await wait(600); return [before, await p.evaluate(() => window.__app.g.v.loaded)]; }, [false, true], [], ["engine/image-priority"]],
  ["a lazy picture made by a script", `use [ Image ]\nApp [ onInit() { app.createView("Image", { width: 40, height: 40, lazy: true, source: "${PIC}" }) } ]`,
    (p) => p.evaluate(() => performance.getEntriesByType("resource").some((e) => e.name.endsWith("pic.svg"))), true, [], ["engine/image-priority"]],
];

const built = new Map(), files = new Map();
let n = 0;
for (const [name, src] of CASES) {
  const id = "c" + n++, out = await buildProduction(src, { name: id, originDir: DIR });
  assert.ok(out.ok, name + "\n" + out.report);
  writeFileSync(path.join(DIR, id + ".declare"), src);
  for (const f of out.files) files.set(AT + id + "/" + f.name, f.contents);
  built.set(name, { id, inputs: out.metafile.inputs });
}
const declare = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }], mode: "dev" });
const server = http.createServer((q, r) => {
  const p = q.url.split("?")[0].replace(/\/$/, "/index.html");
  if (files.has(p)) { r.writeHead(200, { "content-type": p.endsWith(".js") ? "application/javascript" : p.endsWith(".html") ? "text/html" : "application/octet-stream" }); return r.end(files.get(p)); }
  return declare.handler(q, r);
}).on("upgrade", declare.upgrade);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${server.address().port}`, browser = await launchChrome({ headless: true, args: ["--no-sandbox"] });

const use = async (url, act) => {
  const p = await browser.newPage(), errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  try {
    await p.goto(B + url, { waitUntil: "load" });
    await p.waitForFunction(() => window.__app !== undefined, { timeout: 30000 });
    await wait(400);
    return { saw: await act(p), errors: errors.length };
  } finally { await p.close(); }
};
for (const [name, , act, want, out, aboard] of CASES) {
  await test(name, async () => {
    const { id, inputs } = built.get(name);
    // (a module left out keeps its name in the bundle, over a stand-in of its exports)
    const has = (m) => { const k = Object.keys(inputs).find((k) => k.endsWith(`runtime/dist/${m}.js`)); return k !== undefined && inputs[k].bytes >= statSync(path.join(ROOT, `runtime/dist/${m}.js`)).size * 0.9; };
    for (const m of out) assert.ok(!has(m), `${m} is in the build: the case no longer tries what it says`);
    for (const m of aboard) assert.ok(has(m), `${m} is not in the build`);
    const dev = await use(AT + id + ".declare", act), build = await use(AT + id + "/", act);
    assert.deepEqual(build, dev, "the build does otherwise than the development page");
    if (want !== null) assert.deepEqual(dev, { saw: want, errors: 0 });
  });
}
await browser.close(); server.close();
summarize("slim-bypass");
