// Committed pre-warm cache tier (browser/prewarm-cache.js, browser/prewarm-manifest.js,
// tools/internal/prewarm.mjs).
//
// TWO REQUESTS, NOT ONE ALGORITHM (2026-08-12). Loading a build and resolving a
// source are different questions, and the caller knows which it is asking before
// it asks: the MANIFEST says whether a build exists, at no request cost, and
// `loadBuild` then fetches it UNCONDITIONALLY. There is no load-time freshness
// opinion any more — a reader that re-validated on every load spent 1 + N requests
// (measured: 19 requests, 584 KB, for apps/tracker) to be told what derive already
// knew.
//
// So the drift guarantee did not disappear, it MOVED — from every reader on every
// load, to build time — and this file is where it now lives:
//
//   • key derivation is deterministic and separates main / kind / props;
//   • `loadBuild` returns the artifact, rejects a FOREIGN or malformed one on
//     identity, and returns null (never throws) when there is nothing there;
//   • the MANIFEST and the committed artifacts agree, both directions — the
//     property that makes the manifest safe to trust without a request;
//   • FRESHNESS: every committed artifact's stored closure still matches the tree.
//     This is the check the browser used to run on every load; it belongs here and
//     in `npm run test:derived`, with pre-push refusing a stale or uncommitted
//     derive. A failure means: run `npm run derive`.

import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, summarize } from "./harness.mjs";
import { prewarmKey, relativize, loadBuild } from "../browser/prewarm-cache.js";
import { PREWARMED, prewarmedEntry, hasViewerArtifacts } from "../browser/prewarm-manifest.js";
import { fnv1a, isUpToDate } from "../compiler/dist/closure.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT_URL = pathToFileURL(ROOT + "/");
const CACHE_DIR = join(ROOT, "bundles", "cache");

/** A fetch shim over the filesystem. `overrides` maps an ABSOLUTE path to a body
 *  string (or null = 404), so a test can pretend a file was edited or removed
 *  without touching the tree. Resolves the file:// URLs loadBuild builds. */
function fsFetch(overrides = {}) {
  return async (url) => {
    const p = fileURLToPath(typeof url === "string" ? url : url.href);
    if (Object.prototype.hasOwnProperty.call(overrides, p)) {
      const v = overrides[p];
      if (v === null) return { ok: false, status: 404 };
      return { ok: true, status: 200, text: async () => v, json: async () => JSON.parse(v) };
    }
    try {
      const body = readFileSync(p, "utf8");
      return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) };
    } catch {
      return { ok: false, status: 404 };
    }
  };
}

const artFile = (relMain, kind, props) => join(CACHE_DIR, prewarmKey(relMain, kind, props) + ".json");

console.log("prewarm cache tier");

// Every program the homepage's menus link to — the apps, the tour, the docs — is
// a front-door destination and ships prewarmed. Read from the menus themselves,
// so a new entry cannot land without its build.
await test("every program the homepage's menus link to is on the prewarm list", async () => {
  const { PREWARMED } = await import("../browser/prewarm-manifest.js");
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "homepage", "homepage.declare"), "utf8");
  const start = src.indexOf('label: "Apps"');
  assert.ok(start >= 0, "the homepage has an Apps menu");
  // the menu records, from the Apps entry to the dataset they feed
  const end = src.indexOf("navSource:", start);
  const menu = src.slice(start, end < 0 ? undefined : end);
  // a link is a program's folder, from the site's root (`app.site + "apps/calendar/"`)
  const links = [...menu.matchAll(/link: (?:app\.site \+ )?"(apps\/[^"?#]+)\/[?#"]/g)].map((m) => `${m[1]}/${m[1].split("/").pop()}.declare`);
  assert.ok(links.length >= 5, "found the menu's app links: " + links.join(", "));
  const listed = new Set(PREWARMED.map((p) => p.main));
  assert.deepEqual(links.filter((l) => !listed.has(l)), [], "menu destinations missing from browser/prewarm-manifest.js");
});

// …and so is every other program of the tree's own: a program in apps/ or library/platform-apps is a file with
// an App in it that is no other's part. (A program added without its build compiled in every visitor's browser,
// unnoticed: the to-do app, the Sampler, the error page, until 2026-12-26.)
await test("every program in apps/ and every platform app is on the prewarm list, but for what is named here", async () => {
  const { parseProgram } = await import("../runtime/dist/parser.js");
  const LEFT_OUT = [
    /^apps\/motion\/demos\//,          // each a page of its own as well; within Motion they are part of its build
    /^apps\/docs\/demos\//,            // the docs' examples: hundreds, each compiled as its page is read
    /^apps\/[^/]+\/(tests|scratch)\//, // what checks an app
    /^library\/platform-apps\/viewer\/tour\.declare$/,   // a source for the Viewer to show, not a page
    /^library\/platform-apps\/inspector\/inspector\.declare$/,   // it compiles from source where it opens: inspector-boot-engine.js does not look here yet
  ];
  const found = [];
  const walk = (dir) => { for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const p = dir + "/" + e.name;
    if (e.isDirectory()) { if (!["dist", "node_modules"].includes(e.name)) walk(p); continue; }
    if (!e.name.endsWith(".declare") || LEFT_OUT.some((x) => x.test(p))) continue;
    let root = null; try { root = parseProgram(readFileSync(join(ROOT, p), "utf8")).root; } catch { /* a part, with no App */ }
    if (root?.tag === "App") found.push(p);
  } };
  walk("apps"); walk("library/platform-apps");
  assert.ok(found.length > 25, "found the programs: " + found.length);
  const listed = new Set(PREWARMED.map((p) => p.main));
  assert.deepEqual(found.filter((f) => !listed.has(f)), [], "missing from browser/prewarm-manifest.js");
});

await test("prewarmKey is deterministic and separates main / kind / props", () => {
  assert.equal(prewarmKey("a", "run", { render: "dom" }), prewarmKey("a", "run", { render: "dom" }));
  assert.notEqual(prewarmKey("a", "run", { render: "dom" }), prewarmKey("a", "run", { render: "canvas" }));
  assert.notEqual(prewarmKey("a", "run", {}), prewarmKey("a", "seo", {}));
  assert.notEqual(prewarmKey("a", "run", {}), prewarmKey("b", "run", {}));
});

await test("relativize strips the ROOT prefix to a deploy-relative main path", () => {
  const abs = new URL("apps/homepage/homepage.declare", ROOT_URL).href;
  assert.equal(relativize(abs, ROOT_URL), "apps/homepage/homepage.declare");
  assert.equal(relativize("https://other.example/x.declare", ROOT_URL), "https://other.example/x.declare");
});

await test("nothing there → null, never a throw", async () => {
  const r = await loadBuild({
    root: ROOT_URL, relMain: "apps/does-not-exist/x.declare",
    kind: "run", props: { render: "dom" }, fetchImpl: fsFetch(),
  });
  assert.equal(r, null);
});

await test("loadBuild is UNCONDITIONAL — an edited source does not withhold the build", async () => {
  const relMain = "apps/calendar/calendar.declare";
  const props = { render: "dom" };
  const edited = readFileSync(join(ROOT, relMain), "utf8") + "\n// an edit nobody re-derived\n";
  const warm = await loadBuild({
    root: ROOT_URL, relMain, kind: "run", props,
    fetchImpl: fsFetch({ [join(ROOT, relMain)]: edited }),
  });
  // The OLD tier returned null here, after re-fetching the whole closure to find
  // out. The build is what the deployment shipped; keeping it honest is derive's
  // job and the freshness test below, not this call's.
  assert.ok(warm, "the committed build loads regardless of what the source says now");
  assert.equal(warm.main, relMain);
});

await test("the identity guard rejects a mismatched artifact (fnv1a collision defense)", async () => {
  const relMain = "apps/calendar/calendar.declare";
  const props = { render: "dom" };
  const forged = JSON.stringify({ kind: "run", main: "apps/other/x.declare", props, program: "x", closure: { entries: [], props } });
  const r = await loadBuild({
    root: ROOT_URL, relMain, kind: "run", props,
    fetchImpl: fsFetch({ [artFile(relMain, "run", props)]: forged }),
  });
  assert.equal(r, null, "an artifact naming another program is refused");
});

await test("malformed JSON falls through rather than throwing", async () => {
  const relMain = "apps/calendar/calendar.declare";
  const props = { render: "dom" };
  const r = await loadBuild({
    root: ROOT_URL, relMain, kind: "run", props,
    fetchImpl: fsFetch({ [artFile(relMain, "run", props)]: "{not json" }),
  });
  assert.equal(r, null);
});

// THE MANIFEST AND THE ARTIFACTS AGREE — both directions. This is what makes the
// manifest safe to consult INSTEAD of probing: if it can say "there is a build"
// when there is not, every reader pays a 404 it was told it would not; if an
// artifact exists that the manifest does not name, it is dead weight nothing
// loads (which is exactly how the `crawler` kind survived unread).

await test("every manifest entry has each of its committed artifacts", async () => {
  for (const p of PREWARMED) {
    for (const kind of ["run", "segments", "sizes"]) {
      const f = artFile(p.main, kind, kind === "run" ? p.props : {});
      assert.ok(existsSync(f), `${p.main} is in the manifest but has no ${kind} artifact — run \`npm run derive\``);
    }
  }
});

// THE ARTIFACT'S FORM — a run artifact carries the program OBJECT (parsed,
// checked, deps applied), which any page's runtime instantiates with no parser:
// the uniform boot for its own page, a desktop window for an island.
await test("every run artifact carries the program object", () => {
  for (const p of PREWARMED) {
    const art = JSON.parse(readFileSync(artFile(p.main, "run", p.props), "utf8"));
    assert.ok(art.programJson && typeof art.programJson === "object" && art.programJson.root, `${p.main}'s run artifact carries no programJson`);
    assert.equal(art.program, undefined, `${p.main}'s run artifact still carries merged source text`);
  }
});
// THE FIGURE — what the homepage prints for an app is its STANDALONE production
// build (declarec's package), measured by the build itself; the number is pinned
// to a build that runs (test/declarec.test.mjs), never to a hand-typed claim.
await test("stats.json's over-the-wire figures are production builds of the cited apps", async () => {
  const { buildProduction } = await import("../tools/declarec.mjs");
  const stats = JSON.parse(readFileSync(join(ROOT, "apps/homepage/stats.json"), "utf8"));
  // every entry that is an app's figures (calendarParts is the calendar's build
  // block by block, for the Architecture page — site-figures.mjs)
  for (const name of Object.keys(stats).filter((k) => stats[k].wireGzip !== undefined)) {
    const src = readFileSync(join(ROOT, "apps", name, name + ".declare"), "utf8");
    const out = await buildProduction(src, { name, originDir: join(ROOT, "apps", name) });
    assert.ok(out.ok, `${name} does not build: ${out.report}`);
    // (the homepage carries the figures this very pass goes on to write, so its own size moves by a few
    // bytes after it is measured; it is said in whole KB)
    const near = name === "homepage" && Math.abs(stats[name].wireGzip - out.sizes.totalGzip) <= 64;
    if (!near) assert.equal(stats[name].wireGzip, out.sizes.totalGzip, `${name}: stats.json says ${stats[name].wireGzip} bytes; the production build is ${out.sizes.totalGzip} — run \`npm run derive\``);
  }
});
await test("every committed artifact is named by the manifest", async () => {
  for (const f of readdirSync(CACHE_DIR).filter((n) => n.endsWith(".json"))) {
    const art = JSON.parse(readFileSync(join(CACHE_DIR, f), "utf8"));
    const known = art.kind === "segments" || art.kind === "sizes" ? hasViewerArtifacts(art.main) : prewarmedEntry(art.main, art.props ?? {}) !== null;
    assert.ok(known, `${f} (${art.kind} ${art.main}) is committed but no manifest entry names it — nothing will ever load it`);
  }
});

await test("prewarmedEntry discriminates on props — a canvas page is a different build", () => {
  assert.ok(prewarmedEntry("apps/calendar/calendar.declare", { render: "dom" }));
  assert.equal(prewarmedEntry("apps/calendar/calendar.declare", { render: "canvas" }), null);
  assert.equal(prewarmedEntry("apps/nope/nope.declare", { render: "dom" }), null);
  // a request that names no renderer takes the build the list keeps, whatever its renderer
  assert.equal(prewarmedEntry("apps/games/asteroids/asteroids.declare")?.props.render, "canvas");
});

// FRESHNESS — the check the browser used to run on every load, kept here where it
// costs a test run instead of 1 + N requests per visitor. Every committed
// artifact's stored closure is re-hashed against the tree; a mismatch means a
// source moved without a re-derive, which pre-push also refuses.
if (existsSync(CACHE_DIR)) {
  const files = readdirSync(CACHE_DIR).filter((f) => f.endsWith(".json"));
  assert.ok(files.length > 0, "the committed cache is non-empty (run `npm run derive`)");
  const diskProbe = (e) => {
    try { return { hash: fnv1a(readFileSync(join(ROOT, e.id), "utf8")) }; }
    catch { return { missing: true }; }
  };
  for (const f of files) {
    const art = JSON.parse(readFileSync(join(CACHE_DIR, f), "utf8"));
    await test(`committed ${art.kind} artifact for ${art.main} still matches the tree`, () => {
      const closure = art.closure;
      assert.ok(closure && Array.isArray(closure.entries), `${f} has no closure`);
      assert.ok(isUpToDate(closure, closure.props, diskProbe),
        `stale committed artifact ${f} (${art.kind} ${art.main}) — run \`npm run derive\``);
    });
  }
}

summarize("prewarm cache tier");
