// Rich-text rendering — proves list items, table cells and blockquote lines each
// render as ONE contiguous flowing region (a native <p>), not the old word-per-view
// scatter, and that the Canvas fallback still renders. The parser has its own tests
// (md.test.mjs); this is about how the Markdown COMPONENT lays the blocks out.
import assert from "node:assert";
import puppeteer from "puppeteer-core";
import { existsSync } from "node:fs";
import { buildProduction } from "../tools/declarec.mjs";
import { inlineAppPage } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { settled } from "./settle.mjs";

let pass = 0, fail = 0;
function test(name, fn) {
  return Promise.resolve().then(fn).then(
    () => { pass++; console.log("  ok —", name); },
    (e) => { fail++; console.log("  FAIL —", name, "\n     ", e.message); });
}

const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => existsSync(p));

// A document exercising every text-bearing block: a paragraph, a list, a GFM table
// (with an aligned column), and a blockquote.
const DOC = `App [ width = 480, selectable = true,
    Markdown [ x = 20, y = 20, width = 440, text = """
An intro paragraph of several words.

- alpha beta gamma
- delta epsilon zeta

| Name | Score |
| :-- | --: |
| Ada | 99 |
| Linus | 88 |

> quoted words flow together here
""" ],
    ]`;

// One Chrome for the file, a fresh page per bundle: a page shares nothing with
// the next, and a launch per render cost more than the render.
let chrome = null;
const browser = () => (chrome ??= launchChrome({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] }));

/** Load a built bundle in a fresh page; return once it has rendered, its
 *  fonts have arrived and the text has re-measured, and it is at rest. */
async function mount(b, before = null) {
  const page = await (await browser()).newPage();
  if (before !== null) await before(page);
  // Errors while the page is under test. Closing a page fires pagehide, whose
  // scroll stamp (history.replaceState) an origin-less about:blank refuses —
  // after the case has read its errors; that one is the harness's, not the app's.
  const errs = [];
  let open = true;
  page.on("pageerror", (e) => { if (open) errs.push(e.message); });
  page.once("close", () => { open = false; });
  const close = page.close.bind(page);
  page.close = () => { open = false; return close(); };
  await page.setContent(inlineAppPage(b), { waitUntil: "load" });
  await page.waitForFunction(() => (document.getElementById("host")?.querySelectorAll("*").length ?? 0) > 1, { timeout: 15000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return { page, errs };
}

async function render(mode) {
  const b = await buildProduction(DOC, { render: mode });
  assert.ok(b.ok, "build failed: " + (b.errors || []).map((e) => e.message).join("; "));
  const { page, errs } = await mount(b);
  try {
    const probe = await page.evaluate(() => {
      const texts = (sel) => Array.from(document.querySelectorAll(sel)).map((e) => e.textContent);
      // Every text block: a paragraph, a tight list item's text (`<li>` holds
      // it as a plain block beside its aria-hidden marker), a table cell.
      const ps = texts("p, li > div:not([aria-hidden]), td, th");
      return {
        errCount: 0,
        nodes: document.querySelectorAll("#host *").length,
        paras: ps,
        canvases: document.querySelectorAll("canvas").length,
        // The text-align of the cell holding a specific right-column value.
        scoreAlign: (() => { const p = Array.from(document.querySelectorAll("p, td")).find((e) => e.textContent === "88"); return p ? getComputedStyle(p).textAlign : null; })(),
      };
    });
    return { errs, probe };
  } finally { await page.close(); }
}

if (!CHROME) {
  console.log("  (skipping rich-text render tests — no Chrome found)");
} else {
  const dom = await render("dom");
  await test("DOM: no page errors, content rendered", () => {
    assert.equal(dom.errs.length, 0, dom.errs.slice(0, 2).join(" | "));
    assert.ok(dom.probe.nodes > 5, "host has little content");
  });
  await test("a list item is ONE contiguous block, not word-per-view", () => {
    // The whole item text lives in a single flowing block — never a positioned
    // Text per word.
    assert.ok(dom.probe.paras.some((t) => t === "alpha beta gamma"), "list item text not contiguous: " + JSON.stringify(dom.probe.paras));
    assert.ok(dom.probe.paras.some((t) => t === "delta epsilon zeta"));
  });
  await test("a table cell is one contiguous cell", () => {
    assert.ok(dom.probe.paras.some((t) => t === "Linus"), "cell text not a single <p>");
    assert.ok(dom.probe.paras.some((t) => t === "88"));
  });
  await test("a right-aligned column carries text-align:right", () => {
    // The Score column is `--:` (right). Its "88" cell flows right-aligned.
    assert.equal(dom.probe.scoreAlign, "right", "right column cell not right-aligned");
  });
  await test("a blockquote line is a contiguous <p>", () => {
    assert.ok(dom.probe.paras.some((t) => t === "quoted words flow together here"));
  });

  // A <pre> with colored spans is one preformatted, monospace element with
  // whitespace preserved and per-token color — the syntax-highlight primitive.
  const preDoc = `App [ width = 480, selectable = true,
    HTMLText [ x = 10, y = 10, width = 460,
      textStyles = { { kw: { textColor: 0xC678DD }, ty: { textColor: 0xE5C07B } } },
      html = "<pre><span class='kw'>class</span> <span class='ty'>Board</span> [\\n    n = 42,\\n]</pre>" ] ]`;
  const pre = await (async () => {
    const b = await buildProduction(preDoc, {});
    assert.ok(b.ok, "pre build failed: " + (b.errors || []).map((e) => e.message).join("; "));
    const { page, errs } = await mount(b);
    try {
      return { errs, probe: await page.evaluate(() => {
        const el = document.querySelector("pre");
        if (!el) return { pre: false };
        const spans = Array.from(el.querySelectorAll("span"));
        return { pre: true, ws: getComputedStyle(el).whiteSpace,
          mono: /mono|Menlo|SFMono|Courier/i.test(getComputedStyle(spans[0] || el).fontFamily),
          indent: /\n    /.test(el.textContent), colors: new Set(spans.map((s) => getComputedStyle(s).color)).size };
      }) };
    } finally { await page.close(); }
  })();
  await test("a <pre> renders as one monospace element, whitespace preserved", () => {
    assert.equal(pre.errs.length, 0, pre.errs.slice(0, 2).join(" | "));
    assert.ok(pre.probe.pre, "no <pre> element");
    assert.ok(pre.probe.ws.startsWith("pre"), "not preformatted: " + pre.probe.ws);
    assert.ok(pre.probe.mono, "not monospace");
    assert.ok(pre.probe.indent, "indentation not preserved");
  });
  await test("a <pre> keeps its per-token accent colors", () => {
    assert.ok(pre.probe.colors >= 2, "expected ≥2 span colors, got " + pre.probe.colors);
  });

  // TAG STYLES: each element rich text styles wears the named style `tagStyles`
  // gives it, over its own effect, nesting outside in — in HTML and Markdown alike,
  // a Style instance as good as a palette entry, and a link's underline its style's.
  const tagDoc = `class Aside extends Style [ textColor = #C0392B ]
App [ width = 520, height = 420, aside: Aside [ ],
    textStyles = { { Figure: ({ fontSize: 40, fontWeight: "black" }), Ref: ({ textColor: 0x1A7F37, underline: false }), Mono: ({ fontFamily: "Georgia" }), Big: ({ fontSize: 30 }), Quiet: ({ textColor: 0x888888 }) } },
    tagStyles = { { strong: "Figure", em: "Aside", link: "Ref", code: "Mono", h2: "Big", quote: "Quiet" } },
    HTMLText [ x = 10, y = 10, width = 500,
        html = "<p><b>four</b> <b><i>both</i></b> <i>aside</i> <a href='#x'>ref</a> <code>mono</code></p><h2>Head</h2><blockquote><p>quoted</p></blockquote>" ],
    Markdown [ x = 10, y = 260, width = 500, text = "**seven** and *note*" ] ]`;
  const tags = await (async () => {
    const b = await buildProduction(tagDoc, {});
    assert.ok(b.ok, "tagStyles build failed: " + (b.errors || []).map((e) => e.message).join("; "));
    const { page, errs } = await mount(b);
    try {
      return { errs, probe: await page.evaluate(() => {
        const of = (t) => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
          while ((n = w.nextNode())) if (n.nodeValue.trim() === t) { const c = getComputedStyle(n.parentElement);
            return { size: c.fontSize, weight: c.fontWeight, italic: c.fontStyle, color: c.color, family: c.fontFamily, deco: c.textDecorationLine }; }
          return null; };
        return Object.fromEntries(["four", "both", "aside", "ref", "mono", "Head", "quoted", "seven", "note"].map((t) => [t, of(t)]));
      }) };
    } finally { await page.close(); }
  })();
  await test("tagStyles: each element wears its named style, over its own effect, nested outside in", () => {
    const p = tags.probe;
    assert.equal(tags.errs.length, 0, tags.errs.slice(0, 2).join(" | "));
    assert.deepEqual([p.four.size, p.four.weight], ["40px", "900"]);
    assert.deepEqual([p.both.size, p.both.weight, p.both.italic, p.both.color], ["40px", "900", "italic", "rgb(192, 57, 43)"]);
    assert.deepEqual([p.aside.italic, p.aside.color], ["italic", "rgb(192, 57, 43)"]);
    assert.deepEqual([p.ref.color, p.ref.deco], ["rgb(26, 127, 55)", "none"]);
    assert.match(p.mono.family, /Georgia/);
    assert.equal(p.Head.size, "30px");
    assert.equal(p.quoted.color, "rgb(136, 136, 136)");
    assert.deepEqual([p.seven.size, p.note.italic, p.note.color], ["40px", "italic", "rgb(192, 57, 43)"]);
  });
  await test("tagStyles: a name no palette or style defines is refused at its line", async () => {
    const b = await buildProduction(`App [ width = 300, height = 100,
    textStyles = { { Figure: ({ fontSize: 40 }) } },
    tagStyles = { { strong: "figure" } },
    HTMLText [ html = "<b>4</b>" ] ]`, {});
    assert.ok(!b.ok, "expected a refusal");
    assert.match((b.errors || []).map((e) => e.message).join("\n"), /tagStyles\.strong names 'figure'[^\n]*did you mean 'Figure'/);
  });

  // A HIDDEN FLOW STILL HAS A HEIGHT. A Markdown inside a hidden pane is a
  // whole view, so its height is its content's — measured offscreen while it
  // has no box, never the 0 a display:none subtree reads. Two panes: one hidden
  // from the start, one shown and then hidden; both must match a visible twin.
  const hiddenDoc = `App [ width = 480, height = 600, later: boolean = true,
    onReady() { afterDelay(150, () => { app.later = false }) },
    twin: Markdown [ x = 0, y = 0, width = 300, text = "# Title\\n\\nSome paragraph text that wraps onto more than one line at this width." ],
    never: View [ y = 200, width = 400, height = 150, visible = false,
      md: Markdown [ width = 300, text = "# Title\\n\\nSome paragraph text that wraps onto more than one line at this width." ] ],
    once: View [ y = 350, width = 400, height = 150, visible = { app.later },
      md: Markdown [ width = 300, text = "# Title\\n\\nSome paragraph text that wraps onto more than one line at this width." ] ],
    out: Text [ y = 560, text = { "twin=" + app.twin.height + " never=" + app.never.md.height + " once=" + app.once.md.height + " later=" + app.later } ]
    ]`;
  const hid = await (async () => {
    const b = await buildProduction(hiddenDoc, {});
    assert.ok(b.ok, "hidden build failed: " + (b.errors || []).map((e) => e.message).join("; "));
    const { page } = await mount(b);
    try {
      // the program's own afterDelay(150) hides the second pane: wait for it
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#host *")).some((e) => /later=false/.test(e.textContent ?? "")), { timeout: 15000 });
      await settled(page);
      return await page.evaluate(() => Array.from(document.querySelectorAll("#host *")).map((e) => e.textContent).find((t) => /^twin=/.test(t ?? "")) ?? "");
    } finally { await page.close(); }
  })();
  await test("a hidden Markdown measures its content, hidden from the start or hidden later", () => {
    const m = /twin=(\d+) never=(\d+) once=(\d+) later=(\w+)/.exec(hid);
    assert.ok(m, "readout: " + hid);
    assert.equal(m[4], "false", "the second pane was hidden");
    assert.ok(Number(m[1]) > 40, "the twin has a height: " + hid);
    assert.equal(m[2], m[1], "hidden from the start: " + hid);
    assert.equal(m[3], m[1], "hidden after showing: " + hid);
  });

  // The four prevailing typography tokens' FIRST integration coverage
  // (compositing.md Part III — the coverage sweep found them absolute
  // zeros): a container provides headingColor/headingWeight/codeColor/
  // codeFamily, and the rendered prose beneath must wear all four.
  const tokensDoc = `App [ width = 480, selectable = true,
    box: View [ x = 0, y = 0, width = 480, height = 400,
      headingColor = #AA2233, headingWeight = black,
      codeColor = #2266AA, codeFamily = "Courier New",
      Markdown [ x = 20, y = 20, width = 440, text = """
# Styled Title

Body with \`inline code\` here.
""" ],
      ],
    ]`;
  const tok = await (async () => {
    const b = await buildProduction(tokensDoc, {});
    assert.ok(b.ok, "tokens build failed: " + (b.errors || []).map((e) => e.message).join("; "));
    const { page, errs } = await mount(b);
    try {
      return { errs, probe: await page.evaluate(() => {
        const leaf = (needle) => Array.from(document.querySelectorAll("#host *"))
          .filter((e) => e.childElementCount === 0 && e.textContent.trim() === needle).pop();
        const h = leaf("Styled Title");
        const c = leaf("inline code");
        if (!h || !c) return { found: false };
        const hs = getComputedStyle(h), cs = getComputedStyle(c);
        return { found: true, hColor: hs.color, hWeight: hs.fontWeight,
          cColor: cs.color, cFamily: cs.fontFamily };
      }) };
    } finally { await page.close(); }
  })();
  await test("the prevailing typography tokens render: headingColor + headingWeight", () => {
    assert.equal(tok.errs.length, 0, tok.errs.slice(0, 2).join(" | "));
    assert.ok(tok.probe.found, "heading/code leaves not found");
    assert.equal(tok.probe.hColor, "rgb(170, 34, 51)", "headingColor not worn: " + tok.probe.hColor);
    assert.equal(tok.probe.hWeight, "900", "headingWeight=black not worn: " + tok.probe.hWeight);
  });
  await test("the prevailing typography tokens render: codeColor + codeFamily", () => {
    assert.equal(tok.probe.cColor, "rgb(34, 102, 170)", "codeColor not worn: " + tok.probe.cColor);
    assert.ok(/Courier New/i.test(tok.probe.cFamily), "codeFamily not worn: " + tok.probe.cFamily);
  });

  // The palette comes from the theme and textColor: with nothing said the ink is
  // the theme's `text`, links its `linkColor` (its `accent` where it names none); a
  // textColor (set or provided) is the ink, and links keep the theme's colour.
  const palDoc = `App [ width = 480, night: SanFrancisco [ appearance = "dark" ],
    box: View [ x = 0, y = 0, width = 480, height = 400, theme = { app.night },
      a: HTMLText [ x = 20, y = 20, width = 440, html = "<h2>Themed</h2><p>see <a href='#x'>alink</a></p>" ],
      b: View [ x = 0, y = 200, width = 480, height = 200, textColor = #AA2233,
        HTMLText [ x = 20, y = 0, width = 440, html = "<p>inked <a href='#y'>blink</a></p>" ],
        ],
      ],
    ]`;
  const pal = await (async () => {
    const b = await buildProduction(palDoc, {});
    assert.ok(b.ok, "palette build failed: " + (b.errors || []).map((e) => e.message).join("; "));
    const { page, errs } = await mount(b);
    try {
      return { errs, probe: await page.evaluate(() => {
        const leaf = (needle) => Array.from(document.querySelectorAll("#host *"))
          .filter((e) => e.childElementCount === 0 && e.textContent.trim() === needle).pop();
        const color = (needle) => { const e = leaf(needle); return e ? getComputedStyle(e).color : null; };
        return { heading: color("Themed"), alink: color("alink"), inked: color("inked"), blink: color("blink") };
      }) };
    } finally { await page.close(); }
  })();
  await test("rich text inks from the theme's text and links from its linkColor", () => {
    assert.equal(pal.errs.length, 0, pal.errs.slice(0, 2).join(" | "));
    assert.equal(pal.probe.heading, "rgb(231, 238, 242)", "heading not the theme's text: " + pal.probe.heading);
    assert.equal(pal.probe.alink, "rgb(76, 141, 255)", "link not the theme's linkColor: " + pal.probe.alink);
  });
  await test("a provided textColor is the rich text's ink; links keep the theme's colour", () => {
    assert.equal(pal.probe.inked, "rgb(170, 34, 51)", "body not the provided textColor: " + pal.probe.inked);
    assert.equal(pal.probe.blink, "rgb(76, 141, 255)", "link lost the theme's colour: " + pal.probe.blink);
  });

  const canvas = await render("canvas");
  await test("Canvas fallback renders the same doc without error", () => {
    assert.equal(canvas.errs.length, 0, canvas.errs.slice(0, 2).join(" | "));
    assert.ok(canvas.probe.canvases > 0, "no canvas mounted");
  });

  // VARIABLE INLINE SIZE + BASELINE (the multi-style arc): a `textStyles` entry
  // makes one span 40px over 16px body — the line box GROWS to fit it and the big
  // run sits ON the shared baseline (not top-aligned). Large-margin, non-fragile:
  // colour the big run blue and the body black (both words descenderless so their
  // ink-bottom IS the baseline), read the canvas pixels, and assert (a) the blue
  // run is much taller than the body — the size varied — and (b) the two ink
  // BOTTOMS coincide — one baseline. Under a top-aligning layout the big run's
  // bottom would sit ~24px BELOW the body's; baseline alignment brings them level.
  const varDoc = `App [ width = 520, selectable = true,
    box: View [ x = 0, y = 0, width = 520, height = 160,
      HTMLText [ x = 20, y = 20, width = 480,
        textStyles = { { lead: { fontSize: 40, textColor: 0x0000FF } } },
        html = "Base <span class='lead'>HEADLINE</span> tail" ],
      ], ]`;
  const vb = await (async () => {
    const b = await buildProduction(varDoc, { render: "canvas" });
    assert.ok(b.ok, "var build failed: " + (b.errors || []).map((e) => e.message).join("; "));
    // The probe reads near-black body ink: the default theme's `text`. The
    // scheme is pinned so nothing the machine's appearance decides reaches it.
    const { page, errs } = await mount(b, (pg) => pg.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]));
    try {
      return { errs, probe: await page.evaluate(() => {
        const cv = document.querySelector("canvas"); if (!cv) return { ok: false };
        const cx = cv.getContext("2d"); const { width: W, height: H } = cv;
        const d = cx.getImageData(0, 0, W, H).data;
        let blkT = -1, blkB = -1, bluT = -1, bluB = -1;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
          if (a < 40) continue;
          if (b > 160 && r < 90 && g < 90) { if (bluT < 0) bluT = y; bluB = y; }
          else if (r < 90 && g < 90 && b < 90) { if (blkT < 0) blkT = y; blkB = y; }
        }
        return { ok: true, blkT, blkB, bluT, bluB };
      }) };
    } finally { await page.close(); }
  })();
  await test("a textStyles fontSize grows the line and stays on the baseline (canvas)", () => {
    assert.equal(vb.errs.length, 0, vb.errs.slice(0, 2).join(" | "));
    assert.ok(vb.probe.ok, "no canvas");
    assert.ok(vb.probe.blkT >= 0 && vb.probe.bluT >= 0, "did not find body(black) + lead(blue) ink: " + JSON.stringify(vb.probe));
    const bodyH = vb.probe.blkB - vb.probe.blkT, leadH = vb.probe.bluB - vb.probe.bluT;
    assert.ok(leadH > bodyH + 8, `the 40px run is not taller than the body — size did not vary: bodyH=${bodyH} leadH=${leadH}`);
    assert.ok(Math.abs(vb.probe.bluB - vb.probe.blkB) <= 2,
      `body and lead are not on one baseline: blackBottom=${vb.probe.blkB} blueBottom=${vb.probe.bluB}`);
  });

  // OpenType features on Apple's system face. Its family is hidden, so the
  // derived face reaches it by its instances' full names (font-derive.ts); a
  // tabular run must come out wider than a proportional one, measured (canvas)
  // and painted (DOM) alike. macOS only: elsewhere there is no system SF.
  if (process.platform === "darwin") {
    const featDoc = `App [ width = 400, height = 120,
    fontFamily = { ["-apple-system", "BlinkMacSystemFont", "Helvetica Neue", "sans-serif"] },
    a: Text [ x = 10, y = 10, fontSize = 18, numeralWidth = tabular, text = "1111 0000" ],
    b: Text [ x = 10, y = 50, fontSize = 18, numeralWidth = proportional, text = "1111 0000" ] ]`;
    for (const render of ["dom", "canvas"]) {
      const b = await buildProduction(featDoc, render === "canvas" ? { render: "canvas" } : {});
      assert.ok(b.ok, "feature build failed: " + (b.errors || []).map((e) => e.message).join("; "));
      let probe;
      const { page } = await mount(b);
      try {
        probe = await page.evaluate(() => {
          const app = window.__app;
          const dom = [...document.querySelectorAll("#host *")].filter((e) => e.childElementCount === 0 && e.textContent === "1111 0000").map((e) => e.getBoundingClientRect().width);
          return { a: app.a.width, b: app.b.width, dom };
        });
      } finally { await page.close(); }
      await test(`tabular figures on the Apple system face widen the run (${render})`, () => {
        assert.ok(probe.a > probe.b + 4, `tabular ${probe.a} is not wider than proportional ${probe.b}`);
        if (render === "dom") assert.ok(probe.dom.length === 2 && probe.dom[0] > probe.dom[1] + 4, "painted widths: " + JSON.stringify(probe.dom));
      });
    }
  }

  // A size that settles after the first build — here, a `{ }` on a flag set a
  // moment after boot, as a size on the window's width settles — must re-flow.
  // The render key once left fontSize out, so the text kept its first size
  // (a 72px heading laid out at 42px, 2026-10-31).
  const sizeDoc = `App [ width = 600, height = 300, big: boolean = false,
    onInit() { afterDelay(30, () => { app.big = true }) },
    t: HTMLText [ width = 500, fontSize = { app.big ? 72 : 20 }, html = "Hello" ] ]`;
  for (const render of ["dom", "canvas"]) {
    const b = await buildProduction(sizeDoc, render === "canvas" ? { render: "canvas" } : {});
    assert.ok(b.ok, "size build failed: " + (b.errors || []).map((e) => e.message).join("; "));
    let height;
    const { page } = await mount(b);
    try {
      await page.waitForFunction(() => window.__app.big === true);
      await new Promise((r) => setTimeout(r, 100));
      height = await page.evaluate(() => window.__app.t.height);
    } finally { await page.close(); }
    await test(`a rich text re-flows when its fontSize changes after the first build (${render})`, () => {
      assert.ok(height >= 70, `height ${height} — still laid out at the first size`);
    });
  }
}

if (chrome !== null) await (await chrome).close();
console.log(`\nrichtext: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
