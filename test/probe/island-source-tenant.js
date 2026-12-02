// The module test/probe/island-source.declare's island mounts: it shows the hue it is
// provided, exposes a count, and posts once mounted. Answers what takes it down.
export function mount(box, h) {
  const out = document.createElement("div");
  out.className = "tenant";
  box.append(out);
  const off = h.watchProvided("hue", (v) => { out.textContent = "hue " + v; });
  h.expose("count", 7);
  h.post("mounted");
  box.__tenantGone = false;
  return () => { off(); box.__tenantGone = true; };
}
