import type { Literal, AttrDecl } from "./parser.js";
import type { Pos } from "./errors.js";
import { type AttrType } from "./value.js";
/** A literal's value: the one the compile shipped, or the written form coerced
 *  by the slot's type (a routed tree carries it wherever a literal stayed as
 *  written). */
export declare function literalValue(v: Literal, type: AttrType | null | undefined, where: string, pos: Pos, unchecked?: boolean): unknown;
/** A declaration's starting value (undefined: none — the slot starts
 *  undefined, or a `{ }` default stands as its rule). */
export declare function declDefault(d: AttrDecl, owner: string): unknown;
/** A bare `[ … ]` literal on an array slot, materialized: plain values —
 *  numbers, strings, booleans, null, colors — frozen, because a bare literal
 *  is set once and the value the slot holds is not something a later push
 *  should appear to change. check.ts vetted the item kinds. */
export declare function literalList(items: readonly Literal[]): readonly unknown[];
