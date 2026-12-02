/** When this worker started running script (absolute ms, timeOrigin-based): the first
 *  module evaluated is this one. */
export declare const STARTED: number;
type Listener = (ev: unknown) => void;
/** A window or document as the runtime listens to it. Capture listeners hear an event before
 *  the others, as at a browser's window: the environment's pointer facts (boot.ts
 *  wireEnvironment) are captured so they land before the input router's handlers read them. */
type ListenOpts = boolean | {
    capture?: boolean;
} | undefined;
declare class Target {
    private l;
    addEventListener(type: string, fn: Listener, opts?: ListenOpts): void;
    removeEventListener(type: string, fn: Listener, opts?: ListenOpts): void;
    dispatchEvent(ev: {
        type: string;
        defaultPrevented?: boolean;
    }): boolean;
}
/** The worker's busy time, ms: frame callbacks, timers and messages (the perf rig reads it). */
export declare const busy: {
    ms: number;
};
/** Each busy stretch: start (performance.now), ms — the timing rig's view of the thread. */
export declare const busyLog: [number, number][];
/** When each animation-frame tick reached this worker (performance.now). */
export declare const rafTicks: number[];
/** How many callbacks each of those ticks ran. */
export declare const tickCallbacks: number[];
declare const timed: <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => void;
export { timed };
export declare function setAfterTick(fn: () => void): void;
export declare const win: Target & Record<string, unknown>;
export declare const doc: Target & Record<string, unknown>;
/** Each handle's natural size, once decoded. */
export declare const imageSizes: Map<number, {
    w: number;
    h: number;
}>;
export declare function setImageSink(fn: (handle: number, bitmap: ImageBitmap) => void): void;
export declare function setImageBase(base: string): void;
/** A program's image as something a 2D context can draw: its decoded bitmap. */
export declare function imageBitmapOf(src: unknown): ImageBitmap | undefined;
/** The page's state, as the shell reports it. */
export declare function setPage(p: {
    width: number;
    height: number;
    dpr: number;
    dark: boolean;
    coarse: boolean;
    anyCoarse?: boolean;
    anyFine?: boolean;
}): void;
export declare function setVisible(v: boolean): void;
/** A pointer event from the page, in the program's coordinates. Answers whether the
 *  program prevented its default. */
export declare function pointer(type: string, p: Record<string, unknown>): boolean;
/** A touch event from the page (touches in the program's coordinates). */
export declare function touch(type: string, p: Record<string, unknown>): void;
export declare function key(type: string, p: Record<string, unknown>): boolean;
/** Any other window event (focus, blur). */
export declare function windowEvent(type: string): void;
