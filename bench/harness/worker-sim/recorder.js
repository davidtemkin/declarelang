// Installed before the page runs: records every DOM write while window.__rec.on,
// as an op stream a page with no Declare can replay. Nodes get ids at creation, or
// at the snapshot (window.__rec.snapshot()) for the ones already in the page.
(() => {
  const ids = new WeakMap(); let next = 1;
  const idOf = (n) => { if (n == null) return 0; let i = ids.get(n); if (i === undefined) { i = next++; ids.set(n, i); } return i; };
  const rec = window.__rec = { on: false, ops: [], frames: [], idOf };
  const push = (op) => { if (rec.on) rec.ops.push(op); };
  const styleOwner = new WeakMap();
  const sGet = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "style").get;
  Object.defineProperty(HTMLElement.prototype, "style", { configurable: true, get() { const s = sGet.call(this); styleOwner.set(s, this); return s; } });
  const SP = CSSStyleDeclaration.prototype;
  for (const k of Object.getOwnPropertyNames(SP)) {
    const d = Object.getOwnPropertyDescriptor(SP, k);
    if (!d || !d.set || k === "cssText") continue;
    Object.defineProperty(SP, k, { configurable: true, get: d.get, set(v) { const el = styleOwner.get(this); if (el) push(["s", idOf(el), k, String(v)]); d.set.call(this, v); } });
  }
  const sp = SP.setProperty; SP.setProperty = function (k, v, p) { const el = styleOwner.get(this); if (el) push(["sp", idOf(el), k, String(v), p ?? ""]); return sp.call(this, k, v, p); };
  const ce = Document.prototype.createElement; Document.prototype.createElement = function (t, o) { const el = ce.call(this, t, o); push(["c", idOf(el), t]); return el; };
  const ct = Document.prototype.createTextNode; Document.prototype.createTextNode = function (t) { const n = ct.call(this, t); push(["t", idOf(n), String(t)]); return n; };
  const ib = Node.prototype.insertBefore; Node.prototype.insertBefore = function (c, b) { push(["i", idOf(this), idOf(c), b ? idOf(b) : 0]); return ib.call(this, c, b); };
  const ac = Node.prototype.appendChild; Node.prototype.appendChild = function (c) { push(["i", idOf(this), idOf(c), 0]); return ac.call(this, c); };
  const rc = Node.prototype.removeChild; Node.prototype.removeChild = function (c) { push(["r", idOf(c)]); return rc.call(this, c); };
  const rm = Element.prototype.remove; Element.prototype.remove = function () { push(["r", idOf(this)]); return rm.call(this); };
  const sa = Element.prototype.setAttribute; Element.prototype.setAttribute = function (k, v) { push(["a", idOf(this), k, String(v)]); return sa.call(this, k, v); };
  const ra = Element.prototype.removeAttribute; Element.prototype.removeAttribute = function (k) { push(["ra", idOf(this), k]); return ra.call(this, k); };
  const tc = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
  Object.defineProperty(Node.prototype, "textContent", { configurable: true, get: tc.get, set(v) { push(["x", idOf(this), String(v)]); tc.set.call(this, v); } });
  const ds = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "dataset").get;
  Object.defineProperty(HTMLElement.prototype, "dataset", { configurable: true, get() {
    const el = this, real = ds.call(this);
    return new Proxy(real, { set(t, k, v) { push(["a", idOf(el), "data-" + String(k).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase()), String(v)]); t[k] = v; return true; },
      deleteProperty(t, k) { push(["ra", idOf(el), "data-" + String(k).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())]); delete t[k]; return true; } });
  } });
  const ct2 = Object.getOwnPropertyDescriptor(SP, "cssText");
  Object.defineProperty(SP, "cssText", { configurable: true, get: ct2.get, set(v) { const el = styleOwner.get(this); if (el) push(["css", idOf(el), String(v)]); ct2.set.call(this, v); } });
  const iae = Element.prototype.insertAdjacentElement; Element.prototype.insertAdjacentElement = function (w, el) { push(["ia", idOf(this), w, idOf(el)]); return iae.call(this, w, el); };
  for (const [proto, k] of [[Element.prototype, "id"], [HTMLElement.prototype, "lang"], [HTMLElement.prototype, "tabIndex"], [HTMLElement.prototype, "title"], [HTMLImageElement.prototype, "alt"]]) {
    const d = Object.getOwnPropertyDescriptor(proto, k);
    Object.defineProperty(proto, k, { configurable: true, get: d.get, set(v) { push(["p", idOf(this), k, v]); d.set.call(this, v); } });
  }
  // frames: mark where each animation frame's writes begin
  const raf = window.requestAnimationFrame.bind(window);
  const tick = () => { if (rec.on) rec.frames.push(rec.ops.length); raf(tick); }; raf(tick);
  // the page as it stands, with every element given its id, for the replay to start from
  rec.snapshot = () => {
    const walk = (n) => { if (n.nodeType === 1) { n.setAttribute("data-rid", idOf(n)); for (const c of n.childNodes) walk(c); } };
    walk(document.documentElement);
    const html = document.documentElement.outerHTML;
    const strip = (n) => { if (n.nodeType === 1) { n.removeAttribute("data-rid"); for (const c of n.childNodes) strip(c); } };
    strip(document.documentElement);
    return html;
  };
})();
