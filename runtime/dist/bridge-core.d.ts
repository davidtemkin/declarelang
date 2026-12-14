import type { Node } from "./view-types.js";
/** Resolve a dotted inspect path (`app.col.opts`, `app.col.3`) to the node.
 *  Returns null (never throws) on a miss — the caller owns the message. A step
 *  is a member's name, a child's index, or what a view says — its label, its
 *  accessible name or its text (`app.seg.Two`), quoted when it holds a dot or a
 *  space (`app.menu."Save As…"`). */
/** A view a script's lookup can neither find nor be stopped by: it takes no
 *  presses (pointerEvents "none", here or above) and holds nothing the semantic
 *  tree reads (no role, no text) — chrome such as the focus ring. Its motion
 *  never explains a lookup that failed. */
export declare function lookupBlind(o: object): boolean;
export declare function find(root: Node, path: string): Node | null;
/** What a page-API call was handed where it takes a path or a view — named
 *  with the call that turns it into the right thing. */
export declare function pathArgIs(v: unknown): string;
/** Where a path is ambiguous: the first step that names two or more views
 *  alike (said), with their addresses — what a tool says instead of "no node",
 *  as a strict locator names its matches. Null when the path is not. */
export declare function ambiguity(root: Node, path: string): {
    at: string;
    step: string;
    matches: string[];
} | null;
/** Make an attribute value JSON-safe for transport (the InspectNode is API,
 *  §2.2 — it crosses the CDP boundary to verify and any agent). A raw own-value
 *  can be a function, a class instance, or a datapath CURSOR whose `.data`
 *  cycles back through the tree — puppeteer's structured clone silently yields
 *  `undefined` for the whole node on a cycle, which broke driving any
 *  data-bound (replicated) view. So we reduce to primitives, plain arrays, and
 *  plain objects (depth- and cycle-guarded); anything else becomes a short tag. */
export declare function safeAttr(v: unknown, depth?: number, seen?: Set<unknown>): unknown;
export declare function intersectBox(a: {
    x: number;
    y: number;
    width: number;
    height: number;
}, b: {
    x: number;
    y: number;
    width: number;
    height: number;
}): {
    x: number;
    y: number;
    width: number;
    height: number;
};
/** WHY the point resolved the way it did — the hit walk's own decisions, in
 *  order: what it descended into, what it skipped and for which reason, and
 *  what finally took the point.
 *
 *  `pickAt` answers *what*, which is enough when the answer is right and
 *  useless when it is wrong. Every interaction bug of the 2026-07 run was a
 *  disagreement between where a view PAINTS and where the walk THINKS it is —
 *  a scroll term missing from the transform, a cursor-following dot silently
 *  occluding the page, chrome stranded in the wrong parent — and each cost
 *  hours of inference from the outside because nothing could be asked directly.
 *
 *  The narration is produced by instrumenting THE walk (interaction.ts
 *  traceHitAt), so it can never drift from the router's real answer, and it is
 *  backend-neutral: the same question, identically answered, over the DOM
 *  bridge, the canvas host, and the native control channel's `eval`. Takes a
 *  point in the root's viewport, like `pickAt`. `pierce` defaults false —
 *  the router's own rule — so a pointer-transparent view reports as skipped
 *  rather than silently being the answer. */
export declare function explainHit(root: Node, x: number, y: number, pierce?: boolean): {
    hit: string | null;
    steps: {
        path: string;
        kind: string;
        why: string;
        x: number;
        y: number;
    }[];
};
/** explainKey with every view named by its path, for the bridge and a script. */
export declare function explainKey(key: string): {
    key: string;
    focus: string | null;
    takenBy: string | null;
    steps: {
        path: string | null;
        says: string;
        takes: string;
    }[];
} | {
    error: string;
};
/** One line per bridge call — what it answers and the shape it takes. */
export declare const BRIDGE_HELP: Record<string, string>;
