// engine/template — what one use site of a class makes, shared by every instance made there.
//
// A template is a class description (describe.ts) plus everything the class bodies and the use
// site write: the block's initial values, the values that are not numbers, the attributes bound
// by a rule (`{ }` bodies, `:` paths, percentages), the methods and handlers, the children and
// members it builds, and — for a list — the row template and the path its rows come from.
//
// Templates are made once per use site, at load (from the program's elements, which the compiler
// has already lowered: literals arrive as values). Every instance made there copies `init` into
// its block and binds `rules` (rules.ts), so ten thousand rows share one template.
//
// SOURCES. A use site's attributes come from its class's bodies, base first, then the use site
// itself: a later source replaces an earlier one's attribute. A class body's rules bind in the
// class's own scope (`classroot` is the instance); the use site's bind outward (`classroot` is
// the instance whose body the use site is written in).
/** What a State of `t`'s overrides, as `t`'s views take it: on a view that names an exit animation
 *  (`goes`), its `visible` is given to `$wantVisible`. (A class's State is one template for every use
 *  of the class, so the State is left as it is.) */
export function overridesOn(t, state) {
    if (t.goes !== true || !state.overrides.some((o) => o.attr === "visible"))
        return state.overrides;
    let mine = GOING.get(state);
    if (mine === undefined)
        GOING.set(state, (mine = state.overrides.map((o) => (o.attr === "visible" ? { ...o, attr: "$wantVisible" } : o))));
    return mine;
}
const GOING = new WeakMap();
/** The names a State's children carry, program-wide: a name that comes and goes as its State is
 *  applied and removed, so reading it subscribes (objects.ts). */
export const STATE_CHILD_NAMES = new Set();
/** Every attribute a view of `t` can ever be given by its program, beyond its class's default: what
 *  its sources write (a literal, a rule, a path — `written`), what a State of its own overrides while
 *  applied, and what an animator of its own drives. One answer per template, worked out on the first
 *  ask (its States are lowered by then). A script's write at run time is the instance's own, asked
 *  of the instance (values.ts side values, wrote.ts wroteByScript). */
const MAY = new WeakMap();
export function maySet(t, attr) {
    let s = MAY.get(t);
    if (s === undefined) {
        const all = new Set(t.written);
        for (const c of [...t.children, ...t.members]) {
            if (c.family === "state")
                for (const o of c.t.overrides)
                    all.add(o.attr);
            if (c.family === "animator" && typeof c.t.values.attribute === "string")
                all.add(c.t.values.attribute);
        }
        MAY.set(t, (s = all));
    }
    return s.has(attr);
}
//# sourceMappingURL=template.js.map