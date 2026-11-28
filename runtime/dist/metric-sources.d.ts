/** What the runtime counts as it runs. Cumulative from the start of the page. */
export declare const counts: {
    /** text measured (memo misses), and the time those measurements took, ms */
    measures: number;
    measureMs: number;
    /** faces loaded */
    faces: number;
    /** sounds decoded and held in memory, and their decoded bytes */
    sounds: number;
    soundBytes: number;
    /** DataSource requests answered or failed, the bytes the servers said they sent, the time */
    requests: number;
    requestFailures: number;
    requestBytes: number;
    requestMs: number;
    /** rules and handlers that threw */
    ruleFailures: number;
    handlerFailures: number;
};
export interface Failure {
    kind: "rule" | "handler" | "fetch";
    where: string;
    message: string;
}
export declare function lastFailureSeen(): Failure | null;
/** Where an alert goes: RuntimeMetrics installs it when its module is in the
 *  build; until then an alert is only counted. */
export interface AlertOut {
    kind: "growth" | "longFrame" | "slowInput" | "failure";
    message: string;
    value: number;
}
export declare function setAlertSink(f: (a: AlertOut) => void): void;
/** A rule, a handler or a request failed. */
export declare function noteFailure(kind: Failure["kind"], where: string, message: string): void;
/** A request answered: its time and the bytes the server said it sent. */
export declare function noteRequest(ms: number, bytes: number): void;
export declare function now(): number;
/** Motion frames: how many ran, the gaps between consecutive ones (ms), the
 *  slow ones — a gap over SLOW_FRAME_MS, motion under 40 frames a second, uneven
 *  on any display — and the long ones, a gap over LONG_FRAME_MS: a stall a person
 *  sees as one. Fixed lines, not the display's rate: a page cannot know what rate
 *  a display with a variable refresh meant to run at. */
export declare const SLOW_FRAME_MS = 25;
export declare const LONG_FRAME_MS = 50;
export declare const frames: {
    motion: number;
    gaps: number;
    gapMs: number;
    slow: number;
    long: number;
    longest: number;
    lastLong: {
        ms: number;
        moving: string;
    } | null;
};
export declare function setMovingNamer(f: (tickers: readonly unknown[]) => string): void;
/** A motion frame ran, `gap` ms after the one before it (-1: the first after the
 *  clock was idle, which has no gap). `tickers` is what it ticked. */
export declare function noteMotionFrame(gap: number, tickers: readonly unknown[]): void;
export interface GraphicsFigures {
    renderer: "dom" | "canvas";
    drawings: {
        count: number;
        bytes: number;
    };
    layers: number | null;
    rasterCache: {
        entries: number;
        bytes: number;
        budgetScale: number;
        shrinks: number;
        paints: number;
        rasterized: number;
    } | null;
}
/** The renderer in this build says what its drawings hold (dom-backend.ts, canvas-backend.ts). */
export declare function setGraphicsSource(f: () => GraphicsFigures): void;
export declare function graphicsFigures(): GraphicsFigures | null;
/** Streams and sockets open (streams.ts, when the build carries it). */
export declare function setStreamsSource(f: () => number): void;
export declare function openStreams(): number;
/** Images decoded for drawing (draw-image.ts). */
export declare function setDrawImagesSource(f: () => {
    count: number;
    bytes: number;
}): void;
export declare function drawImages(): {
    count: number;
    bytes: number;
};
