import { serve, chrome, quiet } from "./lib.mjs";
const { server, base } = await serve(); const b = await chrome();
try { for (const app of process.argv.slice(2)) { const p = await b.newPage(); await p.setViewport({ width: 1280, height: 860 });
  await p.goto(`${base}/apps/${app}/`, { waitUntil: "load" }); await quiet(p, 2500);
  const s = await p.evaluate(() => JSON.parse(JSON.stringify(globalThis.__declareStamps ?? {})));
  console.log(`${app}: stamps ${s.stamps} plans ${s.plans} refused ${s.refused} ${JSON.stringify((s.why ?? []).slice(0, 2))}`);
  for (const c of s.census ?? []) console.log(`   ${c.cls}: ${c.rules} rules, ${c.tainted} per-row (${(c.tainted / c.rules * 100).toFixed(0)}%), ${c.geometry} of them geometry, ${c.draws} drawings`);
  await p.close(); } } finally { await b.close(); server.close(); }
