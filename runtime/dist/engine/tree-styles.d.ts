import { type Handle } from "./store.js";
/** The text fields a style can set: a run's (TextStyle). */
export declare const STYLE_FIELDS: readonly ["fontFamily", "fontSize", "fontWeight", "italic", "letterSpacing", "lineHeight", "textColor", "textShadow", "textTransform", "smallCaps", "numeralStyle", "numeralWidth", "slashedZero", "textFill", "textStroke", "underline", "strike"];
/** A style instance's fields, as a record of the ones it sets (tracked). */
export declare function styleRecord(s: Handle): Record<string, unknown>;
/** Is `m` a style: an instance of a class that extends Style? */
export declare function isStyle(m: Handle): boolean;
/** The style in reach of `h` named `name` — by its member name or its class's — the nearest view
 *  first, and within a view its last such member; undefined where none is. Asked only for a name
 *  a run of text names, so a text that names none reads no style. */
export declare function styleInReach(h: Handle, name: string): Record<string, unknown> | undefined;
