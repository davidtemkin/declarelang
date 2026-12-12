import { type Handle } from "./store.js";
/** The name `h` was declared by (`row` in `row: View [ … ]`), or null. */
export declare function authoredName(h: Handle): string | null;
/** `app.list.row`: the names from the App down to `h` (its class's name where it has none). */
export declare function labelOf(h: Handle): string;
/** `h` is going (build.ts discard, before it is taken down): focus, if it is inside, notes the place. */
export declare function leaving(h: Handle): void;
/** `h` is built and live: the values it names in `trackChanges` start reporting (change-event.ts:
 *  its first values are not changes), and its `onInit` runs. */
export declare function goLive(h: Handle, quietInit?: boolean): void;
/** The shared seams the engine answers, claimed again as it boots: where the object model's modules
 *  are loaded too (a headless suite's index re-exports them), theirs register as they load, after
 *  the engine's — and would answer for engine views. */
export declare function claimSeams(): void;
/** The view that holds the focus (-1: none). */
export declare const focusedHandle: () => Handle;
/** `h`'s `focused`: it holds focus. */
export declare function focusedOf(h: Handle): boolean;
/** `h`'s `containsFocus`: it or a view inside it holds focus. */
export declare function containsFocusOf(h: Handle): boolean;
/** The App's `focusedView`: the view holding focus, in this program. */
export declare function focusedViewOf(app: Handle): unknown;
/** The App's `focusGeometry`: the focus outline's place, while focus is in this program. */
export declare function focusGeometryOf(app: Handle): unknown;
/** The App's `tooltipRequest`: the tip to show over this program, or null. */
export declare function tooltipRequestOf(app: Handle): unknown;
