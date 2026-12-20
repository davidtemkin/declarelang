// HOW A PROGRAM NAMES FILES (docs/system-design/language-changes-2026-12.md, "Files and paths").
//
//   1. A path is a string, relative to the APP FOLDER, the folder of the file that declares
//      the App, wherever in the app's source it is written. No string means anything because
//      of how it starts: `./x` is `x`.
//   2. `ResourcePath(path, true)` names a file relative to the folder of the SOURCE FILE THE
//      CALL IS WRITTEN IN. The compiler supplies that folder, wherever the call is written: a
//      bare value, a `{ }`, a FontFace's list and `url(…)`, a State's override, a method, a
//      `script { }` block, a declaration's default. Its answer is an ordinary path. A script
//      FILE is foreign code and is not read for it: it is handed the path.
//   3. A program in an AppIsland resolves its paths, data included, in its own folder; its
//      host hands it a file with `island.islandPath(path)`.
//
// Three parts. THE COMPILER, in Node: what each call becomes, what is left alone, the
// warnings, and what a build is told to carry. THE RUNTIME, in Node: the function, the one
// resolve function, the tenant folder rule and `islandPath`. EVERY HOST, through the
// conformance driver, on one program (test/probe/paths/): DOM and canvas always, render=gpu
// with --gpu, the Mac host with --mac — where the program is also opened from disk, the case
// in which `islandPath` has to answer a whole address (the Viewer is inside the application,
// the file is not). And A PACKAGE of that program, served alone from its own folder.
//
//   node test/paths.test.mjs            compiler + runtime + DOM + canvas + a package served alone
//   node test/paths.test.mjs --gpu      + render=gpu
//   node test/paths.test.mjs --mac      + the native host

import assert from "node:assert/strict";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";
import { compile as compileCore } from "../compiler/dist/compile.js";
import { compile } from "../compiler/dist/compile-node.js";
import { nodeIncludeHost } from "../compiler/dist/include-node.js";
import { parseProgram } from "../runtime/dist/parser.js";
import { applyDeps } from "../runtime/dist/deps.js";
import { instantiate, settle } from "../runtime/dist/index.js";
import { provideTransport } from "../runtime/dist/data.js";
import { resolvePath, provideLibraryBase, provideAssetBase, setAppBase, provideBuildingBase, pathBetween, ResourcePath } from "../runtime/dist/asset-base.js";
import { tenantBase } from "../runtime/dist/engine/islands.js";
import { buildProgram } from "../runtime/dist/engine/mac-runtime.js";
import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { writeProduction } from "../tools/declarec.mjs";
import { openHosts } from "./conform/hosts.mjs";
import { settledOn, until, macDriver } from "./conform/driver.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codes = (out, code) => out.diagnostics.filter((d) => d.code === code);
/** The emitted source's lines that mention `needle` (comments left out). */
const lines = (out, needle) => out.source.split("\n").filter((l) => l.includes(needle) && !/^\s*(\/\/|\*)/.test(l)).map((l) => l.trim());

// ── the compiler ────────────────────────────────────────────────────────────────────────────
// An app, a file it shares with other apps, and a class library of its own (a host says where
// its library is: IncludeHost.libraryRoot), each with files beside it.
const root = tempDir("declare-paths-");
const dir = (...p) => { const d = path.join(root, ...p); mkdirSync(d, { recursive: true }); return d; };
const put = (rel, text) => { dir(path.dirname(rel)); writeFileSync(path.join(root, rel), text); };
put("shared/badge/star.png", "x");
put("shared/badge/moon.png", "x");
put("shared/badge/face.woff2", "x");
put("shared/pics/p.png", "x");
put("app/art/print.png", "x");
put("app/part/tile.png", "x");
put("lib/icons/save.png", "x");
put("lib/autoincludes.json", JSON.stringify({ SaveMark: "savemark.declare" }));
put("lib/savemark.declare", `class SaveMark [ width = 16, height = 16,
    Image [ source = ResourcePath("icons/save.png", true) ],
    Image [ source = { ResourcePath("icons/" + (hovered ? "save" : "save") + ".png", true) } ]
    ]
`);
// a script FILE: another project's code, which the compiler does not read for calls
put("shared/helpers.js", `export function fromFile(n) { return ResourcePath("pics/" + n, true) }
`);
put("shared/badge.declare", `script {
    function pic(n: string): string { return ResourcePath("pics/" + n, true) }
}
script [ "helpers.js" ]

class Badge [ width = 40, height = 40,
    kind: string = "star",
    here: boolean = true,
    bare: Image [ source = ResourcePath("badge/star.png", true) ],
    built: Image [ source = { ResourcePath("badge/" + classroot.kind + ".png", classroot.here) } ],
    chosen: Image [ source = { classroot.kind == "moon" ? ResourcePath("badge/moon.png", true) : ResourcePath(\`badge/\${classroot.kind}.png\`, true) } ],
    stated: Image [ source = ResourcePath("badge/star.png", true),
        night: State [ applied = { hovered }, source = ResourcePath("badge/moon.png", true), link = { ResourcePath("badge/star.png", true) } ] ],
    scripted: Image [ source = { pic("p.png") } ],
    said: Text [ text = "./configure" ],
    dotted: Image [ source = "./badge/star.png" ],
    plain: Image [ source = "badge/star.png" ],
    whole: Image [ source = "https://example.com/a.png" ],
    wholeCalled: Image [ source = ResourcePath("https://example.com/b.png", true) ],
    notHere: Image [ source = ResourcePath("badge/star.png", false) ],
    onInit() { this.bare.source = ResourcePath("pics/p.png", true) }
    ]

class IconButton2 [ icon: ResourcePath = ResourcePath("badge/star.png", true), Image [ source = { classroot.icon } ] ]
class BadgeFace extends Font [ FontFace [ source = [url(ResourcePath("badge/face.woff2", true)), local("Menlo")] ] ]
class Dim2 extends State [ source = ResourcePath("badge/moon.png", true) ]
class Gallery2 [ plates: ResourcePath[] = [ResourcePath("badge/star.png", true), ResourcePath("badge/moon.png", true)], cover: ResourcePath? = null ]
`);
put("app/part/part.declare", `class Tile [ Image [ source = ResourcePath("tile.png", true) ], Image [ source = "art/print.png" ] ]
`);
const APP = `include [ "../shared/badge.declare" ]
include [ "part/part.declare" ]

App [ width = 300, height = 200,
    Badge [ ],
    SaveMark [ ],
    Tile [ ],
    face: BadgeFace [ ],
    used: IconButton2 [ icon = ResourcePath("art/print.png", true) ],
    plainly: IconButton2 [ icon = "art/print.png" ],
    called: IconButton2 [ icon = ResourcePath("art/print.png") ],
    hung: Gallery2 [ cover = ResourcePath("art/print.png", true), plates = ["art/print.png"] ],
    said: Text [ text = "./configure" ],
    dotted: Image [ source = "./art/print.png" ],
    dottedIn: Image [ source = { "./art/" + "print.png" } ],
    data: Dataset { { "files": [ { "file": "./art/print.png" } ] } },
    gone: Image [ source = ResourcePath("art/missing.png", true) ],
    goneFolder: Image [ source = { ResourcePath("nowhere/" + "x.png", true) } ],
    api: DataSource [ url = ResourcePath("api/items?limit=5", true) ],
    onInit() { const p = "./art/print.png"; console.log(p) }
    ]
`;
put("app/app.declare", APP);
const appFile = path.join(root, "app", "app.declare");
const host = nodeIncludeHost(path.join(root, "lib"));
const built = await compileCore(APP, { originDir: path.dirname(appFile), mainId: appFile, host });

await test("the fixture compiles: nothing about a path is an error", () => {
  assert.equal(built.errors.length, 0, built.report);
  assert.ok(built.source);
});

await test("a bare call in a shared file is the path from the app folder: a value, a State's override, a FontFace's url(…), a default, a list", () => {
  assert.deepEqual(lines(built, "bare: Image"), [`bare: Image [ source = "../shared/badge/star.png" ],`]);
  const night = lines(built, "night: State")[0];
  assert.ok(night.includes(`source = "../shared/badge/moon.png"`), "a State's override: " + night);
  assert.deepEqual(lines(built, "class BadgeFace"), [`class BadgeFace extends Font [ FontFace [ source = [url("../shared/badge/face.woff2"), local("Menlo")] ] ]`]);
  assert.deepEqual(lines(built, "class Dim2"), [`class Dim2 extends State [ source = "../shared/badge/moon.png" ]`], "a State class's own body");
  assert.ok(lines(built, "class Gallery2")[0].includes(`plates: ResourcePath[] = ["../shared/badge/star.png", "../shared/badge/moon.png"]`), "a list of paths is a list of strings and calls");
});

await test("a call in { }, a method and a script block is given its file's folder; the second argument may be any expression", () => {
  assert.ok(lines(built, "built: Image")[0].includes(`ResourcePath("badge/" + classroot.kind + ".png", classroot.here, "../shared/")`), lines(built, "built: Image")[0]);
  const chosen = lines(built, "chosen: Image")[0];
  assert.ok(chosen.includes(`ResourcePath("badge/moon.png", true, "../shared/")`) && chosen.includes("`, true, \"../shared/\")"), "each branch of a choice, a template: " + chosen);
  assert.ok(lines(built, "night: State")[0].includes(`link = { ResourcePath("badge/star.png", true, "../shared/") }`), "a State's override in { }");
  assert.ok(built.source.includes(`onInit() { this.bare.source = ResourcePath("pics/p.png", true, "../shared/") }`), "a handler body");
  assert.ok(built.source.includes(`function pic(n) { return ResourcePath("pics/" + n, true, "../shared/"); }`), "a script block's function, in the shared file");
});

await test("the built program carries the same values as the emitted text", () => {
  const find = (el, name) => el.name === name ? el : el.children.map((c) => find(c, name)).find(Boolean);
  const badge = built.program.classes.find((c) => c.name === "Badge").body;
  assert.equal(find(badge, "bare").attrs.find((a) => a.name === "source").value.value, "../shared/badge/star.png");
  assert.ok(find(badge, "built").attrs.find((a) => a.name === "source").value.src.includes(`classroot.here, "../shared/")`));
});

await test("in a file in a subfolder of the app a call names that file's folder; a plain path there is still the app folder", () => {
  assert.deepEqual(lines(built, "class Tile"), [`class Tile [ Image [ source = "part/tile.png" ], Image [ source = "art/print.png" ] ]`]);
});

await test("in a library file the folder is a library path, which each host joins to where it has the library", () => {
  const mark = lines(built, "icons/");
  assert.ok(mark[0].includes(`source = "declare-library:icons/save.png"`), mark[0]);
  assert.ok(mark[1].includes(`, true, "declare-library:") }`), mark[1]);
  const was = provideLibraryBase("https://cdn.example/declare/library/");
  try { assert.equal(resolvePath("declare-library:icons/save.png"), "https://cdn.example/declare/library/icons/save.png"); }
  finally { provideLibraryBase(was); }
});

await test("where a class is used, a call is in the user's file; without `true`, and with false, it is the plain path", () => {
  assert.ok(lines(built, "class IconButton2")[0].includes(`icon: ResourcePath = "../shared/badge/star.png"`), "the class's default is the class's file");
  assert.deepEqual(lines(built, "used: IconButton2"), [`used: IconButton2 [ icon = "art/print.png" ],`]);
  assert.deepEqual(lines(built, "plainly: IconButton2"), [`plainly: IconButton2 [ icon = "art/print.png" ],`]);
  assert.deepEqual(lines(built, "called: IconButton2"), [`called: IconButton2 [ icon = "art/print.png" ],`]);
  assert.deepEqual(lines(built, "hung: Gallery2"), [`hung: Gallery2 [ cover = "art/print.png", plates = ["art/print.png"] ],`]);
  assert.deepEqual(lines(built, "notHere: Image"), [`notHere: Image [ source = "badge/star.png" ],`], "false in a shared file: the app folder's");
});

await test("a full address given with `true` is returned as written", () => {
  assert.deepEqual(lines(built, "wholeCalled: Image"), [`wholeCalled: Image [ source = "https://example.com/b.png" ],`]);
  assert.equal(ResourcePath("https://example.com/b.png", true, "../shared/"), "https://example.com/b.png");
  assert.equal(ResourcePath("/root.png", true, "../shared/"), "/root.png");
  assert.equal(ResourcePath("data:image/png;base64,AA", true, "../shared/"), "data:image/png;base64,AA");
});

await test("a string is a string: one that starts with `./` is never changed, a path attribute's value included", () => {
  assert.deepEqual(lines(built, "dotted: Image"), [`dotted: Image [ source = "./badge/star.png" ],`, `dotted: Image [ source = "./art/print.png" ],`], "in the shared file and in the app's");
  assert.ok(lines(built, "dottedIn: Image")[0].includes(`"./art/" + "print.png"`), "in { }");
  assert.equal(lines(built, `text = "./configure"`).length, 2, "a Text, in both files");
  assert.ok(built.source.includes(`{ "file": "./art/print.png" }`), "data");
  assert.ok(built.source.includes(`const p = "./art/print.png"`), "a method body");
  assert.ok(built.source.includes(`source = "https://example.com/a.png"`));
  assert.equal(codes(built, "DECLARE4048").filter((d) => d.rendered.includes("./")).length, 0, "and no file is looked for");
});

await test("warning: a plain path in a file other apps can include names a different file in each app", () => {
  const w = codes(built, "DECLARE4046").map((d) => d.rendered);
  assert.equal(w.length, 2, built.report);
  assert.ok(w.some((m) => /"badge\/star\.png" is relative to the folder of whichever app includes badge\.declare/.test(m) && m.includes(`ResourcePath("…", true)`)), w.join("\n"));
  assert.ok(w.some((m) => m.includes(`"./badge/star.png" is relative to the folder of whichever app`)), "`./x` is a plain path like any other: " + w.join("\n"));
  // (not for the app's own files, a full address, a call's own argument, or a file in the app's subfolder)
});

await test("a script FILE is not read for calls: nothing is completed, nothing is warned, and nothing is carried for it", () => {
  // (`script [ "x.js" ]` is normally another project's JavaScript, used as it is; the Declare
  // code that uses it hands it a path: { charts.load(ResourcePath("data/shapes.json", true)) })
  assert.ok(built.source.includes(`function fromFile(n) { return ResourcePath("pics/" + n, true); }`), "left as written");
  assert.equal(codes(built, "DECLARE4047").length, 0, "no warning");
  assert.ok(built.source.includes(`function pic(n) { return ResourcePath("pics/" + n, true, "../shared/"); }`), "a script { } block in the .declare file beside it is Declare's own code, and is completed");
});

await test("a two-argument call that was never completed is a clear error at run time, saying where the call works", () => {
  assert.throws(() => ResourcePath("pics/p.png", true), /works where it is written in a \.declare file[\s\S]*Script from a file[\s\S]*is handed the path instead/);
  assert.equal(ResourcePath("pics/p.png"), "pics/p.png", "one argument needs nothing");
});

await test("the in-browser compile (a static site, the Mac's in-app compile) supplies the same folders, from its deploy-relative files", async () => {
  const { compile: compileBrowser } = await import("../compiler/dist/compile-browser.js");
  const out = await compileBrowser(`include [ "../shared/badge.declare" ]\nApp [ Badge2 [ ], Mark2 [ ] ]`, {
    originDir: "apps/demo", manifest: { Mark2: "mark2.declare" },
    files: {
      "apps/shared/badge.declare": `script { function pic2() { return ResourcePath("badge/p.png", true) } }\nclass Badge2 [ Image [ source = { pic2() } ], Image [ source = ResourcePath("badge/star.png", true) ] ]\n`,
      "library/mark2.declare": `class Mark2 [ Image [ source = { ResourcePath("icons/" + "mark.png", true) } ] ]\n`,
    },
  });
  assert.equal(out.errors.length, 0, out.report);
  for (const want of [`ResourcePath("badge/p.png", true, "../shared/")`, `source = "../shared/badge/star.png"`, `, true, "declare-library:")`])
    assert.ok(out.source.includes(want), want + "\n" + out.source.slice(0, 900));
});

await test("a call that names no file is reported, a computed one by its folder; a url may name an endpoint", () => {
  const w = codes(built, "DECLARE4048").map((d) => d.rendered);
  assert.equal(w.length, 2, built.report);
  assert.ok(w.some((m) => m.includes(`ResourcePath("art/missing.png", true) names no file`)), w.join("\n"));
  assert.ok(w.some((m) => m.includes(`ResourcePath("nowhere/" + …, true) names no folder`)), w.join("\n"));
});

await test("the compile lists what the calls name, for a build to carry: a quoted path its file, a computed one its folder and stem", async () => {
  const by = Object.fromEntries(built.resources.map((r) => [r.path, r]));
  assert.equal(by["../shared/badge/star.png"].target, path.join(root, "shared/badge/star.png"));
  assert.equal(by["../shared/badge/"].folder, true, "a computed path names the folder its literal begins in");
  assert.equal(by["../shared/pics/"].folder, true, "a script's computed path too");
  assert.equal(by["../shared/pics/p.png"].folder, false, "a handler's quoted path");
  assert.equal(by["declare-library:icons/save.png"].library, true);
  assert.equal(by["art/print.png"].target, path.join(root, "app/art/print.png"));
  assert.equal(by["api/items?limit=5"].address, true, "a url's is not looked for on disk");
  assert.ok(!built.resources.some((r) => r.path.includes("example.com")), "a full address names nothing to carry");
  const out = await compile(`App [ kind: string = "a", Image [ source = { ResourcePath("icon-" + app.kind + ".png", true) } ] ]`, { originDir: path.dirname(appFile), mainId: appFile });
  assert.deepEqual(out.resources.map((r) => [r.folder, r.stem, r.target]), [[true, "icon-", path.join(root, "app")]], "a name with no folder: the file's own, for names that begin so");
});

await test("an island's program named by a call is checked with its `.declare`", async () => {
  put("app/demos/tile.declare", "App [ width = 10, height = 10 ]\n");
  const out = await compile(`App [ a: AppIsland [ program = ResourcePath("demos/tile", true) ], b: AppIsland [ program = ResourcePath("demos/none", true) ],
      c: AppIsland [ onInit() { this.program = ResourcePath("demos/tile", true) } ] ]`, { originDir: path.dirname(appFile), mainId: appFile });
  assert.equal(out.errors.length, 0, out.report);
  assert.ok(out.source.includes(`program = "demos/tile"`), "the name ships and mounts as a plain name");
  const w = codes(out, "DECLARE4048");
  assert.equal(w.length, 1, out.report);
  assert.match(w[0].rendered, /ResourcePath\("demos\/none", true\) names no file/);
});

await test("a bare call's arguments are literals; a computed path is a { } value", async () => {
  const out = await compile(`App [ kind: string = "a", Image [ source = ResourcePath(kind, true) ] ]`, {});
  assert.ok(out.errors.length > 0);
  assert.match(out.report, /as a bare value, ResourcePath takes a quoted path/);
});

await test("FontFace `src` is `source`: the old name is refused, naming the new one", async () => {
  const out = await compile(`App [ f: Font [ FontFace [ src = "f.woff2" ] ] ]`, {});
  assert.ok(out.errors.length > 0);
  assert.match(out.report, /a face's file is its 'source'/);
});

// ── the runtime ─────────────────────────────────────────────────────────────────────────────
async function boot(src) {
  const r = await compile(src, {});
  assert.equal(r.errors.length, 0, r.report);
  const program = parseProgram(r.source);
  applyDeps(program, r.deps);
  return { program, app: instantiate(program) };
}

await test("one function resolves every path: the app's folder, a full address as written, the library", () => {
  const app = {};
  setAppBase(app, "https://site.example/apps/desk/desk.declare");
  assert.equal(resolvePath("art/a.png", app), "https://site.example/apps/desk/art/a.png");
  assert.equal(resolvePath("./art/a.png", app), "https://site.example/apps/desk/art/a.png", "`./x` is `x`, as in any relative address");
  assert.equal(resolvePath("../shared/b.png", app), "https://site.example/apps/shared/b.png");
  assert.equal(resolvePath("https://cdn.example/x.png", app), "https://cdn.example/x.png");
  assert.equal(resolvePath("/root.png", app), "/root.png");
  assert.equal(resolvePath("", app), "");
});

await test("a known app's path resolved while another app is being built is still its own", () => {
  // (the settle of a tenant's build can run a rule of its host's: the host has no folder stated,
  // only the page's — the folder of the build under way is not its folder)
  const host = {}, wasPage = provideAssetBase("https://site.example/apps/desk/");
  setAppBase(host, null);
  const was = provideBuildingBase("https://site.example/apps/viewer/viewer.declare");
  try {
    assert.equal(resolvePath("art/a.png", host), "https://site.example/apps/desk/art/a.png");
    assert.equal(resolvePath("art/a.png", {}), "https://site.example/apps/viewer/art/a.png", "a root no host has stated yet is the one being built");
  } finally { provideBuildingBase(was); provideAssetBase(wasPage); }
});

await test("islandPath: a path as the host writes it, as the program in the island must write it", async () => {
  const { app } = await boot(`App [ width = 100, height = 100,
      isl: AppIsland [ width = 50, height = 50, program = "../cal/cal" ],
      deep: AppIsland [ width = 50, height = 50, program = "tools/inner/inner" ],
      none: AppIsland [ width = 50, height = 50 ] ]`);
  setAppBase(app, "https://site.example/apps/desk/desk.declare");
  settle();
  assert.equal(tenantBase(app.isl), "https://site.example/apps/cal/cal.declare", "the tenant's folder is its own program's");
  assert.equal(app.isl.islandPath("notes.md"), "../desk/notes.md");
  assert.equal(app.isl.islandPath("data/a.json?x=1#top"), "../desk/data/a.json?x=1#top");
  assert.equal(app.deep.islandPath("notes.md"), "../../notes.md");
  assert.equal(app.deep.islandPath("tools/inner/own.json"), "own.json");
  assert.equal(app.isl.islandPath("https://other.example/a.json"), "https://other.example/a.json", "another site: its whole address");
  assert.equal(app.isl.islandPath(""), "");
  assert.equal(app.none.islandPath("notes.md"), "https://site.example/apps/desk/notes.md", "no program named: the file's own address");
});

await test("islandPath answers a whole address when no folder holds both (the Mac: a program in the application, a file in the user's folder)", () => {
  const user = "file:///Users/someone/work/desk/desk.declare", inApp = "file:///Applications/Declare%20Mac.app/Contents/Resources/library/platform-apps/viewer/viewer.declare";
  assert.equal(pathBetween("notes.md", user, inApp), "file:///Users/someone/work/desk/notes.md");
  assert.equal(pathBetween("notes.md", user, "file:///Users/someone/work/cal/cal.declare"), "../desk/notes.md", "two folders of one tree: a path");
  assert.equal(pathBetween("notes.md", "https://a.example/x/y.declare", "https://a.example/z/w.declare"), "../x/notes.md", "one site: its root is a folder both are in");
});

await test("a tenant's DataSource resolves in the tenant's own folder, not its host's", async () => {
  const { app } = await boot(`App [ width = 100, height = 100, isl: AppIsland [ width = 50, height = 50, program = "../cal/cal" ],
      mine: DataSource [ url = "here.json" ] ]`);
  setAppBase(app, "https://site.example/apps/desk/desk.declare");
  const asked = [];
  const was = provideTransport(async (url) => { asked.push(String(url)); return new Response("{}", { status: 200, headers: { "content-type": "application/json" } }); });
  try {
    const r = await compile(`App [ width = 10, height = 10, data: DataSource [ url = "here.json", autoFetch = true ],
        late: DataSource [ url = { "data/" + "events.json" } ] ]`, {});
    assert.equal(r.errors.length, 0, r.report);
    const program = parseProgram(r.source);
    applyDeps(program, r.deps);
    // as every host builds a tenant: in the folder the tenant folder rule gives
    const tenant = buildProgram(program, { assetBase: tenantBase(app.isl) });
    settle();
    tenant.late.fetch();
    app.mine.fetch();
    await new Promise((res) => setTimeout(res, 20));
    assert.ok(asked.includes("https://site.example/apps/cal/here.json"), "fetched as it was built: " + asked.join(", "));
    assert.ok(asked.includes("https://site.example/apps/cal/data/events.json"), "and long after: " + asked.join(", "));
    assert.ok(asked.includes("https://site.example/apps/desk/here.json"), "the host's own, in the host's folder: " + asked.join(", "));
  } finally { provideTransport(was); provideAssetBase(null); }
});

// ── every host ──────────────────────────────────────────────────────────────────────────────
const hosts = await openHosts({ suite: "paths" });
const A = `globalThis.__declare.find("app")`;
const FIXTURE = "test/probe/paths/app/paths.declare";
/** The Viewer the fixture hosts from the class library (an island's tenant is on its element
 *  under the DOM renderer, on its view elsewhere). */
const VIEWER = `(${A}.lib.__childApp ?? (typeof document === "undefined" ? null : [...document.querySelectorAll("[data-declare-slot]")].map((e) => e.__childApp).find((c) => c && c.segSrc)))`;

/** The rules that hold alike wherever the program runs. */
async function everywhere(d, label) {
  await until(d, `${A} != null && ${A}.badge.star.loaded === true && ${A}.own.loaded === true`, "the app's own picture and the shared file's");
  await until(d, `${A}.notes.loaded === true`, "the app's data");
  await settledOn(d);
  const s = await d.ask(`(() => { const a = ${A}; return {
    own: a.own.source, star: a.badge.star.source, byKind: a.badge.byKind.source, byKindLoaded: a.badge.byKind.loaded,
    scripted: a.badge.scripted.source, scriptedLoaded: a.badge.scripted.loaded, assigned: a.badge.assigned.source, assignedLoaded: a.badge.assigned.loaded, notesUrl: a.notes.url,
    caption: a.badge.caption.text, def: a.byDefault.icon, defLoaded: a.byDefault.pic.loaded, user: a.byUser.icon, userLoaded: a.byUser.pic.loaded,
    notes: a.notes.value.note }; })()`);
  assert.equal(s.own, "art/own.png", `${label}: a plain path is the app folder's`);
  assert.equal(s.star, "../shared/badge/star.png", `${label}: the shared file's bare call, from the app folder`);
  assert.equal(s.byKind, "../shared/badge/star.png", `${label}: a call in { } with a computed path and a computed flag`);
  assert.equal(s.byKindLoaded, true, `${label}: and its file arrives`);
  assert.equal(s.scripted, "../shared/badge/star.png", `${label}: a call in the shared file's script block`);
  assert.equal(s.assigned, "../shared/badge/moon.png", `${label}: a call in a handler`);
  assert.ok(s.scriptedLoaded && s.assignedLoaded, `${label}: both arrive`);
  assert.equal(s.caption, "./configure", `${label}: a string is its text`);
  assert.equal(s.notesUrl, "./notes.json", `${label}: a path that starts with \`./\` is not rewritten`);
  assert.equal(s.def, "../shared/badge/star.png", `${label}: a ResourcePath attribute's default is its class's file`);
  assert.equal(s.user, "art/own.png", `${label}: and a call where the class is used is the user's file`);
  assert.ok(s.defLoaded && s.userLoaded, `${label}: both pictures arrive`);
  assert.equal(s.notes, "from the app's notes", `${label}: and \`./notes.json\` is the app folder's notes.json, as a relative path is`);
  // a State's override
  await d.ask(`(() => { ${A}.night = true; return true; })()`);
  await until(d, `${A}.badge.turning.source === "../shared/badge/moon.png" && ${A}.badge.turning.loaded === true && ${A}.badge.turning.failed !== true`, "the State's picture");
  // a FontFace's source
  await until(d, `${A}.face.loaded === true || ${A}.face.failed === true`, "the shared file's face");
  assert.equal(await d.ask(`${A}.face.failed`), false, `${label}: the face's file was found beside the shared file`);
  // the tenant: its own data and picture from its own folder, and the host's file through islandPath
  await until(d, `${A}.isl.exposed("who", "") !== "" && ${A}.isl.exposed("handed", "") !== ""`, "the tenant's data, and the file it was handed");
  const t = await d.ask(`(() => { const a = ${A}; return { who: a.isl.exposed("who", ""), handed: a.isl.exposed("handed", ""), subject: a.isl.subject }; })()`);
  assert.equal(t.who, "tenant", `${label}: the tenant read its own here.json, not its host's`);
  assert.equal(t.subject, "../app/notes.json", `${label}: islandPath, between two folders`);
  assert.equal(t.handed, "from the app's notes", `${label}: and the tenant loaded what it was handed`);
  await until(d, `${A}.isl.exposed("pictured", false) === true`, "the tenant's own picture, named by a call in its own file");
}

try {
  for (const r of hosts.renders) {
    await test(`${r}: the path rules, on one program`, async () => {
      const d = await hosts.open(r, FIXTURE);
      try {
        await everywhere(d, r);
        // the library tenant: the Viewer, handed this file as it must write it
        await until(d, `(() => { const v = ${VIEWER}; return v != null && (v.segSrc.loaded || v.segSrc.failed); })()`, "the Viewer's source", 60000);
        const v = await d.ask(`(() => { const v = ${VIEWER}; return { subject: ${A}.lib.subject, got: v.hostProgram, loaded: v.segSrc.loaded === true }; })()`);
        assert.equal(v.got, v.subject, "the Viewer was provided what islandPath answered");
        assert.ok(v.subject.endsWith(FIXTURE), `it names this file: ${v.subject}`);
        // (served from one site, a path leads from the library to the program; the Mac host has
        // its library inside the application, a different place from the server's)
        if (r === "mac") assert.match(v.subject, /^https?:\/\//, "a whole address: nothing connects the application to the server");
        else assert.ok(v.subject.startsWith("../"), `a path from the Viewer's folder: ${v.subject}`);
        assert.equal(v.loaded, true, `the Viewer loaded it: ${v.subject}`);
        if (d.consoleErrors) assert.deepEqual(d.consoleErrors.filter((e) => !/favicon/.test(e)), [], "nothing failed to load");
      } finally { await d.close(); }
    });
  }

  if (hosts.renders.includes("mac")) await test("mac: opened from disk, the Viewer inside the application is handed the file's whole address", async () => {
    const d = macDriver();
    const file = pathToFileURL(path.join(ROOT, FIXTURE)).href;
    await d.open(file);
    await everywhere(d, "mac, from disk");
    await until(d, `(() => { const v = ${VIEWER}; return v != null && (v.segSrc.loaded || v.segSrc.failed); })()`, "the Viewer's source", 60000);
    const v = await d.ask(`(() => { const v = ${VIEWER}; return { subject: ${A}.lib.subject, got: v.hostProgram, loaded: v.segSrc.loaded === true }; })()`);
    assert.equal(v.subject, file, "the program's folder is the user's, the Viewer's the application's: no path leads between them");
    assert.equal(v.got, file);
    assert.equal(v.loaded, true, "and the Viewer loaded it");
  });

  // A PACKAGE resolves every path as the dev server does, from inside its own folder: the build
  // collected what the ResourcePath calls name (the shared file's pictures and face, outside the app's
  // folder), the tenant with its own data, and the library's program.
  await test("package: served alone, the same program finds the same files", async () => {
    const srcDir = path.join(ROOT, "test/probe/paths/app");
    const outDir = path.join(tempDir("declare-paths-package-"), "dist");
    const out = await writeProduction({ source: readFileSync(path.join(srcDir, "paths.declare"), "utf8"), name: "paths", srcDir, outDir });
    assert.ok(out.ok, out.report);
    const carried = out.shipped.files.map((f) => f.path);
    for (const want of ["../shared/badge/star.png", "../shared/badge/moon.png", "../shared/badge/mono.woff2", "../tenant/here.json", "../tenant/tenant.png"])
      assert.ok(carried.includes(want), `the build carries ${want}: ${carried.join(", ")}`);
    const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".wasm": "application/wasm" };
    const missing = [];
    const server = http.createServer((req, res) => {
      const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
      const file = path.join(outDir, p === "/" ? "index.html" : p);
      if (!file.startsWith(outDir) || !existsSync(file) || statSync(file).isDirectory()) { missing.push(req.url); res.writeHead(404); return res.end("not in the package"); }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const page = await hosts.browser.newPage();
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "networkidle0", timeout: 60000 });
      const ask = (expr) => page.evaluate(`(() => (${expr}))()`);
      const wait = async (expr, what) => { for (let i = 0; i < 200; i++) { if (await ask(expr).catch(() => false) === true) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("package: timed out waiting for " + what + " — not in the package: " + missing.join(" ")); };
      const P = "window.__app";
      await wait(`${P} != null && ${P}.badge.star.loaded === true && ${P}.badge.byKind.loaded === true && ${P}.own.loaded === true`, "the pictures");
      await wait(`${P}.notes.loaded === true && ${P}.byDefault.pic.loaded === true && ${P}.byUser.pic.loaded === true`, "the app's data and the class's pictures");
      await wait(`${P}.face.loaded === true || ${P}.face.failed === true`, "the face");
      assert.equal(await ask(`${P}.face.failed`), false, "the shared file's face is in the package");
      await wait(`${P}.isl.exposed("who", "") === "tenant" && ${P}.isl.exposed("handed", "") === "from the app's notes" && ${P}.isl.exposed("pictured", false) === true`, "the tenant's own files, and the file it was handed");
      await wait(`[...document.querySelectorAll("[data-declare-slot]")].some((e) => e.__childApp && e.__childApp.segSrc)`, "the library's program, mounted from the package");
      // (the Viewer is handed this program's own source, which a package does not carry unless
      // the program says so in `ship [ files ]`: the one thing here a package is right not to have)
      assert.deepEqual(missing.filter((u) => !u.startsWith("/paths.declare") && u !== "/favicon.ico"), [], "nothing else was asked for that the package lacks");
    } finally { await page.close(); server.close(); }
  });

  // The Mac's own View Source: the window's program is the Viewer inside the application, and
  // the file it shows is named in the launch address (ProgramWindow.swift). The Viewer's own
  // paths resolve in its own folder; the file is a whole address, used as written.
  if (hosts.renders.includes("mac")) await test("mac: View Source — the application's Viewer shows a file in the user's folder", async () => {
    const d = macDriver();
    const platform = await d.ask(`String(globalThis.__declareMacHost.platform)`);
    const file = pathToFileURL(path.join(ROOT, FIXTURE)).href;
    await d.open(platform + "library/platform-apps/viewer/viewer.declare?docs=&subject=" + encodeURIComponent(file));
    await until(d, `(${A}?.doc?.value?.segments?.length ?? 0) > 0`, "the viewed file", 60000);
    const v = await d.ask(`(() => { const a = ${A}; return { subject: a.hostProgram, loaded: a.segSrc.loaded === true, name: a.appName }; })()`);
    assert.deepEqual(v, { subject: file, loaded: true, name: "paths.declare" });
  });
} finally { await hosts.close(); }

summarize("paths");
