// boot-panel — the page's last-resort error panel, on either runtime's page boot (boot-page.js; an
// engine build's entry): a boot that fails shows it, never a blank page.

/** The last-resort error panel: needs no compiler, no program, nothing but the
 *  document. Shown once; a second failure never stacks a second panel. */
let panelShown = false;
export function errorPanel(msg) {
  console.error("[Declare] " + msg);
  if (panelShown) return;
  panelShown = true;
  const host = document.getElementById("host");
  const p = document.createElement("div");
  p.setAttribute("role", "alert");
  p.style.cssText = "position:fixed;inset:0;margin:0;padding:24px;background:#1E1E20;color:#E8E8EA;overflow:auto;box-sizing:border-box;font:13px/1.55 ui-monospace,Menlo,monospace";
  const h = document.createElement("div");
  h.textContent = "Declare — compile error";
  h.style.cssText = "font:600 15px/1.4 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#FF6B6B;margin:0 0 12px";
  const m = document.createElement("div");
  m.style.whiteSpace = "pre-wrap"; m.textContent = String(msg);
  p.appendChild(h); p.appendChild(m);
  (host || document.body).appendChild(p);
}
