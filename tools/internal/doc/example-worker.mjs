// example-worker.mjs — one doc example, compiled once: does it compile, how tall does it settle,
// does it paint anything (extract.mjs asks; pool.mjs runs these).
import { compileProgram } from "../../../compiler/dist/declarec.js";
import { settleHeadless } from "../../../compiler/dist/headless.js";
import { serve } from "../pool.mjs";

serve(async ({ src, floor }) => {
  let out;
  try { out = await compileProgram(src, {}); } catch (e) { return { ok: false, why: e.message, stageH: floor, blank: false }; }
  const ok = !out.errors?.length;
  if (out.program === null) return { ok, why: out.errors?.[0]?.message ?? null, stageH: floor, blank: false };
  return { ok, why: out.errors?.[0]?.message ?? null, stageH: stageOf(out.program, floor), blank: isBlank(out.program) };
});

// The island stage must FIT the settled app: an App fills its HOST, not its content,
// so in a fixed frame a taller program scrolls inside its box with the root's fill
// ending mid-content (the tutorial's Signals bug). Run each island headless at a
// representative island width and read the settled content extent — the docs app
// sizes each stage from this. Floor 200 (small demos keep the house frame), cap 560
// (a runaway demo scrolls rather than swallowing the page), +24 breathing room.
function stageOf(program, floor) {
  try {
    const app = settleHeadless(program, { env: { hostWidth: 640, hostHeight: floor } });
    // A fixed-size app's DECLARED height wins over its settled content extent —
    // a State/Spring may grow content into that declared box on interaction
    // (contentHeight alone under-measured a states demo by 40px).
    const h = Math.ceil(Math.max(app.contentHeight, app.height || 0));
    app.discard();
    return Math.max(floor, Math.min(h + 24, 560));
  } catch { return floor; }
}

/** Does it settle to nothing visible (no fill, no text, no image, no drawing anywhere)? */
function isBlank(program) {
  try {
    const app = settleHeadless(program, { env: { hostWidth: 640, hostHeight: 240 } });
    let seen = 0;
    const walk = (v) => {
      if (v !== app && v.visible !== false && ((v.fill != null && v.width > 0 && v.height > 0) || (typeof v.text === "string" && v.text !== "") || v.source || typeof v.draw === "function")) seen++;
      for (const c of v.children ?? []) walk(c);
    };
    walk(app);
    app.discard();
    return seen === 0;
  } catch { return false; }   // an example that needs a browser to settle is not judged here
}
