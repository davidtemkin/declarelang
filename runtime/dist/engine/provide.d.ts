import { type Handle } from "./store.js";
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
/** THE FACE: the provided values every run of text reads, with their defaults (a Text, a field). */
export declare const FACE: readonly (readonly [string, unknown])[];
/** Forget what `h` provides (its discard). */
export declare function forgetProvisions(h: Handle): void;
