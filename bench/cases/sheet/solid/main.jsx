import { createSignal, createMemo, For } from "solid-js";
import { render } from "solid-js/web";
import { N, inputs } from "../../../shared/sheet.js";
function Main() {
  const inp = inputs();
  const top = inp.top.map((v) => createSignal(v)), left = inp.left.map((v) => createSignal(v));
  // one memo per cell, reading its neighbors' memos: the fine-grained graph
  const cells = [];
  for (let r = 0; r < N; r++) { cells.push([]); for (let c = 0; c < N; c++)
    cells[r].push(r === 0 ? top[c][0] : c === 0 ? left[r][0] : createMemo(() => (cells[r][c - 1]() + cells[r - 1][c]()) % 1000)); }
  return <><div class="bar"><button onClick={() => top[0][1]((v) => (v + 1) % 1000)}>Bump</button></div>
    <For each={cells}>{(row) => <div class="sr"><For each={row}>{(cell) => <span>{cell()}</span>}</For></div>}</For></>;
}
render(Main, document.getElementById("main"));
