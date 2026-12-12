import { createSignal, createMemo, For } from "solid-js";
import { render } from "solid-js/web";
import { people, matches } from "../../../shared/people.js";
const ALL = people(5000);
function Main() {
  const [query, setQuery] = createSignal(""), [byAmount, setByAmount] = createSignal(false);
  const shown = createMemo(() => { const q = query().trim().toLowerCase(); const l = ALL.filter((p) => matches(p, q)); return byAmount() ? l.toSorted((a, b) => a.amount - b.amount) : l; });
  return <><div class="bar"><input placeholder="Filter" value={query()} onInput={(e) => setQuery(e.target.value)} />
    <button onClick={() => setByAmount((b) => !b)}>Sort by amount</button><span>{shown().length} shown</span></div>
    <div><For each={shown()}>{(p) => <div class="p"><span class="n">{p.name}</span><span class="e">{p.email}</span><span class="c">{p.city}</span><span class="a">{p.amount.toFixed(2)}</span></div>}</For></div></>;
}
render(Main, document.getElementById("main"));
