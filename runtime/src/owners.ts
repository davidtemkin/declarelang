// owners — the programs running on a page, and what each still holds
// (docs/system-design/memory.md: every allocation has an owner).
//
// The page's own program is owner 0; every program built after it — an island's
// tenant, a preview, the Inspector — gets a number of its own, recorded here
// against its root and nowhere else. What belongs to a program is
// what its tree holds: its views, their slot blocks, the rules its nodes hold.
// That is found from the tree when someone asks (a report, the sweep), so nothing
// is tagged as it is made and nothing on a hot path pays for ownership.
//
// When a hosted program is discarded, its teardown frees what it made; the sweep
// here then frees whatever the teardown missed — the rules its nodes still hold,
// the slot blocks its views still hold — found by walking up from each to its
// root, which a discarded subtree keeps. A debug build says what it found, since
// a correct teardown leaves nothing to sweep.
//
// This module ships with every build: the counters and the sweep are the
// allocator's. The report a program reads (runtime-metrics.ts) ships only where named.

import { eachRule } from "./reactive.js";
import { sweepBlocksUnder, blockCellsOf } from "./attributes.js";
import { onDiscard, type Node } from "./node.js";
import { View } from "./view.js";
import { timeHost } from "./wallclock.js";

/** A program on the page: its root, the name it goes by, when it started. */
export interface OwnedProgram { readonly owner: number; readonly root: Node; readonly name: string; readonly startedAt: number }

const PROGRAMS = new Map<number, OwnedProgram>();
const BY_ROOT = new Map<Node, number>();
let nextOwner = 0;   // the page's first program is 0

/** Record a built program under the next number; however it ends — disposeApp,
 *  or a plain discard — the registry lets it go. */
export function registerProgram(root: Node, name: string): void {
  const owner = nextOwner++;
  PROGRAMS.set(owner, { owner, root, name, startedAt: timeHost().now() });
  BY_ROOT.set(root, owner);
  onDiscard(root, () => { PROGRAMS.delete(owner); BY_ROOT.delete(root); });
}

export function programOf(owner: number): OwnedProgram | undefined { return PROGRAMS.get(owner); }
/** The program a tree's root is (0, the page's, for a root that is none). */
export function ownerOfRoot(root: Node): number { return BY_ROOT.get(root) ?? 0; }
/** Every program on the page, the page's own first. */
export function programs(): OwnedProgram[] {
  return [...PROGRAMS.values()].sort((a, b) => a.owner - b.owner);
}

/** The node a rule belongs to, when it says. */
function nodeOf(c: { owner: object | null; slot: { node: object } | null }): { $root?: object } | null {
  return (c.owner ?? c.slot?.node ?? null) as { $root?: object } | null;
}

/** What the tree under `root` holds now, in the units a report converts to
 *  bytes: its views, the cells of their slot blocks, and the rules its nodes hold. */
export function holdingsUnder(root: Node): { views: number; cells: number; rules: number } {
  let views = 0;
  const visit = (n: Node): void => { if (n instanceof View) views++; for (const c of n.children) visit(c); };
  visit(root);
  let rules = 0;
  eachRule((c) => { if (nodeOf(c)?.$root === root) rules++; });
  return { views, cells: blockCellsOf(root), rules };
}
/** What a program holds now (zeros for one that has gone). */
export function holdingsOf(owner: number): { views: number; cells: number; rules: number } {
  const p = PROGRAMS.get(owner);
  return p === undefined ? { views: 0, cells: 0, rules: 0 } : holdingsUnder(p.root);
}

/** After a hosted program's discard (`root`, the App it was): free what its tree
 *  still holds. Returns what was left, which a correct teardown makes zero. */
export function sweepProgram(root: Node): { views: number; rules: number } {
  const views = sweepBlocksUnder(root);
  const left: { dispose(): void }[] = [];
  eachRule((c) => { if (nodeOf(c)?.$root === root) left.push(c); });
  for (const c of left) c.dispose();
  const debug = typeof __DECLARE_PRODUCTION__ === "undefined" || !__DECLARE_PRODUCTION__;
  if (debug && (views > 0 || left.length > 0)) {
    console.warn(`[Declare] a discarded program left ${views} view block(s) and ${left.length} rule(s) its teardown did not free; they are freed now (memory.md: the sweep)`);
  }
  return { views, rules: left.length };
}
