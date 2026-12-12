import { memo, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { initial, changes, tone } from "../../../shared/live.js";
const Row = memo(({ row }) => <div className="r"><span style={{ width: 40 }}>{row.id}</span>{row.c.map((v, k) => <span key={k} className={tone(v)}>{v}</span>)}</div>);
function Main() {
  const [rows, setRows] = useState(initial), [running, setRunning] = useState(false);
  useEffect(() => {
    if (!running) return;
    let raf = 0;
    const step = () => {
      setRows((old) => { const next = old.slice(); const touched = new Set();
        for (const [r, k, v] of changes()) { if (!touched.has(r)) { next[r] = { id: next[r].id, c: next[r].c.slice() }; touched.add(r); } next[r].c[k] = v; }
        return next; });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [running]);
  return <><div className="bar"><button onClick={() => setRunning(true)}>Start</button><button onClick={() => setRunning(false)}>Stop</button></div>
    <div className="grid">{rows.map((row) => <Row key={row.id} row={row} />)}</div></>;
}
createRoot(document.getElementById("main")).render(<Main />);
