// A CPU profile of N warm create/clear cycles on a jfblite page.  node bench/harness/coreprof.mjs <fw> <out.cpuprofile>
import { writeFileSync } from "node:fs";
import { serve, chrome, quiet, clickText } from "./lib.mjs";
const [fw, out] = process.argv.slice(2);
const { server, base } = await serve(); const b = await chrome();
try { const p = await b.newPage(); if (process.env.INIT_GLOBAL) await p.evaluateOnNewDocument((g) => { globalThis[g] = true; }, process.env.INIT_GLOBAL); await p.goto(`${base}/${process.env.CASE ?? "jfblite"}/${fw}/`, { waitUntil: "load" }); await quiet(p, 500);
  for (let i = 0; i < 5; i++) { await clickText(p, /^Create 1,000 rows$/); await quiet(p, 200); await clickText(p, /^Clear$/); await quiet(p, 200); }
  const s = await p.createCDPSession(); await s.send("Profiler.enable"); await s.send("Profiler.setSamplingInterval", { interval: 50 }); await s.send("Profiler.start");
  for (let i = 0; i < 10; i++) { await clickText(p, /^Create 1,000 rows$/); await quiet(p, 200); await clickText(p, /^Clear$/); await quiet(p, 200); }
  const { profile } = await s.send("Profiler.stop"); writeFileSync(out, JSON.stringify(profile));
} finally { await b.close(); server.close(); }
