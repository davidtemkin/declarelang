import type { Engine } from "../../engine/engine.js";
/** Mark the frame's phases for Chrome's trace (`?render=gpu&trace`): console.time spans are
 *  recorded with the trace clock, so a profile can split the worker's time precisely. */
export declare let TRACE: boolean;
export declare function setTrace(on: boolean): void;
export declare function setCull(on: boolean): void;
export declare function setDamage(on: boolean): void;
export declare function setLayers(on: boolean): void;
export declare function setCensus(on: boolean): void;
export declare function setNoSharpen(on: boolean): void;
export declare function setDiag(nofrost: boolean, imgq: number): void;
export declare function setNoClip(on: boolean): void;
/** One frame's census: changed views per kind, then how the changes group (host/mod.rs). */
export type CensusRecord = {
    changed: number;
    kinds: number[];
    placeOnly: number;
    rigid: number;
    rigidViews: number;
    affected: number;
    visited: number;
    drawn: number;
    path: "skip" | "fast" | "region" | "whole";
};
export declare function rgba(css: string | null | undefined): number | null;
export declare function parseFont(font: string): {
    families: string;
    size: number;
    weight: number;
    italic: boolean;
};
export interface FieldBox {
    x: number;
    y: number;
    w: number;
    h: number;
    clip: {
        x: number;
        y: number;
        w: number;
        h: number;
    } | null;
    shown: boolean;
    opacity: number;
}
export interface ShellPort {
    cursor(c: string): void;
    pageFill(c: number | null): void;
    /** How tall the page is, and where a wheel or a finger is the app's (host place_page). */
    pageMap(map: unknown): void;
    /** Scroll the page to `y`, gliding over `ms` (0: at once). */
    pageScrollTo(y: number, ms: number): void;
    edit(id: number, spec: unknown, box: FieldBox | null): void;
    editFocus(id: number, on: boolean): void;
    editSel(id: number, start: number, end: number): void;
    /** A change the field judged once it had landed, corrected while the field still holds `from`. */
    editApply(id: number, from: string | null, text: string): void;
    /** A DOMIsland's slot opened ("" closed it) — the page makes its element (shell.ts). */
    island(id: number, slot: string): void;
    /** Where a DOMIsland's element goes on the page. */
    islandBox(id: number, box: FieldBox): void;
    /** An AppIsland named its program ("run:…"): the worker mounts it into the island. */
    appIsland(id: number, slot: string): void;
}
export interface WireFilter {
    fn: string;
    v?: number;
    color?: string;
    dx?: number;
    dy?: number;
    blur?: number;
}
/** How small a layer can be made: one whose first pass blurs it whole by σ texels is made at
 *  a scale that leaves about 6 to blur (engine Layer); any other at full size. */
export declare function layerScaleOf(passes: number[]): number;
/** Lengths in the passes (blur σ, shadow offsets and σ) times `s`: into a smaller layer's texels. */
export declare function scalePassList(passes: number[], s: number): number[];
/** The filter list as layer passes, lengths scaled to texels by `k`; and how far they reach
 *  (a drawing's filtered ops, drawing.ts; the host's own are engine/src/host/geom.rs). */
export declare function filterPassList(list: readonly WireFilter[], k: number): {
    passes: number[];
    reach: number;
};
type TouchProps = {
    touches?: {
        clientX: number;
        clientY: number;
    }[];
    changedTouches?: {
        clientX: number;
        clientY: number;
    }[];
};
export declare class GpuHost {
    private engine;
    private shell;
    /** Per frame, for the timing rig (worker.ts stats). */
    constructor(engine: Engine, shell: ShellPort, page: {
        width: number;
        height: number;
        dpr: number;
    });
    /** A commit: the ops (JSON) and `n` geometry records [seq, id, x, y, w, h]. */
    commit(json: string, geoms: Float64Array, n: number): void;
    /** Engine calls made in the runtime worker (a drawing's recording, through remote-host.ts's
     *  stand-in engine), made here in their order. */
    replay(calls: [string, unknown[]][]): void;
    /** 3D views' projections from the runtime: [id, h0…h8, back hides] (id alone: drawn flat). */
    project(rows: number[][]): void;
    /** The 3D views changed: the runtime is told, and answers with their projections. */
    onThree: ((ids: number[]) => void) | null;
    private threeKey;
    /** The text measurer this worker's layout measures with (measure.ts provideMeasurer). */
    measurer(): unknown;
    /** Where the runtime hears what the scroll process moved: rows of
     *  [id, y | null, x | null, scrolling, gesture, bar held] (macScrollFacts). */
    onFacts: ((rows: unknown[][]) => void) | null;
    private factsQueued;
    private after;
    private toShell;
    /** Text styles by the engine's number for them, and their layouts (until the fonts change). */
    private styles;
    private layouts;
    private layoutOf;
    /** The Texts the next frame draws whose lines are out of date: laid out for their width
     *  (measured as the runtime measures), with how far they reach. */
    private layText;
    /** Paint at the display's next tick if anything changed: changes that land between ticks
     *  (a decoded image, a scroll, a glide, a drawing to sharpen) share that tick's one frame.
     *  While the runtime is sending commits, the tick's frame waits for its commit (at most
     *  COMMIT_WAIT ms) and is drawn with it, once — the deadline Chrome's compositor keeps for
     *  the main thread's frame. */
    frame(): void;
    private paintQueued;
    /** When the last commit arrived, and the tick's frame waiting for the next one. */
    private lastCommit;
    private waiting;
    /** A commit's frame: the runtime's flush is its frame, so it is drawn at once (with whatever
     *  else waits for the tick). */
    paintCommit(): void;
    /** Paint now if anything changed. */
    paintNow(): void;
    resize(width: number, height: number, dpr: number): void;
    /** The page shows a DOM field over field `id` (it has focus), or took it away: the canvas
     *  draws the field's text only while none shows. */
    fieldShown(id: number, on: boolean): void;
    /** Views that take a finger, added and removed (worker.ts followTouchClaims). */
    touchClaims(add: number[], remove: number[]): void;
    /** The page scrolled the window (the root's offset, a whole-page app). */
    pageScroll(y: number): void;
    /** A program's font face landed: text the fallback laid out is laid out again. */
    fontsChanged(): void;
    /** A bitmap finished decoding (or a video's frame came): the views showing it redraw. */
    imageLanded(handle: number, w: number, h: number): void;
    /** The earliest input not yet answered by a frame: its page timestamp (timeOrigin-based). */
    input(ts: number): void;
    /** Frames, frame times, census and counts, for the timing rig; `clear` starts anew. */
    stats(clear: boolean): {
        frames: number;
        log: number[];
        timing: number[][];
        ops: Record<string, number>;
        counts: Record<string, number>;
        damage: Record<string, number>;
        census: CensusRecord[];
    };
    /** Diagnostic: the nodes whose text holds `text`, each with its chain up to the root. */
    probe(text: string): unknown[];
    /** Wheel streams' quiet timers, by scroller. */
    private quiet;
    /** A wheel at a page point: "claim" when an `onWheel` view nearest under it hears the
     *  stream (the runtime delivers it), "scroll" when a scroller took it here, null when
     *  nothing did. */
    wheel(x: number, y: number, dx: number, dy: number, pinch: boolean, notch?: boolean): "claim" | "scroll" | null;
    /** A pointer event, before the program hears it: true when the bar took it (the program
     *  does not hear a press on the bar, nor the drag it starts). */
    barPointer(type: string, p: {
        clientX?: number;
        clientY?: number;
        pointerType?: string;
    }): boolean;
    private touchS;
    /** A finger down whose claim the runtime has not answered yet, with what it did meanwhile. */
    private touchWait;
    /** A touch event, beside the program hearing it. A first finger waits for the runtime's
     *  claim (touchClaim): what the views under it declared decides whether it scrolls. */
    touchEvent(type: string, p: TouchProps, time: number): void;
    /** The runtime's claim for the finger that went down (the canvas renderer's claimAt): a
     *  view under it that takes touches or drags keeps it from scrolling. */
    touchClaim(claimed: boolean): void;
    private touchOn;
    private touchApply;
    /** The session after the finger lifts, each frame: momentum, then the spring home. */
    private stepTouch;
    /** Glides — a request's own tween — and a touch's momentum step on the worker's animation frames. */
    private ticking;
    private tickSoon;
    private tick;
}
export {};
