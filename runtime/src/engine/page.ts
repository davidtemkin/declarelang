// engine/page — a program on a page: built, shown in its host element, sized to it.
//
// The page boot: the kernel loaded, the program built and settled, the DOM renderer in place, the
// root shown in `host`, and the page fed to the App as its environment (page-environment.ts: its
// size, the system's appearance, the person's preferences, visibility, the device, the safe areas,
// the pointer). What main's page boot does besides — the address and history, the page scroll,
// full screen, fonts, islands, the tenant handle, live editing — joins as the engine carries it.

import { arriveAs } from "../location.js";
import { settle, settleContaining, kernelReady } from "../reactive.js";
import type { Program } from "../parser.js";
import { bootProgramNow } from "./boot.js";
import { DomBackend } from "../dom-backend.js";
import { realize } from "./build.js";
import { RD, useRenderer } from "./host.js";
import { domRenderer } from "./dom-renderer.js";
import { objectRenderer } from "./renderer.js";
import type { RenderBackend } from "../backend.js";
import { objectOf } from "./objects.js";
import { fontsInBuild, fontsSettled } from "../font-value.js";
import { wirePageLocation } from "./page-location.js";
import { Focus, deliverKeys } from "../focus.js";
import { Keys } from "../keys.js";
import { wireFiles } from "../files.js";
import { wireClipboard } from "../clipboard.js";
import type { Handle } from "./store.js";
import { provideHost, provideHostValue, type HostServices } from "../classes/app.js";
import { navigationOf } from "../navigation.js";
import { setAppBase, provideBuildingBase } from "../asset-base.js";
import { setPageScrollWatch, watchScrolling } from "../page-scroll.js";
import { wirePointerIn } from "./pointer-in.js";
import { noteFinger } from "../interaction.js";
import { alive } from "./store.js";
import { write, read, value } from "./values.js";
import { fireHandler } from "./objects.js";
import { boxSeen } from "./visibility.js";
import { wireColorScheme, wireAccessibilitySettings, wireVisibility, wireLanguages, wireWindowActive, wireLeaving, wireInputFacts, wireFullScreen, wireSafeArea, wireWindow, wireBoxInsets, type EnvApp } from "../page-environment.js";
import { wireSemantics } from "./semantics.js";
import { View } from "../classes/view.js";
import "./inspect-scope.js";
import { userScrolled } from "../classes/view.js";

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
  onPost?: (m: { topic: string; payload: unknown }) => void;
  onNavigate?: (n: unknown) => void;
  /** What an address the program opens resolves against (`App.openURL`: the program's folder);
   *  without one, the page's base. */
  navBase?: string | null;
  /** Where the program starts, as the host has it (main's bootHost `location`): an embedded program
   *  starts there; a page's starts at its address's fragment, else there. */
  /** the location the program starts at (its address), where the URL does not say one (a host's own: ?view=) */
  location?: string;
}

/** A host inside a marked box is embedded (main's isEmbedded, boot.ts). */
const isEmbedded = (host: HTMLElement): boolean => typeof host.closest === "function" && host.closest("[data-declare-app], [data-declare-embed]") !== null;

/** The page's own renderer: one for every program on it (each tenant's views are its own handles). */
let PAGE_RD: ReturnType<typeof domRenderer> | null = null;

/** Build `program` and show it in `host` — drawn by the DOM's own renderer, or by a surface-object
 *  backend (`backend`: the canvas's) through objectRenderer. Returns its root.
 *
 *  TENANCY is the DOM's (main's isEmbedded): a host inside a `data-declare-embed` box owns that
 *  box and nothing else — its size and pointer are the box's, and it never takes the page's title,
 *  address, history, focus root, keys or debug handles. Every program a page boots gets the
 *  page's handle on it — `host.__declareApp`, `host.__declareTenant` (post, provide, exposed). */
export async function bootEnginePage(program: Program, host: HTMLElement, backend?: RenderBackend, opts: EnginePageOptions = {}): Promise<Handle> {
  await kernelReady();
  // profiling from the first settle — the boot itself — when the page asked before the runtime
  // loaded (declare-profile sets it): construction is most of a slow start
  // (the profiler is the bridge's: a build without the bridge carries its stand-in, which refuses)
  if ((globalThis as { __declareProfileAtBoot?: boolean }).__declareProfileAtBoot === true) { try { (await import("./bridge.js")).startEngineProfile(); } catch { /* no bridge in this build */ } }
  const root = mountEnginePage(program, host, backend, opts);
  const bridged = BRIDGED.get(root) ?? Promise.resolve();
  const embedded = isEmbedded(host), chrome = opts.chrome === true;
  if (embedded || chrome) return root;
  // (a development build: the engine's tables, for a developer's console and the agent's probes)
  if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__) {
    const [store, values, rules] = await Promise.all([import("./store.js"), import("./values.js"), import("./rules.js")]);
    (window as unknown as { __engine?: unknown }).__engine = { store, values, rules, host: await import("./host.js") };
  }
  await bridged;
  return root;
}

/** The same, at once, with the kernel loaded (or loadable at once): the runtime's `renderProgram`
 *  on the engine — a program built and mounted in `host`, on a backend given (a DOM backend's
 *  surfaces, a canvas's) or the page's own elements. */
export function mountEnginePage(program: Program, host: HTMLElement, backend?: RenderBackend, opts: EnginePageOptions = {}): Handle {
  // (a DOM backend is the page's own elements: the one DOM renderer, as with none)
  if (backend !== undefined && !(backend instanceof DomBackend)) useRenderer(objectRenderer(backend));
  else { if (PAGE_RD === null) PAGE_RD = domRenderer(); if (RD !== PAGE_RD) useRenderer(PAGE_RD); }
  const embedded = isEmbedded(host), chrome = opts.chrome === true;
  // the `crawler=true` build's static document for crawlers (as host-client's bootHost): the page's
  // pre-paint script removes it; this is the second removal, for a boot path that emitted none
  if (!embedded && typeof document !== "undefined") document.getElementById("declare-static")?.remove();
  // host-provided values from the box (`data-declare-provide`), then the boot's own
  let provides: Record<string, unknown> = {};
  const attr = host.getAttribute?.("data-declare-provide");
  if (attr) { try { provides = JSON.parse(attr) as Record<string, unknown>; } catch { console.error(`[Declare] data-declare-provide is not valid JSON — nothing provided: ${attr.slice(0, 80)}`); } }
  provides = { ...provides, ...(opts.provides ?? {}) };
  // (the program's folder when the host states it; the page's only for a program served at its own address)
  const resolveNav = (u: string): string => new URL(u, opts.navBase ?? opts.assetBase ?? document.baseURI).href;
  const services: HostServices = {
    ...(opts.onNavigate !== undefined ? {
      navigate: (u: string) => opts.onNavigate!(navigationOf(resolveNav(u), false)),
      openWindow: (u: string) => opts.onNavigate!(navigationOf(resolveNav(u), true)),
    } : opts.navBase != null ? {
      navigate: (u: string) => { window.location.assign(resolveNav(u)); },
      openWindow: (u: string) => { window.open(resolveNav(u), "_blank", "noopener"); },
    } : {}),
    ...(opts.onPost !== undefined ? { post: (topic: string, payload: unknown) => opts.onPost!({ topic, payload }) } : {}),
  };
  // the size it starts in, before anything is computed (its box's, or the window's)
  const size = embedded && !chrome ? { width: host.clientWidth, height: host.clientHeight } : { width: document.documentElement.clientWidth, height: window.innerHeight };
  // (the app's folder: every relative path it writes, data included, resolves there — asset-base.ts)
  const base = opts.assetBase ?? opts.dataBase ?? null;
  const wasBuilding = provideBuildingBase(base);
  let root: Handle;
  try {
    root = bootProgramNow(program, size, (r) => {
      provideHost(r, services, provides);
      setAppBase(objectOf(r), base);
    });
  } finally { provideBuildingBase(wasBuilding); }
  const app = objectOf(root) as unknown as EnvApp;
  wireColorScheme(app);
  wireAccessibilitySettings(app);
  wireVisibility(app);
  wireLanguages(app);
  wireWindowActive(app);
  wireLeaving(app);
  wireInputFacts(app);
  // (full screen, both ways: the whole page for a top-level program, its own box for an embedded one)
  if (!chrome) wireFullScreen(app, embedded ? host : document.documentElement);
  if (chrome) wireWindow(app, window);
  else if (embedded) {
    wireBox(root, host);
    // the window's safe areas and keyboard, as they reach the box
    wireBoxInsets(app, host);
    if (opts.location) {
      const app = objectOf(root) as unknown as { followLink?: (r: string) => void; location: { address: string } };
      const to = opts.location;
      arriveAs("address", () => { if (typeof app.followLink === "function") app.followLink("#" + to); else app.location.address = to; });
      settle();
    }
  }
  else {
    wireSafeArea(app, window);
    // (each finger's down and lift: a quick tap held pressed a moment — interaction.ts noteFinger)
    wireWindow(app, window, (phase, x, y) => noteFinger(app, phase, x, y));
    // the page's address and history, from the program's location and waypoint
    wirePageLocation(root, opts.location ?? "");
    // (a reference seeds the scroll, it never owns it: the person's first wheel or touch drops a
    // reveal still waiting for its target — location.md §0.5.5, main's startTitleMirror)
    const dropReveal = (): void => { if (alive(root)) (app as unknown as { $cancelReveal?: () => void }).$cancelReveal?.(); };
    window.addEventListener("wheel", dropReveal, { passive: true });
    window.addEventListener("touchstart", dropReveal, { passive: true });
    // the keyboard (its focus root, the keys delivered to it)
    Focus.setRoot(app as never);
    Keys.listen(() => true);
    deliverKeys(Keys, Focus);
  }
  // files dropped on its box, the clipboard (a field's own stay its own)
  if (!chrome) { wireFiles(app as never, host); wireClipboard(app as never); }
  // the page's handle on it
  const tenant = Object.freeze({
    app,
    post: (topic: string, payload: unknown) => {
      fireHandler(root, "onHostMessage", [{ topic: String(topic), payload }]);
      settle();
    },
    provide: (name: string, value: unknown) => { provideHostValue(root, name, value); settle(); },
    // a value the program's `exposes` lists (tracked)
    exposed: (name: string, ...dflt: unknown[]) => {
      const list = read(root, "exposes");
      const v = Array.isArray(list) && list.includes(name) ? read(root, name) : undefined;
      return v === undefined && dflt.length > 0 ? dflt[0] : v;
    },
  });
  const box = host as unknown as { __declareApp?: unknown; __declareTenant?: unknown };
  box.__declareApp = app;
  box.__declareTenant = tenant;
  // (assistive technology: the DOM renderer's annotations — engine/semantics.ts)
  if ((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) && (backend === undefined || backend instanceof DomBackend) && !chrome) wireSemantics(document, View.methods.$leafRole);
  settleContaining();
  realize(root, host);
  settleContaining();
  // (the scroll offsets asked for while the tree was being put together — a declared start — put
  // back once it stands: a box the page moves into place loses its scroll position)
  RD.reassertScroll?.(root);
  if (embedded || chrome) return root;
  (window as unknown as { __app?: unknown }).__app = app;
  wirePageScroll(root);
  // the introspection bridge the tools and the conformance suite ask (engine/bridge.ts), as main's
  // mount installs it for a top-level app; a build without the bridge says so
  const win = window as unknown as { __declare?: unknown };
  BRIDGED.set(root, import("./bridge.js").then((m) => { win.__declare = m.engineBridge(app); }).catch((e: unknown) => { win.__declare = { stub: String((e as Error)?.message ?? e) }; }));
  holdForFonts(host);
  return root;
}

/** THE FIRST LOOK WAITS FOR ITS FONTS, as the GPU worker's and the Mac's start does: a program
 *  whose text reaches a Font still inside its wait is not shown until the font settles — it
 *  arrived, failed, or ran out of wait (the wait is the bound) — so its text is not seen first in a
 *  fallback and then again. Its text is measured once, then (classes/text.ts waitsForFace). Only a
 *  program that declares a Font is held. */
function holdForFonts(host: HTMLElement): void {
  if (!fontsInBuild() || typeof host.style !== "object") return;
  const was = host.style.visibility;
  let shown = false;
  const show = (): void => { if (shown) return; shown = true; host.style.visibility = was; };
  void fontsSettled().then(show, show);
  if (!shown) host.style.visibility = "hidden";
}
/** THE PAGE IS THE APP'S SCROLLER when the App scrolls (main's boot): the window's offset is its
 *  `scrollY` — one that declares `scrolls = none` has none of its own, not even the negative one
 *  Safari reports while it rubber-bands — and the page's scroll, start to finish, its
 *  `userScrolling`, heard before the offset (page-scroll.ts). */
function wirePageScroll(root: Handle): void {
  const w = window;
  const mirror = (): void => {
    if (!alive(root)) return;
    const y = value(root, "scrolls") === "none" ? 0 : w.scrollY;
    if (value(root, "scrollY") !== y) write(root, "scrollY", y);
  };
  mirror();
  setPageScrollWatch(watchScrolling(w, (a) => { if (alive(root)) userScrolled(root, a); }));
  w.addEventListener("scroll", mirror, { passive: true });
}

/** Each mounted program's bridge, as it arrives. */
const BRIDGED = new Map<Handle, Promise<void>>();

/** An embedded program's box: its host size the box's, the pointer in the box's own units. */
function wireBox(root: Handle, host: HTMLElement): void {
  const app = objectOf(root) as unknown as Record<string, unknown> & { minWidth: number; minHeight: number };
  const sync = (): void => {
    if (!alive(root)) return;
    write(root, "hostWidth", host.clientWidth); write(root, "hostHeight", host.clientHeight);
    // a declared size floor makes the box a viewport: the program can be larger, and the box pans
    if (app.minWidth > 0 || app.minHeight > 0) host.style.overflow = "auto";
    settle();
  };
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(sync).observe(host);
  // what of the box the page shows (the program's onScreen and visibleRect: engine/visibility.ts)
  if (typeof IntersectionObserver !== "undefined") new IntersectionObserver((es) => {
    const e = es[es.length - 1]!;
    if (!alive(root)) return;
    const b = e.boundingClientRect, i = e.intersectionRect;
    const sx = b.width > 0 ? host.clientWidth / b.width : 1, sy = b.height > 0 ? host.clientHeight / b.height : 1;
    boxSeen(root, e.isIntersecting ? { x: (i.x - b.x) * sx, y: (i.y - b.y) * sy, width: i.width * sx, height: i.height * sy } : { x: 0, y: 0, width: 0, height: 0 });
    settle();
  }, { threshold: [0, 0.25, 0.5, 0.75, 1] }).observe(host);
  wirePointerIn(app, host);
}

