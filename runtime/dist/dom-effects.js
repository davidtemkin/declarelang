// The DOM renderer's realization of the effects a program has to NAME: the
// `colorize` filter (an SVG colour matrix CSS can reference) and the `mask`
// slot (CSS mask-image). Its own file so a production build carries it only for
// a program that writes `colorize` or sets a `mask` (the `dom-effects` capability, compiler/src/capabilities.ts);
// the filter and backdrop lists' CSS is effects.ts's.
import { colorToCss, gradientCss } from "./value.js";
import { rasterPad, replay } from "./draw.js";
let maskWarned = false;
function warnMaskStencil() {
    if (maskWarned)
        return;
    maskWarned = true;
    console.warn("[Declare] a mask stencil on the DOM renderer must be an Image or a view with draw() — its alpha is what CSS mask-image can take; other stencils mask on the canvas and Mac renderers only.");
}
/** `colorize(color)` in a filter list has no CSS function: it is an SVG
 *  `feColorMatrix` that maps every pixel to the colour and keeps alpha —
 *  registered once per colour in a zero-size <svg> the document keeps, and
 *  referenced as `url(#id)` inside the element's `filter:` list. */
const tintRefs = new WeakMap();
export function tintFilterRef(doc, color) {
    const c = color ?? 0;
    let refs = tintRefs.get(doc);
    if (refs === undefined) {
        refs = new Map();
        tintRefs.set(doc, refs);
    }
    const hit = refs.get(c);
    if (hit !== undefined)
        return hit;
    const css = colorToCss(c); // #rrggbb or #rrggbbaa
    const r = parseInt(css.slice(1, 3), 16) / 255, g = parseInt(css.slice(3, 5), 16) / 255, b = parseInt(css.slice(5, 7), 16) / 255;
    const a = css.length === 9 ? parseInt(css.slice(7, 9), 16) / 255 : 1;
    const id = "declare-tint-" + css.slice(1);
    let host = doc.getElementById("declare-svg-filters");
    if (host === null) {
        const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.id = "declare-svg-filters";
        svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
        doc.body.appendChild(svg);
        host = svg;
    }
    const f = doc.createElementNS("http://www.w3.org/2000/svg", "filter");
    f.id = id;
    f.setAttribute("color-interpolation-filters", "sRGB");
    const m = doc.createElementNS("http://www.w3.org/2000/svg", "feColorMatrix");
    m.setAttribute("type", "matrix");
    m.setAttribute("values", `0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 0 0 0 ${a} 0`);
    f.appendChild(m);
    host.appendChild(f);
    const ref = `url(#${id})`;
    refs.set(c, ref);
    return ref;
}
/** The soft mask (graphics-pass.md §2) onto `s`'s element: CSS `mask-image`. A
 *  gradient masks by its alpha over the box. A STENCIL view masks by its painted
 *  alpha at its own box — and the DOM can only hand CSS a bitmap it already
 *  holds: an Image stencil's source, or a draw() stencil's raster (re-exported
 *  when it re-rasterizes — `maskUsers`). Any other stencil is refused with one
 *  warning; the canvas and Mac backends take any view. */
/** A stencil view's drawing, as the DOM renderer holds it (engine/dom-renderer.ts), and the views
 *  each stencil masks: a stencil that paints again is re-exported to them (stencilRepainted). */
let STENCIL_DRAWING = null;
export function provideStencilDrawing(f) { STENCIL_DRAWING = f; }
const MASKED = new Map();
/** Each masked view's mask (an element once masked keeps its entry, so taking the mask off clears it). */
const MASK = new WeakMap();
/** A view's mask (null: none). */
export function setMask(el, spec) {
    if (spec === null && !MASK.has(el))
        return; // never masked: nothing to clear
    MASK.set(el, spec);
    applyDomMask(el);
}
/** stencils already asked once: a second ask with nothing to export is said */
const SETTLED = new Set();
export function stencilRepainted(stencil) { MASKED.get(stencil)?.forEach((u) => applyDomMask(u)); }
/** A view gone: it masks nothing, and is no stencil. */
export function forgetStencil(h, el) { MASKED.delete(h); if (el !== undefined)
    for (const u of MASKED.values())
        u.delete(el); }
function applyDomMask(el) {
    const st = el.style;
    const set = (image, size, position) => {
        st.maskImage = image;
        st.webkitMaskImage = image;
        st.maskSize = size;
        st.webkitMaskSize = size;
        st.maskPosition = position;
        st.webkitMaskPosition = position;
        st.maskRepeat = "no-repeat";
        st.webkitMaskRepeat = "no-repeat";
    };
    const spec = MASK.get(el) ?? null;
    if (spec === null) {
        set("", "", "");
        return;
    }
    if (spec.kind === "gradient") {
        set(gradientCss(spec.gradient), "100% 100%", "0 0");
        return;
    }
    const stencil = spec.stencil;
    // (an Image stencil is a surface, with its bitmap; any other is a view's own element, its drawing
    // the renderer's)
    const surf = (stencil.$surface ?? {});
    const k = stencil.stencilHandle;
    let users = MASKED.get(k);
    if (users === undefined)
        MASKED.set(k, (users = new Set()));
    users.add(el);
    const img = surf.imgEl ?? null, drawing = STENCIL_DRAWING?.(k) ?? null;
    const m = maskBitmap(img, drawing, surf);
    if (m === null) {
        // an Image still loading (its arrival re-applies), or a stencil this
        // renderer cannot export — a filled box, a text run: said once, since
        // the canvas and Mac renderers take any view and the difference is
        // this renderer's (mask-image wants a bitmap it already holds)
        // (an Image stencil is a surface from the start: one still loading is not refused)
        if (img === null && drawing === null && !("imgEl" in surf) && SETTLED.has(k))
            warnMaskStencil();
        SETTLED.add(k);
        set("", "", "");
        return;
    }
    set(m.url, `${m.w}px ${m.h}px`, `${stencil.x + stencil.$positionLead("x") + m.x}px ${stencil.y + stencil.$positionLead("y") + m.y}px`);
}
const FIT_FRAC = { start: 0, center: 0.5, end: 1 };
/** Where an Image's bitmap paints in its box — the stretch and alignment the
 *  surface hands CSS (applyStretch), as a rect. */
function imagePaintRect(s, img) {
    const nw = img.naturalWidth, nh = img.naturalHeight;
    const fw = s.frameW ?? 0, fh = s.frameH ?? 0;
    if ((s.stretch === "cover" || s.stretch === "contain") && nw > 0 && nh > 0) {
        const k = s.stretch === "cover" ? Math.max(fw / nw, fh / nh) : Math.min(fw / nw, fh / nh);
        const w = nw * k, h = nh * k;
        const fx = FIT_FRAC[s.alignX ?? "center"] ?? 0.5, fy = FIT_FRAC[s.alignY ?? "center"] ?? 0.5;
        return { x: (fw - w) * fx, y: (fh - h) * fy, w, h };
    }
    return { x: 0, y: 0,
        w: s.stretch === "width" || s.stretch === "both" ? fw : nw,
        h: s.stretch === "height" || s.stretch === "both" ? fh : nh };
}
/** A surface's paint as a mask bitmap, in its own coordinates: an Image's
 *  source over its box, or a draw() recording rendered to a data URL at its
 *  bounds — rendered here even when the view is hidden (the stencil idiom),
 *  since a hidden view holds no raster of its own. */
function maskBitmap(img, d, s) {
    if (img instanceof HTMLImageElement) {
        if (!img.complete || img.naturalWidth === 0)
            return null;
        const r = imagePaintRect(s, img);
        return { url: `url("${img.src}")`, x: r.x, y: r.y, w: r.w, h: r.h };
    }
    if (d === null || d.bounds === null)
        return null;
    const pad = rasterPad(d);
    const b = { x: d.bounds.x - pad, y: d.bounds.y - pad, w: d.bounds.w + 2 * pad, h: d.bounds.h + 2 * pad };
    const k = window.devicePixelRatio || 1;
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.ceil(b.w * k));
    c.height = Math.max(1, Math.ceil(b.h * k));
    const g = c.getContext("2d");
    g.setTransform(k, 0, 0, k, -b.x * k, -b.y * k);
    replay(g, d);
    return { url: `url("${c.toDataURL()}")`, x: b.x, y: b.y, w: b.w, h: b.h };
}
//# sourceMappingURL=dom-effects.js.map