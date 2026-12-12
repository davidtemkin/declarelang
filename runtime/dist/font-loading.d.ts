export interface FontHost {
    /** Fetch one face; resolves to a handle `add`/`remove` understand, rejects on failure. */
    load(family: string, src: string, descriptors: {
        weight: string;
        style: string;
    }): Promise<unknown>;
    /** Make a loaded face available to text. */
    add(handle: unknown): void;
    /** Withdraw a face. */
    remove(handle: unknown): void;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}
export declare const hostNow: () => FontHost | null;
/** Replace the face loader (tests); null restores the environment's own. */
export declare function setFontHost(h: FontHost | null): void;
export declare function provideFontsSettled(f: () => Promise<void>): void;
export declare function fontsSettled(): Promise<void>;
