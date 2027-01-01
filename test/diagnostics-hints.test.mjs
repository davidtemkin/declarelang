// test/diagnostics-hints.test.mjs — the miss NAMES THE FIX.
//
// Every case here came from a cold-read round: an agent given the tree and no
// context wrote the wrong name, and the compiler answered with the rule instead
// of the rewrite. `evals/reports/2026-08-03-agent-round.md` §B collects them. The value of these
// diagnostics is highest for a reader who cannot ask a follow-up question — a
// model mid-generation — so the negatives matter as much as the positives: a
// confident wrong suggestion is worse than none.
import assert from "node:assert/strict";
import { compile } from "../compiler/dist/compile-node.js";
import { test, summarize, tempDir } from "./harness.mjs";

const errText = async (src) => {
  const r = await compile(src, { originDir: process.cwd() });
  return (r.errors ?? []).map((e) => e.message).join("\n");
};
const says = async (src, needle) => assert.ok((await errText(src)).includes(needle),
  `expected the diagnostic to contain ${JSON.stringify(needle)}, got:\n  ${await errText(src) || "(no error)"}`);
const silent = async (src, needle) => assert.ok(!(await errText(src)).includes(needle),
  `expected NO ${JSON.stringify(needle)}, got:\n  ${await errText(src)}`);

// ── unknown class: the near-miss must see the auto-includable LIBRARY ────
// A misspelled tag never matches the manifest, so it is never pulled and never
// reaches `schemas`. Before this, `Tex` found `Text` (a runtime schema, always
// present) and `Buton` found nothing — and every control lives in the library.
await test("unknown class: a misspelled runtime tag names its fix", async () => {
  await says(`App [ Tex [ text = "x" ] ]`, "did you mean 'Text'?");
});

await test("unknown class: a misspelled LIBRARY tag names its fix", async () => {
  await says(`App [ Buton [ label = "x" ] ]`, "did you mean 'Button'?");
  await says(`App [ Slidr [ value = 1 ] ]`, "did you mean 'Slider'?");
  await says(`App [ Checkbo [ ] ]`, "did you mean 'Checkbox'?");
});

await test("unknown class: a name that is a typo for nothing gets no guess", async () => {
  await silent(`App [ Zork [ ] ]`, "did you mean");
  await silent(`App [ Widget [ ] ]`, "did you mean");
});

// ── unknown attribute: near-miss, including handlers ─────────────────────────
await test("unknown attribute: a near-miss names the spelling", async () => {
  await says(`App [ Text [ fontsize = 20, text = "x" ] ]`, "did you mean 'fontSize'?");
  await says(`App [ Button [ labl = "x" ] ]`, "did you mean 'label'?");
});

await test("unknown attribute: HANDLERS are in the pool", async () => {
  // handlers are declared as events, not attrs, but are written in the same
  // position and fumbled the same way
  await says(`App [ View [ onclick = 1 ] ]`, "did you mean 'onClick'?");
  // `ondblclick`, the DOM's spelling, reaches the double-click hint
  await says(`App [ View [ ondblclick = 1 ] ]`, "use 'onDoubleClick");
});

await test("unknown attribute: a typo for nothing gets no guess", async () => {
  await silent(`App [ View [ wibble = 1 ] ]`, "did you mean");
  await silent(`App [ zap = 1 ]`, "did you mean");
});

await test("a handler written with HTML's capitals is refused, unless the program calls it", async () => {
  await says(`App [ n: number = 0, onclick() { n = n + 1 } ]`, "Rename it to 'onClick(…)'");
  await says(`App [ n: number = 0, ondblclick() { n = n + 1 } ]`, "use 'onDoubleClick'");
  await says(`App [ n: number = 0, onmousedown() { n = n + 1 } ]`, "use 'onPointerDown'");
  await silent(`App [ n: number = 0, onclick() { n = n + 1 }, onClick() { this.onclick() } ]`, "is never called");
});

await test("the forms other platforms write are answered with Declare's", async () => {
  await says(`App [ n: number = 0, View [ onClick = { app.n = 1 } ] ]`, "is a method: write 'onClick() { … }'");
  await says(`App [ VStack [ ] ]`, "axis = y");
  await says(`App [ div [ ] ]`, "a box is 'View'");
  await says(`App [ Label [ ] ]`, "are 'Text'");
  await says(`App [ View [ right = 0 ] ]`, "'x = end'");
  await says(`App [ Text [ href = "/a", text = "x" ] ]`, "use 'link'");
  await says(`App [ Image [ src = "a.png" ] ]`, "use 'source'");
  await says(`App [ Button [ text = "Go" ] ]`, "use 'label'");
  await silent(`App [ Button [ text = "Go" ] ]`, "declare it with its type");
  await says(`App [ let count: number = 0 ]`, "without 'let'");
  await says(`App [ function go() { } ]`, "without 'function'");
  await says(`App [ View [ width = 10px ] ]`, "write 10, not 10px");
  await says(`App { width = 10 }`, "goes in square brackets");
  await says(`App [ View [ width = 10 height = 10 ] ]`, "add ',' before 'height'");
});

await test("advice holds when it is followed literally", async () => {
  // braces are offered only round a name there is something to read
  await silent(`App [ Text [ x = right, text = "a" ] ]`, "{ right }");
  await says(`App [ Text [ x = right, text = "a" ] ]`, "'end'");
  await says(`App [ far: number = 3, Text [ x = far, text = "a" ] ]`, "{ far }");
  await says(`script { const W = 40 }\nApp [ View [ width = W ] ]`, "{ W }");
  // a unit that is not Declare's own is converted, not dropped
  await says(`App [ View [ height = 50vh ] ]`, "{ app.height * 0.5 }");
  await says(`App [ n: number = 0.3s ]`, "write 300");
  await says(`App [ Text [ fontSize = 2rem, text = "a" ] ]`, "write 32");
  await says(`App [ View [ width = 100% - 20 ] ]`, "goes in braces");
  await says(`App [ Text [ font-size = 12 ] ]`, "fontSize for font-size");
  // nothing can be declared on an event or a data source
  await says(`App [ onClick(e: PointerEvent) { const n = e.clientX } ]`, "use 'x'");
  await silent(`App [ onClick(e: PointerEvent) { const n = e.zork } ]`, "declare it");
  await says(`App [ s: DataSource [ url = "a.json" ], n: number = { app.s.data ? 1 : 0 } ]`, "use 'value'");
  await says(`App [ on: boolean = false, State [ when = { on }, fill = red ] ]`, "use 'applied'");
  await says(`App [ v: View [ scrolls = y, height = 9, onClick() { app.v.scrollY = 0 } ] ]`, "scrollTo(0)");
  await says(`App [ width = 100% ]`, "the App fills the window");
  await says(`App [ t: any[] = [ { a: 1 } ] ]`, "t: any[] = { [ … ] }");
  await says(`App [ t: any[] = { [] }, View [ datapath = { app.t }, Text [ datapath = :[], text = "a" ] ] ]`, "':@[]'");
  await says(`App [ theme = dark ]`, "theme: SanFrancisco");
});

await test("a datapath at a list or record the program makes for itself is refused, naming a Dataset", async () => {
  const D = "no Dataset holds a list or record the program makes for itself";
  await says(`App [ who: any[] = { [ { name: "A" } ] }, View [ datapath = { app.who }, Text [ datapath = :@[], text = :name ] ] ]`, D);
  await says(`App [ who: any[] = { [ { name: "A" } ] }, Text [ datapath = { app.who }, text = :name ] ]`, D);
  await says(`App [ d: Dataset { { "r": [ { "n": "A" } ] } }, Text [ datapath = { app.d.value.r.filter((x) => x.n == "A") }, text = :n ] ]`, D);
  // a record found in a dataset is in it; an attribute may hold one
  await silent(`App [ d: Dataset { { "r": [ { "n": "A" } ] } }, one: any = { app.d.value.r.find((x) => x.n == "A") }, Text [ datapath = { app.one }, text = :n ] ]`, D);
  await silent(`App [ d: Dataset { { "r": [ { "n": "A" } ] } }, rows: any[] = { app.d.value.r }, View [ datapath = { app.rows }, Text [ datapath = :@[], text = :n ] ] ]`, D);
});

const warned = async (src, code) => (await compile(src)).warnings.filter((w) => w.code === code).map((w) => w.message);
await test("a plain string holding a name of the program's in braces is DECLARE4056", async () => {
  assert.match((await warned('App [ n: number = 0, Text [ text = "Count: {n}" ] ]', "DECLARE4056"))[0], /text = \{ `Count: \$\{n\}` \}/);
  assert.equal((await warned('App [ n: number = 0, Text [ text = "Count: ${app.n}" ] ]', "DECLARE4056")).length, 1);
  assert.deepEqual(await warned('App [ n: number = 0, Text [ text = "a {word} in braces" ] ]', "DECLARE4056"), []);
  // spaced as code is written: a label that shows the code
  assert.deepEqual(await warned('App [ n: number = 0, Text [ text = "width = { app.n }" ] ]', "DECLARE4056"), []);
});
await test("press() on a view that is no Control is DECLARE4055, unless the program calls it", async () => {
  assert.equal((await warned("App [ n: number = 0, View [ press() { app.n = 1 } ] ]", "DECLARE4055")).length, 1);
  assert.deepEqual(await warned("App [ n: number = 0, Control [ accessibilityRole = button, press() { app.n = 1 } ] ]", "DECLARE4055"), []);
  assert.deepEqual(await warned("App [ n: number = 0, v: View [ press() { app.n = 1 }, onClick() { this.press() } ] ]", "DECLARE4055"), []);
});

await test("an attribute of the program's own, written without a type, is told how to declare it", async () => {
  await says(`App [ count = 0, onClick() { count = count + 1 } ]`, "declare it with its type: 'count: number = 0'");
  // a name no code uses is a mistake about the class: declared, it would do nothing
  await silent(`App [ Text [ bold = true, text = "x" ] ]`, "declare it with its type");
  await silent(`App [ inputType: string = "", TextInput [ inputType = "email" ], onClick() { inputType = "a" } ]`, "To give this view");
  await says(`App [ Text [ align = center, text = "x" ] ]`, "'textAlign'");
});

// ── the hint tables outrank edit distance ────────────────────────────────────
// They know INTENT; edit distance only knows letters. A hinted name that is
// ALSO a real Declare name answers as itself (the collision is supported —
// surfaces.mjs — and `padding` on a View IS the attribute, not a hint); the
// hint still catches the same name in the wrong place — which for
// `padding` is the layout, the one place a CSS reader expects the inset to sit.
await test("an exact CSS name gets the concept, not a spelling", async () => {
  await says(`App [ View [ layout: SimpleLayout [ axis = y, padding = 4 ] ] ]`, "set 'padding' on the view, not on its layout");
  await says(`App [ View [ backgroundColor = red ] ]`, "— use 'fill'");
  await says(`App [ View [ zIndex = 1 ] ]`, "a later sibling draws above");
});

await test("a MISSPELLED CSS name still reaches its hint", async () => {
  // `colour` is one edit from `color`; the reader needs "use
  // 'textColor'", not "did you mean 'color'?" — which names nothing real
  await says(`App [ Text [ colour = red, text = "x" ] ]`, "use 'textColor'");
});

await test("hint-routing does not fire on a short string", async () => {
  // `zap` is one edit from `gap`, and a typo for nothing. Routing to a hint
  // asserts what the author was THINKING — a longer reach than naming a
  // spelling, so it wants more evidence than three characters can carry.
  await silent(`App [ zap = 1 ]`, "the layout's 'spacing'");
});

// REMOVED: "a retired spelling names its exact rewrite". Suggestions key on
// PRE-EXISTING priors — the CSS and React names a newcomer actually arrives
// with — never on our own rolling deprecations. A table of former Declare
// spellings serves a population that does not exist (nothing is written in this
// language yet, and no model has it in training data) while leaking history into
// a surface that should read as one current design. `materialize` now reports
// plainly that View has no such attribute.

await test("rotate/blur/transform point at the real doors, not into a wall", async () => {
  // `rotation` itself GRADUATED (2026-08-06, compositing.md Part II): it is a
  // View attribute now, so `rotation = 45` compiles instead of hinting — the
  // CSS-prior spellings around it still route to their true equivalents.
  await says(`App [ View [ rotate = 45 ] ]`, "rotation = 45");
  await says(`App [ View [ blur = 4 ] ]`, "d.filter");
  await says(`App [ View [ transform = 1 ] ]`, "draw(d: DrawContext)");
  await says(`App [ View [ mixBlendMode = 1 ] ]`, "blendMode = multiply");
  await says(`App [ View [ backdropFilter = 1 ] ]`, "frost(radius, saturation)");
});

// ── the DOM's and React Router's names: each miss names Declare's ────────────
await test("onDblClick and navigate name onDoubleClick and openURL", async () => {
  const warns = async (src) => ((await compile(src, { originDir: process.cwd() })).warnings ?? []).map((w) => w.message).join("\n");
  assert.ok((await warns(`App [ View [ width = 10, height = 10, onDblClick() { } ] ]`)).includes("'onDoubleClick'"),
    "a method named onDblClick (DECLARE4019) names onDoubleClick");
  await says(`App [ View [ onClick() { app.navigate("https://example.com") } ] ]`, "app.openURL(to)");
  await says(`App [ View [ onClick() { app.navigate("https://example.com") } ] ]`, "app.location.address");
});

await test("an overlay's show() names open, openFor and openAt; a CSS name says what to use", async () => {
  await says(`App [ m: ContextMenu [ ], View [ onContextMenu(e: PointerEvent) { app.m.showAt(this, e) } ] ]`, "openAt(v, e)");
  await says(`App [ View [ borderWidth = 1 ] ]`, "use 'stroke = { Stroke(1, 0xE2E5E9) }'");
  // a name Declare once used, and no other platform, is an ordinary unknown name
  await says(`App [ View [ blend = multiply ] ]`, "has no attribute 'blend'");
  await silent(`App [ View [ blend = multiply ] ]`, "blendMode = multiply");
});

await test("filter names visualFilter where nothing declares it", async () => {
  // the attribute: `filter` on a view names visualFilter, in either position…
  await says(`App [ View [ filter = VisualFilter.blur(4) ] ]`, "has no attribute 'filter' — use 'visualFilter'");
  await says(`App [ View [ onClick() { console.log(this.filter) } ] ]`, "'visualFilter'");
  // …and on a class with no view behind it, the CSS name still points there
  await says(`App [ Node [ filter = 1 ] ]`, "— use 'visualFilter'");
  // `filter` is an ordinary name now: a list, a method of one's own
  const clean = async (src) => assert.equal(await errText(src), "", "compiles");
  await clean(`App [ filter: string = "open", View [ filter: string = "all" ], Text [ text = { app.filter } ] ]`);
  await clean(`App [ filter(xs: number[]) -> number[] { return xs.filter((x) => x > 1) }, Text [ text = { "" + app.filter([1, 2, 3]).length } ] ]`);
  // the names a library class once used are ordinary names elsewhere
  await clean(`App [ View [ choices: string[] = [], selected: boolean = false, active: boolean = false ] ]`);
  const warns = async (src) => ((await compile(src, { originDir: process.cwd() })).warnings ?? []).map((w) => w.message).join("\n");
  assert.ok(!(await warns(`App [ View [ sortInput(x: number) { } ] ]`)).includes("applySort"));
  await clean(`App [ DataGrid [ applySort(column: string, direction: string) { super.applySort(column, direction) } ] ]`);
});

await test("a hint says what to use, never where the name came from", async () => {
  const T = await import("../runtime/dist/teach.js");
  const all = [T.CSS_ATTRIBUTE_HINTS, T.MEMBER_HINTS, T.HOST_GLOBAL_HINTS, ...Object.values(T.RENAMED_CLASS_MEMBERS)].flatMap((t) => Object.entries(t));
  assert.deepEqual(all.filter(([, h]) => /instinct|habit|reflex|\b(CSS|React|Flutter|HTML)'s\b/i.test(h)).map(([k]) => k), []);
});

// ── a CSS percentage inside { } ──────────────────────────────────────────────
await test("a percentage names the arithmetic that replaces it", async () => {
  await says(`App [ View [ width = { 100% } ] ]`, "there are no percentages");
  await says(`App [ View [ width = { 50% } ] ]`, "{ parent.width * 0.5 }");
  // trimmed — 33.3 arrives as 0.33299999999999996 unless it is rounded, and a
  // fix that reads worse than the error is not a fix
  await says(`App [ View [ height = { 33.3% } ] ]`, "{ parent.height * 0.333 }");
});

await test("a real modulo is not mistaken for a percentage", async () => {
  await silent(`App [ n: number = 7, View [ width = { app.n % 2 } ] ]`, "no percentages");
  await silent(`App [ n: number = 7, View [ width = { 100 % app.n } ] ]`, "no percentages");
});

// ── the globals a body may use are IN SCOPE for the checker ──────────────────
// The checker loads no DOM lib, so the prelude declares the host chores a body
// may use (URL, console, the URI escapes) by hand. The host's fetch and timers
// are declared too — a script block shares the prelude — but a body is
// answered with DataSource / afterDelay / Time instead.
await test("a handler may build a URL and escape a component; fetch is answered with DataSource", async () => {
  const src = `App [ Text [ text = "x", onClick() {
    const u = new URL("/x?a=1", "http://h"); u.searchParams.set("b", "2");
    console.log(u.toString(), encodeURIComponent("x y"));
  } ] ]`;
  const text = await errText(src);
  assert.equal(text, "", `expected a clean compile, got:\n  ${text}`);
  await says(`App [ Text [ text = "x", onClick() { fetch("/x") } ] ]`, "A request is a DataSource member");
});

await test("an unknown bare name names what a global IS, instead of offering 'a global' as the answer", async () => {
  await says(`App [ Text [ text = "x", onClick() { bogus(1) } ] ]`, "one of the globals a body may use (Math, JSON, Date, URL, console, …)");
});

// ── a typecheck error has a COLUMN ──────────────────────────────────────────
// Bodies are emitted verbatim into the check file, so tsc's character is the
// source column — offset by the `{` on a body's first line. Every typecheck
// position used to say col 1 (field report 2026-08-21).
await test("a typecheck error is positioned at its column — first body line, later line, expression body", async () => {
  const at = async (src) => {
    const r = await compile(src, { originDir: process.cwd() });
    assert.equal(r.errors.length, 1, r.errors.map((e) => e.message).join("\n"));
    return { line: r.errors[0].pos.line, col: r.errors[0].pos.col };
  };
  assert.deepEqual(await at(`App [\n  Text [ text = "x", onClick() { const s = "a"; s.nope() } ]\n]`), { line: 2, col: 51 });
  assert.deepEqual(await at(`App [\n  Text [ text = "x", onClick() {\n      const s = "a"\n      s.nope()\n  } ]\n]`), { line: 4, col: 9 });
  assert.deepEqual(await at(`App [\n  Text [ text = { "a".nope() } ]\n]`), { line: 2, col: 23 });
});

// ── a body may not WRITE a script { } variable ──────────────────────────────
// A body receives a const copy of every script binding; writing one threw
// "Assignment to constant variable" once per frame with a stack naming nothing,
// and passed every compile rung (field report 2026-08-21).
await test("a handler that assigns a script { } let is refused at resolution, naming the Declare shape", async () => {
  await says(`script { let counter = 0 }\nApp [ Text [ text = "x", onClick() { counter = counter + 1 } ] ]`, "'counter' is a script { } variable");
  await says(`script { let counter = 0 }\nApp [ Text [ text = "x", onClick() { counter += 1 } ] ]`, "'counter' is a script { } variable");
  {
    const r = await compile(`script { let counter = 0 }\nApp [ Text [ text = "x", onClick() { counter += 1 } ] ]`, { originDir: process.cwd() });
    assert.equal(r.diagnostics[0].code, "DECLARE4003");
  }
  await says(`script { var n = 0 }\nApp [ Text [ text = "x", onClick() { n++ } ] ]`, "'n' is a script { } variable");
  // reading one stays allowed (a body sees the value), and a const is untouched
  await silent(`script { let counter = 0 }\nApp [ Text [ text = "x", onClick() { console.log(counter) } ] ]`, "script { } variable");
  await silent(`script { const LIMIT = 3 }\nApp [ Text [ text = "x", onClick() { console.log(LIMIT) } ] ]`, "script { } variable");
  // a body-local of the same name shadows it and is writable
  await silent(`script { let counter = 0 }\nApp [ Text [ text = "x", onClick() { let counter = 1; counter = 2 } ] ]`, "script { } variable");
});

// ── host globals are refused BY NAME, with the Declare way ──────────────────
// Until 2026-08-23 the resolver admitted `document`/`process` (curated list +
// Node's globalThis) and the checker then refused them with TypeScript's own
// advice ("change lib to dom", "npm i @types/node").
await test("a host global in a body is refused at resolution with the Declare way, never TypeScript's lib advice", async () => {
  await says(`App [ Text [ text = "x", onClick() { console.log(document.title) } ] ]`, "'document' is the host's, and a program can't use it");
  await says(`App [ Text [ text = "x", onClick() { console.log(document.title) } ] ]`, "To reach a view, use its name");
  await says(`App [ Text [ text = "x", onClick() { console.log(process.env.HOME) } ] ]`, "'process' is the host's");
  await says(`App [ Text [ text = "x", onClick() { localStorage.setItem("k", "v") } ] ]`, "To keep data between visits");
  await says(`App [ Text [ text = "x", onClick() { requestAnimationFrame(() => {}) } ] ]`, "Time [ tick = frame, onTick(dt) ]");
  await silent(`App [ Text [ text = "x", onClick() { console.log(document.title) } ] ]`, "lib");
  await silent(`App [ Text [ text = "x", onClick() { console.log(process.env.HOME) } ] ]`, "@types/node");
  // the ES built-ins and the prelude stay in scope
  await silent(`App [ Text [ text = "x", onClick() { console.log(Math.max(1, 2), JSON.stringify({}), new Map(), Date.now(), structuredClone({})) } ] ]`, "host's");
});

await test("await in a body is refused in Declare's words, naming the DataSource and .then() shapes", async () => {
  await says(`App [ Text [ text = "x", onClick() { const r = await Promise.resolve(1); console.log(r) } ] ]`, "a { } body is synchronous — there is no 'await'");
  await silent(`App [ Text [ text = "x", onClick() { const r = await Promise.resolve(1); console.log(r) } ] ]`, "async functions");
});

// ── a bare enum token inside { } names its quoted form ──────────────────────
// `fontWeight = { active ? semibold : regular }` read as "cannot resolve
// 'semibold'" — the fix is mechanical and was not in the message (field report
// 2026-08-21).
await test("a bare enum token inside a { } body is answered with the quoted form", async () => {
  await says(`App [ on: boolean = true, Text [ text = "x", fontWeight = { app.on ? semibold : regular } ] ]`, `'semibold' is one of fontWeight's values`);
  await says(`App [ on: boolean = true, Text [ text = "x", fontWeight = { app.on ? semibold : regular } ] ]`, `write it as a string: "semibold"`);
  await says(`App [ on: boolean = true, Text [ text = "x", textAlign = { app.on ? right : left } ] ]`, `"right"`);
  // a token of ANOTHER slot is still simply unresolved
  await silent(`App [ on: boolean = true, Text [ text = { app.on ? semibold : "x" } ] ]`, "is one of");
});

// ── assigning read-only `.value` names the verbs, not TS's bare refusal ─────
// Field report 2026-08-21: guide says set([], v), the runtime's old advice said
// "assign .value", and TS 2540 refused that with no way forward. The remap
// closes the loop: the verbs, with the whole-document replace spelled out.
await test("assigning a Dataset's value is answered with the mutation verbs and set([], v)", async () => {
  const src = `App [ d: Dataset { { "n": 1 } }, Text [ text = "x", onClick() { app.d.value = ({ "n": 2 }) } ] ]`;
  await says(src, "'value' is read-only — data changes through the verbs");
  await says(src, "set([], v) replaces the whole document");
  await silent(src, "Cannot assign to");
});

// ── a per-frame Time that ignores dt is polling — a WARNING naming the habit ─
// "Nothing waits" (declare.md §1): the per-frame handler that checks state is
// the one imperative habit every field report has shown.
await test("a per-frame Time whose onTick never reads dt warns that it is polling; one that integrates, or a calendar tick, does not", async () => {
  const warnText = async (src) => {
    const r = await compile(src, { originDir: process.cwd() });
    assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("\n"));
    return r.warnings.map((w) => w.message).join("\n");
  };
  const polls = await warnText(`App [ ready: boolean = false, data: DataSource [ url = "x.json" ],
    Time [ tick = frame, onTick(dt: number) { if (app.data.loaded) { app.ready = true } } ] ]`);
  assert.ok(polls.includes("never reads 'dt'"), polls);
  assert.ok(polls.includes("Nothing waits"), polls);
  const integrates = await warnText(`App [ x0: number = 0, Time [ tick = frame, onTick(dt: number) { app.x0 = app.x0 + 60 * dt } ] ]`);
  assert.equal(integrates, "");
  // 'dt' inside a string is not a read
  const inString = await warnText(`App [ Time [ tick = frame, onTick(dt: number) { console.log("dt") } ] ]`);
  assert.ok(inString.includes("never reads 'dt'"));
  // a CALENDAR tick is an event, not a poll: ignoring dt there is the normal case
  const minuteTurns = await warnText(`App [ n: number = 0, Time [ tick = minute, onTick(dt: number) { app.n = app.n + 1 } ] ]`);
  assert.equal(minuteTurns, "", "tick = minute: onTick is 'when the minute turns'");
  const defaultTick = await warnText(`App [ n: number = 0, Time [ onTick() { app.n = app.n + 1 } ] ]`);
  assert.equal(defaultTick, "", "the default tick is second — a calendar tier");
});

// ── a { } that reads the ambient clock is a stopped clock — a WARNING (L-25) ──
await test("a { } reading Date.now() / new Date() warns that it evaluates once; a projection of a value, or a handler, does not", async () => {
  const warnText = async (src) => {
    const r = await compile(src, { originDir: process.cwd() });
    assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("\n"));
    return r.warnings.map((w) => w.message).join("\n");
  };
  const stopped = await warnText(`App [ Text [ text = { "" + new Date() } ] ]`);
  assert.ok(stopped.includes("reads new Date()") && stopped.includes("once and never again"), stopped);
  assert.ok(stopped.includes("Time member"), "names the member that carries time: " + stopped);
  const dateNow = await warnText(`App [ t: number = { Date.now() } ]`);
  assert.ok(dateNow.includes("reads Date.now()"), dateNow);
  // a value projected through Date is a derivation, not an ambient read
  const projected = await warnText(`App [ clock: Time [ tick = minute ], Text [ text = { new Date(app.clock.now).toLocaleTimeString() } ] ]`);
  assert.equal(projected, "", "new Date(value) is a projection");
  // a handler is a moment, and may read the moment
  const handler = await warnText(`App [ t: number = 0, onClick() { app.t = Date.now() } ]`);
  assert.equal(handler, "");
});

// ── a bare object literal inside { } — the #24 dead end, named (probe-based) ──
await test("a bare object literal inside { } names the real mistake; the double-brace form compiles; the paren idiom compiles with a hint; other errors keep their fragment", async () => {
  const r = await compile('App [ width = 100, height = 100, cfg: object = { a: "one", b: "two" } ]', { originDir: process.cwd() });
  assert.ok(r.errors.length > 0, "still an error");
  assert.ok(r.errors[0].message.includes('write = { { a: "one", b: "two" } }'), r.errors[0].message);
  // the empty object, the commonest case, is shown as its own line corrected
  const empty = await compile('App [ width = 100, height = 100, cfg: object = {} ]', { originDir: process.cwd() });
  assert.ok(empty.errors.length > 0 && empty.errors[0].message.includes("write = { {} }"), empty.errors[0]?.message);
  // The fix is the paren-FREE double-brace form; the runtime's own return(…) supplies
  // the disambiguating parens, so nesting the object in its own braces is enough.
  const ok = await compile('App [ width = 100, height = 100, cfg: object = { { a: "one", b: "two" } } ]', { originDir: process.cwd() });
  assert.deepEqual(ok.errors.map((e) => e.message), []);
  // The parenthesized form is TypeScript, so it compiles; a HINT names the
  // shorter form (DT 2026-10-08).
  const paren = await compile('App [ width = 100, height = 100, cfg: object = { ({ a: "one", b: "two" }) } ]', { originDir: process.cwd() });
  assert.deepEqual(paren.errors.map((e) => e.message), []);
  assert.ok((paren.hints ?? []).some((e) => e.message.includes("redundant parentheses")), JSON.stringify(paren.hints));
  const other = await compile('App [ width = 100, height = 100, n: number = { foo bar } ]', { originDir: process.cwd() });
  assert.ok(other.errors.length > 0 && !other.errors[0].message.includes("the inner the object"), other.errors[0]?.message);
});

await test("no 'shows' matches the initial location — the silently-invisible app is a warning (field report 2026-09-04)", async () => {
  // The report: `location: Location [ address = "" ]` with `shows = "home"` rendered display:none,
  // silently, forever — every screen's own `visible` evaluated correctly, and
  // `shows` gates presence independently. Now named at compile, with the
  // working names listed.
  const r = await compile(`App [ width=1, height=1, location: Location [ address = "" ],
      home: View [ shows = "home", Text [ text = "hi" ] ],
      browse: View [ shows = "browse", Text [ text = "b" ] ] ]`, { originDir: process.cwd() });
  const w = (r.warnings ?? []).filter((x) => /shows =/.test(x.message));
  assert.ok(w.length > 0, "warns");
  assert.match(w[0].message, /starting address is empty/);
  assert.match(w[0].message, /"home" \| "browse"/, "names the locations that would work");
  assert.equal(w[0].code, "DECLARE4008");
  // the correct spelling is quiet
  const ok = await compile(`App [ width=1, height=1, location: Location [ address = "home" ],
      home: View [ shows = "home", Text [ text = "hi" ] ] ]`, { originDir: process.cwd() });
  assert.equal((ok.warnings ?? []).filter((x) => /shows =/.test(x.message)).length, 0, "quiet when it matches");
  // …and so is an app whose default screen is simply UNGATED (birds' shelf IS
  // the empty address) — the bug is "nothing visible", not "something gated"
  const shelf = await compile(`App [ width=1, height=1, location: Location [ address = "" ],
      shelf: View [ Text [ text = "shelf" ] ],
      quiz: View [ shows = "quiz", Text [ text = "q" ] ] ]`, { originDir: process.cwd() });
  assert.equal((shelf.warnings ?? []).filter((x) => /shows =/.test(x.message)).length, 0, "an ungated default screen is correct");
  // …but only a VIEW counts as that screen. A Dataset or Time at root is a
  // child Element too, and counting one as "the visible screen" silenced this
  // warning on exactly the report's shape — every real app keeps data at root.
  // Caught in review (2026-09-04): the diagnostic built for their bug would
  // not have fired on their bug.
  const withData = await compile(`App [ width=1, height=1, location: Location [ address = "" ],
      d: Dataset { { "a": 1 } },
      clock: Time [ tick = second ],
      home: View [ shows = "home", Text [ text = "hi" ] ] ]`, { originDir: process.cwd() });
  assert.ok((withData.warnings ?? []).some((x) => /shows =/.test(x.message)), "data at root is not a screen — still warns");
});

await test("4005 for an authored union names ONLY the quoted spelling — there is no bare slot form to point at", async () => {
  const r = await compile(`class Fetcher extends View [ phase: "idle" | "loading" = "idle" ]
    App [ width=1, height=1, busy: boolean = false, f: Fetcher [ phase = { app.busy ? loading : idle } ] ]`, { originDir: process.cwd() });
  const e = r.errors.find((x) => x.code === "DECLARE4005");
  assert.ok(e, "4005 fires on the bare token in a body");
  assert.match(e.message, /written in quotes, as a bare value as in \{ \}: "loading"/);
  assert.doesNotMatch(e.message, /phase = loading/, "must not recommend the bare slot spelling the ruling forbids");
  // the built-in message is unchanged (the diagnostic's own documented case —
  // NOT axis, whose tokens x/y are also every View's attribute names and so
  // resolve as member references, never as bare tokens)
  const b = await compile(`App [ width=1, height=1, strong: boolean = true, t: Text [ text = "a", fontWeight = { app.strong ? semibold : regular } ] ]`, { originDir: process.cwd() });
  const be = b.errors.find((x) => x.code === "DECLARE4005");
  assert.ok(be, "4005 fires for a built-in too");
  assert.match(be.message, /bare only as the whole value \(fontWeight = semibold\)/);
});

await test("a class named like a whitelisted rich-text tag takes nothing over, so nothing warns", async () => {
  // A tag becomes a view only through a `tagViews` entry, so a class literally
  // called `code` leaves every `<code>` the tag it is — there is nothing to say.
  const r = await compile(`class code extends View [ width = 10, height = 10, fill = navy ]
    App [ width = 400, height = 100, HTMLText [ width = 380, html = "<p>a <code>b</code></p>" ] ]`, { originDir: process.cwd() });
  assert.equal((r.warnings ?? []).filter((x) => /hides the rich-text tag/.test(x.message)).length, 0,
    (r.warnings ?? []).map((x) => x.message).join(" | "));
});

// ── the idiom passes: a hint and two warnings that name the word ────────────
// Each is decided STRUCTURALLY — an AST shape, a schema chain — so the negative
// cases below are the whole test: an idiom diagnostic that fires on a program
// doing something legitimate is worse than one that never fires at all.

const idiom = async (src) => {
  const r = await compile(src, { originDir: process.cwd() });
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("\n"));
  return r;
};
const codes = (r, code) => (r.diagnostics ?? []).filter((d) => d.code === code);

await test("DECLARE4011: a hand-written centering is a HINT naming x = center — every spelling of it, and nothing looser", async () => {
  const box = (attrs) => `App [ width = 400, height = 300, View [ width = 50, height = 20, ${attrs} ] ]`;
  const one = async (attrs) => {
    const r = await idiom(box(attrs));
    const h = codes(r, "DECLARE4011");
    assert.equal(h.length, 1, `expected one hint for ${attrs}, got ` + JSON.stringify((r.diagnostics ?? []).map((d) => d.rendered)));
    return h[0];
  };
  // the canonical shape, and the exact code / phase / severity it carries
  const d = await one(`x = { (parent.width - this.width) / 2 }`);
  assert.equal(d.code, "DECLARE4011");
  assert.equal(d.phase, "name");
  assert.equal(d.severity, "hint", "style is a hint — the author may have a reason, so it never blocks");
  assert.match(d.message, /this is x = center/, "the fix is the message");
  assert.match(d.message, /re-resolves when either width changes/, "…and why the word beats the arithmetic");
  assert.ok(d.rendered.startsWith("hint: "), "a hint renders marked, like a warning: " + d.rendered);
  // the variants
  assert.match((await one(`y = { (parent.height - this.height) / 2 }`)).message, /this is y = center/);
  await one(`x = { (parent.width - this.width) * 0.5 }`);
  await one(`x = { 0.5 * (parent.width - this.width) }`);          // the operands commuted
  await one(`x = { ((parent.width - this.width)) / 2 }`);          // an extra pair of parentheses
  await one(`x = { ((parent.width) - (this.width)) / 2 }`);
  await one(`x = { (parent.width - width) / 2 }`);                 // the bare name that resolves to this.width
  await one(`x = { parent.width / 2 - this.width / 2 }`);          // the distributed spelling

  // `classroot` counts as the parent exactly where it IS the parent
  const asParent = await idiom(`class Tile extends View [ width = 200, height = 100,
      dot: View [ width = 10, height = 10, x = { (classroot.width - this.width) / 2 } ] ]
    App [ width = 400, height = 300, Tile [ ] ]`);
  assert.equal(codes(asParent, "DECLARE4011").length, 1, "classroot IS the parent one level down");
  const notParent = await idiom(`class Tile extends View [ width = 200, height = 100,
      row: View [ width = 100, height = 50,
        dot: View [ width = 10, height = 10, x = { (classroot.width - this.width) / 2 } ] ] ]
    App [ width = 400, height = 300, Tile [ ] ]`);
  assert.equal(codes(notParent, "DECLARE4011").length, 0, "two levels down, classroot is not the parent — that is not a centering");

  // …and a hint never enters `warnings`, so a caller counting warnings counts
  // only what might be wrong
  const r = await idiom(box(`x = { (parent.width - this.width) / 2 }`));
  assert.deepEqual(r.warnings, [], "a hint is not a warning");
  assert.equal(r.hints.length, 1);
  assert.match(r.report, /1 hint/, "the report counts hints on their own line");
});

await test("DECLARE4011: the near misses stay silent — the same arithmetic in another slot, a literal slack, a margin", async () => {
  const box = (attrs) => `App [ width = 400, height = 300, View [ width = 50, height = 20, ${attrs} ] ]`;
  const quiet = async (attrs, why) => {
    const r = await idiom(box(attrs));
    assert.equal(codes(r, "DECLARE4011").length, 0, why + ": " + JSON.stringify((r.diagnostics ?? []).map((d) => d.rendered)));
  };
  // A HALF-GAP: the identical expression, in a slot that is not a position.
  // Only x/y are judged, because only x/y have `center` to offer.
  await quiet(`cornerRadius = { (parent.width - this.width) / 2 }`, "a half-gap is arithmetic");
  await quiet(`x = { (parent.width - 18) / 2 }`, "a literal slack is not provably this box");
  await quiet(`x = { (parent.width - this.width) / 2 + 10 }`, "a term added to it is a margin");
  await quiet(`x = { (parent.width - this.width) / 3 }`, "a third is not a half");
  await quiet(`x = { (this.width - parent.width) / 2 }`, "the subtraction the other way round is not a centering");
  await quiet(`x = { (parent.width - this.height) / 2 }`, "the cross axis is a different measurement");
  await quiet(`x = { (parent.width + this.width) / 2 }`, "a sum is not the slack");
});

await test("DECLARE4012: an Animator nothing can start warns; the legitimate never-started shapes do not", async () => {
  const anim = (extra, method = "") => `App [ width = 400, height = 300,
    View [ width = 100, height = 100${method},
      pulse: Animator [ attribute = opacity, to = 0.2, duration = 200${extra} ] ] ]`;

  const dead = await idiom(anim(""));
  const w = codes(dead, "DECLARE4012");
  assert.equal(w.length, 1, JSON.stringify((dead.diagnostics ?? []).map((d) => d.rendered)));
  assert.equal(w[0].code, "DECLARE4012");
  assert.equal(w[0].phase, "name");
  assert.equal(w[0].severity, "warning");
  assert.match(w[0].message, /nothing starts this Animator/);
  assert.match(w[0].message, /no body calls pulse\.start\(\)/, "names what it looked for");
  assert.match(w[0].message, /started = true/, "names the fix");
  assert.match(w[0].message, /A Spring needs neither/, "names the one shape that is exempt");

  const silent = async (src, why) => {
    const r = await idiom(src);
    assert.equal(codes(r, "DECLARE4012").length, 0, why + ": " + JSON.stringify((r.diagnostics ?? []).map((d) => d.rendered)));
  };
  await silent(anim(", started = true"), "started = true is the request");
  await silent(anim(", started = false"), "an explicit started = false is a decision, not an oversight");
  await silent(`App [ width = 400, height = 300, open: boolean = false,
    View [ width = 100, height = 100,
      pulse: Animator [ attribute = opacity, to = 0.2, duration = 200, started = { app.open } ] ] ]`,
    "a bound started is driven by the fact it reads");
  await silent(anim("", `, onClick() { this.pulse.start() }`), "a handler starts it by name");
  await silent(`class Tile extends View [ width = 100, height = 100,
      onInit() { classroot.pulse.start() },
      pulse: Animator [ attribute = opacity, to = 0.2, duration = 200 ] ]
    App [ width = 400, height = 300, Tile [ ] ]`, "…through any path that names it");
  // A SPRING is never start()-triggered — it wakes on its reactive `to`, so
  // "never started" is its normal life and warning there would be wrong.
  await silent(`App [ width = 400, height = 300, open: boolean = false,
    View [ width = 100, height = 100,
      slide: Spring [ attribute = height, to = { app.open ? 200 : 100 }, duration = 424, bounce = 0.12 ] ] ]`,
    "a Spring follows its to");
  await silent(`App [ width = 400, height = 300, q: number = 0, m: Momentum [ attribute = q ], onClick() { m.glideTo(80) } ]`,
    "a Momentum sent to a place is started by it");
  // A GROUP drives its members: a member's own `started` is ignored, so the
  // members must not be judged on it.
  await silent(`App [ width = 400, height = 300,
    View [ width = 100, height = 100,
      g: AnimatorGroup [ attribute = opacity, started = true, process = sequential,
        Animator [ to = 1, duration = 100 ],
        Animator [ to = 0, duration = 100 ] ] ] ]`, "a grouped member is driven by its group");
  // The class BODY is a definition; the use site is where `started` is set.
  await silent(`class Pulse extends Animator [ attribute = opacity, to = 0.2, duration = 200 ]
    App [ width = 400, height = 300, View [ width = 100, height = 100, p: Pulse [ started = true ] ] ]`,
    "a class body declares the motion; the use site requests it");
  await silent(`class Pulse extends Animator [ attribute = opacity, to = 0.2, duration = 200, started = true ]
    App [ width = 400, height = 300, View [ width = 100, height = 100, p: Pulse [ ] ] ]`,
    "…and a started inherited from the class counts");
  // An unattributable start() call silences the pass program-wide: under-
  // reporting is the right way to be wrong about a warning like this.
  await silent(`App [ width = 400, height = 300,
    View [ width = 100, height = 100,
      onClick() { (this.parent as any).start() },
      pulse: Animator [ attribute = opacity, to = 0.2, duration = 200 ] ] ]`,
    "a start() this pass cannot attribute keeps it quiet");
  // …and a group nobody starts is the same miss, named for what it is
  const group = await idiom(`App [ width = 400, height = 300,
    View [ width = 100, height = 100,
      g: AnimatorGroup [ attribute = opacity, process = sequential,
        Animator [ to = 1, duration = 100 ] ] ] ]`);
  const gw = codes(group, "DECLARE4012");
  assert.equal(gw.length, 1, "the group itself is the one nothing starts");
  assert.match(gw[0].message, /nothing starts this AnimatorGroup/);
});

await test("DECLARE4013: a press() override on a Button warns and names onClick; the same override on a Control is correct and silent", async () => {
  const r = await idiom(`App [ width = 400, height = 300, n: number = 0,
    Button [ label = "Go", press() { app.n = app.n + 1 } ] ]`);
  const w = codes(r, "DECLARE4013");
  assert.equal(w.length, 1, JSON.stringify((r.diagnostics ?? []).map((d) => d.rendered)));
  assert.equal(w[0].code, "DECLARE4013");
  assert.equal(w[0].phase, "name");
  assert.equal(w[0].severity, "warning");
  assert.match(w[0].message, /press\(\) on Button replaces Button's activation path/);
  assert.match(w[0].message, /answers Space and Enter/, "names the behaviour the author gets");
  assert.match(w[0].message, /Put the action in onClick\(\)/, "names the fix");

  // The test is the SCHEMA CHAIN, never the tag's spelling — a subclass of
  // Button inherits the inversion and the trap with it.
  const sub = await idiom(`class Fancy extends Button [ cornerRadius = 4 ]
    App [ width = 400, height = 300, n: number = 0, Fancy [ label = "Go", press() { app.n = app.n + 1 } ] ]`);
  assert.equal(codes(sub, "DECLARE4013").length, 1, "a Button subclass is a Button");
  const inClass = await idiom(`class Fancy extends Button [ press() { classroot.label = "x" } ]
    App [ width = 400, height = 300, Fancy [ label = "Go" ] ]`);
  assert.equal(codes(inClass, "DECLARE4013").length, 1, "…and a class body that overrides it is judged by its base");
  assert.match(codes(inClass, "DECLARE4013")[0].message, /press\(\) on Fancy/);

  // Chapter 11 teaches press() overriding on a Control, and it is correct
  // there: every other control routes the pointer through press().
  const control = await idiom(`App [ width = 400, height = 300, n: number = 0,
    Control [ width = 80, height = 30, press() { app.n = app.n + 1 }, onClick() { if (!this.disabled) this.press() } ] ]`);
  assert.equal(codes(control, "DECLARE4013").length, 0, "press() on a Control is the documented shape");
  const ownClass = await idiom(`class Tab extends Control [ width = 80, height = 30, press() { classroot.parent.width = 10 } ]
    App [ width = 400, height = 300, Tab [ ] ]`);
  assert.equal(codes(ownClass, "DECLARE4013").length, 0, "a Control subclass is still a Control");
  // …and the library's own Button, which DECLARES press() rather than
  // overriding it, is never the author's mistake
  const plain = await idiom(`App [ width = 400, height = 300, n: number = 0,
    Button [ label = "Go", onClick() { app.n = app.n + 1 } ] ]`);
  assert.equal(codes(plain, "DECLARE4013").length, 0, "the library's Button.press() is the definition, not an override");
});
// A subclass re-declaring an inherited child compiled clean and died at boot
// ("already a member of the running B"). It is refused at compile, naming the
// base that owns the child; `layout:` is the attribute form and stays legal.
await test("a subclass cannot re-declare an inherited child — said at compile, naming the owner", async () => {
  await says(`class A extends View [ width = 100, height = 40, inner: View [ width = 10, height = 10 ] ]
    class B extends A [ inner: View [ width = 20, height = 20 ] ]
    App [ B [ ] ]`, "'inner' is a child B inherits from A");
  await says(`class MyButton extends Button [ _run: Text [ text = "x" ] ]
    App [ MyButton [ label = "hi" ] ]`, "'_run' is a child MyButton inherits from Button");
  await silent(`class A extends View [ width = 100, height = 40, layout: SimpleLayout [ axis = y ] ]
    class B extends A [ layout: SimpleLayout [ axis = x ] ]
    App [ B [ ] ]`, "inherits from");
});

await test("ChangeEvent.changed called as a function names it a list and shows the question", async () => {
  await says(`App [ width = 200, height = 100, seat: string = "", n: number = 0, trackChanges = ["seat"],
    onChange(e: ChangeEvent) { if (e.changed("seat")) n = n + 1 } ]`, "'changed' is the list of what changed");
});

// A Codex Venue run reached past its Form into the page for the password field
// (2026-10-31). The page is what the runtime drew; a browser script's own work —
// the clipboard, storage, a new window — is not a lookup and stays silent.
await test("a browser script that looks up elements in the page is warned; one that does its own work is not", async () => {
  const lookup = await idiom(`script [ host = browser ] {
      function tidy(): void { const p = document.querySelector<HTMLInputElement>("input"); if (p) p.setAttribute("form", "x") }
    }
    App [ width = 200, height = 100, onInit() { tidy() } ]`);
  assert.equal(codes(lookup, "DECLARE4033").length, 1);
  const own = await idiom(`script [ host = browser ] {
      function copy(t: string): void { void navigator.clipboard.writeText(t); localStorage.setItem("k", t); window.open("https://example.com") }
    }
    App [ width = 200, height = 100, onInit() { copy("x") } ]`);
  assert.equal(codes(own, "DECLARE4033").length, 0);
});

// Presentify run 1's audit (2026-10-31): where a refusal points, and two things
// the compiler accepted that could never work.
await test("an included file's parse error names the file, and says an expression goes in braces", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dir = tempDir("declare-include-");
  writeFileSync(join(dir, "part.declare"), "class P [ width = 100, height = 50,\n    graveyard: any = ({}) ]\n");
  writeFileSync(join(dir, "dup.declare"), "class R [ width = 1, height = 1 ]\n");
  const r = await compile(`include [ "part.declare" ]\nApp [ width = 300, height = 200, P [ ] ]`, { originDir: dir });
  const e = (r.errors ?? [])[0];
  assert.equal(e?.pos?.file, "part.declare", e?.message);
  assert.match(e.message, /goes in braces/);
  const d = await compile(`include [ "dup.declare" ]\nApp [ width = 300, height = 200,\n    home: View [ width = 10, height = 10 ],\n    home() { } ]`, { originDir: dir });
  assert.match((d.errors ?? [])[0]?.message ?? "", /first at line 3, col 5/, "the first one's line is the file's, not the merged program's");
});
await test("a TextInput aligns and slants its text, as a Text does", async () => {
  const r = await compile(`App [ width = 300, height = 200, TextInput [ width = 200, accessibilityLabel = "Title", textAlign = center, italic = true ] ]`);
  assert.deepEqual((r.errors ?? []).map((e) => e.message), []);
});

// Quieting is a fact the program states (or a run passes), never a code switched
// off: lint = false drops advice; devices = desktop drops what matters only on a
// phone. Errors and bugs can't be quieted, and what was quieted is counted.
await test("defaultFlags quiet lint and another device's findings, and say how many", async () => {
  const src = (flags) => `${flags}
App [ width = 300, height = 200,
    f: TextInput [ fontSize = 13, width = 100, accessibilityLabel = "Name" ],
    v: View [ width = 10, height = 10, x = { app.width > 1 ? (app.width > 2 ? 1 : (app.width > 3 ? 2 : 3)) : 4 } ] ]`;
  const codes = (r) => r.diagnostics.map((d) => d.code);
  const all = await compile(src(""));
  assert.ok(codes(all).includes("DECLARE3005") && codes(all).includes("DECLARE4025"), codes(all).join());
  assert.equal(all.diagnostics.find((d) => d.code === "DECLARE3005").category, "devices");
  assert.equal(all.diagnostics.find((d) => d.code === "DECLARE4025").category, "lint");
  const quiet = await compile(src("defaultFlags [ lint = false, devices = desktop ]"));
  assert.deepEqual(codes(quiet).filter((c) => c === "DECLARE3005" || c === "DECLARE4025"), []);
  assert.deepEqual(quiet.quieted.map((q) => q.by).sort(), ["devices = desktop", "lint = false"]);
  assert.match(quiet.report, /quieted by lint = false/);
  assert.ok(quiet.program !== undefined, "a compile that quieted a finding still carries its program");
  const run = await compile(src("defaultFlags [ lint = false ]"), { lint: true });
  assert.ok(codes(run).includes("DECLARE4025"), "a run's own flag overrides the program's");
  const phone = await compile(src("defaultFlags [ devices = mobile ]"));
  assert.ok(codes(phone).includes("DECLARE3005"), "a mobile program keeps the phone's findings");
});

// ── Ledger run 6's audit ───────────────────────────────────────────────────
// A method body checks against its `-> Ret`, as an expression body checks
// against its slot; an override that omits or loosens it checks against the base's.
await test("a method's return is checked against its declared type", async () => {
  await says(`App [ width = 300, height = 100, a() -> number { return "x" } ]`, "Type 'string' is not assignable to type 'number'");
  await says(`class Meter [ a() -> number { return "x" }, t: string = { "" + this.a() } ]
App [ width = 300, height = 100, Meter [ ] ]`, "Type 'string' is not assignable to type 'number'");
  await says(`schema Pair [ name: string, message: string ]
App [ width = 300, height = 100, b() -> Pair[] { return [ ({ field: "f", message: "m" }) ] } ]`, "'field' does not exist in type 'Pair'");
  assert.equal(await errText(`App [ width = 300, height = 100, a() -> number { return 4 }, b() { return "anything" } ]`), "");
});

await test("an override that loosens or omits its return type is checked against the base's", async () => {
  for (const ret of ["-> array", "-> any", ""]) {
    await says(`class Editor extends Form [ refusal(body: object) ${ret} { return [ ({ field: "amount", message: "Too much" }) ] } ]
App [ width = 300, height = 100, Editor [ ] ]`, "'field' does not exist in type 'FormProblem'");
  }
  assert.equal(await errText(`class Editor extends Form [ refusal(body: object) -> array {
    if (body == null) return super.refusal(body)
    return [ ({ name: "amount", message: "Too much" }) ] } ]
App [ width = 300, height = 100, Editor [ ] ]`), "");
});

await test("classroot.X, where X is the state of the frame the body sits inside, offers provided", async () => {
  const src = `class ChartFrame [ asTable: boolean = false ]
class Page [ ChartFrame [ Text [ visible = { !classroot.asTable }, text = "chart" ] ] ]
App [ width = 200, height = 100, Page [ ] ]`;
  await says(src, `@asTable`);
  await silent(src, "declare it");
});

await test("HTMLText's text names html; a Segmented takes a form name", async () => {
  await says(`App [ width = 300, height = 100, HTMLText [ text = "<b>hi</b>" ] ]`, "use 'html'");
  await silent(`App [ width = 300, height = 100, ch: string = "a", Segmented [ name = "channel", value <-> app.ch, items = { [ ({ id: "a", label: "A" }) ] } ] ]`, "not a form field");
});

await test("a script naming a shared function is told it is one", async () => {
  await says(`script { function escapeHtml(s: string): string { return s } }
App [ width = 100, height = 100 ]`, "'escapeHtml' is the shared function escapeHtml(s) every { } body already has — use it, or name yours differently");
});

await test("DECLARE4025 counts only the parts a name could be given", async () => {
  const codes = async (src) => (await compile(src, { originDir: process.cwd() })).diagnostics.map((d) => d.code);
  const named = await codes(`App [ width = 200, height = 100,
    a: boolean = true, b: boolean = true, c: boolean = true, d: boolean = true, e: boolean = true,
    ready: boolean = { app.a && app.b && !app.c && app.d && app.e } ]`);
  assert.ok(!named.includes("DECLARE4025"), named.join());
  const tangled = await codes(`App [ width = 200, height = 100, n: number = 1,
    ready: boolean = { app.n > 1 && app.n < 9 && app.n != 4 && app.n % 2 == 1 } ]`);
  assert.ok(tangled.includes("DECLARE4025"), tangled.join());
});

// Murmur run 17: tsc's "change the 'lib' option" names a setting no program has;
// a class's data body belongs on an instance; a `parent.X` miss says where X is.
await test("an ES2023 method says { } code is ES2022, with the ES2022 form", async () => {
  await says(`App [ xs: number[] = [1, 2], Text [ text = { "" + app.xs.findLast((x) => x < 2) } ] ]`, "{ } code is ES2022 — write [...xs].reverse().find");
  await silent(`App [ xs: number[] = [1, 2], Text [ text = { "" + app.xs.findLast((x) => x < 2) } ] ]`, "lib");
});

await test("a { } data body after a class's [ ] says data goes on an instance", async () => {
  await says(`schema H [ me: string ]
class S extends Dataset [ schema = H ] { { "me": "p1" } }
App [ s: S [ ] ]`, "data belongs to an instance: s: S { { … } }");
});

await test("a member missed on parent names where it is in the class", async () => {
  await says(`class T extends View [ width = 100, height = 100,
    feed: View [ scrolls = y, list: View [ layout: SimpleLayout [ axis = y ] ] ],
    chip: View [ Text [ text = { "" + parent.list.firstVisibleRow } ] ] ]
App [ T [ ] ]`, "'classroot.feed.list'");
});

await test("a datapath where a class is used that takes its own list's record away is DECLARE4054, naming the list and the fix", async () => {
  const warned = async (cls, use) => {
    const r = await compile(`${cls}
      App [ m: Dataset { { "rows": [] } }, d: Dataset { { "rows": [], "one": {} } }, box: View [ datapath = { app.d.value }, ${use} ] ]`, { originDir: process.cwd() });
    assert.deepEqual(r.errors.map((e) => e.message), []);
    return r.warnings.filter((w) => w.code === "DECLARE4054").map((w) => w.message);
  };
  const LIST = "View [ datapath = :rows[] ]", OWN = "datapath = { app.m.value }";
  const pick = (inside) => `class Pick extends View [ ${OWN}, ${inside} ]`;
  for (const use of ["Pick [ datapath = :one ]", "Pick [ datapath = :rows[] ]", "Pick [ datapath = { app.d.value } ]"]) {
    const w = await warned(pick(LIST), use);
    assert.equal(w.length, 1, use);
    assert.match(w[0], /replaces the one Pick sets itself, which its list ':rows\[\]' reads.*put the list in a view inside Pick/);
  }
  assert.equal((await warned(pick(`View [ ${LIST} ]`), "Pick [ datapath = :one ]")).length, 1, "a list deeper in, over the same record");
  assert.match((await warned(`${pick(LIST)}\nclass Sub extends Pick [ ]`, "Sub [ datapath = :one ]"))[0], /the one Sub has from Pick/);
  for (const [cls, use] of [
    [pick(LIST), "Pick [ ]"],                                                                   // its own record stands
    [`class Pick extends View [ View [ ${OWN}, ${LIST} ] ]`, "Pick [ datapath = :one ]"],       // the fix
    [pick("width = 5"), "Pick [ datapath = :one ]"],                                            // no list to lose
    [`class Pick extends View [ ${LIST} ]`, "Pick [ datapath = :one ]"],                        // the list is for the use's record
  ]) assert.deepEqual(await warned(cls, use), [], cls);
});

await test("a class used nowhere yet reads the tokens of the program's own theme; a misspelled one still isn't", async () => {
  const { compile: c } = await import("../compiler/dist/compile-node.js");
  const of = async (token) => (await c(`class Mine extends SanFrancisco [ brandish: Color = #336699 ]
class Later extends View [ fill = { @theme.${token} } ]
App [ width = 200, height = 100, theme = { m }, m: Mine [ ] ]`)).errors.map((e) => e.message);
  assert.deepEqual(await of("brandish"), []);
  assert.match((await of("brandsih"))[0], /'brandsih' is not a member of Mine — did you mean 'brandish'\?/);
});

await test("an icon named by a word is a reference to its class: at a use, or in a class of the program's", async () => {
  const { compile: c } = await import("../compiler/dist/compile-node.js");
  const { usedClassNames } = await import("../compiler/dist/program-build.js");
  for (const src of [`App [ b: Button [ iconLeft = "CopyIcon" ] ]`, `class Dup extends Button [ iconRight = "CopyIcon" ]\nApp [ b: Dup [ ] ]`]) {
    const r = await c(src);
    assert.deepEqual(r.errors, []);
    assert.ok(r.program.classes.some((k) => k.name === "CopyIcon") && usedClassNames(r.program).includes("CopyIcon"), src);
  }
});

summarize("diagnostics-hints");
