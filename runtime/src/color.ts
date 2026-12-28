// color — the operations on a Color, reached through its type in any `{ }` body:
// `Color.withAlpha(c, 0.25)`, `Color.mix(a, b, t)`, `Color.lighter(c, k)`,
// `Color.darker(c, k)`, `Color.contrast(a, b)`, `Color.components(c)`, `Color.hex(c)`, `Color.from(s)`.
//
// A Color is a number: `0xRRGGBB` when opaque, and with alpha the runtime's own
// encoding above 2^32 (value.ts ALPHA), which bit operations would cut to 32 bits.
// These read and write that encoding, so a program never does. A `null` color
// (none) gives null back.

import { colorToCss, colorWithAlpha, hexColor, namedColor, toColor, type Color } from "./value.js";

const ALPHA = 0x100000000;

/** A color's channels: r, g, b 0…255 and a 0…1 — or null for none. */
export interface ColorComponents { readonly r: number; readonly g: number; readonly b: number; readonly a: number }

function parts(c: number): [number, number, number, number] {
  let rgb = c, a = 255;
  if (c >= ALPHA) { const v = c - ALPHA; a = v % 256; rgb = Math.floor(v / 256); }
  return [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, a];
}

function make(r: number, g: number, b: number, a: number): number {
  const ch = (x: number): number => Math.max(0, Math.min(255, Math.round(x)));
  return colorWithAlpha((ch(r) << 16) | (ch(g) << 8) | ch(b), ch(a));
}

// sRGB ⇄ OKLab, for steps that look even (lighter, darker)
const lin = (u: number): number => { const x = u / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const gam = (x: number): number => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
function toLab(r: number, g: number, b: number): [number, number, number] {
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromLab(L: number, A: number, B: number): [number, number, number] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [gam(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), gam(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}
function shiftLightness(c: Color, k: number): Color {
  if (c === null) return null;
  const [r, g, b, a] = parts(c);
  const [L, A, B] = toLab(r, g, b);
  const [r2, g2, b2] = fromLab(Math.max(0, Math.min(1, L + k)), A, B);
  return make(r2, g2, b2, a);
}

/** `c`'s hue at a perceived lightness `tone` from 0 (black) to 100 (white), as Material's tonal
 *  palettes step a seed: the tone is CIE L*, the hue OKLCH's, kept; the chroma kept, or set, and
 *  reduced until the color is in sRGB. `chroma` (0 to about 0.37) sets the colorfulness: low for a neutral. */
export function tone(c: Color, t: number, chroma?: number): Color {
  c = toColor(c);
  if (c === null) return null;
  const [r, g, b, a] = parts(c);
  const [, A, B] = toLab(r, g, b);
  // a tone is CIE L* (Material's tones are), whose luminance gives OKLab's lightness: for a grey,
  // OKLab L is the cube root of Y
  const Ls = Math.max(0, Math.min(100, t));
  const Y = Ls > 8 ? ((Ls + 16) / 116) ** 3 : Ls / 903.3;
  const L = Math.cbrt(Y);
  const h = Math.atan2(B, A);
  let C = chroma !== undefined ? Math.max(0, chroma) : Math.hypot(A, B);
  // the most chroma at this lightness that sRGB can show: halve the step until it fits
  const fits = (k: number): boolean => fromLab(L, k * Math.cos(h), k * Math.sin(h)).every((x) => x >= -0.5 && x <= 255.5);
  if (!fits(C)) {
    let lo = 0, hi = C;
    for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
    C = lo;
  }
  const [r2, g2, b2] = fromLab(L, C * Math.cos(h), C * Math.sin(h));
  return make(r2, g2, b2, a);
}

/** WCAG relative luminance, 0…1. */
function luminance(c: number): number {
  const [r, g, b] = parts(c);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Lighter by `k` (0…1) of perceived lightness (OKLCH), so steps look even. */
export function lighter(c: Color, k: number): Color { return shiftLightness(toColor(c), k); }
/** Darker by `k` (0…1) of perceived lightness (OKLCH). */
export function darker(c: Color, k: number): Color { return shiftLightness(toColor(c), -k); }
/** The WCAG contrast ratio of two colors, 1 (none) to 21 (black on white). */
export function contrast(a: Color, b: Color): number {
  a = toColor(a); b = toColor(b);
  if (a === null || b === null) return 1;
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** Its channels: r, g, b from 0 to 255 and a from 0 to 1, or null for none. */
export function components(c: Color): ColorComponents | null {
  c = toColor(c);
  if (c === null) return null;
  const [r, g, b, a] = parts(c);
  return Object.freeze({ r, g, b, a: a / 255 });
}
/** The color some text writes: "#RGB", "#RRGGBB", "#RRGGBBAA" or a CSS color name
 *  (any case) — or null when the text is not one. */
export function from(s: string): Color {
  return typeof s === "string" ? hexColor(s.trim()) ?? namedColor(s.trim()) ?? null : null;
}
/** Its hex text, as the renderers write it: "#rrggbb", or "#rrggbbaa" when it is not
 *  opaque — or null for none. */
export function hex(c: Color): `#${string}` | null {
  c = toColor(c);
  return c === null ? null : colorToCss(c) as `#${string}`;
}

export const ColorOps = Object.freeze({
  /** The color at an alpha from 0 (clear) to 1 (opaque), whatever alpha it had. */
  withAlpha(c: Color, alpha: number): Color {
    c = toColor(c);
    if (c === null) return null;
    const [r, g, b] = parts(c);
    return make(r, g, b, Math.max(0, Math.min(1, alpha)) * 255);
  },
  /** `a` mixed toward `b` by `t` (0 is a, 1 is b), channel by channel, alpha too; or, with
   *  `"perceptual"`, in OKLab, so the steps between look even and blue to yellow passes no grey. */
  mix(a: Color, b: Color, t: number, space?: "channels" | "perceptual"): Color {
    a = toColor(a); b = toColor(b);
    if (a === null) return b;
    if (b === null) return a;
    const p = parts(a), q = parts(b), k = Math.max(0, Math.min(1, t));
    const alpha = p[3] + (q[3] - p[3]) * k;
    if (space === "perceptual") {
      const x = toLab(p[0], p[1], p[2]), y = toLab(q[0], q[1], q[2]);
      const [r, g, b2] = fromLab(x[0] + (y[0] - x[0]) * k, x[1] + (y[1] - x[1]) * k, x[2] + (y[2] - x[2]) * k);
      return make(r, g, b2, alpha);
    }
    return make(p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k, alpha);
  },
  lighter, darker, tone, contrast, components, hex, from,
});
