// engine/facts — the engine's answers to the services (view-facts.ts), and the facts the focus
// and tooltip services keep for the program: where focus is, its outline, the tip to show.
//
// The services hold the program's views as script does (objects.ts objectOf), so each answer
// starts from the object's handle. An answer reads the tables directly; nothing here keeps a record
// per view except what a service asked for (a discard callback, a cell a reader subscribed to).
//
// FOCUS. The focus service notes where focus is (`noteFocused`); the engine holds it as a handle,
// FOCUSED. A view's `focused` and `containsFocus` read it, each subscribing to the view's own focus
// cell, made on the first read: a move touches the cells of the views that lost and gained it and
// of their ancestors, so only their readers run again. The App's `focusedView` and `focusGeometry`
// subscribe to one cell for every move.
import { kernel, trackCell, touchCell, isTracking, untracked, originWanted, noteOrigin } from "../reactive.js";
import { provideViewFacts, provideFocusedNote, provideGeometryNote, geometryWanted, focusLeaving, keyDefaulted } from "../view-facts.js";
import { Tooltips } from "../tooltips.js";
import { initInteraction, geometryMoved, provideFront } from "../interaction.js";
import { trackNode, untrackNode, setChangeDispatcher } from "../change-event.js";
import { tmplOf, parentOf, croot, named, alive, rootOf, onForget, ownCell, ON_TOP, inFront, liftsIn } from "./store.js";
import { RD } from "./host.js";
import { objectOf, objectOrNull, handleOf, callHandler, fireHandler } from "./objects.js";
import { CLASS_RULE_ATTRS } from "./rules.js";
import { providedAt } from "./provide.js";
import { value, provideGeometryMark } from "./values.js";
import { rowIndexOf, recordsListedOf } from "./replicate.js";
import { programSet } from "./setter.js";
const hOf = (n) => handleOf(n);
const handlerName = (event) => "on" + event[0].toUpperCase() + event.slice(1);
// ── a view's name, for messages ──────────────────────────────────────────────────────────────
/** The name `h` was declared by (`row` in `row: View [ … ]`), or null. */
export function authoredName(h) {
    // (the name its template was declared by: a scope's registry holds one view per name, and two
    // parents may each declare a `one`)
    const own = tmplOf[h]?.name;
    if (own != null)
        return own;
    for (const scope of [croot[h], parentOf[h]]) {
        const m = scope >= 0 ? named[scope] : null;
        if (m != null)
            for (const k in m)
                if (m[k] === h)
                    return k;
    }
    return null;
}
/** `app.list.row`: the names from the App down to `h` (its class's name where it has none). */
export function labelOf(h) {
    const parts = [];
    for (let x = h, i = 0; x >= 0 && parentOf[x] >= 0 && i < 12; x = parentOf[x], i++)
        parts.unshift(authoredName(x) ?? (i === 0 ? tmplOf[x].cls.name : "…"));
    return "app" + (parts.length > 0 ? "." + parts.join(".") : "");
}
// ── discard callbacks ────────────────────────────────────────────────────────────────────────
const ON_DISCARD = new Map();
onForget((h) => {
    const fs = ON_DISCARD.get(h);
    if (fs === undefined)
        return;
    ON_DISCARD.delete(h);
    for (const f of fs)
        f();
});
/** `h` is going (build.ts discard, before it is taken down): focus, if it is inside, notes the place. */
export function leaving(h) {
    if (FOCUSED >= 0 && within(FOCUSED, h))
        focusLeaving(objectOf(h));
}
const within = (x, h) => { for (let y = x; y >= 0; y = parentOf[y])
    if (y === h)
        return true; return false; };
// ── the answers ──────────────────────────────────────────────────────────────────────────────
provideViewFacts({
    isView: (n) => { const h = handleOf(n); return h >= 0 && tmplOf[h]?.cls.family === "view"; },
    isNode: (n) => handleOf(n) >= 0,
    fire: (n, event, args) => {
        const h = hOf(n);
        if (!alive(h))
            return;
        const handler = tmplOf[h].handlers.get(handlerName(event));
        if (handler !== undefined && originWanted())
            noteOrigin(`${handlerName(event)} on ${labelOf(h)}`, n);
        if (handler !== undefined) {
            callHandler(handler, h, args);
            return;
        }
        // a key no handler of the view takes: the focus service's default (View's own onKeyDown)
        if (event === "keyDown")
            keyDefaulted(n, args[0]);
    },
    handles: (n, event) => tmplOf[hOf(n)]?.handlers.has(handlerName(event)) === true,
    label: (n) => labelOf(hOf(n)),
    named: (n) => authoredName(hOf(n)),
    onDiscard: (n, fn) => {
        const h = hOf(n);
        if (h < 0)
            return;
        const fs = ON_DISCARD.get(h);
        if (fs === undefined)
            ON_DISCARD.set(h, [fn]);
        else
            fs.push(fn);
    },
    isSet: (v, name) => {
        const h = hOf(v), t = tmplOf[h];
        return t !== undefined && (t.written.has(name) || t.rules.some((r) => r.attr === name) || programSet(h, name));
    },
    ownerOf: (v, name) => {
        const t = tmplOf[hOf(v)];
        if (t === undefined)
            return null;
        return t.rules.some((r) => r.attr === name) || CLASS_RULE_ATTRS.get(t)?.has(name) === true ? { arrangedBy: null } : null;
    },
    // (what is no view of the engine's — a plain object a service is handed — provides nothing)
    provided: (v, name, tracked, dflt) => { const h = hOf(v); if (h < 0 || !alive(h))
        return dflt; return tracked ? providedAt(h, name, dflt) : untracked(() => providedAt(h, name, dflt)); },
    rowIndex: (v) => rowIndexOf(hOf(v)),
    listed: (v) => recordsListedOf(hOf(v)),
    // on the DOM renderer: a view's element, the one that holds its focus (a link's <a>), and its
    // annotations written there (engine/semantics.ts)
    element: (v) => { const h = hOf(v); return h >= 0 && alive(h) ? RD?.elementOf?.(h) ?? null : null; },
    focusElement: (v) => { const h = hOf(v); return h >= 0 && alive(h) ? RD?.linkElementOf?.(h) ?? RD?.elementOf?.(h) ?? null : null; },
    setSemantics: (v, attrs) => { const h = hOf(v); if (h >= 0 && alive(h))
        RD?.setSemantics?.(h, attrs); },
});
// the geometry walk's view test (interaction.ts: hitAt, rootFrameBox… over script-facing objects)
const isEngineView = (n) => { const h = handleOf(n); return h >= 0 && tmplOf[h]?.cls.family === "view"; };
initInteraction(isEngineView);
// (a scroller's offset moving makes the walk's reach stale, as a box moving does: values.ts)
provideGeometryMark(geometryMoved);
// (where the renderer can paint a view in front: the Mac's paints the declared order)
provideFront((kids) => {
    if (ON_TOP.size === 0 || kids.length < 2)
        return kids;
    const h0 = handleOf(kids[0]);
    if (h0 < 0 || (RD !== null && typeof RD.objectOf?.(rootOf(h0))?.setOnTop !== "function"))
        return kids;
    if (!liftsIn(parentOf[h0]))
        return kids;
    const front = (c) => { const h = handleOf(c); return h >= 0 && inFront(h); };
    return kids.some(front) ? [...kids.filter((c) => !front(c)), ...kids.filter(front)] : kids;
});
// ── a node goes live: `init`, and the values it reports (`trackChanges` → `onChange`) ──────────
/** `h` is built and live: the values it names in `trackChanges` start reporting (change-event.ts:
 *  its first values are not changes), and its `onInit` runs. */
export function goLive(h, quietInit = false) {
    const names = value(h, "trackChanges");
    if (Array.isArray(names) && names.length > 0) {
        // (the object as it is now: once the node is discarded, its handle answers with another)
        const o = objectOf(h);
        trackNode(o, names.map(String));
        onForget1(h, () => untrackNode(o));
    }
    if (!quietInit)
        fireHandler(h, "onInit");
}
const onForget1 = (h, f) => { const fs = ON_DISCARD.get(h); if (fs === undefined)
    ON_DISCARD.set(h, [f]);
else
    fs.push(f); };
// a node's onChange, with what moved (change-event.ts calls it at the settle's close)
const dispatchChange = (node, changed) => {
    const h = handleOf(node);
    if (h >= 0)
        fireHandler(h, "onChange", [{ changed }]);
};
setChangeDispatcher(dispatchChange);
/** The shared seams the engine answers, claimed again as it boots: where the object model's modules
 *  are loaded too (a headless suite's index re-exports them), theirs register as they load, after
 *  the engine's — and would answer for engine views. */
export function claimSeams() {
    initInteraction(isEngineView);
    setChangeDispatcher(dispatchChange);
}
// ── focus ────────────────────────────────────────────────────────────────────────────────────
let FOCUSED = -1;
/** The view that holds the focus (-1: none). */
export const focusedHandle = () => FOCUSED;
/** Each view's focus cell, made on the first read of its `focused` or `containsFocus`. */
const FOCUS_CELL = new Map();
/** Touched on every move (the App's `focusedView`, `focusGeometry`). */
let MOVED = -1;
const movedCell = () => (MOVED >= 0 ? MOVED : (MOVED = kernel().addCell(0, false)));
function focusCell(h) {
    let c = FOCUS_CELL.get(h);
    if (c === undefined)
        FOCUS_CELL.set(h, (c = ownCell(kernel().addCell(0, false), h)));
    return c;
}
onForget((h) => { const c = FOCUS_CELL.get(h); if (c !== undefined) {
    FOCUS_CELL.delete(h);
    kernel().freeCell(c);
} if (FOCUSED === h)
    FOCUSED = -1; });
provideFocusedNote((now, byKeyboard) => {
    const old = FOCUSED, next = now === null ? -1 : hOf(now);
    if (old === next)
        return;
    FOCUSED = next;
    // the views that lost and gained it, and every view around them
    for (const end of [old, next])
        for (let x = end; x >= 0; x = parentOf[x]) {
            const c = FOCUS_CELL.get(x);
            if (c !== undefined)
                touchCell(c);
        }
    if (MOVED >= 0)
        touchCell(MOVED);
    // a tip shows for the keyboard's focus as for the pointer's hover, and goes when it leaves
    const tip = (h) => String(value(h, "tooltipLabel") ?? "") !== "";
    if (old >= 0 && alive(old) && tip(old))
        Tooltips.out(objectOf(old));
    if (next >= 0 && byKeyboard && tip(next))
        Tooltips.over(objectOf(next));
});
/** `h`'s `focused`: it holds focus. */
export function focusedOf(h) {
    if (isTracking())
        trackCell(focusCell(h));
    return FOCUSED === h;
}
/** `h`'s `containsFocus`: it or a view inside it holds focus. */
export function containsFocusOf(h) {
    if (isTracking())
        trackCell(focusCell(h));
    return FOCUSED >= 0 && within(FOCUSED, h);
}
/** The App's `focusedView`: the view holding focus, in this program. */
export function focusedViewOf(app) {
    if (isTracking())
        trackCell(movedCell());
    return FOCUSED >= 0 && rootOf(FOCUSED) === app ? objectOrNull(FOCUSED) : null;
}
let GEOMETRY = null;
let GEOMETRY_CELL = -1;
const geometryCell = () => (GEOMETRY_CELL >= 0 ? GEOMETRY_CELL : (GEOMETRY_CELL = kernel().addCell(0, false)));
provideGeometryNote((g) => {
    // the follower re-reports an outline on every settle that might have moved it; the fact changes
    // only when the outline did, so a watcher hears one change per move
    if (g !== null && GEOMETRY !== null && sameFields(g, GEOMETRY))
        return;
    GEOMETRY = g;
    if (GEOMETRY_CELL >= 0)
        touchCell(GEOMETRY_CELL);
});
function sameFields(a, b) {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length)
        return false;
    for (const k of ka)
        if (!Object.is(a[k], b[k]))
            return false;
    return true;
}
/** The App's `focusGeometry`: the focus outline's place, while focus is in this program. */
export function focusGeometryOf(app) {
    geometryWanted();
    if (isTracking()) {
        trackCell(geometryCell());
        trackCell(movedCell());
    }
    return FOCUSED >= 0 && rootOf(FOCUSED) === app ? GEOMETRY : null;
}
// ── tooltips ─────────────────────────────────────────────────────────────────────────────────
let TIP = null;
let TIP_CELL = -1;
/** The App's `tooltipRequest`: the tip to show over this program, or null. */
export function tooltipRequestOf(app) {
    if (TIP_CELL < 0) {
        TIP_CELL = kernel().addCell(0, false);
        Tooltips.onTooltip((e) => { TIP = e; touchCell(TIP_CELL); });
    }
    if (isTracking())
        trackCell(TIP_CELL);
    if (TIP === null)
        return null;
    const r = handleOf(TIP.root);
    return r === app || (r >= 0 && rootOf(r) === app) ? TIP : null;
}
//# sourceMappingURL=facts.js.map