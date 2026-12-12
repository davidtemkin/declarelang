import { memo, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { FIELDS, blank } from "../../../shared/form.js";
const Field = memo(({ f, value, onChange }) => <div className="f"><label>{f.label}</label><input aria-label={f.label} value={value} onChange={(e) => onChange(f.key, e.target.value)} /></div>);
function Main() {
  const [values, setValues] = useState(blank);
  const onChange = useCallback((k, v) => setValues((o) => ({ ...o, [k]: v })), []);
  const filled = Object.values(values).filter((v) => v !== "").length;
  return <><div style={{ padding: 8 }}>{filled} of 200 filled</div>{FIELDS.map((f) => <Field key={f.key} f={f} value={values[f.key]} onChange={onChange} />)}</>;
}
createRoot(document.getElementById("main")).render(<Main />);
