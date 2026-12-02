/** Engine image handles for videos' frames: apart from images' own and from layers. */
export declare const MEDIA_KEY = 1879048192;
type Handler = (() => void) | null;
export declare class MediaElement {
    readonly kind: "video" | "audio";
    private base;
    readonly __mediaHandle: number;
    videoWidth: number;
    videoHeight: number;
    duration: number;
    paused: boolean;
    playsInline: boolean;
    preload: string;
    onloadedmetadata: Handler;
    onerror: Handler;
    onplay: Handler;
    onpause: Handler;
    onended: Handler;
    onwaiting: Handler;
    onplaying: Handler;
    ontimeupdate: Handler;
    style: {};
    private _muted;
    private _loop;
    private _volume;
    private _rate;
    private _pos;
    private _src;
    constructor(kind: "video" | "audio", base: () => string);
    get src(): string;
    set src(v: string);
    private set_;
    get muted(): boolean;
    set muted(on: boolean);
    get loop(): boolean;
    set loop(on: boolean);
    get volume(): number;
    set volume(n: number);
    get playbackRate(): number;
    set playbackRate(n: number);
    get currentTime(): number;
    set currentTime(t: number);
    play(): undefined;
    pause(): void;
    load(): void;
    addEventListener(): void;
    removeEventListener(): void;
    setAttribute(): void;
    removeAttribute(): void;
    /** A fact from the page's element. */
    event(type: string, a: number, b: number, c: number): void;
}
/** The page's media facts, by handle. */
export declare function mediaEvent(id: number, type: string, a: number, b: number, c: number): void;
export declare function installClipHost(base: () => string): void;
/** The page's clip facts: decoded (or not), and a voice that ended. */
export declare function clipEvent(id: number, type: string, a: number): void;
export {};
