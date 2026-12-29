// Input routing — the substrate-neutral half of R5's event slice. A backend
// supplies only RESOLUTION (a platform pointer event → the view-owned sink under
// its point, with view-local coordinates): the DOM backend resolves through
// native event targets, the Canvas backend through its own hit walk.
// Everything above resolution — the press/release pairing, the click rule,
// delivery order (pointerDown · pointerUp · click) — lives here, once, so the two
// backends cannot drift: a *click* IS "press and release resolved to the same
// view, without the pointer wandering", decided by identical code on both. (The
// platform's own `click` event is deliberately unused: its target is the common
// ancestor of press and release, a DOM-ism the canvas backend could only
// imitate approximately.)
//
// TWO LAYERS, one wire. The RAW layer (pointerDown/pointerMove/pointerUp, and the
// touch family) reports what the pointer physically did, immediately — the
// layer a drag, a slider, or an app running its own gesture physics needs. The
// RESOLVED layer (click, doubleClick, hold) reports what the user MEANT, which the
// router decides by watching the whole gesture. Apps activate on the resolved
// layer and manipulate on the raw one; the guide's input chapter is the long
// version.
//
// The source events are POINTER events (`pointerdown`/`move`/`up`/`cancel`), not
// mouse events: pointer events fire uniformly for touch, pen, and mouse, so one
// path drives desktop and mobile — a tap is a real pointerdown+pointerup (mobile
// browsers only *synthesize* mouse events unreliably, which left taps dropping on
// touch). The sink protocol keeps its mouse-era names (`"pointerDown"`, `"click"`,
// …) so the language's `onPointerDown`/`onClick` handlers are unchanged; only the
// wire is pointer. `pointercancel` (the browser reclaimed the gesture for a
// scroll) ends a capture without a click, and says so: the release carries
// `canceled: true`, so a drag handler can distinguish "dropped here" from
// "interrupted" instead of committing a drop the user never made.
//
// SLOP is why a click means activation rather than "some press and some release
// landed on you". A gesture whose pointer wandered past the threshold is a drag
// or a swipe, whatever it started on, and clicks nothing. The thresholds differ
// by pointer kind for a reason that is not arbitrary: with a mouse, movement
// inside a target is meaningless (the user is still pointing at it — AppKit's
// track-inside rule), while a finger's movement is the entire vocabulary of
// scrolling and swiping (native scroll views cancel a tap the same way). Relying on the
// browser to tell us instead — `pointercancel` — cannot work, because it only
// arrives when the movement matches a direction something can scroll.
//
// Listeners live on `window`, not on the backend's own element, so a press or
// release *outside* the tree still updates the pairing state — a down on the
// background must not leave a stale press for a later release to pair with.
// They self-retire: once `alive` goes false (the root was destroyed), the
// next event removes them — the same guard discipline as onDprChange.
//
// The LZX kernels split this per platform (LzMouseKernel × 4 backends, with
// per-sprite clickable state and a global event broker); read for intent —
// deliver input to the view the user sees under the pointer — and rewritten
// as one shared rule over one resolution seam.

import { fingerPressBegins, fingerPressEnds, takeHoldHandedOn, wasProgramScroll } from "./pointer-dispatch.js";
import type { InputSink } from "./backend.js";
import { dragScrolling } from "./drag-autoscroll.js";
import { noteModifiers } from "./modifiers.js";

// ── The HOLD-GATED drag claim (ruled 2026-07-29) ─────────────────────────────
// A view declaring `onHold` ALONGSIDE its raw drag handlers claims the finger
// AT THE HOLD, not at touchdown — the least-claim rule read precisely: the
// drag needs nothing until the hold fires (a hold requires a stationary
// finger, which never competes with panning). A quick swipe scrolls, exactly
// as the user expects, and reaches the app as `e.canceled`; a finger that
// presses and waits picks the thing up, and every move after the hold is the
// app's. Delivery never changes — pre-hold there is either nothing to deliver
// (the finger is still) or the browser took the gesture (the cancel path).
// This flag is the claim's LIVE half: it goes up when a hold fires on such a
// view with a touch finger down, and the backends' non-passive touchmove
// listeners suppress the browser's pan takeover exactly while it is up (the
// finger was stationary through the hold, so no pan is latched to un-take).
let holdCapture = false;
/** Is a hold-gated drag capture live right now? (Backends consult this in
 *  their non-passive touchmove listeners.) */
export const holdCaptureActive = (): boolean => holdCapture;

// A finger the program's drag has whole — claimed on both axes at touchdown
// (the browser was told at once it may not pan there), or handed to such a
// drag — cannot be scrolling anything for the user; with a hold-gated claim,
// that is true from the hold (holdCapture). Whatever moves a scroller under it
// is the program's: the backend's scroll watcher does not take it for the
// user's scroll, and the takeover detector does not take it for the browser's.
let dragFinger = false;
/** Is a finger held whole by the program's drag right now? */
export const fingerHeldByDrag = (): boolean => dragFinger || holdCapture;

/** Movement past which a gesture is no longer an activation, by pointer kind.
 *  Touch is looser: a fingertip is wide, jitters on contact, and its motion is
 *  how a user scrolls. (The calendar hand-rolled exactly the mouse figure for
 *  its drag threshold before the runtime owned this rule.) */
const SLOP_MOUSE = 4;
export const SLOP_TOUCH = 10;
/** A second click within this window on the same view is a double-click. */
const DBL_MS = 400;
/** A press held this long, in place, is a hold (the tap-hold / click-hold). */
const HOLD_MS = 500;

/** A resolved input point: the sink of the view under it, that view's
 *  identity (`key`, for the click pairing — any stable per-view object),
 *  and the point in the view's local space. */
export interface HitTarget {
  key: object;
  sink: InputSink;
  x: number;
  y: number;
  /** The view's `cursor` attribute, when set — the canvas backend resolves it
   *  on the hover walk (its host is one element; the DOM brushes per-element
   *  style.cursor instead and leaves this unset). */
  cursor?: string;
  /** True when this view declares `onDoubleClick` — the second click of a pair
   *  then reaches it as `doubleClick` alone, not as a second `click` too. The
   *  first click is delivered at once, as the platforms do: the view's single
   *  click is something its double builds on. (Resolution knows this because a
   *  sink's existence and its declared handlers are the same fact — view.ts
   *  inputSink.) */
  wantsDoubleClick?: boolean;
  /** True when this view declares `onHold`. */
  wantsHold?: boolean;
  /** True when this view (or an ancestor) declares the raw touch family — the
   *  gesture belongs to the app, so the router delivers the whole multi-finger
   *  stream and never interprets it. */
  wantsTouch?: boolean;
  /** True when this view declares a drag event — its claim on the
   *  single-finger drag (realized by the backend, not the router). */
  wantsDrag?: boolean;
  /** True when this view declares `onPointerMove` (claims nothing). */
  wantsMove?: boolean;
  /** True when this view takes clicks (onClick, onDoubleClick, onHold, a link). */
  takesClicks?: boolean;
  /** The nearest MOVE RECEIVER over this point — the closest view (self
   *  included) up the hit chain declaring `onPointerMove`: it hears every
   *  move, hovering, and during a press (fixed at the press). */
  move?: { key: object; sink: InputSink };
  /** The scroll axes kept between the pressed view and its drag owner, both
   *  included (drag.md R9): a touch drag does not start at the press on them. */
  kept?: { x: boolean; y: boolean };
  /** The axes along which a finger landing here could move something: a
   *  scroller, from the pressed view up, that no drag owner below it claims the
   *  axis from, or the page itself with room to scroll. Each renderer's walk
   *  answers it (dom-backend, scene-walk); a finger with somewhere to pan is
   *  undecided until it lifts (pointer-dispatch.ts). */
  pans?: { x: boolean; y: boolean };
  /** True when this view declares `onWheel` — its claim on the wheel stream
   *  (delivered by the backend directly; wheels never enter this router). */
  wantsWheel?: boolean;
  /** True when this view declares `onContextMenu` — the platform context
   *  gesture is delivered and the browser's own menu suppressed, exactly
   *  there (D8's ContextMenu brief). */
  wantsContext?: boolean;
  /** The nearest PINCH OWNER over this point — the closest view (self
   *  included) up the hit chain declaring the onPinch family — resolved by
   *  the backend because the claim covers a SUBTREE: two fingers may land on
   *  different interactive children of one pinching view, and the gesture
   *  belongs to the ancestor that declared it. Absent = nothing over this
   *  point pinches. */
  pinch?: { key: object; sink: InputSink };
  /** The nearest HOLD OWNER over this point — the closest view (self
   *  included) up the hit chain declaring `onHold`. Each gesture goes to the
   *  nearest view that wants it, as pinch does: a child that takes the click
   *  does not take the long-press, so a hold anywhere on a message bubble —
   *  its photo, its label — reaches the bubble. Absent = nothing holds here. */
  hold?: { key: object; sink: InputSink };
  /** The nearest CONTEXT-MENU OWNER (onContextMenu), resolved the same way. */
  context?: { key: object; sink: InputSink };
  /** The nearest DRAG OWNER (a drag event), resolved the same way, with the
   *  axis it claims and whether it claims from a hold (it declares onHold too).
   *  A press that stays put is the pressed view's; once it travels it is this
   *  owner's, when the owner is not the pressed view itself (DRAG HANDOFF). */
  drag?: { key: object; sink: InputSink; axis: "both" | "x" | "y"; fromHold: boolean };
}

/** One finger, as the raw touch family reports it. `id` is stable for the
 *  life of that finger's contact, so an engine can track it across events. */
export interface TouchPoint {
  id: number;
  x: number;
  y: number;
}

/** Start routing window pointer input through `resolve`. `alive` gates the
 *  whole route (false = the tree is gone; the listeners remove themselves
 *  on the next event). */
/** The open overlays' say over a press in the top-level program (outside.ts):
 *  true = swallow it. Installed by the runtime. It hears the press where the
 *  browser reports it — the window point, the frame the walk reads, as hover
 *  does — and the root point beside it, for a step into a hosted program. No
 *  scroll offset converts one into the other: the browser's own pair is exact
 *  at the moment of the press, where an offset may lag the page. */
type OutsideHook = (x: number, y: number, rootX: number, rootY: number) => boolean;
let OUTSIDE_PRESS: OutsideHook | null = null;
let OUTSIDE_SCROLL: OutsideHook | null = null;
export function setOutsidePressHook(fn: OutsideHook | null, scroll: OutsideHook | null = null): void {
  OUTSIDE_PRESS = fn;
  OUTSIDE_SCROLL = scroll;
}

/** What a context menu asked for from the keyboard (Shift+F10, the Menu key) is
 *  for: the focused view, or the item it names as the one the keys are on. The
 *  focus service provides it; without one, the keys open nothing of ours. */
let KEY_CONTEXT: (() => { $surface?: unknown } | null) | null = null;
export function provideKeyContextTarget(fn: () => { $surface?: unknown } | null): void { KEY_CONTEXT = fn; }

/** Each routed input's double-click pairing, forgotten on request: a test
 *  harness's scripted click is one click, whatever came before it. Its clock
 *  moves only when the script moves it, so two scripted clicks arrive 0 ms
 *  apart, and paired by time they would read as a double-click. */
const PAIRINGS = new Set<() => void>();
export function freshClick(): void { for (const f of PAIRINGS) f(); }

export function routeInput(
  alive: () => boolean,
  resolve: (e: MouseEvent) => HitTarget | null,
  rootPoint?: (e: MouseEvent) => { x: number; y: number },
  onHover?: (t: HitTarget | null) => void,
  // the top-level program's router — the one that answers the open overlays
  // (an embedded program's own router leaves it to the page's)
  topLevel = true,
): () => void {
  // Every window listener the router keeps, so its program's end removes them
  // at once (the returned stop) — each also retires itself on the first event
  // after its root is gone (`alive`), but a key never pressed again kept the
  // whole discarded program alive through it (soak, 2026-11-01).
  const offs: Array<() => void> = [];
  const onWindow = (type: string, fn: (e: never) => void, opts?: boolean | AddEventListenerOptions): void => {
    const f = fn as unknown as EventListener;
    window.addEventListener(type, f, opts);
    const capture = typeof opts === "boolean" ? opts : opts?.capture === true;
    offs.push(() => window.removeEventListener(type, f, capture));
  };
  // The pressed view captures the pointer: while held, `pointerMove` (and the
  // eventual release) go to IT, not to whatever is under the pointer — the
  // capture a drag needs. (For touch the browser already implicitly captures the
  // pointer to the pressed element; window listeners cover mouse.) Move
  // coordinates are in ROOT space (app-relative), so a handler can hit-test the
  // whole tree; down/up stay view-local.
  let held: HitTarget | null = null;
  // EVERY sink call hands the ROOT point: the view builds its local x/y from
  // it (view.ts pointerPayload), so both frames come from one conversion.
  const rootOf = (e: MouseEvent): { x: number; y: number } => rootPoint !== undefined ? rootPoint(e) : { x: e.clientX, y: e.clientY };
  // …and a pointer event's movement since the press, in root space.
  const moved = (x: number, y: number): { deltaX: number; deltaY: number } => ({ deltaX: x - pressX, deltaY: y - pressY });
  // Where and how the current press began — the origin the slop test measures
  // from, and the pointer kind that picks the threshold.
  let pressX = 0;
  let pressY = 0;
  let pressSlop = SLOP_MOUSE;
  let wandered = false;
  /** Whether this press's drag handoff has been decided (DRAG HANDOFF, below):
   *  it is decided once, the first time the press travels. */
  let dragDecided = false;
  /** A hold fired on an ancestor of the pressed view (HitTarget.hold): the
   *  release is not also that view's click. */
  let heldAbove = false;
  /** The press came from a mouse's secondary button: not a click (the web's
   *  rule — a right-click is the context gesture, and fires no click). */
  let pressAux = false;
  // Double-click pairing (platform-level, both backends): a second click on
  // the SAME view within the interval — and, on touch, within slop of the first
  // tap — also fires doubleClick; the third starts a fresh cycle (the classic
  // desktop rule — triple is double + single, not two doubles).
  let lastClickKey: object | null = null;
  let lastClickAt = 0;
  let lastClickX = 0;
  let lastClickY = 0;
  const forget = (): void => { lastClickKey = null; };
  PAIRINGS.add(forget);
  offs.push(() => PAIRINGS.delete(forget));
  // The hold timer for the current press — armed at down on a view that wants
  // holds, disarmed by movement past slop, by release, or by cancellation.
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  const disarmHold = (): void => {
    if (holdTimer !== null) { clearTimeout(holdTimer); holdTimer = null; }
  };
  // The current press began over selectable/editable content (set at
  // pointerdown): selection suppression stands down for this gesture.
  let pressOnSelectable = false;
  // Hover: the sink the pointer was last OVER, so a move that crosses into a
  // different sink (or off all of them) fires pointerOut on the old + pointerOver on
  // the new — the rollover pair, resolved by the same seam as click.
  let hoveredKey: object | null = null;
  let hoveredSink: InputSink | null = null;
  let hoveredCursor: string | undefined = undefined;
  // Live fingers, by pointerId — the raw touch family's payload. Only
  // maintained while some view under the gesture wants raw touch.
  const fingers = new Map<number, TouchPoint>();
  const touchList = (): TouchPoint[] => [...fingers.values()];
  /** The view hearing the touch family this session — set at the first
   *  touchStart, cleared when the last finger lifts. Deliberately SEPARATE from
   *  `held` (the pointer capture): a multi-finger release arrives as one
   *  pointerup per finger, and only the FIRST still holds the capture — `held`
   *  is nulled by it — so touch bookkeeping keyed on the captor leaked every
   *  simultaneously-released finger. touchList() then carried a phantom, and the
   *  next one-finger tap read as two: every pinch poisoned the next tap until
   *  reload. */
  let touchSink: HitTarget | null = null;
  // The live PINCH (compositing.md §II.2): fingers over pinch-declaring
  // subtrees, tracked by pointerId with the OWNER each landed in. The
  // gesture starts when two fingers share an owner, delivers cumulative
  // scale (distance now / distance at start) and the root-space center, and
  // ends when either finger lifts. Separate from `fingers` (the raw touch
  // family's payload) for the same reason touchSink is separate from held:
  // the two facts have different lifetimes and different owners.
  const pinchPts = new Map<number, { x: number; y: number; owner: { key: object; sink: InputSink } }>();
  let pinchGesture: { owner: { key: object; sink: InputSink }; a: number; b: number; startDist: number; scale: number; startAngle: number; rotation: number } | null = null;
  // A press a pinch has taken: from the pinch's start until every finger has
  // lifted, its fingers' moves are the pinch's — no pointerMove — so a drag
  // handler on the same view never writes what the pinch is writing, and the
  // finger left after the pinch does not jump the drag from where it began
  let pinchedPress = false;
  const endPinch = (): void => {
    const g = pinchGesture;
    if (g === null) return;
    pinchGesture = null;
    const fa = pinchPts.get(g.a);
    const fb = pinchPts.get(g.b);
    const cx = fa !== undefined && fb !== undefined ? (fa.x + fb.x) / 2 : (fa ?? fb)?.x ?? 0;
    const cy = fa !== undefined && fb !== undefined ? (fa.y + fb.y) / 2 : (fa ?? fb)?.y ?? 0;
    g.owner.sink("pinchEnd", cx, cy, { scale: g.scale, rotation: g.rotation, center: { x: cx, y: cy } });
  };
  // The live press's identity beyond `held`: its pointerId, whether it is a
  // finger (pen included — both pan), the DOM element it landed on, and its
  // last root-space point. These exist for the scroll-takeover detector below:
  // iOS Safari (measured 2026-08-06, iOS 18.2 sim) takes an interior pane's
  // pan mid-gesture with NO pointercancel and NO touchcancel — the pan just
  // starts, and the finger later lifts with a CLEAN pointerup. Chrome says
  // pointercancel, and the `e.canceled` contract rode on it; on iOS the
  // takeover fact must be read from the scroll itself.
  let pressId: number | null = null;
  // Contacts that landed while another press was held (a second finger): each
  // keeps its own raw stream to the view it landed on, and none of them is a
  // press — it clicks nothing, holds nothing, and never takes the held press
  // (docs/system-design/drag.md R6). A pinch is still recognized from them.
  const others = new Map<number, HitTarget>();
  /** The pointers down now that are fingers (the press's, or another contact's): only a finger's
   *  missing end is assumed when a new primary finger lands. */
  const touches = new Set<number>();
  let pressFinger = false;
  let pressEl: Element | null = null;
  // the last finger lift: where, when, and on what it pressed (trailing, below)
  let lastTap: { x: number; y: number; at: number; el: Element | null } | null = null;
  let lastX = 0;
  let lastY = 0;
  // A pointerId whose release was already synthesized (scroll takeover): the
  // browser's trailing clean pointerup must not deliver a second release.
  let swallowUp: number | null = null;
  const clearHover = (): void => {
    if (hoveredSink !== null) hoveredSink("pointerOut", 0, 0);
    hoveredKey = null;
    hoveredSink = null;
  };
  // ── THE DRAG (docs/system-design/drag.md) ───────────────────────────────
  // A press is a click or a drag, never both, and nothing is reported as a drag
  // until it is one. The pressed view keeps the raw press and release; the drag
  // owner — the pressed view if it declares a drag event, else its nearest
  // ancestor that does — hears onDragStart, onDrag and onDragEnd. A drag starts
  // AT THE PRESS when the pressed view takes no clicks (subject, for a finger,
  // to the owner's axis, its hold and the scrollers between: R3, R9); otherwise
  // once the press wanders past the threshold — and then the press is no click.
  // Raw moves go to the nearest view declaring onPointerMove, fixed at the press.
  let dragOwner: NonNullable<HitTarget["drag"]> | null = null;
  let dragging = false;          // onDragStart delivered
  let dragDone = false;          // ended early (Escape, focus loss, a pinch): no second onDragEnd
  let dragAborted = false;       // …and taken back (Escape, focus loss)
  let pressEnded = false;        // the pressed view's press already ended (a canceled up)
  let moveTo: { key: object; sink: InputSink } | null = null;   // R7's receiver for this press
  let holdReady = false;         // a hold-gated owner's hold fired (touch): the next move drags
  let kept = { x: false, y: false };
  const startDrag = (x: number, y: number): void => {
    if (dragOwner === null || dragging || dragDone) return;
    const h = held;
    // the owner is an ancestor: the pressed view's press ends here (R2)
    if (h !== null && dragOwner.key !== h.key && !pressEnded) {
      h.sink("pointerUp", x, y, { canceled: true, ...moved(x, y) });
      pressEnded = true;
    }
    dragging = true;
    dragDecided = true;
    holdReady = false;
    disarmHold();
    // from here the finger is the drag's whole: the backends refuse the
    // platform's pan, and a scroll under it is the program's (R3)
    if (pressFinger) dragFinger = true;
    dragOwner.sink("dragStart", pressX, pressY, moved(x, y));
  };
  const endDrag = (x: number, y: number, canceled: boolean): void => {
    if (dragOwner === null || !dragging || dragDone) return;
    dragDone = true;
    if (canceled) dragAborted = true;
    dragOwner.sink("dragEnd", x, y, { canceled, ...moved(x, y) });
  };
  const resetDrag = (): void => {
    dragOwner = null; dragging = false; dragDone = false; dragAborted = false;
    pressEnded = false; moveTo = null; holdReady = false; kept = { x: false, y: false };
  };
  /** A move of the held press, at root (x, y): does the drag start here? */
  const considerDrag = (x: number, y: number): void => {
    if (dragOwner === null || dragging || dragDone || pressAux || pinchedPress) return;
    if (holdReady) { startDrag(x, y); return; }            // after a hold, the first move
    if (dragDecided || !wandered) return;
    dragDecided = true;
    if (!pressFinger) {
      // mouse rules: a press on selectable or editable text selects (R2)
      if (pressOnSelectable) return;
      startDrag(x, y);
      return;
    }
    // touch and pen: a hold-gated owner moved before its hold is the platform's
    // scroll; an axis — the owner's claim less the scrollers' axes — is judged
    // once, here, by the dominant axis of the travel (R3's one test)
    if (dragOwner.fromHold) return;
    const ax = (dragOwner.axis === "both" || dragOwner.axis === "x") && !kept.x;
    const ay = (dragOwner.axis === "both" || dragOwner.axis === "y") && !kept.y;
    const across = Math.abs(x - pressX) >= Math.abs(y - pressY);
    if ((across && ax) || (!across && ay)) startDrag(x, y);
  };
  const listen = (
    type: "pointerdown" | "pointerup" | "pointermove" | "pointercancel",
    handle: (e: PointerEvent) => void,
  ): void => {
    const listener = (e: Event): void => {
      if (!alive()) {
        window.removeEventListener(type, listener);
        return;
      }
      noteModifiers(e as PointerEvent);
      handle(e as PointerEvent);
    };
    onWindow(type, listener);
  };
  // The platform's CONTEXT gesture (right-click / two-finger tap): resolved
  // through the same seam as every press; delivered — and the browser's own
  // menu suppressed — exactly where an onContextMenu handler is declared.
  // Touch context rides onHold instead (the hold gate), so nothing here
  // touches the touch stream.
  {
    const deliverAt = (e: Event, at: MouseEvent): boolean => {
      const t = resolve(at);
      const owner = t === null ? undefined : t.context ?? (t.wantsContext === true ? t : undefined);
      if (owner === undefined) return false;
      e.preventDefault();
      const cp = rootOf(at);
      owner.sink("contextMenu", cp.x, cp.y);
      return true;
    };
    // the context menu asked for from the keyboard (Shift+F10, the Menu key) opens
    // where the keys are — the focused view, or the item it names — as a press
    // there would: the nearest owner of that point takes it. The browser may send
    // its own contextmenu for the same key after; that one is not delivered twice.
    let keyTook = -1;
    const keyListener = (e: KeyboardEvent): void => {
      if (!alive()) { window.removeEventListener("keydown", keyListener, true); return; }
      if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
      const el = (KEY_CONTEXT?.()?.$surface as { element?: Element } | null | undefined)?.element;
      if (el === undefined) return;
      // the point a press would land on: inside the target, near its start — and
      // the event a press there makes, so it takes the right-click's own route
      const r = el.getBoundingClientRect();
      const x = r.left + Math.min(r.width / 2, 24), y = r.top + r.height / 2;
      const under = el.ownerDocument.elementFromPoint(x, y) ?? el;
      const ctx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 });
      under.dispatchEvent(ctx);
      if (ctx.defaultPrevented) { e.preventDefault(); keyTook = performance.now(); }
    };
    onWindow("keydown", keyListener, true);
    const ctxListener = (e: Event): void => {
      if (!alive()) { window.removeEventListener("contextmenu", ctxListener); return; }
      // the browser's own menu for a key already answered
      if (e.isTrusted && performance.now() - keyTook < 500) { keyTook = -1; e.preventDefault(); return; }
      deliverAt(e, e as MouseEvent);
    };
    onWindow("contextmenu", ctxListener);
  }
  // a scroll aimed past an open overlay: `scrollBelow = block` swallows it
  // (wheel and touch alike); listened in the capture phase, ahead of every
  // scroller, and not passive, so the browser's own scroll can be refused
  if (topLevel && typeof window !== "undefined") {
    const refuse = (e: Event, x: number, y: number): void => {
      if (OUTSIDE_SCROLL === null) return;
      const p = rootPoint !== undefined ? rootPoint({ clientX: x, clientY: y } as MouseEvent) : { x, y };
      if (OUTSIDE_SCROLL(x, y, p.x, p.y)) { e.preventDefault(); e.stopPropagation(); }   // the canvas scrolls in its own handler
    };
    const onWheel = (e: Event): void => {
      if (!alive()) { window.removeEventListener("wheel", onWheel, true); return; }
      const w = e as WheelEvent;
      noteModifiers(w);
      refuse(e, w.clientX, w.clientY);
    };
    const onTouchMove = (e: Event): void => {
      if (!alive()) { window.removeEventListener("touchmove", onTouchMove, true); return; }
      // a live pinch is the declaring view's whole two-finger gesture: its
      // touch-action already retires the browser's zoom, and this refuses the
      // two-finger pan that would otherwise move the page under the pinch
      if (pinchGesture !== null && e.cancelable) { e.preventDefault(); return; }
      const t = (e as TouchEvent).touches[0];
      if (t !== undefined) refuse(e, t.clientX, t.clientY);
    };
    onWindow("wheel", onWheel, { capture: true, passive: false });
    onWindow("touchmove", onTouchMove, { capture: true, passive: false });
    // A TAP'S TRAILING MOUSE EVENTS. After a finger lifts, the browser sends the
    // mouse events a tap stands for (mousedown, mouseup, click) at the same
    // point. When the tap changed what is there — Continue opens the next
    // screen — they land on the new view: a text field there takes the focus
    // and a phone raises its keyboard, though no one touched it. They are this
    // gesture's, and the gesture is over, so each one that lands on something
    // other than what the finger pressed is swallowed. (A touch press cannot be
    // canceled up front: that stops the page panning — see pointerdown.)
    const trailing = (e: Event): void => {
      if (!alive()) { for (const k of ["mousedown", "mouseup", "click"]) window.removeEventListener(k, trailing, true); return; }
      const tap = lastTap;
      if (tap === null || !e.isTrusted) return;
      const m = e as MouseEvent;
      if (performance.now() - tap.at > 800 || Math.hypot(m.clientX - tap.x, m.clientY - tap.y) > 24) { lastTap = null; return; }
      const el = e.target instanceof Node ? e.target : null;
      const same = el !== null && tap.el !== null && (tap.el === el || tap.el.contains(el) || el.contains(tap.el));
      if (same) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "click") lastTap = null;
    };
    for (const k of ["mousedown", "mouseup", "click"]) onWindow(k, trailing, true);
  }
  // A finger leaving the pinch recognizer: it ends a pinch it was part of.
  const forgetPinchFinger = (id: number): void => {
    if (pinchGesture !== null && (id === pinchGesture.a || id === pinchGesture.b)) endPinch();
    pinchPts.delete(id);
    if (pinchPts.size === 0) pinchedPress = false;
  };
  // The pinch recognizer, for a primary press and a second contact alike.
  const pinchDown = (e: PointerEvent, t: HitTarget, p0: { x: number; y: number }): void => {
    // The pinch recognizer (compositing.md §II.2): a touch finger landing
    // under a pinch owner is tracked; the SECOND finger sharing that owner
    // starts the gesture. Cumulative scale anchors on the starting spread.
    if (t.pinch !== undefined && e.pointerType === "touch") {
      pinchPts.set(e.pointerId, { x: p0.x, y: p0.y, owner: t.pinch });
      if (pinchGesture === null && pinchPts.size >= 2) {
        const pair = [...pinchPts.entries()].slice(-2);
        const [[ida, fa], [idb, fb]] = pair;
        if (fa.owner.key === fb.owner.key) {
          const d = Math.hypot(fb.x - fa.x, fb.y - fa.y);
          if (d > 0) {
            // a pinch ends a drag under way, not canceled, before it starts (R6)
            if (dragging && !dragDone && dragOwner !== null) {
              dragDone = true;
              dragOwner.sink("dragEnd", lastX, lastY, { canceled: false, ...moved(lastX, lastY) });
            }
            pinchGesture = { owner: fa.owner, a: ida, b: idb, startDist: d, scale: 1, startAngle: Math.atan2(fb.y - fa.y, fb.x - fa.x), rotation: 0 };
            const cx = (fa.x + fb.x) / 2;
            const cy = (fa.y + fb.y) / 2;
            fa.owner.sink("pinchStart", cx, cy, { scale: 1, rotation: 0, center: { x: cx, y: cy } });
            // two fingers in one gesture: this press is no longer a
            // candidate click/hold, and the pointer capture must not drag
            disarmHold();
            wandered = true;
            fingerPressEnds(false);
            pinchedPress = true;
          }
        }
      }
    }
  };
  listen("pointerdown", (e) => {
    // A primary touch is the only FINGER on the screen (Pointer Events; a pen
    // or a mouse button may be down beside it — each kind has its own primary):
    // a finger's press still held, or another finger still counted, is one whose
    // end the browser never sent. iOS Safari takes some touches with no pointercancel and no
    // pointerup at all (its back swipe from the screen's edge, a touch that stops
    // a coasting scroll), and left held, that press made every later touch a
    // second finger, which clicks nothing. End each as the browser should have:
    // canceled.
    if (e.pointerType === "touch" && e.isPrimary) {
      const stale = (id: number): PointerEvent => ({ pointerId: id, pointerType: "touch", isPrimary: false, clientX: e.clientX, clientY: e.clientY,
        timeStamp: e.timeStamp, target: e.target, preventDefault() {}, stopPropagation() {} }) as unknown as PointerEvent;
      for (const id of [...others.keys()]) if (id !== e.pointerId && touches.has(id)) onCancel(stale(id));
      if (held !== null && pressId !== null && pressId !== e.pointerId && touches.has(pressId)) onCancel(stale(pressId));
    }
    // a finger's press is undecided until it lifts: focus it asks for waits for
    // the tap (pointer-dispatch.ts). A second contact is no new press.
    const second = held !== null && pressId !== null && e.pointerId !== pressId;
    const landed = !second && e.pointerType === "touch" ? resolve(e) : undefined;
    if (!second) {
      if (e.pointerType === "touch") fingerPressBegins(landed != null && landed.wantsTouch !== true && (landed.pans?.x === true || landed.pans?.y === true));
      else fingerPressEnds(false);
    }
    // a press aimed past an open overlay: its policy first (planes.md §8.1)
    if (topLevel && OUTSIDE_PRESS !== null) {
      const op = rootPoint !== undefined ? rootPoint(e) : { x: e.clientX, y: e.clientY };
      if (OUTSIDE_PRESS(e.clientX, e.clientY, op.x, op.y)) {
        held = null;
        swallowUp = e.pointerId;
        e.preventDefault();
        // the native click that would follow (a link beneath) is not this gesture's
        const stop = (ev: Event): void => { ev.preventDefault(); ev.stopPropagation(); window.removeEventListener("click", stop, true); };
        window.addEventListener("click", stop, true);
        setTimeout(() => window.removeEventListener("click", stop, true), 1000);
        return;
      }
    }
    // A contact landing while another press is held is not a press (R6): it
    // keeps its own raw stream and may make a pinch, and the held press goes on.
    if (held !== null && pressId !== null && e.pointerId !== pressId) {
      const o = resolve(e);
      if (o === null) return;
      others.set(e.pointerId, o);
      if (e.pointerType === "touch") touches.add(e.pointerId); else touches.delete(e.pointerId);   // (an id a lost finger had, a pen's now)
      const q = rootPoint !== undefined ? rootPoint(e) : { x: e.clientX, y: e.clientY };
      if (o.wantsTouch === true) {
        fingers.set(e.pointerId, { id: e.pointerId, x: q.x, y: q.y });
        touchSink ??= o;
        touchSink.sink("touchStart", q.x, q.y, { touches: touchList(), changed: [{ id: e.pointerId, x: q.x, y: q.y }] });
      }
      o.sink("pointerDown", q.x, q.y, { deltaX: 0, deltaY: 0 });
      pinchDown(e, o, q);
      return;
    }
    const t = landed !== undefined ? landed : resolve(e);
    held = t;
    wandered = false;
    dragDecided = false;
    pressAux = e.pointerType === "mouse" && typeof e.button === "number" && e.button !== 0;
    pressSlop = e.pointerType === "touch" ? SLOP_TOUCH : SLOP_MOUSE;
    const p0 = rootPoint !== undefined ? rootPoint(e) : { x: e.clientX, y: e.clientY };
    pressX = p0.x;
    pressY = p0.y;
    pressId = e.pointerId;
    if (e.pointerType === "touch") touches.add(e.pointerId); else touches.delete(e.pointerId);
    pressFinger = e.pointerType !== "mouse";
    dragFinger = false;
    resetDrag();
    pressEl = typeof Element !== "undefined" && e.target instanceof Element ? e.target : null;
    lastX = p0.x;
    lastY = p0.y;
    swallowUp = null;
    if (t !== null) {
      // The browser ANCHORS its native text selection at mousedown; flipping
      // user-select off on the first captured move (below) is too late in
      // Safari, which keeps painting the already-anchored selection through a
      // window drag — selecting text in whatever selectable region sits under
      // the drag path. A press that lands on a sink over NON-selectable,
      // non-editable content cancels the default here, so no anchor is ever
      // planted. Selectable regions (user-select: text) and native editables
      // keep their defaults — click-to-select and click-to-focus still work.
      // MOUSE/PEN ONLY: a touch press must never be canceled here — Chrome
      // cancels the whole touch sequence's defaults on a canceled pointerdown
      // (a swipe starting on any interactive view could then never pan the
      // page, and touchmove stops dispatching entirely), while Safari ignores
      // it — so touch gesture ownership stays where the model puts it: the
      // claims (touch-action), never a blanket cancel. Selection anchoring is
      // a mouse-drag fact anyway; touch selection rides long-press, untouched.
      const el = typeof Element !== "undefined" && e.target instanceof Element ? e.target : null;
      const editable =
        typeof HTMLElement !== "undefined" &&
        el instanceof HTMLElement &&
        (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");
      // Selectable content carries the realization's stamp (dom-backend:
      // `data-declare-selectable` on exactly the leaves whose effective
      // `selectable` is true) — the press landed on selectable text iff the
      // target sits under one. (AMENDED 2026-08-06, selection edges: stamped
      // leaves now ALSO wear explicit `user-select: text` over the page's
      // inherited <html> `none` baseline; the stamp stays the fact this
      // check reads.) The computed check that remains is the veto: a drag
      // view's element-level `none` (setInput) inherits over stamped content
      // beneath it, and the claim wins there by design.
      const cs = el !== null && typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
      const selectable =
        el !== null &&
        typeof el.closest === "function" &&
        (el.closest("[data-declare-selectable],.ns") as HTMLElement | null)?.dataset.declareSelectable !== undefined &&
        (cs === null || (cs.userSelect ?? (cs as CSSStyleDeclaration & { webkitUserSelect?: string }).webkitUserSelect) !== "none");
      if (el !== null && !editable && !selectable && e.pointerType !== "touch") e.preventDefault();
      // A press that BEGINS on selectable/editable content is (potentially) a
      // text-selection gesture: the captured-move suppression below must stand
      // down for this gesture, or dragging across a Markdown body clears the
      // selection the browser is painting (an enclosing sink — a window's
      // activate-on-press — still captures, so events flow as ever).
      pressOnSelectable = editable || selectable;
      if (t.wantsTouch === true) {
        fingers.set(e.pointerId, { id: e.pointerId, x: p0.x, y: p0.y });
        touchSink = t;
        t.sink("touchStart", p0.x, p0.y, { touches: touchList(), changed: [{ id: e.pointerId, x: p0.x, y: p0.y }] });
      }
      // the finger's own press first; a second finger recognized as a pinch
      // then starts it, so onPinchStart has the last word over what the press began
      t.sink("pointerDown", p0.x, p0.y, { deltaX: 0, deltaY: 0 });
      pinchDown(e, t, p0);
      // the drag this press may become (R2, R3, R9)
      dragOwner = t.drag ?? null;
      moveTo = t.move ?? null;
      kept = t.kept ?? { x: false, y: false };
      if (dragOwner !== null && !pressAux && t.takesClicks !== true && !(pressOnSelectable && !pressFinger)) {
        if (!pressFinger) startDrag(p0.x, p0.y);
        else if (dragOwner.axis === "both" && !dragOwner.fromHold && !kept.x && !kept.y) startDrag(p0.x, p0.y);
      }
      heldAbove = false;
      const holder = t.hold ?? (t.wantsHold === true ? t : undefined);
      if (holder !== undefined) {
        const target = t;
        const touch = e.pointerType === "touch";
        holdTimer = setTimeout(() => {
          holdTimer = null;
          // Still the same press, still in place — the hold is real. It does
          // NOT consume the gesture: the raw stream continues and the eventual
          // click still fires unless the pointer wanders, so an app can start a
          // pick-up-drag from the hold, open a menu, or ignore it.
          if (held === target && !wandered) {
            // The HOLD-GATED claim engages here (see holdCaptureActive): on a
            // view that also drags, a held touch finger now belongs to the
            // app — the backends keep the browser's pan out from this moment.
            // the long-press was the gesture, so the release does not also click
            // what it began on (the view held, or the child under an ancestor
            // that took the hold), unless the hold handler handed it on
            takeHoldHandedOn();
            holder.sink("hold", lastX, lastY, moved(lastX, lastY));
            heldAbove = !takeHoldHandedOn();
            // a hold-gated drag (touch): the finger is the owner's from here — no
            // scroll can take it — and the drag starts at the next move (R3); a
            // child's press ends now
            const own = dragOwner;
            if (touch && own !== null && own.fromHold && own.key === holder.key && !dragging) {
              holdCapture = true;
              holdReady = true;
              if (own.key !== target.key && !pressEnded) {
                target.sink("pointerUp", lastX, lastY, { canceled: true, ...moved(lastX, lastY) });
                pressEnded = true;
              }
            }
          }
        }, HOLD_MS);
      }
    }
  });
  // While a press is CAPTURED and moving (a drag), suppress the browser's
  // text selection — a window drag crossing a selectable region (a Markdown
  // viewer) otherwise starts painting a selection mid-drag. Restored on
  // release/cancel; a plain click never trips it.
  let selectionSuppressed = false;
  const suppressSelection = (on: boolean): void => {
    if (typeof document === "undefined" || on === selectionSuppressed) return;
    selectionSuppressed = on;
    document.body.style.userSelect = on ? "none" : "";
    (document.body.style as CSSStyleDeclaration & { webkitUserSelect: string }).webkitUserSelect = on ? "none" : "";
    if (on) document.getSelection()?.removeAllRanges();
  };
  listen("pointermove", (e) => {
    // Hover tracking runs on every move (not just while dragging): resolve the
    // sink under the pointer and, when it changes, fire the out/over pair.
    const t = resolve(e);
    const key = t !== null ? t.key : null;
    // The cursor can change WITHOUT the target changing (deepest-wins: eight
    // sinkless resize zones over one halo sink — sliding along the band keeps
    // the same target while the zone cursor flips), so the brush re-fires on
    // either difference. The out/over pair stays keyed to the TARGET alone.
    const cur = t !== null ? t.cursor : undefined;
    if (onHover !== undefined && (key !== hoveredKey || cur !== hoveredCursor)) {
      onHover(t);
      hoveredCursor = cur;
    }
    if (key !== hoveredKey) {
      if (hoveredSink !== null) hoveredSink("pointerOut", 0, 0);
      hoveredKey = key;
      hoveredSink = t !== null ? t.sink : null;
      if (t !== null) { const op = rootOf(e); t.sink("pointerOver", op.x, op.y); }
    }
    // Pinch moves ride EVERY tracked finger, captured or not — the second
    // finger never holds the capture (`held` is the first press's), so this
    // runs before the capture gate below.
    if (rootPoint !== undefined && pinchPts.has(e.pointerId)) {
      const pp = rootPoint(e);
      const rec = pinchPts.get(e.pointerId)!;
      rec.x = pp.x;
      rec.y = pp.y;
      const g = pinchGesture;
      if (g !== null && (e.pointerId === g.a || e.pointerId === g.b)) {
        const fa = pinchPts.get(g.a);
        const fb = pinchPts.get(g.b);
        if (fa !== undefined && fb !== undefined) {
          const d = Math.hypot(fb.x - fa.x, fb.y - fa.y);
          if (d > 0) g.scale = d / g.startDist;
          // the turn of the line between the fingers since the start, in degrees,
          // clockwise, unwound past a half turn
          let turn = (Math.atan2(fb.y - fa.y, fb.x - fa.x) - g.startAngle) * 180 / Math.PI;
          while (turn > 180) turn -= 360;
          while (turn < -180) turn += 360;
          g.rotation = turn;
          const cx = (fa.x + fb.x) / 2;
          const cy = (fa.y + fb.y) / 2;
          g.owner.sink("pinch", cx, cy, { scale: g.scale, rotation: g.rotation, center: { x: cx, y: cy } });
        }
      }
    }
    if (rootPoint === undefined) return;
    {
      const o = others.get(e.pointerId);
      if (o !== undefined) {
        const q = rootPoint(e);
        if (fingers.has(e.pointerId) && touchSink !== null) {
          fingers.set(e.pointerId, { id: e.pointerId, x: q.x, y: q.y });
          touchSink.sink("touchMove", q.x, q.y, { touches: touchList(), changed: [{ id: e.pointerId, x: q.x, y: q.y }] });
        }
        // no raw moves while a pinch is under way (R7), as for the held press
        if (!pinchedPress) o.sink("pointerMove", q.x, q.y, { deltaX: 0, deltaY: 0 });
        return;
      }
    }
    if (held === null) {
      // hovering: every move goes to the nearest onPointerMove up the chain (R7)
      if (t?.move !== undefined) { const q = rootPoint(e); t.move.sink("pointerMove", q.x, q.y, { deltaX: 0, deltaY: 0, down: false }); }
      return;
    }
    if (pressId !== null && e.pointerId !== pressId) return;
    const p = rootPoint(e);
    lastX = p.x;
    lastY = p.y;
    // The slop test: once the pointer has wandered past the threshold this
    // gesture can no longer activate anything, and any pending hold is off.
    if (!wandered) {
      const dx = p.x - pressX;
      const dy = p.y - pressY;
      if (dx * dx + dy * dy > pressSlop * pressSlop) {
        wandered = true;
        disarmHold();
        fingerPressEnds(false);   // a finger that moves is scrolling or dragging, not tapping
      }
    }
    considerDrag(p.x, p.y);
    if (!pressOnSelectable) suppressSelection(true);
    if (held.wantsTouch === true && fingers.has(e.pointerId)) {
      fingers.set(e.pointerId, { id: e.pointerId, x: p.x, y: p.y });
      held.sink("touchMove", p.x, p.y, { touches: touchList(), changed: [{ id: e.pointerId, x: p.x, y: p.y }] });
    }
    if (!pinchedPress && moveTo !== null) moveTo.sink("pointerMove", p.x, p.y, { ...moved(p.x, p.y), down: true });
    if (dragging && !dragDone && !pinchedPress && dragOwner !== null) dragOwner.sink("drag", p.x, p.y, moved(p.x, p.y));
  });
  // A second contact's lift or cancel: its own stream ends; the held press goes on.
  const otherEnds = (e: PointerEvent, canceled: boolean): boolean => {
    const o = others.get(e.pointerId);
    if (o === undefined) return false;
    others.delete(e.pointerId);
    if (pinchGesture !== null && (e.pointerId === pinchGesture.a || e.pointerId === pinchGesture.b)) endPinch();
    pinchPts.delete(e.pointerId);
    if (pinchPts.size === 0) pinchedPress = false;
    const q = rootOf(e);
    const gone = fingers.get(e.pointerId);
    if (gone !== undefined) {
      fingers.delete(e.pointerId);
      if (touchSink !== null) touchSink.sink(canceled ? "touchCancel" : "touchEnd", q.x, q.y, { touches: touchList(), changed: [gone] });
      if (fingers.size === 0) touchSink = null;
    }
    o.sink("pointerUp", q.x, q.y, { canceled, deltaX: 0, deltaY: 0 });
    return true;
  };
  listen("pointerup", (e) => {
    touches.delete(e.pointerId);
    if (otherEnds(e, false)) return;
    // the finger lifted where it landed: a tap, and the focus it asked for lands
    // now, ahead of its click; a press an overlay swallowed asked for nothing
    if (e.pointerType === "touch") fingerPressEnds(!wandered && swallowUp !== e.pointerId);
    // a finger's lift: the browser's trailing mouse events for it follow (see trailing)
    if (e.pointerType === "touch") lastTap = { x: e.clientX, y: e.clientY, at: performance.now(), el: pressEl };
    // A release the scroll-takeover detector already synthesized: the gesture
    // was resolved as canceled when the browser took it; this clean up is the
    // browser closing its books, not a second release for the app.
    if (swallowUp !== null && e.pointerId === swallowUp) {
      swallowUp = null;
      // its press was already resolved, but the finger is gone from the pinch
      // recognizer too: left there, the next finger would pinch against it
      // (iOS: every swipe a pane scrolled, on a pane that pinches)
      forgetPinchFinger(e.pointerId);
      return;
    }
    suppressSelection(false);
    disarmHold();
    holdCapture = false; // a hold-gated drag ends with its finger
    dragFinger = false;
    // a pinch ends when EITHER of its fingers lifts (the gesture is the pair)
    if (pinchGesture !== null && (e.pointerId === pinchGesture.a || e.pointerId === pinchGesture.b)) endPinch();
    pinchPts.delete(e.pointerId);
    if (pinchPts.size === 0) pinchedPress = false;
    const t = resolve(e);
    const captor = held;
    held = null;
    // EVERY finger strikes off, captured or not (see touchSink above) — and the
    // session owner hears its touchEnd even when the capture already ended.
    const gone = fingers.get(e.pointerId);
    if (gone !== undefined) {
      fingers.delete(e.pointerId);
      if (touchSink !== null) {
        const tp = rootPoint !== undefined ? rootPoint(e) : { x: gone.x, y: gone.y };
        touchSink.sink("touchEnd", tp.x, tp.y, { touches: touchList(), changed: [gone] });
      }
      if (fingers.size === 0) touchSink = null;
    }
    if (captor !== null) {
      // The presser captured the pointer, so the release goes to IT (root-space
      // coords) — unless its press already ended (a drag took it); then the
      // drag's end, and a click only for a press that never became a drag.
      const p = rootOf(e);
      const wasDrag = dragging;
      if (!pressEnded) captor.sink("pointerUp", p.x, p.y, { canceled: dragAborted, ...moved(p.x, p.y) });
      endDrag(p.x, p.y, false);
      const clickable = !wasDrag && !pressEnded;
      resetDrag();
      if (!clickable) { if (e.pointerType === "touch") clearHover(); return; }
      // Click rule: press and release resolved to the same view, and the
      // pointer never wandered past slop (a moved finger was swiping, whatever
      // it started on). An excursion that returns still counts as wandering —
      // the gesture declared itself a drag when it left.
      // A pointer that stayed where it pressed meant what it pressed, even when
      // a layout change during the press moved that view out from under it (a
      // field losing focus at the press reflows the bar the button sits in): the
      // click is carried to it, and the view takes it only while it is still
      // shown (view.ts inputSink).
      const same = t !== null && t.key === captor.key;
      if ((same || captor.wantsDoubleClick !== true) && !wandered && !heldAbove && !pressAux) {
        const carried = same ? {} : { carried: true };
        const now = Date.now();
        // The pair must also land in about the same PLACE — a view can be
        // large, and two taps at opposite corners are not a double-tap.
        const dx = p.x - lastClickX;
        const dy = p.y - lastClickY;
        const near = dx * dx + dy * dy <= (pressSlop * 3) * (pressSlop * 3);
        const isSecond = lastClickKey === captor.key && now - lastClickAt < DBL_MS && near;
        if (isSecond) {
          // The second tap of a pair. A view that answers double-clicks hears
          // the pair as `doubleClick` alone — the double is what the second click
          // meant — and any other view hears a second click too, then the pair.
          if (captor.wantsDoubleClick !== true) captor.sink("click", p.x, p.y, { ...moved(p.x, p.y), ...carried });
          captor.sink("doubleClick", p.x, p.y, moved(p.x, p.y));
          lastClickKey = null;
        } else {
          // The first click is delivered at once, as the platforms do: a view
          // that also answers double-clicks makes its single click something the
          // double builds on (select, then open), so nothing waits out the window.
          lastClickKey = captor.key;
          lastClickAt = now;
          lastClickX = p.x;
          lastClickY = p.y;
          captor.sink("click", p.x, p.y, { ...moved(p.x, p.y), ...carried });
        }
      }
    } else if (t !== null) {
      const up = rootOf(e);
      t.sink("pointerUp", up.x, up.y, { canceled: false, ...moved(up.x, up.y) });
    }
    // A touch pointer ceases to exist on release; drop the hover it carried so a
    // just-tapped view doesn't stay stuck in its rollover (hover) state.
    if (e.pointerType === "touch") clearHover();
  });
  const onCancel = (e: PointerEvent): void => {
    touches.delete(e.pointerId);
    if (otherEnds(e, true)) return;
    fingerPressEnds(false);   // the browser took the gesture (a scroll): no tap
    if (swallowUp !== null && e.pointerId === swallowUp) {
      swallowUp = null;
      // its press was already resolved, but the finger is gone from the pinch
      // recognizer too: left there, the next finger would pinch against it
      // (iOS: every swipe a pane scrolled, on a pane that pinches)
      forgetPinchFinger(e.pointerId);
      return;
    }
    suppressSelection(false);
    disarmHold();
    holdCapture = false;
    dragFinger = false;
    // a canceled finger ends its pinch exactly as a lifted one does
    if (pinchGesture !== null && (e.pointerId === pinchGesture.a || e.pointerId === pinchGesture.b)) endPinch();
    pinchPts.delete(e.pointerId);
    if (pinchPts.size === 0) pinchedPress = false;
    // The browser reclaimed the gesture (a touch turned into a scroll). End the
    // capture WITHOUT a click — the interaction was interrupted, not completed —
    // so a drag handler still gets its release, and can tell that it WAS an
    // interruption (`e.canceled`) rather than a drop.
    const captor = held;
    held = null;
    const gone = fingers.get(e.pointerId);
    if (gone !== undefined) {
      fingers.delete(e.pointerId);
      if (touchSink !== null) {
        const tp = rootPoint !== undefined ? rootPoint(e) : { x: gone.x, y: gone.y };
        touchSink.sink("touchCancel", tp.x, tp.y, { touches: touchList(), changed: [gone] });
      }
      if (fingers.size === 0) touchSink = null;
    }
    if (captor !== null) {
      const p = rootOf(e);
      if (!pressEnded) captor.sink("pointerUp", p.x, p.y, { canceled: true, ...moved(p.x, p.y) });
      endDrag(p.x, p.y, true);     // a system interruption (R4)
    }
    resetDrag();
    if (e.pointerType === "touch") clearHover();
  };
  listen("pointercancel", onCancel);
  // ── The scroll-takeover detector (iOS's missing cancel) ────────────────────
  // Measured on the simulator (iOS 18.2, 2026-08-06, tools/internal/sim +
  // ?probe): when an interior `scrolls` pane takes a live finger's gesture,
  // iOS Safari sends NO pointercancel and NO touchcancel — scroll events
  // simply begin mid-gesture, and the finger later lifts with a clean
  // pointerup. Chrome announces the same takeover with pointercancel, which
  // the listener above turns into the documented `e.canceled` release; on iOS
  // that contract silently failed. The takeover FACT is still observable: a
  // scroll arriving from a container of the pressed element, while a finger's
  // press is live and unclaimed, is the browser declaring the gesture its own.
  // Resolve the press as canceled right there — same delivery as a real
  // pointercancel — and swallow the finger's trailing clean pointerup.
  //
  // Guards, each load-bearing: `held !== null` (no live press, nothing to
  // cancel — momentum scroll after a lift lands here); `pressFinger` (a mouse
  // drag never competes with scrolling — wheeling mid-drag must not cancel
  // it); `!holdCapture` (past the hold the app owns the finger; any scroll
  // then is programmatic and must not break the claimed drag — and the same for a
  // finger a drag has whole from touchdown, fingerHeldByDrag); `!dragScrolling()`
  // (the drag's own edge scrolling moved it — the program's motion, the same);
  // containment
  // (another pane's programmatic scroll is not this gesture's takeover).
  // A press landing DURING deceleration gets canceled by the tail's scroll
  // events — matching the platform: a touch that stops a scroll is the
  // scroll's, and clicks nothing.
  {
    const scrollListener = (e: Event): void => {
      if (!alive()) {
        window.removeEventListener("scroll", scrollListener, true);
        return;
      }
      const s = e.target;
      const isEl = typeof Element !== "undefined" && s instanceof Element;
      // (the runtime's own write moved it — keeping the reader's place under a still finger: the
      // program's motion, not the browser taking the gesture; the note is spent either way)
      const own = s !== null && (isEl ? wasProgramScroll(s, (s as Element).scrollTop, (s as Element).scrollLeft) : wasProgramScroll(s, window.scrollY, window.scrollX));
      if (own || held === null || !pressFinger || fingerHeldByDrag() || dragScrolling()) return;
      if (isEl && pressEl !== null && !(s as Element).contains(pressEl)) return;
      suppressSelection(false);
      disarmHold();
      const captor = held;
      held = null;
      swallowUp = pressId;
      const gone = pressId !== null ? fingers.get(pressId) : undefined;
      if (gone !== undefined && pressId !== null) {
        fingers.delete(pressId);
        if (touchSink !== null) {
          touchSink.sink("touchCancel", gone.x, gone.y, { touches: touchList(), changed: [gone] });
        }
        if (fingers.size === 0) touchSink = null;
      }
      if (!pressEnded) captor.sink("pointerUp", lastX, lastY, { canceled: true, ...moved(lastX, lastY) });
      resetDrag();    // no drag had started: a started one refuses the pan (R3)
      clearHover();
    };
    onWindow("scroll", scrollListener, true);
  }
  // A drag the person abandons: Escape, or the window losing focus, ends it
  // canceled (R4). Escape is consumed — nothing else hears it (an open Sheet does
  // not also close). The press goes on until its release, which then clicks
  // nothing and ends nothing twice.
  {
    const escListener = (e: KeyboardEvent): void => {
      if (!alive()) { window.removeEventListener("keydown", escListener, true); return; }
      if (e.key !== "Escape" || held === null || !dragging || dragDone) return;
      endDrag(lastX, lastY, true);
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    onWindow("keydown", escListener, true);
    const blurListener = (): void => {
      if (!alive()) { window.removeEventListener("blur", blurListener); return; }
      if (held !== null && dragging && !dragDone) endDrag(lastX, lastY, true);
    };
    onWindow("blur", blurListener);
  }
  return () => { for (const off of offs.splice(0)) off(); };
}

/** Does a wheel scroll pass a view whose `claim` covers only one axis — a
 *  scroll mostly along the other, which goes on to the page as a finger's does
 *  (a chart that pans sideways leaves a vertical wheel scrolling past it)? */
export function passesWheel(axis: "both" | "x" | "y" | undefined, deltaX: number, deltaY: number): boolean {
  if (axis === "x") return Math.abs(deltaY) > Math.abs(deltaX);
  if (axis === "y") return Math.abs(deltaX) > Math.abs(deltaY);
  return false;
}
