import { createSignal, createEffect, For } from "solid-js";
import { render } from "solid-js/web";
import { message, backlog } from "../../../shared/chat.js";
function Main() {
  const [msgs, setMsgs] = createSignal(backlog(500));
  let ref, raf = 0, atEnd = true;
  createEffect(() => { msgs(); if (atEnd && ref) ref.scrollTop = ref.scrollHeight; });
  const step = () => { setMsgs((m) => [...m, message()]); raf = requestAnimationFrame(step); };
  return <div style={{ display: "flex", "flex-direction": "column", height: "100vh" }}>
    <div class="bar"><button onClick={() => { if (!raf) raf = requestAnimationFrame(step); }}>Start</button><button onClick={() => { cancelAnimationFrame(raf); raf = 0; }}>Stop</button></div>
    <div ref={ref} class="chat" style={{ flex: 1, height: "auto" }} onScroll={(e) => { const el = e.currentTarget; atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 4; }}>
      <For each={msgs()}>{(m) => <div class="msg"><b>{m.who}</b>{m.text}</div>}</For></div></div>;
}
render(Main, document.getElementById("main"));
