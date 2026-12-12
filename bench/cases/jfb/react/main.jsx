import { memo, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { buildData } from "../../../shared/data.js";
function reducer(s, a) {
  switch (a.type) {
    case "RUN": return { data: buildData(1000), selected: 0 };
    case "RUN_LOTS": return { data: buildData(10000), selected: 0 };
    case "ADD": return { data: s.data.concat(buildData(1000)), selected: s.selected };
    case "UPDATE": { const d = s.data.slice(); for (let i = 0; i < d.length; i += 10) { const r = d[i]; d[i] = { id: r.id, label: r.label + " !!!" }; } return { data: d, selected: s.selected }; }
    case "CLEAR": return { data: [], selected: 0 };
    case "SWAP_ROWS": { if (s.data.length <= 998) return s; const d = s.data.slice(); const t = d[1]; d[1] = d[998]; d[998] = t; return { data: d, selected: s.selected }; }
    case "REMOVE": return { data: s.data.filter((r) => r.id !== a.id), selected: s.selected };
    case "SELECT": return { data: s.data, selected: a.id };
  }
  return s;
}
const Row = memo(({ item, selected, dispatch }) => (
  <div className={selected ? "row danger" : "row"}>
    <span className="id">{item.id}</span>
    <span className="label" onClick={() => dispatch({ type: "SELECT", id: item.id })}>{item.label}</span>
    <span className="remove" onClick={() => dispatch({ type: "REMOVE", id: item.id })}>×</span>
  </div>
), (p, n) => p.item === n.item && p.selected === n.selected);
function Main() {
  const [{ data, selected }, dispatch] = useReducer(reducer, { data: [], selected: 0 });
  return <>
    <div className="bar">
      <button onClick={() => dispatch({ type: "RUN" })}>Create 1,000 rows</button>
      <button onClick={() => dispatch({ type: "RUN_LOTS" })}>Create 10,000 rows</button>
      <button onClick={() => dispatch({ type: "ADD" })}>Append 1,000 rows</button>
      <button onClick={() => dispatch({ type: "UPDATE" })}>Update every 10th row</button>
      <button onClick={() => dispatch({ type: "CLEAR" })}>Clear</button>
      <button onClick={() => dispatch({ type: "SWAP_ROWS" })}>Swap Rows</button>
    </div>
    <div>{data.map((item) => <Row key={item.id} item={item} selected={selected === item.id} dispatch={dispatch} />)}</div>
  </>;
}
createRoot(document.getElementById("main")).render(<Main />);
