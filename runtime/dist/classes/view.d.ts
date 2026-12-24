import { type Template } from "../engine/template.js";
import { type Handle } from "../engine/store.js";
/** Does this build carry the accessibility layer (build-flags.d.ts: off, by `accessibility = false`)? */
/** The room inside `h`'s padding along an axis (tracked): what its children's percentages and
 *  alignments are taken from. Not floored: an unpadded box is its size as written. */
export declare function contentBox(h: Handle, axis: "width" | "height"): number;
/** `h`'s footprint: the box its own transform makes of it, relative to its place — where it
 *  starts (`x`, `y`, the lead) and how far it reaches (`width`, `height`). Its plain box when it is
 *  not transformed. (The kernel's footprint_of, for the JavaScript that arranges.) */
export declare function footprintOf(h: Handle): {
    x: number;
    y: number;
    width: number;
    height: number;
};
/** What `h` holds along `size`, with nothing in it giving way: the run its layout reported (a run
 *  that sizes a child), else its visible children's furthest edge — a child sized from it left out,
 *  one placed from it counted at its size — plus its padding on both sides. */
export declare function contentOf(h: Handle, size: "width" | "height"): number;
/** Can `h` hold a direction other than `inherit`? */
export declare function directsItself(h: Handle): boolean;
/** A run's walk subscribes once to the script's direction writes. */
export declare function trackDirections(): void;
export declare const View: import("../engine/describe.js").ClassDesc;
/** The template a class name builds in a running program (engine/boot.ts provides it: View is
 *  loaded before the boot that runs programs, and imports none of it). */
declare let templateFor: ((tag: string, root: Handle, named: boolean) => Template) | null;
export declare function provideTemplateFor(f: typeof templateFor): void;
/** `tag` made in `h` now, with `props` written: shown at once if `h` is. */
/** What a rich text's inline views are built through (engine/boot.ts: a tag's element lowered in
 *  the running program, and the program's classes as a tag reads them). */
declare let elementTemplate: ((el: import("../parser.js").Element, root: Handle) => Template) | null;
declare let tagClasses: ((root: Handle) => import("../inline-tags.js").TagClasses | null) | null;
export declare function provideInlineSupport(t: typeof elementTemplate, c: typeof tagClasses): void;
export declare const tagClassesFor: (h: Handle) => import("../inline-tags.js").TagClasses | null;
/** An INLINE VIEW of `cls` in rich text `h`: the tag is its use site — its attributes join the
 *  class's attribute merge as the leaf-most layer, so `<Box width='120'/>` means `Box [ width = 120 ]`
 *  and a class body's rule on that slot never installs — and it wears the run's face (`provides`)
 *  from before its first rule runs. */
export declare function createInline(h: Handle, cls: string, attrs: readonly import("../parser.js").Attr[], provides: Record<string, unknown>): Handle;
/** `named`: the program's own call, which may name only what it is found to use (engine/lower.ts mayMake);
 *  the runtime's (a rich text's lines) names what its class brought with it. */
export declare function createView(h: Handle, tag: string, props?: Record<string, unknown>, named?: boolean): unknown;
/** The views painting in `h` though declared elsewhere, in the order they arrived (the hit walk's
 *  `$paintGuests`: interaction.ts paints and hits them above `h`'s own children). */
export declare function paintGuestsOf(h: Handle): Handle[];
/** A scroller's host side: each axis it scrolls mirrors the host's offset into the view, and the
 *  user's scroll, start to finish, into `userScrolling` (a write from outside a settle starts one). */
/** What `scrolls` sets beside itself: the flag the kernel reads. */
export declare function scrollsOn(v: unknown): Record<string, unknown>;
/** The person's scroll of `h` started or ended (a pane's, or the page's for the App): `userScrolling`,
 *  a request waiting for content let go, and what waited for the scroll to end. */
export declare function userScrolled(h: Handle, a: boolean): void;
export declare function putScrolls(h: Handle): void;
export declare function provideLeafRole(f: (h: Handle) => string | undefined): void;
/** Where the kernel finds each field it reads on every view: its place in that fixed prefix. */
export declare function kernelViewLayout(): Record<string, number>;
/** Every transform attribute, for a host that writes a view whole (build.ts realize). */
export declare const TRANSFORM_ATTRS: readonly string[];
export declare function provideSemanticsMarked(f: (h: Handle) => void): void;
export {};
