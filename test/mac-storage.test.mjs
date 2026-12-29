// LocalStorage on the Mac (classes/local-storage.ts over mac-host Storage.swift): what a dataset holds
// is there when the app opens again, kept at once, in a file of the app's own; two addresses' programs
// don't meet; a reset removes it. The app is stopped and started again between, on a folder this test
// makes (DECLARE_STORAGE).
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { runDir } from "../tools/internal/scratch.mjs";
import { CTL_IN, CTL_OUT, hostBinary, NO_HOST, stopStrayHosts } from "../mac-host/app.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = hostBinary();
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
if (process.platform !== "darwin" || BIN === null) { console.log("mac-storage: " + NO_HOST + " — skipped"); process.exit(0); }
stopStrayHosts(CTL_IN);
const server = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const web = http.createServer(server.handler);
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const FOLDER = runDir("mac-storage"), FILE = path.join(FOLDER, "Storage.sqlite");
const URL_ = `http://127.0.0.1:${web.address().port}/test/fixtures/local-storage-book.declare`;
let host = null;

async function ctl(cmd, tries = 150) {
  if (existsSync(CTL_OUT)) unlinkSync(CTL_OUT);
  writeFileSync(CTL_IN, cmd + "\n");
  for (let i = 0; i < tries; i++) { await sleep(0.02); if (existsSync(CTL_OUT)) return readFileSync(CTL_OUT, "utf8").trim(); }
  return null;
}
const js = (code) => ctl(`eval String((() => { const app = __declare.find("app"); return ${code}; })())`);
const notes = () => js(`app.book.value.entries.map((e) => e.note).join(",")`);
async function start() {
  host = spawn(BIN, [], { detached: true, stdio: "ignore", env: { ...process.env, DECLARE_CONTROL: "1", DECLARE_STORAGE: FOLDER, DECLARE_URL: URL_ } });
  for (let i = 0; i < 150; i++) { if ((await ctl("ping", 10)) === "ok" && /Coffee|Tea/.test((await notes()) ?? "")) return; await sleep(0.1); }
  throw new Error("the program did not come up: " + await notes());
}
async function stop() { const gone = new Promise((r) => host.once("exit", r)); process.kill(host.pid, "SIGKILL"); await gone; host = null; await sleep(0.3); }
const names = () => execFileSync("/usr/bin/sqlite3", [FILE, "SELECT name FROM items ORDER BY name"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);

try {
  await start();
  await test("a first run keeps nothing", async () => { assert.equal(await notes(), "Coffee"); assert.deepEqual(names(), []); });
  await test("what is written is there when the app opens again, though it was stopped at once", async () => {
    await js(`(app.book.set("/entries/0/note", "Tea — très bon"), app.book.set("/entries/-", { id: "b", note: "Lunch", amount: 2 }), 1)`);
    await sleep(0.1); await stop(); await start();
    assert.equal(await notes(), "Tea — très bon,Lunch"); assert.equal(await js(`app.book.storage.failed`), "false");
    const n = names(); assert.equal(n.length, 3); assert.ok(n[0].startsWith("declare:http://127.0.0.1:"), n[0]);
  });
  await test("a reset removes it", async () => { await js(`(app.book.storage.reset(), 1)`); await sleep(0.1); assert.deepEqual(names(), []); assert.equal(await notes(), "Coffee"); });
} finally { if (host !== null) await stop(); web.close(); server.close?.(); }
summarize("mac-storage");
