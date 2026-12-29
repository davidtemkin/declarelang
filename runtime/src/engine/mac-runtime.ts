// engine/mac-runtime — what the Mac host's boot (browser/mac-boot.js) asks of the runtime, on the
// engine: a program built and shown on its backend (MacBackend, the retained-layer op stream), an
// island's tenant linked and shown in a surface, the window's history pair, the Inspector's target,
// and the shared services (keys and focus, files, the clipboard) the page's own boot wires.
//
// The Mac host runs one program per window, in turn, and embeds others in islands and overlays;
// what the object model gave it as fields on an app (`$surface`, `$onDepart`, `$pendingHistoryVerb`)
// are calls here, by the app.

import { setHistoryHost as setHost } from "../classes/location.js";
import type { Program } from "../parser.js";
import type { RenderBackend } from "../backend.js";
import { bootProgramNow } from "./boot.js";
import { objectOf, handleOf } from "./objects.js";
import { useRenderer, RD } from "./host.js";
import { objectRenderer } from "./renderer.js";
import { realize } from "./build.js";
import { engineBridge } from "./bridge.js";
import { linkIslandTenant as linkTenant, islandProvisionsOf, route, feedPointer as feedIn } from "./islands.js";
import { scrollPlaces as placesOf, holdScrollPlaces as holdPlaces, dropScrollPlaces as dropPlaces, type Place } from "./scroll-places.js";
import { onDepart as departs, takeVerb } from "./page-location.js";
import { setEngineInspectionTarget, EngineInspect } from "./inspect-service.js";
import { addBodyServices } from "../expr.js";
// (a view typed into the Inspector is read by the compiler's parser)
export { provideEvalParser } from "../evaluate-core.js";
import { provideHost, provideHostValue, type HostServices } from "../classes/app.js";
import { setAppBase, provideBuildingBase } from "../asset-base.js";
import { fontsSettled } from "../font-loading.js";
import { wireColorScheme, wireAccessibilitySettings, wireVisibility, wireInputFacts, wireLanguages, wireSafeArea, wireWindow, wireWindowActive, type EnvApp } from "../page-environment.js";
import "./all-classes.js";

// what assistive technology is given, and what it asks
export { startSemantics, semanticRequest } from "./mac-semantics.js";

export { settle, observe, kernelReadySync } from "../reactive.js";
export { provideTransport } from "../data.js";
// (where this host has the class library, and the folder of the program an island names)
export { provideLibraryBase } from "../asset-base.js";
export { tenantBase } from "./islands.js";
export { provideMeasurer } from "../measure.js";
export { Keys } from "../keys.js";
export { Focus, deliverKeys, fieldBinds, explainKey } from "../focus.js";
export { provideFilesHost, deliverFiles } from "../files.js";
export { provideClipboardHost, deliverCopy, deliverPaste, takesClipboard } from "../clipboard.js";
export { provideDeviceStore } from "../device-store.js";
export { arriveAs } from "../location.js";
/** The Mac host's moves for the program's `app.history` (its window's own Back and Forward). */
export function setHistoryHost(history: unknown, host: { back(): void; forward(): void } | null): void { setHost(h(history), host); }

type App = Record<string, unknown>;
const h = (app: unknown): number => handleOf(app);

/** A program built, not yet shown: with what its host provides, at the host's size, every relative
 *  path it writes (assets and data alike) resolved in its own folder, `assetBase` (an island's
 *  tenant: its program's; `dataBase` is the name the same folder had for data, still taken). */
export function buildProgram(program: Program, opts: { provides?: Record<string, unknown>; size?: { width: number; height: number }; assetBase?: string | null; dataBase?: string | null } = {}): App {
  const base = opts.assetBase ?? opts.dataBase ?? null;
  const was = provideBuildingBase(base);
  try {
    const size = opts.size !== undefined && opts.size.width > 0 ? opts.size : undefined;
    const root = bootProgramNow(program, size, (r) => {
      for (const [n, v] of Object.entries(opts.provides ?? {})) provideHostValue(r, n, v);
      setAppBase(objectOf(r) as never, base);
    });
    return objectOf(root) as App;
  } finally { provideBuildingBase(was); }
}

/** What the window's next program is shown on: said before it is built, as a page's renderer is there before
 *  its program. Built with none, a program has everything built at once (a crawler's view of it): every page
 *  and dialog that says `buildWhenShown`, opened or not. */
export function useBackend(backend: RenderBackend): void { useRenderer(objectRenderer(backend as Parameters<typeof objectRenderer>[0])); }

/** The window's program shown (the window's root layer is `host`), its environment —
 *  the system's appearance, its accessibility settings — wired as a page's is. What it returns takes
 *  that wiring off: the window goes on to other programs, and a listener left behind would hold this
 *  one, whole, and go on writing to it. */
export function mountApp(app: App, host: unknown): () => void {
  realize(h(app), host as HTMLElement);
  // (the window it runs in, as a page's: its appearance and settings, whether it is seen, the input
  // the window reports — the pointer's place, down and hovering — and its safe area: the GPU worker's set)
  const env = app as unknown as EnvApp, w = globalThis as unknown as Window;
  const off = [wireColorScheme(env), wireAccessibilitySettings(env), wireVisibility(env), wireLanguages(env), wireWindowActive(env), wireInputFacts(env), wireWindow(env, w)];
  wireSafeArea(env, w);
  return () => { for (const f of off.splice(0)) f(); };
}
/** An island's program told of the person and the machine, as a page's islands are; what it returns takes
 *  that off. */
export function wireTenant(app: App): () => void {
  const env = app as unknown as EnvApp, off = [wireColorScheme(env), wireAccessibilitySettings(env), wireLanguages(env), wireWindowActive(env), wireInputFacts(env)];
  return () => { for (const f of off.splice(0)) f(); };
}
/** A program shown on the backend already in use, as nobody's child: its root surface is the
 *  caller's to place (an island's embed, the Inspector's overlay). */
export function attach(app: App): void { realize(h(app), null); }
/** The surface a program's root is shown on (null: not shown). */
export function surfaceOf(app: unknown): unknown { const x = h(app); return x >= 0 ? RD.objectOf?.(x) ?? null : null; }

/** The faces the program declared, within their wait (the start-up gate). */
export function fontsReady(_app?: unknown): Promise<void> { return fontsSettled(); }
export function bridgeFor(app: unknown): Record<string, unknown> { return engineBridge(app as object); }
export function setInspectionTarget(app: unknown, origin?: Parameters<typeof setEngineInspectionTarget>[1]): void {
  setEngineInspectionTarget(app as object | null, origin);
  // (in the Inspector's reach from now on, as inspector-boot-engine.js puts it there on the web)
  if (app !== null) addBodyServices({ Inspect: EngineInspect });
}

/** An island and its tenant kept in step (provides down, exposes up, the verbs). */
export function linkIslandTenant(island: unknown, tenant: unknown): () => void { return linkTenant(island as object, tenant as object); }
export function islandProvisions(island: unknown): Record<string, unknown> { return islandProvisionsOf(island as object); }
/** The host's pointer, in the island's frame, as its tenant's. */
export function feedPointer(tenant: unknown, island: unknown): () => void { return feedIn(h(island), h(tenant)); }

/** What a program does with an address it opens: `services`' navigate and openWindow. */
export function provideHostServices(app: unknown, services: HostServices): void { provideHost(h(app), services); }
/** A tenant's links, offered to its island first (its onNavigate), else `fallback`'s. */
export function islandNavigation(island: unknown, resolve: (u: string) => string, fallback: { navigate(u: string): void; openWindow(u: string): void }): { navigate(u: string): void; openWindow(u: string): void } {
  const i = island == null ? -1 : h(island);
  return {
    navigate: (u) => { if (i < 0 || !route(i, resolve(u), false)) fallback.navigate(u); },
    openWindow: (u) => { if (i < 0 || !route(i, resolve(u), true)) fallback.openWindow(u); },
  };
}

/** The window's trail: where the program was (its scroll places), landed again on a return. */
export function scrollPlaces(app: unknown): unknown { return placesOf(h(app)); }
export function holdScrollPlaces(app: unknown, place: unknown, rootTo: ((y: number) => number) | null): void { holdPlaces(h(app), place as Place, rootTo); }
export function dropScrollPlaces(app: unknown): void { dropPlaces(h(app)); }
/** Hear the program leave its location (its first location or waypoint write of a settle). */
export function onDepart(app: unknown, f: () => void): () => void { return departs(h(app), f); }
/** How the program's last move is entered on the trail: "replace" (a link that asked) or "push". */
export function historyVerb(): "push" | "replace" { return takeVerb(); }
