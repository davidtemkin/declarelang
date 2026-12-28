import { type InputSink, type InputWants } from "../backend.js";
import { type Handle } from "./store.js";
import { type Template } from "./template.js";
/** Does `t` scroll: its own value, else its class's (an App's page scrolls by default)? */
export declare const scrollsAxis: (t: Template) => boolean;
export declare function takesPointer(t: Template): boolean;
export declare function claimsPlatform(t: Template): boolean;
/** What `t`'s handlers claim of the platform (backend.ts InputWants). */
export declare function wantsOf(t: Template): InputWants;
export declare function hoveredOf(h: Handle): boolean;
export declare function pressedOf(h: Handle): boolean;
/** Does `h` take the pointer now: what its template declares, or a scroll axis, a link or a tooltip it holds now
 *  (main's $takesPointer, read at the time). */
export declare function takesPointerNow(h: Handle): boolean;
/** `h`'s input wired again: a scroll axis, a link or a tooltip given or taken away after it was shown (main's
 *  $rewireInput). */
export declare function rewireInput(h: Handle): void;
export declare function followThrough(h: Handle, f: (href: string) => void): void;
/** The sink for `h`: its handler, with one plain event argument, then the settle. */
export declare function sinkOf(h: Handle): InputSink;
