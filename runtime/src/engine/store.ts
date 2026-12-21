// engine/store — every view and node, by handle.
//
// A handle is an integer. What a handle IS lives in a few parallel tables, indexed by it:
//
//   tmplOf[h]   its template (template.ts): its class, its slot layout, its rules, its children
//   parentOf[h] the handle it belongs to; -1 for a root
//   kids[h]     its child views, in order (a list's rows included)
//   base[h]     where its block of kernel cells starts: attribute `name` of a view is the cell
//               `base[h] + tmplOf[h].slots.index[name]` (describe.ts)
//   croot[h]    its classroot: the instance whose class body wrote it (-1: none)
//   side[h]     its values that are not numbers (strings, records, lists), by attribute name
//   named[h]    the members its scope names (`app.rows`): for a classroot, each named element its
//               bodies wrote, by name (build.ts fills it)
//
// Nothing else is kept per handle here. A concern that needs more (a list's rows, a spring's
// motion, a script-facing object) keeps its own table in its own module and clears it on
// discard (build.ts calls each module's `forget`).
//
// Handles are reused: a discarded handle goes on a free list, and its tables are reset when it
// is taken again. A table reader always checks `tmplOf[h] !== undefined` (alive) when a handle
// may have outlived its view.

import { provideCellOwner, provideCellFresh } from "../reactive.js";
import type { Template } from "./template.js";

export type Handle = number;

export const tmplOf: (Template | undefined)[] = [];
export const parentOf: Handle[] = [];
export const kids: Handle[][] = [];
export const base: number[] = [];
export const croot: Handle[] = [];
export const side: (Record<string, unknown> | null)[] = [];
export const named: (Record<string, Handle> | null)[] = [];
/** Its own named children and members (`this._run.cap` reaches `_run`'s child `cap`): a named
 *  element is reachable from the view it sits in as well as from its scope. */
export const ownNamed: (Record<string, Handle> | null)[] = [];

/** A leaf's child list: shared, never written (a view gets its own list when it first has a child). */
export const NO_KIDS: readonly Handle[] = Object.freeze([]);

const free: Handle[] = [];
let next = 0;

/** A new handle for `t`, under `parent`, its block at `cellBase`. */
/** Every class an instance has been made of (tooling: the boot check's classes never built). */
export const MADE_CLASSES = new Set<Template["cls"]>();

export function takeHandle(t: Template, parent: Handle, cellBase: number, classroot: Handle): Handle {
  const h = free.length > 0 ? free.pop()! : next++;
  MADE_CLASSES.add(t.cls);
  tmplOf[h] = t;
  parentOf[h] = parent;
  kids[h] = NO_KIDS as Handle[];
  base[h] = cellBase;
  croot[h] = classroot;
  side[h] = null;
  named[h] = null;
  ownNamed[h] = null;
  return h;
}

/** Give `h` back: its tables are emptied, and it is taken again by a later `takeHandle`. */
export function releaseHandle(h: Handle): void {
  // (a name that reached it — in a scope above it: its parent, a class root, a State's — reaches
  // nothing now; left, it would reach the next view given this handle)
  unname(h, parentOf[h]); unname(h, croot[h]);
  tmplOf[h] = undefined;
  PAINTS_IN[h] = undefined;
  STACKS[h] = undefined;
  EARLY[h] = undefined;
  parentOf[h] = -1;
  kids[h] = NO_KIDS as Handle[];
  croot[h] = -1;
  side[h] = null;
  named[h] = null;
  ownNamed[h] = null;
  free.push(h);
}

function unname(h: Handle, from: Handle): void {
  for (let a = from; a >= 0 && tmplOf[a] !== undefined; a = parentOf[a]) {
    const n = named[a], o = ownNamed[a];
    if (n !== null && n !== undefined) for (const k in n) if (n[k] === h) delete n[k];
    if (o !== null && o !== undefined) for (const k in o) if (o[k] === h) delete o[k];
  }
}

/** The view each view paints in when that is not its parent (View.paintsIn), or undefined: a
 *  view painting elsewhere is no part of its parent's arrangement or its size from its children. */
export const PAINTS_IN: (Handle | undefined)[] = [];
export const paintsElsewhere = (h: Handle): boolean => PAINTS_IN[h] !== undefined;

/** Each view's id in the kernel's view table (build.ts), -1 once it is gone. */
export const VIEW_ID: number[] = [];
/** `h`'s id in the kernel's view table, or -1. */
export const viewIdOf = (h: Handle): number => VIEW_ID[h] ?? -1;

/** The subtrees being taken down now (build.ts discard), outermost first. */
export const GOING: Handle[] = [];
/** Is `h` in a subtree being taken down? */
export function going(h: Handle): boolean {
  if (GOING.length === 0) return false;
  for (let x = h; x >= 0; x = parentOf[x]) if (GOING.includes(x)) return true;
  return false;
}

/** The root of `h`'s tree (its program's App). */
export function rootOf(h: Handle): Handle {
  let r = h;
  while (parentOf[r] >= 0) r = parentOf[r];
  return r;
}

export function alive(h: Handle): boolean { return h >= 0 && tmplOf[h] !== undefined; }

/** `h`'s own child list, made on its first child (a leaf shares NO_KIDS). */
export function ownKids(h: Handle): Handle[] {
  let k = kids[h];
  if (k === NO_KIDS) kids[h] = k = [];
  return k;
}

/** A value of `h`'s that is not a number, set. */
export function setSideValue(h: Handle, name: string, v: unknown): void {
  (side[h] ??= {})[name] = v;
}

/** The handle each per-handle cell belongs to that is not in its block (a side value's watcher, its
 *  record cell, a provision, a pointer fact, its child list, its content size): what names a cell
 *  for a message or a tool, and finds the rule that computes a side value (rules.ts writerOf). Block
 *  cells answer by their block (values.ts ownerOfCell). */
const CELL_HANDLE = new Map<number, Handle>();
/** …and the attribute a side value's watcher watches (the others watch no attribute). */
const CELL_ATTR = new Map<number, string>();
provideCellOwner((cell, h) => { if (tmplOf[h] !== undefined) { ownCell(cell, h); CELL_WRITER?.(cell, h); } });
/** rules.ts: a dataset's data cell is written by the dataset's `contents` rule, when it has one. */
// eslint-disable-next-line no-var
var CELL_WRITER: ((cell: number, h: Handle) => void) | undefined;
export function provideCellWriter(f: (cell: number, h: Handle) => void): void { CELL_WRITER = f; }
export function ownCell(cell: number, h: Handle, attr?: string): number { CELL_HANDLE.set(cell, h); if (attr !== undefined) CELL_ATTR.set(cell, attr); else CELL_ATTR.delete(cell); return cell; }
// (a cell given out again starts with no owner: reactive.ts freshCells)
provideCellFresh((cell) => { if (CELL_HANDLE.size > 0) { CELL_HANDLE.delete(cell); CELL_ATTR.delete(cell); } });
export function disownCell(cell: number): void { CELL_HANDLE.delete(cell); CELL_ATTR.delete(cell); }
export function cellHandle(cell: number): Handle { return CELL_HANDLE.get(cell) ?? -1; }
export function cellAttr(cell: number): string | undefined { return CELL_ATTR.get(cell); }

/** The cells a view keeps that are none of its attributes' — a Dataset's `value`, held in its store —
 *  by name, for the tools that name what changed (bridge.ts ENGINE_NAMING; a Dataset's module gives
 *  them, when it is in the build). */
let HELD_CELLS: ((h: Handle) => Iterable<[string, number]> | undefined) | null = null;
/** How many rows a view's windowed list holds now (-1: it windows none) — the window's answer
 *  (engine/window.ts), when it is in the build, for RuntimeMetrics' count of virtualized lists. */
let WINDOW_ROWS: ((h: Handle) => number) | null = null;
export function provideWindowRows(f: (h: Handle) => number): void { WINDOW_ROWS = f; }
export const windowRows = (h: Handle): number => (WINDOW_ROWS === null ? -1 : WINDOW_ROWS(h));
export function provideHeldCells(f: typeof HELD_CELLS): void { HELD_CELLS = f; }
export const heldCellsOf = (h: Handle): Iterable<[string, number]> | undefined => HELD_CELLS?.(h);

/** The modules that keep a table by handle, told when one is discarded (build.ts discard). Kept
 *  here, in a module that imports nothing, so any module can register as it loads. */
const FORGET: ((h: Handle) => void)[] = [];
export function onForget(f: (h: Handle) => void): void { FORGET.push(f); }
export function forgetEverywhere(h: Handle): void { for (const f of FORGET) f(h); }

/** Attributes a view was given, with a host write, before it was first shown, that its show would not
 *  write of itself — a number its template does not name (a State's override, a Spring's first
 *  target): values.ts write records them, the show writes them (build.ts realize). */
export const EARLY: (Set<string> | undefined)[] = [];

/** The view each plain SimpleLayout member's kernel stack arranges (layout.ts install), and what
 *  arranges it again when the member's axis, alignment or reversal is written (values.ts write):
 *  the stack baked the first two in, and reads the third only where it was installed to. */
export const STACKS: (Handle | undefined)[] = [];
export const RESTACK: ((view: Handle, member: Handle, name: string) => void)[] = [];

/** What re-links a view whose extension moved (values.ts ownExtension; registered by layout.ts and
 *  extent.ts, which load before values.ts finishes in the import cycle). */
export const EXT_MOVED: ((h: Handle) => void)[] = [];
