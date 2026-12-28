// page-environment — the page a program runs in, fed to its App as facts: the system's
// appearance and the person's preferences, whether the page is visible, what the device points
// with, the safe areas, the window's size and the on-screen keyboard, and the pointer. A runtime
// gives its App to these (the engine's, and the object model's boot while it is still here); each
// writes the App's read-only attributes as the page changes, and lives as long as the page.
//
// They write through the App as script would (`app.systemDark = …`): a fact lands like any write,
// and a write from outside a settle schedules one.

import { settle } from "./reactive.js";
import { Focus, reveal } from "./focus.js";

/** The App's facts these feed (its script-facing object). */
export interface EnvApp {
  systemDark: boolean;
  accessibilitySettings: unknown;
  pageVisible: boolean;
  windowActive?: boolean;
  systemLanguages?: readonly string[];
  unsavedChanges: boolean;
  touchFirst: boolean; hasTouch: boolean; hasMouse: boolean;
  edges: string;
  safeTop: number; safeRight: number; safeBottom: number; safeLeft: number;
  hostWidth: number; hostHeight: number; underlapBottom: number; keyboardHeight: number;
  pointerX: number; pointerY: number; pointerDown: boolean; pointerHovering: boolean; pointerOverText: boolean;
  lastPointerType: string;
  fullScreen?: boolean;
  /** The host's line for `fullScreen` (wireFullScreen): asked to enter or leave it. */
  $fullScreenHost?: ((on: boolean) => void) | null;
}
type App = EnvApp;

/** `app.fullScreen`, both ways: the document's full-screen state feeds it, and a write asks for it —
 *  the whole page for a top-level app, its own box for an embedded one. A refused request (no press
 *  behind it, a host that forbids it) sets it back to false. */
export function wireFullScreen(app: App, el: HTMLElement): () => void {
  if (typeof document === "undefined" || typeof el.requestFullscreen !== "function") return () => {};
  const update = (): void => { const on = document.fullscreenElement === el; if (app.fullScreen !== on) app.fullScreen = on; };
  app.$fullScreenHost = (on) => {
    if (on && document.fullscreenElement !== el) el.requestFullscreen().catch(() => { app.fullScreen = false; });
    else if (!on && document.fullscreenElement === el) void document.exitFullscreen().catch(() => {});
  };
  document.addEventListener("fullscreenchange", update);
  return () => { document.removeEventListener("fullscreenchange", update); app.$fullScreenHost = null; };
}

/** Feed `app.systemDark` from the OS color scheme and keep it live as the system theme
 *  flips. Returns an unsubscribe so an embedded app's re-render can drop the listener. */
export function wireColorScheme(app: App): () => void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  app.systemDark = mq.matches;
  const update = () => { app.systemDark = mq.matches; };
  mq.addEventListener("change", update);
  return () => mq.removeEventListener("change", update);
}

/** Feed `app.accessibilitySettings` from the browser's preference queries, live.
 *  Returns an unsubscribe, as wireColorScheme does. */
export function wireAccessibilitySettings(app: App): () => void {
  const q = (s: string) => window.matchMedia(s);
  const motion = q("(prefers-reduced-motion: reduce)"), contrast = q("(prefers-contrast: more)"), clear = q("(prefers-reduced-transparency: reduce)");
  const update = () => {
    const now = { reduceMotion: motion.matches, increaseContrast: contrast.matches, reduceTransparency: clear.matches, textScale: textScale() };
    const was = app.accessibilitySettings as typeof now | undefined;
    if (was && was.reduceMotion === now.reduceMotion && was.increaseContrast === now.increaseContrast
        && was.reduceTransparency === now.reduceTransparency && was.textScale === now.textScale) return;   // unchanged: no writes, no re-layout
    app.accessibilitySettings = Object.freeze(now);
  };
  update();
  for (const m of [motion, contrast, clear]) m.addEventListener("change", update);
  // the text size has no query to listen to: read it again when the page comes back (from the
  // device's settings) and when the window changes size (browser zoom and text settings resize it)
  const onVisible = () => { if (document.visibilityState === "visible") update(); };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("resize", update);
  return () => {
    for (const m of [motion, contrast, clear]) m.removeEventListener("change", update);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("resize", update);
  };
}

/** The person's text size, 1 at the default: on iOS, Dynamic Type through `-apple-system-body`
 *  (17 at the default size); elsewhere the browser's default font size (16 at the default). */
function textScale(): number {
  if (typeof document === "undefined" || document.body === null) return 1;
  try {
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;font:-apple-system-body";
    document.body.appendChild(probe);
    const apple = parseFloat(getComputedStyle(probe).fontSize);
    probe.style.cssText = "position:absolute;visibility:hidden;font-size:medium";
    const medium = parseFloat(getComputedStyle(probe).fontSize);
    probe.remove();
    // (-apple-system-body is a font only on Apple's touch devices, where it follows Dynamic Type)
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
    const k = ios && apple > 0 ? apple / 17 : medium > 0 ? medium / 16 : 1;
    return Number.isFinite(k) && k > 0 ? Math.round(k * 100) / 100 : 1;
  } catch { return 1; }
}

/** Feed `app.systemLanguages` — the person's preferred languages, most preferred first — and keep
 *  it live as they change them. An app reads it to choose its `language` from those it has. */
export function wireLanguages(app: App): () => void {
  if (typeof navigator === "undefined") return () => {};
  const update = (): void => { app.systemLanguages = Object.freeze([...(navigator.languages ?? [navigator.language ?? "en"])]); };
  update();
  window.addEventListener("languagechange", update);
  return () => window.removeEventListener("languagechange", update);
}

/** Feed `app.windowActive` — whether the window has the person's attention (the frontmost, focused
 *  one): what a look that dims its window controls in the background draws from. */
export function wireWindowActive(app: App): () => void {
  if (typeof document === "undefined") return () => {};
  const update = (): void => { app.windowActive = document.hasFocus(); };
  update();
  window.addEventListener("focus", update);
  window.addEventListener("blur", update);
  return () => { window.removeEventListener("focus", update); window.removeEventListener("blur", update); };
}

/** Feed `app.pageVisible` — the Page Visibility fact (schema.ts has the full
 *  contract and its Safari-occlusion caveat). One listener per app, exactly
 *  wireColorScheme's shape; visibility is per-DOCUMENT, so an embedded app
 *  inherits its page's state through the same event. The native host feeds
 *  the same slot from NSWindow's occlusion signal instead — one fact, one
 *  feeder per platform. */
export function wireVisibility(app: App): () => void {
  if (typeof document === "undefined" || document.visibilityState === undefined) return () => {};
  const update = () => { app.pageVisible = document.visibilityState === "visible"; };
  update();
  document.addEventListener("visibilitychange", update);
  return () => document.removeEventListener("visibilitychange", update);
}

/** `app.unsavedChanges`: while it is true, leaving the page asks first — the
 *  browser's own question, whose words a page can't set. Read when the page is
 *  about to go, so nothing is kept in step. An embedded app's work goes with
 *  its page, so it asks the same way. */
export function wireLeaving(app: App): () => void {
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
export function wireSafeArea(app: App, w: Window): void {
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
export function wireInputFacts(app: App): () => void {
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

/** A keyboard that rises covers the field being typed into when the field sits low in a pane the
 *  program shortens by keyboardHeight. Once the layout has taken the new height, the focused view
 *  is scrolled into what is left, as a field focused by Tab is. (Focus a press gave is not revealed
 *  at the press, so this is its only reveal.) */
function keyboardRose(): void {
  settle();
  const f = Focus.getFocus();
  if (f !== null) reveal(f);
}

/** The device chrome an EMBEDDED app's box meets: the window's safe-area insets less the box's
 *  distance from each edge (an island that fills the window under the status bar has the window's
 *  whole top inset; one lower down has none), and how far up the box an on-screen keyboard reaches.
 *  Read from an env() probe, on the window's resize, the visual viewport's resize and scroll (the
 *  keyboard), and the box's own resize. The keyboard rising reveals the focused view, as at top level. */
export function wireBoxInsets(app: App, host: HTMLElement): () => void {
  const w = host.ownerDocument.defaultView;
  if (w === null || typeof w.getComputedStyle !== "function") return () => {};
  const doc = host.ownerDocument;
  const probe = doc.createElement("div");
  probe.style.cssText =
    "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
  doc.body.appendChild(probe);
  const measure = (): void => {
    const s = w.getComputedStyle(probe);
    const r = host.getBoundingClientRect();
    const de = doc.documentElement;
    const winW = de.clientWidth, winH = de.clientHeight;
    app.safeTop = Math.max(0, (parseFloat(s.paddingTop) || 0) - r.top);
    app.safeLeft = Math.max(0, (parseFloat(s.paddingLeft) || 0) - r.left);
    app.safeRight = Math.max(0, (parseFloat(s.paddingRight) || 0) - (winW - r.right));
    app.safeBottom = Math.max(0, (parseFloat(s.paddingBottom) || 0) - (winH - r.bottom));
    const vv = w.visualViewport;
    const was = app.keyboardHeight;
    const kbTop = vv != null && vv.scale <= 1.01 ? vv.offsetTop + vv.height : winH;
    app.keyboardHeight = winH - kbTop > 1 ? Math.round(Math.max(0, r.bottom - kbTop)) : 0;
    if (app.keyboardHeight > was) keyboardRose();
  };
  measure();
  w.setTimeout(measure, 0);
  w.addEventListener("resize", measure);
  const vv = w.visualViewport;
  vv?.addEventListener("resize", measure);
  vv?.addEventListener("scroll", measure);
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(measure); ro.observe(host); }
  return () => {
    w.removeEventListener("resize", measure);
    vv?.removeEventListener("resize", measure);
    vv?.removeEventListener("scroll", measure);
    ro?.disconnect();
    probe.remove();
  };
}

/** The height of the large viewport (`100lvh`), by a probe element. */
function largeViewport(w: Window): number {
  const d = w.document.createElement("div");
  d.style.cssText = "position:fixed;top:0;left:0;width:0;height:100lvh;visibility:hidden;pointer-events:none";
  w.document.body.appendChild(d);
  const h = d.getBoundingClientRect().height;
  d.remove();
  return Math.floor(h);
}

/** The WINDOW's facts for a top-level App: its size (the layout viewport, widened at rest to the
 *  visual one), the browser chrome it underlaps, the on-screen keyboard, and the pointer.
 *  `onFinger`: a touch pressed or lifted (the object model's hover rule hears it). */
export function wireWindow(app: App, w: Window, onFinger?: (phase: "down" | "up", x: number, y: number) => void): () => void {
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
    // A HOME SCREEN APP whose status bar is an overlay (black-translucent, which `edges = cover`
    // asks for) owns the whole screen, but iOS reports its viewport a status bar short: the
    // layout and visual viewports end that far above the foot of the screen while the page is
    // drawn from its top edge, so an app sized to them leaves a band of page color at the
    // bottom. The large viewport (`100lvh`) is the screen. Measured on the iOS 26.5 simulator,
    // iPhone 17 Pro (2026-12-19): innerHeight 812, 100lvh 874, the status bar 62. Only standalone:
    // in a Safari tab the large viewport is the one with the bars retracted, not the window.
    if ((w.navigator as { standalone?: boolean } | undefined)?.standalone === true) app.hostHeight = Math.max(app.hostHeight, largeViewport(w));
    // THE ON-SCREEN KEYBOARD. It shrinks the visual viewport and leaves the
    // layout viewport (and so `hostHeight`) alone, covering the foot of a
    // window-pinned view: a bottom sheet with a field opened behind the
    // keyboard (iPhone, iOS 26, 2026-10-25). What it covers is the layout
    // viewport below the visual one's bottom edge; negative while Safari's
    // bars are retracted (the visual viewport is then the taller), so 0.
    // Under a pinch the visual viewport is not the keyboard's to read: 0.
    const covered = vv != null && vv.scale <= 1.01 ? Math.round(de.clientHeight - vv.offsetTop - vv.height) : 0;
    const was = app.keyboardHeight;
    app.keyboardHeight = covered > 1 ? covered : 0;
    if (app.keyboardHeight > was) keyboardRose();
  };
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
    if (e.pointerType === "touch") onFinger?.("down", e.clientX, e.clientY);
  };
  const up = (e: PointerEvent) => {
    app.pointerDown = false;
    if (e.pointerType === "touch") onFinger?.("up", e.clientX, e.clientY);
  };
  size();
  w.addEventListener("resize", size);
  // Bar-chrome collapse moves the VISUAL viewport without always firing a
  // window resize — hostHeight must track it (the widening above reads it).
  w.visualViewport?.addEventListener("resize", size);
  w.visualViewport?.addEventListener("scroll", size);   // the keyboard pans it: its bottom edge moves
  w.addEventListener("pointermove", move, { passive: true, capture: true });
  w.addEventListener("pointerdown", down, { passive: true, capture: true });
  w.addEventListener("pointerup", up, { passive: true, capture: true });
  w.addEventListener("pointercancel", up, { passive: true, capture: true });
  w.addEventListener("pointerout", out);
  return () => {
    w.removeEventListener("resize", size);
    w.visualViewport?.removeEventListener("resize", size);
    w.visualViewport?.removeEventListener("scroll", size);
    w.removeEventListener("pointermove", move, { capture: true });
    w.removeEventListener("pointerdown", down, { capture: true });
    w.removeEventListener("pointerup", up, { capture: true });
    w.removeEventListener("pointercancel", up, { capture: true });
    w.removeEventListener("pointerout", out);
  };
}
