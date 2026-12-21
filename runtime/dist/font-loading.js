// font-loading — what a Font needs of the machine it runs on, whatever runtime holds the Font: the
// face loader (the browser's FontFace and document.fonts, or a host's), and which font text actually
// reaches (a family list is tried in order: a declared font is demanded only when no family before
// it is available here).
import { counts } from "./metric-sources.js";
import { textWidth } from "./measure.js";
import { familyCss, isFontValue, provideFontDemand, FONT_DEMAND } from "./font-value.js";
// ── which font text actually reaches ─────────────────────────────────────────
// A family list is tried in order and the first family this machine has wins,
// so a declared font is demanded only when no family before it is available
// (font-value.ts). Here, because only a program with a Font needs it.
/** CSS's generic families: always available. */
const GENERICS = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "math", "emoji", "fangsong"]);
const AVAILABLE = new Map();
// Whether this machine has a family: text set in "name, monospace" measures
// differently from "monospace" alone only if the name resolved — the browser (and
// the Mac host's text engine) skip a name they cannot find. Tried against two
// generics, so a face that happens to match one's widths is still seen. An
// identifier is written bare, as a keyword (`-apple-system` quoted is a family
// NAME, which no browser has); anything else is quoted.
const PROBE_TEXT = "mmmmmmmmmmlli1WwQ@";
function familyAvailable(name) {
    const css = /^[-_a-zA-Z][-_a-zA-Z0-9]*$/.test(name) ? name : `"${name.replace(/"/g, "")}"`;
    for (const generic of ["monospace", "serif"]) {
        if (Math.abs(textWidth(PROBE_TEXT, `72px ${css}, ${generic}`) - textWidth(PROBE_TEXT, `72px ${generic}`)) > 0.5)
            return true;
    }
    return false;
}
/** Whether a family string (one name, or a comma list) names something this machine has. */
function stringAvailable(s) {
    for (const raw of s.split(",")) {
        const name = raw.trim().replace(/^["']|["']$/g, "");
        if (name === "")
            continue;
        if (GENERICS.has(name.toLowerCase()))
            return true;
        let known = AVAILABLE.get(name);
        if (known === undefined) {
            known = familyAvailable(name);
            AVAILABLE.set(name, known);
        }
        if (known)
            return true;
    }
    return false;
}
/** Resolve every family slot in a tree — resolving is what demands. */
function touch(n) {
    const o = n;
    try {
        if ("fontFamily" in o)
            familyCss(o.fontFamily);
        if ("codeFamily" in o)
            familyCss(o.codeFamily);
        const ts = o.textStyles;
        if (ts !== null && typeof ts === "object")
            for (const st of Object.values(ts))
                if (st && typeof st === "object")
                    familyCss(st.fontFamily);
    }
    catch { /* a slot not readable yet is resolved when its view measures */ }
    for (const c of o.children ?? [])
        touch(c);
}
provideFontDemand({
    /** The font text will reach in `v`, if any: the first font no available
     *  family before it hides. Idempotent — a font asked twice loads once. */
    reached(v) {
        for (const e of v) {
            if (typeof e === "string") {
                if (stringAvailable(e))
                    return;
                continue;
            }
            if (isFontValue(e)) {
                e[FONT_DEMAND]?.();
                return;
            }
        }
    },
    touch,
});
function browserHost() {
    // The BROWSER's FontFace, by its global name — this module's own FontFace
    // is the language's class of that name, and shadows it here.
    const Native = globalThis.FontFace;
    if (Native === undefined || typeof document === "undefined")
        return null;
    const set = document.fonts;
    return {
        load: async (family, src, d) => { const face = new Native(family, src, d); await face.load(); counts.faces++; return face; },
        add: (h) => set.add(h),
        remove: (h) => set.delete?.(h),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h),
    };
}
let host;
export const hostNow = () => (host === undefined ? (host = browserHost()) : host);
/** Replace the face loader (tests); null restores the environment's own. */
export function setFontHost(h) { host = h ?? undefined; }
/** THE START-UP GATE (a host that paints only what it has measured — the GPU worker, the Mac): settled
 *  once no declared font is still inside its wait for its faces. The Font class answers it when it is
 *  in the build; with none, nothing waits. */
// (kept in font-value.ts, which every build carries: the page's first look waits on it too, engine/page.ts)
export { provideFontsSettled, fontsSettled } from "./font-value.js";
// The faces the page has LOADED (for the raster worker's second realm) are kept in
// the face table (face-table.ts) — a leaf every program ships — so the raster
// client and the feature families never import this module.
// ── FontFace ─────────────────────────────────────────────────────────────────────
//# sourceMappingURL=font-loading.js.map