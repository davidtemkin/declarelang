// The live grid's data and its per-frame change: ROWS × COLS numbers, CHANGES of them
// rewritten each frame, chosen by a seeded random source shared by every framework.
export const ROWS = 50, COLS = 10, CHANGES = 100;
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
export function initial() {
  return Array.from({ length: ROWS }, (_, r) => ({ id: r + 1, c: Array.from({ length: COLS }, () => Math.round(rnd() * 1000) / 10) }));
}
/** this frame's changes: [row, col, value] */
export function changes() {
  const out = [];
  for (let i = 0; i < CHANGES; i++) out.push([Math.floor(rnd() * ROWS), Math.floor(rnd() * COLS), Math.round(rnd() * 1000) / 10]);
  return out;
}
export const tone = (v) => (v < 33 ? "low" : v < 66 ? "mid" : "high");
