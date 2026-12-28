import { type Handle } from "../engine/store.js";
import { type HistoryHost } from "../location.js";
export declare const Location: import("../engine/describe.js").ClassDesc;
/** The host's moves for `h` (a History), and whether an entry of this app's own lies either way. */
export declare function setHistoryHost(h: Handle, host: HistoryHost | null): void;
export declare function feedHistory(h: Handle, back: boolean, forward: boolean): void;
export declare const History: import("../engine/describe.js").ClassDesc;
