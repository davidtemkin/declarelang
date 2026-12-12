// jfb with stamps: every row's id, label and place after each operation, and the
// stamp counters — the correctness check behind the timings.
import { serve, chrome, quiet, clickText } from "./lib.mjs";
const { server, base } = await serve(); const b = await chrome(); const errs = [];
try { const p = await b.newPage(); p.on("pageerror", (e) => errs.push(String(e)));
  await p.goto(`${base}/jfb/declare/`, { waitUntil: "load" }); await quiet(p, 400);
  const state = (what) => p.evaluate((what) => {
    const labels = [...document.querySelectorAll("body *")].filter((e) => e.childElementCount === 0 && /^[a-z]+ [a-z]+ [a-z]+( !!!)*$/.test(e.textContent));
    const rows = labels.map((l) => { let r = l; while (r.parentElement && r.parentElement.childElementCount < 100) r = r.parentElement; return r; });
    let badTop = 0; rows.forEach((r, i) => { if (parseFloat(r.style.top) !== i * 32) badTop++; });
    let badId = 0; rows.forEach((r, i) => { if (i > 0 && Number(r.firstElementChild.textContent) <= Number(rows[i - 1].firstElementChild.textContent)) badId++; });
    const sel = rows.filter((r) => r.style.background || r.style.backgroundColor).length;
    const s = globalThis.__declareStamps;
    return `${what}: rows ${rows.length} · misplaced ${badTop} · out of order ${badId} · highlighted ${sel} · ids ${rows.slice(0, 4).map((r) => r.firstElementChild.textContent).join(",")} · stamps ${s.stamps} plans ${s.plans} faults ${s.faults}`;
  }, what);
  const step = async (label, what, n = 0) => { await clickText(p, label instanceof RegExp ? label : new RegExp(`^${label}$`), n); await quiet(p, 400); console.log(await state(what)); };
  await step("Create 1,000 rows", "create (cold: built)");
  await step("Clear", "clear");
  await step("Create 1,000 rows", "create again (stamped)");
  await step("Update every 10th row", "update 10th");
  await step(/^[a-z]+ [a-z]+ [a-z]+( !!!)*$/, "select row 2", 1);
  await step(/^×$/, "remove row 4", 3);
  await step("Swap Rows", "swap");
  await step("Append 1,000 rows", "append");
  await step("Create 1,000 rows", "replace");
} finally { await b.close(); server.close(); }
console.log("errors:", errs.slice(0, 5));
