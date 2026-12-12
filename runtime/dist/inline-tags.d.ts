import { type AttrType } from "./value.js";
import type { Attr } from "./parser.js";
import type { Style } from "./prose.js";
/** What a rich text knows of its program's classes (its runtime answers). */
export interface TagClasses {
    /** Is `name` a VIEW class this program declares (never a built-in tag)? */
    declares(name: string): boolean;
    /** The name of the program class `value` is (a class written as a value), or null. */
    nameOf(value: unknown): string | null;
    /** The declared type of `cls.name`, or null when the class has no such attribute. */
    attrType(cls: string, name: string): AttrType | null;
    /** Is `cls.name` read-only (computed, never assignable)? */
    readOnly(cls: string, name: string): boolean;
}
/** The class a tag builds: the one the rich text's `tagViews` map names for it, when that is one of
 *  the program's view classes. The ONE gate that turns a tag into a view — no entry, no view, and the
 *  tag stays the text it is. A tag spelled as one of your classes with no entry is `note`d (said
 *  once, never thrown); an entry naming something else is `refuse`d. */
export declare function classOfTag(tag: string, map: Readonly<Record<string, unknown>> | null | undefined, host: TagClasses, note: (m: string) => void, refuse: (m: string) => void): string | null;
/** A tag's attributes as THE USE SITE of the class's attribute merge: each read as the literal its
 *  slot's declared type expects, vetted first (a refusal under `error` must throw before anything is
 *  built, and nothing a tag says may be quietly dropped). `values`: the plain values that landed (a
 *  percent is absent: it lands as a standing rule); `shape`: which slots the tag claims. */
export declare function vetTagAttrs(tag: string, cls: string, given: Readonly<Record<string, string | true>>, host: TagClasses, refuse: (m: string) => void): {
    attrs: Attr[];
    values: Map<string, unknown>;
    shape: string;
};
/** The five provided face names an inline view inherits from the run it sits in
 *  — so a chip in a heading is heading-sized unless it sets its own size, and
 *  `providedTextStyle()` inside the view answers the run's style. */
export declare function runFace(s: Style, family: string): Record<string, unknown>;
