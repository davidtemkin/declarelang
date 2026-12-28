// engine/setter — WHAT SETS A VIEW'S SIZE OR PLACE NOW.
//
// A size is set by its literal or formula, by a State of the view's while it is applied, by a script's
// assignment, by its parent's layout, or — by none of these — measured from what the view holds. It
// can change hands while the program runs, and a formula can take it from the parent in some branches
// and not in others. What arranges and measures asks here, never what was written in the source:
//
//   setterRule, setterSpec   the rule that computes the attribute now (one held — a State's literal
//                            stands over it, a layout took its slot — computes nothing)
//   fromParent               is it taken from the parent's size now? The parent's size from its
//                            children leaves such a child out: counted, the two would chase each other
//   ownSize                  is it the view's own — not measured from its children?
//   setterMoved              it changed hands, or its formula turned: the kernel's mark of a size taken
//                            from the parent follows, and what decided by the old answer decides again

import { kernel, touchCell, isTracking, trackCell } from "../reactive.js";
import { tmplOf, parentOf, forgetIn, forgetAt, type Handle } from "./store.js";
import { cellOf, write } from "./values.js";
import { ruleSetting, ruleSpecOf, readParentLast, sizeBranchCell, branchCellOf } from "./rules.js";
import { slotTaken } from "./place-pass.js";
import { extentRule, axisAssigned } from "./extent.js";
import { wroteByScript } from "./wrote.js";
import type { RuleSpec, Template } from "./template.js";

const GEOMETRY: ReadonlySet<string> = new Set(["x", "y", "width", "height"]);

/** The attributes a State of the view's sets now. */
const STATED: (Set<string> | undefined)[] = [];
forgetAt(STATED);
export function stateSets(h: Handle, attr: string, on: boolean): void {
  if (on) (STATED[h] ??= new Set()).add(attr); else STATED[h]?.delete(attr);
}
export const setByState = (h: Handle, attr: string): boolean => STATED[h]?.has(attr) === true;
/** Does the program state it: in the source, or by a State applied now? */
export const stated = (h: Handle, attr: string): boolean => tmplOf[h]!.written.has(attr) || setByState(h, attr);

/** Has the program set it at run time — a script's assignment, or a State applied now? */
export const programSet = (h: Handle, attr: string): boolean => wroteByScript(h, attr) || setByState(h, attr);

/** Could a view of `t` take its `size` from its parent's — written so, or by a State of its own? */
const MAY_TAKE = new WeakMap<Template, Record<string, boolean>>();
export function mayTakeFromParent(t: Template, size: string): boolean {
  let m = MAY_TAKE.get(t);
  if (m === undefined) MAY_TAKE.set(t, (m = {}));
  const takes = (r: { attr: string; kind: string; fromParent?: true }): boolean => r.attr === size && (r.kind === "percent" || r.fromParent === true);
  return m[size] ??= t.rules.some(takes) || t.members.some((x) => x.family === "state" && x.t.overrides.some(takes));
}

/** `h`'s natural `attr` arrived (a picture's size): written, or — a State standing over it — kept for
 *  when the State lifts. */
export function writeNatural(h: Handle, attr: string, v: unknown): void {
  (NATURAL[h] ??= {})[attr] = v;
  if (setByState(h, attr)) keepUnder(h, attr, v); else write(h, attr, v);
}
/** What `h`'s `attr` will be when the State that sets it lifts. */
export function keepUnder(h: Handle, attr: string, v: unknown): void { UNDER?.(h, attr, v); }
const NATURAL: (Record<string, unknown> | undefined)[] = [];
forgetAt(NATURAL);
/** What `h`'s `attr` is when nothing sets it: its natural size, where it has one, else its class's default. */
export const unset = (h: Handle, attr: string): unknown => NATURAL[h]?.[attr] ?? tmplOf[h]!.cls.attrs[attr]?.def ?? 0;
// eslint-disable-next-line no-var
var UNDER: ((h: Handle, attr: string, v: unknown) => void) | null | undefined;
export function provideUnder(f: (h: Handle, attr: string, v: unknown) => void): void { UNDER = f; }

/** `h`'s `attr` is `v` from now on beneath the States that set it now, whatever computed it (true), or no
 *  State does (false: it is the caller's to write). */
// eslint-disable-next-line no-var
var SEATED: ((h: Handle, attr: string, v: unknown) => boolean) | undefined;
export function provideSeated(f: (h: Handle, attr: string, v: unknown) => boolean): void { SEATED = f; }
/** What an instance names for good, over the States of its own that would set it (engine/adjust.ts). */
export const PINNED = new Map<Handle, ReadonlySet<string>>();
forgetIn(PINNED);
export const pinned = (h: Handle, attr: string): boolean => PINNED.size > 0 && PINNED.get(h)?.has(attr) === true;
export const seatUnder = (h: Handle, attr: string, v: unknown): boolean => SEATED?.(h, attr, v) === true;

/** Told when a State or an assignment takes or gives back any attribute, a size or not (classes/animator.ts). */
// eslint-disable-next-line no-var
var HANDED: ((h: Handle, attr: string) => void) | undefined;
export function provideHanded(f: (h: Handle, attr: string) => void): void { HANDED = f; }
/** The State that sets `h`'s `attr` now, setting it again (classes/state.ts). */
// eslint-disable-next-line no-var
var RESTATE: ((h: Handle, attr: string) => void) | undefined;
export function provideRestate(f: (h: Handle, attr: string) => void): void { RESTATE = f; }
export function restate(h: Handle, attr: string): void { RESTATE?.(h, attr); }

export const setterRule = (h: Handle, attr: string): number => ruleSetting(h, attr);
export function setterSpec(h: Handle, attr: string): RuleSpec | null {
  const id = setterRule(h, attr);
  return id < 0 ? null : ruleSpecOf(id);
}

export function fromParent(h: Handle, attr: string): boolean {
  const id = setterRule(h, attr);
  if (id < 0) return false;
  const s = ruleSpecOf(id);
  if (s === null) return false;
  return s.kind === "percent" || s.kind === "align" || (s.kind === "body" && s.fromParent === true && (s.branches !== true || readParentLast(id)));
}
/** The same, for a measure of the parent's content: asked again when the answer turns. */
export function fromParentHeard(h: Handle, attr: string): boolean {
  if (isTracking() && mayTurn(h, attr)) trackCell(sizeBranchCell(h));
  return fromParent(h, attr);
}
/** Can what sets it change, or turn, while the program runs — a State that sets it, a formula with branches,
 *  a class's own value, which an assignment replaces? */
function mayTurn(h: Handle, attr: string): boolean {
  const t = tmplOf[h]!;
  return t.rules.some((r) => r.attr === attr && (r.kind === "body" ? r.branches === true || r.yielding : r.kind === "percent" || r.kind === "align" ? r.yielding : false)) || t.members.some((m) => m.family === "state" && m.t.overrides.some((o) => o.attr === attr));
}

export function ownSize(h: Handle, size: "width" | "height"): boolean {
  return stated(h, size) || setterRule(h, size) >= 0 || slotTaken(h, size) || (wroteByScript(h, size) && extentRule(h, size) < 0) || axisAssigned(h, size);
}

// (hoisted: layout.ts, in the import cycle, registers while this module is still loading)
// eslint-disable-next-line no-var
var MOVED: ((h: Handle, attr: string, why: Moved) => void)[] | undefined;
/** Told when what sets `h`'s size changes hands (layout.ts: a stack aligns, and a reversed one mirrors,
 *  within the room its view has of its own). */
export function onSetterMoved(f: (h: Handle, attr: string, why: Moved) => void): void { (MOVED ??= []).push(f); }

/** Who moved it: the `program` (a State, an assignment), its parent's `layout` (taken, given back), or
 *  its own formula, `turned` to its other branch. */
export type Moved = "program" | "layout" | "turned";
export function setterMoved(h: Handle, attr: string, why: Moved = "program"): void {
  if (why === "program") HANDED?.(h, attr);
  if (!GEOMETRY.has(attr)) return;
  const cell = cellOf(h, attr), K = kernel();
  if (cell >= 0) {
    // (the kernel finds the mark through the rule that owns the cell — engine rules own none otherwise)
    const on = !slotTaken(h, attr) && fromParent(h, attr);
    let o = K.owner(cell);
    if (o === -1 && on) { o = setterRule(h, attr); K.own(cell, o); }
    if (o >= 0) K.setPercent(o, on);
  }
  const b = branchCellOf(h);
  if (b >= 0) touchCell(b);
  const p = parentOf[h];
  if (p >= 0) for (const size of ["width", "height"] as const) { if ((attr === "x" || attr === "width") !== (size === "width")) continue; const e = extentRule(p, size); if (e >= 0) K.invalidate(e); }
  if (MOVED !== undefined) for (const f of MOVED) f(h, attr, why);
}
