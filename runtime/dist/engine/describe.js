// engine/describe — what a class is, as data the engine runs.
//
// A class description says, for each attribute: its default, whether it is a number (a cell in
// the view's block), a boolean (a cell holding 0 or 1) or another value (the store's side
// table), how two values compare, and what happens when it changes (`put`: the write to the
// host, by handle). It also names the class's methods — the functions script code and Declare
// code may call — and the internal rules each instance runs.
//
// Built-in classes describe themselves with `defineClass` (runtime/src/classes/*). A Declare
// class (the library's, or a program's) is described from its declaration by `describeDeclared`,
// on top of its base class's description: its declared attributes add slots, its methods add
// methods. What a class body WRITES (`width = 100`, `fill = { … }`) is not part of the
// description: it is a source of the class's templates (template.ts), as a use site's writes are.
//
// SLOT LAYOUT. A description lays out its base's slots first, in the same order, and appends its
// own. So an attribute keeps one offset in every subclass, and View's geometry (x, y, width,
// height, visible, the transform) sits at the offsets the kernel was told once
// (kernel_view_layout) for every view, whatever its class.
/** THE KERNEL'S VIEW FIELDS: the attributes the kernel reads at fixed offsets in every view's block
 *  (its native layouts, extents and visibility). Every view's block starts with the FIXED ones, in
 *  this order; the EXTENSION ones are at fixed offsets in a block of their own (engine/values.ts).
 *  classes/view.ts sets them. */
let VIEW_FIXED = [];
let VIEW_EXT = [];
export const VIEW_EXT_INDEX = Object.create(null);
export function setViewFixed(names, ext) {
    VIEW_FIXED = names;
    VIEW_EXT = ext;
    ext.forEach((n, i) => { VIEW_EXT_INDEX[n] = i; });
}
export function viewFixed() { return VIEW_FIXED; }
export function viewExt() { return VIEW_EXT; }
const BUILT_IN = new Map();
/** A built-in class: its attributes, methods and rules on top of `base`'s. */
export function defineClass(name, base, def) {
    const d = derive(name, base, def, false);
    BUILT_IN.set(name, d);
    return d;
}
/** The built-in class of that name, if there is one. */
export function builtIn(name) { return BUILT_IN.get(name); }
/** Every built-in class's name (engine/all-classes.ts defines them). */
export function builtInNames() { return [...BUILT_IN.keys()]; }
/** A Declare class's description: its base's, plus its declared attributes and methods. */
export function describeDeclared(name, base, def) {
    return derive(name, base, def, true);
}
function kindOf(spec) {
    if (spec.kind !== undefined)
        return spec.kind;
    if (spec.get !== undefined)
        return "value";
    if (typeof spec.def === "boolean")
        return "boolean";
    if (typeof spec.def === "number" || (spec.def === null && spec.nullable === true))
        return "number";
    return "value";
}
function derive(name, base, def, declared) {
    const attrs = Object.assign(Object.create(null), base?.attrs);
    // the base's block first, as laid out; then each new block attribute in declaration order
    const index = Object.assign(Object.create(null), base?.slots.index);
    const names = [...(base?.slots.names ?? [])];
    const kinds = [...(base?.slots.kinds ?? [])];
    const nullable = [...(base?.slots.nullable ?? [])];
    for (const [attr, spec] of Object.entries(def.attrs ?? {})) {
        attrs[attr] = spec;
        const kind = kindOf(spec);
        if (kind === "value") {
            index[attr] = undefined;
            continue;
        } // (redeclared as a value: off the block)
        if (index[attr] !== undefined) {
            nullable[index[attr]] = spec.nullable === true;
            continue;
        } // keeps its slot
        index[attr] = names.length;
        names.push(attr);
        kinds.push(kind === "boolean" ? "b" : "n");
        nullable.push(spec.nullable === true);
    }
    const defaults = new Float64Array(names.length), defaultNulls = new Uint8Array(names.length);
    names.forEach((attr, i) => {
        const v = attrs[attr].def;
        if (v === null || v === undefined)
            defaultNulls[i] = nullable[i] ? 1 : 0;
        else
            defaults[i] = kinds[i] === "b" ? (v ? 1 : 0) : v;
    });
    return {
        name, base, family: def.family ?? base?.family ?? "node", declared,
        attrs,
        slots: { index, names, kinds, nullable, defaults, defaultNulls },
        methods: Object.assign(Object.create(null), base?.methods, def.methods),
        rules: def.replacesRules === true ? [...(def.rules ?? [])] : [...(base?.rules ?? []), ...(def.rules ?? [])],
        make: def.make ?? base?.make ?? null,
        ruleAttrs: [...(base?.ruleAttrs ?? []), ...(def.ruleAttrs ?? [])],
        shown: def.shown ?? base?.shown ?? null,
        symbols: [...(base?.symbols ?? []), ...(def.symbols ?? [])],
        fullSurface: def.fullSurface ?? base?.fullSurface ?? false,
    };
}
/** Is `d` the class named `name`, or one descending from it? */
export function descends(d, name) {
    for (let c = d; c !== null; c = c.base)
        if (c.name === name)
            return true;
    return false;
}
//# sourceMappingURL=describe.js.map