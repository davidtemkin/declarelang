import { memo, useState, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { tree } from "../../../shared/tree.js";
const setOpen = (nodes, id, open) => nodes.map((n) => n.id === id ? { ...n, open: open ?? !n.open } : n.children ? { ...n, children: setOpen(n.children, id, open) } : n);
const setAll = (nodes, open) => nodes.map((n) => n.children ? { ...n, open, children: setAll(n.children, open) } : n);
const Node = memo(({ n, depth, toggle }) => <>
  <div className="n" style={{ paddingLeft: 8 + depth * 18 }} onClick={n.children ? () => toggle(n.id) : undefined}>{n.children ? (n.open ? "▾ " : "▸ ") : ""}{n.name}</div>
  {n.children && n.open && n.children.map((c) => <Node key={c.id} n={c} depth={depth + 1} toggle={toggle} />)}
</>);
function Main() {
  const [t, setT] = useState(tree);
  const toggle = useCallback((id) => setT((o) => setOpen(o, id)), []);
  return <><div className="bar"><button onClick={() => setT((o) => setAll(o, true))}>Expand all</button><button onClick={() => setT((o) => setAll(o, false))}>Collapse all</button></div>
    {t.map((n) => <Node key={n.id} n={n} depth={0} toggle={toggle} />)}</>;
}
createRoot(document.getElementById("main")).render(<Main />);
