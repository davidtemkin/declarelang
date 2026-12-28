import { type Handle } from "./store.js";
import type { Template } from "./template.js";
/** The boot's template-by-name (boot.ts), as createView has it. */
export declare function provideAdjustTemplates(f: (tag: string, root: Handle) => Template): void;
declare const ADJUSTMENT: unique symbol;
/** What `theme.adjusted(changes)` computes: the theme it starts from and the changes, nothing made. */
export interface Adjustment {
    readonly [ADJUSTMENT]: true;
    readonly base: Handle;
    readonly changes: Readonly<Record<string, unknown>> | null;
}
export declare const isAdjustment: (v: unknown) => v is Adjustment;
/** `theme.adjusted(changes)`: the adjustment, a plain value. */
export declare function adjusted(theme: unknown, changes: Record<string, unknown> | null | undefined): Adjustment;
/** The copy an adjustment lands as, in `owner`'s `name`: made the first time, kept and refilled after. */
export declare function materialize(owner: Handle, name: string, a: Adjustment): unknown;
/** The setter of an attribute declared with a Theme type: an adjustment lands as its copy, anything
 *  else as itself (held as the attribute's own value, its readers woken when it changes). */
export declare function themeSetter(name: string): (h: Handle, v: unknown) => void;
export {};
