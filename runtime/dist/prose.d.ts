import type { RichBlock, RichRun } from "./backend.js";
import type { Fill, Shadow, Stroke } from "./value.js";
import { type FontWeight, type TextTransform } from "./measure.js";
import { type NumeralStyle, type NumeralWidth } from "./font-features.js";
import type { Block, Inline } from "./md.js";
export declare const PROSE: {
    heading: number[];
    headingGap: number[];
    headingBelow: number;
    body: number;
    codeSize: number;
    codeRadius: number;
    codePad: number;
    codeRuleWidth: number;
    codeRuleGap: number;
    mono: string;
    blockGap: number;
    itemGap: number;
    indent: number;
    markerGap: number;
    quoteIndent: number;
    cellGap: number;
};
export interface Palette {
    headingColor: number;
    bodyColor: number;
    code: number;
    codeFg: number;
    codeBg: number;
    rule: number;
    link: number;
    quoteRule: number;
    quoteColor: number;
}
export declare let C: Palette;
export interface RunStyle {
    fontSize?: number;
    fontFamily?: string;
    fontWeight?: FontWeight;
    italic?: boolean;
    textColor?: number;
    textFill?: Fill;
    letterSpacing?: number;
    textShadow?: Shadow | null;
    textStroke?: Stroke | null;
    textTransform?: TextTransform;
    smallCaps?: boolean;
    numeralStyle?: NumeralStyle;
    numeralWidth?: NumeralWidth;
    slashedZero?: boolean;
    underline?: boolean;
    strike?: boolean;
}
/** The kinds of element rich text styles, each of which may wear a named style (`tagStyles`). */
export type TagKind = "strong" | "em" | "strike" | "code" | "link" | "quote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
/** How many quotes enclose the block being built: what is inside one wears `tagStyles.quote`. */
export declare let QUOTED: number;
export declare const enterQuote: (d: 1 | -1) => void;
/** A palette record as a key: a Font in it stands for its family, since a font is
 *  a live object (circular — it holds its faces) and no part of a style's identity. */
export declare function textStylesKey(styles: unknown): string;
export declare let BODY: {
    size: number;
    weight: FontWeight;
    tracking: number;
};
export declare let HEADINGW: FontWeight;
export declare let HEADINGC: number, LINKC: number, CODEC: number;
export declare let CODESIZE: number, CODEFAM: string;
export declare let CODEBG: number | null, CODERULE: number | null;
export type BlockGeo = {
    maxWidth?: number;
    margin?: readonly [number, number];
    align?: "left" | "center" | "right";
};
/** Resolve a block type's geometry from the map: its own entry, then `default`,
 *  field by field (a `pre` with no own entry shares `code`). Zero maxWidth = the
 *  full track; the house result for an empty map is full-width, left, no margin. */
export declare function geoFor(t: string): {
    maxWidth: number;
    ml: number;
    mr: number;
    align: "left" | "center" | "right";
};
/** Place a built block-view in its track: given the column `width` and the block
 *  type's geometry, size it to the (possibly measure-capped) content width and set
 *  its x by the alignment. `apply(width, geo)` returns the content width the block
 *  should be BUILT at; then `pos` offsets the finished view. One helper so the flow
 *  group and every structural block share identical geometry. */
export declare function contentWidth(width: number, g: ReturnType<typeof geoFor>): number;
export declare function placeX(width: number, cw: number, g: ReturnType<typeof geoFor>): number;
/** The geometry of a whole-document flow: the full width (its blocks carry their own). */
export declare const WHOLE: ReturnType<typeof geoFor>;
export declare const geoEqual: (a: ReturnType<typeof geoFor>, b: ReturnType<typeof geoFor>) => boolean;
export declare const sz: (n: number) => number;
/** The face rich text uses when nothing provides one — the same generic a plain
 *  Text defaults to, so an app that names no font draws its labels and its prose
 *  in one face. The language imposes no face of its own on a bare view. */
export declare const FALLBACK_FAMILY = "sans-serif";
export interface Style {
    size: number;
    weight: FontWeight;
    italic: boolean;
    mono: boolean;
    strike: boolean;
    color: number;
    tracking: number;
    link?: string;
    fill?: Fill;
    family?: string;
    shadow?: Shadow | null;
    outline?: Stroke | null;
    transform?: TextTransform;
    smallCaps?: boolean;
    numeralStyle?: NumeralStyle;
    numeralWidth?: NumeralWidth;
    slashedZero?: boolean;
    underline?: boolean;
}
export declare function base(size: number, weight: FontWeight, color: number, tracking?: number): Style;
/** An element's style with the named style its kind wears (`tagStyles`) laid
 *  over it — after the element's own effect (bold, italic, the link colour), so a
 *  named style adds to what the element does, and nesting composes outside in:
 *  `<b><i>…</i></b>` is the strong style, then the em style over it. */
export declare function tagged(kind: TagKind, style: Style): Style;
/** Flatten an inline tree to fully-resolved runs for the seam — the effective
 *  font, color, and (for `code`) chip are baked in so a backend just realizes
 *  what it is told. Mirrors `flatten`, then bakes the per-run family. */
export declare function richRunsOf(inline: Inline[], style: Style, family: string): RichRun[];
export interface Ctx {
    family: string;
    lead: number;
    onLink: (href: string) => void;
}
/** One paragraph or heading resolved to the seam's RichBlock shape. A heading
 *  also carries its `anchor` — the deterministic slug of its text (location.md §6:
 *  a heading IS its anchor) — so a fragment `@name` can bring it into view. */
export declare function proseBlock(b: Extract<Block, {
    t: "paragraph";
}> | Extract<Block, {
    t: "heading";
}>, gapBefore: number, bodyColor: number, ctx: Ctx): RichBlock;
/** The code box's chrome — tint (`codeBackground`, else the themed house
 *  tint), rounding, padding and the optional `codeRule` bar — shared by a
 *  fenced block and a highlighted `<pre>`, and by both flows. */
export declare function codeChrome(): {
    fill: number;
    radius: number;
    pad: number;
    padLeft: number;
    bar: {
        width: number;
        color: number;
    } | null;
};
/** Code as a `pre` block: whitespace kept, the runs' own `\n`s the line breaks,
 *  set at the code face's natural line box (ascent + descent), not the prose
 *  lead. The runs carry the code family and each token's color. */
export declare function codeBlock(runs: RichRun[]): RichBlock;
/** An item's marker: its number in an ordered list, else a bullet, or a task box. */
export declare function listMarker(b: Extract<Block, {
    t: "list";
}>, it: Extract<Block, {
    t: "list";
}>["items"][number], i: number): string;
/** One table row's cells as blocks, each in its column's GFM alignment. */
export declare function tableCells(b: Extract<Block, {
    t: "table";
}>, cells: Inline[][], weight: FontWeight, color: number, ctx: Ctx): RichBlock[];
/** What turns an inline `<Name …/>` into a view's slot (a rich text's inline views): its slot key,
 *  or null — it stays text. */
export interface InlineViews {
    resolve(node: Extract<Inline, {
        t: "view";
    }>, style: Style, family: string): string | null;
}
export interface ProseSettings {
    palette: Palette;
    scale: number;
    styles: (name: string) => RunStyle | undefined;
    tags: Partial<Record<TagKind, string>>;
    align: "left" | "center" | "right";
    body: {
        size: number;
        weight: FontWeight;
        tracking: number;
    };
    headingWeight: FontWeight;
    headingColor: number;
    linkColor: number;
    linkUnderline: boolean;
    codeColor: number;
    codeSize: number;
    codeFamily: string;
    codeBackground: number | null;
    codeRule: number | null;
    layout: Readonly<Record<string, BlockGeo>>;
    resolveSrc: (src: string) => string;
    inlineViews: InlineViews | null;
}
/** A render begins: its settings, for everything here to read until the next. */
export declare function beginProse(s: ProseSettings): void;
/** The render's inline views (flowView binds its slots to the flow it makes). */
export declare const inlineViewsNow: () => InlineViews | null;
/** The render's inline views let go (the render is over). */
export declare function endProse(): void;
