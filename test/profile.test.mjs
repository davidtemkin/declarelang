// profile — the profiler reports, in the program's terms, the turns and the rules that
// ran in them (how often, how often to any effect), what opened each, the rules that
// re-ran for nothing, what each
// class cost to build, what drawings cost the GPU, what still moves or waits, and the time
// each frame took to reach the screen (runtime/src/profile.ts, tools/profile.mjs);
// expect.budget holds a script to it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-profile-");
// 40 rows all read `app.picked`, which matters to two of them: Row.lit re-runs for
// nothing.
writeFileSync(join(DIR, "fan.declare"), `App [ width = 400, height = 600,
  picked: number = 0,
  next: number = { (app.picked + 1) % 40 },
  items: Dataset [ contents = { ({ rows: Array.from({ length: 40 }, (_, i) => ({ id: i })) }) } ],
  list: View [ width = 100%, datapath = { app.items.value }, layout: SimpleLayout [ axis = y ],
      Row [ datapath = :rows[] ] ],
  go: Button [ y = 560, label = "Next", onClick() { app.picked = app.next } ] ]
class Row [ width = 100%, height = 12, lit: boolean = { app.picked == :id }, fill = { lit ? 0xffcc00 : 0xeeeeee } ]`);
writeFileSync(join(DIR, "clicks.mjs"), `export default async ({ drive }) => { for (let i = 0; i < 6; i++) { await drive.click('app.."Next"'); await drive.wait(50); } };`);
// a drawing that moves with a clock, shadowed: its script is cheap, its GPU time is not
writeFileSync(join(DIR, "draw.declare"), `App [ width = 600, height = 400,
  clock: Time [ tick = frame ],
  k: number = { Math.floor(clock.now * 0.06) },
  picture: View [ width = 600, height = 400,
    draw(d: DrawContext) {
      d.shadowBlur = 12
      d.shadowColor = "rgba(0,0,0,.5)"
      for (let i = 0; i < 60; i++) { d.fillStyle = "#3366cc"; d.beginPath(); d.arc((i * 37 + app.k * 3) % 600, (i * 53) % 400, 20, 0, Math.PI * 2); d.fill() }
      } ] ]`);
// a view with a large shadow moving over a grid: the page's layer repaints under it
writeFileSync(join(DIR, "ghost.declare"), `App [ width = 900, height = 600,
  clock: Time [ tick = frame ],
  grid: View [ width = 900, height = 600, layout: WrappingLayout [ spacing = 8 ],
    Tile [ ], Tile [ ], Tile [ ], Tile [ ], Tile [ ], Tile [ ], Tile [ ], Tile [ ], Tile [ ], Tile [ ], Tile [ ], Tile [ ] ],
  ghost: View [ width = 140, height = 180, fill = white, cornerRadius = 6, shadow = { Shadow(0, 8, 28, 0x00000066) },
    x = { 100 + 300 * Math.sin(app.clock.now / 400) }, y = { 200 + 120 * Math.cos(app.clock.now / 500) } ] ]
class Tile [ width = 140, height = 180, fill = #dde4f0, cornerRadius = 4 ]`);
// a panel of thirty views, hidden: built and kept current all the same
writeFileSync(join(DIR, "hidden.declare"), `App [ width = 400, height = 300, open: boolean = false,
  panel: View [ visible = { app.open }, width = 400, height = 300, layout: SimpleLayout [ axis = y ],
    ${Array.from({ length: 30 }, (_, i) => `Text [ text = "line ${i}" ]`).join(", ")} ] ]`);
// budgets: a profile of the clicks, held to limits it meets and to one it does not
writeFileSync(join(DIR, "budget-ok.mjs"), `export default async ({ drive, expect }) => {
  const p = await drive.profile(async () => { for (let i = 0; i < 3; i++) { await drive.click('app.."Next"'); await drive.wait(50); } });
  expect.budget(p, { runsPerTurn: 5000, builtPerTurn: 0, settled: true });
};`);
// itemized from boot, so Row.lit (an arithmetic rule the kernel would run) is counted
writeFileSync(join(DIR, "budget-over.mjs"), `export default async ({ drive, expect }) => {
  await drive.profileFromBoot({ itemize: true });
  for (let i = 0; i < 4; i++) { await drive.click('app.."Next"'); await drive.wait(50); }
  expect.budget(await drive.profileReport(), { reranForNothing: 0, runsPerTurn: 1 });
};`);
// frames: pauses between a script's steps are not slow frames; a drawing that
// takes well over 50 ms a frame (eight million sines) is
writeFileSync(join(DIR, "budget-pauses.mjs"), `export default async ({ drive, expect }) => {
  const p = await drive.profile(async () => { for (let i = 0; i < 4; i++) { await drive.click('app.."Next"'); await drive.wait(400); } });
  // over the frames a busy machine draws, under the 400 ms pauses
  expect.budget(p, { frameMs: 250 });
};`);
writeFileSync(join(DIR, "slow.declare"), `App [ width = 300, height = 300,
  pane: View [ width = 300, height = 300, scrolls = y,
    picture: View [ width = 300, height = 3000,
      draw(d: DrawContext) {
        let k = 0
        for (let i = 0; i < 8000000; i++) k += Math.sin(i)
        d.fillStyle = "#3366cc"; d.fillRect(10, app.pane.scrollY + 50, 20, 20)
        } ] ] ]`);
writeFileSync(join(DIR, "budget-slow.mjs"), `export default async ({ drive, expect }) => {
  const p = await drive.profile(async () => { for (let i = 0; i < 20; i++) await drive.wheel("app.pane", 60); });
  expect.budget(p, { frameMs: 50 });
};`);

// callbacks the program hands to script code and to a promise: the turns they open
// are named by the program's code that wrote, never inside the script
writeFileSync(join(DIR, "later.ts"), `export function later(f: () => void): void { setTimeout(f, 80); }
export function arriving(): Promise<string> { return new Promise((r) => setTimeout(() => r("arrived"), 160)); }`);
writeFileSync(join(DIR, "callbacks.declare"), `script [ "later.ts", host = browser ]
App [ width = 300, height = 200,
    n: number = 0, word: string = "",
    onInit() {
        later(() => { this.n = 5 })
        arriving().then((w: string) => { this.word = w })
        },
    Text [ text = { app.word + " " + app.n } ] ]`);
writeFileSync(join(DIR, "wait.mjs"), `export default async ({ drive }) => { await drive.wait(400); };`);

// where all the time went: a script of the program's own that spins, a library it
// imports (markdown-it) that renders, and data that arrives after a wait
writeFileSync(join(DIR, "work.ts"), `import MarkdownIt from "markdown-it";
export function render(n: number): string { const md = new MarkdownIt(); let s = ""; for (let i = 0; i < n; i++) s = md.render("# a heading *with* emphasis " + i); return s.slice(0, 8); }
export function spin(n: number): number { let k = 0; for (let i = 0; i < n; i++) k += Math.sqrt(i); return Math.round(k) % 10; }
export function feed(target: { fed: number }): void { setTimeout(function feedNow() { target.fed = 7; }, 60); }`);
// a 1×1 picture, for an image's request and its arrival
writeFileSync(join(DIR, "dot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
writeFileSync(join(DIR, "lazy.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
writeFileSync(join(DIR, "rows.json"), JSON.stringify({ rows: Array.from({ length: 300 }, (_, i) => ({ id: i })) }));
writeFileSync(join(DIR, "whose.declare"), `script [ "work.ts", host = browser ]
App [ width = 300, height = 200, out: string = "", fed: number = 0, want: boolean = true,
    onInit() { feed(this) },
    d: DataSource [ url = "rows.json", autoFetch = true ],
    pic: Image [ x = 200, width = 10, height = 10, source = { app.want ? "dot.png" : "" } ],
    lazy: Image [ x = 220, width = 10, height = 10, source = { this.onScreen ? "lazy.png" : "" } ],
    later: View [ visible = false, datapath = { app.d.value }, Text [ datapath = :rows[], text = { "kept " + :id } ] ],
    go: Button [ label = "Go", onClick() { app.out = render(3000) + spin(30000000) } ],
    Text [ y = 40, text = { app.out + " " + app.fed } ],
    list: View [ y = 60, datapath = { app.d.value }, layout: SimpleLayout [ axis = y ], Text [ datapath = :rows[], text = { "row " + :id } ] ] ]`);
writeFileSync(join(DIR, "go.mjs"), `export default async ({ drive }) => { await drive.click('app.."Go"'); await drive.wait(100); };`);

function run(tool, file, ...args) {
  return spawnSync("node", [join(ROOT, tool), join(DIR, file), ...args], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
}
function profile(file, ...args) {
  const r = run("tools/profile.mjs", file, ...args);
  assert.equal(r.status, 0, (r.stdout ?? "") + (r.stderr ?? ""));
  return r.stdout;
}

await test("declare-profile names the costly turns and what opened them, what re-ran for nothing, building by class, and the frames to the screen", () => {
  const text = profile("fan.declare", "--scenario", join(DIR, "clicks.mjs"), "--idle", "300");
  assert.match(text, /^profile · \d+ turns/m, "a summary line");
  assert.match(text, /turns by cause: .*onClick ×6/, "turns are named by what opened them: six clicks");
  // a handler is charged with the turns it opened, beyond its own code
  const h = text.match(/onClick on app\.go ×6 +([\d.]+) ms with the turns they opened · ([\d.]+) ms total · self ([\d.]+)/);
  assert.ok(h !== null, "the click, with the turns it opened, its total and its own code:\n" + text);
  assert.ok(Number(h[1]) > Number(h[2]) && Number(h[2]) >= Number(h[3]), "opened ≥ total ≥ self: " + h[0]);
  assert.match(text, /opened by app\.\S+ (?:\S+ → \S+|changed)/, "a costly turn names the writes that opened it, with their values");
  assert.match(text, /where it went: [^\n]*rules [\d.]+/, "and where its time went");
  assert.match(text, /re-ran for nothing: [^\n]*\n[\s\S]*Row\.lit/, "Row.lit: read by all forty, changed for two (under a millisecond, so counted, not listed)");
  assert.match(text, /building, by class[^\n]*\n(?: {2}[^\n]*\n)*? {2}Row ×40 /, "what the rows cost to build, by the program's class");
  assert.match(text, /built, by class\n {2}.*Row ×40/, "the rows, built once");
  assert.match(text, /Row\.lit +×\d+ [^\n]*on 40 views: app\.list\.0, app\.list\.1/, "a rule says the views it ran on");
  assert.match(text, /why [^\n]+ ran: [^\n]+/, "a costly turn's costliest rule, and why it ran");
  assert.match(text, /settled: no motion running, nothing waiting/);
  assert.doesNotMatch(text, /frames, as the page sees them/, "where Chrome's trace records the frames, the page keeps no clock of its own: it would be work on every frame");
  assert.match(text, /frames \(Chrome's trace\): \d+ with work from the page, \d+ of them reached the screen/, "Chrome's frames");
  assert.match(text, /time to display, from a frame's start to its presentation: median [\d.]+ ms/, "time to display, to presentation");
});

await test("it starts with where all the time went: Declare, the program's scripts, each library by package, the browser, and the network, adding up to what was recorded", () => {
  const text = profile("whose.declare", "--scenario", join(DIR, "go.mjs"), "--idle", "200");
  assert.match(text, /^where the time went: [\d.]+ m?s recorded · the main thread busy [\d.]+ m?s, idle [\d.]+ m?s$/m, "the account leads:\n" + text);
  assert.match(text, /^ {2}Declare [\d.]+ m?s: [^\n]*the runtime/m, "Declare's share, by the runtime and the program's rules and handlers");
  assert.match(text, /^ {2}libraries [\d.]+ m?s: [^\n]*markdown-it/m, "the library the script imports, by its package");
  assert.match(text, /^ {2}your scripts [\d.]+ m?s: [^\n]*work\.ts/m, "the program's own script code, by its file");
  assert.match(text, /waiting on the network: \d+ requests? from the program, the longest [^\n]*rows\.json/, "the program's requests, by name");
  assert.match(text, /DataSource 'd' arrived \(waited \d+ ms\)/, "a data source's turn says how long it waited");
  const r = JSON.parse(profile("whose.declare", "--json", "--scenario", join(DIR, "go.mjs"), "--idle", "200"));
  const sum = r.time.groups.reduce((n, g) => n + g.ms, 0);
  assert.ok(Math.abs(sum - r.time.busyMs) < 0.5, `the lines add up to the busy time: ${sum} vs ${r.time.busyMs}`);
  assert.ok(Math.abs(r.time.busyMs + r.time.idleMs - r.time.recordedMs) < 2, `busy and idle add up to what was recorded: ${r.time.busyMs} + ${r.time.idleMs} vs ${r.time.recordedMs}`);
  const lib = r.time.groups.find((g) => g.group === "libraries"), mine = r.time.groups.find((g) => g.group === "scripts");
  assert.ok(lib.parts.some((p) => p.part === "markdown-it" && p.ms > 5), "markdown-it's rendering is its own: " + JSON.stringify(lib.parts));
  assert.ok(mine.ms > 5, "the spin is the program's: " + JSON.stringify(mine));
  // the timeline: the page's load, each request with the rule that set its address, and the turns
  assert.match(text, /^timeline \(ms since the page began loading\)$/m, "a timeline");
  assert.match(text, /^ +\d+ {2}the page's HTML arrived$/m, "the page's own load, from the browser");
  assert.match(text, /app\.d requests rows\.json \(data\)[^\n]*/, "the data source's request");
  assert.match(text, /↳ rows\.json answered after [\d.]+ ms[^\n]*, opening turn \d+/, "its answer, and the turn it opened");
  assert.match(text, /app\.pic requests dot\.png \(image\), its address from Image\.source \(line \d+\); that rule read app\.want = true/, "the image's request, with the rule that set its address and what that rule read");
  // a load gated on what is seen: the fact it read, with its value, where the load starts
  assert.match(text, /app\.lazy requests lazy\.png \(image\), its address from Image\.source \(line \d+\); that rule read app\.lazy\.onScreen = true/, "an image gated on onScreen says what onScreen said when it loaded");
  // causes: a script's own function, by file and line; an image by its view and file
  assert.match(text, /turns by cause: [^\n]*feedNow \(work\.ts:4\)/, "a write from script code names its function, file and line:\n" + text.split("\n").filter((l) => /turn|cause/.test(l)).join("\n"));
  assert.match(text, /Image loaded on app\.pic \(dot\.png\)/, "an image's arrival names its view and its file");
  // what the arrival led to: views built, and how many of them no one sees
  assert.match(text, /led to: [^\n]*:rows\[\][^\n]*\d+ views built, \d+ of them hidden now/, "the views a cause built, and the hidden ones among them");
  // functions, on request; the raw recordings, on request
  const fn = profile("whose.declare", "--functions", "--save", "--scenario", join(DIR, "go.mjs"), "--idle", "200");
  assert.match(fn, /^functions, the program's and its libraries', by self time/m, "--functions lists them");
  assert.match(fn, /^ +[\d.]+ +[\d.]+ {2}spin {2}work\.ts:3$/m, "the program's own, by file and line");
  assert.match(fn, /markdown-it/, "a library's, by its package");
  const saved = /^saved: (\S+profile\.cpuprofile)[^·]*· (\S+trace\.json)/m.exec(fn);
  assert.ok(saved !== null && existsSync(saved[1]) && existsSync(saved[2]), "--save writes the samples and the trace: " + (saved?.[0] ?? fn.slice(-300)));
  const plain = profile("whose.declare", "--no-samples", "--idle", "200");
  assert.match(plain, /^recorded without the JavaScript engine's samples/m, "--no-samples says what it leaves out");
  assert.doesNotMatch(plain, /^where the time went:/m);
});

await test("--runs gives each measure's median and range, saved, and --baseline puts a later run beside it", () => {
  const first = profile("fan.declare", "--native", "--runs", "2", "--idle", "200");
  assert.match(first, /^over 2 runs — the median \(and the range\)$/m);
  assert.match(first, /^ {2}Declare's turns \(instrumented[^)]*\): [\d.]+ ms \([\d.]+–[\d.]+\)$/m, "Declare's turns, labelled as the instrumented figure");
  assert.match(first, /^the last run:$/m, "then the last run's report");
  const saved = /saved as (\S+\.json)/.exec(first)?.[1];
  assert.ok(saved !== undefined && existsSync(saved), "the summary is saved");
  const second = profile("fan.declare", "--native", "--runs", "2", "--baseline", saved, "--idle", "200");
  assert.match(second, /^ {2}Declare's turns \(instrumented[^)]*\): [\d.]+ → [\d.]+ ms \([+-][\d.]+\)/m, "before → after, and the change");
});

await test("--json gives the same report as data; itemized (the default) names the rules the kernel runs natively under --native", () => {
  const r = JSON.parse(profile("fan.declare", "--json", "--native", "--idle", "200"));
  assert.ok(r.turns > 0 && r.runs > 0, "turns and runs counted");
  assert.ok(r.built.some((b) => b.cls === "Row" && b.n === 40), "built by class");
  assert.ok(r.buildCost.some((b) => b.cls === "Row" && b.n === 40 && b.ms > 0), "what each class cost to build");
  assert.ok(r.peak.runs > 0 && r.peak.built >= 40, "the peaks budgets read");
  const it = JSON.parse(profile("fan.declare", "--json", "--scenario", join(DIR, "clicks.mjs"), "--idle", "200"));
  assert.equal(it.itemized, true);
  const lit = it.reranForNothing.find((x) => x.label === "Row.lit");
  assert.ok(lit !== undefined, "itemized, Row.lit re-ran for nothing: " + JSON.stringify(it.reranForNothing.map((x) => x.label)));
  assert.ok(lit.reads.some((x) => x === "app.picked"), "what it reads, named: " + lit.reads.join(", "));
  assert.ok(lit.wastedMs >= 0 && lit.unchanged >= 0.8 * lit.runs, "how much of it changed nothing");
  // (a runtime whose kernel runs no rule bodies of its own — every rule in JavaScript — has none to name:
  // its kernel's runs are its built-in layouts either way)
  if (r.nativeRules) assert.ok(it.kernelRuns < r.kernelRuns, `itemized, the rules the kernel would run natively are named (${r.kernelRuns} unnamed → ${it.kernelRuns}, its own layouts)`);
  else assert.equal(it.kernelRuns, r.kernelRuns, "no rule bodies run natively: the kernel's own layouts, itemized or not");
});

await test("a drawing's script and its GPU time are told apart, and a clock's turns are named by the clock and folded together", () => {
  const text = profile("draw.declare", "--native", "--idle", "600");
  assert.match(text, /turns by cause: Time ticked ×\d+/, "the clock's ticks open its turns");
  assert.match(text, /turn \d+ · Time 'clock' ticked/, "each named by its clock");
  const rep = text.match(/repeated causes: one cause turn after turn\n  Time 'clock' ticked ×(\d+) in a row   [\d.]+ ms a turn \(median\) · worst [\d.]+ ms \(turn \d+\) · \d+ rule runs a turn/);
  assert.ok(rep !== null && Number(rep[1]) >= 5, "the clock's ticks fold into one line, turn after turn:\n" + text);
  const m = text.match(/app\.picture \(View\) +rasterized ×(\d+) · \d+×\d+ px · script ([\d.]+) ms each · on the GPU ([\d.]+) ms each/);
  assert.ok(m !== null, "the drawing, its script and its GPU time:\n" + text);
  assert.ok(Number(m[1]) >= 5, "redrawn as the clock moves it");
  assert.match(text, /View\.draw +×\d+ · \d+ changed/, "a drawing handed to its surface counts as a change, not as fan-out");
  assert.doesNotMatch(text, /re-ran for nothing[\s\S]*View\.draw/, "so draw() did not re-run for nothing");
});

await test("painting is named by view: the layer a moving shadow repaints, and, with --invalidations, the view that moved, with its shadow", () => {
  const plain = profile("ghost.declare", "--native", "--idle", "1200");
  assert.doesNotMatch(plain, /changed while they repainted/, "invalidations are not recorded unless asked for: recording them slows the page");
  assert.doesNotMatch(plain, /recorded with --invalidations/);
  // a turn's total takes in the browser's work for the frames it fed
  assert.match(plain, /turn \d+ · [^\n]* total \(Declare [\d.]+ \+ the browser's work for its frame [\d.]+: style [\d.]+ · layout [\d.]+ · paint [\d.]+ · raster [\d.]+\)/, plain);
  const text = profile("ghost.declare", "--native", "--idle", "1200", "--invalidations");
  assert.match(text, /recorded with --invalidations: tracking them slows the page/, "the frames say they were recorded with invalidations");
  assert.match(text, /painting \(Chrome's raster\)[^\n]*\n {2}the page's own layer[^\n]*: \d+ tiles? rasterized, [\d.]+ ms recording them/, text);
  assert.match(text, /the GPU process rastered the page's tiles for [\d.]+ ms in all \(\d+ raster calls/, "the GPU's raster, in all");
  assert.match(text, /changed while they repainted: app\.ghost \(View\) ×\d+ \(a shadow \(28 px blur\)\)/, "the view that moved, and its shadow");
});

await test("views built but hidden are counted, by the hidden view that holds them, with exists named as the way not to build them", () => {
  const text = profile("hidden.declare", "--native", "--idle", "200");
  assert.match(text, /built but hidden: 31 views, held by app\.panel \(View\) ×31 — [^\n]*`exists = \{ … \}`/, text);
});

await test("a turn a callback opens is named by the program's code that handed it over, not 'no user code'", () => {
  const text = profile("callbacks.declare", "--scenario", join(DIR, "wait.mjs"));
  assert.match(text, /turns by cause: .*a callback in App\.onInit \(line 4\) ×2/, "both callbacks, by the body they came from:\n" + text);
});

await test("expect.budget passes a profile within its limits, and fails one past them naming what spent it", () => {
  const ok = run("tools/verify.mjs", "fan.declare", "--assert", join(DIR, "budget-ok.mjs"));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const over = run("tools/verify.mjs", "fan.declare", "--assert", join(DIR, "budget-over.mjs"));
  assert.notEqual(over.status, 0, "past its budget, the script fails");
  assert.match(over.stdout + over.stderr, /over budget: [^\n]*turn \d+ \([^\n]*\) ran \d+ rules, over 1/, "the runs per turn, and the turn that spent them");
  assert.match(over.stdout + over.stderr, /re-ran for nothing, over 0: [^\n]*Row\.lit/, "and what re-ran for nothing, by name");
});

await test("a frame budget counts the gaps while the page draws, not the pauses between a script's steps", () => {
  const pauses = run("tools/verify.mjs", "fan.declare", "--assert", join(DIR, "budget-pauses.mjs"));
  assert.equal(pauses.status, 0, pauses.stdout + pauses.stderr);
  const slow = run("tools/verify.mjs", "slow.declare", "--assert", join(DIR, "budget-slow.mjs"));
  assert.notEqual(slow.status, 0, "a slow drawing is over a 50 ms budget");
  assert.match(slow.stdout + slow.stderr, /over budget: [^\n]*(to reach the screen|reached the screen every|frames came every)/);
});

summarize("profile");
