import type { ScrollValue } from "./scroll-value.js";
export declare const FOLLOWS: ScrollValue;
export declare const IGNORES: ScrollValue;
/** A literal's value (literal-parse): the bare tokens. */
export declare function scrollToken(name: string): ScrollValue | null;
