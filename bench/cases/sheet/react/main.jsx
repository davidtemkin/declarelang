import { memo, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { inputs, compute } from "../../../shared/sheet.js";
const Row = memo(({ row }) => <div className="sr">{row.map((v, c) => <span key={c}>{v}</span>)}</div>, (a, b) => a.row.every((v, i) => v === b.row[i]));
function Main() {
  const [inp, setInp] = useState(inputs);
  const g = useMemo(() => compute(inp), [inp]);
  return <><div className="bar"><button onClick={() => setInp((o) => ({ ...o, top: [(o.top[0] + 1) % 1000, ...o.top.slice(1)] }))}>Bump</button></div>
    {g.map((row, r) => <Row key={r} row={row} />)}</>;
}
createRoot(document.getElementById("main")).render(<Main />);
