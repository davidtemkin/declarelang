// literal-read — a literal's value, as a slot holds it.
//
// A compiled program ships its checked literals as values (compiler lower-literals.ts:
// `kind: "value"`); a literal that stayed as written (an unchecked tree, a routed program
// whose literal the compile could not ship) is coerced here by its slot's type. One reading,
// for whatever builds instances from a program.
import { DeclareError } from "./errors.js";
import { coerce, describeLiteral } from "./value.js";
/** A literal's value: the one the compile shipped, or the written form coerced
 *  by the slot's type (a routed tree carries it wherever a literal stayed as
 *  written). */
export function literalValue(v, type, where, pos, unchecked = false) {
    if (v.kind === "value")
        return v.value;
    const c = type != null ? coerce(type, v) : null;
    // a tree no compile checked (a hand-built one, a test's fragment) is told what the checker says
    if (unchecked && c !== null && !c.ok)
        throw new DeclareError(`${where} expects ${c.expected}, got ${c.found ?? describeLiteral(v)}`, v.pos ?? pos);
    if (c === null || !c.ok) {
        // Unreachable off a genuinely checked program — reached only when an
        // artifact and its runtime have drifted apart, so say exactly that.
        throw new DeclareError(`${where}: this precompiled program does not match its runtime (rebuild the artifact)`, pos);
    }
    return c.value;
}
/** A declaration's starting value (undefined: none — the slot starts
 *  undefined, or a `{ }` default stands as its rule). */
export function declDefault(d, owner) {
    const v = d.def;
    if (v === null || v.kind === "code")
        return undefined;
    // a bare `[tl, tr, br, bl]` on a radius or inset slot, and a bare list on an
    // array slot — frozen, like the same forms on a view's own attribute
    if (v.kind === "list" && d.route === "corners")
        return Object.freeze(v.items.map((it) => (it.kind === "number" ? it.value : 0)));
    if (v.kind === "list" && d.route === "list")
        return literalList(v.items);
    return literalValue(v, d.slotType, `${owner}.${d.name}'s default`, d.pos);
}
/** A bare `[ … ]` literal on an array slot, materialized: plain values —
 *  numbers, strings, booleans, null, colors — frozen, because a bare literal
 *  is set once and the value the slot holds is not something a later push
 *  should appear to change. check.ts vetted the item kinds. */
export function literalList(items) {
    return Object.freeze(items.map((it) => {
        if (it.kind === "number" || it.kind === "string" || it.kind === "value")
            return it.value;
        if (it.kind === "hexColor") {
            const c = coerce({ kind: "color" }, it);
            return c.ok ? c.value : null;
        }
        if (it.kind === "ident") {
            if (it.name === "null")
                return null;
            if (it.name === "true")
                return true;
            if (it.name === "false")
                return false;
            const c = coerce({ kind: "color" }, it);
            return c.ok ? c.value : null;
        }
        return null;
    }));
}
//# sourceMappingURL=literal-read.js.map