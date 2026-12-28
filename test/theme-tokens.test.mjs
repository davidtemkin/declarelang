// Theme tokens are the attributes of the program's theme classes (style.md Part V.2), so a read of
// one is checked at compile time: a misspelled token is refused at the read, naming the token it
// most likely meant, instead of painting with undefined.
import assert from "node:assert";
import { compileProgram } from "../compiler/dist/declarec.js";

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log("  ok —", name); }
  catch (e) { fail++; console.log("  FAIL —", name, "\n     ", e.message); }
}
async function errorsOf(src) {
  const r = await compileProgram(src, { stripPos: false });
  return r.errors.map((e) => e.message);
}
async function clean(src) {
  const errs = await errorsOf(src);
  assert.equal(errs.length, 0, "compile errors: " + errs.join("; "));
}

console.log("theme tokens");

await test("a misspelled token is refused, naming the near miss", async () => {
  const errs = await errorsOf(`App [ fill = { @theme.colorSurfce } ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /'colorSurfce' is not a token any theme declares — did you mean 'colorSurface'\?/);
});

await test("the bare form is checked the same", async () => {
  const errs = await errorsOf(`App [ fill = @theme.colorSurfce ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /did you mean 'colorSurface'\?/);
});

await test("another system's name for a role is answered with the token that plays it", async () => {
  const errs = await errorsOf(`App [ fill = { @theme.bg } ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /'bg' is not a token any theme declares — did you mean 'colorBackground'\?/);
});

await test("a token nobody declares names the fix: a theme class of your own", async () => {
  const errs = await errorsOf(`App [ fill = { @theme.brandWash } ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /'brandWash' is not a token any theme declares — fix the name, or declare the token in a theme class of your own/);
});

await test("a token the program's own theme class declares is accepted", () => clean(`
class Brand extends SanFrancisco [ wash: Color = #FFEFEF ]
App [ theme = { brand }, brand: Brand [ ], fill = { @theme.wash } ]`));

await test("a theme written in place types @theme: its own tokens are read, a misspelling is refused", async () => {
  const errs = await errorsOf(`class Brand extends SanFrancisco [ wash: Color = #FFEFEF ]
App [ theme: Brand [ ], a: View [ fill = { @theme.wash } ], b: View [ fill = { @theme.wahs } ] ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /'wahs' is not a member of Brand/);
});

await test("adjusted() takes only tokens the theme has", async () => {
  const errs = await errorsOf(`App [ v: View [ theme = { @theme.adjusted({ colorAccnt: 0xFF0000 }) } ] ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /colorAccnt/);
});

await test("adjusted() fixing a token a mode changes is a hint, naming the mode; one no mode sets, or one worked out from the theme, is not; a color is written as any color is", async () => {
  const of = async (changes) => { const r = await compileProgram(`App [ k: number = 2, v: View [ theme = { @theme.adjusted({ ${changes} }) } ] ]`, { stripPos: false }); assert.notEqual(r.program, null, changes + ": " + r.report); return r.diagnostics.map((d) => d.message).filter((m) => /adjusted\(\) fixes/.test(m)); };
  const said = await of('colorAccent: 0xCC3333, controlSize: "small"');
  assert.equal(said.length, 1, said.join("; "));
  assert.match(said[0], /'colorAccent', which the theme changes in its 'dark' mode/);
  assert.equal((await of('colorText: "crimson", colorAccent: Color.from("#C33")')).length, 2);
  for (const follows of ["colorText: Color.mix(@theme.colorText, @theme.colorAccent, 0.5)", 'colorBackground: @theme.appearance == "dark" ? 0x302010 : 0xFFF8E0', "motionSnappyDuration: @theme.motionSnappyDuration * app.k", "typeBodySize: 21"])
    assert.deepEqual(await of(follows), [], follows);
});

await test("a declared numeric token reads as a number", () => clean(`
App [ x2: number = { @theme.sizeControlHeight * 2 } ]`));

await test("a theme class written where its instance goes is refused, naming the instance to make", async () => {
  const errs = await errorsOf(`class Night extends SanFrancisco [ ]\nApp [ theme = { Night } ]`);
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /'Night' is a class, and theme takes an instance of one: write it in place \('theme: Night \[ \]'\).*theme = \{ app\.night \}/);
});

await test("removed forms are not part of the language: provided() and a top-level style", async () => {
  const b = await errorsOf(`App [ fill = { provided("theme").surface } ]`);
  assert.match(b.join("; "), /cannot resolve 'provided'/);
  const c = await errorsOf(`style Keyword [ fontWeight = bold ]\nApp [ ]`);
  assert.equal(c.length, 1, c.join("; "));
});

await test("every Theme setting is named by the rule: a role by its family, a component's setting ending in a word from the one list", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../library/themes/theme.declare", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("class Theme extends Node ["));
  const names = [...body.matchAll(/^ {4}([a-zA-Z][A-Za-z0-9]*)\s*:\s*([^=]+?)\s*=/gm)].filter((m) => !/\bState\b/.test(m[2])).map((m) => m[1]);
  const inputs = new Set(["appearance", "compactWidth", "touch", "contrast", "reduceMotion", "textScale", "textSize", "controlSize", "accent", "accentDark", "presetAccent"]);
  const families = new Set(["color", "type", "size", "space", "radius", "shadow", "motion", "opacity"]);
  const last = "Fill TextColor StrokeColor Color Stroke StrokeWidth CornerRadius Width Height Size Padding PaddingX PaddingY Inset InsetX InsetY Gap Indent Offset OffsetX OffsetY FontSize Weight Shadow Backdrop Opacity Aspect Count Delay Time Placement Align Order Layout Spacing Style Piece".split(" ");
  const bad = names.filter((n) => !inputs.has(n) && !families.has(n.match(/^[a-z]+/)[0]) && !last.some((w) => n.endsWith(w)));
  assert.ok(names.length > 250, "the settings were read");
  assert.deepEqual(bad, [], "settings whose last word is not one of the list");
  const booleans = [...body.matchAll(/^ {4}([a-zA-Z][A-Za-z0-9]*)\s*:\s*boolean\s*=/gm)].map((m) => m[1]).filter((n) => !inputs.has(n) && !families.has(n.match(/^[a-z]+/)[0]));
  assert.deepEqual(booleans, [], "a choice between renditions is a …Style enumeration, never a boolean");
});

await test("a theme setting named in the library's comments exists: no stale or misspelled token in its docs", async () => {
  const { readFileSync, readdirSync, statSync } = await import("node:fs");
  const { SCHEMAS } = await import("../runtime/dist/schema.js");
  const lib = new URL("../library/", import.meta.url).pathname;
  const files = []; const walk = (d) => { for (const f of readdirSync(d)) { const p = d + f; if (statSync(p).isDirectory()) walk(p + "/"); else if (p.endsWith(".declare")) files.push(p); } };
  walk(lib);
  const theme = readFileSync(lib + "themes/theme.declare", "utf8");
  const body = theme.slice(theme.indexOf("class Theme extends Node ["));
  const settings = new Set([...body.matchAll(/^ {4}([a-zA-Z][A-Za-z0-9]*)\s*[:(]/gm)].map((m) => m[1]));
  const prefixes = new Set([...settings].map((n) => n.match(/^[a-z]+/)[0]));
  // every member any class declares (library or runtime): a name that is one is not a theme token
  const members = new Set();
  for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/^\s+([a-zA-Z_][A-Za-z0-9_]*)\s*(?::|\(|=)/gm)) members.add(m[1]);
  for (const s of Object.values(SCHEMAS)) for (const k of Object.keys(s.attrs ?? {})) members.add(k);
  // names that share a token's prefix but are none: accessibility roles, a View method, autofill kinds
  for (const n of ["spinButton", "menuItem", "radioGroup", "treeItem", "scrollTo", "cardNumber", "cardName", "cardExpiry", "cardCode", "rowW"]) members.add(n);
  const stale = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const comments = [...src.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g)].map((m) => m[0]).join("\n");
    for (const m of comments.matchAll(/`(?:@theme\.)?([a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*)`/g)) {
      const n = m[1];
      if (settings.has(n) || members.has(n) || !prefixes.has(n.match(/^[a-z]+/)[0])) continue;
      stale.push(`${f.slice(lib.length)}: ${n}`);
    }
  }
  assert.deepEqual([...new Set(stale)], [], "names in library comments that are no theme setting: " + [...new Set(stale)].join(", "));
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);

// A setting that styles a library control begins with that control's class name
// (`buttonCornerRadius`, `monthCalendarDaySize`, `tableRowHeight`), so the name says
// which class reads it. Settings for no one class are the roles above the component groups.
await test("every component setting begins with the name of a library class", async () => {
  const { readFileSync, readdirSync, statSync } = await import("node:fs");
  const lib = new URL("../library/", import.meta.url).pathname;
  const classes = new Set();
  const walk = (d) => { for (const f of readdirSync(d)) { const p = d + f; if (statSync(p).isDirectory()) walk(p + "/"); else if (p.endsWith(".declare")) for (const m of readFileSync(p, "utf8").matchAll(/^class\s+([A-Z]\w*)/gm)) classes.add(m[1][0].toLowerCase() + m[1].slice(1)); } };
  walk(lib);
  const general = new Set(["rowSelectionStyle"]);   // a chosen row in a tree or a table: no one class
  const theme = readFileSync(lib + "themes/theme.declare", "utf8");
  const body = theme.slice(theme.indexOf("class Theme extends Node ["));
  const bad = []; let inComponents = false;
  for (const line of body.split("\n")) {
    const h = line.match(/^\s*\/\/ ── (.*?) ─/);
    if (h) { inComponents = h[1].startsWith("components:"); continue; }
    if (/^\s+\w+: State \[/.test(line)) break;
    const m = line.match(/^ {4}([a-z]\w*)\s*:/);
    if (!m || !inComponents || general.has(m[1])) continue;
    const n = m[1];
    if (![...classes].some((c) => n.startsWith(c) && (n.length === c.length || /[A-Z]/.test(n[c.length])))) bad.push(n);
  }
  assert.deepEqual(bad, [], "component settings that name no library class: " + bad.join(", "));
});
