import { type Handle } from "./store.js";
import type { Body } from "./template.js";
/** What `h` itself says of the text in it: its `selectable` provision, or undefined. For its surface:
 *  a page's text inherits it (classes/view.ts), so no run looks it up. */
export declare function selectableHere(h: Handle): boolean | undefined;
export declare function provideSelects(f: (h: Handle) => void): void;
/** `h` provides `name` = `v` (a `{ }` provision's latest value, or one its maker hands it: an inline
 *  view wears the face of the run it sits in) to everything below it, and itself. */
export declare function provide(h: Handle, name: string, v: unknown): void;
/** `h`'s template's `{ }` provisions, as rules of its own (its literal ones need nothing), bound
 *  (runProvisions runs them, each in order — unless a read ran it first: a provision reading another of the same view's
 *  (`textColor = { provided("theme").text }`, its theme declared after it) has no answer until
 *  that one has run, so the read runs it (DUE). */
export declare function bindProvisions(h: Handle): void;
export declare function provideFreshen(f: (id: number) => void): void;
/** Run the provisions bound on these instances, in order (build.ts, once their rules are bound too:
 *  a provision reading a rule-computed attribute pulls that rule's first run). */
export declare function runProvisions(made: readonly Handle[]): void;
/** The value of `name` the nearest provider above `h` gives (tracked), or `dflt` when none does. */
export declare function providedAbove(h: Handle, name: string, dflt: unknown): unknown;
/** The value of `name` at `h`: its own provision, else the nearest above it. */
export declare function providedAt(h: Handle, name: string, dflt: unknown): unknown;
/** `@name` at `h` (style.md Part V.3): its own provision, else its own attribute of that name (a
 *  declared value of its own, or one its class has), else the nearest above. The definition of
 *  `name` itself reads from above (the compiler emits `$above` there; a provision being computed
 *  does the same). */
export declare function providedHere(h: Handle, name: string): unknown;
/** The formula of a provided attribute, run as that attribute being worked out (COMPUTING, as a
 *  provision is): `@name` read inside it, also through a method it calls, is the value from above.
 *  Made once, when the template is lowered (lower.ts), for those formulas only; every other
 *  formula runs as it is. */
export declare function computingBody(fn: Body, name: string): Body;
/** A value worked out once at `h` and read by many (a theme's text face): held as a provision of
 *  `h`'s own is, by a rule made at its first read, and gone with `h`. `name` is no program's (`$…`). */
export declare function sharedAt(h: Handle, name: string, work: () => unknown): unknown;
/** Is text at `h` the system's own: does a view above it (a Control, a Menu) say `systemText`? */
export declare const systemText: (h: Handle) => boolean;
/** The theme in force above `h` (the text face's fallback, theme-face.ts). */
export declare function themeAbove(h: Handle): unknown;
/** THE FACE: the provided values every run of text reads, with their defaults (a Text, a field). */
export declare const FACE: readonly (readonly [string, unknown])[];
/** A face name's default at `h`, for a view whose class does not declare it: what a run of text
 *  there would take — the theme's body role, else the face's own default (FACE). Undefined for
 *  any other name. */
export declare function faceDefault(h: Handle, name: string): unknown;
/** Forget what `h` provides (its discard). */
export declare function forgetProvisions(h: Handle): void;
