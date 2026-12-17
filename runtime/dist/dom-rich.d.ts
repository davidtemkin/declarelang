import { type RichNode, type SlotBox } from "./backend.js";
/** The surface state a rich flow owns: the one flowing content element, the
 *  observer watching its height, and the two callbacks the flow reports
 *  through. Implemented by DomSurface (dom-backend.ts). */
export interface RichHost {
    readonly element: HTMLElement;
    richEl: HTMLDivElement | null;
    richObserver: ResizeObserver | null;
    onRichResize: ((height: number) => void) | undefined;
    onRichSlots: ((boxes: Record<string, SlotBox>) => void) | undefined;
    /** dom-backend's coalesced iOS selectable-region refresh (module state there). */
    refreshSelectable(el: HTMLElement): void;
}
/** This backend places inline views: `setRichContent` emits one inline-block
 *  placeholder per slot and reads back where the browser put it. */
export declare const richInlineSlots = true;
/** This backend's flow lays out a whole document — lists, quotes, rules, code
 *  boxes and tables as well as paragraphs — as one flowing region (RichNode). */
export declare const richBlocks = true;
/** Scroll a heading of the flow into view — where a reveal to its anchor lands
 *  (location.md §0.5). The heading is a real element in the flow
 *  (setRichContent tagged it with `data-anchor`); scroll IT. Missing ⇒ the
 *  flow hasn't rendered that heading yet (held intent, retried later). */
export declare function revealRichAnchor(h: RichHost, slug: string, inset: number): boolean;
/** Read back every slot placeholder's box, in flow-local coordinates, and
 *  publish the geometry fact. `offsetLeft`/`offsetTop` rather than a client
 *  rect ON PURPOSE: they are LAYOUT coordinates, so an ancestor `scale` (a CSS
 *  transform) cannot scale the numbers the model then places views with. They
 *  are summed up the offsetParent chain to the host (`position: absolute`, so
 *  always in it): a placeholder in a list item has the item as its parent.
 *  Called where a layout has already been forced (right after the height read,
 *  and from the ResizeObserver) — never forcing one of its own. */
export declare function measureRichSlots(h: RichHost): void;
/** The first baseline and the widest line's right edge, off the laid-out flow
 *  (flow-local LAYOUT coordinates — an ancestor `scale` is divided back out of
 *  the line rects, which are client coordinates). */
export declare function richMetrics(h: RichHost): {
    firstBaseline: number | null;
    widest: number;
};
/** Width-only follow-up to setRichContent: the host takes the new width and
 *  the browser re-wraps what it holds — nothing in a flow's content depends on
 *  its width. Answers the flowed height, and republishes the slots (the same
 *  forced layout). */
export declare function setRichWidth(h: RichHost, width: number): number;
/** Clamp the flow to `maxLines` (0 lifts the clamp), and answer its new height.
 *
 *  `-webkit-line-clamp` on the flow HOST rather than on a block: the host is
 *  one `-webkit-box` and a clamp there counts lines ACROSS its block children,
 *  which is the cross-block semantics the model wants and not the usual use of
 *  the property. Measured on the probe flow: 209px unclamped, 126px at five
 *  lines, 81px at three, later blocks gone. The browser ends the last kept line
 *  with its own ellipsis, because it is the one that wrapped it. */
export declare function setRichClamp(h: RichHost, maxLines: number): number;
/** Native rich-text flow (RichText). Build ONE flowing content element — a block
 *  per RichBlock (real `<p>`/`<h*>` for a11y), inline runs in NORMAL flow (a
 *  `<span>`/`<code>`) — so the browser wraps, aligns baselines, and lets the user
 *  select/copy/find contiguously. Returns the measured (flowed) height. */
export declare function setRichContent(h: RichHost, blocks: readonly RichNode[], selectable: boolean, width: number, onResize: (height: number) => void, onLink: (href: string) => void, onSlots?: (boxes: Record<string, SlotBox>) => void, linkBase?: string | null): number;
