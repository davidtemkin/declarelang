import type { Program } from "../parser.js";
import type { RenderBackend } from "../backend.js";
import type { Handle } from "./store.js";
import "./inspect-scope.js";
/** What the page that boots a program gives it (boot-page's cfg): values it provides, where its
 *  assets and data live, and — for a program the page hosts as an island would — its messages and
 *  its navigation. */
export interface EnginePageOptions {
    /** A CHROME program (the Inspector): it covers the viewport over the page's program and reads the
     *  window's environment as a page does, but takes none of the page's — its focus root, its keys,
     *  its address, its debug handles — which belong to the program it serves. */
    chrome?: boolean;
    provides?: Readonly<Record<string, unknown>>;
    assetBase?: string | null;
    dataBase?: string | null;
    onPost?: (m: {
        topic: string;
        payload: unknown;
    }) => void;
    onNavigate?: (n: unknown) => void;
    /** What an address the program opens resolves against (`App.openURL`: the program's folder);
     *  without one, the page's base. */
    navBase?: string | null;
    /** Where the program starts, as the host has it (main's bootHost `location`): an embedded program
     *  starts there; a page's starts at its address's fragment, else there. */
    /** the location the program starts at (its address), where the URL does not say one (a host's own: ?view=) */
    location?: string;
}
/** Build `program` and show it in `host` — drawn by the DOM's own renderer, or by a surface-object
 *  backend (`backend`: the canvas's) through objectRenderer. Returns its root.
 *
 *  TENANCY is the DOM's (main's isEmbedded): a host inside a `data-declare-embed` box owns that
 *  box and nothing else — its size and pointer are the box's, and it never takes the page's title,
 *  address, history, focus root, keys or debug handles. Every program a page boots gets the
 *  page's handle on it — `host.__declareApp`, `host.__declareTenant` (post, provide, exposed). */
export declare function bootEnginePage(program: Program, host: HTMLElement, backend?: RenderBackend, opts?: EnginePageOptions): Promise<Handle>;
/** The same, at once, with the kernel loaded (or loadable at once): the runtime's `renderProgram`
 *  on the engine — a program built and mounted in `host`, on a backend given (a DOM backend's
 *  surfaces, a canvas's) or the page's own elements. */
export declare function mountEnginePage(program: Program, host: HTMLElement, backend?: RenderBackend, opts?: EnginePageOptions): Handle;
