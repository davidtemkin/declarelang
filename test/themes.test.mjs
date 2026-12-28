// Themes as classes (style.md Part V): a theme is an instance of a class extending Theme, its
// tokens attributes, its modes States; the App has a SanFrancisco by default; `@` reads the value
// in force; adjusted() gives a subtree its own copy. These pin what the design promises at run time:
// the default, the shared control height and touch sizes, dark mode as an input, tokens that
// derive from tokens, the adjusted copy following the app live, and the `@` rule.

import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compile, settleHeadless } from "../compiler/dist/compile-node.js";
import { settle } from "../runtime/dist/index.js";

async function boot(src) {
  const r = await compile(src, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  return settleHeadless(r.program);
}

await test("themes: an App that sets none has a SanFrancisco, and every control in a row shares its height", async () => {
  const app = await boot(`App [ width = 800, height = 300,
    row: View [ layout: SimpleLayout [ axis = x, spacing = 8 ],
      b: Button [ label = "Save" ], f: TextInput [ accessibilityLabel = "Name" ], c: Combobox [ accessibilityLabel = "Pick" ] ] ]`);
  try {
    assert.equal(app.theme.sizeControlHeight, 30);
    assert.equal(app.row.b.height, 30, "a button is the shared height");
    assert.equal(app.row.f.height, 30, "a one-line field too");
    assert.equal(app.row.c.height, 30, "and a combobox");
  } finally { app.discard(); }
});

await test("themes: the App's own definition reads its default from above — SanFrancisco, adjusted, typed", async () => {
  const app = await boot(`App [ width = 800, height = 100, theme = { @theme.adjusted({ colorAccent: 0xFF0000 }) },
    t: Text [ text = "x", ink: Color = { @theme.colorAccent } ] ]`);
  try {
    assert.equal(app.theme.constructor.name, "SanFrancisco");
    assert.equal(app.theme.colorAccent, 0xFF0000, "its own accent");
    assert.equal(app.theme.sizeControlHeight, 30, "the rest SanFrancisco's");
    assert.equal(app.t.ink, 0xFF0000, "what is below reads the App's");
  } finally { app.discard(); }
  const r = await compile(`App [ theme = { @theme.adjusted({ colourAccent: 0xFF0000 }) } ]`, {});
  assert.ok(r.errors.some((e) => /colourAccent/.test(e.message)), "a misspelt setting is caught: the default is a SanFrancisco");
});

await test("themes: the default is read through a method the App's theme calls, and built only where it can be read", async () => {
  const app = await boot(`App [ width = 200, height = 100, night: boolean = false, dark: SanFrancisco [ appearance = "dark" ],
    pick() -> Theme { return app.night ? app.dark : @theme }, theme = { pick() } ]`);
  try {
    assert.equal(app.theme.appearance, "light", "by day, the default");
    app.night = true; settle();
    assert.equal(app.theme.appearance, "dark");
  } finally { app.discard(); }
  for (const src of [`class Paper extends SanFrancisco [ ]
App [ theme: Paper [ ] ]`, `class Paper extends SanFrancisco [ ]
App [ day: Paper [ ], theme = { app.day } ]`, `class Paper extends SanFrancisco [ ]
App [ night: boolean = false, day: Paper [ ], dark: Paper [ appearance = "dark" ], theme = { app.night ? app.dark : app.day } ]`]) {
    const r = await compile(src, {});
    assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
    assert.ok(!r.program.root.children.some((c) => c.tag === "SanFrancisco"), "a theme of its own that reads no default: no SanFrancisco");
  }
});

await test("themes: `@fontSize` in its own definition, with nothing above setting it, starts from the face a Text there would take", async () => {
  const app = await boot(`App [ width = 200, height = 100, fontSize = { @fontSize * 1.25 }, t: Text [ text = "x" ],
    v: View [ fontSize = { @fontSize + 1 }, u: Text [ text = "y" ] ] ]`);
  try {
    const body = app.theme.typeBodySize;
    assert.equal(app.t.fontSize, body * 1.25, "not NaN: the body size, scaled");
    assert.equal(app.v.u.fontSize, body * 1.25 + 1, "and below, from above as before");
  } finally { app.discard(); }
});

await test("themes: narrower than compactWidth, the theme sizes for a finger: controls 34, rows 44, body text 17", async () => {
  const app = await boot(`App [ width = 390, height = 700, b: Button [ label = "Save" ] ]`);
  try {
    const t = app.theme;
    assert.equal(t.touch, true);
    assert.equal(app.b.height, 34);
    assert.equal(t.sizeRowHeight, 44);
    assert.equal(t.menuRowHeight, 44);
    assert.equal(t.typeBodySize, 17);
  } finally { app.discard(); }
});

await test("themes: dark is the theme's appearance, and derived tokens follow the palette it sets", async () => {
  const app = await boot(`App [ width = 800, height = 300, theme = { look }, look: SanFrancisco [ appearance = "dark" ] ]`);
  try {
    assert.equal(app.look.colorSurface, 0x18212C);
    assert.equal(app.look.colorControlSelected, 0x1F3B54);
  } finally { app.discard(); }
});

await test("themes: text on the accent reads in dark mode, whatever accent a brand gives", async () => {
  for (const [accent, ink] of [["#7CC4A0", 0x0F1620], ["#FFD400", 0x0F1620], ["#4C8DFF", 0xE7EEF2], ["#1D5FA8", 0xFFFFFF]]) {
    const app = await boot(`App [ width = 400, height = 100, theme: SanFrancisco [ appearance = "dark", accentDark = ${accent} ] ]`);
    try { assert.equal(app.theme.colorAccentText, ink, accent); } finally { app.discard(); }
  }
});

await test("themes: a theme written in place (`theme: Paper [ … ]`) is the one in force, as `layout:` sets a layout", async () => {
  const app = await boot(`class Paper extends SanFrancisco [ accent = #C2410C ]
App [ width = 800, height = 300, theme: Paper [ appearance = "dark" ],
  v: View [ c: Color = { @theme.colorAccent }, s: Color = { @theme.colorSurface } ] ]`);
  try {
    assert.equal(app.v.c, 0xC2410C, "the views below read its accent");
    assert.equal(app.v.s, 0x18212C, "and its mode: it is dark");
    assert.equal(app.theme.appearance, "dark", "app.theme is the instance written in place, and no default is made");
    assert.ok(!app.children.includes(app.theme), "it fills the attribute: it is not one of the App's children");
  } finally { app.discard(); }
});

await test("themes: a subclass's token moves the base's tokens derived from it", async () => {
  const app = await boot(`class Acme extends SanFrancisco [ colorAccent = #C2410C ]
App [ width = 800, height = 300, theme = { brand }, brand: Acme [ ], house: SanFrancisco [ ] ]`);
  try {
    assert.notEqual(app.brand.colorAccentHovered, app.house.colorAccentHovered, "the hover tone follows the accent");
    assert.equal(app.brand.sizeControlHeight, 30, "and what it does not change is the base's");
  } finally { app.discard(); }
});

await test("themes: each preset is a class with its platform's control height", async () => {
  const app = await boot(`App [ width = 800, height = 300,
    c: Cupertino [ ], r: Redmond [ ], m: MountainView [ ], p: MountainView [ accent = #6750A4 ],
    rt: Redmond [ touch = true ], mt: MountainView [ touch = true ] ]`);
  try {
    assert.equal(app.c.sizeControlHeight, 24, "the Mac's");
    assert.equal(app.r.sizeControlHeight, 32, "Fluent's");
    assert.equal(app.m.sizeControlHeight, 36, "Material's, with a pointer");
    assert.deepEqual([app.rt.sizeControlHeight, app.mt.sizeControlHeight], [44, 40], "and each larger on touch");
    assert.ok(app.rt.monthCalendarDaySize > app.r.monthCalendarDaySize && app.mt.monthCalendarDaySize > app.m.monthCalendarDaySize, "a calendar's days too");
    assert.notEqual(app.m.colorAccent, app.p.colorAccent, "MountainView's palette comes from its seed");
  } finally { app.discard(); }
});

await test("themes: a menu's check has a column of its own, or its icon's place (menuCheckPlacement)", async () => {
  const app = await boot(`App [ width = 800, height = 600,
    a: Redmond [ ], b: MountainView [ ],
    fluent: View [ theme = { app.a }, m: Menu [ items = { [ ({ id: "c", label: "Copy", icon: "CopyIcon" }), ({ id: "s", label: "Side", checked: true }) ] } ] ],
    material: View [ theme = { app.b }, m: Menu [ items = { [ ({ id: "c", label: "Copy", icon: "CopyIcon" }), ({ id: "s", label: "Side", checked: true }) ] } ] ],
    use: CopyIcon [ visible = false ] ]`);
  try {
    assert.equal(app.fluent.m._textEdge, 15 + 28 + 28, "Fluent's: a column of 28 for each");
    assert.equal(app.material.m._textEdge, 20 + 20 + 12, "Material's: one column for both");
  } finally { app.discard(); }
});

await test("themes: what adjusted() names is what the subtree gets, in every mode and whatever comes first; the rest follows", async () => {
  const reads = "sw: any = { @theme.appearanceSwitchSize }, bg: any = { @theme.colorBackground }, tx: any = { @theme.colorText }, body: any = { @theme.typeBodySize }, h: any = { @theme.sizeControlHeight }, hov: any = { @theme.colorAccentHovered }";
  for (const first of ["light", "dark"]) {
    const app = await boot(`class Brand extends Theme [ dense: State [ applied = { app.dense }, sizeControlHeight = 60 ] ]
App [ width = 800, height = 100, dense: boolean = false, look: "light" | "dark" = "${first}", sw: number = 47, own: boolean = true, less: boolean = false,
    brand: Brand [ appearance = { app.look }, reduceMotion = { app.less }, colorAccent = #00AA00 ], theme = { app.brand }, top: View [ ${reads} ],
    part: View [ theme = { @theme.adjusted(app.own ? { appearanceSwitchSize: app.sw, typeBodySize: 21, colorBackground: 0xFFF8E0 } : { typeBodySize: 21 }) },
        v: View [ ${reads} ],
        inner: View [ theme = { @theme.adjusted({ controlSize: "small" }) }, v: View [ ${reads} ] ] ] ]`);
    const named = (v) => [v.sw, v.bg, v.body], want = (sw) => [sw, 0xFFF8E0, 21];
    const turns = [["at first", () => {}], ["the other look", () => { app.look = first === "light" ? "dark" : "light"; }], ["dense", () => { app.dense = true; }],
      ["looks and dense", () => { app.look = first; }], ["dense off", () => { app.dense = false; }]];
    for (const [what, does] of turns) {
      does(); settle();
      assert.deepEqual(named(app.part.v), want(47), `${first}: ${what}`);
      assert.deepEqual(named(app.part.inner.v), want(47), `${first}: ${what}, in an adjustment within it`);
      assert.deepEqual([app.part.v.tx, app.part.v.hov], [app.top.tx, app.top.hov], `${first}: ${what}: what is not named is the theme's`);
    }
    app.look = "dark"; settle(); app.sw = 50; settle();
    assert.equal(app.part.v.sw, 50, "changed while a mode stands");
    app.own = false; settle();
    assert.deepEqual([app.part.v.body, app.part.v.bg], [21, app.top.bg], "a name no longer given is the theme's again");
    app.dense = true; settle();
    assert.equal(app.part.v.sw, 60, "and follows it");
    app.own = true; settle();
    assert.deepEqual(named(app.part.v), want(50));
    app.discard();
  }
});

await test("themes: a value adjusted() works out from the theme above follows every mode of it", async () => {
  const app = await boot(`App [ width = 800, height = 100, look: "light" | "dark" = "light", con: "standard" | "more" = "standard", tch: boolean = false, less: boolean = false, k: number = 1.5,
    base: Theme [ appearance = { app.look }, contrast = { app.con }, touch = { app.tch }, reduceMotion = { app.less } ], theme = { app.base },
    part: View [ theme = { @theme.adjusted({ typeBodySize: @theme.typeBodySize * app.k, colorTextMuted: Color.mix(@theme.colorTextMuted, @theme.colorBackground, 0.3), motionSnappyDuration: @theme.motionSnappyDuration * 2 }) },
        v: View [ got: any = { [@theme.typeBodySize, @theme.colorTextMuted, @theme.motionSnappyDuration] } ] ],
    want: any = { [app.base.typeBodySize * app.k, Color.mix(app.base.colorTextMuted, app.base.colorBackground, 0.3), app.base.motionSnappyDuration * 2] } ]`);
  const seen = new Set();
  for (const does of [() => {}, () => { app.look = "dark"; }, () => { app.con = "more"; }, () => { app.tch = true; }, () => { app.less = true; }, () => { app.k = 2; },
    () => { app.look = "light"; }, () => { app.con = "standard"; app.less = false; }, () => { app.tch = false; app.k = 1.5; }]) {
    does(); settle();
    assert.deepEqual(app.part.v.got, app.want);
    seen.add(JSON.stringify(app.want));
  }
  assert.equal(seen.size, 8, "each change of the theme was one here, and the last is the first again");
  app.discard();
});

await test("themes: adjusted() gives a subtree its own copy, which follows what the app set on the theme above", async () => {
  const app = await boot(`App [ width = 800, height = 300,
    night: boolean = false,
    theme = { look }, look: SanFrancisco [ appearance = { app.night ? "dark" : "light" } ],
    bar: View [ theme = { @theme.adjusted({ controlSize: "small" }) },
      h: number = { @theme.sizeControlHeight }, s: number = { @theme.colorSurface } ],
    h: number = { @theme.sizeControlHeight } ]`);
  try {
    assert.equal(app.bar.h, 24, "small in the bar");
    assert.equal(app.h, 30, "regular outside it");
    assert.equal(app.bar.s, 0xFFFFFF);
    app.night = true;
    settle();
    assert.equal(app.bar.s, 0x18212C, "the app's appearance reached the copy");
    assert.equal(app.bar.h, 24, "and the copy kept its own size");
  } finally { app.discard(); }
});

await test("@: the value in force here — its own, else the nearest above; in its own definition, from above", async () => {
  const app = await boot(`App [ width = 300, height = 100,
    level: number = 2,
    own: number = { @level },
    box: View [ level: number = { @level + 1 }, deeper: number = { @level * 10 },
      missing: number = { @nothing ?? -1 } ] ]`);
  try {
    assert.equal(app.own, 2, "the App reads its own");
    assert.equal(app.box.level, 3, "a definition of the same name reads from above");
    assert.equal(app.box.deeper, 30, "another attribute reads the view's own");
    assert.equal(app.box.missing, -1, "nothing provides it: undefined, and ?? answers");
  } finally { app.discard(); }
});

await test("themes: every theme tells a window that is not in front from the one that is, by its title's color or a title bar of its own", async () => {
  for (const [n] of [["SanFrancisco"], ["Cupertino"], ["MountainView"], ["Redmond"]]) for (const look of ["light", "dark"]) {
    const app = await boot(`App [ width = 400, height = 200, theme: ${n} [ appearance = "${look}" ] ]`);
    try { assert.notEqual(app.theme.windowInactiveTitleTextColor, app.theme.windowTitleTextColor, `${n} ${look}`); } finally { app.discard(); }
  }
});

await test("themes: a size a theme sets, once, is its size with a pointer and on touch, over any modern preset", async () => {
  for (const base of ["SanFrancisco", "Cupertino", "MountainView", "Redmond"]) {
    const src = (touch) => `class Acme extends ${base} [ typeBodySize = { scaledFont(18) }, sizeRowHeight = 60 ]
App [ width = 800, height = 300, theme: Acme [ touch = ${touch} ] ]`;
    for (const touch of [true, false]) {
      const app = await boot(src(touch));
      try { assert.equal(app.theme.typeBodySize, 18, `${base} ${touch}`); assert.equal(app.theme.sizeRowHeight, 60, `${base} ${touch}`); } finally { app.discard(); }
    }
    assert.deepEqual(((await compile(src(true), {})).diagnostics ?? []).filter((d) => d.code === "DECLARE4051"), [], base);
  }
});

await test("themes: the accent input holds in every mode; a token a base mode sets, set plainly in a subclass, is DECLARE4051", async () => {
  const app = await boot(`class Acme extends SanFrancisco [ accent = #C2410C ]
App [ width = 800, height = 300, l: Acme [ ], d: Acme [ appearance = "dark" ] ]`);
  try {
    assert.equal(app.l.colorAccent, 0xC2410C, "light");
    assert.equal(app.d.colorAccent, 0xC2410C, "dark: no mode assigns accent, and accentDark follows it");
  } finally { app.discard(); }
  const codes = async (src) => ((await compile(src, {})).diagnostics ?? []).filter((d) => d.code === "DECLARE4051").map((d) => d.message.match(/sets '(\w+)'/)[1]);
  assert.deepEqual(await codes(`class Acme extends SanFrancisco [ colorSurface = #FAF8F4, radiusM = 4 ]
App [ width = 300, height = 100, a: Acme [ ] ]`), ["colorSurface"], "the base's dark mode sets colorSurface; nothing sets radiusM");
  assert.deepEqual(await codes(`class Acme extends SanFrancisco [ colorSurface = #FAF8F4,
    acmeDark: State [ applied = { appearance == "dark" }, colorSurface = #1C1917 ] ]
App [ width = 300, height = 100, a: Acme [ ] ]`), [], "set in a State of its own for that mode");
  assert.deepEqual(await codes(`class Acme extends SanFrancisco [ motionGentleDuration = 600 ]
App [ width = 300, height = 100, a: Acme [ ] ]`), [], "lessMotion is the person's request: it is meant to win");
  assert.deepEqual(await codes(`App [ width = 300, height = 100, theme: Cupertino [ ] ]`), [], "a library theme's own settings are not the program's to mend");
});

await test("a field is as tall as its theme says after any change of theme: one that draws its own prompt in the field leaves nothing behind", async () => {
  const r = await compile(`include [ "themes/cupertino1984/cupertino1984.declare", "themes/redmond2001/redmond2001.declare" ]
App [ width = 800, height = 300, look: string = "sf",
    theme = { app.look == "mac" ? mac : app.look == "win" ? win : sf }, sf: SanFrancisco [ ], mac: Cupertino1984 [ ], win: Redmond2001 [ ],
    f: TextInput [ width = 100, placeholder = "Name" ],
    many: TextInput [ width = 100, y = 50, multiline = true ] ]`, { originDir: process.cwd() + "/apps" });
  assert.equal(r.errors.length, 0, r.errors[0]?.message);
  const app = settleHeadless(r.program);
  try {
    const many = app.many.height;
    for (const look of ["mac", "win", "mac", "sf", "win", "sf"]) {
      app.look = look; settle();
      assert.equal(app.f.height, app.theme.textInputHeight, look);
      assert.ok(app.many.height > 10, `${look}: a multi-line field too`);
    }
    assert.equal(app.many.height, many, "back where it was");
  } finally { app.discard(); }
});

summarize("themes");
