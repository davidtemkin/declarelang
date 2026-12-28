// nine-slice — an image stretched to any size without stretching its edges (Image.slice, and a
// drawing's d.drawSlices). Four cuts, in the image's own pixels measured in from its edges, divide
// it into nine parts: the corners are drawn at their own size, the top and bottom edges stretch
// across, the left and right edges stretch down, and the middle stretches both ways. Where the box
// is smaller than two corners side by side, every part shrinks by one factor, as CSS border-image
// does, so the corners keep their shape. Pure: renderers and drawings call it with their own drawImage.

/** Cuts in from the top, right, bottom and left, in the image's pixels. */
export type Slices = readonly [number, number, number, number];

/** A `slice` value as the four cuts: one number for all four sides, four for top, right, bottom and
 *  left (the one-or-four pattern of padding); null when it is not set or not a number. */
export function slicesOf(v: unknown): Slices | null {
  const n = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0);
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? [v, v, v, v] : null;
  if (Array.isArray(v) && v.length === 4) return [n(v[0]), n(v[1]), n(v[2]), n(v[3])];
  return null;
}

type DrawImage = (src: number[], dst: number[]) => void;

/** The nine parts of an image `natW` × `natH`, cut at `s`, drawn into `dx, dy, dw, dh`: each part
 *  handed to `draw(source rect, destination rect)`. Parts with no area are skipped. */
export function nineSlice(natW: number, natH: number, s: Slices, dx: number, dy: number, dw: number, dh: number, draw: DrawImage): void {
  if (natW <= 0 || natH <= 0 || dw <= 0 || dh <= 0) return;
  // the cuts cannot cross: each pair fits inside the image
  const fitPair = (a: number, b: number, room: number): [number, number] => (a + b <= room ? [a, b] : [room * a / (a + b), room * b / (a + b)]);
  const [t, b] = fitPair(s[0], s[2], natH), [l, r] = fitPair(s[3], s[1], natW);
  // drawn at their own size, unless the box is too small for two of them: then all shrink alike
  const k = Math.min(1, l + r > 0 ? dw / (l + r) : 1, t + b > 0 ? dh / (t + b) : 1);
  const L = l * k, R = r * k, T = t * k, B = b * k;
  const sx = [0, l, natW - r, natW], sy = [0, t, natH - b, natH];
  const tx = [dx, dx + L, dx + dw - R, dx + dw], ty = [dy, dy + T, dy + dh - B, dy + dh];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const sw = sx[col + 1] - sx[col], sh = sy[row + 1] - sy[row];
    const ow = tx[col + 1] - tx[col], oh = ty[row + 1] - ty[row];
    if (sw <= 0 || sh <= 0 || ow <= 0 || oh <= 0) continue;
    draw([sx[col], sy[row], sw, sh], [tx[col], ty[row], ow, oh]);
  }
}
