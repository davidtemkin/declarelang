import type { Template } from "./template.js";
export type Handle = number;
export declare const tmplOf: (Template | undefined)[];
export declare const parentOf: Handle[];
export declare const kids: Handle[][];
export declare const base: number[];
export declare const croot: Handle[];
export declare const side: (Record<string, unknown> | null)[];
export declare const named: (Record<string, Handle> | null)[];
/** Its own named children and members (`this._run.cap` reaches `_run`'s child `cap`): a named
 *  element is reachable from the view it sits in as well as from its scope. */
export declare const ownNamed: (Record<string, Handle> | null)[];
/** A leaf's child list: shared, never written (a view gets its own list when it first has a child). */
export declare const NO_KIDS: readonly Handle[];
/** The name of every class an instance has been made of, and of its bases (tooling: the boot check's
 *  classes never built). Names, not the classes: a program's classes go when it closes. */
export declare const MADE_CLASSES: Set<string>;
/** A new handle for `t`, under `parent`, its block at `cellBase`. */
export declare function takeHandle(t: Template, parent: Handle, cellBase: number, classroot: Handle): Handle;
/** Give `h` back: its tables are emptied, and it is taken again by a later `takeHandle`. */
export declare function releaseHandle(h: Handle): void;
/** The view each view paints in when that is not its parent (View.paintsIn), or undefined: a
 *  view painting elsewhere is no part of its parent's arrangement or its size from its children. */
export declare const PAINTS_IN: (Handle | undefined)[];
export declare const paintsElsewhere: (h: Handle) => boolean;
/** Each view's id in the kernel's view table (build.ts), -1 once it is gone. */
export declare const VIEW_ID: number[];
/** `h`'s id in the kernel's view table, or -1. */
export declare const viewIdOf: (h: Handle) => number;
/** The subtrees being taken down now (build.ts discard), outermost first. */
export declare const GOING: Handle[];
/** Is `h` in a subtree being taken down? */
export declare function going(h: Handle): boolean;
/** The root of `h`'s tree (its program's App). */
export declare function rootOf(h: Handle): Handle;
export declare function alive(h: Handle): boolean;
/** `h`'s own child list, made on its first child (a leaf shares NO_KIDS). */
export declare function ownKids(h: Handle): Handle[];
/** A value of `h`'s that is not a number, set. */
export declare function setSideValue(h: Handle, name: string, v: unknown): void;
export declare function provideCellWriter(f: (cell: number, h: Handle) => void): void;
export declare function ownCell(cell: number, h: Handle, attr?: string): number;
export declare function disownCell(cell: number): void;
export declare function cellHandle(cell: number): Handle;
export declare function cellAttr(cell: number): string | undefined;
/** The cells a view keeps that are none of its attributes' — a Dataset's `value`, held in its store —
 *  by name, for the tools that name what changed (bridge.ts ENGINE_NAMING; a Dataset's module gives
 *  them, when it is in the build). */
declare let HELD_CELLS: ((h: Handle) => Iterable<[string, number]> | undefined) | null;
export declare function provideWindowRows(f: (h: Handle) => number): void;
export declare const windowRows: (h: Handle) => number;
export declare function provideHeldCells(f: typeof HELD_CELLS): void;
export declare const heldCellsOf: (h: Handle) => Iterable<[string, number]> | undefined;
export declare function onForget(f: (h: Handle) => void): void;
export declare function forgetIn(...tables: {
    readonly size: number;
    delete(h: Handle): boolean;
}[]): void;
export declare function forgetAt(...lists: unknown[][]): void;
export declare function forgetEverywhere(h: Handle): void;
/** The seams of engine/exit.ts, which modules aboard only where a program uses them fill as they
 *  load (a matched view's flight, focus leaving a going view, a hand on a motion, a Spring's
 *  entrance). Kept here, in a module that imports nothing: a module that loads before exit.ts in an
 *  import cycle can register. */
export declare const EXIT_SEAMS: {
    flight: ((h: Handle, how: "enter" | "exit") => void) | null;
    landWithin: (h: Handle) => void;
    leaveFocus: ((h: Handle) => void) | null;
    hands: ((m: Handle) => boolean)[];
    springShown: ((m: Handle, again: boolean) => void) | null;
    arrivedWaiting: ((h: Handle) => void) | null;
    /** a drag under way: `h`, or what holds it, is going (engine/input.ts) */
    dragged: ((h: Handle) => void) | null;
};
/** The roots whose first settle has closed: a running app (engine/boot.ts). Before it, everything
 *  simply is where it is; after it, a view's coming and going can move (engine/exit.ts). */
export declare const BOOTED: Set<number>;
/** The views that name an exit whose `visible` was assigned since the last settle closed (classes/view.ts). */
export declare const WISHED: Set<number>;
/** The views that name an animation and were hidden: shown again, they enter (exit.ts). */
export declare const HIDDEN: Set<number>;
/** The views their scroll behavior paints above their siblings (scroll-behavior.ts). */
export declare const ON_TOP: Set<number>;
/** Those raise() brought to the front, above every sibling, one that ignores the scroll too: true, to
 *  the top, and what is made after it comes above it in its turn; false, just beneath one in front. */
export declare const RAISED: Map<number, boolean>;
/** Is a child of `h` lifted by its scroll behavior? Only there does anything paint out of its order. */
export declare function liftsIn(h: Handle): boolean;
/** Does `k`, where one is, paint after the siblings in neither set? (Among those that do, the declared order stands.) */
export declare const inFront: (k: Handle) => boolean;
/** Is a layout's place() running (place-pass.ts)? */
export declare const PLACING: {
    depth: number;
};
/** Attributes a view was given, with a host write, before it was first shown, that its show would not
 *  write of itself — a number its template does not name (a State's override, a Spring's first
 *  target): values.ts write records them, the show writes them (build.ts realize). */
export declare const EARLY: (Set<string> | undefined)[];
/** The view each plain SimpleLayout member's kernel stack arranges (layout.ts install), and what
 *  arranges it again when the member's axis, alignment or reversal is written (values.ts write):
 *  the stack baked the first two in, and reads the third only where it was installed to. */
export declare const STACKS: (Handle | undefined)[];
export declare const RESTACK: ((view: Handle, member: Handle, name: string) => void)[];
/** What re-links a view whose extension moved (values.ts ownExtension; registered by layout.ts and
 *  extent.ts, which load before values.ts finishes in the import cycle). */
export declare const EXT_MOVED: ((h: Handle) => void)[];
export {};
