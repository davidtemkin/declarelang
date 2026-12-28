import type { RichBlock, SlotBox } from "./backend.js";
import { type FontWeight } from "./measure.js";
/** A run of text in one face, placed: what a Text view shows (its fields are a Text's). */
export interface FlowText {
    kind: "text";
    x: number;
    y: number;
    width: number;
    wrap: false;
    text: string;
    fontSize: number;
    fontWeight: FontWeight;
    italic: boolean;
    fontFamily: string;
    textColor: number;
    letterSpacing?: number;
    textFill?: unknown;
    textShadow?: unknown;
    textStroke?: unknown;
    textTransform?: string;
    smallCaps?: boolean;
    underline?: boolean;
    onClick?: () => void;
    /** where a linked run goes (its click, `onClick`, is the caller's `onLink` of it) */
    href?: string;
}
/** A filled rectangle, placed (a strike's rule). */
export interface FlowRect {
    kind: "rect";
    x: number;
    y: number;
    width: number;
    height: number;
    fill: number;
    onClick?: () => void;
}
export type FlowPiece = FlowText | FlowRect;
/** An inline image: the caller's own view, which the flow places and sizes. */
export interface FlowImage {
    x: number;
    y: number;
    width: number;
    height: number;
    onClick?: unknown;
}
/** What the canvas flow needs to size and place one inline image: the persistent
 *  (cached, reactive) Image view plus its natural size and load/fail state. */
export type ImageInfo = {
    view: FlowImage;
    nw: number;
    nh: number;
    loaded: boolean;
    failed: boolean;
};
export type ImageFor = (src: string) => ImageInfo;
/** Canvas fallback: flow the resolved runs as child views (the same greedy
 *  word-wrap as `layoutInline`, but over already-resolved runs). Returns the
 *  views to parent and the total height. Inline images are placed as atomic
 *  replaced boxes via `imageFor` (a persistent Image view per src); an image
 *  whose load has FAILED degrades to its `alt` text. */
export declare function flowRichCanvas(blocks: RichBlock[], width: number, onLink?: (href: string) => void, imageFor?: ImageFor, opts?: {
    measure?: boolean;
    keep?: number;
    rtl?: boolean;
}): {
    views: FlowPiece[];
    height: number;
    anchors: Map<string, number>;
    firstBaseline: number | null;
    lines: number;
    slots: Record<string, SlotBox>;
    widest: number;
};
