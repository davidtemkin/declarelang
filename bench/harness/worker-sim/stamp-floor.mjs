// The DOM floor of a stamped row: in Declare's own page, after it has built one table,
// clone its first row's element 1,000 times into a second container, set the two texts
// and the row's offset, and time that (traced, like every other operation).
import { serve, chrome, quiet, clickText, traced, median } from "../lib.mjs";
const { server, base } = await serve(); const b = await chrome();
const out = [];
try {
  for (let r = 0; r < 5; r++) {
    const p = await b.newPage();
    await p.goto(`${base}/jfb/declare/`, { waitUntil: "load" }); await quiet(p, 400);
    await clickText(p, /^Create 1,000 rows$/); await quiet(p, 500);
    await p.evaluate(() => {
      const label = [...document.querySelectorAll("body *")].find((e) => e.childElementCount === 0 && /^[a-z]+ [a-z]+ [a-z]+$/.test(e.textContent));
      let row = label; while (row.parentElement && row.parentElement.childElementCount < 100) row = row.parentElement;
      window.__row = row; window.__table = row.parentElement;
      const texts = [...row.querySelectorAll("*")].filter((e) => e.childElementCount === 0 && e.textContent !== "");
      window.__paths = texts.slice(0, 2).map((t) => { const path = []; for (let e = t; e !== row; e = e.parentElement) path.unshift([...e.parentElement.children].indexOf(e)); return path; });
      const host = document.createElement("div"); host.style.cssText = "position:absolute;left:0;top:0;width:100%"; document.body.appendChild(host); window.__host = host;
      const btn = document.createElement("button"); btn.textContent = "Stamp"; btn.style.cssText = "position:fixed;right:4px;bottom:4px;z-index:99999"; document.body.appendChild(btn);
      btn.onclick = () => {
        const proto = window.__row, frag = document.createDocumentFragment(), h = proto.getBoundingClientRect ? 40 : 40;
        for (let i = 0; i < 1000; i++) {
          const n = proto.cloneNode(true);
          const at = (path) => { let e = n; for (const k of path) e = e.children[k]; return e; };
          at(window.__paths[0]).firstChild.data = String(i + 1);
          at(window.__paths[1]).firstChild.data = "pretty red table " + i;
          n.style.transform = `translate(0px, ${i * h}px)`;
          frag.appendChild(n);
        }
        window.__host.appendChild(frag);
      };
    });
    await quiet(p, 300);
    out.push(await traced(p, () => clickText(p, /^Stamp$/)));
    const n = await p.evaluate(() => window.__host.querySelectorAll("*").length);
    if (r === 0) console.log(`stamped ${n} elements (Declare's own row DOM, ${n / 1000} a row)`);
    await p.close();
  }
} finally { await b.close(); server.close(); }
const m = (k) => median(out.map((x) => x[k])).toFixed(1);
console.log(`stamping 1,000 of Declare's rows: script ${m("script")} ms · style ${m("style")} · layout ${m("layout")} · paint ${m("paint")} · total ${m("total")}`);
