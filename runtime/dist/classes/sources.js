// classes/sources — members that hear a service: each handler such a member declares is subscribed
// to one of the service's channels as the member is built, owned by it (a service scopes what it
// sends by the program its owner is in), and unsubscribed when it is discarded.
//
//   KeyListener — the keyboard's raw stream (it fires even while a text field has focus), the
//                 overlay navigation claim, and a command key held.
//
//   OFFS[h]   the unsubscribes of `h`'s channels
import { defineClass } from "../engine/describe.js";
import { onForget, tmplOf } from "../engine/store.js";
import { objectOf, callHandler } from "../engine/objects.js";
import { settleIfIdle } from "../reactive.js";
import { Keys } from "../keys.js";
import { Node } from "./node.js";
const OFFS = [];
onForget((h) => { const offs = OFFS[h]; OFFS[h] = undefined; if (offs !== undefined)
    for (const off of offs)
        off(); });
/** A source's class rule: each declared handler of `channels` subscribed, owned by the member. */
function hears(channels) {
    return (h) => {
        const t = tmplOf[h];
        const offs = [];
        for (const [name, subscribe] of Object.entries(channels)) {
            const m = t.handlers.get(name);
            if (m === undefined)
                continue;
            offs.push(subscribe((arg) => { callHandler(m, h, [arg]); settleIfIdle(); }, objectOf(h)));
        }
        if (offs.length > 0)
            OFFS[h] = offs;
    };
}
export const KeyListener = defineClass("KeyListener", Node, {
    rules: [hears({
            onKeyDown: (fn, owner) => Keys.onKeyDown(fn, owner),
            onKeyUp: (fn, owner) => Keys.onKeyUp(fn, owner),
            onNavClaim: (fn) => Keys.onNavClaim(fn),
            onCommandHeld: (fn) => Keys.onCommandHeld(fn),
        })],
});
//# sourceMappingURL=sources.js.map