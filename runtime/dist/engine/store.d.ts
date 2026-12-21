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
/** A new handle for `t`, under `parent`, its block at `cellBase`. */
/** Every class an instance has been made of (tooling: the boot check's classes never built). */
export declare const MADE_CLASSES: Set<import("./describe.js").ClassDesc>;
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
export declare function forgetEverywhere(h: Handle): void;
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
