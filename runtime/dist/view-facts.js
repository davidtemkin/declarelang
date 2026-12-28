// view-facts — what the runtime's services ask of the runtime that holds the program's views.
//
// The services — focus, keys, overlays and outside presses, the clipboard, dropped files, commands,
// semantics, tooltips — sit above the runtime. They work on the program's views as script sees them
// (a view's attributes, `parent`, `children`, `$root`), and ask the runtime only the few things
// script cannot: whether a thing is a view, which of its attributes the program sets, a provided
// value, its place in a list, a name for a message; and they fire a view's handlers. The runtime
// (engine/facts.ts) gives the answers once, at boot.
//
// The other direction is here too: a service registers a hook (what focus does when a view goes,
// what a key no handler took does), and the runtime calls it at that moment.
const NONE = {
    isView: () => false, isNode: () => false, fire: () => { }, handles: () => false, label: () => "?", onDiscard: () => { },
    isSet: () => false, ownerOf: () => null, provided: (_v, _n, _t, d) => d, rowIndex: () => -1, listed: () => null, named: () => null,
};
let F = NONE;
/** The runtime gives its answers (once, at boot). */
export function provideViewFacts(f) { F = f; }
export const isView = (n) => F.isView(n);
export const isNode = (n) => F.isNode(n);
export const fireEvent = (n, event, ...args) => F.fire(n, event, args);
export const handles = (n, event) => F.handles(n, event);
export const nodeLabel = (n) => F.label(n);
export const authoredNameOf = (n) => F.named(n);
export const onDiscard = (n, fn) => F.onDiscard(n, fn);
export const isSet = (v, name) => F.isSet(v, name);
export const ownerOf = (v, name) => F.ownerOf(v, name);
export const providedRead = (v, name, tracked, dflt) => F.provided(v, name, tracked, dflt);
export const readRowIndex = (v) => F.rowIndex(v);
export const recordsListed = (v) => F.listed(v);
/** `v`'s element on the DOM, or null. */
export const elementOfView = (v) => (F.element !== undefined ? F.element(v) : v.$surface?.element ?? null);
/** The element that holds `v`'s DOM focus: the <a> a link view is read through, else its own. */
export const focusElementOfView = (v) => (F.focusElement !== undefined ? F.focusElement(v) : v.$surface?.linkEl ?? elementOfView(v));
/** Write `v`'s annotations (its role, name, states) on its element. */
export const writeSemantics = (v, attrs) => {
    if (F.setSemantics !== undefined)
        F.setSemantics(v, attrs);
    else
        v.$surface?.setSemantics?.(attrs);
};
/** Is `v` a list's row? */
export const isReplica = (v) => F.rowIndex(v) >= 0;
/** `v`'s parent when that is a view (else null): the walk most services make up the tree. */
export function viewParent(v) {
    const p = v.parent;
    return isView(p) ? p : null;
}
// ── hooks: a service's, called by the runtime ────────────────────────────────────────────────
/** Focus: a view is about to be discarded (the runtime calls `focusLeaving` first). */
let focusDiscard = null;
export function setFocusDiscardHook(fn) { focusDiscard = fn; }
export function focusLeaving(v) { focusDiscard?.(v); }
/** Focus: the default for a key no handler of the view took (the base `onKeyDown`). */
let keyDefault = null;
export function setKeyDefaultHook(fn) { keyDefault = fn; }
export function keyDefaulted(v, e) { keyDefault?.(v, e); }
/** Semantics: annotate a view that was shown (its role, name and state, for assistive technology). */
let annotator = null;
export function provideAnnotator(fn) { annotator = fn; }
export function annotate(v) { annotator?.(v); }
// ── focus facts: noted by the focus service, read by the runtime ─────────────────────────────
/** Where focus is (the runtime's `focused` and `containsFocus` facts follow it). */
let focusedNote = () => { };
export function provideFocusedNote(fn) { focusedNote = fn; }
export function noteFocused(now, byKeyboard = false) { focusedNote(now, byKeyboard); }
/** The focus outline's geometry (the App's `focusGeometry`). */
let geometryNote = () => { };
export function provideGeometryNote(fn) { geometryNote = fn; }
export function noteFocusGeometry(g) { geometryNote(g); }
/** Focus asks to be told when the outline's geometry is first wanted. */
let geometryDemand = null;
export function provideGeometryDemand(fn) { geometryDemand = fn; }
export function geometryWanted() { if (geometryDemand !== null) {
    const w = geometryDemand;
    geometryDemand = null;
    w();
} }
/** Is a view drawn: shown, or still on its way out? `visible` reads as what the program last asked for,
 *  so one that is leaving (engine/exit.ts) reads false while it is still on screen; what lays out,
 *  hit-tests, walks the focus or reads the screen asks this. */
export const drawn = (v) => v.visible === true || v.exiting === true;
/** Does a view itself hide what it holds: neither shown nor on its way out? (A node of no `visible` hides nothing.) */
export const hiddenView = (v) => v.visible === false && v.exiting !== true;
//# sourceMappingURL=view-facts.js.map