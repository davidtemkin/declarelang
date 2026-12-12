// 100,000 rows for the virtualized list: id, a title, and a note of varying length
// (so rows differ in height where the framework measures them).
const W = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];
let seed = 3;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
export function rows(n = 100000) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = { id: i + 1, title: `${W[rnd(12)]} ${W[rnd(12)]} ${i + 1}`, note: W[rnd(12)] };
  return out;
}
