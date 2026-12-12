import { Dataset as Store } from "../data.js";
import { type Handle } from "../engine/store.js";
/** `h`'s store. */
export declare function storeOf(h: Handle): Store;
export declare const Dataset: import("../engine/describe.js").ClassDesc;
export declare const DataSource: import("../engine/describe.js").ClassDesc;
