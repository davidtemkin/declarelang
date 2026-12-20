import { type IslandNavigation } from "../navigation.js";
type ExternalValue = <T>(initial: T) => {
    get(): T;
    set(v: T): void;
};
type Compiled = {
    program?: unknown;
    report?: unknown;
} | null | undefined;
/** What the page's boot lends for compiling an AppIsland's program (boot-uniform.js): its
 *  prewarmed builds, the dev server's compile, and the in-browser compiler. */
type IslandCompile = {
    prewarm(u: URL): Promise<Compiled>;
    serverCompile(u: URL, source: string): Promise<Compiled>;
    compiler(): Promise<{
        compileProgram(source: string, opts: {
            mainId: string;
        }): Promise<Compiled>;
    }>;
};
/** The renderer's files: the two workers' modules, the engine and the folder of its faces. */
export interface GpuParts {
    worker: string | URL;
    compositor: string | URL;
    engine: string | URL;
    fonts: string | URL;
}
/** Boot a program on WebGPU. With `host`, the app runs in that element, sized to it (a page
 *  embedding several apps); without, it takes the page. Resolves, once the program is up, to
 *  the page's stand-in for the app: reads answer its values (tracked, when the page's runtime
 *  handed over `externalValue`, so `observe` follows them) and writes go to it. */
export declare function bootGpu(cfg: {
    program: unknown;
    main: string;
    host?: HTMLElement | null;
    provides?: Record<string, unknown>;
    externalValue?: ExternalValue;
    island?: IslandCompile;
    /** where the page has the class library (a library class's own files); unset: what this page's
     *  runtime was told (a production build states it before it boots) */
    library?: string;
    /** where the renderer's parts are: by default beside this module, as runtime/dist holds them;
     *  a production build (declarec) names its own files. With `program` null, the worker carries it. */
    parts?: GpuParts;
    /** the program failed before it came up: the shell has stopped its workers and put the page
     *  back as it found it; what this resolves to is what the boot resolves to (the boot's error page) */
    onError?: (msg: string) => unknown;
    /** the page as a host (host-client's boot options): the app's postToHost, and its navigation */
    onPost?: (m: {
        topic: string;
        payload: unknown;
    }) => void;
    onNavigate?: (nav: IslandNavigation) => void;
}): Promise<unknown>;
export {};
