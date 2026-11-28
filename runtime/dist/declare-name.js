// declare-name.ts — A CLASS'S NAME IN THE PROGRAM'S TERMS, in every build.
//
// A message or a rule's label that names a class by `constructor.name` names
// the JavaScript class, which a shipped build minifies: an error about a Text
// read `No.text is bound by a constraint`, and the same program built slimmer
// said `pi.text`. The name an author knows is, in order:
//   - the one the program stamped on a class it declares (instantiate.ts
//     synthesize() defines a non-configurable `name`);
//   - the runtime class's name in the registry's tables. The registry (or a
//     build's slimmed one, declarec.mjs) hands them over as it loads, and they
//     are read when the first name is asked, once every module has loaded: a
//     slimmed registry's entries are getters an import cycle can reach early.
//     This module imports nothing, so that cycle cannot reach it.
const NAMED = new WeakMap();
let source = null;
/** The registry's tables, to be read when a name is first asked. */
export function nameClassesFrom(f) { source = f; }
/** The class of `n` as the program names it: stamped, else registered, else its JavaScript name. */
export function declareName(n) {
    const ctor = n.constructor;
    if (typeof ctor !== "function")
        return "Node";
    if (source !== null) {
        const f = source;
        source = null;
        for (const t of f())
            for (const k in t) {
                const c = t[k];
                if (typeof c === "function" && !NAMED.has(c))
                    NAMED.set(c, k);
            }
    }
    let registered = null;
    for (let c = ctor; typeof c === "function"; c = Object.getPrototypeOf(c)) {
        const d = Object.getOwnPropertyDescriptor(c, "name");
        if (d?.configurable === false)
            return d.value; // stamped: always a name
        registered ??= NAMED.get(c) ?? null;
        // a class written in JavaScript (a host's own subclass): a development build
        // keeps its name, so it names itself there; a shipped one minifies it
        if (c === ctor && registered === null && typeof d?.value === "string" && d.value !== "" && (typeof __DECLARE_PRODUCTION__ === "undefined" || !__DECLARE_PRODUCTION__))
            return d.value;
    }
    return registered ?? (ctor.name || "View");
}
/** Whether `n` is an instance of the class the program calls `name`, or of a class
 *  descending from it — asked by name, so the asker need not import the class
 *  (RuntimeMetrics' walk counts Images and Datasets in a build that may have none). */
export function descendsFromNamed(n, name) {
    if (source !== null)
        declareName(n); // registers the tables' names on first use
    for (let c = n.constructor; typeof c === "function"; c = Object.getPrototypeOf(c)) {
        const d = Object.getOwnPropertyDescriptor(c, "name");
        if (d?.configurable === false && d.value === name)
            return true;
        if (NAMED.get(c) === name)
            return true;
        if (d?.value === name)
            return true; // a runtime class by its own name (an unminified build)
    }
    return false;
}
/** Where each program class was declared, "inbox.declare:48:5" — a debug build's
 *  answer to "which class grew" (RuntimeMetrics' byClass and growth, memory.md). */
const SOURCE = new WeakMap();
export function noteClassSource(c, pos) {
    if (pos === undefined || (typeof __DECLARE_PRODUCTION__ !== "undefined" && __DECLARE_PRODUCTION__))
        return;
    SOURCE.set(c, `${pos.file !== undefined ? pos.file + ":" : ""}${pos.line}:${pos.col}`);
}
export function classSource(c) { return SOURCE.get(c); }
//# sourceMappingURL=declare-name.js.map