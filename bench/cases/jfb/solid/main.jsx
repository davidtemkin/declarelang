import { createSignal, createSelector, batch, For } from "solid-js";
import { render } from "solid-js/web";
import { buildData } from "../../../shared/data.js";
const wrap = (rows) => rows.map((r) => { const [label, setLabel] = createSignal(r.label); return { id: r.id, label, setLabel }; });
function Main() {
  const [data, setData] = createSignal([]), [selected, setSelected] = createSignal(0);
  const isSelected = createSelector(selected);
  const run = () => batch(() => { setData(wrap(buildData(1000))); setSelected(0); });
  const runLots = () => batch(() => { setData(wrap(buildData(10000))); setSelected(0); });
  const add = () => setData((d) => [...d, ...wrap(buildData(1000))]);
  const update = () => batch(() => { const d = data(); for (let i = 0; i < d.length; i += 10) d[i].setLabel((l) => l + " !!!"); });
  const clear = () => batch(() => { setData([]); setSelected(0); });
  const swapRows = () => { const d = data().slice(); if (d.length > 998) { const t = d[1]; d[1] = d[998]; d[998] = t; setData(d); } };
  const remove = (id) => setData((d) => d.filter((r) => r.id !== id));
  return <>
    <div class="bar">
      <button onClick={run}>Create 1,000 rows</button>
      <button onClick={runLots}>Create 10,000 rows</button>
      <button onClick={add}>Append 1,000 rows</button>
      <button onClick={update}>Update every 10th row</button>
      <button onClick={clear}>Clear</button>
      <button onClick={swapRows}>Swap Rows</button>
    </div>
    <div><For each={data()}>{(row) =>
      <div class={isSelected(row.id) ? "row danger" : "row"}>
        <span class="id">{row.id}</span>
        <span class="label" onClick={() => setSelected(row.id)}>{row.label()}</span>
        <span class="remove" onClick={() => remove(row.id)}>×</span>
      </div>}</For></div>
  </>;
}
render(Main, document.getElementById("main"));
