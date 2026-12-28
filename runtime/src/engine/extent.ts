// engine/extent — a view sized by its children: the kernel's auto-extent.
//
// A view with children whose width or height the program leaves alone is as large as they are: on
// that axis, the furthest edge of any visible child's footprint (its box as its own transform makes
// it), plus the view's padding. The kernel computes it natively over the table (kernel_extent_add):
// the rule reads each child's geometry and the view's padding total, and lands in the view's size.
// A child sized from this view (a percentage) is left out by the kernel, which knows the rule that
// owns that child's size is a percent rule — the cycle guard a percent needs.
//
// When the view's children change (a list's rows), its rules are re-listed over the new children
// (`kidsChanged`). A view whose children are a list with no rows yet is not sized by them until
// the first arrives (its size stays its own until then: 0, not its padding — as main's is).
//
//   EXTENT[h]   its rules, by axis (-1: none on that axis)

import { kernel, isTracking, trackCell, touchCell, onEngineDecline } from "../reactive.js";
import { holdRule, releaseRule, forgetHolds, ruleHeld } from "./holds.js";
import { tmplOf, kids, base, parentOf, ownCell, disownCell, paintsElsewhere, type Handle } from "./store.js";
import { cellOf, value, onExtensionMoved } from "./values.js";
import { sizedByRunForGood } from "./stack-pass.js";
import { layoutMember } from "./layout.js";
import { descends } from "./describe.js";
import { slotTaken } from "./place-pass.js";
import { nameNativeRule, nameRule } from "./rules.js";
import { maySet, type Template } from "./template.js";
import { programSet } from "./setter.js";
import { write } from "./values.js";
import { addInternalRule, retireRule } from "./rules.js";
import { contentOf } from "../classes/view.js";

const EXTENT: ([number, number] | undefined)[] = [];
/** The JS derives that took an axis over from a declined kernel rule (a 3D child), by axis. */
const DECLINED: ([number, number] | undefined)[] = [];
/** Views sized by children that have none yet (bound when the first arrives). */
const WAITING: (true | undefined)[] = [];
const AXES = ["width", "height"] as const;
/** The extent rules worked out here, not by the kernel: of a view one of whose children may flex. */
const HERE = new Set<number>();
/** Could `h`'s own run size a child from the room `h` has? What such a child is given comes from `h`'s
 *  size: counted in it, `h` could grow with its children and never shrink again. The run says how long
 *  it is with nothing filling (stack-pass.ts report, a child's minimum included), and contentOf answers
 *  by that, where the kernel's rule reads the children's boxes. */
let FILLS = false;   // (of the children `words` last listed: found in its one walk, once for a run of rows of one template)

/** The words of `h`'s extent rule on an axis: no list cell (re-listing is explicit, below), its
 *  padding total, then each visible-or-not child's block (the kernel skips the hidden). */
function words(h: Handle, axis: "width" | "height"): number[] {
  const out = [-1, cellOf(h, axis === "width" ? "$insetX" : "$insetY")];
  let last: Template | undefined;
  // (along the run alone, the built-in one or a class of it: across it, what fills is the kernel's to add up)
  const m = layoutMember(h), runs = m >= 0 && descends(tmplOf[m]!.cls, "SimpleLayout") && (value(m, "axis") === "x") === (axis === "width");
  FILLS = false;
  for (const k of kids[h]) {
    const t = k >= 0 ? tmplOf[k] : undefined;
    if (t?.cls.family !== "view" || paintsElsewhere(k)) continue;
    out.push(base[k]);
    if (t !== last) { last = t; if (runs && maySet(t, "flexes")) FILLS = true; }
  }
  return out;
}

/** View's own rule: on each axis the program leaves alone, a view with children is as large as
 *  they are. */
export function bindAutoExtent(h: Handle): void {
  // (a view with no children yet — none in its source, a list not filled — waits for its first:
  // one made by script, `createView`, sizes it as a declared one does)
  if (!kids[h].some((k) => k >= 0 && tmplOf[k]?.cls.family === "view")) { WAITING[h] = true; return; }
  WAITING[h] = undefined;
  for (const axis of AXES) bindAxis(h, axis);
}
/** `h`'s extent rule on `axis`, where its size there is its children's (true: bound). Not a size the
 *  program sets, nor one its parent's layout gives it (a run it flexes in, a box) — given back later
 *  (place-pass.ts releaseSlot), it is bound then. */
export function bindAxis(h: Handle, axis: "width" | "height"): boolean {
  const t = tmplOf[h]!, i = axis === "width" ? 0 : 1;
  const own = i === 1 ? OWN[h] : undefined;
  if ((EXTENT[h]?.[i] ?? -1) >= 0 || (own === undefined && (WAITING[h] === true || !kids[h].some((k) => k >= 0 && tmplOf[k]?.cls.family === "view")))) return false;
  // (one that may stop flexing keeps its measure, which the run holds meanwhile, as a Text does)
  if (t.written.has(axis) || sizedByRunForGood(h, axis) || slotTaken(h, axis) || programSet(h, axis)) return false;
  // (nor one its class measures — a Text's from its text, an App's from its host)
  if (t.cls.ruleAttrs.includes(axis)) return false;
  const list = words(h, axis), here = FILLS || own !== undefined;
  const id = here ? addInternalRule(h, () => write(h, axis, own !== undefined && !holdsViews(h) ? own(h) : contentOf(h, axis)), false) : kernel().extentAdd(i, cellOf(h, axis), list);
  if (id < 0) return false;
  if (here) { HERE.add(id); nameRule(id, () => axis + " (from its children)"); } else nameNativeRule(id, h, axis + " (from its children)");
  (EXTENT[h] ??= [-1, -1])[i] = id;
  kernel().run(id);
  return true;
}

/** Views whose class measures their height itself (a text field, from its text), and that measure. One
 *  rule for the view's life, the measure while it holds no views and theirs while it does: a program
 *  changed as it runs is the program written that way, and what holds or releases the rule (a State, a
 *  layout, a script) has the one to hold. */
const OWN: (((h: Handle) => number) | undefined)[] = [];
const holdsViews = (h: Handle): boolean => readKids(h).some((k) => k >= 0 && tmplOf[k]?.cls.family === "view");
export function ownHeight(h: Handle, measure: (h: Handle) => number): void { OWN[h] = measure; bindAxis(h, "height"); }

/** The cell a reader of `h`'s child list subscribes to (its content size reads it): written when
 *  the list changes. */
const KIDS_CELL: number[] = [];
export function readKids(h: Handle): readonly Handle[] {
  if (isTracking()) { let c = KIDS_CELL[h]; if (c === undefined || c < 0) KIDS_CELL[h] = c = ownCell(kernel().addCell(0, false), h); trackCell(c); }
  return kids[h];
}

/** What reads `h`'s children reads them again — a layout's pass over them — though the list is as it was. */
export function kidsAsked(h: Handle): void { const kc = KIDS_CELL[h]; if (kc !== undefined && kc >= 0) touchCell(kc); }

/** `h`'s children changed: its extent rules read the new ones, and its list's readers run again. */
export function kidsChanged(h: Handle): void {
  const kc = KIDS_CELL[h];
  if (kc !== undefined && kc >= 0) touchCell(kc);
  if (WAITING[h] === true) { bindAutoExtent(h); return; }
  const r = EXTENT[h];
  if (r === undefined) return;
  const K = kernel();
  AXES.forEach((axis, i) => { if (r[i] >= 0 && !chosenAgain(h, axis, r[i])) K.invalidate(r[i]); });
}
/** The rule for `axis`, `id`, listed over the children there are now; or, where what the children and the
 *  run are now asks for the other kind (worked out here, or the kernel's), that one bound (true). */
function chosenAgain(h: Handle, axis: "width" | "height", id: number): boolean {
  const list = words(h, axis), here = FILLS || (axis === "height" && OWN[h] !== undefined);
  // (KNOWN GAP: held just then, by an Animator say, it stays as it is until a child comes or goes again)
  if (here !== HERE.has(id) && list.length > 2 && !ruleHeld(id)) { drop(id); EXTENT[h]![axis === "width" ? 0 : 1] = -1; return bindAxis(h, axis); }
  if (!HERE.has(id)) kernel().extentRewire(id, list);
  return false;
}
/** `h`'s run turned onto its other axis: which of its sizes its flexing children fill is the other one. */
export function runTurned(h: Handle): void {
  const r = EXTENT[h];
  if (r !== undefined) AXES.forEach((axis, i) => { if (r[i] >= 0) chosenAgain(h, axis, r[i]); });
}

/** `h`'s extent rule for `size`, or -1. */
export function extentRule(h: Handle, size: string): number {
  const r = EXTENT[h];
  return r === undefined ? -1 : size === "width" ? r[0] : size === "height" ? r[1] : -1;
}

/** The program wrote `h`'s `axis` itself: its size there is the program's now, not its children's
 *  (main's: a direct write displaces the yielding derive). */
export function dropAxis(h: Handle, axis: "width" | "height"): void {
  const r = EXTENT[h], i = axis === "width" ? 0 : 1;
  const d = DECLINED[h];
  if (d !== undefined && d[i] >= 0) { retireRule(d[i]); d[i] = -1; }
  if (r === undefined || r[i] < 0) return;
  drop(r[i]);
  r[i] = -1;
  DROPPED[h] = (DROPPED[h] ?? 0) | (1 << i);
}
function drop(id: number): void {
  forgetHolds(id);
  if (HERE.delete(id)) retireRule(id); else kernel().dispose(id);
}
/** Views whose size on an axis was measured from their children until something assigned it. */
const DROPPED: (number | undefined)[] = [];
export const axisAssigned = (h: Handle, axis: "width" | "height"): boolean => extentRule(h, axis) < 0 && ((DROPPED[h] ?? 0) & (axis === "width" ? 1 : 2)) !== 0;

/** Drop `h`'s extent rules (its discard). */
export function forgetExtent(h: Handle): void {
  WAITING[h] = undefined; DROPPED[h] = undefined; OWN[h] = undefined;
  const d = DECLINED[h];
  if (d !== undefined) { DECLINED[h] = undefined; for (const id of d) if (id >= 0) retireRule(id); }
  HOME[h] = undefined;
  const held = HELD[h];
  if (held !== undefined) { HELD[h] = undefined; for (const id of held) if (id >= 0) retireRule(id); }
  const kc = KIDS_CELL[h];
  if (kc !== undefined && kc >= 0) { disownCell(kc); kernel().freeCell(kc); KIDS_CELL[h] = -1; }
  const r = EXTENT[h];
  if (r === undefined) return;
  for (const id of r) if (id >= 0) drop(id);
  EXTENT[h] = undefined;
}

// A CHILD OUT OF THE PLANE (a 3D transform): the kernel's walk declines it — its footprint is a
// projection — and the view's size from children is worked out here from then on (contentOf, main's
// JS derive), on each axis the declined rule held.
onEngineDecline((id) => {
  for (let h = 0; h < EXTENT.length; h++) {
    const r = EXTENT[h];
    if (r === undefined) continue;
    const i = r.indexOf(id);
    if (i < 0) continue;
    const axis = AXES[i];
    forgetHolds(id);
    kernel().dispose(id);
    r[i] = -1;
    (DECLINED[h] ??= [-1, -1])[i] = addInternalRule(h, () => write(h, axis, contentOf(h, axis)));
    return;
  }
});

// a child whose extension moved (values.ts ownExtension): its parent's rule reads it where it is now
onExtensionMoved((h) => { const p = parentOf[h]; if (p >= 0) kidsChanged(p); });

// ── a child held at the box it was picked up from (a drag) ─────────────────────────────────────
//
// While a view is dragged its parent's size counts it where it was picked up, not where the hand has
// it — no growth after it, no collapse under it — until the release (main's $freezeHome). The
// kernel's size from children knows nothing of a held box: while one of its children is held, a
// view's size from children is worked out here (contentOf), and given back to the kernel after.

type Box = { x: number; y: number; width: number; height: number };
const HOME: (Box | undefined)[] = [];
/** The box `c` is held at, while it is. */
export const homeOf = (c: Handle): Box | undefined => HOME[c];
/** The stand-in rules of a view one of whose children is held (one per axis it sizes from them). */
const HELD: (number[] | undefined)[] = [];

/** Hold `c` at `box` in its parent's size (null: let it go). */
export function holdHome(c: Handle, box: Box | null): void {
  if ((box !== null) === (HOME[c] !== undefined)) return;
  HOME[c] = box ?? undefined;
  const p = parentOf[c];
  if (p < 0 || tmplOf[p] === undefined) return;
  const r = EXTENT[p];
  const anyHeld = kids[p].some((k) => k >= 0 && HOME[k] !== undefined);
  // (only an axis the parent's size comes from its content on: a size its own parent's layout has
  // taken — a row a list's layout sizes — is that layout's, and its extent rule stays as the take
  // left it, suspended, through the drag and after it)
  if (r !== undefined && anyHeld && HELD[p] === undefined) {
    HELD[p] = AXES.map((axis, i) => {
      if (r[i] < 0 || slotTaken(p, axis)) return -1;
      holdRule(r[i]);
      return addInternalRule(p, () => write(p, axis, contentOf(p, axis)));
    });
  } else if (r !== undefined && !anyHeld && HELD[p] !== undefined) {
    const held = HELD[p]!;
    HELD[p] = undefined;
    held.forEach((id, i) => { if (id < 0) return; retireRule(id); if (r[i] >= 0) releaseRule(r[i], true); });
  }
  // (what reads its content size reads it again)
  const kc = KIDS_CELL[p];
  if (kc !== undefined && kc >= 0) touchCell(kc);
}

