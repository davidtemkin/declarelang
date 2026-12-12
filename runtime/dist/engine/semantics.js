// engine/semantics — what assistive technology is given, on the DOM renderer: the runtime's own
// annotator (semantics-dom.ts: a role and its aria states on each element, real focus, a modal's
// inert surroundings, a screen reader's press) over the engine's views. It reads views through the
// facades; the engine answers which element is a view's (engine/facts.ts) and hands it each view
// that can be read, as it is shown.
//
// WHICH VIEWS: one a role, a name, a hidden mark, a link, a scroll axis or a tab order makes
// readable — decided per template once (a list's ten thousand plain rows cost nothing), then by
// the view's own role at its show.
import { installDomSemantics, provideAnnotationSharing, annotateOnItsOwn } from "../semantics-dom.js";
import { rowHomeOf, readsNothingOfRow, rowOf, onRowChanged } from "./plans.js";
import { annotate } from "../view-facts.js";
import { roleOf } from "../semantics.js";
import { whenShown, shown, RD } from "./host.js";
import { tmplOf, alive, onForget } from "./store.js";
import { descends } from "./describe.js";
import { value } from "./values.js";
import { objectOf, handleOf } from "./objects.js";
import { untracked } from "../reactive.js";
import { provideSemanticsMarked } from "../classes/view.js";
const MARKS = ["accessibilityRole", "accessibilityLabel", "accessibilityHidden", "link", "scrolls"];
/** Can a view of `t` ever be read? (a role or a mark it writes or computes, its class's role, a
 *  leaf role of its kind, a tab order) */
const MAY = new WeakMap();
function mayBeRead(t) {
    let m = MAY.get(t);
    if (m !== undefined)
        return m;
    const cls = t.cls;
    m = cls.family === "view" && (MARKS.some((a) => t.written.has(a) || t.rules.some((r) => r.attr === a))
        || cls.attrs.accessibilityRole?.def !== "none"
        // (a leaf role of its own kind — an image, a document, a field; a Text's names its container)
        || cls.methods.$leafRole !== undefined && cls.methods.$leafRole !== VIEW_LEAF && !descends(cls, "Text")
        || t.methods.has("tabOrder") || cls.methods.tabOrder !== undefined);
    MAY.set(t, m);
    return m;
}
let VIEW_LEAF = null;
/** Is `h` read now: a role, a label, hidden, a link, a scroller, a tab order? */
function readable(h) {
    const v = objectOf(h);
    return untracked(() => roleOf(v) !== "none" || value(h, "accessibilityLabel") !== "" || value(h, "accessibilityHidden") === true
        || value(h, "link") !== "" || (value(h, "scrolls") ?? "none") !== "none" || typeof v.tabOrder === "function");
}
/** The rows whose views follow a leader's annotations, and those views: a write in one of them makes
 *  them their own (plans.ts onRowChanged). */
const SHARING_ROWS = new Map();
const rowWritten = (row) => {
    const set = SHARING_ROWS.get(row);
    if (set === undefined)
        return;
    SHARING_ROWS.delete(row);
    for (const v of [...set])
        annotateOnItsOwn(v);
    if (SHARING_ROWS.size === 0)
        onRowChanged(null);
};
// (a row taken down takes its entry: its handle may be the next row's)
onForget((h) => { if (SHARING_ROWS.size !== 0)
    SHARING_ROWS.delete(h); });
let wired = false;
/** The page's annotations (the DOM renderer only): installed once per document. */
export function wireSemantics(doc, viewLeaf) {
    if (wired || RD?.elementOf === undefined)
        return;
    wired = true;
    VIEW_LEAF = viewLeaf;
    provideSemanticsMarked((h) => marked(h));
    installDomSemantics(doc);
    // a list's rows share their annotations by the row plans' own rule (semantics-dom.ts)
    provideAnnotationSharing({
        key: (v) => rowHomeOf(handleOf(v)),
        rowFree: (rule, v) => readsNothingOfRow(rule.id, handleOf(v)),
        following: (v, on) => {
            const row = rowOf(handleOf(v));
            if (row < 0)
                return;
            let set = SHARING_ROWS.get(row);
            if (on) {
                if (set === undefined)
                    SHARING_ROWS.set(row, (set = new Set()));
                set.add(v);
            }
            else if (set !== undefined) {
                set.delete(v);
                if (set.size === 0)
                    SHARING_ROWS.delete(row);
            }
            onRowChanged(SHARING_ROWS.size > 0 ? rowWritten : null);
        },
    });
    whenShown((h) => { const t = tmplOf[h]; if (t !== undefined && mayBeRead(t) && readable(h))
        annotate(objectOf(h)); });
}
/** A mark set after the view was shown (a label written later, hidden from a screen reader): the
 *  annotator takes the view then. */
export function marked(h) {
    if (!wired || !alive(h) || !shown(h))
        return;
    if (readable(h))
        annotate(objectOf(h));
}
//# sourceMappingURL=semantics.js.map