import { For, Show, batch } from "solid-js";
import { createStore } from "solid-js/store";
import { render } from "solid-js/web";
import { tree } from "../../../shared/tree.js";
function Main() {
  const [t, set] = createStore(tree());
  const Node = (p) => <>
    <div class="n" style={{ "padding-left": `${8 + p.depth * 18}px` }} onClick={() => { if (p.n.children) set(...p.path, "open", (o) => !o); }}>{p.n.children ? (p.n.open ? "▾ " : "▸ ") : ""}{p.n.name}</div>
    <Show when={p.n.children && p.n.open}><For each={p.n.children}>{(c, i) => <Node n={c} depth={p.depth + 1} path={[...p.path, "children", i()]} />}</For></Show>
  </>;
  const setAll = (open) => batch(() => { t.forEach((f, a) => { set(a, "open", open); f.children.forEach((_, b) => set(a, "children", b, "open", open)); }); });
  return <><div class="bar"><button onClick={() => setAll(true)}>Expand all</button><button onClick={() => setAll(false)}>Collapse all</button></div>
    <For each={t}>{(n, i) => <Node n={n} depth={0} path={[i()]} />}</For></>;
}
render(Main, document.getElementById("main"));
