// engine/drawing — a view's own painting: its `draw(d)` method, recorded as a display list
// (draw.ts) and painted by the renderer behind the view's children.
//
// The method runs as a rule of the view's: what it reads — its size, its program's state, a
// provided color — records it again when it changes. A view no one can see — it or a view around it
// hidden — records nothing (it reads only whether it is shown), and records once it is. The list reaches the renderer
// at the settle's close (a host write is never made during a rule), and again when the view is
// first shown.
//
//   LIST[h]   the drawing `h` last recorded
import { afterSettleAlways, untracked, kernel, trackCell, touchCell, noteEffect } from "../reactive.js";
import { record } from "../draw.js";
import { tmplOf, parentOf, alive, onForget } from "./store.js";
import { read } from "./values.js";
import { addInternalRule } from "./rules.js";
import { callMethod } from "./objects.js";
import { RD, shown, whenShown } from "./host.js";
import { sharedClock } from "../animate.js";
import { labelOf } from "./facts.js";
const LIST = [];
const DUE = new Set();
let armed = false;
onForget((h) => {
    if (LIST[h] !== undefined)
        LIST[h] = undefined;
    DUE.delete(h);
    // (its scale at rest goes with it: a timer left would give the next view its handle is given this
    // view's scale, and a scale left would stop that view setting its own)
    if (REST[h] !== undefined) {
        clearTimeout(REST[h]);
        REST[h] = undefined;
    }
    if (SEEN[h] !== undefined)
        SEEN[h] = undefined;
});
/** View's own rule: a view whose class or site declares `draw(d)` paints what it draws. */
/** Views another view masks itself with (`mask = { stencil }`): the renderer reads a stencil's
 *  drawing even while it is hidden, so its drawing records then too. */
const STENCIL = new Set();
const STENCIL_CELL = [];
onForget((h) => { STENCIL.delete(h); const c = STENCIL_CELL[h]; if (c !== undefined && c >= 0) {
    STENCIL_CELL[h] = -1;
    kernel().freeCell(c);
} });
const stencilCell = (h) => { let c = STENCIL_CELL[h]; if (c === undefined || c < 0)
    STENCIL_CELL[h] = c = kernel().addCell(0, false); return c; };
/** `h` is a mask's stencil now: its drawing records whether or not it is seen. */
export function markStencil(h) {
    if (STENCIL.has(h))
        return;
    STENCIL.add(h);
    touchCell(stencilCell(h));
}
export function bindDraw(h) {
    const m = tmplOf[h].methods.get("draw");
    if (m === undefined)
        return;
    const num = (a) => () => Number(read(h, a)) || 0;
    addInternalRule(h, () => {
        trackCell(stencilCell(h));
        // quiet while unseen — but a stencil, which the renderer reads hidden
        if (!STENCIL.has(h))
            for (let x = h; x >= 0; x = parentOf[x])
                if (read(x, "visible") === false)
                    return;
        LIST[h] = record((d) => { callMethod(m, h, [d]); }, num("width"), num("height"), () => labelOf(h) + ".draw");
        // (a drawing handed to its surface is something new, as a write that changed a value is: main's)
        noteEffect();
        DUE.add(h);
        if (!armed) {
            armed = true;
            afterSettleAlways(flush);
        }
    }, true, "draw");
    // its RESOLUTION: the scale it is seen at — its own and its ancestors' — given to the renderer
    // once it holds still (a scale that is moving is not rasterized again each frame)
    addInternalRule(h, () => {
        const k = seenScale(h);
        untracked(() => {
            if (k === (SEEN[h] ?? 1) && REST[h] === undefined)
                return;
            if (REST[h] !== undefined)
                clearTimeout(REST[h]);
            // (a driven clock — a harness stepping time — has no frames to spare: the scale is at rest
            // as soon as it is reached, and a capture after the motion settles sees it, whatever the
            // machine's speed)
            if (sharedClock.driven) {
                REST[h] = undefined;
                SEEN[h] = k;
                if (shown(h))
                    RD.setRasterScale?.(h, k);
                return;
            }
            REST[h] = setTimeout(() => {
                REST[h] = undefined;
                if (!alive(h))
                    return;
                SEEN[h] = k;
                if (shown(h))
                    RD.setRasterScale?.(h, k);
            }, SEEN[h] === undefined ? 0 : AT_REST_MS);
        });
    });
}
/** The scale a drawing is seen at, as a ratio of its own size: each scale on the way to the root
 *  (an axis's stretch counted by its geometric mean). Rotation and skew leave it. */
function seenScale(h) {
    let k = 1;
    for (let x = h; x >= 0; x = parentOf[x]) {
        const s = Number(read(x, "scale")), sx = Number(read(x, "scaleX")), sy = Number(read(x, "scaleY"));
        k *= (Number.isFinite(s) ? s : 1) * Math.sqrt(Math.abs((Number.isFinite(sx) ? sx : 1) * (Number.isFinite(sy) ? sy : 1)));
    }
    return k > 0 ? k : 1;
}
/** How long a scale holds still before a drawing is rasterized at it again. */
const AT_REST_MS = 150;
const SEEN = [];
const REST = [];
onForget((h) => { if (SEEN[h] !== undefined)
    SEEN[h] = undefined; if (REST[h] !== undefined) {
    clearTimeout(REST[h]);
    REST[h] = undefined;
} });
function flush() {
    armed = false;
    for (const h of DUE) {
        if (!alive(h))
            continue;
        if (shown(h))
            RD.setDrawing(h, LIST[h] ?? null);
        // (a stencil unseen: what it masks takes its new drawing)
        else if (STENCIL.has(h))
            RD.stencilDrawn?.(h);
    }
    DUE.clear();
}
/** `h`'s drawing as it last recorded (a mask reads a stencil's, seen or not). */
export const drawingOf = (h) => LIST[h] ?? null;
// a view shown after it recorded: its drawing with the rest of it
whenShown((h) => {
    const k = SEEN[h];
    if (k !== undefined && k !== 1)
        RD.setRasterScale?.(h, k);
    const l = LIST[h];
    if (l !== undefined)
        RD.setDrawing(h, l);
});
//# sourceMappingURL=drawing.js.map