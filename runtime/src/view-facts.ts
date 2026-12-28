// view-facts — what the runtime's services ask of the runtime that holds the program's views.
//
// The services — focus, keys, overlays and outside presses, the clipboard, dropped files, commands,
// semantics, tooltips — sit above the runtime. They work on the program's views as script sees them
// (a view's attributes, `parent`, `children`, `$root`), and ask the runtime only the few things
// script cannot: whether a thing is a view, which of its attributes the program sets, a provided
// value, its place in a list, a name for a message; and they fire a view's handlers. The runtime
// (engine/facts.ts) gives the answers once, at boot.
//
// The other direction is here too: a service registers a hook (what focus does when a view goes,
// what a key no handler took does), and the runtime calls it at that moment.

import type { View } from "./view-types.js";

/** A view or node as the services hold it: the program's own object for it. */
export type ViewObject = object;

export interface ViewFacts {
  /** Is `n` one of the program's views (not a node without a view, not a value)? */
  isView(n: unknown): boolean;
  /** Is `n` one of the program's nodes (a view or not)? */
  isNode(n: unknown): boolean;
  /** Run `n`'s handler for `event` (`"focus"` runs `onFocus`), if it has one, with `args`. */
  fire(n: ViewObject, event: string, args: readonly unknown[]): void;
  /** Has `n` a handler of its own for `event` (its program's or a library class's, not View's)? */
  handles(n: ViewObject, event: string): boolean;
  /** A name for `n` in a message: its path from the App (`app.list.row`). */
  label(n: ViewObject): string;
  /** Call `fn` when `n` is discarded. */
  onDiscard(n: ViewObject, fn: () => void): void;
  /** Does the program set `name` on `v` — written where it is declared, by a rule, or by script? */
  isSet(v: ViewObject, name: string): boolean;
  /** Is `v`'s `name` computed by a rule (an author's, or a layout arranging it)? Then the rule's
   *  owner — `arrangedBy` names a layout that sets it — else null. */
  ownerOf(v: ViewObject, name: string): { arrangedBy?: string | null } | null;
  /** The value of provided `name` at `v` (its own, or its nearest provider's), read tracked when
   *  `tracked`, else `dflt`. */
  provided(v: ViewObject, name: string, tracked: boolean, dflt: unknown): unknown;
  /** `v`'s place in its list (tracked), or -1: not a list's row. */
  rowIndex(v: ViewObject): number;
  /** How many records `v`'s own lists hold (every record, built as a row or not), or null: it has
   *  no list. */
  listed(v: ViewObject): number | null;
  /** The name `n` was declared with (`row: Row [ … ]`), or null: it has none. */
  named(n: ViewObject): string | null;
  /** On the DOM: `v`'s element, and the element that holds its focus (a link's <a>), and its
   *  annotations written there. Absent: the view's own surface answers (the object model's). */
  element?(v: ViewObject): HTMLElement | null;
  focusElement?(v: ViewObject): HTMLElement | null;
  setSemantics?(v: ViewObject, attrs: Readonly<Record<string, string>> | null): void;
}

const NONE: ViewFacts = {
  isView: () => false, isNode: () => false, fire: () => {}, handles: () => false, label: () => "?", onDiscard: () => {},
  isSet: () => false, ownerOf: () => null, provided: (_v, _n, _t, d) => d, rowIndex: () => -1, listed: () => null, named: () => null,
};
let F: ViewFacts = NONE;
/** The runtime gives its answers (once, at boot). */
export function provideViewFacts(f: ViewFacts): void { F = f; }

export const isView = (n: unknown): n is View => F.isView(n);
export const isNode = (n: unknown): boolean => F.isNode(n);
export const fireEvent = (n: ViewObject, event: string, ...args: unknown[]): void => F.fire(n, event, args);
export const handles = (n: ViewObject, event: string): boolean => F.handles(n, event);
export const nodeLabel = (n: ViewObject): string => F.label(n);
export const authoredNameOf = (n: ViewObject): string | null => F.named(n);
export const onDiscard = (n: ViewObject, fn: () => void): void => F.onDiscard(n, fn);
export const isSet = (v: ViewObject, name: string): boolean => F.isSet(v, name);
export const ownerOf = (v: ViewObject, name: string): { arrangedBy?: string | null } | null => F.ownerOf(v, name);
export const providedRead = (v: ViewObject, name: string, tracked: boolean, dflt: unknown): unknown => F.provided(v, name, tracked, dflt);
export const readRowIndex = (v: ViewObject): number => F.rowIndex(v);
export const recordsListed = (v: ViewObject): number | null => F.listed(v);
type Surfaced = { $surface?: { element?: HTMLElement; linkEl?: HTMLElement | null; setSemantics?: (a: Readonly<Record<string, string>> | null) => void } | null };
/** `v`'s element on the DOM, or null. */
export const elementOfView = (v: ViewObject): HTMLElement | null => (F.element !== undefined ? F.element(v) : (v as Surfaced).$surface?.element ?? null);
/** The element that holds `v`'s DOM focus: the <a> a link view is read through, else its own. */
export const focusElementOfView = (v: ViewObject): HTMLElement | null => (F.focusElement !== undefined ? F.focusElement(v) : (v as Surfaced).$surface?.linkEl ?? elementOfView(v));
/** Write `v`'s annotations (its role, name, states) on its element. */
export const writeSemantics = (v: ViewObject, attrs: Readonly<Record<string, string>> | null): void => {
  if (F.setSemantics !== undefined) F.setSemantics(v, attrs); else (v as Surfaced).$surface?.setSemantics?.(attrs);
};

/** Is `v` a list's row? */
export const isReplica = (v: ViewObject): boolean => F.rowIndex(v) >= 0;

/** `v`'s parent when that is a view (else null): the walk most services make up the tree. */
export function viewParent<V extends ViewObject>(v: V): V | null {
  const p = (v as { parent?: unknown }).parent;
  return isView(p) ? (p as V) : null;
}

// ── hooks: a service's, called by the runtime ────────────────────────────────────────────────

/** Focus: a view is about to be discarded (the runtime calls `focusLeaving` first). */
let focusDiscard: ((v: View) => void) | null = null;
export function setFocusDiscardHook(fn: (v: View) => void): void { focusDiscard = fn; }
export function focusLeaving(v: View): void { focusDiscard?.(v); }

/** Focus: the default for a key no handler of the view took (the base `onKeyDown`). */
let keyDefault: ((v: View, e: unknown) => void) | null = null;
export function setKeyDefaultHook(fn: (v: View, e: unknown) => void): void { keyDefault = fn; }
export function keyDefaulted(v: View, e: unknown): void { keyDefault?.(v, e); }

/** Semantics: annotate a view that was shown (its role, name and state, for assistive technology). */
let annotator: ((v: View) => void) | null = null;
export function provideAnnotator(fn: (v: View) => void): void { annotator = fn; }
export function annotate(v: View): void { annotator?.(v); }

// ── focus facts: noted by the focus service, read by the runtime ─────────────────────────────

/** Where focus is (the runtime's `focused` and `containsFocus` facts follow it). */
let focusedNote: (now: View | null, byKeyboard: boolean) => void = () => {};
export function provideFocusedNote(fn: (now: View | null, byKeyboard: boolean) => void): void { focusedNote = fn; }
export function noteFocused(now: View | null, byKeyboard = false): void { focusedNote(now, byKeyboard); }

/** The focus outline's geometry (the App's `focusGeometry`). */
let geometryNote: (g: { readonly root?: unknown } | null) => void = () => {};
export function provideGeometryNote(fn: (g: { readonly root?: unknown } | null) => void): void { geometryNote = fn; }
export function noteFocusGeometry(g: { readonly root?: unknown } | null): void { geometryNote(g); }

/** Focus asks to be told when the outline's geometry is first wanted. */
let geometryDemand: (() => void) | null = null;
export function provideGeometryDemand(fn: () => void): void { geometryDemand = fn; }
export function geometryWanted(): void { if (geometryDemand !== null) { const w = geometryDemand; geometryDemand = null; w(); } }

/** Is a view drawn: shown, or still on its way out? `visible` reads as what the program last asked for,
 *  so one that is leaving (engine/exit.ts) reads false while it is still on screen; what lays out,
 *  hit-tests, walks the focus or reads the screen asks this. */
export const drawn = (v: { visible?: unknown; exiting?: unknown }): boolean => v.visible === true || v.exiting === true;
/** Does a view itself hide what it holds: neither shown nor on its way out? (A node of no `visible` hides nothing.) */
export const hiddenView = (v: object): boolean => (v as { visible?: unknown }).visible === false && (v as { exiting?: unknown }).exiting !== true;
