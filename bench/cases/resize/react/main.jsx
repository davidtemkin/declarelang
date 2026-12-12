import { useState } from "react";
import { createRoot } from "react-dom/client";
import { dashboard } from "../../../shared/motion.js";
// The layout is CSS (flex and grid), as a React developer writes it; the browser reflows it.
function Main() {
  const [d] = useState(dashboard);
  return <div className="dash">
    <div className="side">{d.nav.map((n) => <div key={n.id}>{n.label}</div>)}</div>
    <div className="main">
      <div className="head"><b>Overview</b><span>Today</span><span>Week</span><span>Month</span></div>
      <div className="body">
        <div className="grid">{d.cards.map((c) => <div key={c.id} className="card"><b>{c.title}</b><p>{c.body}</p><span>{c.value}</span></div>)}</div>
        <div className="list">{d.items.map((it) => <div key={it.id} className="item"><b>{it.title}</b><p>{it.text}</p></div>)}</div>
      </div>
    </div>
  </div>;
}
createRoot(document.getElementById("main")).render(<Main />);
