import type { Block } from "./md.js";
import { type Ctx, type Laid } from "./rich-text.js";
export { flowRichCanvas, type ImageInfo, type ImageFor, type FlowPiece, type FlowText } from "./rich-flow.js";
/** Open a build's budget: `maxLines` lines (0 = no clamp), nothing dropped yet. */
export declare function startBudget(maxLines: number): void;
/** Whether the build that just ran dropped anything (`RichText.truncated`). */
export declare function budgetTruncated(): boolean;
/** Render a block sequence to a list of stacked child views: consecutive
 *  paragraphs/headings coalesce into ONE native TextFlow (contiguous selection and
 *  baselines), and each list/table/quote/code/rule becomes its own reactive
 *  sub-view. The caller stacks the result with a `yStack`. */
export declare function layoutBlocks(blocks: Block[], width: number, bodyColor: number, ctx: Ctx): Laid[];
