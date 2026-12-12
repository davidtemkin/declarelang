import { createMemo, For } from "solid-js";
import { createStore } from "solid-js/store";
import { render } from "solid-js/web";
import { FIELDS, blank } from "../../../shared/form.js";
function Main() {
  const [values, set] = createStore(blank());
  const filled = createMemo(() => Object.values(values).filter((v) => v !== "").length);
  return <><div style="padding:8px">{filled()} of 200 filled</div>
    <For each={FIELDS}>{(f) => <div class="f"><label>{f.label}</label><input aria-label={f.label} value={values[f.key]} onInput={(e) => set(f.key, e.target.value)} /></div>}</For></>;
}
render(Main, document.getElementById("main"));
