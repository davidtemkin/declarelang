import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { message, backlog } from "../../../shared/chat.js";
const Msg = memo(({ m }) => <div className="msg"><b>{m.who}</b>{m.text}</div>);
function Main() {
  const [msgs, setMsgs] = useState(() => backlog(500)), [running, setRunning] = useState(false);
  const ref = useRef(null), atEnd = useRef(true);
  useEffect(() => { if (!running) return; let raf; const f = () => { setMsgs((m) => [...m, message()]); raf = requestAnimationFrame(f); }; raf = requestAnimationFrame(f); return () => cancelAnimationFrame(raf); }, [running]);
  useLayoutEffect(() => { const el = ref.current; if (atEnd.current) el.scrollTop = el.scrollHeight; }, [msgs]);
  return <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
    <div className="bar"><button onClick={() => setRunning(true)}>Start</button><button onClick={() => setRunning(false)}>Stop</button></div>
    <div ref={ref} className="chat" style={{ flex: 1, height: "auto" }} onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4; }}>
      {msgs.map((m) => <Msg key={m.id} m={m} />)}</div></div>;
}
createRoot(document.getElementById("main")).render(<Main />);
