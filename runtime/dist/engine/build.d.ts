import { type Handle } from "./store.js";
import type { Template } from "./template.js";
export { viewIdOf } from "./store.js";
/** Build `t` under `parent` (-1: a root) in the scope of `classroot`, its subtree with it. `before`
 *  runs once the instance is made and before any rule (a row shown its record). Rules are bound
 *  once the whole subtree stands, then its lists start (each reads its parent's record). `given`: what
 *  its maker sets on it (createView's props), once its rules stand and before its `onInit`; it is live
 *  as this returns, whatever is under way. */
export declare function build(t: Template, parent: Handle, classroot: Handle, before?: (h: Handle) => void, quietInit?: boolean, given?: ((h: Handle) => void) | null): Handle;
/** Is `h` the top of the one build under way — a view arriving on its own, not with a parent? */
export declare const arrivingTop: (h: Handle) => boolean;
/** `h` waits to be built. */
export declare const waitingToBuild: (h: Handle) => boolean;
/** How many views wait to be built (tests, tools). */
export declare const waitingCount: () => number;
/** Build what `h` holds, if it waits (true: it did): made as its make would have, as one build. */
export declare function buildWaiting(h: Handle): boolean;
/** A placed conditional view's State → the instance it was placed in, which reaches the view by
 *  name as it reaches any child placed in it (classes/state.ts names it as it comes and goes). */
export declare const PLACED_IN: (Handle | undefined)[];
/** Does `m` fill an attribute of its owner? */
export declare const fillsAttribute: (m: Handle) => boolean;
/** The instance written in place for `h`'s attribute `name`, or -1. */
export declare const memberFilling: (h: Handle, name: string) => Handle;
/** `k` (built on its own: a State's member, while it is applied) is a member of `owner`; and is no longer. */
/** `k` becomes a member of `owner` (and, given `fills`, the value of that attribute of it: not a
 *  child, as an instance written in place for it is not — the copy adjusted() makes). */
export declare function adoptMember(owner: Handle, k: Handle, fills?: string): void;
export declare function releaseMember(owner: Handle, k: Handle): void;
/** A child built after its parent (`classFor`: replicate.ts startOne) takes its name, as `fill` names a
 *  child it builds. */
export declare function nameBuilt(parent: Handle, scope: Handle, name: string, k: Handle): void;
/** The members of `h` that are not views. */
export declare function membersOf(h: Handle): readonly Handle[];
/** Give `h` and its subtree surfaces, each written whole, under `h`'s parent's surface (or, for
 *  a root, in `host`) — before `before` among its parent's (null: last).
 *
 *  A HIDDEN SUBTREE WAITS (main's deferred DOM): a view below `h` that is not visible gets no
 *  surface, nor does anything in it, until it is shown (realizeWaiting, from its `visible`) — a
 *  menu, a sheet, a phone's bar on a desktop cost nothing until they open. So does `h` itself when
 *  it is hidden and has a parent (a list's row, a view made by script): only a mask's stencil, which
 *  is read while hidden, is made hidden (`evenHidden`). */
export declare function realize(h: Handle, host: HTMLElement | null, before?: Handle | null, evenHidden?: boolean): void;
/** The deferral's counts (engine/deferral.ts reads them, for tests and tools): views whose surface
 *  waited, and views given one under a hidden ancestor (a stencil the renderer reads). */
export declare const DEFERRAL: {
    deferred: number;
    hiddenCame: number;
    stencil: number;
};
/** `h`, shown once and hidden since, is shown again: the views made under it meanwhile come in, in
 *  their places (one under another ancestor still hidden is filed under that one instead). */
export declare function realizeUnder(h: Handle): void;
/** `h` is shown: if its subtree waited for its surfaces, it gets them now, in its place among its
 *  parent's (a parent still waiting itself keeps it waiting with it). A mask's stencil is made while
 *  hidden (`evenHidden`). */
export declare function realizeWaiting(h: Handle, evenHidden?: boolean): void;
/** Take `h` and its subtree down, deepest first. Its presence ends — `onRetire` down the subtree,
 *  children first, while everything is still alive — unless it is only leaving a virtualized
 *  window (`evicted`: its record is still in the list, and a row will show it again). */
export declare function discard(h: Handle, alone?: boolean, evicted?: boolean): void;
/** `onInit` down `h`'s subtree, each view after its children (a re-pointed row arriving at a record
 *  whose membership has not heard it). */
export declare function fireInitTree(h: Handle): void;
/** `onRetire` down `h`'s subtree, children first: its record left the list (a row parked or dropped
 *  after hears no more). */
export declare function retireTree(h: Handle): void;
