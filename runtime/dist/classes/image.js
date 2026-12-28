// classes/image — Image: a picture from an address (`source`), fitted to its box (`fit`, aligned by
// `alignX`/`alignY`), optionally tinted (`tint`: a color over the bitmap's alpha).
//
// LOADING. The picture is asked for as the view is made and whenever `source` changes, shown or not (a
// hidden Image is how a drawing holds one, and how a program has a picture ready); only the latest
// request lands. On arrival: `naturalWidth`/`naturalHeight`, the natural size where nothing
// else sizes the view, `loaded`, and the bitmap a drawing paints from (`bitmap`). A failure sets
// `failed` (about the current source) and keeps whatever bitmap showed. A source that keeps turning
// back to an address whose load just failed (`source = { failed ? other : url }`) is caught after a
// few turns, said once, and held at the other address.
//
// The renderer serves an Image with a full surface (build.ts fullSurface): the DOM's image code.
//
//   IMAGE[h]   an Image's load state: the latest request, the bitmap, the turn-back watch
import { waitNear } from "../engine/image-priority.js";
import { defineClass, descends } from "../engine/describe.js";
import { tmplOf, rootOf, alive, onForget } from "../engine/store.js";
import { value, write } from "../engine/values.js";
import { ruleComputing } from "../engine/rules.js";
import { setByState, writeNatural } from "../engine/setter.js";
import { RD, shown, whenShown } from "../engine/host.js";
import { objectOf } from "../engine/objects.js";
import { labelOf } from "../engine/facts.js";
import { resolvePath } from "../asset-base.js";
import { profileAnswered, profileRequest, originWanted, noteOrigin } from "../reactive.js";
import { View } from "./view.js";
import { slicesOf } from "../nine-slice.js";
const IMAGE = [];
onForget((h) => { IMAGE[h]?.unwait?.(); IMAGE[h] = undefined; });
const stateOf = (h) => (IMAGE[h] ??= { seq: 0, bitmap: null, lastFailed: "", failedAt: 0, wentTo: "", returns: 0, held: false, asked: "", unwait: null });
/** A turn back to the failed address counts this soon after the failure; this many turns hold it. */
const RETURN_MS = 2000, RETURN_LIMIT = 3;
/** (Re)load `source`: as the view is made, and when it changes. */
function load(h) {
    const s = stateOf(h);
    // (the address it already asked for, arriving or arrived: one request — its source landing as it
    // is shown asks once)
    const want = String(value(h, "source") ?? "");
    if (want !== "" && want === s.asked && want !== s.lastFailed)
        return;
    const seq = ++s.seq;
    // (a newer load supersedes what was asked: that request no longer counts)
    s.asked = "";
    if (turnsBack(h, s))
        return;
    if (!s.held)
        write(h, "failed", false);
    const addr = String(value(h, "source") ?? "");
    if (addr === "") {
        s.asked = "";
        if (shown(h))
            RD.setImage?.(h, null);
        return;
    }
    if (typeof document === "undefined")
        return;
    s.asked = addr;
    // a lazy picture waits to be seen: on screen it asks first, near the screen after
    s.unwait?.();
    s.unwait = null;
    if (value(h, "lazy") === true) {
        s.unwait = waitNear(h, (on) => { s.unwait = null; if (seq === s.seq && alive(h))
            fetchBitmap(h, s, seq, addr, on ? "high" : "low"); });
        return;
    }
    fetchBitmap(h, s, seq, addr, "auto");
}
/** Ask the network for `addr`, at a priority: what is on screen first. */
function fetchBitmap(h, s, seq, addr, priority) {
    const img = document.createElement("img");
    img.fetchPriority = priority;
    img.decoding = "async";
    const resolved = resolvePath(addr, objectOf(rootOf(h)));
    const asked = profileRequest("image", objectOf(h), resolved);
    img.onload = () => {
        profileAnswered(asked, true);
        if (seq !== s.seq || !alive(h))
            return; // superseded, or gone
        // (the turn it opens is named by the view and the file that arrived)
        if (originWanted())
            noteOrigin(`Image loaded on ${labelOf(h)} (${addr.slice(addr.lastIndexOf("/") + 1, addr.lastIndexOf("/") + 61)})`, objectOf(h));
        if (addr === s.lastFailed) {
            s.lastFailed = s.wentTo = "";
            s.returns = 0;
        }
        write(h, "naturalWidth", img.naturalWidth);
        write(h, "naturalHeight", img.naturalHeight);
        // its natural size, where nothing sets or computes its own
        const t = tmplOf[h];
        if (!t.written.has("width") && (setByState(h, "width") || ruleComputing(h, "width") < 0))
            writeNatural(h, "width", img.naturalWidth);
        if (!t.written.has("height") && (setByState(h, "height") || ruleComputing(h, "height") < 0))
            writeNatural(h, "height", img.naturalHeight);
        s.bitmap = img;
        write(h, "loaded", true);
        if (shown(h))
            RD.setImage?.(h, img);
    };
    img.onerror = () => {
        profileAnswered(asked, false);
        if (seq !== s.seq || !alive(h))
            return;
        s.asked = "";
        if (addr !== s.lastFailed) {
            s.lastFailed = addr;
            s.wentTo = "";
            s.returns = 0;
        }
        s.failedAt = Date.now();
        write(h, "failed", true);
    };
    img.src = resolved;
}
/** Is this load the source turning back to the address that just failed, once too often? */
function turnsBack(h, s) {
    const addr = String(value(h, "source") ?? "");
    if (s.lastFailed === "")
        return false;
    if (addr !== s.lastFailed) {
        if (s.wentTo === "")
            s.wentTo = addr;
        else if (addr !== s.wentTo) {
            s.lastFailed = s.wentTo = "";
            s.returns = 0;
            s.held = false;
        }
        return false;
    }
    if (s.held) {
        write(h, "failed", true);
        return true;
    }
    if (s.wentTo === "" || Date.now() - s.failedAt > RETURN_MS) {
        s.wentTo = "";
        s.returns = 0;
        return false;
    }
    if (++s.returns < RETURN_LIMIT)
        return false;
    s.held = true;
    write(h, "failed", true);
    console.error(`[Declare] ${labelOf(h)}: its source keeps turning back to "${addr.slice(0, 80)}", whose load failed — a source that reads the Image's own \`failed\` (\`source = { failed ? other : url }\`) clears it by moving away, so it turns back again. It now holds "${s.wentTo.slice(0, 80)}". \`failed\` speaks about the current source: put the other picture under this one instead (\`Image [ source = other ]\`, then this Image with \`source = { url }\` and \`visible = { !this.failed }\`)`);
    return true;
}
// shown: what arrived before (a view shown later takes it)
whenShown((h) => {
    if (!descends(tmplOf[h]?.cls ?? null, "Image"))
        return;
    const s = IMAGE[h];
    if (s?.bitmap != null)
        RD.setImage?.(h, s.bitmap);
    const cut = slicesOf(value(h, "slice"));
    if (cut !== null)
        RD.setImageSlice?.(h, cut);
});
const align = (h) => { if (shown(h))
    RD.setImageAlign?.(h, String(value(h, "alignX")), String(value(h, "alignY"))); };
export const Image = defineClass("Image", View, {
    // (its views are a full surface of the renderer's, not a bare element)
    fullSurface: true,
    attrs: {
        source: { def: "", kind: "value", put: load },
        // ask for the bitmap only when it is about to be seen: on screen, or within a screen of it
        lazy: { def: false, kind: "boolean", put: (h) => { if (value(h, "loaded") !== true)
                load(h); } },
        fit: { def: "none", kind: "value", put: (h) => { if (shown(h))
                RD.setImageStretch?.(h, value(h, "fit")); } },
        alignX: { def: "center", kind: "value", put: align },
        alignY: { def: "center", kind: "value", put: align },
        tint: { def: null, kind: "value", color: true, put: (h) => { if (shown(h))
                RD.setImageTint?.(h, value(h, "tint")); } },
        slice: { def: null, kind: "value", put: (h) => { if (shown(h))
                RD.setImageSlice?.(h, slicesOf(value(h, "slice"))); } },
        loaded: { def: false, kind: "boolean", readOnly: true },
        failed: { def: false, kind: "boolean", readOnly: true },
        naturalWidth: { def: 0, kind: "number", readOnly: true },
        naturalHeight: { def: 0, kind: "number", readOnly: true },
        // what a drawing paints it from (`d.drawImage(pic, …)`): the loaded element, or null
        $bitmap: { def: null, kind: "value", readOnly: true, get: (h) => IMAGE[h]?.bitmap ?? null },
    },
    methods: {
        // what it is to assistive technology
        $leafRole: (() => "image"),
    },
    rules: [load],
});
//# sourceMappingURL=image.js.map