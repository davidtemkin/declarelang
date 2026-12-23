// renderer-boxes — the DOM renderer keeps each element's box as the numbers it last wrote, and writes a
// side only when it differs (engine/dom-renderer.ts setSide). So what an element holds is what its view
// was last given: through a recipe's clones, moves and sizes, a transform put on and taken off, a view
// promoted to a surface, and a handle dropped and given to another view.
import assert from "node:assert/strict";
import * as esbuild from "esbuild";
import { test, summarize } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const js = (await esbuild.build({ entryPoints: ["runtime/dist/engine/dom-renderer.js"], bundle: true, format: "iife", globalName: "Lab", write: false })).outputFiles[0].text;
const browser = await launchChrome({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setContent("<!doctype html><body style='margin:0'><div id=host style='position:relative'></div>");
await page.addScriptTag({ content: js + ";window.Lab = Lab;" });

await test("an element's box is what its view was last given, over 300 random histories", async () => {
  const bad = await page.evaluate(() => {
    const R = Lab.domRenderer(), given = new Map(), bad = [];
    R.rewrite = (h) => { const g = given.get(h); if (g) { R.setX(h, g[0]); R.setY(h, g[1]); R.setWidth(h, g[2]); R.setHeight(h, g[3]); } };
    const SET = ["setX", "setY", "setWidth", "setHeight"], SIDE = ["left", "top", "width", "height"];
    for (let run = 1; run <= 300 && bad.length < 5; run++) {
      let s = run * 991; const ri = (n) => ((s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n, pick = (a) => a[ri(a.length)];
      // (a size is never negative: the browser takes none)
      const num = (k) => pick([0, 0, 10, 10, 20, k < 2 ? -5 : 5, 3.73828125, 0.1 + 0.2, 1000.5, 5]);
      const root = 9000 + run, live = new Set(), log = [];
      R.make(root); SET.forEach((m) => R[m](root, 0)); given.set(root, [0, 0, 0, 0]); R.attachRoot(document.getElementById("host"), root);
      const keys = [{}, {}].map((key) => ({ key, box: [0, 1, 2, 3].map(num) }));   // two templates, each with its usual box
      for (let i = 0; i < 60; i++) {
        const h = 1 + ri(6), o = ri(12);
        if (!live.has(h)) {
          const t = pick(keys), box = t.box.map((v, k) => ri(4) === 0 ? num(k) : v);
          given.set(h, box); log.push(`make ${h}`);
          const cloned = R.makeFrom(h, t.key); if (!cloned && !R.has(h)) R.make(h);
          SET.forEach((m, k) => R[m](h, box[k])); if (!cloned) R.keepRecipe(h, t.key);
          R.insert(root, h, null); live.add(h);
        } else if (o < 8) { const k = o % 4, v = num(k); given.get(h)[k] = v; log.push(`${SET[k]} ${h} ${v}`); R[SET[k]](h, v); }
        else if (o === 8) { const m = pick([[1, 0, 0, 1, 0, 0], [2, 0, 0, 2, 0, 0]]); log.push(`transform ${h} ${m[0]}`); R.setTransform(h, m, 5, 5); }
        else if (o === 9) { log.push(`promote ${h}`); R.setImage(h, null); }
        else { log.push(`drop ${h}`); R.drop(h); given.delete(h); live.delete(h); }
        for (const v of live) SIDE.forEach((side, k) => {
          const has = parseFloat(R.elementOf(v).style[side]) || 0;
          if (Math.abs(has - given.get(v)[k]) > 1e-3) bad.push(`run ${run}: view ${v} ${side} holds ${has}, given ${given.get(v)[k]} — ${log.slice(-6).join("; ")}`);
        });
        if (bad.length > 0) break;
      }
      for (const h of [...live, root]) { R.drop(h); given.delete(h); }
    }
    return bad;
  });
  assert.deepEqual(bad, []);
});

await test("a place that is no number is 0, whatever its template's first view held", async () => {
  const places = await page.evaluate(() => {
    const R = Lab.domRenderer(), key = {}, out = [];
    R.make(9999); R.attachRoot(document.getElementById("host"), 9999);
    [[60, 100], [NaN, NaN], [70, 80]].forEach(([x, y], i) => { const h = i + 1, c = R.makeFrom(h, key); if (!c) R.make(h); R.setX(h, x); R.setY(h, y); R.setWidth(h, 10); R.setHeight(h, 10); if (!c) R.keepRecipe(h, key); R.insert(9999, h, null); const s = R.elementOf(h).style; out.push([parseFloat(s.left), parseFloat(s.top)]); });
    return out;
  });
  assert.deepEqual(places, [[60, 100], [0, 0], [70, 80]]);
});

await browser.close();
summarize("renderer-boxes");
