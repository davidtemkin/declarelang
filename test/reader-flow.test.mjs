// The reader's segments may not overlap — the RichText scale/geometry rule (task #26,
// 2026-08-20). RichText's `scale` is a font-size multiplier baked into the runs, so to the
// geometry system the view is UNTRANSFORMED (rich-text.ts footprint override, the twin of the
// flush() paint mask). Before the fix, auto-extent multiplied every flow's measured height by
// scale a second time: at the reader's default 0.9 each code block stood 1/0.9 taller on
// screen than in the model, and the desktop's 7,000px Window block bled ~760px of pixels over
// the segments laid after it. With it, the viewer's own behaviour: include links, the Edit and
// Sizes tabs, the phone layout, and a viewer hosted inside the desktop.
//
// Written against the conformance driver (conform/driver.mjs), so each behaviour is proven on
// every renderer:
//   node test/reader-flow.test.mjs              DOM + canvas
//   … --gpu / --mac                             + render=gpu / + the native host
// What only a page has — anchors' hrefs, element rects, the browser's history — is checked
// where there is one. A `?viewer` page is booted by host-client.js (server/create.mjs
// sourcePage), which runs the DOM and canvas renderers, not render=gpu: under GPU the viewer
// is proven as a program inside the GPU desktop.

import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { openHosts } from "./conform/hosts.mjs";
import { settledOn, until } from "./conform/driver.mjs";

const hosts = await openHosts({ suite: "reader-flow" });
const browserHost = (r) => r !== "mac";
/** The renderers a `?viewer` page itself runs on. */
const viewerPage = (r) => r !== "gpu";

const MODEL = `(() => {
  const walk = (v) => {
    for (const c of v.children ?? []) {
      if (c.constructor?.name === "Block") return v;
      const r = walk(c); if (r) return r;
    }
    return null;
  };
  const col = walk(globalThis.__declare.find("app"));
  if (!col) return { blocks: 0, overlaps: -1 };
  const bs = col.children.filter((c) => c.constructor?.name === "Block").map((c) => ({ y: c.y, h: c.height })).sort((a, b) => a.y - b.y);
  let overlaps = 0;
  for (let i = 1; i < bs.length; i++) if (bs[i].y < bs[i - 1].y + bs[i - 1].h - 2) overlaps++;
  return { blocks: bs.length, overlaps };
})()`;
const DOM_PRES = `(() => {
  const pres = [...document.querySelectorAll("pre")].map((e) => { const r = e.getBoundingClientRect(); return { top: r.top + scrollY, bot: r.bottom + scrollY }; })
    .filter((r) => r.bot > r.top).sort((a, b) => a.top - b.top);
  let n = 0;
  for (let i = 1; i < pres.length; i++) if (pres[i].top < pres[i - 1].bot - 2) n++;
  return n;
})()`;
const APP = `globalThis.__declare.find("app")`;

/** Open the viewer on a file and wait for its document to arrive. */
async function viewer(render, rel) {
  const d = await hosts.open(render, rel);
  // the dev server seeds the viewed file's segments in the page; a followed link fetches them
  await until(d, `(${APP}?.doc?.value?.segments?.length ?? 0) > 0`, "the viewed file", 60000);
  await settledOn(d, { beat: 0.5 });
  return d;
}

try {
  for (const r of hosts.renders) {
    if (viewerPage(r)) await test(`reader (${r}): the desktop's segments never overlap${r === "dom" ? " — model and pixels agree" : ""}`, async () => {
      const d = await viewer(r, "apps/desktop/desktop.declare?viewer=reader");
      try {
        await until(d, `(${MODEL}).blocks > 20`, "the reader's segments", 30000).catch(() => {});
        const m = await d.ask(MODEL);
        assert.ok(m.blocks > 20, `the reader realized its segments (got ${m.blocks})`);
        assert.equal(m.overlaps, 0, "model boxes tile cleanly");
        if (r === "dom") assert.equal(await d.page.evaluate(DOM_PRES), 0, "rendered pre rects tile cleanly (the 1/scale bleed)");
      } finally { await d.close(); }
    });

    // (the DOM mounts an island's program on its element, and has its own proof of this)
    if (r !== "dom") await test(`${r}: the viewer inside the desktop is handed its subject as it must write it, and loads it`, async () => {
      // A program in an island is written as if it ran alone: its paths, data included, resolve
      // in ITS folder (until 2026-12-19 a tenant's data resolved in its host's, and this test
      // held that the viewer fetched the host-relative `desktop.declare`). So the desktop cannot
      // hand the viewer `desktop.declare`, which there names a file in the viewer's folder: it
      // hands over `island.islandPath("desktop.declare")`, the path from the viewer's folder to
      // the desktop's file, and the viewer fetches that as its own data.
      const d = await hosts.open(r, "apps/desktop/desktop.declare");
      try {
        await until(d, `globalThis.__declare?.find?.("app.wins") != null`, "the desktop");
        await settledOn(d);
        await d.ask(`(() => { const a = ${APP}; const L = a.launcher ?? a; L.openSource(L.desk ?? "desktop"); return true; })()`);
        const tenant = `globalThis.__declare.find("app.wins").childViews.map((w) => w.island).filter(Boolean).find((i) => i.__childApp)?.__childApp`;
        await until(d, `(() => { const t = ${tenant}; return t != null && (t.segSrc.loaded || t.segSrc.failed); })()`, "the viewer tenant's source");
        const st = await d.ask(`(() => { const t = ${tenant}; return { subject: t.hostProgram, seg: t.segSrc.loaded ? "loaded" : t.segSrc.failed ? "failed" : "pending", len: String(t.segSrc.value || "").length }; })()`);
        assert.equal(st.subject, "../../../apps/desktop/desktop.declare", "the subject is the desktop's file, as a path from the viewer's folder");
        assert.equal(st.seg, "loaded", "the viewer loaded it, resolved in its own folder");
        assert.ok(st.len > 100000, `the whole source arrived (got ${st.len})`);
      } finally { await d.close(); }
    });

    // ── include links: a program's `include [ "…" ]` paths and bare library tags are in-app
    // links; following one views THAT file in place (the location names it), and an include's
    // Edit tab says which program to edit instead.
    if (viewerPage(r)) await test(`viewer (${r}): an include path is a link that views the included file in place; Edit on it points back at the program`, async () => {
      const d = await viewer(r, "apps/weather/weather.declare?viewer=reader");
      try {
        if (r === "dom") {
          const hrefs = await d.page.evaluate(() => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href")));
          assert.ok(hrefs.includes("#reader/apps/weather/weather-art.declare"), `the include is a link, got ${JSON.stringify(hrefs.slice(0, 4))}`);
          // a class the program declares in the include links to its declaration; a platform
          // class links to its reference page
          assert.ok(hrefs.includes("#reader/apps/weather/weather-art.declare@WindDial"), "a class declared in the include links to its line");
          // (relative to the Viewer's program, library/platform-apps/viewer/, as every address is)
          assert.ok(hrefs.includes("../../../apps/docs/#reference/SimpleLayout"), "a platform class links to its reference page");
        }
        const st = () => d.ask(`(() => { const a = ${APP}; return { loc: a.location.address, file: a.filePath(), isInclude: a.isInclude }; })()`);
        await d.ask(`(${APP}.followLink("#reader/apps/weather/weather-art.declare"), true)`);
        await until(d, `${APP}.filePath() === "apps/weather/weather-art.declare" && ${APP}.segSrc.loaded === true`, "the included file");
        await settledOn(d);
        let s = await st();
        assert.equal(s.file, "apps/weather/weather-art.declare", "the included file is viewed in place");
        assert.equal(s.isInclude, true);
        if (browserHost(r)) assert.equal(await d.page.evaluate(() => location.hash), "#reader/apps/weather/weather-art.declare", "the fragment names the file");
        // the REAL tab path: pick "Edit" through the switch — it must keep the viewed file
        await d.ask(`(globalThis.__declare.find("app.bar.modeSwitch").commit("edit"), true)`);
        await settledOn(d);
        const edit = await d.ask(`(() => { const a = ${APP}; return { noRun: a.noRun.visible, live: a.live.visible, l1: a.noRun.l1.text, rowOn: a.noRun.row.visible, name: a.noRun.row.name.text, altOn: a.noRun.alt.visible }; })()`);
        assert.equal(edit.noRun, true); assert.equal(edit.live, false);
        assert.equal(edit.l1, "This file declares classes — there is no App to run.");
        assert.equal(edit.rowOn, true); assert.equal(edit.name, "weather.declare"); assert.equal(edit.altOn, false);
        assert.equal((await st()).loc, "edit/apps/weather/weather-art.declare", "the tab kept the viewed file");
        // the walk is the HOST's: one browser Back returns to the program (the tab switch
        // REPLACED its entry, so it is not a stop on the way)
        if (browserHost(r)) {
          await d.page.goBack();
          await until(d, `${APP}?.filePath?.() === "apps/weather/weather.declare"`, "Back to the program", 15000).catch(() => {});
          s = await st();
          assert.equal(s.file, "apps/weather/weather.declare", "browser Back walks files, never tabs");
        }
      } finally { await d.close(); }
    });

    if (viewerPage(r)) await test(`viewer (${r}): a class link lands on its declaration's line`, async () => {
      const d = await viewer(r, "apps/weather/weather.declare?viewer=reader");
      try {
        await d.ask(`(${APP}.followLink("#reader/apps/weather/weather-art.declare@WindDial"), true)`);
        await until(d, `${APP}.segSrc.loaded === true && ${APP}.filePath() === "apps/weather/weather-art.declare"`, "the included file");
        await settledOn(d, { beat: 0.6 });
        const at = await d.ask(`(() => { const a = ${APP}; return { file: a.filePath(), scrollY: a.content.scrollY }; })()`);
        assert.equal(at.file, "apps/weather/weather-art.declare");
        assert.ok(at.scrollY > 0, "the reader scrolled");
        if (r === "dom") {
          const top = await d.page.evaluate(() => {
            const a = window.__declare.find("app");
            let mark = null;
            const walk = (n) => { if (n.anchor === "WindDial") mark = n; for (const c of n.children || []) walk(c); };
            walk(a);
            return { top: mark.$surface.element.getBoundingClientRect().top - a.content.$surface.element.getBoundingClientRect().top, inset: a.revealInset };
          });
          assert.ok(Math.abs(top.top - top.inset) <= 4, `the declaration sits at the top of the reader, below the inset (it is ${top.top}px down)`);
        }
      } finally { await d.close(); }
    });

    if (viewerPage(r)) await test(`viewer (${r}): a page opened DIRECTLY on an include points at no program — it cannot know one`, async () => {
      const d = await hosts.open(r, "apps/weather/weather-art.declare?viewer=edit");
      try {
        await until(d, `${APP}?.noRun?.visible === true`, "the no-App notice");
        await settledOn(d);
        const st = await d.ask(`(() => { const a = ${APP}; return { noRun: a.noRun.visible, rowOn: a.noRun.row.visible, altOn: a.noRun.alt.visible, alt: a.noRun.alt.text }; })()`);
        assert.equal(st.noRun, true);
        assert.equal(st.rowOn, false, "no program named — the page opened on the include itself");
        assert.equal(st.altOn, true);
        assert.equal(st.alt, "Open a program that includes it to edit live.");
      } finally { await d.close(); }
    });

    // THE SIZES TAB — the program's production build for this renderer, weighed by the dev
    // server (?sizes) and shown file by file. The Mac host weighs its compile cache itself
    // (CompileService), a report of its own, so this is the browsers'.
    if (browserHost(r) && viewerPage(r)) await test(`viewer (${r}): the Sizes tab weighs the program's build, file by file, and links each file to the reader`, async () => {
      const d = await hosts.open(r, "apps/weather/weather.declare?viewer=sizes");
      try {
        await until(d, `${APP}?.sizes?.loaded === true`, "the size report", 120000);
        await settledOn(d);
        const st = await d.ask(`(() => {
          const a = ${APP};
          const v = a.sizeView.value;
          return { mode: a.mode, total: a.sizes.value.total.gzip, parts: v.parts.reduce((t, p) => t + p.gzip, 0), render: a.sizes.value.settings.render,
            files: [...v.program, ...v.library].map((f) => ({ label: f.label, note: f.note, href: f.href })),
            core: v.core.map((b) => b.label), included: v.included.map((c) => [c.label, c.note]), excluded: v.excluded.map((c) => c.size), tools: v.tools.map((c) => c.label),
            program: v.program.map((f) => f.label), library: v.library.every((f) => f.label.startsWith("library/")), heads: v.heads,
            open: ["program", "library", "runtime", "kernel"].map((k) => a.content.weigh[k].open),
            inner: ["core", "included", "excluded"].map((k) => a.content.weigh.runtime[k].open),
            coreLine: a.content.weigh.runtime.core._line._more.text };
        })()`);
        assert.equal(st.mode, "sizes");
        assert.equal(st.render, r, "the report is this renderer's build");
        assert.ok(Math.abs(st.parts - st.total) <= 4, `the parts sum to the total (${st.parts} vs ${st.total})`);
        const art = st.files.find((f) => f.label === "weather-art.declare");
        assert.deepEqual([art.note, art.href], ["included by the program", "#reader/apps/weather/weather-art.declare"]);
        assert.equal(st.files.find((f) => f.label === "weather.declare").href, "#reader");
        assert.ok(st.files.some((f) => f.label === "library/focusring.declare" && f.note === "provided by the library"));
        if (r === "dom") {
          const hrefs = await d.page.evaluate(() => [...document.querySelectorAll("a")].map((e) => e.getAttribute("href")));
          assert.ok(hrefs.some((h) => h?.endsWith("#reader/apps/weather/weather-art.declare")), "a file is a real link");
        }
        // a library file opens in the reader, from where the library is served
        const ring = st.files.find((f) => f.label === "library/focusring.declare").href;
        assert.ok(/^#reader\/(declare\/)?library\/focusring\.declare$/.test(ring), ring);
        await d.ask(`(${APP}.followLink(${JSON.stringify(ring)}), true)`);
        await until(d, `${APP}.segSrc.loaded === true && ${APP}.baseName() === "focusring.declare"`, "the library file");
        await settledOn(d);
        assert.ok(await d.ask(`${APP}.doc.value.segments.some((g) => g.kind == "code")`), "the library file reads");
        await d.page.goBack();
        await until(d, `${APP}?.baseName?.() === "weather.declare"`, "Back to the program", 15000).catch(() => {});
        await settledOn(d);
        // the runtime by part: the core in its blocks — the renderer's own among them —
        // what the program brought in and why, what it left out and what each would add,
        // the development tools apart
        const renderer = { dom: "DOM renderer", canvas: "Canvas renderer" }[r];
        assert.ok(st.core.includes("Reactive core, instantiation and data") && st.core.includes(renderer), st.core.join(", "));
        assert.ok(st.included.some(([l, n]) => l === "Replication" && n === "uses :items[]"), JSON.stringify(st.included));
        assert.ok(st.excluded.length > 5 && st.excluded.filter((s) => s.startsWith("+")).length >= 5, "an excluded part says what it would add");
        assert.ok(st.tools.includes("Runtime checker"), "the development tools are listed apart");
        // the program's own files, the library's, the runtime, the kernel: each a fold whose
        // line sums it; the program's and the library's start open, the runtime and kernel shut
        assert.deepEqual(st.program, ["weather.declare", "weather-art.declare"]);
        assert.ok(st.library, "the library's files are the library's");
        assert.deepEqual(st.open, [true, true, false, false]);
        assert.deepEqual(st.inner, [false, true, false]);
        assert.match(st.heads.program, /^2 files · \d+\.\d KB$/);
        assert.equal(st.coreLine, st.heads.core, "a shut fold still says what it holds");
        await d.ask(`(${APP}.content.weigh.runtime.core.toggle(), true)`);
        await settledOn(d);
        assert.equal(await d.ask(`${APP}.content.weigh.runtime.core.open`), true, "the core opens");
        // a followed include keeps the tab, and has no App to build
        await d.ask(`(${APP}.followLink("#sizes/apps/weather/weather-art.declare"), true)`);
        await until(d, `${APP}.sizesUrl() === ""`, "the include's Sizes tab", 15000).catch(() => {});
        await settledOn(d);
        const inc = await d.ask(`(() => { const a = ${APP}; return { url: a.sizesUrl(), status: a.content.weigh.status.text }; })()`);
        assert.equal(inc.url, "", "nothing is built for an include");
        assert.equal(inc.status, "This file declares classes — there is no App, so no build to weigh.");
        // and the switch's Sizes tab keeps the viewed file, as the others do
        await d.ask(`(globalThis.__declare.find("app.bar.modeSwitch").commit("reader"), true)`);
        await settledOn(d);
        assert.equal(await d.ask(`${APP}.location.address`), "reader/apps/weather/weather-art.declare");
      } finally { await d.close(); }
    });

    // ON A PHONE the tab switch is a menu, opened from a button naming the tab; the header's
    // counts wrap beneath the filename instead of running off the edge.
    if (viewerPage(r)) await test(`viewer (${r}): on a phone the tabs are a menu, and the header wraps within the window`, async () => {
      const d = await viewer(r, "apps/tracker/tracker.declare?viewer=reader");
      try {
        await d.drive(["resize", 390, 800]);
        await until(d, `globalThis.__declare.find("app.bar.tabBtn").visible === true`, "the phone's tab button", 15000).catch(() => {});
        await settledOn(d);
        const st = await d.ask(`(() => {
          const a = ${APP};
          const head = a.content.head;
          return { seg: a.bar.modeSwitch.visible, btn: a.bar.tabBtn.visible, label: a.bar.tabBtn.t.text,
            rows: head.title.height > head.title.path.height * 1.5,
            overflow: Math.max(...head.title.children.filter((c) => c.visible).map((c) => c.x + c.width)) - head.title.width };
        })()`);
        assert.deepEqual([st.seg, st.btn, st.label], [false, true, "Reader"]);
        assert.ok(st.rows, "the counts wrapped to rows of their own");
        assert.ok(st.overflow <= 0.5, `nothing runs past the header's edge (by ${st.overflow}px)`);
        await d.ask(`(globalThis.__declare.find("app.bar.tabBtn").press(), true)`);
        await settledOn(d);
        const items = await d.ask(`globalThis.__declare.find("app.tabMenu").items.map((i) => [i.label, i.checked])`);
        assert.deepEqual(items, [["Reader", true], ["Source", false], ["Edit", false], ["Sizes", false]]);
        await d.ask(`(globalThis.__declare.find("app.tabMenu").pick("source"), true)`);
        await settledOn(d);
        assert.deepEqual(await d.ask(`[${APP}.mode, globalThis.__declare.find("app.bar.tabBtn").t.text]`), ["source", "Source"]);
      } finally {
        await d.drive(["resize", 1280, 800]).catch(() => {});
        await d.close();
      }
    });
  }
} finally {
  await hosts.close();
}

summarize("reader-flow");
