// mac-files — which files on the Mac a program may read (mac-host FileAccess.swift), for every kind of loader:
// data, a picture, a font, streamed sound, a sound held in memory, video, a picture in a document, an island's
// page, and what the compiler includes. From disk: any. From the web: none, however it is written, and no way
// round by another page's subject, a redirect, or a disk program that shows a web program in an island.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { networkInterfaces } from "node:os";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, summarize } from "./harness.mjs";
import { hostBinary, NO_HOST, stopStrayHosts, CTL_IN } from "../mac-host/app.mjs";
import { channel } from "../mac-host/channel.mjs";
import { runDir } from "../tools/internal/scratch.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), BIN = hostBinary(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (process.platform !== "darwin" || BIN === null) { console.log("mac-files: " + NO_HOST + " — skipped"); process.exit(0); }

const T = runDir("declare-mac-files-"), P = path.join(T, "project"), O = path.join(T, "outside");
for (const d of [path.join(P, "app"), path.join(P, "shared"), O]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(P, "package.json"), "{}");
const FILES = { "data.json": null, "part.declare": null, "page.html": null, "pic.png": "test/probe/slices.png", "face.woff2": "assets/fonts/roboto/roboto-400.woff2", "sound.wav": "apps/docs/resources/blip.wav", "film.mp4": "apps/docs/resources/clip.mp4" };
for (const d of [path.join(P, "app"), path.join(P, "shared"), O]) for (const [f, from] of Object.entries(FILES)) from !== null ? copyFileSync(path.join(ROOT, from), path.join(d, f)) : writeFileSync(path.join(d, f), f === "data.json" ? '{ "rows": [ 1 ] }' : f === "page.html" ? "<p>a page</p>" : "class Part [ width = 5, height = 5 ]\n");
symlinkSync(O, path.join(P, "app/link"));

/** A program that loads one of each from `at`. */
const program = (at) => `App [ width = 400, height = 300,
    face: Font [ FontFace [ source = "${at}face.woff2" ] ],
    data: DataSource [ url = "${at}data.json", autoFetch = true ],
    pic: Image [ width = 20, height = 20, source = "${at}pic.png" ],
    held: Audio [ source = "${at}sound.wav", inMemory = true ],
    sound: Audio [ source = "${at}sound.wav" ],
    film: Video [ width = 10, height = 10, source = "${at}film.mp4" ],
    words: Text [ y = 40, fontFamily = { [app.face, "Helvetica"] }, text = "words" ],
    doc: Markdown [ y = 60, width = 200, text = "![none](${at}pic.png)" ],
    page: DOMIsland [ y = 120, width = 50, height = 50, source = "${at}page.html" ]
    ]
`;
const write = (file, src) => { writeFileSync(path.join(P, "app", file), src); return file; };
const OUT = pathToFileURL(O).href + "/";
write("own.declare", program("")); write("shared.declare", program("../shared/")); write("full.declare", program(OUT)); write("up.declare", program("../../outside/")); write("link.declare", program("link/"));
write("inc-shared.declare", 'include [ "../shared/part.declare" ]\nApp [ Part [ ] ]\n'); write("inc-out.declare", 'include [ "../../outside/part.declare" ]\nApp [ Part [ ] ]\n');
write("redirect.declare", 'App [ data: DataSource [ url = "/go", autoFetch = true ] ]\n');

write("mixed.declare", program("").replace("App [", `include [ "http://127.0.0.1:PORT/app/part.declare" ]\nApp [`));
writeFileSync(path.join(P, "app/island.declare"), `App [ show: boolean = false, isl: AppIsland [ width = 50, height = 50, program = { app.show ? "http://127.0.0.1:PORT/app/plain" : "" } ] ]\n`); writeFileSync(path.join(P, "app/plain.declare"), 'App [ Text [ text = "from the web" ] ]\n');
const web = http.createServer((q, r) => { const u = decodeURIComponent(q.url.split("?")[0]); if (u === "/on") { r.writeHead(302, { location: `http://${lan}/part.declare` }); return r.end(); } if (u === "/go") { r.writeHead(302, { location: OUT + "data.json" }); return r.end(); } try { const b = readFileSync(path.join(P, u)), type = { ".wav": "audio/wav", ".mp4": "video/mp4", ".html": "text/html" }[path.extname(u)] ?? "application/octet-stream", m = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? "");
  // (the system's player asks for sound and film in ranges, and takes nothing from a server that has none)
  if (m === null) { r.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": b.length }); return r.end(b); }
  const from = Number(m[1]), to = Math.min(m[2] === "" ? b.length - 1 : Number(m[2]), b.length - 1); r.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${from}-${to}/${b.length}`, "content-length": to - from + 1 }); r.end(b.subarray(from, to + 1)); } catch { r.statusCode = 404; r.end(); } });
await new Promise((r) => web.listen(0, "127.0.0.1", r));
// another machine on the network, as far as FileAccess knows: this one by its network address, serving one fixed
// text. (macOS itself lets the app load over plain http only from the local network.)
const address = Object.values(networkInterfaces()).flat().find((n) => n.family === "IPv4" && !n.internal)?.address, asked = [];
const other = http.createServer((q, r) => { asked.push(q.url); r.end("class Part [ width = 5, height = 5 ]\n"); });
if (address !== undefined) await new Promise((r) => other.listen(0, address, r));
const lan = address === undefined ? null : `${address}:${other.address().port}`;
const WEB = `http://127.0.0.1:${web.address().port}/app/`, DISK = pathToFileURL(path.join(P, "app")).href + "/";
write("plain-http.declare", 'include [ "http://LAN/part.declare" ]\nApp [ Part [ ] ]\n'); write("sent-on.declare", 'include [ "http://127.0.0.1:PORT/on" ]\nApp [ Part [ ] ]\n');
for (const f of ["mixed", "island", "plain-http", "sent-on"]) { const at = path.join(P, "app", f + ".declare"); writeFileSync(at, readFileSync(at, "utf8").replace("PORT", String(web.address().port)).replace("LAN", String(lan))); }

stopStrayHosts(CTL_IN); await sleep(800);
const host = spawn(BIN, [], { detached: true, stdio: "ignore", env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_URL: DISK + "own.declare" } }), c = channel();
const ask = async (js) => { const t = await c.send(`eval JSON.stringify(${js})`); try { return JSON.parse(t); } catch { return t; } };
const windows = async () => (await c.send("windows")).split("\n");
/** Open it in a window of its own; what loaded, once each has loaded or failed. */
async function open(url) { await c.send(`newwindow ${url}`); await c.send("waitload 20", 25000);
  let v; for (let i = 0; i < 60; i++) { v = await ask(`(() => { const a = __app; if (!a.pic) return null; const s = (x) => (x.loaded ? "read" : x.failed || (x.failure ?? "none") !== "none" ? "refused" : "?"); return { data: s(a.data), picture: s(a.pic), font: s(a.face), held: s(a.held), sound: s(a.sound), film: s(a.film), words: a.doc.height > 30 ? "read" : "refused" }; })()`); if (v !== null && typeof v === "object" && !Object.values(v).includes("?")) break; await sleep(100); }
  const page = /#\d+/.test(await c.send("webislands")) ? "read" : "refused"; const error = await c.send("lasterror"); await c.send("closewindow"); return { ...v, page, error }; }
const all = (how) => ({ data: how, picture: how, font: how, held: how, sound: how, film: how, words: how, page: how, error: "-" });

try {
  let up = false; for (let i = 0; i < 80 && !up; i++) { try { up = (await c.send("ping", 800)) === "ok"; } catch { await sleep(100); } } assert.ok(up, "the host answers");
  for (const [name, url, how] of [["from disk, beside it", DISK + "own.declare", "read"], ["from disk, elsewhere in its project", DISK + "shared.declare", "read"], ["from disk, elsewhere by its full path", DISK + "full.declare", "read"],
    ["from disk, elsewhere by ..", DISK + "up.declare", "read"], ["from disk, elsewhere through a link", DISK + "link.declare", "read"], ["from the web, its own files", WEB + "own.declare", "read"], ["from the web, a file on this Mac", WEB + "full.declare", "refused"]])
    await test(`${name}: every loader says ${how}`, async () => { assert.deepEqual(await open(url), all(how)); });
  await test("an include, from beside the program and from elsewhere", async () => {
    assert.equal((await open(DISK + "inc-shared.declare")).error, "-");
    assert.equal((await open(DISK + "inc-out.declare")).error, "-");
  });
  await test("a web address that redirects to a file is refused", async () => {
    await c.send(`newwindow ${WEB}redirect.declare`); await c.send("waitload 20", 25000); let v; for (let i = 0; i < 40; i++) { v = await ask("[__app.data.loaded, __app.data.failure]"); if (v[0] || v[1] !== "none") break; await sleep(100); } await c.send("closewindow");
    assert.equal(v[0], false, JSON.stringify(v));
  });
  await test("a program from the web sends the window to no program on this Mac", async () => {
    await c.send(`newwindow ${WEB}own.declare`); await c.send("waitload 20", 25000); const at = (await windows()).find((l) => l.startsWith("*"));
    await ask(`(__app.openURL(${JSON.stringify(DISK + "own.declare")}), __declareSettle(), 1)`); await sleep(600);
    assert.equal((await windows()).find((l) => l.startsWith("*")), at, "the link goes nowhere"); await c.send("closewindow");
  });
  /** What one read says, asked by the front window's own code. */
  const reads = async (address) => { await ask(`(globalThis.__got = null, fetch(${JSON.stringify(address)}).then((r) => { __got = r.ok ? "read" : "refused"; }, () => { __got = "refused"; }), 1)`); let v = null; for (let i = 0; i < 40 && v === null; i++) { await ask("(__declareSettle(), 1)"); v = await ask("__got"); await sleep(50); } return v; };
  const SECRET = OUT + "data.json", plain = path.join(O, "data.json");
  const ways = { full: SECRET, "no scheme": plain, capitals: SECRET.replace("file:", "FILE:"), localhost: SECRET.replace("file://", "file://localhost"), "encoded ..": DISK + "%2e%2e/%2e%2e/outside/data.json", "not an address": "file:///%zz" + plain };
  await test("the ways to write an address, from the web: none gets past", async () => {
    for (const from of [WEB]) { await c.send(`newwindow ${from}own.declare`); await c.send("waitload 20", 25000); for (const [name, a] of Object.entries(ways)) assert.equal(await reads(a), "refused", `${from}: ${name}`); await c.send("closewindow"); }
  });
  for (const page of ["viewer", "error"]) await test(`a program from the web gains no folder by naming a file as the ${page} page's subject`, async () => {
    await c.send(`newwindow ${WEB}own.declare`); await c.send("waitload 20", 25000);
    await ask(`(__app.openURL(__declareMacHost.platform + "library/platform-apps/${page}/${page}.declare?subject=" + encodeURIComponent(${JSON.stringify(OUT + "part.declare")})), __declareSettle(), 1)`); await sleep(1500);
    assert.equal(await reads(SECRET), "refused"); await c.send("closewindow");
    await c.send(`newwindow ${WEB}own.declare`); await c.send("waitload 20", 25000);
    await ask(`(__app.openURL(${JSON.stringify(OUT + "part.declare?viewer=source")}), __declareSettle(), 1)`); await sleep(1500);
    assert.equal(await reads(SECRET), "refused", "?viewer="); await c.send("closewindow");
  });
  await test("a program from disk that includes from the web still reads; the next one from disk gets an engine of its own", async () => {
    await c.send(`newwindow ${DISK}mixed.declare`); await c.send("waitload 20", 25000); assert.equal(await c.send("lasterror"), "-"); assert.equal(await reads(SECRET), "read");
    const at = (await windows()).length; await ask("(globalThis.__left = 1)"); await c.send(`eval (__app.openURL(${JSON.stringify(DISK + "shared.declare")}), __declareSettle(), 1)`); await sleep(1500);
    assert.equal((await windows()).length, at); await c.send("closewindow");
  });
  if (lan === null) console.log("  (no network: includes over http from another machine not tried)");
  else await test("a program from disk takes no include over http from another machine, nor by being sent on to one; one from the web may", async () => {
    for (const f of ["plain-http", "sent-on"]) assert.match((await open(DISK + f + ".declare")).error, /over http.*https/s, f);
    asked.length = 0; assert.match((await open(DISK + "plain-http.declare")).error, /over http/); assert.match((await open(DISK + "sent-on.declare")).error, /over http/); assert.deepEqual(asked, [], "it is not even asked for");
    for (const f of ["plain-http", "sent-on"]) assert.equal((await open(WEB + f + ".declare")).error, "-", f + " from the web");
  });
  await test("a program from disk that shows a web program in an island reads nothing more", async () => {
    await c.send(`newwindow ${DISK}island.declare`); await c.send("waitload 20", 25000); assert.equal(await reads(SECRET), "read", "before it shows one");
    await ask("(__app.show = true, __declareSettle(), 1)"); let up = false; for (let i = 0; i < 60 && !up; i++) { up = (await ask("!!__app.isl.__childApp")) === true; await sleep(100); } assert.ok(up, "the island is up");
    assert.equal(await reads(SECRET), "refused"); await c.send("closewindow");
  });
  await test("a program macOS marked as downloaded is one to ask about; the person's own is not", async () => {
    const f = path.join(P, "app/plain.declare"); assert.equal(await c.send("downloaded " + f), "no");
    execFileSync("xattr", ["-w", "com.apple.quarantine", "0081;676c0000;Safari;", f]); assert.equal(await c.send("downloaded " + f), "yes");
  });
  await test("a file the person gave one program is not the next one's", async () => {
    const was = execFileSync("osascript", ["-e", "try", "-e", "the clipboard as text", "-e", "on error", "-e", "\"\"", "-e", "end try"], { encoding: "utf8" }).replace(/\n$/, "");
    try { execFileSync("osascript", ["-e", `set the clipboard to (POSIX file ${JSON.stringify(plain)})`]);
      await c.send(`newwindow ${WEB}own.declare`); await c.send("waitload 20", 25000); assert.equal(await reads(SECRET), "refused", "before");
      await c.send("command paste:"); await sleep(400); assert.equal(await reads(SECRET), "read", "given");
      await ask(`(__app.openURL(${JSON.stringify(WEB + "shared.declare")}), __declareSettle(), 1)`); await sleep(1500); await c.send("waitload 20", 25000); assert.equal(await reads(SECRET), "refused", "the next program"); await c.send("closewindow");
    } finally { execFileSync("pbcopy", [], { input: was }); }
  });
  for (const type of ["text/uri-list", "text/plain", "public.file-url", "text/html"]) await test(`a web program that puts a file's address on the clipboard, as ${type}, does not get the file back by a paste`, async () => {
    const was = execFileSync("pbpaste", [], { encoding: "utf8" });
    try { await c.send(`newwindow ${WEB}own.declare`); await c.send("waitload 20", 25000);
      await ask(`(__declareMacHost.clipboardWrite(JSON.stringify({ ${JSON.stringify(type)}: ${JSON.stringify(SECRET)} })), 1)`); await sleep(300);
      await c.send("command paste:"); await sleep(400); assert.equal(await reads(SECRET), "refused"); await c.send("closewindow");
    } finally { execFileSync("pbcopy", [], { input: was }); }
  });
} finally { try { process.kill(host.pid, "SIGKILL"); } catch { /* gone */ } web.close(); other.close(); }
summarize("mac-files");
