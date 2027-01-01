// Presses and scrolls aimed past an open overlay (planes.md §8, §8.1): the input
// strata, resolved in the router — a walk over the open overlays, top first, not
// bubbling. An OVERLAY is a shown view whose `outsidePress` or `scrollBelow` is
// not `none`; the open ones are kept in the order they appeared, which is their
// paint order (an overlay paints in its stratum in entry order).
//
// `outsidePress` — what a press outside the overlay does:
//   dismiss            the overlay hears onOutsidePress; the press is swallowed
//   dismissAndDeliver  the overlay hears onOutsidePress; the press goes on
//   toggle             the press is on what opened it: the overlay hears onOutsidePress and the press
//                      is swallowed, but what opened it stays hovered, since it answered
//   block              the press is swallowed; the overlay stays
//   ignore             the press goes on, as if the overlay were not there
// `scrollBelow` — what a scroll (wheel, touch) outside it does:
//   block              swallowed
//   allow              goes on
//   dismiss            the overlay hears onOutsidePress; the scroll goes on
//
// A press or scroll inside the top overlay is its own. Outside it, the top
// overlay's policy applies; one that lets it go on (ignore, dismissAndDeliver)
// hands it to the next overlay down, until one swallows it or none is left.
//
// Holding back (`block`) is the overlay's CONTEXT's: a dialog that opened in a
// window holds back presses and scrolls in that window, and one aimed at
// another window, or the desktop, goes on — the window-modal sheet of macOS. An
// overlay's context is the nearest region (`focusScope = region`, a `Window`)
// above the view it paints in, else the whole program. Closing (`dismiss`) is
// not scoped — a press anywhere closes an open menu — except for a modal
// overlay (`focusScope = modal`, a sheet): it is its context's, so a press in
// another window goes on and the sheet stays.

import type { View } from "./view-types.js";
import { isView, drawn, fireEvent } from "./view-facts.js";
import { leafAt, pressSwallowed, paintParentOf, paintsAbove, rootToLocal, provideHeldBack, type Held, type InteractionView } from "./interaction.js";

/** The open overlays, oldest first. */
const OPEN: View[] = [];

const policyOf = (v: View): boolean => v.outsidePress !== "none" || v.scrollBelow !== "none";

/** Is the view on its way out, still drawn? It is inert (engine/exit.ts): what is beneath it
 *  takes the press, the scroll and the hover at once, as if it were gone. */
const leaving = (v: View): boolean => (v as unknown as { exiting?: unknown }).exiting === true;

/** Is the view shown — itself and every ancestor it paints under visible, and none leaving? */
function shown(v: View): boolean {
  for (let n: InteractionView | null = v as unknown as InteractionView; n !== null; n = paintParentOf(n)) {
    if (!drawn(n as unknown as View) || leaving(n as unknown as View)) return false;
  }
  return true;
}

/** A view's visibility or policy changed: list it as open, or not. A view that
 *  comes to be shown goes on top. */
export function noteOverlay(v: View): void {
  const i = OPEN.indexOf(v);
  const open = policyOf(v) && drawn(v) && !leaving(v);
  if (open && i < 0) OPEN.push(v);
  else if (!open && i >= 0) OPEN.splice(i, 1);
  tellCovered();
}
/** An overlay taken down while it was open. */
export function overlayGone(v: View): void {
  const i = OPEN.indexOf(v);
  if (i >= 0) { OPEN.splice(i, 1); tellCovered(); }
}

/** Is the program under a modal that holds its scroll? The renderer whose page has a scroll bar of
 *  the browser's hides it meanwhile: the browser paints that bar over everything, the open panel too. */
let COVERED: ((v: View, on: boolean) => void) | null = null;
export function provideCovered(f: (v: View, on: boolean) => void): void { COVERED = f; }
let covering: View | null = null;
function tellCovered(): void {
  if (COVERED === null) return;
  const v = OPEN.find((o) => o.scrollBelow === "block" && o.focusScope === "modal") ?? null;
  if (v === covering) return;
  const was = covering;
  covering = v;
  if ((v === null) !== (was === null)) COVERED((v ?? was)!, v !== null);
}

/** The open overlays, top first, that are really shown. Top is PAINT order,
 *  not the order they opened in: a toast said in the press that opens a sheet
 *  opens first and still paints above it (its stratum is higher), and a press
 *  on the toast must be the toast's, not a press outside the sheet. Overlays
 *  with no common root (one in a hosted program) keep the order they opened in. */
function openTopFirst(): View[] {
  // one torn down while open (its program unmounted) is no longer open
  for (let i = OPEN.length - 1; i >= 0; i--) if ((OPEN[i] as unknown as { $tornDown?: boolean }).$tornDown === true) OPEN.splice(i, 1);
  const out: View[] = [];
  for (let i = OPEN.length - 1; i >= 0; i--) if (shown(OPEN[i])) out.push(OPEN[i]);
  if (out.length > 1) {
    // stable insertion by paint order: an overlay moves up past those it paints above
    for (let i = 1; i < out.length; i++) {
      const v = out[i];
      let j = i;
      while (j > 0 && paintsAbove(v as unknown as InteractionView, out[j - 1] as unknown as InteractionView) === true) { out[j] = out[j - 1]; j--; }
      out[j] = v;
    }
  }
  return out;
}

/** The context an overlay belongs to: the nearest region above the view it
 *  paints in (or above itself, painting where it is declared), or null for
 *  the whole program. */
export function contextOf(v: View): View | null {
  const start = (v.paintsIn ?? v) as unknown as InteractionView;
  for (let n: InteractionView | null = start; n !== null; n = paintParentOf(n)) {
    if ((n as unknown as View).focusScope === "region") return n as unknown as View;
  }
  return null;
}

/** Is `node` inside `overlay`, along the paint tree? */
export function inside(node: InteractionView | null, overlay: View): boolean {
  for (let n = node; n !== null; ) {
    if ((n as unknown as View) === overlay) return true;
    // up the paint tree, and from a hosted program's root to its island
    n = paintParentOf(n) ?? ((n as unknown as { $hostIsland?: InteractionView | null }).$hostIsland ?? null);
  }
  return false;
}

/** The view under a press, walking on through an island into the program it
 *  hosts (an overlay may belong to a tenant). (x, y) is the press in the
 *  root's FRAME — for the page, the window point the browser reports — which
 *  is what the walk reads: an overlay pinned to the window is found where it
 *  is seen, at any scroll. (rx, ry) is the same press in ROOT space, for the
 *  step into a tenant (rootToLocal). Both come from the browser at the moment
 *  of the press; no scroll offset is applied to either. (A root point given
 *  as the frame point, on a scrolled page, fell past the window's foot: a
 *  press inside an open drawer read as outside it and dismissed it — iPhone,
 *  2026-10-25.) Unscrolled, the two are one point, the default. */
export function leafAcross(app: View, x: number, y: number, rx = x, ry = y): InteractionView | null {
  let leaf = leafAt(app as unknown as InteractionView, x, y);
  for (let guard = 0; leaf !== null && guard < 8; guard++) {
    const t = (leaf as unknown as { $tenant?: View | null }).$tenant;
    if (!(isView(t))) break;
    const [lx, ly] = rootToLocal(leaf, rx, ry);
    const inner = leafAt(t as unknown as InteractionView, lx, ly);
    if (inner === null) break;
    leaf = inner;
    rx = lx; ry = ly;
  }
  return leaf;
}

/** Is `leaf` inside the context `o` belongs to? */
function inContext(leaf: InteractionView | null, o: View): boolean {
  const c = contextOf(o);
  return c === null || inside(leaf, c);
}

/** A hosted program is leaving: its overlays are no longer open. */
export function withdrawOpen(root: View): void {
  for (let i = OPEN.length - 1; i >= 0; i--) {
    let r: View = OPEN[i];
    while (isView(r.parent)) r = r.parent;
    if (r === root) OPEN.splice(i, 1);
  }
}

/** Anything open at all — a cheap gate for the router's hot path. */
export function anyOverlayOpen(): boolean {
  return OPEN.length > 0;
}

/** A press at frame point (x, y) of `app` — root point (rx, ry), as
 *  leafAcross takes them: should the router swallow it? The overlays it
 *  passes are told (onOutsidePress) as their policies say. */
export function pressOutside(app: View, x: number, y: number, rx = x, ry = y): boolean {
  if (OPEN.length === 0) return false;
  const leaf = leafAcross(app, x, y, rx, ry);
  // (said before the overlay is told: it closes as it hears, and what is beneath would light up in between)
  const held = pressHeldFor(leaf);
  if (held !== false) pressSwallowed(app, held);
  for (const o of openTopFirst()) {
    if (inside(leaf, o)) return false;
    const p = o.outsidePress;
    // a modal overlay — a sheet on a window — is its context's: a press in
    // another window is that window's, and leaves the sheet where it is
    if (p === "dismiss" && o.focusScope === "modal" && !inContext(leaf, o)) continue;
    if (p === "dismiss" || p === "toggle") { fireEvent(o, "outsidePress"); return true; }
    if (p === "block") { if (inContext(leaf, o)) return true; continue; }
    if (p === "dismissAndDeliver") { fireEvent(o, "outsidePress"); continue; }
    // ignore / none: the next overlay down decides
  }
  return false;
}

/** Would a press on `leaf` be swallowed: pressOutside's answer, asked without telling anyone ("press":
 *  by what `leaf` itself opened). */
function pressHeldFor(leaf: InteractionView | null): Held {
  if (OPEN.length === 0) return false;
  for (const o of openTopFirst()) {
    if (inside(leaf, o)) return false;
    if (o.outsidePress === "dismiss" && (o.focusScope !== "modal" || inContext(leaf, o))) return "all";
    if (o.outsidePress === "toggle") return "press";
    if (o.outsidePress === "block" && inContext(leaf, o)) return "all";
  }
  return false;
}
provideHeldBack(pressHeldFor);

/** The open overlay that holds back a scroll of what holds `v` — one with
 *  `scrollBelow = block` in whose context `v` sits, and that does not hold `v`
 *  itself — or null: scrollOutside's answer for a scroll begun over `v`, asked
 *  without telling anyone. What a tool reaching `v` the way a person would
 *  (a swipe, a reveal before typing) is refused by, and names. */
export function scrollHeldFor(v: View): View | null {
  if (OPEN.length === 0) return null;
  const leaf = v as unknown as InteractionView;
  for (const o of openTopFirst()) {
    if (inside(leaf, o)) return null;
    if (o.scrollBelow === "block" && inContext(leaf, o)) return o;
  }
  return null;
}

/** A scroll (wheel or touch move) at frame point (x, y) of `app` — root
 *  point (rx, ry): should it be swallowed? */
export function scrollOutside(app: View, x: number, y: number, rx = x, ry = y): boolean {
  if (OPEN.length === 0) return false;
  const leaf = leafAcross(app, x, y, rx, ry);
  for (const o of openTopFirst()) {
    if (inside(leaf, o)) return false;
    const s = o.scrollBelow;
    if (s === "block") { if (inContext(leaf, o)) return true; continue; }
    if (s === "dismiss" && o.focusScope === "modal" && !inContext(leaf, o)) continue;
    if (s === "dismiss") { fireEvent(o, "outsidePress"); continue; }
  }
  return false;
}
