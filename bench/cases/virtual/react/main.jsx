import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { useVirtualizer } from "@tanstack/react-virtual";
import { rows } from "../../../shared/virtual.js";
const DATA = rows(100000);
function Main() {
  const ref = useRef(null);
  const v = useVirtualizer({ count: DATA.length, getScrollElement: () => ref.current, estimateSize: () => 32, overscan: 10 });
  return <div ref={ref} className="vlist"><div style={{ height: v.getTotalSize(), position: "relative" }}>
    {v.getVirtualItems().map((it) => { const r = DATA[it.index]; return (
      <div key={r.id} className="vrow" style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${it.start}px)` }}>
        <span className="t">{r.title}</span><span className="n">{r.note}</span></div>); })}
  </div></div>;
}
createRoot(document.getElementById("main")).render(<Main />);
