/** The App's facts these feed (its script-facing object). */
export interface EnvApp {
    systemDark: boolean;
    accessibilitySettings: unknown;
    pageVisible: boolean;
    windowActive?: boolean;
    systemLanguages?: readonly string[];
    unsavedChanges: boolean;
    touchFirst: boolean;
    hasTouch: boolean;
    hasMouse: boolean;
    edges: string;
    safeTop: number;
    safeRight: number;
    safeBottom: number;
    safeLeft: number;
    hostWidth: number;
    hostHeight: number;
    underlapBottom: number;
    keyboardHeight: number;
    pointerX: number;
    pointerY: number;
    pointerDown: boolean;
    pointerHovering: boolean;
    pointerOverText: boolean;
    lastPointerType: string;
    fullScreen?: boolean;
    /** The host's line for `fullScreen` (wireFullScreen): asked to enter or leave it. */
    $fullScreenHost?: ((on: boolean) => void) | null;
}
type App = EnvApp;
/** `app.fullScreen`, both ways: the document's full-screen state feeds it, and a write asks for it —
 *  the whole page for a top-level app, its own box for an embedded one. A refused request (no press
 *  behind it, a host that forbids it) sets it back to false. */
export declare function wireFullScreen(app: App, el: HTMLElement): () => void;
/** Feed `app.systemDark` from the OS color scheme and keep it live as the system theme
 *  flips. Returns an unsubscribe so an embedded app's re-render can drop the listener. */
export declare function wireColorScheme(app: App): () => void;
/** Feed `app.accessibilitySettings` from the browser's preference queries, live.
 *  Returns an unsubscribe, as wireColorScheme does. */
export declare function wireAccessibilitySettings(app: App): () => void;
/** Feed `app.systemLanguages` — the person's preferred languages, most preferred first — and keep
 *  it live as they change them. An app reads it to choose its `language` from those it has. */
export declare function wireLanguages(app: App): () => void;
/** Feed `app.windowActive` — whether the window has the person's attention (the frontmost, focused
 *  one): what a look that dims its window controls in the background draws from. */
export declare function wireWindowActive(app: App): () => void;
/** Feed `app.pageVisible` — the Page Visibility fact (schema.ts has the full
 *  contract and its Safari-occlusion caveat). One listener per app, exactly
 *  wireColorScheme's shape; visibility is per-DOCUMENT, so an embedded app
 *  inherits its page's state through the same event. The native host feeds
 *  the same slot from NSWindow's occlusion signal instead — one fact, one
 *  feeder per platform. */
export declare function wireVisibility(app: App): () => void;
/** `app.unsavedChanges`: while it is true, leaving the page asks first — the
 *  browser's own question, whose words a page can't set. Read when the page is
 *  about to go, so nothing is kept in step. An embedded app's work goes with
 *  its page, so it asks the same way. */
export declare function wireLeaving(app: App): () => void;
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
export declare function wireSafeArea(app: App, w: Window): void;
/** Feed `app.touchFirst` — "is this device built for touch?" — from the device's
 *  primary pointer: true on a phone or tablet (`(pointer: coarse)`), so mouse-only
 *  affordances (a cursor-chasing dot, a hover reveal) switch off. A stable device
 *  fact, kept live if the input changes; distinct from the transient `pointerHovering`.
 *  Returns an unsubscribe so an embedded app's re-render can drop the listener. */
export declare function wireInputFacts(app: App): () => void;
/** The device chrome an EMBEDDED app's box meets: the window's safe-area insets less the box's
 *  distance from each edge (an island that fills the window under the status bar has the window's
 *  whole top inset; one lower down has none), and how far up the box an on-screen keyboard reaches.
 *  Read from an env() probe, on the window's resize, the visual viewport's resize and scroll (the
 *  keyboard), and the box's own resize. The keyboard rising reveals the focused view, as at top level. */
export declare function wireBoxInsets(app: App, host: HTMLElement): () => void;
/** The WINDOW's facts for a top-level App: its size (the layout viewport, widened at rest to the
 *  visual one), the browser chrome it underlaps, the on-screen keyboard, and the pointer.
 *  `onFinger`: a touch pressed or lifted (the object model's hover rule hears it). */
export declare function wireWindow(app: App, w: Window, onFinger?: (phase: "down" | "up", x: number, y: number) => void): () => void;
export {};
