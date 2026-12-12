// What a page's JS heap is made of: a heap snapshot, summed by constructor (self size
// and count), after the given clicks.
//
//   node bench/harness/heapsnap.mjs <dist path, e.g. jfb/declare> [--click "Create 1,000 rows"] [--top 40]
import { serve, chrome, quiet, clickText } from "./lib.mjs";

const argv = process.argv.slice(2);
const target = argv[0];
const clicks = []; for (let i = 0; i < argv.length; i++) if (argv[i] === "--click") clicks.push(argv[i + 1]);
const top = Number(argv.includes("--top") ? argv[argv.indexOf("--top") + 1] : 40);

const { server, base } = await serve();
const browser = await chrome();
try {
  const page = await browser.newPage();
  await page.goto(`${base}/${target}/`, { waitUntil: "load" });
  await quiet(page, 500);
  for (const c of clicks) { await clickText(page, new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)); await quiet(page, 400); }
  const cdp = await page.createCDPSession();
  await cdp.send("HeapProfiler.collectGarbage");
  const chunks = [];
  cdp.on("HeapProfiler.addHeapSnapshotChunk", (e) => chunks.push(e.chunk));
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  const snap = JSON.parse(chunks.join(""));
  const f = snap.snapshot.meta.node_fields, types = snap.snapshot.meta.node_types[0];
  const N = f.length, iType = f.indexOf("type"), iName = f.indexOf("name"), iSize = f.indexOf("self_size");
  const by = new Map();
  let total = 0;
  for (let i = 0; i < snap.nodes.length; i += N) {
    const type = types[snap.nodes[i + iType]];
    let name = snap.strings[snap.nodes[i + iName]];
    if (type === "string" || type === "concatenated string" || type === "sliced string") name = "(string)";
    else if (type === "number" || type === "heap number") name = "(number)";
    else if (type === "code") name = "(code)";
    else if (type === "closure") name = "closure " + name;
    else if (type === "array") name = "(array) " + name;
    else if (type === "hidden") name = "(hidden) " + name;
    const size = snap.nodes[i + iSize];
    total += size;
    const e = by.get(name) ?? { n: 0, size: 0 };
    e.n++; e.size += size; by.set(name, e);
  }
  console.log(`total self size ${(total / 1048576).toFixed(1)} MB in ${(snap.nodes.length / N)} objects`);
  for (const [k, v] of [...by].sort((a, b) => b[1].size - a[1].size).slice(0, top))
    console.log(`${(v.size / 1024).toFixed(0).padStart(8)} KB ${String(v.n).padStart(8)}  ${k.slice(0, 90)}`);
} finally { await browser.close(); server.close(); }
