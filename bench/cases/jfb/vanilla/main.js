// Hand-written keyed DOM, the benchmark's lower bound (simplified vanillajs-keyed).
import { buildData } from "../../../shared/data.js";
const main = document.getElementById("main");
main.innerHTML = `<div class="bar">${["Create 1,000 rows", "Create 10,000 rows", "Append 1,000 rows", "Update every 10th row", "Clear", "Swap Rows"]
  .map((l, i) => `<button data-a="${i}">${l}</button>`).join("")}</div><div id="tbody"></div>`;
const tbody = document.getElementById("tbody");
const tpl = document.createElement("div");
tpl.innerHTML = `<div class="row"><span class="id"></span><span class="label"></span><span class="remove">×</span></div>`;
const rowTpl = tpl.firstChild;
let data = [], rows = [], selRow = null;
const make = (d) => { const r = rowTpl.cloneNode(true); r.firstChild.textContent = d.id; r.childNodes[1].textContent = d.label; r._id = d.id; return r; };
function append(n) { const nd = buildData(n); const f = document.createDocumentFragment(); for (const d of nd) { const r = make(d); rows.push(r); f.appendChild(r); } data = data.concat(nd); tbody.appendChild(f); }
function clear() { tbody.textContent = ""; data = []; rows = []; selRow = null; }
const actions = [() => { clear(); append(1000); }, () => { clear(); append(10000); }, () => append(1000),
  () => { for (let i = 0; i < data.length; i += 10) { data[i].label += " !!!"; rows[i].childNodes[1].textContent = data[i].label; } },
  clear,
  () => { if (data.length > 998) { const a = rows[1], b = rows[998], an = a.nextSibling, bn = b.nextSibling;
      tbody.insertBefore(a, bn); tbody.insertBefore(b, an); [rows[1], rows[998]] = [b, a]; [data[1], data[998]] = [data[998], data[1]]; } }];
main.querySelector(".bar").addEventListener("click", (e) => { const a = e.target.dataset.a; if (a !== undefined) actions[+a](); });
tbody.addEventListener("click", (e) => {
  const row = e.target.closest(".row"); if (!row) return;
  if (e.target.classList.contains("label")) { if (selRow) selRow.className = "row"; row.className = "row danger"; selRow = row; }
  else if (e.target.classList.contains("remove")) { const i = rows.indexOf(row); rows.splice(i, 1); data.splice(i, 1); row.remove(); if (selRow === row) selRow = null; }
});
