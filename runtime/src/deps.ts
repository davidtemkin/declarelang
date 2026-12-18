// deps — carry the compiler's extracted constraint dependencies (read-paths,
// docs/system-design/constraints.md §5) across the SOURCE-STRING channel to the runtime.
//
// The precompiled (declarec) path attaches deps straight onto the program AST
// (`attr.value.deps`), so they ride in the serialized program. The dev / live
// path ships resolved SOURCE that the browser re-parses, so deps can't ride in
// the program object — they travel as a parallel walk-order list and are zipped
// back on after parse. Extraction needs the TS toolchain (compiler-side); APPLY
// needs nothing but field-setting, so it lives here in the zero-dep runtime.
//
// serialize (compiler side) and apply (runtime side) BOTH iterate through
// `forEachCodeValue`, so their indices align by construction — the browser
// re-parses the identical resolved source into the identical structure.

import type { Program, Element } from "./parser.js";

/** A `{ }` code value, with the compiler's extracted deps (and kernel bytecode)
 *  optionally attached. */
type WithDeps = { kind: "code"; src: string; deps?: readonly string[]; expr?: string; uses?: number };

/** In the walk-order list a body's kernel bytecode rides as one more entry,
 *  marked; on the program it is the code value's own `expr`. */
const EXPR_ENTRY = "=E";
/** …and what the body uses (compiler dep-extract.ts bodyUses: its view as a value, the clock, …), as
 *  one more entry, its bits in decimal. */
const USES_ENTRY = "=U";

/** Every `{ }` code value in a program, in a FIXED order: the root subtree then
 *  each class body; within an element, attributes, then computed decl defaults,
 *  then children (pre-order). The one iteration order serialize/apply share. */
export function forEachCodeValue(program: Program, fn: (v: WithDeps) => void): void {
  const walk = (el: Element): void => {
    for (const a of el.attrs) if (a.value.kind === "code") fn(a.value as WithDeps);
    for (const d of el.decls) if (d.def && d.def.kind === "code") fn(d.def as WithDeps);
    for (const c of el.children) walk(c);
  };
  walk(program.root);
  for (const c of program.classes) walk(c.body);
}

/** Collect each code value's attached deps in walk order (compiler side, after
 *  annotation). Empty arrays hold the position for un-annotated / residue slots. */
export function serializeDeps(program: Program): string[][] {
  const out: string[][] = [];
  forEachCodeValue(program, (v) => {
    const l = v.deps ? (v.expr !== undefined ? [...v.deps, EXPR_ENTRY + v.expr] : [...v.deps]) : [];
    if (v.uses !== undefined) l.push(USES_ENTRY + v.uses);
    out.push(l);
  });
  return out;
}

/** Zip a walk-order dep list back onto a freshly-parsed program (runtime side).
 *  Additive: a missing/empty entry leaves the slot on the tracking fallback. */
export function applyDeps(program: Program, list: readonly (readonly string[])[]): void {
  let i = 0;
  forEachCodeValue(program, (v) => {
    let d = list[i++];
    if (!d || d.length === 0) return;
    const u = d.find((x) => x.startsWith(USES_ENTRY));
    if (u !== undefined) { v.uses = Number(u.slice(USES_ENTRY.length)); d = d.filter((x) => x !== u); if (d.length === 0) return; }
    const e = d.find((x) => x.startsWith(EXPR_ENTRY));
    if (e === undefined) { v.deps = d; return; }
    v.deps = d.filter((x) => x !== e);
    v.expr = e.slice(EXPR_ENTRY.length);
  });
}
