/** A Text's alignment on the page: `start` and `end` by the run's direction,
 *  `left`, `center` and `right` as written. */
export declare function physicalAlign(a: string, dir: "ltr" | "rtl"): "left" | "center" | "right";
/** A `direction` as the renderers write it: `leftToRight` is "ltr", `rightToLeft` "rtl"; "auto"
 *  and "inherit" as they are. (The CSS words are the renderers'; a program writes the words.) */
export declare function cssDirection(d: unknown): "ltr" | "rtl" | "auto" | "inherit";
/** The direction a language is written in: right to left for Arabic, Hebrew, Persian, Urdu and
 *  the others Intl knows, else left to right. */
export declare function languageDirection(lang: unknown): "leftToRight" | "rightToLeft";
/** The base direction a Text's run is laid out in: its own `direction`, else
 *  the nearest ancestor's, else its language's; "auto" reads the first strong letter of the text. */
export declare function runDirection(t: {
    text?: unknown;
    direction?: string;
    parent?: unknown;
}, rootDefault?: "ltr" | "rtl"): "ltr" | "rtl";
