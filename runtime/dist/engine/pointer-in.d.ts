/** The pointer facts of a program in a box (a page's embedded program, an island's tenant): where it
 *  is in the box's own units — through any transform the box is under (a scaled window) — whether it
 *  hovers, is down, is over text; a finger's quick tap held pressed a moment (noteFinger). Returns
 *  the way to stop: a release is heard at the window, which outlives the program. */
export declare function wirePointerIn(app: Record<string, unknown>, host: HTMLElement): () => void;
