import { For, Index, batch } from "solid-js";
import { createStore } from "solid-js/store";
import { render } from "solid-js/web";
import { initial, changes, tone } from "../../../shared/live.js";
function Main() {
  const [s, set] = createStore({ rows: initial() });
  let raf = 0;
  const step = () => { batch(() => { for (const [r, k, v] of changes()) set("rows", r, "c", k, v); }); raf = requestAnimationFrame(step); };
  return <><div class="bar"><button onClick={() => { if (!raf) raf = requestAnimationFrame(step); }}>Start</button><button onClick={() => { cancelAnimationFrame(raf); raf = 0; }}>Stop</button></div>
    <div class="grid"><For each={s.rows}>{(row) => <div class="r"><span style="width:40px">{row.id}</span><Index each={row.c}>{(v) => <span class={tone(v())}>{v()}</span>}</Index></div>}</For></div></>;
}
render(Main, document.getElementById("main"));
