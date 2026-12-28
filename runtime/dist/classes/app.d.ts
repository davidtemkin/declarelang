import { type Handle } from "../engine/store.js";
import "./location.js";
/** What a host does for its program (each optional: a page without one opens addresses itself). */
export interface HostServices {
    navigate?(to: string): void;
    openWindow?(to: string): void;
    inspect?(slot: string): void;
    /** A message the program posts (`postToHost`). */
    post?(topic: string, payload: unknown): void;
}
/** The host's door: its services, and the values it provides (each later change through
 *  `provideHostValue`). */
export declare function provideHost(app: Handle, services: HostServices, values?: Readonly<Record<string, unknown>>): void;
/** The host makes `v` available as `name` (undefined: withdrawn). */
export declare function provideHostValue(app: Handle, name: string, v: unknown): void;
/** The App's Location member, and the address it holds. */
export declare function locationOf(app: Handle): Handle;
export declare function addressOf(app: Handle): string;
export declare const App: import("../engine/describe.js").ClassDesc;
