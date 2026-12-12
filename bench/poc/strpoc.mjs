// POC 2 microcosts (Node): a JS concat, a WASM→JS call into a JS built-in that interns
// the result, and a WASM-resident concat plus decoding it for the DOM.
import { readFileSync } from "node:fs";
const pieces = Array.from({ length: 1024 }, (_, i) => "label " + i);
const interned = new Map(); const byId = [];
const intern = (s) => { let id = interned.get(s); if (id === undefined) { id = byId.length; byId.push(s); interned.set(s, id); } return id; };
for (const p of pieces) intern(p);
const { instance } = await WebAssembly.instantiate(readFileSync(new URL("./strpoc.wasm", import.meta.url)), {
  env: { js_concat: (a, b) => intern(byId[a] + " · " + byId[b]) },
});
const N = 200000;
const time = (f) => { for (let k = 0; k < 3; k++) f(); const t = performance.now(); f(); return (performance.now() - t) * 1e6 / N; };
// 1. plain JS: the string a text rule builds today
let sink = 0;
const js = time(() => { for (let i = 0; i < N; i++) sink += (pieces[i & 1023] + " · " + pieces[(i * 7) & 1023]).length; });
// 2. the kernel calls a JS built-in per operation (the result interned)
interned.clear(); byId.length = 0; for (const p of pieces) intern(p);
const callout = time(() => { instance.exports.call_js(N); });
// 3. bytes in WASM memory: concat there, then decode for the DOM
const mem = new Uint8Array(instance.exports.memory.buffer);
const base = instance.exports.buf();
const enc = new TextEncoder(); let off = base;
const at = pieces.map((p) => { const b = enc.encode(p); mem.set(b, off); const r = [off - base, b.length]; off += b.length; return r; });
const dec = new TextDecoder("latin1");
const wasmcat = time(() => { for (let i = 0; i < N; i++) { const [a, al] = at[i & 1023], [b, bl] = at[(i * 7) & 1023]; instance.exports.concat_wasm(a, al, b, bl, 60000); } });
const decode = time(() => { for (let i = 0; i < N; i++) sink += dec.decode(mem.subarray(base + 60000, base + 60014)).length; });
console.log(`per string operation, ns: JS concat ${js.toFixed(0)} · kernel → JS built-in (call + concat + intern) ${callout.toFixed(0)} · WASM concat ${wasmcat.toFixed(0)} + decode for the DOM ${decode.toFixed(0)}`);
