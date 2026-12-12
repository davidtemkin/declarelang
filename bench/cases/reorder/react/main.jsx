import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { motion } from "motion/react";
import { reorderRows, byAmount, DURATION } from "../../../shared/motion.js";
const T = { duration: DURATION / 1000, ease: "easeInOut" };
// Not memo: motion snapshots a layout component when it renders, so a memoized row that
// only moves would jump instead of gliding.
const Row = ({ p }) => <motion.div layout transition={T} className="ro">
  <span className="n">{p.name}</span><span className="e">{p.email}</span><span className="a">{p.amount.toFixed(2)}</span></motion.div>;
function Main() {
  const [rows] = useState(reorderRows), [sorted, setSorted] = useState(false);
  const shown = useMemo(() => (sorted ? byAmount(rows) : rows), [rows, sorted]);
  return <>
    <div className="bar"><button onClick={() => setSorted((s) => !s)}>Reorder</button></div>
    <div>{shown.map((p) => <Row key={p.id} p={p} />)}</div>
  </>;
}
createRoot(document.getElementById("main")).render(<Main />);
