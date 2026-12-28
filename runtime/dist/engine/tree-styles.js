// engine/tree-styles — the styles a run of rich text can wear (style.md Part V.1): instances of a
// class extending `Style`, placed in the tree. A `<span class='keyword'>` wears the nearest one
// in reach — a member of the rich text itself, or of a view above it — named `keyword`, or whose
// class is named so (`class Keyword extends Style`). A style reads the theme where it is, so its
// fields are read as the run is built, and a change to one restyles the run.
import { tmplOf, parentOf } from "./store.js";
import { membersOf } from "./build.js";
import { read } from "./values.js";
import { descends } from "./describe.js";
/** The text fields a style can set: a run's (TextStyle). */
export const STYLE_FIELDS = ["fontFamily", "fontSize", "fontWeight", "italic", "letterSpacing", "lineHeight", "textColor", "textShadow",
    "textTransform", "smallCaps", "numeralStyle", "numeralWidth", "slashedZero", "textFill", "textStroke", "underline", "strike"];
/** A style instance's fields, as a record of the ones it sets (tracked). */
export function styleRecord(s) {
    const rec = {};
    for (const f of STYLE_FIELDS) {
        const v = read(s, f);
        if (v != null)
            rec[f] = v;
    }
    return rec;
}
/** Is `m` a style: an instance of a class that extends Style? */
export function isStyle(m) {
    const t = tmplOf[m];
    return t !== undefined && descends(t.cls, "Style");
}
/** The style in reach of `h` named `name` — by its member name or its class's — the nearest view
 *  first, and within a view its last such member; undefined where none is. Asked only for a name
 *  a run of text names, so a text that names none reads no style. */
export function styleInReach(h, name) {
    for (let x = h; x >= 0; x = parentOf[x]) {
        const ms = membersOf(x);
        for (let i = ms.length - 1; i >= 0; i--) {
            const m = ms[i];
            if (!isStyle(m))
                continue;
            const t = tmplOf[m];
            if (t.tag === name || t.name === name)
                return styleRecord(m);
        }
    }
    return undefined;
}
//# sourceMappingURL=tree-styles.js.map