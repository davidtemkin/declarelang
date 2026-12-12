// jfblite on a runtime (core or declare): rows, places, texts, selection, update — the check behind the timings.
import { serve, chrome, quiet, clickText } from "./lib.mjs";
const fw = process.argv[2] ?? "core";
const { server, base } = await serve(); const b = await chrome(); const errs = [];
try { const p = await b.newPage(); p.on("pageerror", (e) => errs.push(String(e))); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  await p.goto(`${base}/${process.env.CASE ?? "jfblite"}/${fw}/`, { waitUntil: "load" }); await quiet(p, 500);
  const state = (what) => p.evaluate((what) => {
    const labels = [...document.querySelectorAll("body *")].filter((e) => e.childElementCount === 0 && /^[a-z]+ [a-z]+ [a-z]+( !!!)*$/.test(e.textContent));
    const rows = labels.map((l) => { let r = l; while (r.parentElement && r.parentElement.childElementCount < 100) r = r.parentElement; return r; });
    const top = (r) => r.getBoundingClientRect().top;
    let mis = 0; rows.forEach((r, i) => { if (i > 0 && Math.abs(top(r) - top(rows[i - 1]) - 32) > 0.5) mis++; });
    const hl = rows.filter((r) => { const c = getComputedStyle(r).backgroundColor; return c !== "rgba(0, 0, 0, 0)" && c !== "rgb(0, 0, 0)" && c !== "transparent"; }).length;
    const id0 = rows[0]?.querySelector("span")?.textContent ?? rows[0]?.firstElementChild?.textContent;
    const order = rows.slice().sort((a, b) => top(a) - top(b)).map((r) => [...r.children].map((c) => c.textContent).join("|"));
    return `${what}: [1] ${order[1] ?? "-"} [998] ${order[998] ?? "-"} [last] ${order[order.length - 1] ?? "-"} · rows ${rows.length} · misplaced ${mis} · highlighted ${hl} · first "${labels[0]?.textContent ?? ""}" · x of label ${labels[0] ? Math.round(labels[0].getBoundingClientRect().left) : "-"} · elements ${document.querySelectorAll("*").length}`;
  }, what);
  const step = async (re, what, n = 0) => { await clickText(p, re, n); await quiet(p, 400); console.log(await state(what)); };
  await step(/^Create 1,000 rows$/, "create");
  await step(/^Update every 10th row$/, "update 10th");
  await step(/^[a-z]+ [a-z]+ [a-z]+( !!!)*$/, "select row 2", 1);
  await step(/^Swap Rows$/, "swap");
  await step(/^×$/, "remove 3rd", 2);
  await step(/^Append 1,000 rows$/, "append");
  await step(/^Clear$/, "clear");
  await step(/^Create 1,000 rows$/, "create again");
} finally { await b.close(); server.close(); }
console.log("errors:", errs.slice(0, 5));
