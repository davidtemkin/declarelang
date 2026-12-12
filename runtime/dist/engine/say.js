// engine/say — what the runtime says once: a refusal a layout keeps meeting, a call a renderer does
// not carry yet. Keyed by what it is about, so the second meeting says nothing.
const SAID = new Set();
/** Say `msg` (an error, or a warning) the first time `key` comes up. */
export function sayOnce(key, msg, warn = false) {
    if (SAID.has(key))
        return;
    SAID.add(key);
    if (warn)
        console.warn(msg);
    else
        console.error(msg);
}
//# sourceMappingURL=say.js.map