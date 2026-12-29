// test/declare-help.test.mjs — the help tool KEEPS ITS TWO CONTRACTS.
//
// declare-help (tools/declare-help.mjs, design: docs/system-design/
// declare-help.md) promises: negative knowledge is a success (exit 0), a true
// miss is honest (exit 1, naming what was searched), answers are deterministic
// and budgeted, and its manners are the compiler's own — imported from the
// shared teach module, never copied. These gates hold each promise against the
// live model, so a schema change that orphans an answer fails here, not in an
// agent's session.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CSS_ATTRIBUTE_HINTS } from "../runtime/dist/teach.js";
import { test, summarize } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = join(ROOT, "tools/declare-help.mjs");
const model = JSON.parse(readFileSync(join(ROOT, "docs/declare-model.json"), "utf8"));

// THE TOOL IS ASKED ABOUT A SPREAD; THE MODEL IS CHECKED FOR EVERY ENTRY. Each
// question is a process that loads the whole model (~60 ms), and asking every
// attribute, synonym and class one by one took three minutes. What can differ per
// entry is the model's data — an entry missing, a synonym pointing nowhere — and
// that is checked here for all of them, in-process; the tool's lookup is one path
// for every entry, so it is asked about the first, the last and an even spread.
const spread = (xs, n = 16) => xs.length <= n ? xs : [...new Set(Array.from({ length: n }, (_, i) => xs[Math.round(i * (xs.length - 1) / (n - 1))]))];
/** `member` reached on `cls` or up its chain, as the scoped form resolves it. */
const inModel = (cls, member) => {
  for (let c = cls, k = 0; c && k < 40; c = model.reference[c]?.extends, k++) if (model.reference[`${c}.${member}`] !== undefined) return true;
  return false;
};

/** Run the tool; never throws — returns { code, out } for both outcomes. */
function help(...args) {
  try {
    return { code: 0, out: execFileSync("node", [TOOL, ...args], { encoding: "utf8" }) };
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout ?? "") + (e.stderr ?? "") };
  }
}

// ── every foreign name in the hint table answers, verbatim ───────────────────
await test("every CSS_ATTRIBUTE_HINTS key answers with its own hint", () => {
  for (const [name, hint] of Object.entries(CSS_ATTRIBUTE_HINTS)) {
    const r = help(name);
    assert.equal(r.code, 0, `'${name}' should answer (exit 0)`);
    assert.ok(r.out.includes(hint), `'${name}' should carry its hint verbatim, got:\n${r.out}`);
  }
});

// ── every schema class and attribute resolves ────────────────────────────────
await test("every kernel and library class answers as a class", () => {
  const classes = [...Object.keys(model.spine.schemas), ...Object.keys(model.spine.librarySchemas)];
  for (const cls of classes) assert.ok(model.reference[cls] !== undefined, `class '${cls}' is in the reference`);
  for (const cls of spread(classes)) {
    const r = help(cls);
    assert.equal(r.code, 0, `class '${cls}' should answer`);
    assert.ok(r.out.startsWith(`${cls} — `), `class '${cls}' should lead with its own name, got:\n${r.out.slice(0, 120)}`);
  }
});

await test("every attribute of every schema resolves through the scoped form", () => {
  const all = [];
  for (const [tier, schemas] of [["kernel", model.spine.schemas], ["library", model.spine.librarySchemas]]) {
    for (const [cls, s] of Object.entries(schemas)) for (const attr of Object.keys(s.attrs)) all.push([tier, cls, attr]);
  }
  for (const [tier, cls, attr] of all) assert.ok(inModel(cls, attr), `${tier} ${cls}.${attr} is in the reference, on the class or up its chain`);
  for (const [tier, cls, attr] of spread(all, 32)) {
    const r = help(`${cls}.${attr}`);
    assert.equal(r.code, 0, `${tier} ${cls}.${attr} should answer`);
    assert.ok(!r.out.includes("has no member"), `${cls}.${attr} should not read as a miss:\n${r.out.slice(0, 200)}`);
  }
});

// ── the concept table: every synonym target resolves, every negative answers ─
await test("every concept synonym points at a live reference entry", () => {
  const synonyms = Object.entries(model.spine.concepts.synonyms);
  for (const [syn, target] of synonyms) assert.ok(model.reference[target], `synonym '${syn}' targets '${target}', which is not in the reference`);
  for (const [syn] of spread(synonyms)) {
    const r = help(syn);
    assert.equal(r.code, 0, `concept '${syn}' should answer`);
  }
});

await test("negative knowledge is a SUCCESS: each entry answers its triggers, exit 0", () => {
  // each entry carries its own answer, so one of its terms asks it
  for (const neg of model.spine.concepts.negative) {
    for (const term of neg.terms.slice(0, 1)) {
      const r = help(term);
      assert.equal(r.code, 0, `negative term '${term}' should exit 0 — the absence IS the answer`);
      assert.ok(r.out.trim().startsWith("No "), `'${term}' should state the absence first, got:\n${r.out.slice(0, 120)}`);
    }
  }
});

// ── the compiler's manners: near-miss, scoped exactly as check.ts would ──────
await test("Text.lineheight produces the did-you-mean, naming the real entry", () => {
  const r = help("Text.lineheight");
  assert.equal(r.code, 0);
  assert.ok(r.out.includes("did you mean 'lineHeight'"), r.out);
  assert.ok(r.out.includes("Text.lineHeight"), "should hand back the scoped id to ask next");
});

await test("a member asked by another platform's name past a spelling slip names the members sharing its stem", () => {
  const r = help("View.children");
  assert.equal(r.code, 0);
  assert.ok(r.out.includes("related: childViews"), r.out);
});

await test("a diagnostic code answers; an out-of-register code says so", () => {
  const known = help("DECLARE7001");
  assert.equal(known.code, 0);
  assert.ok(known.out.includes("DECLARE7001 — constraint family"), known.out);
  assert.ok(known.out.includes("reads cannot be worked out before it runs"), "and what that family covers: " + known.out);
  const unknown = help("DECLARE9999");
  assert.equal(unknown.code, 0, "an out-of-register code is an ANSWER (the register's bounds), not a miss");
  assert.ok(unknown.out.includes("no diagnostic"), unknown.out);
});

// ── the two honesty contracts ────────────────────────────────────────────────
await test("a true miss exits 1 and names what was searched", () => {
  const r = help("quantum entanglement");
  assert.equal(r.code, 1, "nothing answers this — it must exit 1");
  assert.ok(r.out.includes("searched"), "the miss must say what was searched");
  assert.ok(r.out.includes("reference"), r.out);
});

await test("deterministic: same query, same bytes", () => {
  for (const q of ["View", "Slider.value", "scrolls", "borderWidth", "leading"]) {
    assert.equal(help(q).out, help(q).out, `'${q}' must be byte-stable`);
  }
});

// ── the budget: no answer exceeds its ceiling without saying so ──────────────
await test("answers hold the line budget, eliding by pointer", () => {
  for (const q of ["View", "App", "Segmented", "DataGrid"]) {
    const lines = help(q).out.trimEnd().split("\n");
    assert.ok(lines.length <= 41, `'${q}' answered ${lines.length} lines — the budget is 40 (+1 elision pointer)`);
    if (lines.length === 41 || lines.at(-1).includes("elided")) {
      assert.ok(help(q, "--all").out.length > help(q).out.length, `'${q}' elides, so --all must lift it`);
    }
  }
});

// ── the shared { } vocabulary answers as its own tier ────────────────────────
await test("every shared interface, alias, function and namespace answers", () => {
  const sh = model.spine.types.shared;
  for (const [list, label] of [["interfaces", "interface"], ["aliases", "alias"], ["functions", "function"], ["namespaces", "namespace"]]) {
    for (const x of spread(sh[list] ?? [], 8)) {
      const r = help(x.name);
      assert.equal(r.code, 0, `shared ${label} '${x.name}' should answer`);
      assert.ok(!r.out.includes("appears in"), `'${x.name}' should answer as a tier, not fall to retrieval:\n${r.out.slice(0, 120)}`);
    }
  }
  const draw = help("draw");
  assert.ok(draw.out.includes("draw(d: DrawContext)"), "lowercase 'draw' should reach the DrawContext interface");
});

// ── --help states the contract, not just the flags ───────────────────────────
await test("--help exits 0 and states both flags and the exit-code contract", () => {
  for (const invocation of [["--help"], []]) {
    const r = help(...invocation);
    assert.equal(r.code, 0);
    for (const needle of ["--all", "--json", "exit codes", "true miss"]) {
      assert.ok(r.out.includes(needle), `help text must mention '${needle}'`);
    }
  }
});

// ── --json answers as data ───────────────────────────────────────────────────
await test("--json returns parseable data for hit and miss alike", () => {
  const hit = JSON.parse(help("Text.lineHeight", "--json").out);
  assert.equal(hit.kind, "entry");
  assert.equal(hit.entry.id, "Text.lineHeight");
  const miss = JSON.parse(help("quantum entanglement", "--json").out);
  assert.equal(miss.kind, "miss");
});

// ── a synonym's answer says it is one ────────────────────────────────────────
// `declare-help Popover` printed Menu with no word about why — read as a wrong
// lookup rather than an answer (field report 2026-08-21).
await test("a concept synonym announces the Declare name it answers with", () => {
  const r = help("Snackbar");
  assert.equal(r.code, 0);
  assert.ok(r.out.startsWith("'Snackbar' is not a Declare name — the Declare concept is Toast:"), `got:\n${r.out.slice(0, 160)}`);
  assert.ok(r.out.includes("\nToast — class"));
  // an exact concept name carries no preface
  assert.ok(help("Toast").out.startsWith("Toast — "));
});

await test("a class member table shows method SIGNATURES, not bare names", () => {
  const r = help("Dataset");
  assert.ok(r.out.includes("insert(path: string | readonly (string | number)[], index: number, v: any): void — method"), `got:\n${r.out}`);
});

await test("asking how to keep data on the device answers LocalStorage, in the words people use", () => {
  for (const q of ["local storage", "persist", "save locally", "offline storage", "sessionStorage", "indexedDB"]) {
    const r = help(q);
    assert.ok(r.out.includes("LocalStorage"), `${q}: ${r.out.slice(0, 120)}`);
    assert.ok(!/No device storage|script \[ /.test(r.out), `${q} sends no one to the browser's own storage`);
  }
});

await test("a host global answers with the compiler's own refusal and the Declare way", () => {
  const r = help("localStorage");
  assert.equal(r.code, 0);
  assert.ok(r.out.startsWith("'localStorage' is the host's, not Declare's"), `got:\n${r.out.slice(0, 160)}`);
  assert.ok(r.out.includes("storage: LocalStorage [ storageKey"));
});

await test("a runtime error code expands to its sentence (the production strip's other half)", async () => {
  const model = JSON.parse(readFileSync(resolve(ROOT, "docs/declare-model.json"), "utf8"));
  const code = Object.keys(model.spine.runtimeErrors ?? {})[0];
  assert.ok(code, "the model publishes runtime error codes");
  const r = help(code);
  assert.equal(r.code, 0, "a known code is answered");
  assert.match(r.out, new RegExp(code), "names the code");
  assert.match(r.out, /a runtime error/, "says what it is");
  assert.match(r.out, /thrown at [\w-]+\.(?:ts|js):\d+/, "points at the throw site (a runtime source, or the web host's)");
  // an unknown code is answered too (informative, like a DECLARE#### miss)
  const miss = help("EFFFFFF");
  assert.match(miss.out, /no runtime error EFFFFFF/);
});

await test("a HANDLER NAME answers as the event it handles — every one of them", () => {
  // The name an author types and the compiler refuses. The events were in the
  // reference all along and reachable only as `View.event.click`, the one
  // spelling nobody guesses; `onChange` was answered by the hint table
  // as "not a Declare name" the day after it became one.
  const r = help("onClick");
  assert.match(r.out, /^onClick\(e: PointerEvent\) — an event on: View/);
  assert.ok(r.out.includes("a handler is a method answering it"), `got:\n${r.out}`);

  const ch = help("onChange");
  assert.match(ch.out, /^onChange\(e: ChangeEvent\) — an event on: Node/);

  // no payload, no empty parens lie
  assert.match(help("onInit").out, /^onInit\(\) — an event on: Node/);

  // the bare event name lands too, when nothing else claims the word
  assert.match(help("click").out, /^onClick\(e: PointerEvent\) — an event on: View/);

  // and EVERY declared handler resolves: the gate that keeps a new event from
  // shipping answerable only by its class-qualified id
  const model = JSON.parse(readFileSync(new URL("../docs/declare-model.json", import.meta.url), "utf8"));
  const spine = model.spine ?? model;
  const handlers = [...new Set(Object.values(spine.schemas).flatMap((sc) => (sc.events ?? [])
    .map((e) => "on" + e.charAt(0).toUpperCase() + e.slice(1))))];
  const deaf = handlers.filter((h) => !help(h).out.includes("— an event on:"));
  assert.deepEqual(deaf, [], "handler names that do not answer as events");
});

// A hint key that BECOMES a real name turns the tool into a confident liar: the
// hint message opens "'X' is not a Declare name", and six keys had quietly become
// real — `scaleX`, `perspective` and `blur` arrived with the graphics pass, and
// `gap`, `padding` and `position` are attributes on particular components — so
// `declare-help scaleX` answered "'scaleX' is not a Declare name — per-axis scale
// is 'scaleX'": a denial and the answer in one sentence. A real name now answers
// as itself, with the hint beside it.
await test("no foreign-name hint denies a name the language actually has", () => {
  const model = JSON.parse(readFileSync(new URL("../docs/declare-model.json", import.meta.url), "utf8"));
  const shared = ["interfaces", "aliases", "functions", "namespaces"]
    .flatMap((k) => (model.spine?.types?.shared?.[k] ?? []).map((x) => x.name));
  const real = new Set([...Object.keys(model.reference).map((id) => id.split(".").pop()), ...shared]);
  const overlap = Object.keys(CSS_ATTRIBUTE_HINTS).filter((k) => real.has(k));
  assert.ok(overlap.length > 0, "the overlap set is empty — this pin would be vacuous");
  const lying = overlap.filter((k) => help(k).out.includes("is not a Declare name"));
  assert.deepEqual(lying, [], "hint keys answered as foreign though the language declares them");
  // …and the orientation is not lost: the hint is still shown
  for (const k of overlap) {
    assert.ok(help(k).out.includes(CSS_ATTRIBUTE_HINTS[k]), `${k} answered without its hint`);
  }
  // a genuinely foreign name still answers as foreign
  assert.match(help("zIndex").out, /is not a Declare name/);
});

await test("a real name near a hint key answers as itself, not as the hint's near-miss (tabOrder ≠ border)", () => {
  // the fuzzy route to the CSS hints (two edits) ran before the real-name guard
  const r = help("tabOrder").out;
  assert.doesNotMatch(r, /is not a Declare name/);
  assert.match(r, /^View\.method\.tabOrder — method/, "a bare method answers as the class that declares it");
  assert.match(help("bordr").out, /is not a Declare name/, "a genuine misspelling still reaches the hint");
});

await test("a near-miss two edits from another platform's name is not routed to its hint (online ≠ outline)", () => {
  const r = help("App.online").out;
  assert.doesNotMatch(r, /stroke/, "online is a word of its own, not a reach for outline");
  assert.match(help("outline").out, /textStroke/, "the name written whole still answers");
});

await test("a member a class inherits from Node is answered under the class (View.datapath, Button.onInit)", () => {
  assert.match(help("View.datapath").out, /^Node\.datapath — attribute/);
  assert.match(help("Button.onInit").out, /^Node\.event\.init — event/);
});

await test("--example returns the guide's own code, labelled, and a miss exits 1", () => {
  const r = help("DataSource.method", "--example");
  assert.equal(r.code, 0);
  assert.match(r.out, /docs\/guide\/\d\d-[a-z-]+\.md/, "names the chapter file it came from");
  assert.match(r.out, /method = "POST"/, "a block that USES the attribute, not one that mentions it");
  const j = JSON.parse(help("Spring", "--example", "--json").out);
  assert.equal(j.kind, "examples");
  assert.ok(j.examples.length >= 1 && j.examples.length <= 2, "two at most without --all");
  assert.match(j.examples[0].section + j.examples[0].chapter, /spring|motion/i, "a section ABOUT the name leads");
  assert.equal(help("noSuchNameAnywhere", "--example").code, 1);
});

await test("map lists a program's parts with their lines, so an exemplar is read by part", () => {
  const r = help("map", "apps/calendar/calendar.declare");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^apps\/calendar\/calendar\.declare — \d+ lines\./);
  const src = readFileSync(join(ROOT, "apps/calendar/calendar.declare"), "utf8").split("\n");
  // every range it names starts on the line that declares the part
  for (const m of r.out.matchAll(/^\s+(\d+)(?:–(\d+))?\s+(?:\s{2})?(class (\w+)|App\b)/gm)) {
    const line = src[Number(m[1]) - 1];
    assert.ok(m[4] ? line.startsWith(`class ${m[4]}`) : line.startsWith("App"), `line ${m[1]} is not where ${m[3]} begins: ${line}`);
  }
  assert.match(r.out, /class Drag — Dragging/, "a part says what its comment calls it");
  const j = JSON.parse(help("map", "apps/calendar/calendar.declare", "--json").out);
  assert.ok(j.parts.some((p) => p.depth === 1), "an App member or a class's named part is listed under it");
  assert.equal(help("map", "no/such/file.declare").code, 1, "a missing file is a miss");
});

await test("a camelCase word is its words, and a Class.member miss still answers what the bare name does", () => {
  // `scrollPadding` reaches what `scroll padding` does
  for (const q of ["scrollPadding", "scrollMargin", "scrollInset", "scrollInsetBottom"]) {
    const r = help(q);
    assert.equal(r.code, 0, `${q}: ${r.out}`);
    assert.match(r.out, /View\.ignoreScroll/, `${q} reaches the pinned-chrome concept: ${r.out.split("\n")[0]}`);
  }
  assert.equal(help("scrollPadding").out.split("\n").slice(1).join("\n"), help("scroll padding").out.split("\n").slice(1).join("\n"));
  // a real camelCase name stays whole
  assert.match(help("scrollIntoView").out, /^View\.method\.scrollIntoView/);
  // `View.focusEntry` misses on View, then answers as `focusEntry` does
  const fe = help("View.focusEntry");
  assert.equal(fe.code, 0);
  assert.match(fe.out, /View has no member 'focusEntry'/);
  assert.ok(fe.out.includes(help("focusEntry").out.split("\n")[0]), fe.out);
  for (const q of ["App.phone", "App.viewport"]) {
    const r = help(q);
    const bare = help(q.split(".")[1]).out.split("\n")[0];
    assert.equal(r.code, 0, r.out);
    assert.ok(r.out.includes(bare), `${q} answers at least what the bare name does (${bare}): ${r.out}`);
  }
});

// 7GUIs run 3: a sheet's roles were unreachable — `grid` answered only the
// layout sense, `spreadsheet` and `table roles` with prose noise, `rowHeader`
// with entries that merely mention it.
await test("a grid's roles are reachable: grid keeps the layout answer and adds the role; spreadsheet, table roles and rowHeader route to them", () => {
  const g = help("grid");
  assert.match(g.out, /No grid layout strategy/, g.out);
  assert.match(g.out, /accessibilityRole = grid/, g.out);
  for (const q of ["spreadsheet", "table roles"]) {
    const r = help(q);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /rowHeader/, `${q}: ${r.out}`);
    assert.match(r.out, /docs\/guide\/19-accessibility\.md § Your own controls/, `${q}: ${r.out}`);
  }
  const rh = help("rowHeader");
  assert.match(rh.out, /^'rowHeader' is a token of AccessibilityRole/, rh.out);
  assert.match(rh.out, /View\.accessibilityRole/, rh.out);
});

// Murmur run 17: `onEnter` is TextInput's (a library event), and asked on the
// class it sits under, it names the class that has it.
await test("a library event answers by its handler name, and from a class above its owner", () => {
  const bare = help("onEnter");
  assert.match(bare.out, /^onEnter\(\) — an event on: TextInput/, bare.out);
  const above = help("ValueControl.onEnter");
  assert.match(above.out, /^ValueControl has no member 'onEnter' — TextInput \(a ValueControl\) has it/, above.out);
  assert.match(above.out, /declare-help TextInput\.onEnter/, above.out);
});

// A shared interface's member answers by its dotted name, with its own prose, through what the
// interface extends (Presentify runs 15 and 16 met only the interface's summary).
await test("a shared interface's member answers dotted, with its own prose, inherited ones too", () => {
  const d = help("PointerEvent.deltaX");
  assert.match(d.out, /^PointerEvent\.deltaX: number/m, d.out);
  assert.match(d.out, /On a drag .* in the frame the dragged view's own `x` is set in/, d.out);
  const p = help("PinchEvent.x");
  assert.match(p.out, /^PinchEvent\.x: number \(from PointerEvent\)/m, p.out);
  const m = help("PointerEvent.nope");
  assert.match(m.out, /no 'nope' on PointerEvent/, m.out);
});

// ── text that shrinks to fit: asked for by the names other platforms give it (two calculators, 12-25) ──
await test("a text that fits its room is answered however it is asked", () => {
  for (const q of ["Text.fit", "autoShrink", "Text.autoFit", "Text.minFontSize", "shrink text to fit"]) assert.match(help(q).out, /measureText\(this\.text/, q);
  assert.match(help("Image.fit").out, /^Image\.fit/m, "an image's own fit is still its own");
});

// ── several names at once: each is answered, whatever letter it starts with; a question stays one ──
// (Presentify 17 asked for twenty, `keyBindings` among them, and was told about NumberField)
await test("several names in one call are each answered, a lowercase one too", () => {
  const heads = (...q) => [...help(...q).out.matchAll(/^── (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(heads("Undo", "History", "keyBindings", "Dialog"), ["Undo", "History", "keyBindings", "Dialog"]);
  assert.deepEqual(heads("Sheet", "clip", "View.scale"), ["Sheet", "clip", "View.scale"], "a plain word in a list of names");
  for (const q of [["bold", "inside", "a", "label"], ["fontWeight", "tokens"], ["Dialog", "buttons"]]) assert.deepEqual(heads(...q), [], q.join(" "));
});

summarize("declare-help");
