// Render glue shared by the source-compiling entry (index.ts) and the
// precompiled production entry used by `declarec` output. Instantiating a
// program and wiring it to the page needs NONE of the compiler (parser/check):
// keeping this glue in its own module lets the production bundle import
// `renderProgram` and drop the parser and typechecker entirely — the whole
// point of a precompiled build. A source with only explicit-path bodies never
// needs the parser at runtime; declarec parses + checks at build time and ships
// the instantiated program, so this module is the runtime's true floor.

import { phasesStart, phasesStop } from "./phase-timer.js";
import { armFirstFrame } from "./boot-deferrals.js";
import { instantiate } from "./instantiate.js";
import { App, View, withHostProvides, withStartingHost } from "./view.js";
import { onDiscard } from "./node.js";
import { applyDeps } from "./deps.js";
import { fontsReady } from "./font-value.js";
import { provideAssetBase, setAppAssetBase } from "./asset-base.js";
import { provideBuildingDataBase, setAppDataBase } from "./data.js";
import type { RenderBackend } from "./backend.js";
import { DeclareError, notAboard } from "./errors.js";
import { Keys } from "./keys.js";
import { Focus, deliverKeys } from "./focus.js";
import { wireFiles } from "./files.js";
import { wireClipboard } from "./clipboard.js";
import { bridgeFor } from "./inspect.js";
import { localPoint, watchScrolling, setPageScrollWatch } from "./dom-backend.js";
import { noteFinger } from "./interaction.js";
import { kernelReady, observe } from "./reactive.js";
import { registerProgram, sweepProgram } from "./owners.js";
// Type-only — erased by tsc, so no runtime dependency on the parser.
import type { Program } from "./parser.js";

/** Is this mount host EMBEDDED inside another Declare app? A top-level app roots on
 *  a bare host (document.body's child); an embedded app is rendered into an
 *  `HTML []` island's box, which lives inside the outer app's marked tree
 *  (attachRoot stamps every app root `data-declare-app`). The child reads that ONE
 *  DOM signal to configure itself — no explicit "embedded" flag threads through.
 *  The mark is on the app ROOT element (a child of `host`), so `closest` from
 *  `host` sees only ANCESTOR apps, never this app's own just-attached root.
 *
 *  A FOREIGN page embedding a Declare app in a sized div of its own has no
 *  Declare ancestor to signal with — it marks the host itself:
 *  `<div id="host" data-declare-embed>`. Same semantics as an island box (the
 *  app fills the ELEMENT, the page keeps its background and scroll), declared
 *  where the decision lives — on the page, not in a boot flag. `closest`
 *  matches the host itself, so one selector answers both. */
export function isEmbedded(host: HTMLElement): boolean {
  return typeof document !== "undefined" && typeof host.closest === "function"
    && host.closest("[data-declare-app], [data-declare-embed]") !== null;
}

/** The host's service table for the app→host verbs (App.$hostServices): install
 *  it at mount and `openURL`/`openWindow`/`inspect` call it SYNCHRONOUSLY (the
 *  service `navigate` carries `openURL`) —
 *  inside the click's transient user activation — instead of parking intents
 *  on the pending* channels for a poll that no longer exists. Per-app, so a
 *  page hosting several apps routes each to its own services, and an embedding
 *  page takes the navigation verbs over with `boot({ onNavigate })` (host-client).
 *  The tenancy contract lives here by construction: an embedded app simply
 *  never gets the page-scoped services installed. */
export interface HostServices {
  navigate?: (to: string) => void;
  openWindow?: (to: string) => void;
  inspect?: (slot: string) => void;
}
export function provideHostServices(app: App, services: HostServices): void {
  app.$hostServices = services;
}

/** Per-app teardown for an EMBEDDED app's environment listeners (a top-level app
 *  lives for the page and needs none). The host calls disposeApp() before it
 *  re-renders a preview so the old app's ResizeObserver/pointer listeners don't
 *  linger. */
const TEARDOWN = new WeakMap<App, () => void>();

/** End an embedded app: its environment wiring (ResizeObserver + pointer
 *  listeners) at once, then, when the page is idle, the program itself — its tree discarded, so its views,
 *  rules, cells and clocks go with it. Until 2026-11-01 only the wiring went,
 *  and every tenant an island ever hosted stayed whole in memory, held by the
 *  kernel's block registry (test/soak/island-*). Its rendered DOM is removed by
 *  the caller (clearing the island box); its input router self-retires once the
 *  root element is disconnected. */
export function disposeApp(app: App): void {
  TEARDOWN.get(app)?.();
  TEARDOWN.delete(app);
  // The program goes when the page is idle: its island is already empty and its
  // wiring gone, so nothing waits on it, and the close that ended it (a window,
  // a pane) is not made slower by tearing a whole program down inside it.
  // …and then whatever its teardown missed, by owner (owners.ts: the sweep)
  const end = (): void => { if (!(app as unknown as { $tornDown: boolean }).$tornDown) { app.discard(); sweepProgram(app); } };
  if (typeof requestIdleCallback === "function") requestIdleCallback(end, { timeout: 1000 });
  else setTimeout(end, 0);
}

/** Wire the runtime input services to a freshly-rooted app. A TOP-LEVEL app owns
 *  the page: it takes the focus-tree root (Tab from nothing focused), the keyboard
 *  adapter, and window-fed environment attributes. An EMBEDDED app (a preview in
 *  an island) owns only its box — it takes its host from that element and does NOT
 *  seize the page's global focus/keys singletons (the outer app keeps them). */
export function wireInput(app: App, host: HTMLElement, chrome = false): void {
  // `chrome` — a CHROME app (the Inspector): it owns its own box and input like
  // an embedded app, but is mounted at page level rather than inside another
  // app's tree. It must never seize the page's focus root, the keys adapter, or
  // the `__declare` bridge, all of which belong to the app it is inspecting.
  const embedded = isEmbedded(host);
  // A CHROME app covers the viewport, so it reads the WINDOW environment like a
  // top-level app does — pointer, size, scroll. Reading the host ELEMENT instead
  // would strand it: a chrome overlay sets `pointer-events: none` so the app
  // beneath stays usable, and an element that takes no pointer events never sees
  // pointermove, which would freeze app.pointerX and break every drag it owns.
  wireEnvironment(app, host, chrome ? false : embedded);
  // files dragged onto this app's own box (files.ts — a stand-in when the
  // program takes none); an embedded app answers for its box before its host
  if (!chrome) onDiscard(app, wireFiles(app, host));
  // copy, cut and paste for the focused view (clipboard.ts) — a text field's
  // stay its own; an embedded app answers while focus is in it
  if (!chrome) onDiscard(app, wireClipboard(app));
  if (chrome || embedded) return;
  Focus.setRoot(app);
  Keys.listen(() => app.$surface !== null);
  deliverKeys(Keys, Focus);
  // The inspect bridge (inspect.ts): the tree, provenance, and the driven
  // clock as page-queryable data — verify's rung 5 drives it; a human pokes
  // it in the console. Top-level apps only (one page, one bridge).
  // a build without the bridge says so, rather than leaving an empty object that reads as breakage
  (window as unknown as { __declare?: unknown }).__declare = bridgeFor(app) ?? { stub: notAboard("bridgeFor", "bridge").message };
}

/** Feed `app.systemDark` from the OS color scheme and keep it live as the system theme
 *  flips. Returns an unsubscribe so an embedded app's re-render can drop the listener. */
function wireColorScheme(app: App): () => void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  app.systemDark = mq.matches;
  const update = () => { app.systemDark = mq.matches; };
  mq.addEventListener("change", update);
  return () => mq.removeEventListener("change", update);
}

/** Feed `app.accessibilitySettings` from the browser's preference queries, live.
 *  Returns an unsubscribe, as wireColorScheme does. */
function wireAccessibilitySettings(app: App): () => void {
  const q = (s: string) => window.matchMedia(s);
  const motion = q("(prefers-reduced-motion: reduce)"), contrast = q("(prefers-contrast: more)"), clear = q("(prefers-reduced-transparency: reduce)");
  const update = () => { app.accessibilitySettings = Object.freeze({ reduceMotion: motion.matches, increaseContrast: contrast.matches, reduceTransparency: clear.matches, textScale: 1 }); };
  update();
  for (const m of [motion, contrast, clear]) m.addEventListener("change", update);
  return () => { for (const m of [motion, contrast, clear]) m.removeEventListener("change", update); };
}

/** Feed `app.pageVisible` — the Page Visibility fact (schema.ts has the full
 *  contract and its Safari-occlusion caveat). One listener per app, exactly
 *  wireColorScheme's shape; visibility is per-DOCUMENT, so an embedded app
 *  inherits its page's state through the same event. The native host feeds
 *  the same slot from NSWindow's occlusion signal instead — one fact, one
 *  feeder per platform. */
function wireVisibility(app: App): () => void {
  if (typeof document === "undefined" || document.visibilityState === undefined) return () => {};
  const update = () => { app.pageVisible = document.visibilityState === "visible"; };
  update();
  document.addEventListener("visibilitychange", update);
  return () => document.removeEventListener("visibilitychange", update);
}

/** `app.fullScreen`, both ways: the document's full-screen state feeds it, and
 *  a write asks for it — the whole page for a top-level app, its own box for an
 *  embedded one. A refused request (no press behind it, a host that forbids it)
 *  sets it back to false. */
function wireFullScreen(app: App, el: HTMLElement): () => void {
  if (typeof document === "undefined" || typeof el.requestFullscreen !== "function") return () => {};
  const update = () => { const on = document.fullscreenElement === el; if (app.fullScreen !== on) app.fullScreen = on; };
  app.$fullScreenHost = (on) => {
    if (on && document.fullscreenElement !== el) el.requestFullscreen().catch(() => { app.fullScreen = false; });
    else if (!on && document.fullscreenElement === el) void document.exitFullscreen().catch(() => {});
  };
  document.addEventListener("fullscreenchange", update);
  return () => { document.removeEventListener("fullscreenchange", update); app.$fullScreenHost = null; };
}

/** `app.unsavedChanges`: while it is true, leaving the page asks first — the
 *  browser's own question, whose words a page can't set. Read when the page is
 *  about to go, so nothing is kept in step. An embedded app's work goes with
 *  its page, so it asks the same way. */
function wireLeaving(app: App): () => void {
  if (typeof window === "undefined") return () => {};
  const ask = (e: BeforeUnloadEvent) => { if (app.unsavedChanges) { e.preventDefault(); e.returnValue = ""; } };
  window.addEventListener("beforeunload", ask);
  return () => window.removeEventListener("beforeunload", ask);
}

/** Feed the SAFE-AREA facts (`app.safeTop`…`safeRight`) and honor `edges = cover`.
 *
 *  The default is the letterbox: the browser keeps the app clear of the
 *  device's own chrome (notch, home indicator), the bars wear the app's fill
 *  (dom-backend attachRoot), and every inset reads 0 — nothing to handle.
 *  `edges = cover` is the opt-in for the edge-to-edge look: it patches
 *  `viewport-fit=cover` into the page's viewport meta (append, never replace —
 *  the served meta's width/scale terms are load-bearing on iOS), at which
 *  point the box extends under the system chrome and the insets become real
 *  numbers pinned chrome must offset by.
 *
 *  The one way to READ the insets is CSS `env(safe-area-inset-*)` — resolved
 *  through a hidden probe element's computed padding. Re-measured on `resize`
 *  (rotation swaps top/left insets) and once on the next tick, because iOS
 *  applies a meta patch asynchronously. `edges` itself is read at mount: it is
 *  a fact about the app, not a runtime toggle. */
function wireSafeArea(app: App, w: Window): void {
  // No getComputedStyle means no DOM — the mac host's env keeps it undefined
  // as exactly that signal, and only a computed style can read the env()
  // paddings off the probe. Safe areas stay at their zero defaults, which is
  // the truthful answer for a desktop window: nothing overlaps its content.
  if (typeof w.getComputedStyle !== "function") return;
  const doc = w.document;
  if (app.edges === "cover") {
    let meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (meta === null) {
      meta = doc.createElement("meta");
      meta.name = "viewport";
      meta.content = "width=device-width, initial-scale=1";
      doc.head.appendChild(meta);
    }
    if (!meta.content.includes("viewport-fit")) {
      meta.content = meta.content === "" ? "viewport-fit=cover" : meta.content + ", viewport-fit=cover";
    }
    // The SAME opt-in makes the app Home-Screen-installable as a FULL-SCREEN
    // app. In a Safari TAB the browser keeps its bars until the PAGE scrolls
    // (an App is the page scroller by default, so a content-tall app earns
    // the collapse; a fixed-screen app never does), and the status band is
    // Safari's at every scroll state — its color follows the page background,
    // which follows the app's fill (dom-backend attachRoot + setFill). So a
    // tab gets edge-to-edge-LOOKING; standalone gets the real thing, and an
    // app that declared cover has declared exactly that intent.
    // `black-translucent` makes the standalone status bar an OVERLAY (the
    // app paints under it), which is the cover contract; the live safeTop
    // inset carries its height. Stamped only if the page doesn't already
    // carry them.
    for (const [name, content] of [
      ["mobile-web-app-capable", "yes"],
      ["apple-mobile-web-app-capable", "yes"],
      ["apple-mobile-web-app-status-bar-style", "black-translucent"],
    ]) {
      if (doc.querySelector(`meta[name="${name}"]`) === null) {
        const m = doc.createElement("meta");
        m.name = name;
        m.content = content;
        doc.head.appendChild(m);
      }
    }
  }
  const probe = doc.createElement("div");
  probe.style.cssText =
    "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
  doc.body.appendChild(probe);
  const measure = () => {
    const s = w.getComputedStyle(probe);
    app.safeTop = parseFloat(s.paddingTop) || 0;
    app.safeRight = parseFloat(s.paddingRight) || 0;
    app.safeBottom = parseFloat(s.paddingBottom) || 0;
    app.safeLeft = parseFloat(s.paddingLeft) || 0;
  };
  measure();
  w.setTimeout(measure, 0); // the cover reflow lands after the meta patch
  w.addEventListener("resize", measure);
  w.visualViewport?.addEventListener("resize", measure);   // Safari's bars change the bottom inset
}

/** Feed `app.touchFirst` — "is this device built for touch?" — from the device's
 *  primary pointer: true on a phone or tablet (`(pointer: coarse)`), so mouse-only
 *  affordances (a cursor-chasing dot, a hover reveal) switch off. A stable device
 *  fact, kept live if the input changes; distinct from the transient `pointerHovering`.
 *  Returns an unsubscribe so an embedded app's re-render can drop the listener. */
function wireInputFacts(app: App): () => void {
  // THE DEVICE PROFILE — three independent facts, none of them a guess.
  //   touchFirst: the PRIMARY pointer is coarse ("is this a phone/tablet?") —
  //     the sizing decision, deliberately stable across a session.
  //   hasTouch / hasMouse: what the device HAS at all (`any-pointer`). A
  //     Windows touch laptop is `hasTouch && hasMouse` with touchFirst
  //     false — its trackpad really is primary — which is the case a single
  //     boolean cannot answer. Use these for a hit-target FLOOR, not a switch.
  //   lastPointerType: what the user just used, live. The only correct answer
  //     for a hybrid, because the truth changes per gesture rather than per
  //     device; drive hover-only affordances from this, never layout (targets
  //     that resize as you alternate trackpad and finger are worse than either).
  const primary = window.matchMedia("(pointer: coarse)");
  const anyCoarse = window.matchMedia("(any-pointer: coarse)");
  const anyFine = window.matchMedia("(any-pointer: fine)");
  const update = (): void => {
    app.touchFirst = primary.matches;
    app.hasTouch = anyCoarse.matches;
    app.hasMouse = anyFine.matches;
  };
  update();
  primary.addEventListener("change", update);
  anyCoarse.addEventListener("change", update);
  anyFine.addEventListener("change", update);
  return () => {
    primary.removeEventListener("change", update);
    anyCoarse.removeEventListener("change", update);
    anyFine.removeEventListener("change", update);
  };
}

/** Feed the App's reactive environment. A top-level app reads the WINDOW (host
 *  size on resize, page scroll, the free pointer); an embedded app reads its
 *  CONTAINER ELEMENT instead. Guarded so a Node host (unit tests) is a no-op.
 *  Writes batch through the reactive scheduler like any attribute. */
function wireEnvironment(app: App, host: HTMLElement, embedded: boolean): void {
  if (typeof window === "undefined") return;
  if (embedded) return wireEnvironmentEmbedded(app, host);
  const w = window;
  wireColorScheme(app);                    // top-level app lives for the page — no teardown needed
  wireAccessibilitySettings(app);          // the person's preferences — likewise page-lived
  wireVisibility(app);                     // page visibility fact — likewise page-lived
  wireFullScreen(app, document.documentElement);   // full screen, both ways — likewise page-lived
  wireLeaving(app);                        // unsaved work asks before the page goes — likewise page-lived
  wireInputFacts(app);                    // device pointer kind — likewise page-lived
  wireSafeArea(app, w);                    // notch/home-indicator insets — likewise page-lived
  // The LAYOUT viewport, never the visual one: on iOS/iPadOS `window.inner*`
  // track the VISUAL viewport and a pinch-zoom fires `resize`, so sizing from
  // them re-laid the whole app out under the user's fingers, at the zoomed
  // size (measured on iPad, 2026-07-28 — the zoom also kept self-canceling
  // against the mid-gesture re-layout). `documentElement.client*` are the
  // layout viewport: stable under pinch, still live for rotation and real
  // window resizes — and on desktop they exclude a classic scrollbar, which
  // is the width the app can actually use. A pinch must never change what a
  // Declare app considers its host's size.
  //
  // A FRACTIONAL viewport is ROUNDED by `client*`: at 125% display scaling a
  // window 937.6 CSS px tall reads clientHeight 938, so an App sized to it
  // overflows by 0.4 px, and the page's classic scrollbars come on; they take
  // 15 px, the App re-sizes to fit inside them, the overflow goes, they go,
  // and it repeats every frame (issue #41, a maximized window on Windows). The
  // unzoomed visual viewport keeps the fraction, so where it sits less than a
  // pixel inside the layout viewport, the App takes its floor.
  const fits = (client: number, visual: number | undefined) =>
    visual !== undefined && client - visual > 0 && client - visual < 1 ? Math.floor(visual) : client;
  const size = () => {
    const de = w.document.documentElement;
    const unzoomed = w.visualViewport != null && w.visualViewport.scale <= 1.01 ? w.visualViewport : null;
    app.hostWidth = fits(de.clientWidth, unzoomed?.width);
    // HEIGHT is the layout viewport's, WIDENED to the unzoomed visual
    // viewport when that is larger: iOS lets content occupy zones the layout
    // viewport excludes (behind collapsed bar chrome, the home-indicator
    // band) — flow content already paints there, so a fixed overlay sized to
    // clientHeight alone CUTS OFF above the real bottom (measured on iPhone,
    // 2026-08-08). The visual viewport is consulted only at scale ~1 and
    // through max(), so the 2026-07-28 iPad rule stands unweakened: a pinch
    // (or the keyboard, which SHRINKS the visual viewport) must never change
    // what an app considers its host's size.
    const vv = w.visualViewport;
    const vvH = unzoomed !== null ? Math.floor(unzoomed.height) : 0;
    app.hostHeight = Math.max(fits(de.clientHeight, unzoomed?.height), vvH);
    // …and the same widening, kept as its own fact: the difference IS the
    // browser's retracted chrome. `hostHeight` alone cannot answer "may a
    // finger reach here" — it reads the same number whether the bottom band
    // is the app's to use (bars retracted, content showing through) or the
    // bars' own. Measured (iPhone 16 Pro, iOS 18.2, 2026-08-09): layout
    // viewport 678 in both states, visual viewport 678 with Safari's bars
    // shown and 760 once they retract — so this reads 0, then 82.
    app.underlapBottom = Math.max(0, app.hostHeight - de.clientHeight);
    // THE ON-SCREEN KEYBOARD. It shrinks the visual viewport and leaves the
    // layout viewport (and so `hostHeight`) alone, covering the foot of a
    // window-pinned view: a bottom sheet with a field opened behind the
    // keyboard (iPhone, iOS 26, 2026-10-25). What it covers is the layout
    // viewport below the visual one's bottom edge; negative while Safari's
    // bars are retracted (the visual viewport is then the taller), so 0.
    // Under a pinch the visual viewport is not the keyboard's to read: 0.
    const covered = vv != null && vv.scale <= 1.01 ? Math.round(de.clientHeight - vv.offsetTop - vv.height) : 0;
    app.keyboardHeight = covered > 1 ? covered : 0;
  };
  // The page is the App's scroller only when the App scrolls. One that
  // declares `scrolls = none` has no offset of its own; the document's stays
  // out of it, including the negative one Safari reports while it
  // rubber-bands a page that fits the window.
  const scroll = () => { app.scrollY = app.scrolls === "none" ? 0 : w.scrollY; };
  const move = (e: PointerEvent) => {
    app.pointerX = e.clientX; app.pointerY = e.clientY;
    // A mouse that merely MOVES (never presses) must flip hover affordances
    // back on — so the live fact updates here too, not only at press.
    app.lastPointerType = e.pointerType === "touch" || e.pointerType === "pen" ? e.pointerType : "mouse";
    // A touch has no hover — keep `pointerHovering` false for it so a desktop custom
    // cursor (which reads it) stays off mobile; the coordinates still update so a
    // drag can track the finger.
    app.pointerHovering = e.pointerType !== "touch";
    // Over a native text field the app's custom cursor should yield to the
    // I-beam (see App.pointerOverText).
    const t = e.target;
    app.pointerOverText =
      t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA");
  };
  const out = (e: PointerEvent) => { if (e.relatedTarget === null) { app.pointerHovering = false; app.pointerOverText = false; } };
  // The press half of the interaction intrinsics: coordinates land first (a
  // touch press arrives with no prior move), then the down flag.
  const down = (e: PointerEvent) => {
    app.pointerX = e.clientX; app.pointerY = e.clientY;
    app.pointerHovering = e.pointerType !== "touch";
    app.lastPointerType = e.pointerType === "touch" || e.pointerType === "pen" ? e.pointerType : "mouse";
    app.pointerDown = true;
    if (e.pointerType === "touch") noteFinger(app, "down", e.clientX, e.clientY);
  };
  const up = (e: PointerEvent) => {
    app.pointerDown = false;
    if (e.pointerType === "touch") noteFinger(app, "up", e.clientX, e.clientY);
  };
  size(); scroll();
  w.addEventListener("resize", size);
  // Bar-chrome collapse moves the VISUAL viewport without always firing a
  // window resize — hostHeight must track it (the widening above reads it).
  w.visualViewport?.addEventListener("resize", size);
  w.visualViewport?.addEventListener("scroll", size);   // the keyboard pans it: its bottom edge moves
  // the page scroll's `userScrolling` — the same user-scroll fact every pane
  // reports — hears each scroll before the offset mirror (dom-backend setScroll)
  setPageScrollWatch(watchScrolling(w, (a) => { app.$scrollingChanged(a); }));
  w.addEventListener("scroll", scroll, { passive: true });
  // CAPTURE phase, so the coordinates land before ANY handler dispatch: the
  // input router listens at the app root (target/bubble), and a touch press
  // arrives with no prior move — bubbling to the window here would hand an
  // onPointerDown a STALE app.pointerX/Y from the previous gesture (measured:
  // a window title-bar hold-drag jumped by the whole touch position,
  // simulator 2026-07-29). A mouse masks the order — its moves precede every
  // press.
  w.addEventListener("pointermove", move, { passive: true, capture: true });
  w.addEventListener("pointerdown", down, { passive: true, capture: true });
  w.addEventListener("pointerup", up, { passive: true, capture: true });
  w.addEventListener("pointercancel", up, { passive: true, capture: true });
  w.addEventListener("pointerout", out);
}

/** Environment wiring for an embedded app: host size follows the container
 *  ELEMENT (its island box), the pointer is box-relative, and there is no page
 *  scroll to own. Registers a teardown so a re-render (disposeApp) drops the
 *  observer/listeners. */
function wireEnvironmentEmbedded(app: App, host: HTMLElement): void {
  const sync = () => {
    app.hostWidth = host.clientWidth; app.hostHeight = host.clientHeight;
    // A declared size floor (App.minWidth/minHeight) makes the island a
    // viewport: the app can be LARGER than its box, so the box pans natively.
    // `auto` shows scrollbars only on real overflow, so a floorless app is
    // untouched. (At top level the page itself scrolls; no wiring needed.)
    if (app.minWidth > 0 || app.minHeight > 0) host.style.overflow = "auto";
  };
  const move = (e: PointerEvent) => {
    // localPoint, not rect arithmetic: the box may sit inside a TRANSFORMED
    // host subtree (a rotated desktop window hosting this island), where the
    // rect is the transformed AABB and client-minus-corner lands in the wrong
    // frame. With no live transforms this is the same rect subtraction.
    const p = localPoint(host, e.clientX, e.clientY);
    app.pointerX = p.x; app.pointerY = p.y;
    app.pointerHovering = e.pointerType !== "touch"; // a touch has no hover (see wireEnvironment)
    const t = e.target;
    app.pointerOverText =
      t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA");
  };
  const leave = () => { app.pointerHovering = false; app.pointerOverText = false; };
  const unTheme = wireColorScheme(app);    // re-rendered embedded apps must drop the mq listener
  const unSettings = wireAccessibilitySettings(app);
  const unVisible = wireVisibility(app);   // …and the visibilitychange listener
  const unFull = wireFullScreen(app, host);   // …and the fullscreenchange one
  const unLeaving = wireLeaving(app);      // …and the beforeunload one
  const unPointer = wireInputFacts(app);
  const down = (e: PointerEvent) => {
    const p = localPoint(host, e.clientX, e.clientY);
    app.pointerX = p.x; app.pointerY = p.y;
    app.pointerHovering = e.pointerType !== "touch";
    app.pointerDown = true;
    if (e.pointerType === "touch") noteFinger(app, "down", p.x, p.y);
  };
  const up = (e: PointerEvent) => {
    app.pointerDown = false;
    if (e.pointerType === "touch") { const p = localPoint(host, e.clientX, e.clientY); noteFinger(app, "up", p.x, p.y); }
  };
  sync();
  // capture, for the same reason as the top-level wiring: coordinates must
  // land before the router dispatches a touch press's onPointerDown
  host.addEventListener("pointermove", move, { passive: true, capture: true });
  host.addEventListener("pointerdown", down, { passive: true, capture: true });
  host.addEventListener("pointerup", up, { passive: true });
  host.addEventListener("pointercancel", up, { passive: true });
  host.addEventListener("pointerleave", leave);
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(sync); ro.observe(host); }
  TEARDOWN.set(app, () => {
    host.removeEventListener("pointermove", move, { capture: true });
    host.removeEventListener("pointerdown", down, { capture: true });
    host.removeEventListener("pointerup", up);
    host.removeEventListener("pointercancel", up);
    host.removeEventListener("pointerleave", leave);
    ro?.disconnect();
    unTheme();
    unSettings();
    unVisible();
    unFull();
    unLeaving();
    unPointer();
  });
}

/** Mount an already-instantiated App: attach to the backend, root it in `host`,
 *  wire input. The shared tail of every render path. */
/** Mount a Declare TENANT app inside an ISLAND by SURFACE COMPOSITION — the
 *  mac backend's own pattern, generalized: the child's root surface becomes a
 *  child of the island's surface, so the host backend's paint and hit walks
 *  reach the tenant like any subtree (no element, no second input router).
 *  This is how AppIsland works on CANVAS (and how it always worked natively);
 *  the DOM host keeps its element path (renderChild), where the box IS the
 *  natural mount. The island's box feeds the tenant's host extent, live. */
export function mountEmbeddedApp(app: App, island: View): App {
  const backend = island.$backend;
  const parent = island.$surface;
  if (backend === null || parent === null) throw new DeclareError("mountEmbeddedApp: the island is not attached to a backend yet");
  app.$attach(backend, parent);
  const sync = (): void => { app.hostWidth = island.width; app.hostHeight = island.height; };
  sync();
  observe(() => [island.width, island.height], sync, "embed:hostExtent");
  app.$scheduleReveal();
  return app;
}

export function mountApp(app: App, host: HTMLElement, backend: RenderBackend, opts: { chrome?: boolean } = {}): App {
  // wall-clock marks (dev/profiling builds only): the detached tree build vs its insertion + first layout
  const perf = typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && typeof performance !== "undefined" && typeof performance.mark === "function";
  if (perf) performance.mark("declare:mount-attach:start");
  if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__) phasesStart();
  app.$attach(backend, null);
  if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__) phasesStop();
  if (perf) { try { performance.measure("declare:mount-attach", "declare:mount-attach:start"); } catch { /* none */ } performance.mark("declare:mount-root:start"); }
  backend.attachRoot(host, app.$surface!);
  armFirstFrame();   // deferred boot work (boot-deferrals.ts) runs once this is on screen
  if (perf) { try { performance.measure("declare:mount-root", "declare:mount-root:start"); } catch { /* none */ } }
  applyDeclaredScroll(app);
  // a request made while the tree was detached (an onInit, an afterSettle at boot)
  // reached no layout: put it back now, as a pane just shown takes its own
  app.$surface?.reassertScroll?.();
  wireInput(app, host, opts.chrome === true);
  // The cold-arrival reveal seed: a location carrying `@name` may have been
  // written BEFORE mount (the host seeds the fragment pre-settle), when its
  // push armed a pump against a tree with no surface. Re-arm now that the
  // tree is rooted; a no-anchor location makes this a no-op afterSettle.
  app.$scheduleReveal();
  return app;
}

/** Land the DECLARED initial scroll offsets, once the tree is IN the document.
 *
 *  `attach` builds the whole tree detached and `attachRoot` inserts it only
 *  afterwards, so during attach a scroller has no layout and therefore nothing
 *  to scroll: the push that rode `scrollY`'s own attribute write clamped to
 *  zero. The write's equality gate then made the value permanently unreachable
 *  — `scrollY = 120` left the attribute reading 120 with the surface at 0, and
 *  no later assignment of 120 could ever reconcile them. (Measured 2026-07-31
 *  by a probe written to exercise `ignoreScroll`, which needed a scrolled pane
 *  to mean anything and silently got an unscrolled one: assigning 121 at
 *  runtime worked, which is what named the ordering rather than scrollToY.)
 *
 *  Re-applying is idempotent, so the backends that need no layout to scroll
 *  (canvas and mac keep their own offset) are unaffected. */
function applyDeclaredScroll(v: View): void {
  // The declared START (`scrollStartY`/`scrollStartX` — `scrollY` itself is a
  // read-only fact now), re-applied here after the first layout so a range
  // that did not exist at attach can honor it.
  if (v.scrolls !== "none") {
    if (v.scrollStartY !== 0) v.$surface?.scrollToY?.(v.scrollStartY);
    if (v.scrollStartX !== 0) v.$surface?.scrollToX?.(v.scrollStartX);
  }
  for (const c of v.children) if (c instanceof View) applyDeclaredScroll(c);
}

/** `app.appName` → `document.title` — the ONE place that mapping lives. Call it
 *  per settle with the title the page was SERVED: an empty `appName` means "no
 *  opinion" and leaves the served title standing. Returns the name now
 *  reflected, so the caller skips no-op writes.
 *
 *  Two hosts drive it, deliberately not one: `browser/host-client.js` calls it
 *  from its own settle loop (BEFORE the location history push, so back/forward
 *  entries are labelled with the state they represent), and `renderProgram*`
 *  below drives it for `declarec` builds, which have no host client. Same
 *  mapping, two drivers — never two copies of the rule. */
export function reflectAppName(app: App, served: string, reflected: string): string {
  if (typeof document === "undefined" || app.appName === reflected) return reflected;
  document.title = app.appName || served;
  return app.appName;
}

/** Mirror `app.appName` → document.title for the AOT entry — per SETTLE, not
 *  per frame: `observe` fires the mirror at the close of any settle that
 *  changed the name, and an untouched page books nothing (this replaced a
 *  standing rAF loop that ran for the life of every production page). The
 *  retained `@name` reveal intent no longer needs a host pump at all — the
 *  runtime owns it (App.scheduleReveal / the armed-lifetime reveal ticker) —
 *  this only wires the user's first wheel/touch to cancel a held intent
 *  (location.md §0.5.5 — a reference SEEDS the scroll position, it never owns
 *  it). Top-level apps only: an embedded child app must never retitle the
 *  page, which is why this is wired into renderProgram* — the production page
 *  entry — and never into mountApp, which islands also use. */
function startTitleMirror(app: App, host: HTMLElement): void {
  // an island's tenant is rendered through here too: it never retitles the
  // page, and the mirror would hold it after its island let it go
  if (typeof document === "undefined" || isEmbedded(host)) return;
  const served = document.title;
  let reflected = reflectAppName(app, served, "");
  const unmirror = observe(() => app.appName, () => { reflected = reflectAppName(app, served, reflected); }, "titleMirror");
  const onUserScroll = (): void => { app.$cancelReveal(); };
  window.addEventListener("wheel", onUserScroll, { passive: true });
  window.addEventListener("touchstart", onUserScroll, { passive: true });
  onDiscard(app, () => {
    unmirror();
    window.removeEventListener("wheel", onUserScroll);
    window.removeEventListener("touchstart", onUserScroll);
  });
}

/** The host's size before a program's first evaluation: the window at top
 *  level, the box an embedded app sits in. wireEnvironment feeds both exactly
 *  at mount; this spares the first evaluation a size of 0. */
function startingSize(host: HTMLElement): { width: number; height: number } | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  return isEmbedded(host) ? { width: host.clientWidth, height: host.clientHeight }
    : { width: document.documentElement.clientWidth, height: window.innerHeight };
}

/** Render a PRECOMPILED program (the artifact `declarec` emits) — instantiate
 *  and mount, with NO parse and NO typecheck (both done at build time). This is
 *  the production entry point: importing it pulls the runtime's run-path only,
 *  never the parser or checker. */
export function renderProgram(program: Program, host: HTMLElement, backend: RenderBackend): App {
  const root = withStartingHost(startingSize(host), () => instantiate(program));
  if (!(root instanceof App)) throw new DeclareError("a program's root must be 'App [ … ]'", program.root.pos);
  mountApp(root, host, backend);
  startTitleMirror(root, host);
  return root;
}

/** Instantiate a compiled PROGRAM (the parsed, checked, deps-applied shape a
 *  build ships — declarec's artifact, a prewarmed `run` entry, the in-browser
 *  compiler's compileProgram, a compile() result's `program`) into its App
 *  tree, with no parse and no check: every program the runtime runs arrives
 *  this way. `deps` zips an extracted dependency list on when the
 *  program does not carry one already; `provides` are the topmost host's
 *  values, there from the first evaluation. */
export function buildProgram(program: Program, opts: { deps?: readonly (readonly string[])[]; provides?: Readonly<Record<string, unknown>>; host?: HTMLElement; size?: { width: number; height: number }; assetBase?: string | null; dataBase?: string | null } = {}): App {
  if (opts.deps !== undefined) applyDeps(program, opts.deps);
  // the size the app starts at: its host element's (the window at top level), or
  // a size stated outright — an island's, which is its view's, not an element's
  const build = (): View => withHostProvides(opts.provides, () => instantiate(program));
  const starting = opts.host !== undefined ? startingSize(opts.host) : opts.size ?? null;
  // The app's own directory for its relative assets (asset-base.ts), in force
  // from its first evaluation: a face or a bitmap that starts loading while the
  // app is built resolves beside the app's program, as every later one does.
  // The app has no root to key it by until it is built, so the build runs with
  // it as the page's base, and the root holds it from then on.
  const base = opts.assetBase ?? null;
  const prev = base !== null ? provideAssetBase(base) : null;
  // its relative DATA likewise (`dataBase`): a source that fetches while the app is built
  // resolves beside the program, and the root holds the base from then on
  const dataBase = opts.dataBase ?? null;
  const prevData = dataBase !== null ? provideBuildingDataBase(dataBase) : null;
  let root: View;
  try { root = starting !== null ? withStartingHost(starting, build) : build(); }
  finally { if (base !== null) provideAssetBase(prev); if (dataBase !== null) provideBuildingDataBase(prevData); }
  if (!(root instanceof App)) throw new DeclareError("a program's root must be 'App [ … ]'", program.root.pos);
  if (base !== null) setAppAssetBase(root, base);
  if (dataBase !== null) setAppDataBase(root, dataBase);
  registerProgram(root, program.root.pos?.file ?? base ?? "program");
  return root;
}

/** What renderProgramAsync takes beside the program: the program's own
 *  directory for its relative bitmaps and faces (`assetBase`), the host's
 *  provided values, a dependency list to zip on, and the host's chance to
 *  reach the app before its first settle (`beforeMount` — an island links
 *  its boundary there). A bare string is the assetBase alone. */
export type RenderProgramOptions = string | null | undefined | {
  assetBase?: string | null;
  deps?: readonly (readonly string[])[];
  provides?: Readonly<Record<string, unknown>>;
  beforeMount?: (app: App) => void;
};

/** Like renderProgram(), but first loads the program's own web `font` faces so
 *  first paint measures against the real metrics.
 *  `assetBase` states the program's own directory when the page is served from
 *  elsewhere — its relative bitmaps and faces resolve there (image.ts). */
export async function renderProgramAsync(program: Program, host: HTMLElement, backend: RenderBackend, options?: RenderProgramOptions): Promise<App> {
  const opts = typeof options === "object" && options !== null ? options : { assetBase: options ?? null };
  const assetBase = opts.assetBase;
  // Wall-clock marks for the boot's parts (dev/profiling builds only; a shipped
  // build folds them out): kernel-wait, instantiate, fonts, mount.
  const perf = typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && typeof performance !== "undefined" && typeof performance.mark === "function";
  const mark = (n: string): void => { if (perf) performance.mark(`declare:${n}:start`); };
  const done = (n: string): void => { if (perf) { try { performance.measure(`declare:${n}`, `declare:${n}:start`); } catch { /* no mark */ } } };
  mark("kernel-wait");
  await kernelReady();   // the reactive core (kernel.md): loaded once per host, before anything instantiates
  done("kernel-wait"); mark("instantiate");
  if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__) phasesStart("construct, other");
  const root = buildProgram(program, { deps: opts.deps, provides: opts.provides, host, assetBase });
  done("instantiate");
  opts.beforeMount?.(root);
  // ASSETS only. An embedded program's relative DATA resolves in its host's
  // space, through the page's transport — the contract hosts write to (the
  // desktop provides each app its `base`, and the app's sources prefix it; it
  // provides the Viewer a `subject` spelled from the desktop's folder). A data
  // base here would hold only after the build, so a program's first fetch and
  // its later ones would name different files.
  mark("fonts");
  await fontsReady(root);
  done("fonts"); mark("mount");
  mountApp(root, host, backend);
  done("mount");
  startTitleMirror(root, host);
  return root;
}
