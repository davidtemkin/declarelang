import { type Handle } from "./store.js";
/** The page's annotations (the DOM renderer only): installed once per document. */
export declare function wireSemantics(doc: Document, viewLeaf: unknown): void;
/** A mark set after the view was shown (a label written later, hidden from a screen reader): the
 *  annotator takes the view then. */
export declare function marked(h: Handle): void;
