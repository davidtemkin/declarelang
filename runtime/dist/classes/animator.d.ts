import { type Handle } from "../engine/store.js";
/** The view it moves: the `target` it names, or the one its nearest group names (a group's target
 *  is its members' unless one names its own), else the nearest ancestor that is not an animator. */
export declare function targetOf(h: Handle): Handle;
export declare function provideTurn(cls: string, f: {
    turn: (m: Handle, fromRest: boolean) => void;
    ended?: (m: Handle) => void;
}): void;
/** Has `m`'s turn come in a run of its group now going? (A grouped Spring moves only then.) */
export declare function hasTurned(m: Handle): boolean;
/** Is `m` a member of a group (it moves only when its group runs it)? */
export declare const inGroup: (m: Handle) => boolean;
export declare const Animator: import("../engine/describe.js").ClassDesc;
export declare const AnimatorGroup: import("../engine/describe.js").ClassDesc;
