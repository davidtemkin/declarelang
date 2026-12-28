// engine/identity — `identityKey` on a single view: its identity is the key's value. A new value is
// a new view, built in its place from the same template; the old one goes — held by its exit
// animation where it names one (engine/exit.ts), showing what it showed — and the new one arrives,
// through its enter animation where it names one. (On a list's rows, `identityKey` is the list's:
// replicate.ts.)
import { untracked } from "../reactive.js";
import { tmplOf, parentOf, croot, named, ownNamed, alive } from "./store.js";
import { read } from "./values.js";
import { addInternalRule } from "./rules.js";
import { build, discard } from "./build.js";
import { replaceChild } from "./replicate.js";
import { nameMoved } from "./objects.js";
import { shouldHold, beginExit, isExiting, watchIdentity, namesExit } from "./exit.js";
/** A view whose `identityKey` is a rule: a change of its value replaces it. */
export function bindIdentity(h) {
    const t = tmplOf[h];
    if (parentOf[h] < 0 || !t.rules.some((r) => r.attr === "identityKey"))
        return;
    let first = true, last;
    addInternalRule(h, () => {
        const key = read(h, "identityKey");
        untracked(() => {
            if (first) {
                first = false;
                last = key;
                return;
            }
            if (Object.is(key, last) || !alive(h))
                return;
            last = key;
            replace(h);
        });
    });
    if (namesExit(t))
        watchIdentity(h);
}
function replace(old) {
    const p = parentOf[old], t = tmplOf[old], scope = croot[old];
    if (p < 0 || !alive(p) || REPLACED.has(old))
        return;
    REPLACED.add(old);
    const k = build(t, p, scope);
    replaceChild(p, old, k);
    // its name reaches the new view
    for (const [where, names] of [[scope, named[scope]], [p, ownNamed[p]]]) {
        if (where < 0 || names == null)
            continue;
        for (const n of Object.keys(names))
            if (names[n] === old) {
                names[n] = k;
                nameMoved(where, n);
            }
    }
    if (isExiting(old) || shouldHold(old))
        beginExit(old, () => { REPLACED.delete(old); discard(old); });
    else {
        REPLACED.delete(old);
        discard(old);
    }
}
const REPLACED = new Set();
//# sourceMappingURL=identity.js.map