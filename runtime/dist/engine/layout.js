// engine/layout — a view's children arranged by its layout member.
//
// THE KERNEL'S STACK. An unmodified SimpleLayout (the library's class, nothing added at its use
// site) is placed by the kernel natively (kernel_layout_add): each laid child at the run's position
// less its footprint's lead, the run advancing by footprint and spacing; and, aligned `start`,
// `center` or `end`, across the run too. Its words are the layout member's spacing cell, the view's
// cross room (its size and padding cells, or none when the view is sized by these children), and
// each laid child's block — one whose placed slot the program sets itself stays in the run unwritten.
//
// THE STACK WRITER FOR THE REST. A SimpleLayout the kernel's stack does not reach — a flexing or
// shrinking child, a child with its own center, a stretch or baseline alignment, computed settings —
// runs its own place() (classes/simple-layout.ts), written by stack-pass.ts. A subclass's runs
// through the place pass, as any layout's does.
//
// THE PLACE PASS. Every other layout — a library one (WrappingLayout, ResponsiveLayout…), a
// SimpleLayout a use site changes, a layout of the program's own — runs its own `place()`
// (place-pass.ts).
//
//   STACK[h]   the kernel rule arranging `h`'s children (-1: none)
import { bindGlidePass } from "./glide-pass.js";
import { kernel } from "../reactive.js";
import { tmplOf, kids, base, parentOf, paintsElsewhere, STACKS, RESTACK, forgetIn } from "./store.js";
import { maySet } from "./template.js";
import { cellOf, value, onExtensionMoved } from "./values.js";
import { report, bindStackPass, stackLetGo } from "./stack-pass.js";
import { bindPlacePass, placeHeld, setPlaceHeld, passGave, releaseSlot, slotTaken, LAYOUT_OFF } from "./place-pass.js";
import { nameNativeRule } from "./rules.js";
import { descends } from "./describe.js";
import { windowed } from "./list-facts.js";
import { membersOf } from "./build.js";
import { kidsChanged, kidsAsked } from "./extent.js";
import { ownSize, setterRule, setterSpec, onSetterMoved, mayTakeFromParent } from "./setter.js";
import { provideArranged, objectOf } from "./objects.js";
import { DeclareError, layoutConflictMessage } from "../errors.js";
const STACK = [];
const NOWRITE = 0x80000000, NONE = -1;
/** declare_kernel.h DK_LAYOUT_REVERSIBLE: the stack reads its layout's `reversed` and the view's flow room. */
const REVERSIBLE = 8;
/** Views whose stack was asked for `reversed` by a script write (its template sets none), and the
 *  views whose stack reads it — installed reversible: their flow room is re-decided when their
 *  parent's run takes or gives back their size. */
const REVERSAL_ASKED = new Set(), REVERSIBLE_STACK = new Set();
/** The stacks that align across their run, and the size they align in. */
const ALIGNED_STACK = new Map();
forgetIn(REVERSAL_ASKED, REVERSIBLE_STACK, ALIGNED_STACK);
const ALIGN = { none: 0, start: 1, center: 2, end: 3 };
/** The member that is `h`'s layout, or -1. */
export function layoutMember(h) {
    const t = tmplOf[h];
    if (t.layout === null || LAYOUT_OFF.has(h))
        return -1;
    for (const m of membersOf(h))
        if (tmplOf[m]?.cls.family === "layout")
            return m;
    return -1;
}
/** View's own rule: arrange `h`'s children by its layout member, if it has one. */
export function bindLayout(h) {
    const m = layoutMember(h);
    if (m < 0 || windowed(h))
        return; // (a windowed list's rows are the window's to place: window.ts)
    BOUND.add(h);
    const lt = tmplOf[m];
    if (descends(lt.cls, "SimpleLayout"))
        refuseDeclaredPlaces(h, m);
    const plain = lt.plainLayout;
    // a layout that glides (any layout): the glide pass places its children (engine/glide-pass.ts)
    if (value(m, "glides") === true) {
        RUNTIME.add(h);
        bindGlidePass(h, m);
        return;
    }
    if (!plain) {
        RUNTIME.add(h);
        bindPlacePass(h, m);
        return;
    }
    // the kernel's stack where it reaches (fixed axis and alignment, no child flexing or with its own
    // center); the runtime's pass for the rest
    if (lt.rules.some((r) => r.attr === "axis" || r.attr === "align") || !install(h, m)) {
        RUNTIME.add(h);
        bindStackPass(h, m);
    }
}
/** Views whose layout is bound, and those of them it runs as a runtime pass (the rest: the kernel's
 *  stack, STACK). */
const BOUND = new Set(), RUNTIME = new Set();
forgetIn(BOUND, RUNTIME);
/** A list that windows now (window.ts): its layout stands aside — the window places its rows. */
export function suspendLayout(h) {
    if (!BOUND.has(h))
        return;
    LAYOUT_OFF.add(h);
    const id = STACK[h];
    if (id !== undefined && id >= 0) {
        kernel().dispose(id);
        STACK[h] = -1;
    }
}
/** …and arranges the list again once it no longer does (bound now, if it never was). */
export function resumeLayout(h) {
    LAYOUT_OFF.delete(h);
    if (!BOUND.has(h))
        bindLayout(h);
    else if (!RUNTIME.has(h) && STACK[h] === -1) {
        const m = layoutMember(h);
        if (m >= 0 && !install(h, m)) {
            RUNTIME.add(h);
            bindStackPass(h, m);
        }
    }
    kidsChanged(h);
}
/** Is `h`'s `size` set now by a formula that reads a content's size (`contentWidth`/`contentHeight`) —
 *  always, or only in some branches? */
function readsContent(h, size) {
    const r = setterSpec(h, size);
    return r === null || (r.kind !== "body" && r.kind !== "default") || r.contentSize !== true ? "no" : r.branches === true ? "some" : "always";
}
/** Can a view of `t` flex or shrink in a run — written so, or set so by a State of its own? */
const MAY_FLEX = new WeakMap();
export function mayFlex(t) {
    let m = MAY_FLEX.get(t);
    if (m === undefined) {
        MAY_FLEX.set(t, (m = maySet(t, "flexes") || maySet(t, "shrinks")));
    }
    return m;
}
/** Does the SimpleLayout `m` line its children up on `axis`, at the center or the end of its view? */
export function alignsAcross(m, axis) {
    if (!descends(tmplOf[m].cls, "SimpleLayout") || (value(m, "axis") === "x") === (axis === "x"))
        return false;
    const al = String(value(m, "align") ?? "none");
    return al === "center" || al === "end";
}
/** …and is `c` one it places there (not one placed by its own use, held, or left out)? */
export const placesAcross = (c, axis) => !tmplOf[c].atSite.has(axis) && !placeHeld(c, axis) && value(c, "ignoreLayout") !== true;
/** The room `m` centers or ends its children in: `h`'s own size, though a formula of its own takes it from
 *  their sizes (`Math.max(104, this.contentWidth)`) — only their places are found in it. Not one whose
 *  formula reads such a place: that would go round. */
export function roomAcross(h, size) {
    if (!ownSize(h, size))
        return false;
    const axis = size === "width" ? "x" : "y", r = setterRule(h, size);
    if (r < 0)
        return true;
    const deps = new Set(kernel().deps(r));
    return !kids[h].some((k) => k >= 0 && tmplOf[k]?.cls.family === "view" && deps.has(cellOf(k, axis)) && placesAcross(k, axis));
}
/** Has `h` a size of its own on this axis — written, computed by a rule of its own, or given by its
 *  parent's run — and not one its layout `m` finds in these very children (`sizedByChildren`: within
 *  that, placing them would be a cycle)? What an alignment lines up in and a reversed run mirrors in,
 *  as the layout's own definition decides it (stack-pass.ts arrange). A parent's run may take the size
 *  or give it back later: the stack is made again then (onSlotTaken, below). */
function ownRoom(h, m, size) {
    if (!ownSize(h, size))
        return false;
    return tmplOf[m].cls.methods.sizedByChildren?.(m, size) !== true;
}
/** The kernel's stack over `h`'s children: false when it cannot take them (the pass does). */
function install(h, m) {
    // (a development build may force the pass everywhere: the tools compare the stack against it)
    if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && globalThis.__declareNoNativeLayout === true)
        return false;
    const axis = value(m, "axis") === "x" ? "x" : "y", cross = axis === "x" ? "y" : "x";
    const align = ALIGN[String(value(m, "align") ?? "none")];
    if (align === undefined)
        return false;
    const words = [NONE, cellOf(m, "spacing")];
    let mode = (axis === "x" ? 0 : 1) | (align << 1);
    if (align !== 0) {
        const crossSize = axis === "x" ? "height" : "width";
        // the room the line aligns in: the view's own size less its padding, or none when its children size it
        // (stretched, not one taken from these very children, `{ this.contentWidth + 32 }`: sizing them
        // by that would be a cycle, so the line is the widest child's)
        // (in only some branches: the pass, which asks which way the formula went)
        // (centered or ended, only the children's places are found in it: roomAcross)
        const places = align === ALIGN.center || align === ALIGN.end;
        const content = places ? "no" : readsContent(h, crossSize);
        // (…and in every one, over a child sized from the view: the pass, which measures without it and
        // lines up with it)
        if (content === "some" || (content === "always" && kids[h].some((k) => k >= 0 && tmplOf[k]?.cls.family === "view" && mayTakeFromParent(tmplOf[k], crossSize))))
            return false;
        const sized = places ? roomAcross(h, crossSize) : content === "no" && ownRoom(h, m, crossSize);
        words.push(sized ? cellOf(h, crossSize) : NONE, sized ? cellOf(h, axis === "x" ? "$insetY" : "$insetX") : NONE);
    }
    // REVERSED: a stack whose layout sets `reversed` (written, a rule, a State of its own) or a script
    // asked for it reads it, and the room it mirrors in — the view's own flow size less its padding
    // where the view has a size of its own (stack-pass.ts arrange: written, computed, or given by its
    // parent's run), else the run's own length
    const reversible = REVERSAL_ASKED.has(h) || maySet(tmplOf[m], "reversed");
    REVERSIBLE_STACK.delete(h);
    ALIGNED_STACK.delete(h);
    if (reversible) {
        const size = axis === "x" ? "width" : "height";
        // (a size measured from these very children through a rule: the pass, which asks the rule's branch)
        if (readsContent(h, size) !== "no")
            return false;
        const own = ownRoom(h, m, size);
        words.push(cellOf(m, "reversed"), own ? cellOf(h, size) : NONE, own ? cellOf(h, axis === "x" ? "$insetX" : "$insetY") : NONE);
        mode |= REVERSIBLE;
    }
    for (const k of kids[h]) {
        const kt = tmplOf[k];
        if (kt === undefined || kt.cls.family !== "view" || value(k, "ignoreLayout") === true || paintsElsewhere(k))
            continue;
        if (mayFlex(kt))
            return false;
        // (a place its class body computes gives way to the run while it places it: the pass suspends that
        // rule — place-pass.ts takeSlot — which the kernel's stack cannot)
        if (kt.rules.some((r) => (r.attr === axis || (align !== 0 && r.attr === cross)) && !kt.atSite.has(r.attr)))
            return false;
        if (align === 2 && kt.written.has(cross === "y" ? "centerY" : "centerX"))
            return false;
        // (a position its use site states is the program's word; its class body's is a default the run replaces)
        // (…and one held for a while — an Animator moving it — stays in the run unwritten too)
        words.push(kt.atSite.has(axis) || (align !== 0 && kt.atSite.has(cross)) || placeHeld(k, axis) || placeHeld(k, cross) ? base[k] + NOWRITE : base[k]);
    }
    const K = kernel();
    const id = K.layoutAdd(mode, words);
    if (id < 0)
        return false;
    nameNativeRule(id, h, "layout (its stack)");
    STACK[h] = id;
    STACKS[m] = h;
    if (reversible)
        REVERSIBLE_STACK.add(h);
    if (align !== 0)
        ALIGNED_STACK.set(h, axis === "x" ? "height" : "width");
    K.run(id);
    return true;
}
/** `h`'s children changed: its stack is laid again over the new ones. */
export function layoutKidsChanged(h) {
    if (windowed(h))
        return;
    const id = STACK[h];
    if (id === undefined || id < 0)
        return;
    kernel().dispose(id);
    STACK[h] = -1;
    const m = layoutMember(h);
    // (children the kernel's stack does not reach — a list's rows that flex — go to the pass, for good)
    if (m >= 0 && !install(h, m))
        bindStackPass(h, m);
}
/** The axis `h`'s parent's SimpleLayout runs along (a child its run may size: stack-pass.ts), or
 *  null. */
export function runAxisOf(h) {
    const p = parentOf[h];
    if (p < 0)
        return null;
    const m = layoutMember(p);
    return m >= 0 && tmplOf[m].tag === "SimpleLayout" ? (value(m, "axis") === "x" ? "x" : "y") : null;
}
/** Hold `c`'s `slot` from its parent's layout, or give it back: the layout lays its children again. */
export function holdPlace(c, slot, on) {
    if (placeHeld(c, slot) === on)
        return;
    setPlaceHeld(c, slot, on);
    const p = parentOf[c];
    if (p < 0)
        return;
    layoutKidsChanged(p);
    kidsChanged(p);
}
/** Drop `h`'s stack (its discard). */
export function forgetLayout(h) {
    const id = STACK[h];
    if (id !== undefined && id >= 0)
        kernel().dispose(id);
    STACK[h] = -1;
}
// a child whose extension moved (values.ts ownExtension): its parent's rule reads it where it is now
onExtensionMoved((h) => { const p = parentOf[h]; if (p >= 0)
    layoutKidsChanged(p); });
// a view whose size its parent's run takes or gives back: the room its stack aligns or mirrors in is
// decided again
onSetterMoved((h, slot, why) => {
    // (its parent's stack lines up over what is not taken from the parent's: asked again)
    const p = parentOf[h], s = p >= 0 ? STACK[p] : undefined;
    if (s !== undefined && s >= 0)
        kernel().invalidate(s);
    // (…and a pass takes a size again, or lets it go, as the program gives it up or takes it)
    else if (why === "program" && p >= 0 && RUNTIME.has(p))
        kidsAsked(p);
    if (why === "turned")
        return;
    if (slot !== "width" && slot !== "height")
        return;
    if (REVERSIBLE_STACK.has(h) || ALIGNED_STACK.get(h) === slot) {
        layoutKidsChanged(h);
        return;
    }
    // (a pass that aligns or may mirror asks again: its room is its own now, or its children's again)
    const m = layoutMember(h);
    if (m >= 0 && RUNTIME.has(h) && (String(value(m, "align") ?? "none") !== "none" || REVERSAL_ASKED.has(h) || maySet(tmplOf[m], "reversed") || value(m, "reversed") === true))
        kidsChanged(h);
});
/** WHO PLACES A CHILD (layout-ownership.md §1–§2): the arranger that places `c`'s position `slot`
 *  now — named as main names it, `App's SimpleLayout` — or null. A script may not write what its
 *  parent's layout places while it arranges the child (objects.ts refuses it, in main's words). A
 *  SimpleLayout places its axis, and its cross axis when it aligns; a layout of `place()` what its
 *  last answer gave. Not a child the layout leaves (`ignoreLayout`, painting elsewhere, a place an
 *  Animator holds), nor a windowed list's rows (the window's). */
export function arrangedBy(c, slot) {
    const p = parentOf[c];
    if (p < 0 || tmplOf[p] === undefined || windowed(p))
        return null;
    const m = layoutMember(p);
    if (m < 0 || placeHeld(c, slot) || value(c, "ignoreLayout") === true || paintsElsewhere(c))
        return null;
    const lt = tmplOf[m];
    let owns;
    // a size: the layout's while its run has taken it (a child that flexes, shrinks or is stretched),
    // or its own place() gave it
    if (slot === "width" || slot === "height")
        owns = slotTaken(c, slot) || passGave(p, c, slot);
    else if (lt.plainLayout) {
        const axis = value(m, "axis") === "x" ? "x" : "y";
        owns = slot === axis || (slot === (axis === "x" ? "y" : "x") && String(value(m, "align") ?? "none") !== "none");
    }
    else
        owns = passGave(p, c, slot);
    return owns ? `${tmplOf[p].cls.name}'s ${lt.cls.name}` : null;
}
/** A plain SimpleLayout's axis or alignment written at run time: the kernel's stack is let go and
 *  the view is arranged by the pass, which reads them as they change (main: axis is structural —
 *  the old axis's places are the children's own again). */
RESTACK.push((h, m, name) => {
    // (a reversal: a stack that reads it has its cell written and runs again; one installed without it
    // is laid again, reading it from now)
    if (name === "reversed") {
        if (REVERSIBLE_STACK.has(h))
            return;
        REVERSAL_ASKED.add(h);
        layoutKidsChanged(h);
        return;
    }
    const id = STACK[h];
    STACKS[m] = undefined;
    if (id === undefined || id < 0)
        return;
    kernel().dispose(id);
    STACK[h] = -1;
    // (what the stack aligned across the flow, the pass gives back once it no longer aligns)
    stackLetGo(h, value(m, "axis") === "x" ? "y" : "x");
    bindStackPass(h, m);
});
provideArranged(arrangedBy);
/** A script stopped `h`'s arrangement (`layout = null` at run time): its passes run no more, the
 *  kernel's stack is let go, what it took — a size it gave in place of a child's own measure —
 *  goes back, and the places it gave stay as they were, the children's own now (main's uninstall).
 *  The view's `layout` reads null from then. */
export function cancelLayout(h) {
    const m = layoutMember(h);
    if (m < 0)
        return;
    LAYOUT_OFF.add(h);
    const id = STACK[h];
    if (id !== undefined && id >= 0) {
        kernel().dispose(id);
        STACK[h] = -1;
    }
    STACKS[m] = undefined;
    for (const k of kids[h])
        if (k >= 0 && tmplOf[k] !== undefined)
            for (const slot of ["width", "height"])
                releaseSlot(k, slot);
    report(h, "width", undefined);
    report(h, "height", undefined);
    kidsChanged(h);
}
/** WHAT A LAYOUT PLACES A CHILD DOES NOT DECLARE (layout-ownership.md §1): a laid child that writes
 *  its place on a SimpleLayout's axis — or across it, when it aligns — is refused as the program is
 *  built, at the line that declares it (the checker refuses it in the program's own source; this is
 *  what it cannot see: a library class's children under a layout its use site gives it). */
/** The (view template, layout template) pairs already judged: a template's children are every
 *  instance's, so one judgment serves all of them (the run-time made ones are judged as they come). */
const JUDGED = new WeakMap();
function refuseDeclaredPlaces(h, m) {
    const th = tmplOf[h], tm = tmplOf[m];
    let seen = JUDGED.get(th);
    if (seen !== undefined && seen.has(tm) && kids[h].length === th.children.length)
        return;
    refuseDeclaredPlacesNow(h, m);
    if (seen === undefined)
        JUDGED.set(th, (seen = new WeakSet()));
    seen.add(tm);
}
function refuseDeclaredPlacesNow(h, m) {
    const axis = value(m, "axis") === "x" ? "x" : "y", cross = axis === "x" ? "y" : "x";
    const slots = String(value(m, "align") ?? "none") !== "none" ? [axis, cross] : [axis];
    for (const k of kids[h]) {
        const t = tmplOf[k];
        if (t === undefined || t.cls.family !== "view" || value(k, "ignoreLayout") === true || paintsElsewhere(k))
            continue;
        // (one that may paint in another view's frame declares its place there: `paintsIn`)
        if (t.written.has("paintsIn") || t.rules.some((r) => r.attr === "paintsIn"))
            continue;
        for (const slot of slots) {
            if (!t.atSite.has(slot))
                continue;
            const decl = t.el?.attrs.find((a) => a.name === slot);
            throw new DeclareError(layoutConflictMessage(t.cls.name, slot, `${tmplOf[h].cls.name}'s ${tmplOf[m].cls.name}`, null, (decl?.pos ?? t.pos), false, objectOf(k)));
        }
    }
}
//# sourceMappingURL=layout.js.map