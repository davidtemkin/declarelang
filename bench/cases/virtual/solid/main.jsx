import { For } from "solid-js";
import { render } from "solid-js/web";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { rows } from "../../../shared/virtual.js";
const DATA = rows(100000);
function Main() {
  let ref;
  const v = createVirtualizer({ count: DATA.length, getScrollElement: () => ref, estimateSize: () => 32, overscan: 10 });
  return <div ref={ref} class="vlist"><div style={{ height: `${v.getTotalSize()}px`, position: "relative" }}>
    <For each={v.getVirtualItems()}>{(it) => { const r = DATA[it.index]; return (
      <div class="vrow" style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${it.start}px)` }}>
        <span class="t">{r.title}</span><span class="n">{r.note}</span></div>); }}</For>
  </div></div>;
}
render(Main, document.getElementById("main"));
