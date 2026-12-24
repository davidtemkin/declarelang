// engine/place-pass — an arrangement that is its layout's own `place()`: a layout of the library's
// (WrappingLayout, ResponsiveLayout…) or of a program's, written in Declare.
//
// THE CONTRACT (the Layout base's, classes/layout.ts). `place()` returns one BOX per laid child, by
// index — any of `x`, `y`, `w`, `h`, `vis`, and `stretch` (a size to fill where the child's own is
// left to its content) — or `{ boxes, contentWidth }` (`contentHeight` along a column) when it knows
// the length its view holds. It reads what it needs through the base: `laid()`, the view's room
// (`contentExtent`), the band an alignment places in (`viewExtent`), `sizedByContent`,
// `sizedByChildren`.
//
// THE PASS is one rule of the arranged view: it calls `place()`, so whatever place() reads — its
// settings, the view's room, each child's size and visibility — runs it again, and it writes what
// the boxes carry. A slot a child's program computes itself (`width = { … }`) is the program's: the
// layout leaves it, and says so once. A literal the layout overrides, as the object model's does. A
// size the layout gives where a yielding rule computed it (a Text's measure, a size from children)
// takes that rule's place: the rule waits (suspended) while the layout gives the size. A slot a
// later answer no longer gives goes back: a size to its content (the rule resumes), anything else to
// the value the child had before the layout first placed it (main's release, layout.ts $unclaim).
//
// A size given from the view's own room must not be counted in the view's size from its children
// (they would chase each other): a layout that reads `contentExtent` on an axis its view's children
// size is told 0 by `viewExtent` (the band rule), as on the object model.

import { DeclareError, layoutConflictMessage, givenWidthMessage } from "../errors.js";
import { afterSettle } from "../reactive.js";
import { holdRule, releaseRule } from "./holds.js";
import { tmplOf, alive, onForget, paintsElsewhere, parentOf, type Handle } from "./store.js";
import { value, write } from "./values.js";
import { addInternalRule, ruleComputing, ruleYields, runningRule, ruleInfo } from "./rules.js";
import { objectOf } from "./objects.js";
import { extentRule, readKids, bindAxis } from "./extent.js";
import { setterRule, setterMoved, setByState, stated } from "./setter.js";
import { wroteByScript } from "./wrote.js";
import { report } from "./stack-pass.js";
import { labelOf } from "./facts.js";

interface Box { x?: number; y?: number; w?: number; h?: number; vis?: boolean; stretch?: { w?: number; h?: number } }
interface Arrangement { boxes: Box[]; contentWidth?: number | null; contentHeight?: number | null }

const SLOTS: readonly (readonly ["x" | "y" | "w" | "h" | "vis", "x" | "y" | "width" | "height" | "visible"])[] = [["x", "x"], ["y", "y"], ["w", "width"], ["h", "height"], ["vis", "visible"]];

/** The children `h`'s layout lays: its views, but for one that opts out (`ignoreLayout`). */
export function laidOf(h: Handle): Handle[] {
  const out: Handle[] = [];
  // (the child list read tracked: a list's rows arriving lay them again)
  for (const k of readKids(h)) if (k >= 0 && tmplOf[k]?.cls.family === "view" && value(k, "ignoreLayout") !== true && !paintsElsewhere(k)) out.push(k);
  return out;
}

/** Arrange `h`'s children by the layout member `m`'s place(), as a rule of `h`'s. */
export function bindPlacePass(h: Handle, m: Handle): void {
  // (a conflict its first run finds — as the program is built — is the build's error, as main's is)
  FIRST.add(h);
  try { addInternalRule(h, () => pass(h, m)); }
  finally { FIRST.delete(h); }
  const e = CONFLICT.get(h);
  if (e !== undefined) { CONFLICT.delete(h); throw e; }
}
const FIRST = new Set<Handle>();
const CONFLICT = new Map<Handle, DeclareError>();

/** What layouts have taken from each child (a slot, and the rules that wait while they give it),
 *  and the (child, slot) pairs a pass has said it cannot place. */
const TAKEN = new Map<Handle, Map<string, number[]>>();
const SAID = new Set<string>();
/** …and the layout's rule that took each, and how (a diagnostic's words: a cycle's loop names it). */
const TAKER = new Map<Handle, Map<string, { rule: number; how: "stretched" | "sized" }>>();
onForget((h) => { TAKEN.delete(h); TAKER.delete(h); });
export function slotTaker(c: Handle, slot: string): { rule: number; how: "stretched" | "sized" } | undefined { return TAKER.get(c)?.get(slot); }

/** What each view's pass gave each child at its last run (child → slots), and each child's own
 *  value of a slot before a layout first placed it. */
const GIVEN = new Map<Handle, Map<Handle, Set<string>>>();
/** Did `h`'s pass give its child `c` its `slot` at its last run? */
export const passGave = (h: Handle, c: Handle, slot: string): boolean => GIVEN.get(h)?.get(c)?.has(slot) === true;
const BEFORE = new Map<string, unknown>();
// (a child going takes its value from before with it: its handle goes to another view next — a
// chip of another row's — which must keep its own)
/** The children that have a value from before in BEFORE (a discard asks this, not the map). */
const HAS_BEFORE: (true | undefined)[] = [];
onForget((h) => {
  GIVEN.delete(h);
  if (HAS_BEFORE[h] === true) { HAS_BEFORE[h] = undefined; for (const [, slot] of SLOTS) BEFORE.delete(h + ":" + slot); }
});

/** Views whose arrangement a script stopped (`layout = null` at run time: layout.ts cancelLayout):
 *  their passes run no more. */
export const LAYOUT_OFF = new Set<Handle>();
onForget((h) => { LAYOUT_OFF.delete(h); });

function pass(h: Handle, m: Handle): void {
  if (!alive(m) || LAYOUT_OFF.has(h)) return;
  const laid = laidOf(h);
  const now = new Map<Handle, Set<string>>();
  if (laid.length === 0) { report(h, "width", undefined); report(h, "height", undefined); vacate(h, now); return; }
  const a = arrange(m);
  if (a.boxes.length !== laid.length) {
    throw new DeclareError(`${labelOf(h)}'s ${tmplOf[m]!.cls.name}.place() returned ${a.boxes.length} boxes for ${laid.length} laid children — one box per child, by index`);
  }
  laid.forEach((c, i) => apply(h, m, c, a.boxes[i] ?? {}, now));
  vacate(h, now);
  // the length its view holds, where place() said
  for (const [size, key] of [["width", "contentWidth"], ["height", "contentHeight"]] as const) {
    const len = Object.hasOwn(a, key) ? (a[key] === null ? null : a[key] ?? undefined) : undefined;
    report(h, size, len);
    // (none, and nothing gives the view one: measured from what it holds — main's refusal, layout.ts)
    if (len === null && (tmplOf[m]!.cls.methods.sizedByChildren as ((m: Handle, s: string) => boolean) | undefined)?.(m, size) === true)
      refuseNoContentLength(h, m, size, "here nothing gives it one, so it is measured from what it holds");
  }
}

/** A view whose arrangement has no content length on `size` (it is chosen by the size it is given),
 *  measured from what it holds: said once, in a development build (main's refuseNoContentLength —
 *  contained: the drawn measure is answered, the arrangement stands). */
const NO_LENGTH_SAID = new Set<string>();
export function refuseNoContentLength(h: Handle, m: Handle, size: "width" | "height", how: string): void {
  if (typeof __DECLARE_PRODUCTION__ !== "undefined" && __DECLARE_PRODUCTION__) return;
  const key = h + ":" + size;
  if (NO_LENGTH_SAID.has(key)) return;
  NO_LENGTH_SAID.add(key);
  const t = tmplOf[h]!, shrinks = t.el?.attrs.find((a) => a.name === "shrinks");
  const where = (shrinks?.value as { pos?: unknown } | undefined)?.pos ?? t.pos ?? null;
  console.error("[Declare] " + givenWidthMessage(tmplOf[h]!.cls.name, tmplOf[m]!.cls.name, how, where as never, size));
}

/** place()'s answer, in its one shape. */
export function arrange(m: Handle): Arrangement {
  const r = (objectOf(m) as unknown as { place(): unknown }).place();
  if (Array.isArray(r)) return { boxes: r as Box[] };
  if (r !== null && typeof r === "object" && Array.isArray((r as { boxes?: unknown }).boxes)) return r as Arrangement;
  throw new DeclareError(`${tmplOf[m]!.cls.name}.place() returned ${r === null ? "null" : typeof r} — it returns its boxes, one per laid child, or { boxes, contentWidth } (contentHeight along a column) to say what its view holds`);
}

function apply(h: Handle, m: Handle, c: Handle, b: Box, now: Map<Handle, Set<string>>): void {
  const gave = (slot: string): void => {
    let s = now.get(c);
    if (s === undefined) now.set(c, (s = new Set()));
    if (!s.has(slot) && !BEFORE.has(c + ":" + slot)) { BEFORE.set(c + ":" + slot, value(c, slot)); HAS_BEFORE[c] = true; }
    s.add(slot);
  };
  for (const [key, slot] of SLOTS) {
    const v = b[key];
    if (v === undefined || !mayPlace(h, m, c, slot)) continue;
    gave(slot);
    write(c, slot, key === "w" || key === "h" ? withinRange(c, slot as "width" | "height", v as number) : v);
  }
  // a size to fill, where the child leaves its own to its content
  if (b.stretch !== undefined) {
    for (const [key, slot] of [["w", "width"], ["h", "height"]] as const) {
      const v = b.stretch[key];
      if (v === undefined || b[key] !== undefined || !(sizedByContent(c, slot) || now.get(c)?.has(slot)) || !mayPlace(h, m, c, slot, "stretched")) continue;
      gave(slot);
      write(c, slot, withinRange(c, slot, v));
    }
  }
}

/** What the last run gave and this one does not, given back: a size to its content, anything
 *  else to the child's own value from before. */
function vacate(h: Handle, now: Map<Handle, Set<string>>): void {
  const was = GIVEN.get(h);
  GIVEN.set(h, now);
  if (was === undefined) return;
  const back: [Handle, string][] = [];
  for (const [c, slots] of was) for (const slot of slots) if (now.get(c)?.has(slot) !== true) back.push([c, slot]);
  if (back.length === 0) return;
  // (at the settle's close, not inside this run: what it changes — the child's size from its
  // content — wakes this pass again, in the same settle)
  afterSettle(() => {
    for (const [c, slot] of back) {
      // (only to a child of its own: a child that went has handed its handle to some other view)
      if (!alive(c) || parentOf[c] !== h || GIVEN.get(h)?.get(c)?.has(slot) === true) continue;
      const k = c + ":" + slot;
      // (what computed it before the layout took it — a size's measure, a place its class works out — does again)
      if (releaseSlot(c, slot)) { BEFORE.delete(k); continue; }
      if (BEFORE.has(k)) { write(c, slot, BEFORE.get(k)); BEFORE.delete(k); }
    }
  });
}

/** Places held from the layout for a while: an Animator moving a laid child's `x` or `y` holds it
 *  until it lands, and every layout path leaves it (main: the animator displaces the layout's claim). */
const HELD = new Map<Handle, Set<string>>();
onForget((h) => { HELD.delete(h); });
export function placeHeld(c: Handle, slot: string): boolean { return HELD.get(c)?.has(slot) === true; }
export function setPlaceHeld(c: Handle, slot: string, on: boolean): void {
  let s = HELD.get(c);
  if (on) { if (s === undefined) HELD.set(c, (s = new Set())); s.add(slot); }
  else if (s !== undefined) { s.delete(slot); if (s.size === 0) HELD.delete(c); }
}

/** May the layout write `c`'s `slot`? Not where the child's program computes it; where a yielding
 *  rule does (a measure, a size from its own children), that rule gives way, once. */
export function mayPlace(h: Handle, m: Handle, c: Handle, slot: string, how: "stretched" | "sized" = "sized"): boolean {
  if (placeHeld(c, slot)) return false;
  if (takeSlot(c, slot, how)) return true;
  // the child's program computes what the layout places (layout-ownership.md §1): in main's words —
  // the build's error when the program is built so, else said once while the layout leaves the slot
  const key = c + ":" + slot;
  if (!SAID.has(key)) {
    SAID.add(key);
    const own = ruleComputing(c, slot), pos = own >= 0 ? ruleInfo(own).spec?.pos ?? null : null;
    const msg = layoutConflictMessage(tmplOf[c]!.cls.name, slot, `${tmplOf[h]!.cls.name}'s ${tmplOf[m]!.cls.name}`, null, pos as never, false, objectOf(c));
    if (FIRST.has(h)) { if (!CONFLICT.has(h)) CONFLICT.set(h, new DeclareError(msg)); }
    else console.error("[Declare] " + msg);
  }
  return false;
}

/** A yielding rule installed on `c`'s `slot` after a layout took it (a view built as it is shown, its
 *  measure made after its layout placed it): it gives way at once, held as the take holds the ones it
 *  found — the layout's value stands (true: held). */
export function holdIfTaken(c: Handle, slot: string, rule: number): boolean {
  const held = TAKEN.get(c)?.get(slot);
  if (held === undefined || !ruleYields(rule) || held.includes(rule)) return false;
  holdRule(rule); setterMoved(c, slot, "layout");
  held.push(rule);
  return true;
}

/** Has a layout taken `c`'s `slot`? */
export function slotTaken(c: Handle, slot: string): boolean { return TAKEN.get(c)?.has(slot) === true; }
/** The written sizes layouts have taken the place of. */
const STOOD = new Map<Handle, Map<string, unknown>>();
onForget((h) => { STOOD.delete(h); });
/** A layout takes `c`'s `slot` (a run's flexed size, a stretch, a place() box): false where the
 *  child's program computes it; where a yielding rule does — its own measure, its size from its
 *  children — that rule gives way, once, as it would to the program's own write. */
export function takeSlot(c: Handle, slot: string, how: "stretched" | "sized" = "sized"): boolean {
  const held = TAKEN.get(c)?.get(slot);
  if (held !== undefined) {
    // (a formula the program has put on it since — a State's — is its own word now: let go)
    if (setByState(c, slot)) { const now = setterRule(c, slot); if (now >= 0 && !ruleYields(now)) { releaseSlot(c, slot); return false; } }
    noteTaker(c, slot, how);
    // (a measure installed after the take — a class's, as the instance is made — gives way too)
    const late = ruleComputing(c, slot);
    if (late >= 0 && ruleYields(late) && !held.includes(late)) { holdRule(late); held.push(late); setterMoved(c, slot, "layout"); }
    return true;
  }
  const own = setterRule(c, slot);
  if (own >= 0 && !ruleYields(own)) return false;
  const waiting: number[] = [];
  if (own >= 0) waiting.push(own);
  if (slot === "width" || slot === "height") { const e = extentRule(c, slot); if (e >= 0) waiting.push(e); }
  // (a place or size it took from the parent's is the layout's now: it counts in the parent's content)
  for (const id of waiting) holdRule(id);
  // (a size only written: kept, to be given back)
  if (waiting.length === 0 && (tmplOf[c]!.written.has(slot) || wroteByScript(c, slot)) && !setByState(c, slot)) { let s = STOOD.get(c); if (s === undefined) STOOD.set(c, (s = new Map())); s.set(slot, value(c, slot, false)); }
  let t = TAKEN.get(c);
  if (t === undefined) TAKEN.set(c, (t = new Map()));
  t.set(slot, waiting);
  noteTaker(c, slot, how);
  setterMoved(c, slot, "layout");
  return true;
}
function noteTaker(c: Handle, slot: string, how: "stretched" | "sized"): void {
  const rule = runningRule();
  if (rule < 0) return;
  let m = TAKER.get(c);
  if (m === undefined) TAKER.set(c, (m = new Map()));
  m.set(slot, { rule, how });
}

/** A layout gives `c`'s `slot` back: what it took the place of computes it again (true: something
 *  did). */
export function releaseSlot(c: Handle, slot: string): boolean {
  const t = TAKEN.get(c), waiting = t?.get(slot);
  if (waiting === undefined) return false;
  t!.delete(slot);
  TAKER.get(c)?.delete(slot);
  // (each runs again now: what it computes may have moved while the layout held the slot)
  for (const id of waiting) releaseRule(id, true);
  // a size from children never bound (taken before its rule was): bound now
  const bound = (slot === "width" || slot === "height") && !waiting.includes(extentRule(c, slot)) && bindAxis(c, slot);
  const s = STOOD.get(c), stood = s?.has(slot) === true && !setByState(c, slot);
  if (stood) { const v = s!.get(slot); s!.delete(slot); write(c, slot, v); }
  setterMoved(c, slot, "layout");
  return waiting.length > 0 || bound || stood;
}

/** Is `c`'s size on `size` left to its content: no size its program states, only its own measure
 *  (a yielding rule), or this layout's stretch. */
export function sizedByContent(c: Handle, size: "width" | "height"): boolean {
  if (setByState(c, size)) return false;
  if (TAKEN.get(c)?.has(size) === true) return true;
  if (stated(c, size)) return false;
  const own = setterRule(c, size);
  return own < 0 || ruleYields(own);
}

/** A size a layout gives, within the child's range (`minWidth`/`maxWidth`; 0: no limit). */
function withinRange(c: Handle, size: "width" | "height", v: number): number {
  const lo = Number(value(c, size === "width" ? "minWidth" : "minHeight")) || 0;
  const hi = Number(value(c, size === "width" ? "maxWidth" : "maxHeight")) || 0;
  if (hi > 0 && v > hi) v = hi;
  return lo > 0 && v < lo ? lo : v;
}
