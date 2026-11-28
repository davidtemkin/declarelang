// The wallpaper against the brief's own drawing (D-12), drawn independently here
// on a plain canvas and compared pixel by pixel where no window or dock covers it.
export default async ({ drive, expect, page }) => {
  await page.mouse.move(5, 300);
  await drive.settleMotion();
  const png = await page.screenshot({ encoding: "base64" });
  const result = await page.evaluate(async (png) => {
    const W = 1920, H = 1200, seed = 7;
    let a = (seed >>> 0) || 1;
    const rnd = () => { a = (a + 1831565813) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const hsl = (h, s, l) => "hsl(" + (((h % 360) + 360) % 360) + "," + s + "%," + l + "%)";
    const hue0 = rnd() * 360, scheme = Math.floor(rnd() * 3);
    const hueFor = () => scheme == 0 ? hue0 + (rnd() - 0.5) * 100 : scheme == 1 ? hue0 + [0, 120, 240][Math.floor(rnd() * 3)] + (rnd() - 0.5) * 26 : (rnd() < 0.72 ? hue0 + (rnd() - 0.5) * 74 : hue0 + 180 + (rnd() - 0.5) * 40);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const d = c.getContext("2d");
    d.fillStyle = hsl(hue0, 52, 5); d.fillRect(0, 0, W, H);
    d.save(); d.filter = "blur(" + Math.round(Math.max(W, H) * 0.05) + "px)"; d.globalCompositeOperation = "lighten";
    for (const p of [[0.17, 0.24], [0.82, 0.20], [0.50, 0.54], [0.20, 0.82], [0.83, 0.80]]) {
      const px = (p[0] + (rnd() - 0.5) * 0.18) * W, py = (p[1] + (rnd() - 0.5) * 0.18) * H, r = (0.36 + rnd() * 0.26) * Math.max(W, H);
      const h = hueFor(), sat = 70 + rnd() * 22, li = 44 + rnd() * 12;
      const g = d.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, hsl(h, sat, li)); g.addColorStop(0.5, hsl(h, sat, li * 0.62)); g.addColorStop(1, "rgba(0,0,0,0)");
      d.fillStyle = g; d.fillRect(0, 0, W, H);
    }
    d.restore();
    const v = d.createRadialGradient(W / 2, 0.45 * H, 0.1 * H, W / 2, 0.5 * H, 0.72 * W);
    v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,6,0.62)"); d.fillStyle = v; d.fillRect(0, 0, W, H);
    const s = d.createLinearGradient(0, 0, 0, 48); s.addColorStop(0, "rgba(0,0,0,0.30)"); s.addColorStop(1, "rgba(0,0,0,0)"); d.fillStyle = s; d.fillRect(0, 0, W, 48);
    // the stage: cover-scale, centered
    const SW = innerWidth, SH = innerHeight, k = Math.max(SW / W, SH / H);
    const ref = document.createElement("canvas"); ref.width = SW; ref.height = SH;
    const rd = ref.getContext("2d");
    rd.drawImage(c, (SW - W * k) / 2, (SH - H * k) / 2, W * k, H * k);
    const shot = new Image(); shot.src = "data:image/png;base64," + png; await shot.decode();
    const sc = document.createElement("canvas"); sc.width = SW; sc.height = SH;
    const sd = sc.getContext("2d"); sd.drawImage(shot, 0, 0, SW, SH);
    // sample a grid of points clear of the windows, the dock and the bar's words
    const pts = [];
    for (let x = 20; x < SW; x += 40) for (let y = 40; y < SH - 110; y += 40) pts.push([x, y]);
    const clear = pts.filter(([x, y]) => !(x > 70 && x < 730 && y > 60 && y < 570) && !(x > 740 && x < 1240 && y > 100 && y < 600));
    let worst = 0, sum = 0;
    for (const [x, y] of clear) {
      const a = rd.getImageData(x, y, 1, 1).data, b = sd.getImageData(x, y, 1, 1).data;
      const diff = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
      worst = Math.max(worst, diff); sum += diff;
    }
    return { n: clear.length, worst, mean: sum / clear.length, sample: Array.from(rd.getImageData(40, 600, 1, 1).data).join(",") + " vs " + Array.from(sd.getImageData(40, 600, 1, 1).data).join(",") };
  }, png);
  console.log("wallpaper vs brief:", JSON.stringify(result));
  expect(result.mean).toBeLessThan(3);
  expect(result.worst).toBeLessThan(12);
};
