import { type Handle } from "./store.js";
export declare function contentCell(h: Handle): number;
/** The run length `h`'s pass reported along `size` (tracked), null — it has none (its arrangement is
 *  chosen by the size it is given: a ResponsiveLayout's) — or undefined: nothing reported. */
export declare function reportedLength(h: Handle, size: "width" | "height"): number | null | undefined;
/** Arrange `h`'s children by the SimpleLayout member `m`, as a rule of `h`'s. */
export declare function bindStackPass(h: Handle, m: Handle): void;
/** SimpleLayout's place() (classes/simple-layout.ts): the run as a layout's boxes — one per laid
 *  child, by index — and the length its view holds when it sizes a child along the flow. What a
 *  subclass's `super.place()` answers, and what the place pass writes for it. */
export declare function stackBoxes(m: Handle): unknown;
/** The kernel's stack aligned `h`'s children across the flow and is let go (an alignment or axis
 *  written at run time): each laid child's own cross place — its template's, the kernel never wrote
 *  over a use site's — is what the pass gives back when it no longer aligns. */
export declare function stackLetGo(h: Handle, cross: "x" | "y"): void;
/** Does `h`'s parent's run size `h` along `size` as things stand (a child of a stack whose flow is that
 *  axis, flexing or shrinking now)? Its own measured size then stands aside. */
export declare function sizedByRun(h: Handle, size: "width" | "height"): boolean;
/** Does the run size `h` along `size` for good — `flexes` (true, or a weight) or `shrinks` written as a literal, with
 *  no rule or State of its own to change it? A view that may stop flexing keeps its own measure,
 *  which the run suspends while it flexes (place-pass.ts takeSlot). */
export declare function sizedByRunForGood(h: Handle, size: "width" | "height"): boolean;
/** A pass of `h`'s (a place() of a layout's own: place-pass.ts) reports its content length along
 *  `size` (undefined: none), waking the view's content size's readers when it moves. */
export declare function report(h: Handle, size: "width" | "height", len: number | null | undefined): void;
/** Forget `h`'s report (its discard). */
export declare function forgetReport(h: Handle): void;
