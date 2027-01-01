// engine/build — instances made from templates, and discarded.
//
// BUILDING an instance of template `t` under `parent`:
//   1. a handle and a block (values.ts takeBlock), the block filled from the template's `init`;
//   2. its record, where its template names one (`datapath`);
//   3. its members and children, every source's in order; a named one registered in its scope
//      (`named[classroot]`: a class body's in the instance's, a use site's in the enclosing one);
//      a replicated child handed to the replicator (replicate.ts);
//   4. its object, if its class's instances are objects in their own right (`make`);
//   5. once the whole subtree exists, every instance's rules bound and run, parents first (a body
//      may name a member anywhere in its scope, so the scope is complete before any body runs).
//
// SHOWING it (`realize`) happens after the first settle: the renderer makes a surface per view,
// every attribute with a host write writes it once, and the surface goes under its parent's.
//
// DISCARDING an instance takes its subtree down, deepest first: rules disposed, surface dropped,
// each module's table for it forgotten, block and handle returned for reuse.
//
//   MEMBERS[h]   its members that are not views (a Dataset, a layout, a Spring), in order
//   VIEW_ID[h]   its id in the kernel's view table (kernel_view_add), for a view
import { SLOW, HEADLESS_AS_PAGE } from "./slow.js";
import { markReach, markAllReach } from "./reach.js";
import { afterSettleAlways, isSettling, kernel, table, nulls, profileHook } from "../reactive.js";
import { EXIT_SEAMS, takeHandle, releaseHandle, tmplOf, parentOf, croot, kids, base, side, named, ownNamed, ownKids, alive, forgetEverywhere, onForget, forgetAt, GOING, VIEW_ID, EARLY, HIDDEN } from "./store.js";
import { takeBlock, freeBlock, forgetValues, value, landOwn, recordDefaultFill, placeExtension, freeExtension, BUILDING, FORMULA, PULL } from "./values.js";
import { bindAll, dropRules, addInternalRule, CLASS_RULE_ATTRS, bindHeldRules, provideWaits, runDueOf, freshenForRead } from "./rules.js";
import { forgetObject, callBody, callHandler, objectOf, fireHandler, provideMembersOf, provideFillsAttribute, provideBuildOnCall, nameMoved } from "./objects.js";
import { inDeclaredData } from "../data.js";
import { showRecord, forgetRecord, readDataRaw, readPlanRaw, anchoring } from "./data.js";
import { RD, justShown } from "./host.js";
import { startRows, setChildSlot, forgetSlots, childGone, fillWaited } from "./replicate.js";
import { bindProvisions, runProvisions, forgetProvisions, provideFreshen } from "./provide.js";
import { takesPointerNow, sinkOf, wantsOf, scrollsAxis, claimsPlatform } from "./input.js";
import { forgetExtent } from "./extent.js";
import { forgetLayout } from "./layout.js";
import { forgetReport } from "./stack-pass.js";
import { leaving, goLive } from "./facts.js";
const MEMBERS = [];
/** A `datapath = :path` answer below `from`'s record: by its selector plan (`:tasks[0]`) when it has one. */
function pathRecord(from, dp) {
    return dp.plan !== undefined ? readPlanRaw(from, dp.plan) : readDataRaw(from, dp.path.split("."));
}
export { viewIdOf } from "./store.js";
/** Build `t` under `parent` (-1: a root) in the scope of `classroot`, its subtree with it. `before`
 *  runs once the instance is made and before any rule (a row shown its record). Rules are bound
 *  once the whole subtree stands, then its lists start (each reads its parent's record). `given`: what
 *  its maker sets on it (createView's props), once its rules stand and before its `onInit`; it is live
 *  as this returns, whatever is under way. */
export function build(t, parent, classroot, before, quietInit = false, given = null) {
    // (timed, by class, while a profile records — and each instance made reported: main's construct)
    const p = profileHook;
    if (p === null)
        return buildNow(t, parent, classroot, before, null, quietInit, given);
    p.begin();
    const t0 = performance.now();
    let h = -1;
    try {
        h = buildNow(t, parent, classroot, before, p, quietInit, given);
        return h;
    }
    finally {
        p.spent("build", t.tag, performance.now() - t0);
    }
}
/** The tops of the builds under way, outermost first: what one build call made comes with its top
 *  (-1: a waiting view's contents, built now). */
const TOPS = [];
/** Is `h` the top of the one build under way — a view arriving on its own, not with a parent? */
export const arrivingTop = (h) => TOPS.length === 1 && TOPS[0] === h;
function buildNow(t, parent, classroot, before, p = null, quietInit = false, given = null) {
    const made = [];
    const lists = [];
    let h;
    BUILDING.depth++;
    try {
        h = make(t, parent, classroot, made, lists);
    }
    finally {
        BUILDING.depth--;
    }
    TOPS.push(h);
    if (TOPS.length === 1 && WAITING[h] !== undefined)
        EXIT_SEAMS.arrivedWaiting?.(h);
    try {
        return built(h, made, lists, before, p, quietInit, given);
    }
    finally {
        TOPS.pop();
    }
}
function built(h, made, lists, before, p, quietInit, given) {
    BUILDING.depth++;
    try {
        before?.(h);
    }
    finally {
        BUILDING.depth--;
    }
    settleMade(h, made, lists, null, p, quietInit, given);
    return h;
}
/** What a build made, brought to life: provisions, its rules bound and run in order, records, class
 *  rules, lists, and `onInit` — each view after its children (`held`: a waiting view built now, which
 *  goes live after what it holds). */
function settleMade(h, made, lists, held, p, quietInit, given = null) {
    // (the runtime's own reads while it binds and first runs what it made: as stored, values.ts)
    for (const x of made)
        UNBORN.set(x, quietInit);
    if (held !== null)
        UNBORN.set(held, quietInit);
    BUILDING.depth++;
    building++;
    try {
        bringUp(made, lists, held, p);
    }
    finally {
        BUILDING.depth--;
        building--;
    }
    if (building > 0)
        return;
    if (given !== null) {
        given(h);
        bear(h);
        return;
    }
    if (!isSettling()) {
        bearAll();
        return;
    }
    if (!booked) {
        booked = true;
        afterSettleAlways(bearAll);
    }
}
function bringUp(made, lists, held, p) {
    for (const x of made)
        bindProvisions(x);
    // once every rule is bound: records first, parents first — a datapath's body answers before
    // anything below reads it, and what it reads that a rule computes is computed first (runDue)
    bindAll(made, () => {
        for (const x of made) {
            const dp = tmplOf[x].datapath;
            if (dp === null)
                continue;
            if ("fn" in dp)
                addInternalRule(x, () => showRecord(x, inDeclaredData(anchoring(x, () => callBody(dp.fn, x, dp.outer)), () => `${tmplOf[x].tag}.datapath`)), true, "datapath");
            // a path below its parent's record, kept: a lone view on `:rows[0]` shows what is there after an
            // insert, a removal or a move ahead of it (its record was read once at make, for its children)
            else if ("path" in dp) {
                const from = parentOf[x] >= 0 ? parentOf[x] : x;
                addInternalRule(x, () => showRecord(x, pathRecord(from, dp)), true, "datapath");
            }
        }
        runProvisions(made);
    });
    // (a waiting view built now: its formulas that read what it holds, now that it is there)
    if (held !== null)
        bindHeldRules(held);
    // each class's own rules (a Text's style and measured size), after what the program wrote — a
    // waiting view's when it is built, ahead of what it holds (its layout and extent are over those)
    for (const x of held !== null ? [held, ...made] : made) {
        if (WAITING[x] !== undefined)
            continue;
        for (const r of tmplOf[x].cls.rules)
            r(x);
    }
    if (p !== null)
        for (const x of made)
            if (alive(x))
                p.built(objectOf(x));
    for (const l of lists)
        startRows(l.h, l.i, l.spec, l.classroot);
}
// ── going live: `onInit`, and the order it runs in ───────────────────────────────────────────
//
// Declared (Node.onInit, the reference): once per instance, paired with `onRetire`; with everything
// the instance was given set, its parent and its subtree there, and every value current; before it is
// first drawn; children before their parent, siblings in source order, rows in list order.
//
// So what is made waits here, and goes live together: what one build made, with the rows and parts its
// lists made within it, as that build ends; what a settle made, by however many lists, `exists` and
// States, as its rules have come to rest, ahead of being shown (the wait is booked before the show is).
// A view made by script (createView) goes live before its maker has it back. One taken down while it
// waits never lived: it hears neither.
/** What was made and is not live yet, with whether its record's membership has heard `onInit` already
 *  (a windowed row built again for a record it once showed). */
const UNBORN = new Map();
onForget((h) => { if (UNBORN.size > 0)
    UNBORN.delete(h); });
let building = 0, booked = false;
function bear(x) {
    // (a child's `onInit` may take down what holds it, or a sibling: what is gone by its turn does not go
    // live, and the lists are walked as they were. A waiting view goes live when what it holds is made)
    if (!alive(x) || WAITING[x] !== undefined)
        return;
    for (const k of [...kids[x]])
        if (k >= 0)
            bear(k);
    for (const m of [...(MEMBERS[x] ?? [])])
        bear(m);
    const quiet = UNBORN.get(x);
    if (quiet === undefined || !alive(x))
        return;
    UNBORN.delete(x);
    goLive(x, quiet);
}
/** Where `x` stands among what its parent holds: its children as drawn, then its members. */
const placeIn = (x) => { const p = parentOf[x]; if (p < 0)
    return 0; const i = kids[p].indexOf(x); return i >= 0 ? i : kids[p].length + (MEMBERS[p]?.indexOf(x) ?? 0); };
const pathOf = (x) => { const at = []; for (let n = x; n >= 0; n = parentOf[n])
    at.unshift(placeIn(n)); return at; };
/** All that waits, from the tops of it, in the tree's order. */
function bearAll() {
    booked = false;
    while (UNBORN.size > 0) {
        const tops = [];
        for (const x of UNBORN.keys()) {
            if (WAITING[x] !== undefined)
                continue;
            let top = true;
            for (let p = parentOf[x]; p >= 0; p = parentOf[p])
                if (UNBORN.has(p)) {
                    top = false;
                    break;
                }
            if (top)
                tops.push({ x, at: [] });
        }
        if (tops.length === 0)
            return;
        if (tops.length > 1) {
            for (const t of tops)
                t.at = pathOf(t.x);
            // (the deeper first where one stands inside the other's place: a child before its parent)
            tops.sort((a, b) => { const n = Math.min(a.at.length, b.at.length); for (let i = 0; i < n; i++)
                if (a.at[i] !== b.at[i])
                    return a.at[i] - b.at[i]; return b.at.length - a.at.length; });
        }
        for (const t of tops)
            if (UNBORN.has(t.x))
                bear(t.x);
    }
}
/** Make one instance and everything beneath it (no rules yet: `made` collects them, and `lists`
 *  the replicated children to start). */
function make(t, parent, classroot, made, lists) {
    const n = t.slots.names.length;
    const h = takeHandle(t, parent, -1, classroot);
    if (!RETIRES && (t.handlers.has("onRetire") || t.methods.has("onRetire")))
        RETIRES = true;
    const at = takeBlock(h, n);
    base[h] = at;
    if (n > 0) {
        table.set(t.init, at);
        nulls.set(t.initNulls, at);
    }
    placeExtension(h, t);
    if (t.cls.family === "view")
        VIEW_ID[h] = kernel().viewAdd(at, parent >= 0 && VIEW_ID[parent] !== undefined ? VIEW_ID[parent] : -1);
    made.push(h);
    // its record: a path below its parent's, or a body's answer (a rule of its own, bound with the rest)
    // its record, where its template names a path below its parent's (a body's: a rule, at build)
    const dp = t.datapath;
    if (dp !== null && "path" in dp)
        showRecord(h, pathRecord(parent >= 0 ? parent : h, dp));
    if (t.cls.make !== null)
        t.cls.make(h, t);
    // (`buildWhenShown`: what it holds — layout, members, children — is made when it is first shown)
    if (RD !== null && (RD.headless !== true || HEADLESS_AS_PAGE) && waitsToBuild(t)) {
        WAITING[h] = classroot;
        waitingNow++;
        // (hidden as it is made: shown, it arrives — exit.ts)
        if (value(h, "visible", false) === false)
            HIDDEN.add(h);
        // (its States that only set its own attributes are made now: the view is what they say while it
        // waits — a read of its own attribute from outside answers as the State has it)
        for (const m of t.members)
            if (earlyState(m))
                placeMember(h, m, classroot, made, lists);
        return h;
    }
    fill(h, t, classroot, made, lists);
    return h;
}
/** A State with no children of its own (nothing it builds is the view's contents): made with its
 *  view even when the view waits. */
const earlyState = (m) => m.family === "state" && m.t.overrides.length > 0 && m.t.children.length === 0 && m.t.members.length === 0;
/** The waited view being filled now (its early States were made already). */
let WAITED_FILL = -1;
/** Make `h`'s layout, members and children (and theirs): at its make, or — a view that waited —
 *  when it is first shown. */
function fill(h, t, classroot, made, lists) {
    // (each instance written in place for a class-typed attribute: a member of `h`, filling that
    // attribute — its value, unless the class works the attribute out itself, as `layout` does from its
    // member)
    for (const f of t.filled) {
        const m = member(h, f.t, f.outer ? classroot : h, made, lists, null);
        FILLS[m] = f.name;
        // (beside the view's own setting of that attribute, the instance is the attribute's default —
        // what its own definition reads from above when nothing is above — not its value)
        if (t.written.has(f.name))
            recordDefaultFill(h, f.name, objectOf(m));
        else if (t.cls.attrs[f.name]?.get === undefined)
            landOwn(h, f.name, objectOf(m));
    }
    // (a State's children — its members too: a Node, a Spring — are its view's while it is applied:
    // classes/state.ts)
    // (a waited view's early States were made at its make: earlyState)
    const waited = WAITED_FILL === h;
    if (t.cls.family !== "state")
        for (const m of t.members)
            if (!(waited && earlyState(m)))
                placeMember(h, m, classroot, made, lists);
    if (t.cls.family !== "state")
        t.children.forEach((c, i) => {
            if (c.rows !== undefined || c.oneOf !== undefined) {
                lists.push({ h, i, spec: c, classroot });
                return;
            }
            if (c.stateSlot !== undefined) {
                setChildSlot(h, i, []);
                return;
            }
            const scope = scopeOf(c, h, classroot);
            const k = make(c.t, h, scope, made, lists);
            ownKids(h).push(k);
            setChildSlot(h, i, k);
            if (c.name !== null) {
                nameIn(scope, c.name, k);
                (ownNamed[h] ??= {})[c.name] = k;
                // a placed child's name is reached from the instance too, as if written on it
                if (c.placed !== undefined && classroot >= 0)
                    (ownNamed[classroot] ??= {})[c.name] = k;
            }
        });
}
// ── built when first shown ───────────────────────────────────────────────────────────────────
//
// A view with `buildWhenShown` is made as any view is — its values, rules, record and provisions —
// but what it holds (its layout, members and children, at any depth) is made the first time it is
// shown (it gets a surface: it and every view above it visible), in that settle, before the frame is
// drawn, and kept from then on; its class's own machinery (its layout, its extent) binds then, and
// it goes live (`onInit`), after them. Until then nothing in it
// acts, and it measures empty. Nothing reads into it but its own methods and handlers (the compiler
// refuses the rest; a call of one of its methods builds it first), so nothing waits on it. With no
// renderer that draws (a headless run, static extraction) nothing waits: everything is built, as a
// crawler should see it. (A view whose own State decides its `visible` is built at once: the State is what
// it holds, and it would never show.)
const WAITING = [];
let waitingNow = 0;
onForget((h) => { if (WAITING[h] !== undefined) {
    WAITING[h] = undefined;
    waitingNow--;
} });
const WAITS = new WeakMap();
function waitsToBuild(t) {
    let v = WAITS.get(t);
    if (v === undefined) {
        // (a literal: in the template's block, or among its constants)
        const i = t.slots.index.buildWhenShown;
        const w = i !== undefined ? t.initNulls[i] === 0 && t.init[i] === 1 : t.consts?.buildWhenShown === true;
        // (a State that overrides the view's own attributes makes the view what it says while it waits —
        // `visible` included — and a State is a member, built with what the view holds: such a view does
        // not wait, or a read of its own attribute from outside would answer as if the State were off)
        v = w && !SLOW.has("wait") && t.cls.family === "view" && t.cls.name !== "App"
            && !t.members.some((m) => m.family === "state" && m.t.overrides.length > 0 && !earlyState(m));
        WAITS.set(t, v);
    }
    return v;
}
provideBuildOnCall((h) => WAITING[h] !== undefined && buildWaiting(h));
provideWaits((h) => WAITING[h] !== undefined);
provideFreshen(freshenForRead);
/** `h` waits to be built. */
export const waitingToBuild = (h) => WAITING[h] !== undefined;
/** How many views wait to be built (tests, tools). */
export const waitingCount = () => waitingNow;
/** Build what `h` holds, if it waits (true: it did): made as its make would have, as one build. */
export function buildWaiting(h) {
    const classroot = WAITING[h];
    if (classroot === undefined || !alive(h))
        return false;
    WAITING[h] = undefined;
    waitingNow--;
    // (its own rules still due run as it is first shown — show, below — or as something reads them: not
    // here, which a method call reaches from inside a rule that is running)
    const p = profileHook, t0 = p === null ? 0 : performance.now();
    if (p !== null)
        p.begin();
    // (the building is the engine's, not the formula's that asked: a formula calling a method of a view
    // that waits builds it, and what that view's parts do as they come up — an onInit making an icon —
    // is theirs, as it would be at any other build, not a change the formula made)
    const f = FORMULA.depth, pd = PULL.depth;
    FORMULA.depth = 0;
    PULL.depth = 0;
    try {
        const made = [], lists = [];
        WAITED_FILL = h;
        try {
            fill(h, tmplOf[h], classroot, made, lists);
        }
        finally {
            WAITED_FILL = -1;
        }
        fillWaited(h);
        // (what it holds is there by name now: what read a name of it and found nothing reads again)
        const own = ownNamed[h];
        if (own != null)
            for (const n of Object.keys(own)) {
                nameMoved(h, n);
                if (classroot !== h && named[classroot]?.[n] === own[n])
                    nameMoved(classroot, n);
            }
        // (what it holds comes with it: a list's rows built here arrive with no top of their own. Not the
        // view itself either: whether it arrives was said as it was shown — engine/exit.ts arrivedWaiting)
        TOPS.push(-1);
        try {
            settleMade(h, made, lists, h, p, false);
        }
        finally {
            TOPS.pop();
        }
    }
    finally {
        FORMULA.depth = f;
        PULL.depth = pd;
        if (p !== null)
            p.spent("build", tmplOf[h].tag, performance.now() - t0);
    }
    return true;
}
/** The scope a child or member of `h` is made in. A placed one's is its own source's (classroot
 *  here is the instance's own); a conditional view (`exists`) is a State member, and is placed as
 *  the view it holds is. */
const scopeOf = (c, h, classroot) => c.placed === "site" ? croot[classroot] : c.placed === "body" ? classroot : c.outer ? classroot : h;
function placeMember(h, m, classroot, made, lists) {
    const k = member(h, m.t, scopeOf(m, h, classroot), made, lists, m.name);
    if (m.placed !== undefined && classroot >= 0 && m.t.cls.family === "state")
        PLACED_IN[k] = classroot;
}
function member(h, t, scope, made, lists, name) {
    const m = make(t, h, scope, made, lists);
    (MEMBERS[h] ??= []).push(m);
    if (name !== null) {
        nameIn(scope, name, m);
        (ownNamed[h] ??= {})[name] = m;
    }
    return m;
}
/** A placed conditional view's State → the instance it was placed in, which reaches the view by
 *  name as it reaches any child placed in it (classes/state.ts names it as it comes and goes). */
export const PLACED_IN = [];
/** The attribute a member fills (written in place for a class-typed attribute of its owner), by
 *  handle: not a child of its owner — `children` lists views and members, not what fills attributes. */
const FILLS = [];
forgetAt(FILLS);
/** Does `m` fill an attribute of its owner? */
export const fillsAttribute = (m) => FILLS[m] !== undefined;
/** The instance written in place for `h`'s attribute `name`, or -1. */
export const memberFilling = (h, name) => membersOf(h).find((m) => FILLS[m] === name) ?? -1;
forgetAt(PLACED_IN);
/** `k` (built on its own: a State's member, while it is applied) is a member of `owner`; and is no longer. */
/** `k` becomes a member of `owner` (and, given `fills`, the value of that attribute of it: not a
 *  child, as an instance written in place for it is not — the copy adjusted() makes). */
export function adoptMember(owner, k, fills) {
    (MEMBERS[owner] ??= []).push(k);
    if (fills !== undefined)
        FILLS[k] = fills;
}
export function releaseMember(owner, k) { const ms = MEMBERS[owner]; if (ms === undefined)
    return; const i = ms.indexOf(k); if (i >= 0)
    ms.splice(i, 1); }
/** A child built after its parent (`classFor`: replicate.ts startOne) takes its name, as `fill` names a
 *  child it builds. */
export function nameBuilt(parent, scope, name, k) {
    nameIn(scope, name, k);
    (ownNamed[parent] ??= {})[name] = k;
}
/** `name` reaches `h` from `scope`'s bodies (`app.rows`) — unless an element placed inside `h`
 *  holds that name already: a subclass's own element, placed into its base's (defaultPlacement),
 *  is the one its name means (it was made inside, so it was named first). */
function nameIn(scope, name, h) {
    if (scope < 0)
        return;
    const names = (named[scope] ??= {});
    const was = names[name];
    if (was !== undefined && was !== h)
        for (let x = parentOf[was]; x >= 0; x = parentOf[x])
            if (x === h)
                return;
    names[name] = h;
}
/** The members of `h` that are not views. */
export function membersOf(h) { return MEMBERS[h] ?? []; }
provideMembersOf(membersOf);
provideFillsAttribute(fillsAttribute);
// ── showing ──────────────────────────────────────────────────────────────────────────────────
/** What a view's first show writes: a fresh surface already shows every class default, so only the
 *  attributes that can differ — the ones its template writes, the ones its rules and its class's
 *  rules compute, and its geometry (a layout places it) — each attribute's host write once. Made per
 *  template, on its first show (its first instance's class rules have bound by then). */
const FIRST = new WeakMap();
const GEOMETRY = ["x", "y", "width", "height"];
function firstWrites(t) {
    let w = FIRST.get(t);
    if (w === undefined) {
        const names = new Set([...GEOMETRY, ...t.written, ...t.rules.map((r) => r.attr), ...(CLASS_RULE_ATTRS.get(t) ?? [])]);
        w = [];
        const seen = new Set();
        for (const n of names) {
            const put = t.cls.attrs[n]?.put;
            if (put !== undefined && !seen.has(put)) {
                seen.add(put);
                w.push(put);
            }
        }
        FIRST.set(t, w);
    }
    return w;
}
/** Does `t` make views the renderer serves with a full surface (its class says so; it scrolls, or is
 *  pinned against a scroller; it hears the wheel)? */
const FULL = new WeakMap();
function fullSurface(t) {
    let v = FULL.get(t);
    if (v === undefined) {
        v = t.cls.fullSurface || scrollsAxis(t)
            // (pinned against its scroller: the surface moves it into the pane's sticky frame)
            || t.written.has("ignoreScroll")
            // (it hears the wheel: the surface's input carries the wheel listener)
            || t.handlers.has("onWheel");
        FULL.set(t, v);
    }
    return v;
}
/** Give `h` and its subtree surfaces, each written whole, under `h`'s parent's surface (or, for
 *  a root, in `host`) — before `before` among its parent's (null: last).
 *
 *  A HIDDEN SUBTREE WAITS (main's deferred DOM): a view below `h` that is not visible gets no
 *  surface, nor does anything in it, until it is shown (realizeWaiting, from its `visible`) — a
 *  menu, a sheet, a phone's bar on a desktop cost nothing until they open. So does `h` itself when
 *  it is hidden and has a parent (a list's row, a view made by script): only a mask's stencil, which
 *  is read while hidden, is made hidden (`evenHidden`). */
export function realize(h, host, before = null, evenHidden = false) {
    // a view arriving under a hidden ancestor that was shown once (a row added to a list in a panel
    // hidden since) waits too: filed under the nearest hidden one, it comes in when that one shows
    if (parentOf[h] >= 0 && RD.has(parentOf[h])) {
        for (let a = parentOf[h]; a >= 0; a = parentOf[a])
            if (value(a, "visible") === false) {
                (WAITING_UNDER[a] ??= new Set()).add(h);
                DEFERRAL.deferred++;
                return;
            }
    }
    if (!evenHidden && parentOf[h] >= 0 && tmplOf[h].cls.family === "view" && value(h, "visible") === false) {
        WAITING_DOM[h] = true;
        DEFERRAL.deferred++;
        return;
    }
    const show = (x, parent, at) => {
        const t = tmplOf[x];
        if (t.cls.family !== "view")
            return;
        if (x !== h && value(x, "visible") === false) {
            WAITING_DOM[x] = true;
            DEFERRAL.deferred++;
            return;
        }
        WAITING_DOM[x] = undefined;
        // a view the host's own machinery serves (a scroller) is made as a full surface from the start;
        // any other is cloned from its template's RECIPE where the renderer keeps one (the first view
        // made there, as its values left it: what the clone already holds is not written again)
        const full = RD.makeSurface !== undefined && fullSurface(t);
        const cloned = !full && RD.makeFrom !== undefined && RD.makeFrom(x, t);
        if (!cloned && !RD.has(x)) {
            if (full)
                RD.makeSurface(x);
            else
                RD.make(x);
        }
        // (a view that waited: its own rules nothing has read yet, before its values go to the page)
        if (WAITING[x] !== undefined)
            runDueOf(x);
        const puts = firstWrites(t);
        for (const put of puts)
            put(x);
        // (and what the program gave it before it was shown that its template does not name)
        // (counted: a view given values of its own is no recipe for the others — a clone would show them)
        let own = 0;
        const sd = side[x];
        if (sd !== null && sd !== undefined)
            for (const n in sd) {
                const put = t.cls.attrs[n]?.put;
                if (put !== undefined && !puts.includes(put)) {
                    put(x);
                    own++;
                }
            }
        // (and what it was given before now that its template does not name: values.ts write)
        const early = EARLY[x];
        if (early !== undefined) {
            EARLY[x] = undefined;
            for (const n of early) {
                const put = t.cls.attrs[n]?.put;
                if (put !== undefined && !puts.includes(put)) {
                    put(x);
                    own++;
                }
            }
        }
        // (first shown: what it holds is built now, and shown with it below)
        if (WAITING[x] !== undefined)
            buildWaiting(x);
        justShown(x);
        // a view that takes the pointer: its sink is asked for on the first event that reaches it — but
        // one whose handlers claim something of the platform is wired at once: the wheel's listener, and
        // a drag, a hold or a touch, which a finger's gesture is decided for at touchdown (touch-action)
        if (takesPointerNow(x)) {
            if (RD.setInputLater !== undefined && !claimsPlatform(t))
                RD.setInputLater(x);
            else
                RD.setInput(x, sinkOf(x), wantsOf(t));
        }
        // (the first view of its template, written whole and wired: the recipe its later ones are cloned
        // from, so a clone holds what it would be given)
        if (!cloned && !full && own === 0)
            RD.keepRecipe?.(x, t);
        // its subtree is built before it goes into its parent: one insertion into the live page per
        // subtree, not one per view (each costs the browser — WebKit most — style and layer work)
        for (const k of kids[x])
            if (k >= 0)
                show(k, x, null);
        if (parent >= 0)
            RD.insert(parent, x, at);
        for (const m of MEMBERS[x] ?? [])
            tmplOf[m].cls.shown?.(m);
    };
    show(h, parentOf[h] >= 0 && RD.has(parentOf[h]) ? parentOf[h] : -1, before);
    // (a child list changed: what the parent holds — its reach, and its ancestors' — is stale)
    if (parentOf[h] >= 0)
        markReach(parentOf[h]);
    else
        markAllReach();
    if (parentOf[h] < 0 && host !== null)
        RD.attachRoot(host, h);
}
/** The deferral's counts (engine/deferral.ts reads them, for tests and tools): views whose surface
 *  waited, and views given one under a hidden ancestor (a stencil the renderer reads). */
export const DEFERRAL = { deferred: 0, hiddenCame: 0, stencil: 0 };
/** Hidden views whose subtree has no surfaces yet (realize). */
const WAITING_DOM = [];
/** Views made under a hidden ancestor that has its surface, filed under that ancestor (realize). */
const WAITING_UNDER = [];
forgetAt(WAITING_DOM, WAITING_UNDER);
/** `h`, shown once and hidden since, is shown again: the views made under it meanwhile come in, in
 *  their places (one under another ancestor still hidden is filed under that one instead). */
export function realizeUnder(h) {
    const w = WAITING_UNDER[h];
    if (w === undefined)
        return;
    WAITING_UNDER[h] = undefined;
    for (const k of w)
        if (alive(k) && !RD.has(k))
            inPlace(k);
}
function inPlace(h, evenHidden = false) {
    const p = parentOf[h];
    if (p < 0 || !RD.has(p))
        return;
    const sibs = kids[p], i = sibs.indexOf(h);
    let before = null;
    for (let j = i + 1; j < sibs.length && before === null; j++)
        if (sibs[j] >= 0 && RD.has(sibs[j]))
            before = sibs[j];
    realize(h, null, before, evenHidden);
    RD.reassertScroll?.(h);
}
/** `h` is shown: if its subtree waited for its surfaces, it gets them now, in its place among its
 *  parent's (a parent still waiting itself keeps it waiting with it). A mask's stencil is made while
 *  hidden (`evenHidden`). */
export function realizeWaiting(h, evenHidden = false) {
    if (WAITING_DOM[h] !== true)
        return;
    inPlace(h, evenHidden);
}
// ── discarding ───────────────────────────────────────────────────────────────────────────────
/** Take `h` and its subtree down, deepest first. Its presence ends — `onRetire` down the subtree,
 *  children first, while everything is still alive — unless it is only leaving a virtualized
 *  window (`evicted`: its record is still in the list, and a row will show it again). */
export function discard(h, alone = true, evicted = false) {
    if (!alive(h))
        return;
    if (parentOf[h] >= 0)
        markReach(parentOf[h]);
    else
        markAllReach();
    EXIT_SEAMS.dragged?.(h);
    if (!evicted)
        retire(h);
    if (!alive(h))
        return;
    leaving(h);
    const p = parentOf[h], scope = croot[h];
    // (what reads it by name — `app.box` — reads again: the name now answers nothing. Only where it
    // had one: a view made and let go by a rule — rich text's inline views — wakes no reader of names)
    const namesIn = (s) => { const out = []; if (s >= 0)
        for (const m of [named[s], ownNamed[s]])
            if (m)
                for (const k in m)
                    if (m[k] === h)
                        out.push(k); return out; };
    const inP = namesIn(p), inScope = scope !== p ? namesIn(scope) : [];
    GOING.push(h);
    try {
        takeDown(h);
    }
    finally {
        GOING.pop();
    }
    if (alive(p))
        for (const n of inP)
            nameMoved(p, n);
    if (scope >= 0 && alive(scope))
        for (const n of inScope)
            nameMoved(scope, n);
    // taken down on its own (script, a view made at run time): out of its parent's children. A list's
    // rows, a State's children (`alone` false) are let go by what rebuilds the parent's children itself.
    if (alone && p >= 0 && alive(p))
        childGone(p, h);
}
/** `onInit` down `h`'s subtree, each view after its children (a re-pointed row arriving at a record
 *  whose membership has not heard it). */
export function fireInitTree(h) {
    for (const k of [...kids[h]])
        if (k >= 0 && alive(k))
            fireInitTree(k);
    for (const m of [...(MEMBERS[h] ?? [])])
        if (alive(m))
            fireInitTree(m);
    if (alive(h))
        fireHandler(h, "onInit");
}
/** `onRetire` down `h`'s subtree, children first: its record left the list (a row parked or dropped
 *  after hears no more). */
export function retireTree(h) { if (alive(h)) {
    EXIT_SEAMS.dragged?.(h);
    retire(h);
} }
/** Has any view been built with an `onRetire`? Until one is, a retirement has no one to tell. */
let RETIRES = false;
function retire(h) {
    if (!RETIRES)
        return;
    // (a view still waiting never went live: nothing in it to retire)
    if (WAITING[h] !== undefined)
        return;
    // (nor one not live yet: it hears neither)
    const unborn = UNBORN.delete(h);
    for (const k of [...kids[h]])
        if (k >= 0 && alive(k))
            retire(k);
    for (const m of [...(MEMBERS[h] ?? [])])
        if (alive(m))
            retire(m);
    if (unborn)
        return;
    const t = tmplOf[h], f = t.handlers.get("onRetire") ?? t.methods.get("onRetire");
    if (f !== undefined)
        callHandler(f, h, []);
}
function takeDown(h) {
    for (const k of [...kids[h]])
        if (k >= 0 && alive(k))
            takeDown(k);
    for (const m of MEMBERS[h] ?? [])
        if (alive(m))
            takeDown(m);
    MEMBERS[h] = undefined;
    dropRules(h);
    if (RD !== null && RD.has(h))
        RD.drop(h);
    if (VIEW_ID[h] !== undefined) {
        kernel().viewRemove(VIEW_ID[h]);
        VIEW_ID[h] = -1;
    }
    forgetObject(h); // (first: it keeps what the view last was, read while its values stand)
    forgetValues(h);
    forgetRecord(h);
    forgetSlots(h);
    forgetProvisions(h);
    forgetExtent(h);
    forgetLayout(h);
    forgetReport(h);
    forgetEverywhere(h);
    const p = parentOf[h];
    if (p >= 0 && alive(p)) {
        // (out of its parent's children: at either end without moving the rest — a list let go row by
        // row, from the front or the back, costs each row one step, not a pass over those that remain)
        const ks = kids[p];
        if (ks.length > 0 && ks[0] === h)
            ks.shift();
        else if (ks.length > 0 && ks[ks.length - 1] === h)
            ks.pop();
        else {
            const i = ks.indexOf(h);
            if (i >= 0)
                ks.splice(i, 1);
        }
    }
    freeExtension(h);
    freeBlock(base[h], tmplOf[h].slots.names.length);
    // (its object once more, last: a forget hook above may have asked for it — a stale object would
    // answer for the next view this handle is given, with this one's class; nothing left to keep)
    forgetObject(h, false);
    releaseHandle(h);
}
//# sourceMappingURL=build.js.map