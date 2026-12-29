// text — the few text regressions worth pinning, each one a failure that is
// SILENT when it happens: nothing throws, and one renderer just draws the wrong
// thing. Headless, one stub measurer, no browser — it runs in about a second.
// Everything else from the 2026-09-13/14 text round is covered by the Mac gate's
// single text probe or by the perceptual suite.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, summarize } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate } from "../runtime/dist/instantiate.js";
import { settle, provideMeasurer, HeadlessBackend } from "../runtime/dist/index.js";
import { featureFamily, cssFamilyName } from "../runtime/dist/font-features.js";
import { fontString } from "../runtime/dist/measure.js";
import { familyChanged } from "../runtime/dist/face-table.js";
import { setFontHost } from "../runtime/dist/font-loading.js";
import { measureText } from "../runtime/dist/text-measure.js";
import { record } from "../runtime/dist/draw.js";

// One measurer for every case: 8px a character, 10 in a monospace face, and a
// per-family override table a case can assign to — the "font" changing.
const FACES = {};
const familyOf = (font) => {
  const m = /\d+(?:\.\d+)?px\s+(.+)$/.exec(font);
  return (m ? m[1].split(",")[0] : "").trim().replace(/^["']|["']$/g, "").toLowerCase();
};
provideMeasurer({
  font: "10px sans-serif", letterSpacing: "0px",
  measureText(s) {
    const per = FACES[familyOf(this.font)] ?? (/mono|menlo|courier/i.test(this.font) ? 10 : 8);
    return { width: [...String(s)].length * per, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4,
      actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 0 };
  },
});

async function boot(body) {
  const b = await compileProgram(`App [ width = 1400, height = 800, ${body} ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const app = instantiate(b.program);
  app.$attach(new HeadlessBackend(), null);
  settle();
  return app;
}

// Every visible run of text drawn beneath a view (canvas's manual flow, headless).
function drawn(root) {
  const out = [];
  const walk = (v) => {
    for (const c of v.children ?? []) {
      if (c.visible === false) continue;
      if (typeof c.text === "string" && c.text !== "") out.push(c.text);
      walk(c);
    }
  };
  walk(root);
  return out;
}

// ── the run's box ─────────────────────────────────────────────────────────────
await test("padding insets a Text's run: auto size grows by it, wrapping and the baseline move inside it", async () => {
  // 8px a character, 16px a line (the stub measurer above)
  const app = await boot(`auto: Text [ padding = [6, 10, 4, 12], text = "abcd" ],
    wrapped: Text [ y = 60, width = 70, padding = [0, 11, 0, 11], text = "ab ab ab" ]`);
  assert.equal(app.auto.width, 4 * 8 + 12 + 10, "auto width is the run plus both horizontal insets");
  assert.equal(app.auto.height, 16 + 6 + 4, "auto height is the line plus both vertical insets");
  assert.equal(app.auto.baseline, 6 + 12, "the baseline sits the top inset lower");
  // 70 wide less 22 of padding leaves 48: "ab ab" (40) fits, "ab ab ab" (64) does not
  assert.equal(app.wrapped.height, 2 * 16, "it wraps at the width less the horizontal insets");
  const st = app.auto.$surface.textStyle;
  assert.deepEqual([st.padTop, st.padRight, st.padBottom, st.padLeft], [6, 10, 4, 12], "the renderers are told the insets");
});

await test("a width a class constrains wraps the run, as one the instance constrains does", async () => {
  const b = await compileProgram(`class Banner extends Text [ width = { Math.min(880, parent.width) }, textAlign = center ]
    App [ width = 1400, height = 800,
      col: View [ width = 100,
        byClass: Banner [ text = "ab ab ab ab ab ab" ],
        byUse: Text [ y = 60, width = { Math.min(880, parent.width) }, text = "ab ab ab ab ab ab" ] ] ]`,
    { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const app = instantiate(b.program);
  app.$attach(new HeadlessBackend(), null);
  settle();
  // 100 wide holds "ab ab ab ab" (88) but not all six (136): two lines of 16
  assert.equal(app.col.byUse.height, 2 * 16, "the use site's width wraps");
  assert.equal(app.col.byClass.height, 2 * 16, "the class's width wraps");
  assert.equal(app.col.byClass.$surface.textStyle.wrap, true, "the renderers are told to wrap");
});

await test("a { } that yields null before its data arrives draws the empty run — never a crash under a text transform", async () => {
  const app = await boot(`d: Dataset { { "rows": [ { "a": null }, { "a": "ok" } ] } },
    col: View [ datapath = { app.d.value }, Text [ datapath = :rows[], text = { :a }, textTransform = uppercase ] ]`);
  const [empty, ok] = app.col.childViews;
  assert.equal(empty.width, 0, "the absent value measures as the empty run");
  assert.equal(ok.width, 16, "the present one as itself");
});

// ── fonts ─────────────────────────────────────────────────────────────────────

await test("the Mac host reads the derived family name this side writes", () => {
  // OpenType features ride inside the family name (font-features.ts writes it,
  // TextEngine.swift parses it). Nothing at compile time holds the two halves
  // together: drift renders every figure plain on the Mac, with no error.
  const swift = readFileSync(new URL("../mac-host/Sources/DeclareMac/TextEngine.swift", import.meta.url), "utf8");
  assert.equal(featureFamily("Hoefler Text, Georgia", ["lnum", "tnum"]),
    "Hoefler_Text--ot--lnum-tnum, Hoefler Text, Georgia--ot--lnum-tnum, Georgia");
  assert.ok(swift.includes('OT_MARK = "--ot--"'), "the marker matches");
  assert.ok(swift.includes('replacingOccurrences(of: "_", with: " ")'), "the host undoes the space substitution");
  assert.ok(/split\(separator: "-"\)/.test(swift), "the host splits tags on the same separator");
});

await test("a family name that is not a CSS identifier is quoted, and no other name changes", () => {
  // `400 17px Source Serif 4` is not a font shorthand; canvas ctx.font drops it
  // silently and measures and paints in whatever font it had before.
  assert.equal(cssFamilyName("Source Serif 4"), '"Source Serif 4"');
  assert.equal(fontString({ fontFamily: "Source Serif 4", fontSize: 17, fontWeight: "regular" }), '400 17px "Source Serif 4"');
  for (const ok of ["Hoefler Text, Georgia", "-apple-system, system-ui, sans-serif", '"Already Quoted 2"'])
    assert.equal(featureFamily(ok, []), ok);
});

await test("a numeric font weight is measured at that weight, as it is drawn (600 was measured at 400)", async () => {
  const { fontOf } = await import("../runtime/dist/classes/text.js");
  const { cssWeight } = await import("../runtime/dist/measure.js");
  const app = await boot(`a: Text [ fontWeight = 600, text = "Repository" ], b: Text [ y = 30, fontWeight = semibold, text = "Repository" ]`);
  assert.match(fontOf(app.a.$h), /(^| )600 /, "the font a numeric weight measures in");
  assert.equal(fontOf(app.a.$h), fontOf(app.b.$h), "600 and semibold are one weight");
  assert.deepEqual([cssWeight(600), cssWeight("600"), cssWeight("bold"), cssWeight("nonsense")], ["600", "600", "700", "400"]);
});

await test("a face that lands late re-measures its text — even a Text with both dimensions set", async () => {
  // Driven by ASSIGNMENT to the face table, not a load race: the race hides the bug.
  const app = await boot(`auto: Text [ fontFamily = ["Probe"], text = "abcd" ],
    fixed: Text [ y = 40, width = 45, height = 60, fontFamily = ["Probe"], text = "ab ab" ],
    listed: Text [ y = 120, fontFamily = ["Probe", "Other"], text = "abcd" ]`);
  assert.equal(app.auto.width, 32);
  assert.equal(app.listed.width, 32);
  const before = app.fixed.$surface.textStyle;
  FACES.probe = 16;
  familyChanged("Probe");
  settle();
  delete FACES.probe;
  assert.equal(app.auto.width, 64, "the auto-sized Text re-measured");
  assert.equal(app.listed.width, 64, "a Text whose family list names the face re-measured");
  assert.notEqual(app.fixed.$surface.textStyle, before, "the fixed-size Text re-pushed its style, so a backend re-wraps it");
});

await test("rich text re-renders when a face lands for a family it measured in, and not for another", async () => {
  // A face landing anywhere used to rebuild every rich text on the page; a type
  // specimen loading a few faces paid for each, in text set in other faces.
  const app = await boot(`md: Markdown [ width = 400, fontFamily = ["Probe"], text = "alpha beta gamma delta" ]`);
  // (a runtime with no rebuild hook to count — the engine's — is held to what a reader sees: a face
  // for another family leaves its runs as they were; one for its own measures them in the new face)
  if (typeof app.md.$rebuild !== "function") {
    familyChanged("Probe"); settle();
    const was = drawnWidths(app.md);
    familyChanged("Elsewhere"); settle();
    assert.deepEqual(drawnWidths(app.md), was, "a face for a family it does not use leaves it alone");
    FACES.probe = 16;
    familyChanged("Probe"); settle();
    delete FACES.probe;
    assert.notDeepEqual(drawnWidths(app.md), was, "and its runs are measured in the new face");
    return;
  }
  let rebuilds = 0;
  const rebuild = app.md.$rebuild.bind(app.md);
  app.md.$rebuild = () => { rebuilds++; rebuild(); };
  familyChanged("Probe"); settle();          // the first landing: before its first build it knew no families
  rebuilds = 0;
  assert.ok(app.md.$families.some((f) => /probe/i.test(f)), `it knows the families it measured in: ${app.md.$families}`);
  familyChanged("Elsewhere"); settle();
  assert.equal(rebuilds, 0, "a face for a family it does not use leaves it alone");
  const before = drawnWidths(app.md);
  FACES.probe = 16;
  familyChanged("Probe"); settle();
  delete FACES.probe;
  assert.equal(rebuilds, 1, "a face for its own family re-renders it");
  assert.notDeepEqual(drawnWidths(app.md), before, "and its runs are measured in the new face");
});

// The widths of the runs a rich text drew (headless lays it out in script).
function drawnWidths(root) {
  const out = [];
  const walk = (v) => { for (const c of v.children ?? []) { if (typeof c.text === "string" && c.text !== "") out.push(c.width); walk(c); } };
  walk(root);
  return out;
}

// ── fonts as objects ──────────────────────────────────────────────────────────
// A manual face loader: each load waits to be landed (or failed) by hand, and the
// wait timers fire only when a case fires them — no race decides anything.
const loads = [];
const timers = [];
setFontHost({
  load: (family, src) => new Promise((resolve, reject) => loads.push({ family, src, resolve, reject })),
  add: () => {}, remove: () => {},
  setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length - 1; },
  clearTimeout: (h) => { timers[h] = null; },
});
const turn = () => new Promise((r) => setTimeout(r, 0));
const landing = async (family, per) => {
  FACES[family.toLowerCase()] = per;
  for (const l of loads.filter((x) => x.family === family)) l.resolve({ family });
  await turn();
  settle();
};

await test("a Text in a Font is measured once, in that font, when its faces land — not first in a fallback never shown", async () => {
  const app = await boot(`brand: Font [ FontFace [ source = "brand.woff2" ] ],
    t: Text [ fontFamily = { app.brand }, text = "abcd" ]`);
  app.brand.$start?.();
  settle();
  const name = loads.at(-1).family;
  assert.equal(app.brand.loaded, false, "loading");
  assert.equal(app.t.width, 0, "not measured while the face is within its wait (the page is held meanwhile)");
  await landing(name, 16);
  assert.equal(app.brand.loaded, true);
  assert.equal(app.t.width, 64, "measured in the face that landed");
});

await test("a Text whose font's wait runs out is measured in the fallback then, and in the face if it lands late", async () => {
  const app = await boot(`slow: Font [ wait = 300, FontFace [ source = "slow.woff2" ] ],
    t: Text [ fontFamily = { app.slow }, text = "abcd" ]`);
  settle();
  const name = loads.at(-1).family;
  assert.equal(app.t.width, 0, "within its wait: not measured");
  const timer = timers.findLast((x) => x !== null && x.ms === 300);
  timer.fn(); settle();
  assert.equal(app.t.width, 32, "the wait ran out: measured in the fallback, shown");
  await landing(name, 16);
  assert.equal(app.t.width, 64, "a late face swaps in (late = swap)");
});

await test("a Segmented's selected label takes the pill's own text colour, else the theme's text", async () => {
  // Cadence run 26: a theme with an ink pill (segmentedSelectedFill) left its label in
  // ink too, unreadable; the pair is segmentedSelectedTextColor, as accent / accentTextColor
  const seg = (theme) => `theme = { look }, look: SanFrancisco [ ${theme} ],
    s: Segmented [ accessibilityLabel = "Pick", value = { "a" }, commit(v: any) { }, items = { [ ({ id: "a", label: "A" }), ({ id: "b", label: "B" }) ] } ]`;
  const inks = (app) => {
    const out = [];
    const walk = (v) => { for (const c of v.children ?? []) { if (typeof c.on === "boolean" && c.ink !== undefined) out.push([c.on, c.ink]); walk(c); } };
    walk(app.s);
    return out;
  };
  const paired = await boot(seg(`segmentedSelectedFill = #141412, segmentedSelectedTextColor = #FFFFFF`));
  assert.deepEqual(inks(paired).find(([on]) => on)?.[1], 0xFFFFFF, "the selected label is the pill's text colour");
  const plain = await boot(seg(`segmentedSelectedFill = #EEEEEE`));
  assert.deepEqual(inks(plain).find(([on]) => on)?.[1], 0x1B2733, "with none, the theme's text (SanFrancisco's)");
});

await test("a Font in a rich text's textStyles is its family there, as on a view (it crashed the render key)", async () => {
  // Cadence run 23: `textStyles = { { Fig: { fontFamily: app.display } } }` passed every
  // check and then failed at boot — the record was JSON-keyed (a Font is circular) and
  // its family copied raw. Now it is read as a view's fontFamily is: the font is reached.
  const before = loads.length;
  const app = await boot(`fig: Font [ FontFace [ source = "fig.woff2" ] ],
    h: HTMLText [ width = 400, html = "<span class='Fig'>12</span> sessions",
      textStyles = { { Fig: { fontFamily: app.fig, fontSize: 40 } } } ]`);
  await turn();
  settle();
  assert.equal(loads.slice(before).filter((l) => l.src.includes("fig.woff2")).length, 1, "the span's font is reached, so fetched");
  assert.ok(app.h.height > 0);
});

await test("a font loads only when text reaches it: a present family before it keeps it unfetched", async () => {
  // `[-apple-system, BlinkMacSystemFont, app.inter, …]`: on a machine with the
  // system face Inter is never downloaded; elsewhere it is. Presence is measured —
  // here a family the stub measures differently from monospace.
  FACES["present face"] = 9;
  const before = loads.length;
  const kept = await boot(`web: Font [ FontFace [ source = "kept.woff2" ] ],
    t: Text [ fontFamily = { ["Present Face", app.web, "sans-serif"] }, text = "abcd" ]`);
  await turn();
  assert.equal(loads.slice(before).filter((l) => l.src.includes("kept.woff2")).length, 0, "an available family first: nothing fetched");
  assert.equal(kept.web.loaded, false);
  const reached = await boot(`web: Font [ FontFace [ source = "reached.woff2" ] ],
    t: Text [ fontFamily = { ["Absent Face", app.web, "sans-serif"] }, text = "abcd" ]`);
  await turn();
  assert.equal(loads.slice(before).filter((l) => l.src.includes("reached.woff2")).length, 1, "nothing before it is here: fetched");
  assert.ok(reached.web !== undefined);
});

await test("switching to a font still inside its wait keeps the old family until it settles", async () => {
  FACES.alpha = 10;
  const app = await boot(`alpha: Font [ family = "Alpha" ],
    beta: Font [ wait = 800, FontFace [ source = "beta.woff2" ] ],
    choice: Font = { app.alpha },
    t: Text [ fontFamily = { app.choice }, text = "abcd" ]`);
  app.alpha.$start?.(); app.beta.$start?.();
  settle();
  assert.equal(app.t.width, 40, "in Alpha");
  // Beta is fetched only once text reaches it — the switch below.
  app.choice = app.beta;
  settle();
  assert.equal(app.t.width, 40, "held in Alpha while Beta loads");
  await Promise.resolve();
  const name = loads.at(-1).family;
  await landing(name, 16);
  assert.equal(app.t.width, 64, "changed once, when Beta landed");
  app.choice = app.alpha;
  settle();
  assert.equal(app.t.width, 40, "a loaded font switches at once");
});

for (const order of ["the font, then its file", "its file, then the font"]) {
  await test(`a font first reached in the settle that changes its file loads the new file, never the old (${order})`, async () => {
    FACES.alpha = 10;
    const app = await boot(`alpha: Font [ family = "Alpha" ],
      file: string = "gone.woff2",
      beta: Font [ wait = 800, FontFace [ source = { app.file } ] ],
      choice: Font = { app.alpha },
      t: Text [ fontFamily = { app.choice }, text = "abcd" ]`);
    app.alpha.$start?.(); app.beta.$start?.();
    settle();
    const before = loads.length;
    // one update: text reaches the font for the first time, and its file changes;
    // the rules run in the order their inputs changed, so both orders are cases
    if (order === "the font, then its file") { app.choice = app.beta; app.file = "here.woff2"; }
    else { app.file = "here.woff2"; app.choice = app.beta; }
    settle();
    await Promise.resolve();
    const fetched = loads.slice(before).map((l) => l.src);
    assert.ok(fetched.some((s) => s.includes("here.woff2")), JSON.stringify(fetched));
    assert.ok(!fetched.some((s) => s.includes("gone.woff2")), "the replaced file is never fetched: " + JSON.stringify(fetched));
    const name = loads.at(-1).family;
    await landing(name, 16);
    assert.equal(app.beta.loaded, true);
    assert.equal(app.beta.failed, false);
    assert.equal(app.t.width, 64, "in the new file's face");
  });
}

await test("late = keep: a face that arrives after the wait is never used this run", async () => {
  const app = await boot(`slow: Font [ wait = 300, late = keep, FontFace [ source = "slow.woff2" ] ],
    t: Text [ fontFamily = { app.slow }, text = "abcd" ]`);
  app.slow.$start?.();
  settle();
  const name = loads.at(-1).family;
  timers.filter((t) => t !== null && t.ms === 300).at(-1).fn();   // the wait runs out
  settle();
  await landing(name, 16);
  assert.equal(app.slow.loaded, false, "never loaded, as far as this run is concerned");
  assert.equal(app.slow.failed, false);
});

await test("a font NAME where a family goes names the object form", async () => {
  const bare = await compileProgram(`App [ Text [ fontFamily = Serif, text = "x" ] ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.ok(bare.errors.some((e) => /fontFamily = \{ app\.serif \}/.test(e.message)), bare.errors.map((e) => e.message).join("; "));
});

// ── measuring and drawing text in a style ───────────────────────────────────

await test("measureText agrees with a Text of the same style and width", async () => {
  const app = await boot(`t: Text [ width = 100, fontSize = 20, text = "aaaa bbbb cccc dddd" ]`);
  const m = measureText("aaaa bbbb cccc dddd", { fontSize: 20 }, 100);
  assert.equal(m.height, app.t.height, "wrapped at the same width, as tall");
  assert.equal(m.lines, 2);
  assert.equal(measureText("abc").width, 24, "one line, plain defaults");
});

await test("a constraint that measures text in a Font re-runs when the font's faces land", async () => {
  const app = await boot(`brand: Font [ FontFace [ source = "m.woff2" ] ],
    pill: View [ height = 20, width = { measureText("abcd", { fontFamily: app.brand }).width + 10 } ]`);
  app.brand.$start?.();
  settle();
  assert.equal(app.pill.width, 42);
  await landing(loads.at(-1).family, 16);
  assert.equal(app.pill.width, 74, "re-measured: the body tracks the font it measured in");
});

await test("fillText in a style draws the face as text state for that run, and re-records when its faces land", async () => {
  // (the drawing counts its own recordings, through a helper the program declares)
  const built = await compileProgram(`script { function counted(): number { const g = globalThis as any; g.__draws = (g.__draws ?? 0) + 1; return 0 } }
App [ width = 1400, height = 800, brand: Font [ FontFace [ source = "d.woff2" ] ],
    plate: View [ width = 100, height = 40,
      draw(d: DrawContext) { counted(); d.fillText("plate", 0, 20, { fontFamily: app.brand, fontSize: 13, smallCaps: true, textColor: 0xff0000, textTransform: "uppercase" }) } ] ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(built.errors.length, 0, built.errors.map((e) => e.message).join("; "));
  const app = instantiate(built.program);
  app.$attach(new HeadlessBackend(), null);
  settle();
  await Promise.resolve();   // (as the boot helper's return: a font reached as it built starts loading)
  app.brand.$start?.();
  settle();
  const list = record((d) => app.plate.draw(d), () => 100, () => 40);
  const ops = list.ops.map((o) => o.op === "set" ? `set ${o.k}=${o.v}` : o.op === "fillText" ? `fillText ${o.text}` : o.op === "fillStyle" ? `fillStyle ${o.v}` : o.op);
  assert.deepEqual(ops.filter((o) => !o.startsWith("set letterSpacing")),
    ["save", `set font=small-caps 400 13px ${loads.at(-1).family}`, "fillStyle #ff0000", "fillText PLATE", "restore"], JSON.stringify(ops));
  const before = globalThis.__draws ?? 0;
  await landing(loads.at(-1).family, 16);
  assert.ok((globalThis.__draws ?? 0) > before, "the drawing recorded again");
});

await test("a style is a class instanced in the tree, read as a value in bodies; a { } field reads the theme where it is", async () => {
  const ok = await compileProgram(`class Caption extends Style [ fontSize = 13, smallCaps = true ]
App [ caption: Caption [ ], t: Text [ text = "x", fontSize = { app.caption.fontSize ?? 16 }, smallCaps = { app.caption.smallCaps ?? false } ] ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(ok.errors.length, 0, ok.errors.map((e) => e.message).join("; "));
  const app = instantiate(ok.program);
  app.$attach(new HeadlessBackend(), null);
  settle();
  assert.equal(app.t.fontSize, 13);
  assert.equal(app.t.smallCaps, true);
  // a style was once literals only; as a class its fields may read the theme where its instance is
  const themed = await compileProgram(`class Kw extends Style [ textColor = { @theme.colorAccent } ]
App [ kw: Kw [ ] ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(themed.errors.length, 0, themed.errors.map((e) => e.message).join("; "));
  const app2 = instantiate(themed.program);
  app2.$attach(new HeadlessBackend(), null);
  settle();
  assert.equal(app2.kw.textColor, 0x2E6FE0, "the theme's accent where the style is");
});

// `truncated` is clampLines' own rule: lines dropped past maxLines, or the last kept
// line ending in an ellipsis because it is wider than the box (one line that does
// not wrap, or a word too long to wrap). A run that fits is never truncated.
await test("truncated: a single line cut short reports it, as dropped lines do; a run that fits does not", async () => {
  const app = await boot(`one: Text [ width = 60, maxLines = 1, wrap = false, text = "Comfortable chairs" ],
    word: Text [ width = 40, maxLines = 2, text = "Comfortable" ],
    fits: Text [ width = 400, maxLines = 1, wrap = false, text = "Comfortable chairs" ],
    many: Text [ width = 80, maxLines = 1, text = "one two three four five six" ],
    free: Text [ width = 60, wrap = false, text = "Comfortable chairs" ]`);
  assert.equal(app.one.truncated, true, "one line, wider than its box");
  assert.equal(app.word.truncated, true, "a word too long to wrap");
  assert.equal(app.fits.truncated, false, "it fits");
  assert.equal(app.many.truncated, true, "lines dropped");
  assert.equal(app.free.truncated, false, "no maxLines, so nothing is cut (it runs past its box)");
  app.one.width = 400; settle();
  assert.equal(app.one.truncated, false, "widened, it fits");
});

// ── rich text ─────────────────────────────────────────────────────────────────

const DOC = ["## Note", "", "aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn", "",
  "- first item", "- second item", "", "Final paragraph."].join("\n");

await test("a line that does not wrap is cut at a letter, whole characters kept; one that wraps, at a word", async () => {
  const { clampLines, wrapLines, textWidth } = await import("../runtime/dist/measure.js");
  const font = "13px system-ui", name = "Dana Whitcombe-Harrington";
  const w = textWidth("Dana Whitcombe-Har…", font), one = (t, width) => clampLines(t.split("\n"), 1, font, width, 0, true)[0];
  assert.equal(one(name, w), "Dana Whitcombe-Har…");
  assert.equal(one("Dana Whitcombe", textWidth("Dana W", font)), "Dana…", "no space left before the ellipsis");
  assert.equal(one(name, 1000), name, "nothing cut where it fits");
  assert.equal(one("one\ntwo", 1000), "one…", "its first line, and more follows");
  const accent = "e\u0301", cut = one(accent.repeat(20), textWidth(accent.repeat(3) + "…", font));
  assert.ok(cut.length > 1 && cut.slice(0, -1) === accent.repeat((cut.length - 1) / 2), JSON.stringify(cut));
  assert.ok(clampLines(wrapLines("Dana Whitcombe Harrington", font, w), 1, font, w)[0].endsWith(" Whitcombe…"), "wrapped: at a word");
});

await test("maxLines: a list bullet spends no lines, and a width change re-spends the budget", async () => {
  // heading 1 + paragraph 2 (at 400px, 50 chars a line) + first item 1 = 4
  const app = await boot(`md: Markdown [ width = 400, maxLines = 4, text = ${JSON.stringify(DOC)} ]`);
  let t = drawn(app.md), all = t.join(" | ");
  assert.ok(all.includes("first item") && !all.includes("second item") && !all.includes("Final"), all);
  assert.equal(t.filter((s) => s === "•").length, 1, "one bullet, beside its text: " + all);
  assert.equal(app.md.truncated, true);
  app.md.width = 1200; settle();                 // the paragraph is one line now: both items fit
  t = drawn(app.md); all = t.join(" | ");
  assert.ok(all.includes("second item") && !all.includes("Final"), all);
  assert.equal(t.filter((s) => s === "•").length, 2, all);
});

await test("a non-wrapping Text with newlines is as tall as its lines and as wide as its widest", async () => {
  const app = await boot(`t: Text [ wrap = false, text = "a\\nbbbbb\\ncc" ]`);
  assert.equal(app.t.height, 3 * 16);
  assert.equal(app.t.width, 5 * 8);
});

await test("a paragraph that opens with inline code still joins its body words into line runs", async () => {
  // Its spaces used to be priced in the code face, so every word was placed alone.
  const app = await boot("md: Markdown [ width = 800, text = \"`code` is a plain sentence of ordinary words\" ]");
  const runs = drawn(app.md);
  assert.ok(runs.some((r) => r.includes("plain sentence of")), JSON.stringify(runs));
});

// A run that flexes in a row built AFTER boot: the layout takes its width over
// from the run's own auto-size, and the run wraps at that width — its height, and
// what it hands the renderer, follow (a row created at boot always did).
await test("a flexing run built after boot wraps at the width its layout gives it", async () => {
  const app = await boot(`show: boolean = false,
    col: View [ exists = { app.show }, width = 300,
        layout: SimpleLayout [ axis = y ],
        row: View [ width = 100%,
            layout: SimpleLayout [ axis = x ],
            t: Text [ flexes = true, text = "one two three four five six seven eight nine ten eleven twelve" ],
            Text [ text = "Open" ] ] ]`);
  app.show = true;
  settle();
  const t = app.col.row.t;
  assert.ok(t.width < 300, `the layout gave it the room left (${t.width})`);
  assert.ok(t.height > 20, `it wraps to more than one line (height ${t.height})`);
  assert.equal(app.col.row.height, t.height, "the row grows with it");
});

await test("a document not shown is measured at the first width it has, and not again until it is shown (the view path)", async () => {
  const app = await boot(`w: number = 0,
    on: boolean = false, p: View [ width = { app.w }, visible = { app.on }, d: Markdown [ width = { parent.width }, text = "${"some words that go on ".repeat(12)}" ] ]`);
  const tall = (w) => { app.w = w; settle(); return app.p.d.height; };
  assert.equal(tall(0), 0);
  const wide = tall(350);
  assert.ok(wide > 40, String(wide));
  assert.equal(tall(200), wide);
  app.on = true; settle();
  assert.ok(app.p.d.height > wide, "shown, it is as tall as it is at its width now");
});

await test("a container's `selectable` is its text's: Text takes it as HTMLText does, and a run or a control inside says otherwise", async () => {
  const app = await boot(`on: boolean = true, p: View [ selectable = { app.on },
        t: Text [ text = "a" ], off: Text [ text = "b", selectable = false ], inner: View [ selectable = false, t: Text [ text = "c" ] ] ],
    out: Text [ text = "d" ]`);
  assert.deepEqual([app.p.t.selectable, app.p.off.selectable, app.p.inner.t.selectable, app.out.selectable], [true, false, false, false]);
  app.on = false; settle();
  assert.equal(app.p.t.selectable, false, "and follows it");
});

await test("what ignores the page's scroll adds nothing to scroll through", async () => {
  const app = await boot(`t: View [ width = 10, height = 700 ],
    sky: View [ scrollBehavior = { Scroll.ignores({ onTop: false }) }, y = -100, width = 10, height = 2000 ],
    pane: View [ scrolls = y, width = 50, height = 100, a: View [ width = 10, height = 300 ], bar: View [ scrollBehavior = ignores, width = 10, height = 900 ] ]`);
  assert.equal(app.contentHeight, 700);
  assert.equal(app.pane.contentHeight, 300);
});

summarize("text");
