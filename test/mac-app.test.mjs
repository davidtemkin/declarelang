// mac-app — one program built as its own Mac app (declarec --platform=mac; tools/internal/package-mac.mjs):
// what the build writes, that the app runs its program with its data and an island, and what it will not do.
import assert from "node:assert/strict";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, summarize } from "./harness.mjs";
import { channel } from "../mac-host/channel.mjs";
import { runDir } from "../tools/internal/scratch.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (process.platform !== "darwin" || spawnSync("swift", ["--version"]).status !== 0) { console.log("mac-app: needs a Mac with Swift — skipped"); process.exit(0); }
const T = runDir("declare-mac-app-"), S = path.join(T, "src"), P = path.join(S, "platforms");
for (const d of [path.join(S, "data"), path.join(P, "mac")]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(T, "secret.json"), '{ "rows": [ 1 ] }'); writeFileSync(path.join(S, "data/rows.json"), '{ "rows": [ 1, 2, 3 ] }');
writeFileSync(path.join(S, "part.declare"), 'App [ mark: Text [ text = "the island" ] ]\n');
writeFileSync(path.join(S, "small-one.declare"), `App [ width = 640, height = 420, minWidth = 300, minHeight = 200,
    rows: DataSource [ url = "data/rows.json", autoFetch = true ],
    secret: DataSource [ url = "${pathToFileURL(path.join(T, "secret.json")).href}", autoFetch = true ],
    twice: number = { app.width * 2 },
    isl: AppIsland [ y = 50, width = 100, height = 40, program = "part" ]
    ]
`);
const facts = (o) => writeFileSync(path.join(P, "app.json"), JSON.stringify(o));
const build = (...more) => spawnSync(process.execPath, [path.join(ROOT, "tools/declarec.mjs"), path.join(S, "small-one.declare"), "--platform=mac", ...more], { encoding: "utf8" });
const plist = (app) => JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", path.join(app, "Contents/Info.plist")], { encoding: "utf8" }));
const APP = path.join(S, "dist/mac/Small One.app"), DRIVEN = path.join(T, "driven/Small One.app");

await test("facts it does not know, or cannot use, are refused by name", () => {
  for (const [o, says] of [[{ nme: "x" }, /no "nme"/], [{ mac: { bild: 2 } }, /no "mac\.bild"/], [{ identifier: "one" }, /reverse/], [{ version: "1.b" }, /three numbers/], [{ category: "fun" }, /no category/], [{ name: "a\/b" }, /cannot hold/]]) {
    facts(o); const r = build(); assert.equal(r.status, 1, JSON.stringify(o)); assert.match(r.stderr, says); }
});
await test("the app: its name, facts, both kinds of Mac, signed with the hardened runtime, no compiler or source", () => {
  facts({ name: "Small One", identifier: "com.example.small-one", version: "1.2.0", category: "utilities", window: { width: 700 }, mac: { build: 7 } });
  writeFileSync(path.join(P, "mac/Info.plist"), '<?xml version="1.0"?><plist version="1.0"><dict><key>LSUIElement</key><false/></dict></plist>');
  const r = build(); assert.equal(r.status, 0, r.stderr);
  const i = plist(APP); assert.deepEqual([i.CFBundleName, i.CFBundleIdentifier, i.CFBundleShortVersionString, i.CFBundleVersion, i.LSApplicationCategoryType, i.DeclareWindow, i.DeclareSmallestWindow, i.LSUIElement, i.DeclareTestChannel],
    ["Small One", "com.example.small-one", "1.2.0", "7", "public.app-category.utilities", "700x420", "300x200", false, undefined]);
  assert.equal(i.NSAppTransportSecurity, undefined); assert.equal(i.CFBundleDocumentTypes, undefined);
  assert.match(execFileSync("lipo", ["-archs", path.join(APP, "Contents/MacOS/Small One")], { encoding: "utf8" }), /x86_64 arm64|arm64 x86_64/);
  const sig = spawnSync("codesign", ["-dv", "--entitlements", "-", APP], { encoding: "utf8" }); assert.match(sig.stderr, /flags=.*runtime/); assert.match(sig.stdout, /allow-jit/); assert.doesNotMatch(sig.stdout, /unsigned-executable-memory/);
  const all = readdirSync(path.join(APP, "Contents/Resources"), { recursive: true }).map(String); assert.deepEqual(all.filter((f) => /\.declare$|compiler|library|platforms/.test(f)), []); assert.ok(all.includes("app/data/rows.json"));
});
/** Start it as a test does; the channel it answers on, if it does. */
async function start(app, does) {
  const dir = path.join(T, "ctl-" + path.basename(path.dirname(app))); mkdirSync(dir, { mode: 0o700 }); const pipe = path.join(dir, "ctl.in");
  const p = spawn(path.join(app, "Contents/MacOS/Small One"), [], { stdio: "ignore", env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_CTL_PIPE: pipe, DECLARE_URL: pathToFileURL(path.join(S, "part.declare")).href } }), c = channel(pipe);
  try { let up = false; for (let i = 0; i < 30 && !up; i++) { try { up = (await c.send("ping", 500)) === "ok"; } catch { await sleep(50); } } await does({ up, c, dir }); } finally { p.kill("SIGKILL"); await sleep(200); } }
await test("built for a test, it runs its program: compiled bodies, its data, its island; no file outside it, no other program", async () => {
  const r = build("--test-channel", "-o", path.dirname(DRIVEN)); assert.equal(r.status, 0, r.stderr);
  await start(DRIVEN, async ({ up, c }) => { assert.ok(up, "it answers"); await c.send("waitload 20", 25000);
    let v; for (let i = 0; i < 50; i++) { v = JSON.parse(await c.send("eval JSON.stringify([__app.width, __app.twice, __app.rows.loaded, __app.secret.loaded, __app.secret.failure !== 'none', __app.isl.__childApp?.mark?.text ?? null])")); if (v[2] && v[4] && v[5]) break; await sleep(100); }
    assert.deepEqual(v, [640, 1280, true, false, true, "the island"]); assert.match(await c.send("geom"), /content 700x420/); assert.equal(await c.send("lasterror"), "-"); });
});
await test("built to be shared, it answers no channel and writes nothing where one was asked for", async () => {
  await start(APP, async ({ up, dir }) => { assert.equal(up, false); assert.deepEqual(readdirSync(dir).filter((f) => f !== "ctl.in"), []); });
});
await test("the web build beside it is a folder of its own, without what is the platforms'", () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "tools/declarec.mjs"), path.join(S, "small-one.declare"), "--quiet"], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(path.join(S, "dist/web/index.html"))); assert.ok(!existsSync(path.join(S, "dist/web/platforms"))); assert.ok(existsSync(APP), "the Mac app is still there");
});
summarize("mac-app");
