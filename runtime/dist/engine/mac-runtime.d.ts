import type { Program } from "../parser.js";
import type { RenderBackend } from "../backend.js";
import { setEngineInspectionTarget } from "./inspect-service.js";
import { type HostServices } from "../classes/app.js";
import "./all-classes.js";
export { settle, observe, kernelReadySync } from "../reactive.js";
export { provideTransport } from "../data.js";
export { provideLibraryBase } from "../asset-base.js";
export { tenantBase } from "./islands.js";
export { provideMeasurer } from "../measure.js";
export { Keys } from "../keys.js";
export { Focus, deliverKeys } from "../focus.js";
export { provideFilesHost, deliverFiles } from "../files.js";
export { provideClipboardHost, deliverCopy, deliverPaste, takesClipboard } from "../clipboard.js";
type App = Record<string, unknown>;
/** A program built, not yet shown: with what its host provides, at the host's size, every relative
 *  path it writes (assets and data alike) resolved in its own folder, `assetBase` (an island's
 *  tenant: its program's; `dataBase` is the name the same folder had for data, still taken). */
export declare function buildProgram(program: Program, opts?: {
    provides?: Record<string, unknown>;
    size?: {
        width: number;
        height: number;
    };
    assetBase?: string | null;
    dataBase?: string | null;
}): App;
/** The window's program shown on `backend` (the window's root layer is `host`), its environment —
 *  the system's appearance, its accessibility settings — wired as a page's is. */
export declare function mountApp(app: App, host: unknown, backend: RenderBackend): void;
/** A program shown on the backend already in use, as nobody's child: its root surface is the
 *  caller's to place (an island's embed, the Inspector's overlay). */
export declare function attach(app: App): void;
/** The surface a program's root is shown on (null: not shown). */
export declare function surfaceOf(app: unknown): unknown;
/** The faces the program declared, within their wait (the start-up gate). */
export declare function fontsReady(_app?: unknown): Promise<void>;
export declare function bridgeFor(app: unknown): Record<string, unknown>;
export declare function setInspectionTarget(app: unknown, origin?: Parameters<typeof setEngineInspectionTarget>[1]): void;
/** An island and its tenant kept in step (provides down, exposes up, the verbs). */
export declare function linkIslandTenant(island: unknown, tenant: unknown): () => void;
export declare function islandProvisions(island: unknown): Record<string, unknown>;
/** The host's pointer, in the island's frame, as its tenant's. */
export declare function feedPointer(tenant: unknown, island: unknown): () => void;
/** What a program does with an address it opens: `services`' navigate and openWindow. */
export declare function provideHostServices(app: unknown, services: HostServices): void;
/** A tenant's links, offered to its island first (its onNavigate), else `fallback`'s. */
export declare function islandNavigation(island: unknown, resolve: (u: string) => string, fallback: {
    navigate(u: string): void;
    openWindow(u: string): void;
}): {
    navigate(u: string): void;
    openWindow(u: string): void;
};
/** The window's trail: where the program was (its scroll places), landed again on a return. */
export declare function scrollPlaces(app: unknown): unknown;
export declare function holdScrollPlaces(app: unknown, place: unknown, rootTo: ((y: number) => number) | null): void;
export declare function dropScrollPlaces(app: unknown): void;
/** Hear the program leave its location (its first location or waypoint write of a settle). */
export declare function onDepart(app: unknown, f: () => void): () => void;
/** How the program's last move is entered on the trail: "replace" (a link that asked) or "push". */
export declare function historyVerb(): "push" | "replace";
