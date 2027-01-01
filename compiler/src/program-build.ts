// program-build — from a compiled (source-to-source) result to the PROGRAM the
// runtime instantiates: the parse of the merged source, the structural check,
// the extracted dependencies zipped on, the used-class set, and the
// trusted stamp. This is the tail every program-shaped build shares — the
// declarec CLI in Node (declarec.ts) and the in-browser compiler
// (compile-browser.ts compileProgram) — so a live edit on a static host lands
// as the same artifact a deploy ships, and the runtime's parser is never
// needed on the far side of a compile. Browser- and server-usable: it reads
// no files and owns no bundler.

import type { Closure } from "./closure.js";
import { applyDeps, forEachCodeValue } from "../../runtime/dist/deps.js";
import { applyLinks, forEachElement } from "../../runtime/dist/links.js";
import { freeIdentifiers } from "./free-idents.js";
import type { Compiled } from "./compile.js";
import { parseProgram, type Program, type Element } from "../../runtime/dist/parser.js";
import { resolveIncludes, NO_INCLUDES, referencedClassNames } from "../../runtime/dist/include.js";
import { REGISTRY_NAMES } from "../../runtime/dist/registry.js";
import { check } from "../../runtime/dist/check.js";
import { withLiteralSink } from "../../runtime/dist/value.js";
import { LiteralValues, lowerLiterals } from "./lower-literals.js";
import { routeProgram } from "../../runtime/dist/route.js";
import { programFacts, type ProgramFacts } from "./capabilities.js";
import { toDiagnostic, renderReport, type Diagnostic } from "../../runtime/dist/diagnostics.js";
import { DeclareError } from "../../runtime/dist/errors.js";

export interface ProgramBuild {
  /** The instantiate-ready program, or null when the source did not compile. */
  program: Program | null;
  errors: readonly DeclareError[];
  warnings: readonly DeclareError[];
  /** The unified structured view + its rendered form, threaded VERBATIM from
   *  the one compile() result (Compiled.diagnostics/report) — the CLI prints
   *  `report`; nothing here re-renders. */
  diagnostics: readonly Diagnostic[];
  report: string;
  /** The compile's dependency closure (closure.ts): the main file, every
   *  include, every auto-included library file, plus the frozen build props —
   *  THE freshness fact a cache checks (isUpToDate) to decide whether this
   *  build is still current. Present even on failure (a failed compile's
   *  closure says what to watch to retry). Absent when the compile was not
   *  tracked. */
  closure?: Closure;
  /** The built-in class NAMES this app can instantiate — the used-set a
   *  production build keeps (∩ the runtime registry), dropping every other
   *  class module (rich-text, etc.). Empty when the source did not compile. */
  usedClasses: readonly string[];
  /** What the program reaches, read from it AS WRITTEN (capabilities.ts
   *  programFacts), before its literals become values — present when asked for
   *  (a production build decides what it carries from these). */
  facts?: ProgramFacts;
  /** Literals shipped as written because the compile could not ship their value
   *  (lower-literals.ts), with why — each keeps the runtime's parsers aboard. */
  unlowered?: ReadonlyArray<{ pos: unknown; why: string }>;
}

/** A class named as a value in a compiled body (compile.ts writes `$classes.Name`). */
const CLASS_VALUE = /\$classes\.([A-Za-z_$][\w$]*)/g;
/** A name a `classFor` body was lowered to (compile.ts writes the class as a string). */
const STRING_NAME = /["'`]([A-Za-z_$][\w$]*)["'`]/g;


/** The island programs a program names: an `AppIsland` (or a subclass) whose
 *  `program` is a literal, or a `{ }` choosing among names it writes, plus
 *  `ship [ islands = … ]` for one it computes. The one reading: what the program
 *  may mount, on any page (Program.permittedIslands), and what a production build
 *  compiles ahead (tools/declarec.mjs). True: the program says it is a program;
 *  false: a string in such a `{ }`, which may be there to be compared with. */
export function islandPrograms(program: Program): Map<string, boolean> {
  const names = new Map<string, boolean>((program.ship?.islands ?? []).map((n) => [n, true]));
  // (a live-edit channel, `__raw__`, is the host's to fill)
  const add = (n: string, said: boolean): void => { if (n !== "" && !n.startsWith("__")) names.set(n, said || names.get(n) === true); };
  const bases = new Map(program.classes.map((c) => [c.name, c.base]));
  const isIsland = (tag: string): boolean => {
    const seen = new Set<string>();
    for (let t: string | null | undefined = tag; t !== null && t !== undefined && !seen.has(t); t = bases.get(t)) {
      if (t === "AppIsland") return true;
      seen.add(t);
    }
    return false;
  };
  const walk = (el: Element): void => {
    if (isIsland(el.tag)) {
      const v = el.attrs.find((x) => x.name === "program")?.value as { kind?: string; value?: unknown } | undefined;
      if ((v?.kind === "string" || v?.kind === "value") && typeof v.value === "string") add(v.value, true);
      // a `{ }` choosing among names it writes (`{ open ? "player" : "" }`) names each
      if (v?.kind === "code") for (const m of String((v as { src?: string }).src ?? "").matchAll(/["'`]([^"'`$\\]+)["'`]/g)) add(m[1], false);
    }
    for (const c of el.children) walk(c);
  };
  walk(program.root);
  for (const c of program.classes) walk(c.body);
  return names;
}

/** The class NAMES a program may instantiate: its STATIC tree references
 *  (tags + class bases) ∪ any class a `{ }` body names as a value (`new
 *  Markdown()`, `v instanceof Card`, `const C = Video`: the compile writes each as
 *  `$classes.Name`, read here from the compiled text) ∪ the classes a `classFor`
 *  body picks (lowered to their names as strings) ∪ the explicit `use [ … ]`
 *  keep-list. (A rich text's inline views are classes its `tagViews` map names
 *  as values, so they are in the second set.)
 *  Sound because Declare has no reflective new-by-value: every construction path
 *  is a compile-time literal, so this set is complete (create-by-STRING — an
 *  `iconLeft = "DeleteIcon"`, a fetched document — is what `use` covers). The
 *  scan vocabulary is the built-in registry plus the program's own class names,
 *  so only real class identifiers count — `Math`, `console`, locals, etc.
 *  are ignored, and a name shadowed by a local is (correctly) not free. */
export function usedClassNames(program: Program): string[] {
  const classNames = new Set(program.classes.map((c) => c.name));
  const vocab = new Set<string>([...REGISTRY_NAMES, ...classNames]);
  const used = new Set<string>(referencedClassNames(program));
  for (const name of program.uses) used.add(name);
  const scan = (src: string, expression: boolean, params: readonly string[]): void => {
    for (const m of src.matchAll(CLASS_VALUE)) if (vocab.has(m[1])) used.add(m[1]);
    const ids = freeIdentifiers(src, { expression, bound: [...params] });
    if (ids === null) return; // unparseable body — the checker owns that error
    for (const id of ids) if (vocab.has(id.name)) used.add(id.name);
  };
  const walk = (el: Element): void => {
    for (const a of el.attrs) if (a.value.kind === "code") {
      scan(a.value.src, true, []);
      if (a.name === "classFor") for (const m of a.value.src.matchAll(STRING_NAME)) if (vocab.has(m[1])) used.add(m[1]);
    }
    for (const d of el.decls) if (d.def?.kind === "code") scan(d.def.src, true, []);
    for (const m of el.methods) scan(m.body, false, m.params.map((p) => p.name));
    for (const c of el.children) walk(c);
  };
  walk(program.root);
  for (const cls of program.classes) walk(cls.body);
  return [...used];
}

/** Every source-position key the parse tree carries — `pos` everywhere, plus
 *  the named companions (`typePos` on a declaration, `bodyPos` on a method,
 *  `basePos` on a class, `sourcePos` on a subscription, `ptypePos` on a
 *  parameter, `returnsPos` on a method's return type, `refPos` on a schema
 *  field's reference) and a script block's `span`. All exist only for the
 *  compile and its error messages, which a precompiled program never emits at
 *  runtime. */
const POS_KEYS = ["pos", "typePos", "bodyPos", "basePos", "sourcePos", "ptypePos", "returnsPos", "refPos", "span"] as const;

/** Recursively delete position keys. Mutates in place and returns the value. */
export function stripPos<T>(node: T): T {
  if (Array.isArray(node)) {
    for (const el of node) stripPos(el);
  } else if (node !== null && typeof node === "object") {
    for (const k of POS_KEYS) delete (node as Record<string, unknown>)[k];
    for (const k of Object.keys(node as Record<string, unknown>)) stripPos((node as Record<string, unknown>)[k]);
  }
  return node;
}

/** What only the tools and the checks read, off a program that ships without them: what each formula was
 *  found to read (`explain` names a rule's reads by it; the engine tracks as it runs), and the types of a
 *  method's parameters and of what it returns. */
export function stripTooling<T>(node: T): T {
  if (Array.isArray(node)) { for (const x of node) stripTooling(x); return node; }
  if (node === null || typeof node !== "object") return node;
  const o = node as Record<string, unknown>;
  if (o.kind === "code") delete o.deps;
  if (Array.isArray(o.params) && "body" in o) { delete o.returns; delete o.returnsNullable; for (const p of o.params as Record<string, unknown>[]) delete p.type; }
  for (const k of Object.keys(o)) stripTooling(o[k]);
  return node;
}

/** The compile's own tree, trimmed to what a shipped program carries: a code
 *  value with no extracted deps has none attached (an empty list is not "reads
 *  nothing" — the slot stays on tracking), and the navigation relation
 *  (`link`, links.ts) stays only when asked for — the crawler's input. */
function shipShape(program: Program, links: boolean): void {
  forEachCodeValue(program, (v) => { if (v.deps !== undefined && v.deps.length === 0) delete v.deps; });
  if (links) return;
  forEachElement(program, (el) => { delete el.link; });
}

/** The program-shaped tail of a compile: parse the resolved source into the
 *  program the runtime's `renderProgram` consumes, check what will ship, zip
 *  the extracted deps on, compute the used set, stamp it trusted, and (by
 *  default) strip positions. `c` is the ONE compile result (compileTracked,
 *  on either host); on any error `program` is null and `errors` carries every
 *  diagnostic (nothing is emitted). */
export async function programFromCompiled(c: Compiled & { closure?: Closure }, opts: { stripPos?: boolean; facts?: boolean; links?: boolean } = {}): Promise<ProgramBuild> {
  if (c.source === null) {
    return { program: null, errors: c.errors, warnings: c.warnings, diagnostics: c.diagnostics, report: c.report, closure: c.closure, usedClasses: [] };
  }
  // The program the compile built, deps already on its code values; a result
  // that crossed a boundary carries only text, so it is parsed and its
  // walk-order deps zipped back on. Includes are already inlined, so
  // NO_INCLUDES is a guard, not a resolver. The build consumes the tree.
  const built = c.program;
  const parsed = built ?? parseProgram(c.source);
  const { program, errors: incErrors } = await resolveIncludes(parsed, NO_INCLUDES, "");
  // Belt-and-suspenders: typecheck the program we will actually ship (the
  // resolved re-parse), so the emitted artifact is provably valid. A failure
  // here is OUR bug (compile() accepted what the re-check rejects), so the
  // structured view is composed the same way compile() composes its own.
  // The check also learns what each literal means: the runtime's coercion
  // reports every value it produces (lower-literals.ts), and below the program
  // ships those values in place of the written forms.
  const literals = new LiteralValues();
  const errors = [...incErrors, ...withLiteralSink(literals.note, () => check(program))];
  if (errors.length > 0) {
    const diagnostics = errors.map((e) => toDiagnostic(e, "error", "structure"));
    return { program: null, errors, warnings: c.warnings, diagnostics, report: renderReport(diagnostics), closure: c.closure, usedClasses: [] };
  }
  // The extracted constraint dependencies (docs/system-design/constraints.md §5)
  // put the program on the runtime's static-constraint path.
  if (built === undefined) {
    applyDeps(program, c.deps ?? []);
    if (opts.links) applyLinks(program, c.links ?? []);
  } else {
    shipShape(program, opts.links === true);
    // (said once for the program: every body carries what it uses, and one that carries nothing uses nothing)
    if (built.bodyFacts === true) program.bodyFacts = true;
  }
  // Compute the used-set BEFORE stripping positions (the scan walks bodies; it
  // needs nothing positional, but order it here so it reads the same program).
  const usedClasses = usedClassNames(program);
  program.permitted = usedClasses;
  program.permittedIslands = program.ship?.compiler === true ? null : [...islandPrograms(program).keys()];
  // Facts are read from the program as written, before its literals become values.
  const facts = opts.facts ? programFacts(program, usedClasses) : undefined;
  const { kept } = lowerLiterals(program, literals);
  if (facts !== undefined && kept.length > 0) facts.syntax.add("raw-literal");
  // Route it (runtime/src/route.ts): the wiring each attribute's slot type
  // decides is written onto the tree, so the runtime builds it without asking a
  // schema — and a production build carries none. Routed after the literals
  // became values, so a slot's type rides only where the runtime still needs it.
  // A wiring the compile cannot decide (an override literal in a State class's
  // body, whose view each use supplies) keeps the router aboard to decide it.
  const { unrouted } = routeProgram(program, "ship");
  if (facts !== undefined && unrouted.length > 0) facts.syntax.add("unrouted");
  // The program is now provably checked (the gate above), so stamp it trusted:
  // instantiate routes by value kind and coerces directly, and the production
  // bundle ships no validator at all (tools/declarec.mjs stubs check.js).
  program.trusted = true;
  if (opts.stripPos ?? true) stripPos(program);
  return { program, errors: [], warnings: c.warnings, diagnostics: c.diagnostics, report: c.report, closure: c.closure, usedClasses, facts, unlowered: kept };
}

/** A program nested past what the compile's own parsers can recurse through (a JavaScript stack
 *  overflow — hundreds of levels of views inside views): said as an error, not thrown. */
export function tooDeep(e: unknown): ProgramBuild | null {
  if (!(e instanceof RangeError) || !/call stack/i.test(e.message)) return null;
  const err = new DeclareError("this program nests views too deeply to compile — hundreds of levels, one inside the next. Flatten it: a list of records replicated by a datapath, or a class that holds part of the tree");
  return { program: null, errors: [err], warnings: [], diagnostics: [], report: err.message, usedClasses: [] };
}
