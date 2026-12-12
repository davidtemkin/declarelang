// The js-framework-benchmark's row generator, with a seeded random source so every
// framework builds the same rows in the same order.
const A = ["pretty", "large", "big", "small", "tall", "short", "long", "handsome", "plain", "quaint", "clean",
  "elegant", "easy", "angry", "crazy", "helpful", "mushy", "odd", "unsightly", "adorable", "important", "inexpensive",
  "cheap", "expensive", "fancy"];
const C = ["red", "yellow", "blue", "green", "pink", "brown", "purple", "brown", "white", "black", "orange"];
const N = ["table", "chair", "house", "bbq", "desk", "car", "pony", "cookie", "sandwich", "burger", "pizza", "mouse", "keyboard"];
let seed = 1;
const rnd = (max) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % max; };
let nextId = 1;
export function buildData(count) {
  const out = new Array(count);
  for (let i = 0; i < count; i++)
    out[i] = { id: nextId++, label: `${A[rnd(A.length)]} ${C[rnd(C.length)]} ${N[rnd(N.length)]}` };
  return out;
}
