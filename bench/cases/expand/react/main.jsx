import { memo, useState } from "react";
import { createRoot } from "react-dom/client";
import { motion } from "motion/react";
import { details, ITEM_H, DURATION } from "../../../shared/motion.js";
const T = { duration: DURATION / 1000, ease: "easeInOut" };
// Each row is a layout-animated box; its content is position-only, so it is not stretched while the box grows.
const Item = memo(({ d, open, onPick }) => <motion.div layout transition={T} className={open ? "it open" : "it"} onClick={onPick}>
  <motion.div layout="position" transition={T}><b>{d.title}</b><span className="s">{d.sub}</span><p>{d.body}</p></motion.div></motion.div>);
function Main() {
  const [items] = useState(details), [open, setOpen] = useState(-1);
  // Open: the list shifts so the open row's top is the pane's top, and the row takes the pane's height.
  return <div className="pane"><div style={{ marginTop: open < 0 ? 0 : -open * ITEM_H }}>
    {items.map((d, i) => <Item key={d.id} d={d} open={i === open} onPick={() => setOpen((o) => (o === i ? -1 : i))} />)}
  </div></div>;
}
createRoot(document.getElementById("main")).render(<Main />);
