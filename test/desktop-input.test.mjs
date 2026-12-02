// test/desktop-input.test.mjs — the carved-sink contract, driven on the desktop app. A
// window's resize halo is the canonical carved sink: a Shape-clipped view WITH handlers. Its
// clipped band takes every hit, resolved by the runtime's own walk, while its interior passes
// presses through — and the wheel under it still scrolls. These are exactly the regressions
// that shipped once (dead wheel, dead selection) and must not again.
//
// Written against the conformance driver (conform/driver.mjs: drive input at model
// coordinates, ask the program), so one body proves the contract on every renderer:
//   node test/desktop-input.test.mjs                DOM + canvas
//   … --gpu (or CONFORM_GPU=1)                      + render=gpu
//   … --mac (or CONFORM_MAC=1)                      + the native host
// The DOM renderer's own promise — the halo realized CSS-inert, so the browser's wheel and
// text selection under it keep working — and an island's element box are the DOM's alone,
// proven there with the page.

import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { openHosts } from "./conform/hosts.mjs";
import { settledOn, until } from "./conform/driver.mjs";

const hosts = await openHosts({ suite: "desktop-input" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DESKTOP = "apps/desktop/desktop.declare";
/** Desktop's double-click window (440 ms) and a margin: a click's column reveal waits it out. */
const DOUBLE_CLICK_MS = 460;

/** A dock icon's center, in model coordinates (its own and its ancestors' positions). */
const dockIcon = (d, name, id) => d.ask(`(() => {
  let found = null;
  const walk = (v) => { for (const c of v.children ?? []) { if (c.constructor.name === "DockIcon" && (c.name === ${JSON.stringify(name)} || c.appId === ${JSON.stringify(id)})) found = c; walk(c); } };
  walk(globalThis.__declare.find("app"));
  let x = 0, y = 0, v = found;
  while (v && v.x !== undefined) { x += v.x; y += v.y; v = v.parent; }
  return { x: Math.round(x + found.width / 2), y: Math.round(y + found.height / 2) };
})()`);

/** Boot the desktop and open the Markdown reader (its window carries the halo). */
async function openReader(render) {
  const d = await hosts.open(render, DESKTOP);
  await until(d, `globalThis.__declare?.find?.("app.wins") != null`, "the desktop");
  await settledOn(d);
  const icon = await dockIcon(d, "Markdown", "markdown");
  await d.drive(["click", icon.x, icon.y]);
  await until(d, `globalThis.__declare.find("app.wins").childViews.some((c) => c.constructor.name === "ViewerWindow")`, "the reader window", 15000);
  await settledOn(d, { beat: 0.6 });
  return d;
}

/** The reader window's geometry in model coordinates (the wins layer sits below the 32px menu bar). */
const readerGeo = (d) => d.ask(`(() => {
  const w = globalThis.__declare.find("app.wins").childViews.find((c) => c.constructor.name === "ViewerWindow");
  globalThis.__w = w;
  const walk = (v) => { if (v.scrolls === "y" || v.scrolls === "both") return v; for (const c of v.children ?? []) { const r = walk(c); if (r) return r; } return null; };
  globalThis.__body = walk(w);
  return { x: w.x, y: w.y + 32, w: w.width, h: w.height, scrollY: globalThis.__body?.scrollY ?? null };
})()`);

// ── the zoom egg (`s`): window drag/resize/hit under SCALE ──────────────────
// Deterministic: Math.random pinned to 0 (where the program runs) makes every zoomTarget 0.55.
async function zoomOn(d) {
  await d.ask(`(globalThis.__rand = Math.random, Math.random = () => 0, globalThis.__declare.find("app").scaleSeed = 1, true)`);
  await settledOn(d);
}
async function zoomOff(d) {
  await d.ask(`(globalThis.__declare.find("app").scaleSeed = 0, globalThis.__rand ? (Math.random = globalThis.__rand) : 0, true)`);
  await settledOn(d);
}
const winGeo = (d) => d.ask(`(() => {
  const w = globalThis.__w;
  const o = w.parent.rootOrigin();
  return { wx: w.wx, wy: w.wy, w: w.width, h: w.height, scale: w.scale, ox: o.x, oy: o.y };
})()`);

async function zoomDragResize(d) {
  const z = await winGeo(d);
  assert.ok(Math.abs(z.scale - 0.55) < 0.02, `the window springs to 0.55 (${z.scale})`);
  // TITLE-BAR DRAG at its VISIBLE position (center pivot: the window's center is
  // scale-invariant; the bar's mid-line sits (h/2 − 16)·s above)
  const cx = z.ox + z.wx + z.w / 2, cy = z.oy + z.wy + z.h / 2;
  const barY = Math.round(cy - (z.h / 2 - 16) * z.scale);
  await d.drive(["drag", Math.round(cx), barY, Math.round(cx) + 60, barY + 30]);
  await settledOn(d);
  const g2 = await winGeo(d);
  assert.ok(Math.abs(g2.wx - (z.wx + 60)) < 3, `drag is 1:1 in screen space (${z.wx} → ${g2.wx})`);
  assert.ok(Math.abs(g2.wy - (z.wy + 30)) < 3, `…both axes (${z.wy} → ${g2.wy})`);
  // RESIZE from the VISIBLE right edge: +40 screen pixels grow the local width by
  // 40/scale ≈ 73; the opposite VISIBLE edge stays planted
  const c2x = g2.ox + g2.wx + g2.w / 2, c2y = g2.oy + g2.wy + g2.h / 2;
  const edgeX = c2x + (g2.w / 2) * g2.scale;
  const leftBefore = c2x - (g2.w / 2) * g2.scale;
  // +1 SCREEN pixel out, not +3: the band's carved shape is LOCAL geometry, so its
  // visible reach scales — +3 screen at 0.55× is ~5.5 local, past it
  await d.drive(["drag", Math.round(edgeX) + 1, Math.round(c2y), Math.round(edgeX) + 41, Math.round(c2y)]);
  await settledOn(d);
  const g3 = await winGeo(d);
  assert.ok(g3.w > g2.w + 55, `local width grows by ~40/scale (${g2.w} → ${g3.w})`);
  const leftAfter = g3.ox + g3.wx + g3.w / 2 - (g3.w / 2) * g3.scale;
  assert.ok(Math.abs(leftAfter - leftBefore) < 3, `the opposite visible edge stays planted (${leftBefore} → ${leftAfter})`);
}

/** The Files browser's column REVEAL: select a folder, then an item in the new column —
 *  the third column lands past the window's edge and the strip must glide to show it (its
 *  own reveal animator writing `scrollX`; the platform clamps the write). Found dead on
 *  canvas 2026-08-29: the compositor had no horizontal write half, so the strip never
 *  moved — and the hit walk, shifted by scrollX on the View side, disagreed with the paint.
 *  Not on the DOM, which never lacked it. Fresh boot: the Files window is front, nothing
 *  selected. */
const STRIP_X = `(() => { const w = globalThis.__declare.find("app.wins").childViews.find((c) => c.constructor.name === "FilesWindow");
  const walk = (v) => v.scrolls === "x" ? v : (v.childViews ?? v.children ?? []).map(walk).find(Boolean); return w ? walk(w)?.scrollX : null; })()`;
async function filesReveal(render) {
  const d = await hosts.open(render, DESKTOP);
  try {
    await until(d, `globalThis.__declare?.find?.("app.wins") != null`, "the desktop");
    await settledOn(d);
    // the window's columns as SCREEN geometry — every row's center walked up the tree
    // with each scrolling ancestor's offset subtracted, so a click aimed at a revealed
    // column lands only if paint and hit really shifted with scrollX
    const probe = () => d.ask(`(() => {
      const w = globalThis.__declare.find("app.wins").childViews.find((c) => c.constructor.name === "FilesWindow");
      const kids = (v) => v.childViews ?? v.children ?? [];
      const walk = (v, pred) => { if (pred(v)) return v; for (const c of kids(v)) { const r = walk(c, pred); if (r) return r; } return null; };
      const strip = walk(w, (v) => v.scrolls === "x");
      const cols = kids(kids(strip)[0]);
      const abs = (v) => { let x = 0, y = 0; for (let n = v; n; n = n.parent) { x += n.x ?? 0; y += n.y ?? 0; if (n.parent) { x -= n.parent.scrollX ?? 0; y -= n.parent.scrollY ?? 0; } } return { x, y }; };
      const rows = (col) => (col.lst === undefined ? [] : kids(col.lst.inner)).map((r) => { const a = abs(r); return { name: r.nm.text, x: Math.round(a.x + r.width / 2), y: Math.round(a.y + r.height / 2) }; });
      return { cols: cols.map((c) => ({ x: c.x, w: c.width, rows: rows(c) })), scrollX: strip.scrollX, stripW: strip.width, depth: w.selPath === "" ? 0 : String(w.selPath).split("\\n").length };
    })()`);
    const still = async () => {
      let last = null;
      for (let i = 0; i < 60; i++) { const v = await d.ask(STRIP_X); if (v === last) return; last = v; await sleep(80); }
    };
    const clickRow = async (col, name) => {
      const g = await probe();
      const r = g.cols[col].rows.find((x) => x.name === name) ?? g.cols[col].rows[0];
      assert.ok(r, `column ${col} has a row ${name}`);
      await d.drive(["click", r.x, r.y]);
      // the reveal waits out the double-click window (a timer nothing marks as in
      // flight), then glides: wait past the first, then for rest
      await sleep(DOUBLE_CLICK_MS);
      await settledOn(d);
      await still();
    };
    await clickRow(0, "Guide");
    if ((await probe()).depth < 1) await clickRow(0, "Guide");        // a background window's first click only activates it
    await clickRow(1, "The idea");                                    // a folder inside a folder: the third column is a list
    let g = await probe();
    assert.equal(g.depth, 2, "Guide → The idea selected");
    assert.ok(g.cols.length >= 3 && g.cols[2].rows.length > 0, `a third, list column opened (${g.cols.length})`);
    assert.ok(g.cols[2].x + g.cols[2].w > g.stripW, `the third column overflows the window (${g.cols[2].x + g.cols[2].w} > ${g.stripW}) — else there is nothing to reveal`);
    assert.ok(g.scrollX > 0, `the strip revealed it: scrollX ${g.scrollX}`);
    assert.ok(g.cols[2].x + g.cols[2].w <= g.scrollX + g.stripW + 1, `…fully: right edge ${g.cols[2].x + g.cols[2].w} within ${g.scrollX + g.stripW}`);
    // the discriminating click: the revealed column's first row, at its SCREEN position —
    // lands only where paint and hit shifted by scrollX together
    await clickRow(2, g.cols[2].rows[0].name);
    g = await probe();
    assert.equal(g.depth, 3, `a click in the revealed column selects there (depth ${g.depth}; scrollX ${g.scrollX})`);
  } finally { await d.close(); }
}

try {
  for (const render of hosts.renders) {
    const d = await openReader(render);
    let g = await readerGeo(d);
    try {
      // ── the DOM renderer's own promise: the halo is CSS-inert, so the browser's own
      // wheel and text selection under it keep working ──
      if (render === "dom") {
        const page = d.page;
        await test("DOM: the halo realizes CSS-inert with no authored pointerEvents (the carved-sink rule)", async () => {
          const r = await page.evaluate(() => {
            const halo = globalThis.__w.halo;   // by name: Window places views in its content pane, not a direct child
            return { attr: halo.pointerEvents, css: getComputedStyle(halo.$surface.element).pointerEvents };
          });
          assert.equal(r.attr, "", "the app must not need the workaround");
          assert.equal(r.css, "none", "the runtime must apply it");
        });
        await test("DOM: native text selection works under the halo", async () => {
          // Drag across an actual RENDERED TEXT RUN, located live, so the test does not
          // depend on what the document happens to say (it renders docs/declare.md,
          // which is edited often).
          const runs = await page.evaluate((top, bottom) => {
            const root = globalThis.__w.body.doc.$surface.element;
            const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            const out = [];
            for (let n = walk.nextNode(); n && out.length < 2; n = walk.nextNode()) {
              if (!n.nodeValue || n.nodeValue.trim().length < 20) continue;
              const r = n.parentElement.getBoundingClientRect();
              if (r.width < 80 || r.height < 6) continue;      // a real line, not an artifact
              if (r.top < top || r.bottom > bottom) continue;  // fully inside the visible band
              out.push({ x: r.left, y: r.top + r.height / 2, w: r.width });
            }
            return out.length === 2 ? out : null;
          }, g.y + 8, g.y + g.h - 8);
          assert.ok(runs, "the reader should render two visible text runs to drag across");
          // across and DOWN, so the selection spans runs rather than part of one line
          await d.drive(["drag", runs[0].x + 2, runs[0].y, runs[1].x + Math.min(runs[1].w - 4, 240), runs[1].y]);
          const n = await page.evaluate(() => String(getSelection()).length);
          await page.evaluate(() => getSelection().removeAllRanges());
          assert.ok(n > 0, "dragging across the reader's text should select");
        });
      }

      // ── the contract, on every renderer ──
      await test(`${render}: wheel scrolling works under the halo`, async () => {
        await d.drive(["scroll", g.x + Math.round(g.w / 2), g.y + 200, 250, 0]);
        await sleep(350);
        await settledOn(d);
        assert.ok((await readerGeo(d)).scrollY > 0, "the reader pane should scroll");
      });

      await test(`${render}: the band resizes from outside (+3) and inside (−2) the frame — the runtime resolves the carved hit`, async () => {
        await d.drive(["drag", g.x + g.w + 3, g.y + 200, g.x + g.w + 63, g.y + 200]);
        await settledOn(d);
        const g2 = await readerGeo(d);
        assert.ok(g2.w > g.w + 40, `outside +3 should grow (${g.w} → ${g2.w})`);
        await d.drive(["drag", g2.x + g2.w - 2, g2.y + 200, g2.x + g2.w - 42, g2.y + 200]);
        await settledOn(d);
        const g3 = await readerGeo(d);
        assert.ok(g3.w < g2.w - 25, `inside −2 should shrink (${g2.w} → ${g3.w})`);
        g = g3;
      });

      await test(`${render}: the ring's interior is hit-transparent (a drag there neither resizes nor moves)`, async () => {
        await d.drive(["drag", g.x + Math.round(g.w / 2), g.y + 200, g.x + Math.round(g.w / 2) + 40, g.y + 200]);
        await settledOn(d);
        const g2 = await readerGeo(d);
        assert.equal(g2.w, g.w, "no resize");
        assert.equal(g2.x, g.x, "no move");
      });

      await test(`${render}: the zoom egg — title-bar drag and edge resize on a 0.55× window`, async () => {
        await zoomOn(d);
        try { await zoomDragResize(d); } finally { await zoomOff(d); }
      });

      // ── the DOM's island element: its client box is the scaled footprint ──
      if (render === "dom") {
        const page = d.page;
        await test("DOM: the calendar island rides its window's scale — box, and honest input coordinates", async () => {
          const icon = await dockIcon(d, "Calendar", "calendar");
          await d.drive(["click", icon.x, icon.y]);
          await page.waitForFunction(() => {
            const box = document.querySelector('[data-declare-slot^="run:"]');
            return box != null && box.__childApp != null;
          }, { timeout: 30000 });
          await settledOn(d);
          await zoomOn(d);
          try {
            const r = await page.evaluate(() => {
              const aw = globalThis.__declare.find("app.wins").childViews.find((c) => c.constructor.name === "AppWindow");
              const box = document.querySelector('[data-declare-slot^="run:"]');
              const rect = box.getBoundingClientRect();
              return { rectW: rect.width, rectCx: rect.left + rect.width / 2, rectCy: rect.top + rect.height / 2, islandW: aw.island.width, scale: aw.scale };
            });
            // the island's DOM box is INSIDE the transformed window element, so the
            // platform carries the whole child app: its client rect is the scaled size
            assert.ok(Math.abs(r.rectW - r.islandW * r.scale) < 2, `the island's client box is the scaled footprint (${r.rectW} vs ${r.islandW} × ${r.scale})`);
            // input INTO the scaled child reaches it in ITS OWN coordinates (the
            // localPoint inversion, dom-backend): honest local x is width/2
            await d.drive(["move", Math.round(r.rectCx), Math.round(r.rectCy)]);
            await sleep(250);
            const p = await page.evaluate(() => {
              const box = document.querySelector('[data-declare-slot^="run:"]');
              return { x: box.__childApp.pointerX, w: box.__childApp.width };
            });
            assert.ok(Math.abs(p.x - p.w / 2) < 5, `the child hears local coordinates through the scale (pointerX ${p.x}, center ${p.w / 2})`);
          } finally { await zoomOff(d); }
        });
      }
    } finally { await d.close(); }

    if (render !== "dom")
      await test(`${render}: the Files browser reveals a freshly opened column — the renderer's own horizontal scroll`, () => filesReveal(render));
  }
} finally {
  await hosts.close();
}

summarize("desktop-input");
