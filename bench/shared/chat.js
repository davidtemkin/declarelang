// Chat messages: a seeded stream of sentences of varying length.
const W = "the quick brown fox jumps over a lazy dog while seven small birds sing in tall green trees near the river bank".split(" ");
let seed = 5;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
let next = 1;
export function message() {
  const n = 4 + rnd(40);
  const words = Array.from({ length: n }, () => W[rnd(W.length)]);
  return { id: next++, who: rnd(2) ? "ana" : "ben", text: words.join(" ") };
}
export const backlog = (n) => Array.from({ length: n }, message);
