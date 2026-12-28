// text-direction — which way a run of text reads, and where `start` and `end` put it on the page:
// the same answer for every runtime (main's text.ts, the engine's classes/text.ts).
/** A Text's alignment on the page: `start` and `end` by the run's direction,
 *  `left`, `center` and `right` as written. */
export function physicalAlign(a, dir) {
    if (a === "start")
        return dir === "rtl" ? "right" : "left";
    if (a === "end")
        return dir === "rtl" ? "left" : "right";
    return a === "center" || a === "right" ? a : "left";
}
/** A `direction` as the renderers write it: `leftToRight` is "ltr", `rightToLeft` "rtl"; "auto"
 *  and "inherit" as they are. (The CSS words are the renderers'; a program writes the words.) */
export function cssDirection(d) {
    return d === "rightToLeft" || d === "rtl" ? "rtl" : d === "leftToRight" || d === "ltr" ? "ltr" : d === "auto" ? "auto" : "inherit";
}
/** The direction a language is written in: right to left for Arabic, Hebrew, Persian, Urdu and
 *  the others Intl knows, else left to right. */
export function languageDirection(lang) {
    const tag = String(lang ?? "");
    if (tag === "")
        return "leftToRight";
    // (asked once per text: Intl.Locale is slow to build, and a program has few languages)
    let d = DIRECTION_OF.get(tag);
    if (d === undefined)
        DIRECTION_OF.set(tag, (d = directionOfTag(tag)));
    return d;
}
const DIRECTION_OF = new Map();
function directionOfTag(tag) {
    try {
        const loc = new Intl.Locale(tag);
        const info = typeof loc.getTextInfo === "function" ? loc.getTextInfo() : loc.textInfo;
        if (info?.direction !== undefined)
            return info.direction === "rtl" ? "rightToLeft" : "leftToRight";
    }
    catch { /* not a language tag: read its first part below */ }
    return /^(ar|he|iw|fa|ur|ps|sd|ug|yi|dv|ckb|syr)(-|_|$)/i.test(tag) ? "rightToLeft" : "leftToRight";
}
/** The base direction a Text's run is laid out in: its own `direction`, else
 *  the nearest ancestor's, else its language's; "auto" reads the first strong letter of the text. */
export function runDirection(t, rootDefault = "ltr") {
    let d = "inherit";
    for (let v = t; v != null && d === "inherit"; v = v.parent ?? null)
        d = cssDirection(v.direction);
    if (d === "inherit")
        return rootDefault;
    if (d === "rtl")
        return "rtl";
    if (d !== "auto")
        return "ltr";
    const first = /[\p{L}]/u.exec(String(t.text ?? ""));
    return first !== null && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(first[0]) ? "rtl" : "ltr";
}
//# sourceMappingURL=text-direction.js.map