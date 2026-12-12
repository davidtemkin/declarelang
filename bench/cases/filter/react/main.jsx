import { memo, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { people, matches } from "../../../shared/people.js";
const ALL = people(5000);
const Row = memo(({ p }) => <div className="p"><span className="n">{p.name}</span><span className="e">{p.email}</span><span className="c">{p.city}</span><span className="a">{p.amount.toFixed(2)}</span></div>);
function Main() {
  const [query, setQuery] = useState(""), [byAmount, setByAmount] = useState(false);
  const shown = useMemo(() => { const q = query.trim().toLowerCase(); const l = ALL.filter((p) => matches(p, q)); return byAmount ? l.toSorted((a, b) => a.amount - b.amount) : l; }, [query, byAmount]);
  return <><div className="bar"><input placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} />
    <button onClick={() => setByAmount((b) => !b)}>Sort by amount</button><span>{shown.length} shown</span></div>
    <div>{shown.map((p) => <Row key={p.id} p={p} />)}</div></>;
}
createRoot(document.getElementById("main")).render(<Main />);
