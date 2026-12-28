import { type Handle } from "./store.js";
import { type Template } from "./template.js";
/** The member that is `h`'s layout, or -1. */
export declare function layoutMember(h: Handle): Handle;
/** View's own rule: arrange `h`'s children by its layout member, if it has one. */
export declare function bindLayout(h: Handle): void;
/** A list that windows now (window.ts): its layout stands aside — the window places its rows. */
export declare function suspendLayout(h: Handle): void;
/** …and arranges the list again once it no longer does (bound now, if it never was). */
export declare function resumeLayout(h: Handle): void;
export declare function mayFlex(t: Template): boolean;
/** Does the SimpleLayout `m` line its children up on `axis`, at the center or the end of its view? */
export declare function alignsAcross(m: Handle, axis: "x" | "y"): boolean;
/** …and is `c` one it places there (not one placed by its own use, held, or left out)? */
export declare const placesAcross: (c: Handle, axis: "x" | "y") => boolean;
/** The room `m` centers or ends its children in: `h`'s own size, though a formula of its own takes it from
 *  their sizes (`Math.max(104, this.contentWidth)`) — only their places are found in it. Not one whose
 *  formula reads such a place: that would go round. */
export declare function roomAcross(h: Handle, size: "width" | "height"): boolean;
/** `h`'s children changed: its stack is laid again over the new ones. */
export declare function layoutKidsChanged(h: Handle): void;
/** The axis `h`'s parent's SimpleLayout runs along (a child its run may size: stack-pass.ts), or
 *  null. */
export declare function runAxisOf(h: Handle): string | null;
/** Hold `c`'s `slot` from its parent's layout, or give it back: the layout lays its children again. */
export declare function holdPlace(c: Handle, slot: string, on: boolean): void;
/** Drop `h`'s stack (its discard). */
export declare function forgetLayout(h: Handle): void;
/** WHO PLACES A CHILD (layout-ownership.md §1–§2): the arranger that places `c`'s position `slot`
 *  now — named as main names it, `App's SimpleLayout` — or null. A script may not write what its
 *  parent's layout places while it arranges the child (objects.ts refuses it, in main's words). A
 *  SimpleLayout places its axis, and its cross axis when it aligns; a layout of `place()` what its
 *  last answer gave. Not a child the layout leaves (`ignoreLayout`, painting elsewhere, a place an
 *  Animator holds), nor a windowed list's rows (the window's). */
export declare function arrangedBy(c: Handle, slot: string): string | null;
/** A script stopped `h`'s arrangement (`layout = null` at run time): its passes run no more, the
 *  kernel's stack is let go, what it took — a size it gave in place of a child's own measure —
 *  goes back, and the places it gave stay as they were, the children's own now (main's uninstall).
 *  The view's `layout` reads null from then. */
export declare function cancelLayout(h: Handle): void;
