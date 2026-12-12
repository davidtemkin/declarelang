// The spreadsheet: N×N, row 0 and column 0 are inputs, every other cell is
// (left + up) mod 1000 — so changing the corner input changes every cell.
export const N = 30;
export const inputs = () => ({ top: Array.from({ length: N }, (_, i) => i + 1), left: Array.from({ length: N }, (_, i) => (i + 1) * 2) });
export function compute(inp) {
  const g = Array.from({ length: N }, () => new Array(N).fill(0));
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++)
    g[r][c] = r === 0 ? inp.top[c] : c === 0 ? inp.left[r] : (g[r][c - 1] + g[r - 1][c]) % 1000;
  return g;
}
