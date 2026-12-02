// remote-host — the MacHost the runtime calls under render=gpu, in the runtime's worker.
//
// The host itself (the engine's, host.ts) runs in the compositor worker, which owns the
// canvas, so a scroll moves there while the runtime is busy. This side answers what the
// runtime must have at once and sends the rest across, a flush at a time:
//
// - Measuring: an engine of this worker's own, with the same fonts and no GPU, so the widths
//   the runtime lays out with are the widths the compositor draws with.
// - Drawings: drawing.ts records a view's draw() into a stand-in engine here (it needs the
//   program's images and its 2D context for what the GPU cannot draw); the engine calls it
//   makes are made in the compositor's engine, in order, with the flush's commit.
// - 3D views' projections: the runtime's own homography (projective.ts), for the views the
//   compositor names.
import { surfaceById } from "../mac-backend.js";
import { rasterPad } from "../draw.js";
import { homography } from "../projective.js";
import { encodePicture, makeOpLayers } from "./drawing.js";
import { parseFont } from "./host.js";
import { imageSizes } from "./env.js";
/** The engine methods a drawing's recording answers from this worker's engine (it needs their
 *  results); every other call is recorded for the compositor's. */
const ANSWERED = new Set(["measure", "width"]);
export class RemoteHost {
    engine;
    port;
    /** Engine calls recorded since the last flush, and what their arguments transfer. */
    calls = [];
    transfer = [];
    /** The stand-in engine drawing.ts records into. */
    recorder;
    /** The 3D views the compositor named. */
    three = [];
    /** The earliest input not yet answered by a frame (its page timestamp). */
    input = null;
    constructor(engine, port) {
        this.engine = engine;
        this.port = port;
        const calls = this.calls, transfer = this.transfer;
        this.recorder = new Proxy({}, {
            get: (_t, name) => {
                if (ANSWERED.has(name))
                    return (...a) => engine[name](...a);
                return (...a) => {
                    calls.push([name, a]);
                    for (const x of a)
                        if (x instanceof Uint8Array && x.byteLength > 65536)
                            transfer.push(x.buffer);
                };
            },
        });
    }
    // ── the MacHost interface ───────────────────────────────────────────────────
    commit = (json) => this.send(json, new Float64Array(0), 0);
    commitGeom = (json, geoms, n) => this.send(json, geoms.slice(0, n * 6), n);
    measure = (text, font, ls) => {
        const f = parseFont(font);
        const r = this.engine.measure(f.families, f.size, f.weight, f.italic, ls, text);
        return [r[0], r[1], r[2], this.engine.ink(f.families, f.size, f.weight, f.italic, ls, text)[0]];
    };
    imageSize = (handle) => { const z = imageSizes.get(handle); return z === undefined ? [0, 0] : [z.w, z.h]; };
    /** A view's drawing changed: recorded as the node's picture (vector, at any scale —
     *  `density` is a bitmap's concern, and nothing here is a bitmap). */
    drawRaster = (id, _nums, _at, _strs, bx = 0, by = 0, bw = 0, bh = 0, density = 1, pixelated = 0) => {
        const s = surfaceById(id);
        const list = s?.drawing;
        if (list == null)
            return 0;
        // a drawing that must be rastered is made over its bounds grown by what bleeds past
        // them (shadows, blur), at the density MacBackend says it is seen at (device pixels)
        const pad = rasterPad(list);
        const box = { x: bx - pad, y: by - pad, w: bw + 2 * pad, h: bh + 2 * pad };
        try {
            encodePicture(this.recorder, id, list, box, density, pixelated !== 0);
        }
        catch (e) {
            console.error("[gpu] drawing:", e);
            return 0;
        }
        const lb = list.bounds;
        // null bounds: the recording paints nothing; bounds not finite: its reach is unknown
        this.recorder.host_picture_made(id, lb == null ? new Float64Array(5) : !Number.isFinite(lb.x) ? new Float64Array(0)
            : new Float64Array([lb.x, lb.y, lb.w, lb.h, list.exact === false ? Math.max(lb.w, lb.h) : 4]));
        return id;
    };
    /** Rich text: -1 says "no native flow here", and the runtime lays the flow out as views
     *  of its own (rich-text.ts, the canvas renderer's path), which the host draws like any. */
    richLayout = () => -1;
    richClamp = () => -1;
    /** The canvas-2d-shaped measurer the runtime measures with (measure.ts provideMeasurer). */
    measurer() {
        const engine = this.engine;
        return {
            font: "13px system-ui",
            letterSpacing: "0px",
            measureText(text) {
                const f = parseFont(this.font);
                const ls = parseFloat(this.letterSpacing) || 0, t = String(text);
                const r = engine.measure(f.families, f.size, f.weight, f.italic, ls, t);
                // the ink is read from the glyphs' outlines: only when asked (a cap or x height)
                let ink = null;
                const inkOf = () => (ink ??= engine.ink(f.families, f.size, f.weight, f.italic, ls, t));
                return { width: r[0], fontBoundingBoxAscent: r[1], fontBoundingBoxDescent: r[2],
                    get actualBoundingBoxAscent() { return inkOf()[0]; }, get actualBoundingBoxDescent() { return inkOf()[1]; } };
            },
        };
    }
    // ── to the compositor ──────────────────────────────────────────────────────
    /** An input arrived (its page timestamp): the frame that answers it says how long it took. */
    inputArrived(ts) { if (this.input === null)
        this.input = ts; }
    /** The flush's commit, with the drawings recorded for it and the 3D views' projections. */
    send(json, geoms, n) {
        // the layers of drawings' filtered ops recorded this flush, made together, before the frame
        makeOpLayers(this.recorder);
        this.port.postMessage({ t: "commit", calls: this.takeCalls(), json, geoms, n, proj: this.projections(), input: this.input }, [geoms.buffer, ...this.takeTransfer()]);
        this.input = null;
    }
    /** Drawings recorded outside a commit (none is due this flush) go on their own. */
    flush() {
        if (this.calls.length === 0)
            return;
        makeOpLayers(this.recorder);
        this.port.postMessage({ t: "calls", calls: this.takeCalls() }, this.takeTransfer());
    }
    takeCalls() { return this.calls.splice(0); }
    takeTransfer() { return this.transfer.splice(0); }
    /** The compositor named its 3D views: their projections go at once, and with every commit. */
    setThree(ids) {
        this.three = ids;
        if (ids.length > 0)
            this.port.postMessage({ t: "proj", proj: this.projections() });
    }
    /** Each 3D view's projection: the runtime's homography, and whether its back hides (the id
     *  alone: drawn flat). */
    projections() {
        const out = [];
        for (const id of this.three) {
            const sf = surfaceById(id);
            const d = sf?.spec3D;
            if (sf === undefined || d == null) {
                out.push([id]);
                continue;
            }
            const H = homography(sf.xform, sf.x, sf.y, sf.pivotX, sf.pivotY, d, d.perspective, d.originX, d.originY);
            out.push([id, ...H, d.backfaceHidden ? 1 : 0]);
        }
        return out;
    }
}
//# sourceMappingURL=remote-host.js.map