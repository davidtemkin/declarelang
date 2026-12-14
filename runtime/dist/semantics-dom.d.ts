import type { View } from "./view-types.js";
import { Constraint } from "./reactive.js";
/** What a runtime answers for sharing (engine/semantics.ts). */
export interface AnnotationSharing {
    /** what `v` shares by (its template's entry in its list), or null: it shares with nothing */
    key(v: View): object | null;
    /** did the rule, run for `v`, read nothing of `v`'s own row? */
    rowFree(rule: Constraint, v: View): boolean;
    /** `v` follows its leader now / no longer */
    following(v: View, on: boolean): void;
}
export declare function provideAnnotationSharing(s: AnnotationSharing | null): void;
/** `v` follows no longer (its row was written, it took the focus, its leader went): a rule of its own. */
export declare function annotateOnItsOwn(v: View): void;
/** Install the DOM realization for this document — once, by the DOM backend. */
export declare function installDomSemantics(doc: Document): void;
/** For tests: how many views wait for their rule now. */
export declare function pendingAnnotations(): number;
/** For tests: install every waiting rule now, instead of after the frame. */
export declare function flushAnnotations(): void;
