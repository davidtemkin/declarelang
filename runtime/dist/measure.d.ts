import type { Color, Fill, Shadow, Stroke } from "./value.js";
import { type NumeralStyle, type NumeralWidth } from "./font-features.js";
export type FontWeight = "thin" | "extralight" | "light" | "regular" | "normal" | "medium" | "semibold" | "bold" | "extrabold" | "black" | number;
/** A content transform applied to a run's text (CSS text-transform). */
export type TextTransform = "none" | "uppercase" | "lowercase" | "capitalize" | "capitalizeWords";
export declare function cssWeight(w: FontWeight): string;
/** A text run's style — the render seam's text currency. Backends derive
 *  what their substrate needs (font string, CSS color, ascent) from this.
 *  The values are the EFFECTIVE ones — Text's style derive resolves them
 *  before they cross the seam — and the
 *  run's optional glyph shadow rides along (style is the cold path). */
export interface TextStyle {
    readonly fontFamily: string;
    readonly fontSize: number;
    readonly fontWeight: FontWeight;
    readonly letterSpacing: number;
    readonly color: Color;
    readonly shadow?: Shadow | null;
    /** Run wraps within its box width (`pre-wrap`) vs a single line (`pre`). */
    readonly wrap?: boolean;
    /** Clamp to this many lines, the last ending in an ellipsis; 0 = unclamped. */
    readonly maxLines?: number;
    readonly align?: "left" | "center" | "right";
    /** The base direction the run is laid out in (its bidi paragraph level). */
    readonly direction?: "ltr" | "rtl";
    readonly italic?: boolean;
    /** Fill the glyphs with a gradient (or solid Fill) — overrides `color` when
     *  set. Canvas realizes it over the text box; DOM clips a background to text. */
    readonly textFill?: Fill | null;
    /** Typographical treatments — paint/decoration a Text (or run) wears. */
    readonly textStroke?: Stroke | null;
    readonly textTransform?: TextTransform;
    readonly smallCaps?: boolean;
    readonly underline?: boolean;
    readonly strike?: boolean;
    /** Opt back into native text selection (the app root suppresses it): the run
     *  becomes a selection/pointer target. Off by default (app feel). */
    readonly selectable?: boolean;
    /** Leading as a fontSize multiplier (line box = round(fontSize × lineHeight));
     *  0/absent = the font's natural ascent + descent. */
    readonly lineHeight?: number;
    /** The Text's `padding`, per side: the run is laid out, wrapped and aligned
     *  inside the box less these insets. Four numbers, not a list, so an
     *  unchanged style compares equal field by field (Text's push skips it). */
    readonly padTop?: number;
    readonly padRight?: number;
    readonly padBottom?: number;
    readonly padLeft?: number;
    /** OpenType figures (font-features.ts). They reach the renderers through the
     *  family NAME, so a backend that wants the painted family asks
     *  `effectiveFamily(style)` rather than reading `fontFamily` raw. */
    readonly numeralStyle?: NumeralStyle;
    readonly numeralWidth?: NumeralWidth;
    readonly slashedZero?: boolean;
}
/** Is there a real measurer — a page's, or one provided — and not the approximation? (A drawing's
 *  text extent falls back to its anchor without one, as it did before the approximation.) */
export declare function measuresForReal(): boolean;
/** Counters, for the profile rig (never read by the runtime). */
export declare const measureMemoStats: {
    hits: number;
    misses: number;
    clears: number;
};
/** Inject the measuring context for a DOM-less host — the environment
 *  contract's text-metrics seam (docs/system-design/capabilities.md §3, verify §2.8).
 *  Headless execution (static extraction, verify rung 4) passes a real 2D
 *  context for exact typography or a deterministic stand-in (the compiler's
 *  headless.ts approximation); in a browser nothing is injected and the
 *  lazily-created off-screen context above measures as always. */
export declare function provideMeasurer(ctx: CanvasRenderingContext2D): void;
/** A style as a canvas font string — the one font encoding the measurer and
 *  both backends share, so they cannot disagree about which font they mean. */
export interface FaceStyle {
    /** A family string, a Font, or a list of them (font-value.ts). */
    fontFamily: unknown;
    fontSize: number;
    fontWeight: FontWeight;
    italic?: boolean;
    smallCaps?: boolean;
    numeralStyle?: NumeralStyle;
    numeralWidth?: NumeralWidth;
    slashedZero?: boolean;
}
/** The family list a style actually paints and measures in: the family its value
 *  names now (a string as written; a Font's current family, held for a text view
 *  while a newly chosen font loads — font-value.ts), or — when the style asks for
 *  OpenType figures — the derived-then-plain list those features ride in
 *  (font-features.ts). Every renderer asks THIS, so all three name the same font
 *  and the measurer cannot drift from the painter. */
export declare function effectiveFamily(style: FaceStyle): string;
export declare function fontString(style: FaceStyle): string;
/** The glyphs a `textTransform` actually paints — applied at BOTH measure and
 *  paint time so a transformed run's width matches its picture (the DOM gets the
 *  same shaping free from CSS `text-transform`). `capitalize` uppercases the
 *  first letter of each whitespace-separated word, like the CSS keyword. */
export declare function transformText(text: string, transform: TextTransform | undefined): string;
/** The advance width of `text` in `font`, in px (fractional), including
 *  `letterSpacing` tracking (canvas-native; the shared measurer is reset). */
export declare function textWidth(text: string, font: string, letterSpacing?: number): number;
/** Font-wide ascent/descent (the font bounding box) — a property of the
 *  font, independent of any particular string. ascent+descent is the natural
 *  line height; a baseline at `ascent` renders identically as DOM text (with
 *  line-height = ascent+descent) and as fillText. */
export declare function fontMetrics(font: string): {
    ascent: number;
    descent: number;
};
/** The CAP HEIGHT of `font` — the baseline-to-capital band the optical
 *  centering literal centers (`y = center` on a Text; the text-box-trim
 *  semantics). Probed once per font from a capital sample glyph; a measurer
 *  that reports no actualBoundingBoxAscent (the deterministic headless stub
 *  predates the field) falls back to the classic 0.7em approximation. */
export declare function capHeight(font: string): number;
/** The X-HEIGHT of `font` — the lowercase ink band, probed from a sample
 *  glyph exactly as capHeight probes "H" (compositing.md Part III: no web
 *  API reads a font's tables — the binary is unreachable for system fonts
 *  and carries three competing metric sets browsers disagree on; the
 *  measurer reports what THIS engine will actually render). The classic
 *  0.5em approximation carries the deterministic headless stub. */
export declare function xHeight(font: string): number;
/** `text` broken into the lines it wraps to within `width` px in `font` —
 *  greedy soft-break at spaces, hard-break at "\n", via the shared measurer.
 *  The DOM backend wraps natively; this is the shared breaker the Canvas
 *  backend paints and the model measures its auto-extent height from.
 *
 *  This is a deliberate approximation of CSS line breaking, not UAX #14. The
 *  break opportunities it knows are the space and the "/" and "-" below. Its
 *  known gaps, all measured against Chrome (2026-09-05) and all UNDER-counts
 *  — whose failure is an overflow or a scrollbar, never a wrong line:
 *  a line's own indent (see `countIndent`), CJK (a break between any two
 *  ideographs), the other Unicode spaces, the dash family past ASCII "-", the
 *  soft hyphen, and a tab, which it measures as one glyph rather than to the
 *  next `tab-size` stop. Widen it against a measurement, never a theory. */
/** LINE CLAMP (2026-09-12, `Text.maxLines`): keep the first `max` lines and end
 *  the last kept line with an ellipsis that FITS — words dropped from its end
 *  until "…" fits the width, then characters if the last word alone is too
 *  long. Every renderer clamps through this one function (the DOM's native
 *  clamp is asked for the same count; the mac host mirrors the rule), so the
 *  measured height and the painted lines agree. `max <= 0` = no clamp. A run
 *  that does not wrap (`letters`) is cut at a letter instead, as much of it kept
 *  as fits: its one line has nowhere else to go on. */
export declare function clampLines(lines: string[], max: number, font: string, width: number, letterSpacing?: number, letters?: boolean): string[];
/** The tail half of `clampLines`, separately callable: drop words (then, if the
 *  last word alone is too long, characters) from the end until the text plus an
 *  ellipsis fits `width`, and return it WITH the ellipsis. A FLOW clamp needs it
 *  on its own, because the line it cuts short was wrapped to fit exactly — the
 *  ellipsis has to be made room for beside what is already there. */
export declare function ellipsize(text: string, font: string, width: number, letterSpacing?: number): string;
export declare function wrapLines(text: string, font: string, width: number, letterSpacing?: number): string[];
/** The same breaker under an EDITABLE's rules — what a native field will do
 *  with this text, which is not what a box of text would do with it. Used by
 *  TextInput's auto-height: a field that sizes to its own content has to
 *  measure the way the element it becomes will lay out. */
export declare function wrapEditable(text: string, font: string, width: number, letterSpacing?: number): string[];
/** May a line break between two adjacent pieces of one word? */
export declare function breakBetween(before: string, after: string): boolean;
/** A word (no spaces) cut at every place the browser may break it. */
export declare function breakUnits(word: string): string[];
