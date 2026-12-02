import type { Engine } from "../../engine/engine.js";
export declare class RemoteHost {
    private engine;
    private port;
    /** Engine calls recorded since the last flush, and what their arguments transfer. */
    private calls;
    private transfer;
    /** The stand-in engine drawing.ts records into. */
    private readonly recorder;
    /** The 3D views the compositor named. */
    private three;
    /** The earliest input not yet answered by a frame (its page timestamp). */
    private input;
    constructor(engine: Engine, port: MessagePort);
    commit: (json: string) => void;
    commitGeom: (json: string, geoms: Float64Array, n: number) => void;
    measure: (text: string, font: string, ls: number) => number[];
    imageSize: (handle: number) => number[];
    /** A view's drawing changed: recorded as the node's picture (vector, at any scale —
     *  `density` is a bitmap's concern, and nothing here is a bitmap). */
    drawRaster: (id: number, _nums: unknown, _at: unknown, _strs: unknown, bx?: number, by?: number, bw?: number, bh?: number, density?: number, pixelated?: number) => number;
    /** Rich text: -1 says "no native flow here", and the runtime lays the flow out as views
     *  of its own (rich-text.ts, the canvas renderer's path), which the host draws like any. */
    richLayout: () => number;
    richClamp: () => number;
    /** The canvas-2d-shaped measurer the runtime measures with (measure.ts provideMeasurer). */
    measurer(): unknown;
    /** An input arrived (its page timestamp): the frame that answers it says how long it took. */
    inputArrived(ts: number): void;
    /** The flush's commit, with the drawings recorded for it and the 3D views' projections. */
    private send;
    /** Drawings recorded outside a commit (none is due this flush) go on their own. */
    flush(): void;
    private takeCalls;
    private takeTransfer;
    /** The compositor named its 3D views: their projections go at once, and with every commit. */
    setThree(ids: number[]): void;
    /** Each 3D view's projection: the runtime's homography, and whether its back hides (the id
     *  alone: drawn flat). */
    private projections;
}
