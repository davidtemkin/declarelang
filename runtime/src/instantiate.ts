// Instantiate a checked tree into a live Node/View tree — the runtime bridge
// from parsed values to typed view fields. The type work itself is check.ts's:
// build() runs the full check first (reporting every error), and instantiate
// consumes the well-typed tree. It still guards each step through the same
// checkAttr/checkMethod/checkDecl, so a direct call on an unchecked tree
// fails soundly (first error, thrown) instead of assigning garbage.
//
// ROUTED TREES. How an attribute is wired depends, here and there, on its
// slot's type — a `:path` on a cursor slot, a bare list on an array slot, a
// named child on a class-typed slot. route.ts decides those from the schemas and
// writes the answers onto the tree; this file reads them and asks no schema. A
// compiled program arrives routed (the compiler routed what it checked), so a
// production build carries no schemas at all; any other program is routed here
// before it is built, with route.ts aboard.
//
// R6: user classes. Each class declaration becomes a real runtime class — a
// subclass of its base's ctor whose DECLARED attributes install through
// defineAttributes, so they
// get the full attribute lifecycle (typed check, prototype-chained defaults,
// reactivity, was-set, ownership) with zero new mechanism: this is the R0/R4
// plug-in shape paying off. Everything else a class body carries — sets,
// methods, children — expands per instance, merged base→leaf→use-site with
// the nearest provider winning (the same "nearest declared wins" the
// prototype chains give values). An instance with its own inline
// declarations gets a one-off anonymous subclass (language §5, literally),
// synthesized once per source element and shared by every instantiation.
//
// `classroot` (language §11) is a member-origin fact: code written in a
// class's body gets that class's instance; code written at the use site gets
// the *outer* scope's instance (the enclosing class root, or the App root —
// the anonymous App class). So the class instance's own `classroot` property
// points outward, while its class-body members' `classroot` points at itself.
//
// Two passes since R4, plus init since R5. Pass one constructs the tree,
// installs method members (compiled closures over the instance), and assigns
// literals (through the reactive setters — a literal is an author write, so
// was-set tracking comes for free). Pass two installs the *relationships* —
// `{ }` constraints, percent Lengths, `:path` data bindings, cursors, and
// (R8) replications — once the whole tree is linked, because a
// relationship's first evaluation may read the parent (or, for replication,
// the inherited cursor chain). Within pass two, install order is tree order,
// but it is not semantic: a binding that read a still-default sibling slot
// is re-run by that slot's own first write, and everything is quiescent
// before the first paint. Finally `onInit` fires, children before parents.
//
// R8: data nodes and replication. A Dataset/DataSource is a Node member —
// no visual incarnation, no classroot, attributes only (the checker
// enforces the shape; the branches here mirror it for unchecked trees). A
// child element whose datapath matches many (`:items[]`) never constructs
// here at all: the parent gets a Replicator (replicate.ts), whose instances
// run this same pipeline per record — materialize() is that pipeline as a
// value, with its own pending list so replication works identically at
// build time and at every later data arrival. `onInit` fires once per view
// (INITED), however the view came to exist.

import type { Element, Attr, AttrDecl, ClassDecl, Program, TopDecl, Literal } from "./parser.js";
import { DeclareError, diag, jsonBodyError, type Pos } from "./errors.js";
import { View, fireEvent, type KeyLayer } from "./view.js";
import { Node } from "./node.js";
import { Layout } from "./layout.js";
import { Animator } from "./animator.js";
import { AnimatorGroup } from "./animator-group.js";
import { Spring } from "./spring.js";
import { State, type Override } from "./state.js";
import { Constraint, profileHook } from "./reactive.js";
import type { ClassSchema } from "./schema.js";
// The validators (check.js) and the router (route.js) are separate imports ON
// PURPOSE: a compiled program was checked and routed at build time, so a
// production bundle substitutes both with stand-ins (compiler/src/
// capabilities.ts) and runs entirely on the trusted, routed paths below. The
// dev path takes the same code with `trusted` false, routes the tree first and
// validates every step.
import { makeRouter, routeProgram, type Router } from "./route.js";
import { checkAttr as checkAttrAboard, checkMethod as checkMethodAboard, checkClassValue as checkClassValueAboard, stateProvidedMessage, type CheckedAttr } from "./check.js";

// THE CHECKER SEAM. A trusted program (compiler-checked and stamped) never
// reaches these; an UNTRUSTED element does — the Inspector's live `Tag [ … ]`
// evaluation, a text program handed to build(). The boot bundle and every
// production build ship check.js as a stand-in (the `checker` capability in
// compiler/src/capabilities.ts), so there the three refuse — unless a host
// that has loaded the compiler bundle
// PROVIDES its checker (inspector-boot.js does, on open): the same three pure
// functions over the same plain schema and attribute objects, from the copy
// of the runtime the compiler carries.
export interface Checker {
  checkAttr: typeof checkAttrAboard;
  checkMethod: typeof checkMethodAboard;
  checkClassValue: typeof checkClassValueAboard;
}
let CHECKER: Checker = { checkAttr: checkAttrAboard, checkMethod: checkMethodAboard, checkClassValue: checkClassValueAboard };
export function provideChecker(c: Checker): void { CHECKER = c; }
const checkAttr: typeof checkAttrAboard = (schema, attr) => CHECKER.checkAttr(schema, attr);
const checkMethod: typeof checkMethodAboard = (eff, m) => CHECKER.checkMethod(eff, m);
const checkClassValue: typeof checkClassValueAboard = (...a) => CHECKER.checkClassValue(...a);
import { fontObjectHint } from "./font-value.js";
import { setStyleBundles, bundleRecord } from "./style-bundles.js";
import { THEME_PRESETS } from "./themes.js";
import type { Theme } from "./value.js";
import { compileBody, compileExpr, withScriptScope, evalScript, bodyLabel } from "./expr.js";
import { coerce, coerceToken, isPercent, isAlign, nullablePrimitive, type AttrType, type AttrValue } from "./value.js";
import { defineAttributes, noteUseSiteSet, recordDeclarations, setBound, writeOwned, provideWrite, declaredRules, isSet, ownerOf, freeCells, type AttrSpec, type DeclRecord } from "./attributes.js";
import { contractGaps, contractMessage } from "./a11y-roles.js";
import { bindConstraint, bindDeclDefault, provideBind, bindPercent, bindAlign, percentRule, alignRule, bindData, bindDatapath, bindCursor, isTransformSlot } from "./bind.js";
import { Replicator, type VirtualizePolicy } from "./replicate.js";
import { classOfFor, KindedReplicator } from "./class-for.js";
import { createWindowing } from "./virtualize.js";
import { staticSegs, type PathSeg } from "./path-plan.js";
import { provideViewCreator, provideInlineViewHost, provideBuiltProbe, ROLE_LOCK } from "./view.js";
import { toCursor, type Dataset } from "./data.js";
import { validateDoc } from "./data-schema.js";
import { resolveShapes, shapeNames } from "./shape-resolve.js";
import { trackedView, unwrapValue, inDataset } from "./data.js";
import { TAGS, LAYOUTS, LAYOUT_BASES, DATA, ANIMATORS, ANIMATOR_GROUPS, SOURCES, STATES } from "./registry.js";
import { declareName, noteClassSource } from "./declare-name.js";

type ViewCtor = new () => View;

/** A SOURCE node — duck-typed on the lifecycle hook rather than imported by
 *  class, so instantiate keeps no static edge to the individual services (which
 *  is what lets an app that never listens drop them entirely). */
function isSourceNode(n: unknown): n is { $autoStart(): void } {
  return typeof (n as { $autoStart?: unknown } | null)?.$autoStart === "function";
}

// The name → built-in-class tables now live in registry.ts (split out so a
// production build can substitute a slim subset — see that module). instantiate
// consumes them exactly as before; nothing else here changes.

/** The `$base` of a body with no class chain beneath it (a source's or
 *  animator's handler): `super` has nothing to reach, and the compiler
 *  refused it there. */
const NO_BASE: object = Object.freeze({});

/** One registered user class at runtime: its declaration, its synthesized
 *  ctor, and its body chain, base-most first — the member sources every
 *  instance expands. */
interface UserClass {
  decl: ClassDecl;
  ctor: ViewCtor;
  chain: readonly Element[];
}

/** Which construction path a tag takes — read off its runtime class (a
 *  program class is a real subclass of its base), never off a schema. `node`
 *  is a faceless tree node built like a view (Node, Time, Font, a model class). */
type Family = "view" | "node" | "layout" | "data" | "animator" | "group" | "source" | "state";

interface Ctx {
  /** THIS program's script scope. Replicated instances compile their bodies
   *  LAZILY (a row materializes during a settle long after build), and those
   *  compilations must see the same `script { }` helpers the eager ones did —
   *  the helpers of the program the row belongs to. It lives on the context,
   *  which is one program's, because one page runs several: an island tenant
   *  whose rows re-materialize after another program was instantiated would
   *  otherwise compile against THAT program's helpers (a module-wide "last
   *  program" scope did exactly this — Market Map's tiles, re-laid out after
   *  the desktop opened the Viewer, lost `changeColor`). */
  scripts: Record<string, unknown>;
  /** Every constructible class by name — the built-in tables merged, plus the
   *  program's synthesized classes (any family; a layout lives in layoutCtors). */
  tags: Record<string, ViewCtor>;
  /** Every built-in, uncut: what the Inspector's evaluation (a debugging aid,
   *  createElementIn) resolves against, as an Inspector build carries them all. */
  allTags: Record<string, ViewCtor>;
  /** The program's declared schema names (typed data) — record-slot decl
   *  resolution (`sel: Task = null`) asks these. */
  shapes: ReadonlySet<string>;
  /** Layout classes by name (built-in bases + synthesized user layouts) — the
   *  layout-side twin of `tags`, since a strategy is never a tree tag. */
  layoutCtors: Record<string, abstract new () => Layout>;
  /** Each tag's construction path, once asked (familyOf). */
  families: Map<string, Family | null>;
  /** The program's schemas and the answers drawn from them (route.ts) — made
   *  on first need: never for a compiled program, unless it builds something
   *  that arrives unrouted (the Inspector's evaluation, a rich text's inline
   *  view) or has a wiring its compile could not decide. */
  router: () => Router;
  classes: Map<string, UserClass>;
  bundles: Map<string, Element>;
  /** Theme records by name — the built-in presets plus any `theme Name [ … ]`
   *  the program declares. `theme = Cupertino` resolves against this. */
  themes: Map<string, Theme>;
  pending: Pending[];
  /** Classes whose bodies are being expanded — the runtime guard against a
   *  class containing itself (check flags it too; this keeps a direct
   *  instantiate of an unchecked tree from recursing forever). */
  expanding: Set<string>;
  /** True for a program the compiler marked `trusted` (checked at build time):
   *  the validators are skipped — a production bundle does not even carry
   *  them. Flipped off
   *  while the Inspector evaluates a freshly-parsed element (createElementIn),
   *  whose tree nothing has checked. */
  trusted: boolean;
  /** The programs this program's islands may mount (Program.permittedIslands):
   *  null for any — a program carrying the compiler, or one no compile saw. */
  permittedIslands: ReadonlySet<string> | null;
}

/** Route one attribute: the answer is read off the value's kind (a `{ }` is a
 *  binding, a `:path` a datapath, a literal a value) and the route the tree
 *  carries (a provision). An untrusted program is validated first, through
 *  checkAttr against `eff` — the effective schema, asked for only then. One
 *  result shape, so every consumer downstream is unchanged. */
function routeAttr(attr: Attr, owner: string, eff: () => ClassSchema, ctx: Ctx, type?: AttrType | null): CheckedAttr {
  if (!ctx.trusted) {
    const r = checkAttr(eff(), attr);
    if (!r.ok) return r;
  }
  const v = attr.value;
  if (v.kind === "path") return { ok: true, datapath: { path: v.path, many: v.many, pos: v.pos, plan: v.plan } };
  // A PROVISION: a bare set of a BUILT-IN provided value the class does not
  // declare (a new provided value is a typed decl, not a bare attr). A `{ }`
  // provision re-derives; a literal self-coerces by its written form.
  if (attr.route === "provision") {
    if (v.kind === "code") return { ok: true, provision: { name: attr.name, binding: { src: v.src, pos: v.pos } } };
    return { ok: true, provision: { name: attr.name } };
  }
  if (v.kind === "code") return { ok: true, binding: { src: v.src, pos: v.pos } };
  return { ok: true, value: literalValue(v, type === undefined ? attr.slotType : type, `${owner}.${attr.name}`, attr.pos) as AttrValue };
}

/** A literal's value: the one the compile shipped, or the written form coerced
 *  by the slot's type (a routed tree carries it wherever a literal stayed as
 *  written). */
function literalValue(v: Literal, type: AttrType | null | undefined, where: string, pos: Pos): unknown {
  if (v.kind === "value") return v.value;
  const c = type != null ? coerce(type, v) : null;
  if (c === null || !c.ok) {
    // Unreachable off a genuinely checked program — reached only when an
    // artifact and its runtime have drifted apart, so say exactly that.
    throw new DeclareError(`${where}: this precompiled program does not match its runtime (rebuild the artifact)`, pos);
  }
  return c.value;
}

/** The type a data read or a two-way binding converts arriving values by — a
 *  routed tree carries it on exactly those attributes. */
function slotTypeOf(attr: Attr, owner: string): AttrType {
  if (attr.slotType === undefined) {
    throw new DeclareError(`${owner}.${attr.name}: this precompiled program does not match its runtime (rebuild the artifact)`, attr.pos);
  }
  return attr.slotType;
}

/** A declaration's starting value (undefined: none — the slot starts
 *  undefined, or a `{ }` default stands as its rule). */
function declDefault(d: AttrDecl, owner: string): unknown {
  const v = d.def;
  if (v === null || v.kind === "code") return undefined;
  // a bare `[tl, tr, br, bl]` on a radius or inset slot, and a bare list on an
  // array slot — frozen, like the same forms on a view's own attribute
  if (v.kind === "list" && d.route === "corners") return Object.freeze(v.items.map((it) => (it.kind === "number" ? it.value : 0)));
  if (v.kind === "list" && d.route === "list") return literalList(v.items);
  return literalValue(v, d.slotType, `${owner}.${d.name}'s default`, d.pos);
}

/** Apply a routed PROVISION (provided values): a `{ }` provision installs a
 *  standing computation in pass two (provideBind), a literal lands now
 *  (provideWrite). Returns whether `r` was a provision (so the caller's other
 *  branches are skipped). One helper, called at every node-build site. */
function applyProvision(
  r: CheckedAttr,
  view: Node,
  attr: Attr,
  ctx: Ctx,
  classroot: View | null
): r is { ok: true; provision: { name: string; value?: AttrValue; binding?: { src: string; pos: Pos } } } {
  if (!("provision" in r)) return false;
  if (r.provision.binding !== undefined) {
    ctx.pending.push({ view: view as View, attr, provideCode: r.provision.binding.src, classroot });
  } else {
    provideWrite(view, attr.name, resolveProvisionLiteral(attr, ctx));
  }
  return true;
}

/** A LITERAL provision's value: the one the compile shipped, save the one that
 *  needs this build — a `theme` provision naming a theme (`App [ theme =
 *  Cupertino ]`) is the record, so a descendant's `provided("theme")` reads a
 *  token record. A literal still as written is coerced as its name's face slot
 *  would coerce it (program-schema.ts provisionValue, through the router). */
function resolveProvisionLiteral(attr: Attr, ctx: Ctx): unknown {
  const v = attr.value;
  if (v.kind === "value") return v.value;
  if (attr.name === "theme" && v.kind === "ident" && ctx.themes.has(v.name)) {
    return ctx.themes.get(v.name)!;
  }
  return ctx.router().provisionValue(attr);
}

/** A pass-two work item: one relationship to install on a built node. The
 *  layout arm builds a strategy and assigns the class-typed slot; the
 *  replicate arm arms a Replicator — both in pass two because installing
 *  reads the linked tree (like a binding's first evaluation). */
type ProvisionPending = { view: Node; attr: Attr; provideCode: string; classroot: View | null };
type Pending =
  | { view: Node; attr: Attr; code: string; classroot: View | null; yielding?: true }
  | { view: View; attr: Attr; percent: number; yielding?: true }
  | { view: View; attr: Attr; align: "center" | "end"; yielding?: true }
  | { view: View; attr: Attr; dataPath: string; type: AttrType; plan?: readonly PathSeg[] }
  | { view: View; attr: Attr; cursorPath: string | readonly string[] }
  | { view: View; attr: Attr; cursorCode: string; classroot: View | null }
  | ProvisionPending
  | { view: View; layoutEl: Element; of: string; classroot: View }
  | { replicator: Replicator }
  | { view: View; declDefault: string; rec: DeclRecord };

/** Build a Node/View tree from a parsed Program or Element fragment (no
 *  rendering). */
export function instantiate(input: Element | Program): View {
  const program: Program =
    "root" in input ? input : { classes: [], themes: [], styles: [], fonts: [], includes: [], includeSpans: [], uses: [], scripts: [], root: input };
  // The compiler stamps `trusted` on a program it fully checked (declarec —
  // and only then), so instantiation runs on the fast paths; anything else
  // (a hand-built tree, a test fragment) validates step by step, as ever.
  const trusted = program.trusted === true;
  // Resolve schema declarations first (typed data): the named `schema =`
  // forms rewrite to shape literals and refs resolve, so coercion and the
  // embedded-body validation below see one representation. Errors are the
  // CHECKER's to report (check() runs the same idempotent pass); here the
  // resolution is for behavior.
  resolveShapes(program);
  // A program the compiler did not route is routed now — the one place an
  // unrouted tree's wiring is decided, before anything is built from it.
  const routed: Router | null = program.routed === true ? null : routeProgram(program).router;
  // A program's `script { … }` helpers are evaluated ONCE, here, before any
  // body is compiled — bodies bind their scope at compile time (bindConstraint
  // compiles eagerly), so the scope has to exist before the tree is built. The
  // blocks share one namespace, in source order, exactly as a module would.
  const scriptScope: Record<string, unknown> = {};
  // A program's own `theme Name [ … ]` records are in `{ }`-body scope by name
  // (the built-in presets are already there, process-wide), so a body can name
  // one — `theme = { app.systemDark ? BrandDark : Brand }`.
  for (const t of program.themes) scriptScope[t.name] = themeRecord(t);
  // …and its `style` bundles, the same way: a bundle is a plain record of text
  // attributes, so a body names one — `d.fillText("Plate 4", 0, 20, Caption)`.
  for (const s of program.styles) scriptScope[s.name] = bundleRecord(s.body);
  // The blocks share one namespace, in source order, exactly as a module
  // would — and that holds for the BLOCKS THEMSELVES, not only for the { }
  // bodies reading the merged table: a block-2 function calling a block-1
  // function, or mutating block-1 state, resolves lexically. The compiler
  // merges the blocks itself (compile.ts — one body, one bindings return), so
  // a compiled program arrives with one effective block; RAW blocks (the
  // direct-instantiate dev path) concatenate here for the same shared scope.
  // A COMPILED block has its own trailing return and evaluates ALONE —
  // concatenated, its return would end evaluation and drop every later block.
  // A script marked for some hosts (`script [ host = browser ] { … }`) runs on
  // those alone: on any other, the program is refused here, before any of it
  // runs, saying which host it needs — never left to half-run until the first
  // call that is not there. The host names itself (the native host's
  // environment sets __declareHostName); a browser is the default.
  const here = (globalThis as { __declareHostName?: string }).__declareHostName ?? "browser";
  for (const s of program.scripts) {
    if (s.hosts !== undefined && !s.hosts.includes(here)) {
      const where = here === "gpu" ? "render=gpu, which runs the program in a worker with no page to reach (run it with render=dom or render=canvas)" : `the ${here} host`;
      throw new DeclareError(`this program has a script written for ${s.hosts.join(" or ")} (script [ host = ${s.hosts.length === 1 ? s.hosts[0] : `[${s.hosts.join(", ")}]`} ]) — it does not run on ${where}`, s.pos);
    }
  }
  const compiledBlocks = program.scripts.filter((s) => s.compiled === true);
  if (compiledBlocks.length > 0) {
    for (const s of program.scripts) Object.assign(scriptScope, evalScript(s.src));
  } else if (program.scripts.length > 0) {
    Object.assign(scriptScope, evalScript(program.scripts.map((s) => s.src).join("\n;\n")));
  }
  return withScriptScope(scriptScope, () => buildTree(program, trusted, scriptScope, routed));
}

/** The program's classes, each after its base — the order synthesis needs (a
 *  subclass extends its base's ctor, so the base's must exist first). Source
 *  order is the author's business. The first declaration of a name is the one
 *  (a duplicate is the checker's report). */
function basesFirst(classes: readonly ClassDecl[]): ClassDecl[] {
  const byName = new Map<string, ClassDecl>();
  for (const c of classes) if (!byName.has(c.name)) byName.set(c.name, c);
  const out: ClassDecl[] = [];
  const seen = new Set<string>();
  const visit = (c: ClassDecl): void => {
    if (seen.has(c.name)) return;
    seen.add(c.name);
    const base = byName.get(c.base);
    if (base !== undefined) visit(base);
    out.push(c);
  };
  for (const c of byName.values()) visit(c);
  return out;
}

function buildTree(program: Program, trusted: boolean, scripts: Record<string, unknown>, routed: Router | null): View {
  const programShapes = shapeNames(program);
  // Every constructible built-in, one table: the tree tags plus the non-view
  // families (data, animators, groups, sources, states). A user class extends
  // ANY of them — `class Reveal extends Spring`, `class Feed extends
  // DataSource`, `class Hot extends Keys`, `class Wide extends State` — and
  // its synthesized ctor joins the same table under its own name, so every
  // construct path resolves a tag's class here, built-in or authored alike.
  const allTags: Record<string, ViewCtor> = {
    ...TAGS,
    ...(DATA as Record<string, unknown> as Record<string, ViewCtor>),
    ...(ANIMATORS as Record<string, unknown> as Record<string, ViewCtor>),
    ...(ANIMATOR_GROUPS as Record<string, unknown> as Record<string, ViewCtor>),
    ...(SOURCES as Record<string, unknown> as Record<string, ViewCtor>),
    ...(STATES as Record<string, unknown> as Record<string, ViewCtor>),
  };
  // …cut to the built-ins the compile says the program may construct, so a
  // class named by a string resolves the same in every mode: a production
  // build's registry holds only these, and a development one holds them all.
  const permitted = program.permitted === undefined ? null : new Set(program.permitted);
  const keep = <T>(table: Record<string, T>): Record<string, T> =>
    permitted === null ? { ...table } : Object.fromEntries(Object.entries(table).filter(([n]) => permitted.has(n)));
  const tags: Record<string, ViewCtor> = keep(allTags);
  const layoutCtors: Record<string, abstract new () => Layout> = keep(LAYOUT_BASES);
  const classes = new Map<string, UserClass>();
  const isShapeType = (n: string): boolean => programShapes.has(n);
  for (const decl of basesFirst(program.classes)) {
    // The base ctor exists: the checker validated the base name (an abstract
    // base is refused there, and has no ctor), and bases precede their
    // subclasses, so a user base is already registered. A layout subclass
    // synthesizes against the layout table and registers back there — a
    // strategy is never a tree tag; every other subclass synthesizes against
    // `tags` and joins it.
    const chain = [...(classes.get(decl.base)?.chain ?? []), decl.body];
    const defaults = (): Record<string, unknown> => Object.fromEntries(decl.body.decls.map((d) => [d.name, declDefault(d, decl.name)]));
    if (Object.hasOwn(layoutCtors, decl.base)) {
      const ctor = synthesize(layoutCtors[decl.base], decl.name, decl.body, defaults, false, isShapeType);
      layoutCtors[decl.name] = ctor as unknown as new () => Layout;
      classes.set(decl.name, { decl, ctor: ctor as ViewCtor, chain });
    } else {
      if (!Object.hasOwn(tags, decl.base)) throw new DeclareError(`unknown base '${decl.base}'`, decl.basePos);
      const ctor = synthesize(tags[decl.base], decl.name, decl.body, defaults, false, isShapeType) as ViewCtor;
      classes.set(decl.name, { decl, ctor, chain });
      tags[decl.name] = ctor;
    }
  }
  // Every class by name — built-in and the program's own — for a body that
  // names one as a value (`v instanceof Card`; compile.ts rewrites it to
  // `$classes.Card`). Set before any body compiles: a body's prelude is the
  // script scope's names at that moment.
  scripts.$classes = { ...tags, ...layoutCtors };
  let router = routed;
  const ctx: Ctx = {
    scripts,
    tags,
    allTags,
    shapes: programShapes,
    layoutCtors,
    families: new Map(),
    router: () => (router ??= makeRouter(program)),
    classes,
    bundles: collectBundles(program),
    themes: buildThemeMap(program.themes),
    pending: [],
    expanding: new Set(),
    trusted,
    permittedIslands: program.permittedIslands == null ? null : new Set(program.permittedIslands),
  };
  // The `style` bundles a `<span class>` inside RichText resolves against (the
  // by-name cascade's global tier) — module-scoped for the running program.
  setStyleBundles(ctx.bundles);
  const root = construct(program.root, null, ctx, null);
  if (!(root instanceof View)) {
    throw new DeclareError(`the root must be a view, not a ${program.root.tag}`, program.root.pos);
  }
  // The build context outlives the build for IMPERATIVE CREATION (planes.md
  // §7 — real apps create views at runtime): app.createView resolves names
  // against this tree's own classes + built-ins. Weak by root, so a
  // discarded tree releases its context with it.
  CONTEXTS.set(root, ctx);
  // An App whose host size the boot knows (view.ts withStartingHost) starts its
  // unset width and height there, before the bindings below first run; what the
  // program writes on the App itself (a literal, a binding — a lowered literal
  // is not marked set in the store, so the source decides) is left to it
  const ownSize = new Set<string>();
  for (const a of program.root.attrs) ownSize.add(a.name);
  for (const p of ctx.pending) if ("attr" in p && p.view === root) ownSize.add(p.attr.name);
  (root as unknown as { $bindStartingExtent?: (own: ReadonlySet<string>) => void }).$bindStartingExtent?.(ownSize);
  installPending(ctx.pending, ctx);
  // Construction-complete lifecycle (R5): the tree is linked, methods are
  // installed, every binding has evaluated once — so `onInit` sees settled
  // structure, and its writes settle (microtask) ahead of any first paint.
  // Children init before parents (a parent may rely on initialized
  // children — the LFC's oninit ordering, kept as intent). Firing here, not
  // at attach, keeps init a *model* fact: a built-but-unrendered tree is
  // initialized, and the model stays Node-importable.
  initTree(root);
  return root;
}

/** Install pass-two relationships. Factored out of instantiate() because
 *  replication runs the same installation per materialized instance —
 *  at build time and at every later data arrival.
 *
 *  A `{ }` provision (`App [ theme = { … } ]`) applies its first value AT
 *  INSTALL — a reader that installs first would read an unprovided name. Two
 *  install-ordering rules keep every reader's first evaluation resolvable:
 *    1. every PROVISION installs before every ordinary reader in the batch, so
 *       a descendant reading `provided("theme")` finds the ancestor's provision
 *       already landed (an ancestor's provisions precede a descendant's here,
 *       because the tree is constructed — and pushed — parent-first);
 *    2. a node's OWN provisions install in DEPENDENCY order — a provision whose
 *       `{ }` reads a peer's provided value (`textColor = { provided("theme")… }`
 *       beside `theme = { … }`) installs after that peer — so a node can both
 *       provide a value and derive another provision from it, in any source
 *       order. */
function installPending(pending: readonly Pending[], ctx: Ctx): void {
  const { provisions, rest } = partitionPending(pending);
  installBatch(provisions, ctx);
  installBatch(rest, ctx);
}

/** The batch in install order, split at the provision/reader boundary so a
 *  caller can land the provisions EARLY — the materializer installs them
 *  before the instance ATTACHES, because attach first-runs a Text's face push
 *  (flush → the style constraint), and a face read that misses a provision the
 *  instance is about to install keeps the default ink (the desktop Files "Open"
 *  label read black a moment before its Button provided white, 2026-09-11).
 *  The readers follow once linked, attached, and cursored, as before. */
function partitionPending(pending: readonly Pending[]): { provisions: Pending[]; rest: Pending[] } {
  const provisions: ProvisionPending[] = [], rest: Pending[] = [];
  for (const p of pending) { if ("provideCode" in p) provisions.push(p); else rest.push(p); }
  return { provisions: orderProvisions(provisions), rest };
}

/** Bind a batch of rules and provisions — timed when a profile records. */
function installBatch(ordered: readonly Pending[], ctx: Ctx): void {
  const p = profileHook;
  if (p === null || ordered.length === 0) return installBatchNow(ordered, ctx);
  p.begin();
  const t0 = performance.now();
  try { installBatchNow(ordered, ctx); }
  finally { p.spent("install", ((ordered[0] as { view?: object }).view !== undefined ? declareName((ordered[0] as { view: object }).view) : "rules"), performance.now() - t0); }
}
function installBatchNow(ordered: readonly Pending[], ctx: Ctx): void {
  // a position literal on a view whose transform binds in this same batch is
  // told so: it places the transformed box (bind.ts bindAlign)
  let transforming: Set<View> | null = null;
  for (const p of ordered) if ("align" in p) { transforming = new Set(); break; }
  if (transforming !== null) for (const p of ordered) if (!("align" in p) && "attr" in p && p.view instanceof View && isTransformSlot(p.attr.name)) transforming.add(p.view);
  for (const p of ordered) {
    if ("code" in p) bindConstraint(p.view, p.attr.name, p.code, p.attr.value.pos, p.classroot, p.attr.value.kind === "code" ? p.attr.value.deps : undefined, p.yielding === true, false, p.attr.value.kind === "code" ? p.attr.value.expr : undefined);
    else if ("dataPath" in p) bindData(p.view, p.attr.name, p.dataPath, p.type, p.plan);
    else if ("cursorPath" in p) bindDatapath(p.view, p.cursorPath);
    else if ("cursorCode" in p) bindCursor(p.view, p.cursorCode, p.attr.value.pos, p.classroot);
    else if ("provideCode" in p) provideBind(p.view, p.attr.name, p.provideCode, p.attr.value.pos, p.classroot, p.attr.value.kind === "code" ? p.attr.value.deps : undefined);
    else if ("layoutEl" in p) {
      if (!ctx.trusted) {
        const errs = checkClassValue(ctx.router().schemas, p.view.constructor.name, p.layoutEl.name!, p.of, p.layoutEl);
        if (errs.length > 0) throw errs[0];
      }
      // The assignment is the install: the slot's pusher (view.ts) attaches
      // the strategy over the now-linked children.
      (p.view as unknown as Record<string, unknown>)[p.layoutEl.name!] = buildLayout(p.layoutEl, p.view, p.classroot, ctx);
    } else if ("replicator" in p) p.replicator.arm();
    else if ("declDefault" in p) {
      const v = p.view as unknown as { classroot?: View | null };
      bindDeclDefault(p.view, p.declDefault, p.rec.source!, p.rec.pos as Pos, p.rec.outer ? (v.classroot ?? null) : p.view, p.rec.deps ?? undefined, p.rec.expr);
    }
    else if ("align" in p) bindAlign(p.view, p.attr.name as "x" | "y", p.align, p.attr.value.pos, transforming?.has(p.view) === true, p.yielding === true);
    else bindPercent(p.view, p.attr.name, p.percent, p.attr.value.pos, p.yielding === true);
  }
}

/** Order a batch's provisions so each installs after any it depends on. Groups
 *  by owning node (insertion order preserved, so an ancestor's provisions still
 *  precede a descendant's) and, within a node, emits each provision after the
 *  peer provisions its `{ }` reads via `provided("name")` — a post-order DFS
 *  over the same-node dependency edges the compiler already recorded. A cycle
 *  (a provision transitively reading itself) falls back to encounter order. */
function orderProvisions(provisions: readonly ProvisionPending[]): ProvisionPending[] {
  if (provisions.length < 2) return [...provisions];
  const groups = new Map<object, ProvisionPending[]>();
  for (const p of provisions) {
    const g = groups.get(p.view);
    if (g !== undefined) g.push(p); else groups.set(p.view, [p]);
  }
  const out: ProvisionPending[] = [];
  for (const items of groups.values()) {
    if (items.length < 2) { out.push(...items); continue; }
    const byName = new Map<string, ProvisionPending>();
    for (const p of items) byName.set(p.attr.name, p);
    const done = new Set<string>(), active = new Set<string>();
    // The provided values this provision's `{ }` reads, from its SOURCE — so the
    // ordering holds on the dev path too (the compiler's extracted `deps` ride
    // only a compiled program; a verify/headless boot has none). The regex
    // matches both the authored `provided("x")` and the compiled `this.$provided(
    // "x")` — `\bprovided` sits on the `$`↔`p` boundary either way. A spurious
    // match inside a string only adds a harmless edge; `byName` keeps it to this
    // node's own provisions.
    // The compiler's DEPS are read too: a precompiled program (declarec) ships a
    // token where the text was, and its reads survive only there (2026-09-19 —
    // tracker installed `textColor = { provided("theme")… }` before `theme`).
    const readsOf = (p: ProvisionPending): string[] => {
      const names: string[] = [];
      const deps = p.attr.value.kind === "code" ? (p.attr.value as { deps?: readonly string[] }).deps ?? [] : [];
      for (const m of (p.provideCode + " " + deps.join(" ")).matchAll(/\bprovided\(\s*"([^"]+)"/g)) {
        if (m[1] !== p.attr.name && byName.has(m[1])) names.push(m[1]);
      }
      return names;
    };
    const visit = (p: ProvisionPending): void => {
      const name = p.attr.name;
      if (done.has(name) || active.has(name)) return; // emitted, or a cycle — leave it
      active.add(name);
      for (const dep of readsOf(p)) visit(byName.get(dep)!);
      active.delete(name); done.add(name); out.push(p);
    };
    for (const p of items) visit(p);
  }
  return out;
}

/** Views that have fired `onInit` — init is once per lifetime, however the
 *  view arrived (the initial build, or a later replication reconcile whose
 *  own initTree ran before the root's walk reached it). */
const INITED = new WeakSet<Node>();
if (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) provideBuiltProbe((v) => INITED.has(v));

/** Mark a whole subtree as already-inited WITHOUT firing anything — the
 *  membership-anchored lifecycle (materialization.md §2, RULED 2026-07-30):
 *  onInit fires once per record-MEMBERSHIP, so when the reconciler
 *  reconstructs an instance for a member whose init already fired (a
 *  windowed row scrolling back in, a keyed re-derivation reusing identity),
 *  it pre-marks the fresh subtree and initTree stays silent. */
export function markInited(view: View): void {
  INITED.add(view);
  for (const child of view.children) {
    if (child instanceof View) markInited(child);
  }
}

/** Depth-first `init` for a faceless subtree: children first, then the node —
 *  the same order initTree gives views. Idempotent through the same INITED
 *  set, so a re-entered walk cannot double-fire. */
function initNodeTree(node: Node): void {
  for (const child of node.children) {
    if (child instanceof View) initTree(child);
    else if (child instanceof Node) initNodeTree(child);
  }
  if (!INITED.has(node)) {
    INITED.add(node);
    fireEvent(node, "init");
  }
  // A faceless node's own members start exactly as a view's do: a model class
  // holding a Time, a Socket, an animator, a State or a sprung attribute gets the
  // same pass (startMembers).
  startMembers(node);
}

function initTree(view: View): void {
  for (const child of view.children) {
    if (child instanceof View) initTree(child);
    // a FACELESS child (a plain Node — a controller, a clock, an animator, a
    // coordinator) has no applier and no surface — but it has a lifecycle:
    // Node.md has always promised `init`, and until this branch the walk
    // skipped every non-View child, so a node's onInit silently never ran.
    // Animators included: their schema inherits the event, so they receive
    // it (autoStart is separate machinery, fired after inits as ever).
    else if (child instanceof Node) initNodeTree(child);
  }
  if (!INITED.has(view)) {
    INITED.add(view);
    fireEvent(view, "init");
  }
  startMembers(view);
}

/** Start a node's non-view members — on a view and on a faceless node alike.
 *  Auto-start animators AFTER the owner's init (and its subtree's), so an
 *  onInit that sets up geometry is reflected in the animator's sampled `from`
 *  (animation.md §1: LZX's auto-start-at-init). Animators are non-View
 *  children, skipped by the recursion above; pay-per-use — no animators, no
 *  cost. Idempotent (autoStart fires once per lifetime), so a replicated
 *  subtree's own initTree covers its animators too. */
function startMembers(owner: Node): void {
  for (const child of owner.children) startMember(child);
}

/** Start one non-view member — at its owner's init, or on its own when a
 *  State builds it later (nodeMaterializer). */
function startMember(child: Node): void {
  // A Spring consumes its declaration snap here — its first computed
  // target renders outright; physics governs every change after (the
  // boot-equal-to-default case never wakes, so priming cannot be lazy).
  if (child instanceof Spring) child.$prime();
  // Sources (Keys/Focus/Tooltips; a Time joins its clock or arms its alarm) wire here, with the
  // animators' auto-start: construction-complete, so every declared handler
  // is installed and the source can tell which channels to subscribe.
  if (child instanceof Animator || child instanceof AnimatorGroup) child.$autoStart();
  else if (isSourceNode(child)) child.$autoStart();
  // Apply a state's initial value once linked. A gated state has usually
  // already synced from its gate's first run in pass two (idempotent here); a
  // literal `applied = true` (no gate) applies now. Non-View, like animators.
  else if (child instanceof State) child.$init();
}

/** The program's style bundles, shape-guarded (a bundle is attribute sets
 *  only — check() reports the full list; this keeps a direct instantiate of
 *  an unchecked tree sound). */
function collectBundles(program: Program): Map<string, Element> {
  const bundles = new Map<string, Element>();
  for (const s of program.styles) {
    const b = s.body;
    if (b.decls.length > 0 || b.methods.length > 0 || b.children.length > 0 || b.raw !== undefined) {
      throw new DeclareError(`style ${s.name}: a bundle carries attribute sets only — a look, not a class`, s.pos);
    }
    bundles.set(s.name, b);
  }
  return bundles;
}

/** Resolve a `theme = Name` reference to its record, or throw naming what is
 *  declared. */
function themeByName(ctx: Ctx, name: string, pos: Pos): Theme {
  const rec = ctx.themes.get(name);
  if (rec === undefined) {
    throw new DeclareError(`no theme named '${name}' — declared themes: ${[...ctx.themes.keys()].join(", ")}`, pos);
  }
  return rec;
}

/** One `theme Name [ tokens ]` declaration → its frozen token record. */
function themeRecord(decl: TopDecl): Theme {
  const rec: Record<string, unknown> = {};
  for (const a of decl.body.attrs) rec[a.name] = coerceToken(a.value);
  return Object.freeze(rec);
}

/** The program's theme names → records for `theme = Name` resolution: the
 *  built-in presets, plus any the program declares itself (which override a
 *  preset of the same name). */
function buildThemeMap(themes: readonly TopDecl[]): Map<string, Theme> {
  const map = new Map<string, Theme>(Object.entries(THEME_PRESETS));
  for (const t of themes) map.set(t.name, themeRecord(t));
  return map;
}

/** Subclass `base` and install `decls` as reactive attributes (defaults from
 *  `defaults()`, no Surface push — declared attributes are model state). The
 *  one runtime-context guard: a declared name may not collide with a runtime
 *  built-in (`parent`, `attach`, …) — probed on a throwaway base instance,
 *  the same fact checkMethod leaves to the runtime (Views construct free of
 *  side effects, so the probe is safe and the ctor is built exactly once).
 *  The probe is thrown away once its names are read, and its slot block with
 *  it: an App's constructor takes one, which was otherwise held for the page's
 *  life, once per program built. */
function synthesize(
  // A View OR a Layout base (both are Nodes with reactive attributes): the body
  // only reads member names off a probe and installs attributes, so it is base-
  // agnostic; abstract because TweenLayout is an abstract base (erased at runtime).
  base: abstract new () => object,
  name: string,
  body: Element,
  defaults: () => Record<string, unknown>,
  /** Inline (use-site) declarations bind their default bindings' classroot
   *  outward; a class body's bind the instance itself (R6 member origin). */
  outer = false,
  /** Is this written type name a declared SCHEMA (typed data)? Schema-typed
   *  slots get the L-23 tracked-view hook below. */
  isShapeType: (n: string) => boolean = () => false
): new () => object {
  const B = base as new () => object;
  const cls = class extends B {};
  // The class's name carries into every diagnostic ("Tally.count is bound…").
  //
  // `configurable: false` is load-bearing, not tidiness. defineProperty on an
  // EXISTING property keeps whatever attributes you leave unspecified, and a
  // class's own `name` arrives configurable — so `{ value: name }` alone wrote
  // the name and left it indistinguishable from the one JS put there. That is
  // exactly the test inspect.ts:stampedName() applies to tell an authored class
  // from a minified one, so every user class read back as its base ("View")
  // instead of `Shot`, `Ev`, `DockIcon` — the names introspection documents.
  Object.defineProperty(cls, "name", { value: name, configurable: false });
  noteClassSource(cls, body.pos);
  // A CLASS's accessibility facts are what the class IS to assistive
  // technology, read by the semantic tree and its platform hosts — and written
  // by nothing. So they are the class's own defaults: a word or a literal
  // (`accessibilityRole = slider`) is the class default, a formula
  // (`accessibilityValue = { value }`) its live default, evaluated when read —
  // never a constraint or a write on every instance. A Checkbox or a Slider
  // costs what it did before the layer until something asks what it is; a use
  // site's own value, or a write, takes the slot as ever. (They join the
  // declarations' specs: a class's attributes are defined in one call.)
  const a11y = !outer && (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) ? classAccessibility(body, name) : null;
  if (a11y !== null && body.decls.length === 0) defineAttributes(cls, a11y as never);
  if (body.decls.length > 0) {
    const probe = new B();
    const builtIn = new Set(body.decls.map((d) => d.name).filter((n) => n in probe));
    freeCells(probe);
    const specs: Record<string, AttrSpec<View, unknown>> = a11y !== null ? { ...a11y } : {};
    const declRecords: Record<string, DeclRecord> = {};
    const defs = defaults();
    for (const d of body.decls) {
      if (builtIn.has(d.name)) {
        throw new DeclareError(
          `${name}.${d.name}: '${d.name}' is a built-in member of the runtime ${base.name} — choose another name`,
          d.pos
        );
      }
      // A `{ }` default becomes the slot's live rank-1 fallback (the ruled
      // R6 unlock — theme-deferring defaults); checkDecl vetted the syntax.
      let defBinding: AttrSpec<View, unknown>["defBinding"];
      if (d.def?.kind === "code") {
        const c = compileExpr(d.def.src, bodyLabel(name, d.name, d.def.pos));
        if ("error" in c) throw new DeclareError(`${name}.${d.name}'s default = { … } ${c.error}`, d.def.pos);
        defBinding = c.fn;
      }
      // A SCHEMA-TYPED slot (`sel: Task`, `picked: Task[]`) is LIVE past its
      // identity (typed data, 2026-09-02 — the L-23 rule extended): a tracked
      // reader gets the tracking view of the held record, so `app.sel.title`
      // in a { } wires the record's region cell and a later
      // `set(["tasks", i, "title"], …)` wakes it — a record slot never shows
      // a value that has since moved on. Untracked readers (handlers) keep
      // the raw record; a tracked view assigned INTO the slot normalizes back
      // to raw (the Dataset.value push pattern), so identity stays one thing.
      // (`sel: Task?` — the nullable marker is not part of the type's name)
      const written = d.type.endsWith("?") ? d.type.slice(0, -1) : d.type;
      const shapeSlot = isShapeType(written.endsWith("[]") ? written.slice(0, -2) : written);
      // DECLARED DEFAULTS STAND AS RULES (kernel.md): a `{ }` default is a
      // yielding rule on each instance — one evaluation per input change, not
      // one per read — installed at construction on a slot nothing set. Not for
      // a `readonly` slot (its contract is the live value, un-overridable). A
      // schema-typed slot stands as a rule too: its push hook normalizes what
      // lands to the raw record as the rule's own write, so the rule keeps it.
      const rule = defBinding !== undefined && !d.readOnly;
      // A numeric or boolean slot whose default is a `{ }` has no literal to
      // start from; standing as a rule, it lives in the kernel TABLE (a cell
      // EXPR bodies read and the kernel lands), starting at 0/false — a value
      // no reader sees: until the rule lands, a read evaluates the `{ }` live
      const literal = Object.hasOwn(defs, d.name) ? defs[d.name] : undefined;
      const nullable = nullablePrimitive(d.type);
      const tableStart = rule && literal === undefined ? (d.type === "number" ? 0 : d.type === "boolean" ? false : undefined) : undefined;
      specs[d.name] = {
        def: literal !== undefined ? literal : nullable !== null ? null : tableStart,
        nullable: nullable ?? undefined,
        // The runtime half of the slot's identity: a `readonly` declaration
        // makes the accessor's setter throw (its `{ }` default is the value,
        // evaluated live and un-overridable).
        readOnly: d.readOnly || undefined,
        color: written === "Color" || undefined,
        defBinding,
        defRule: rule || undefined,
        defOuter: outer || undefined,
        ...(shapeSlot ? {
          push: (self: View, v: unknown) => {
            const raw = unwrapValue(v);
            // the raw record is the same value, not a new one: written as the
            // slot owner's own, so a declared default's rule keeps its slot
            if (raw !== v) writeOwned(self, d.name, raw);
          },
          // a record a dataset holds reads as its tracked view, so an edit to it
          // in the dataset wakes the reader; a computed one (a rule's fresh
          // `Rect`) reads raw, as a lazily evaluated default's body returns it
          tracked: (_self: View, v: unknown) => inDataset(v) ? trackedView(v) : v,
        } : {}),
      };
      // The tooling record (attributes.ts DECLARED): a defBinding drops the
      // source at compile, and the introspection surface went blind exactly at
      // the program's own slots — keep what explain()/slots() need to answer.
      // (pos is optional-chained throughout: a HYDRATED program — the slim
      // production artifact — rebuilds the AST from JSON without positions)
      const at = (d.def?.kind === "code" ? d.def.pos : undefined) ?? d.pos;
      declRecords[d.name] = {
        source: d.def?.kind === "code" ? d.def.src : null,
        // the file too, for a default written in an included one (a library class's):
        // its line alone would read as the program's own
        pos: at != null && typeof (at as { line?: number }).line === "number" ? { line: (at as { line: number }).line, col: (at as { col?: number }).col ?? 0, ...((at as { file?: string }).file !== undefined ? { file: (at as { file: string }).file } : {}) } : null,
        deps: d.def?.kind === "code" ? ((d.def as { deps?: readonly string[] }).deps ?? null) : null,
        expr: d.def?.kind === "code" ? d.def.expr : undefined,
        type: d.type,
        readOnly: d.readOnly || undefined,
        rule: rule || undefined,
        outer: (rule && outer) || undefined,
      };
    }
    // The static mapped type on defineAttributes serves hand-declared
    // classes; parse-path names are dynamic, hence the cast.
    defineAttributes(cls, specs as never);
    recordDeclarations(cls, declRecords);
  }
  return cls;
}

/** A class body's accessibility facts as the class's own attribute specs (see
 *  synthesize): a literal the class default, a `{ }` a live default — taken out
 *  of the body, so no instance installs them. Null when the body states none. */
/** Read once per class body: the facts are taken out of the body (they are the
 *  class's defaults, not writes on each instance), and the body is the compiled
 *  program's, which every build of that program shares — so a second build,
 *  finding them gone, would make headings with no role and no level. */
const CLASS_A11Y = new WeakMap<Element, Record<string, AttrSpec<View, unknown>> | null>();
function classAccessibility(body: Element, name: string): Record<string, AttrSpec<View, unknown>> | null {
  if (CLASS_A11Y.has(body)) return CLASS_A11Y.get(body)!;
  const found = classAccessibilityOf(body, name);
  CLASS_A11Y.set(body, found);
  return found;
}
function classAccessibilityOf(body: Element, name: string): Record<string, AttrSpec<View, unknown>> | null {
  const a11y: Record<string, AttrSpec<View, unknown>> = {};
  for (const a of body.attrs) {
    if (!a.name.startsWith("accessibility")) continue;
    const v = a.value as Literal;
    const text = a.name === "accessibilityLabel" || a.name === "accessibilityHint" || a.name === "accessibilityValueText";
    if (v.kind === "code") {
      const c = compileExpr(v.src, bodyLabel(name, a.name, v.pos));
      if ("error" in c) throw new DeclareError(`${name}.${a.name} = { … } ${c.error}`, v.pos);
      a11y[a.name] = { def: text ? "" : null, defBinding: c.fn };
    } else if (v.kind === "ident") {
      a11y[a.name] = { def: v.name === "true" ? true : v.name === "false" ? false : v.name === "null" ? null : v.name };
    } else if (v.kind === "string" || v.kind === "number") a11y[a.name] = { def: v.value };
    else continue;
    if (a.name === "accessibilityRole") a11y[a.name].push = ROLE_LOCK;
  }
  if (Object.keys(a11y).length === 0) return null;
  body.attrs = body.attrs.filter((a) => !Object.hasOwn(a11y, a.name));
  return a11y;
}

/** The anonymous one-off subclasses (language §5): an instance with inline
 *  declarations gets one, synthesized once per source element — a class-body
 *  element instantiates once per class *instance*, and they all share the
 *  same prototype accessors, exactly as if the compiler had named the class. */
const ANON = new WeakMap<Element, ViewCtor>();

function ctorWithDecls(el: Element, base: ViewCtor, isShape: (n: string) => boolean = () => false): ViewCtor {
  if (el.decls.length === 0) return base;
  let ctor = ANON.get(el);
  if (ctor === undefined) {
    // (routing validated the declarations of an unchecked tree)
    const defaults = (): Record<string, unknown> => Object.fromEntries(el.decls.map((d) => [d.name, declDefault(d, el.tag)]));
    // Named like its base — an anonymous subclass is still "a View" in every
    // message — while the declared members make it the §5 one-off subtype. The
    // name is the tag the program wrote, which is the base's: a shipped build
    // shortens the base's JavaScript name, and stamping that (`t`) named every
    // such view, the App among them, `t` in a shipped build's reports.
    // Inline declarations are written at the USE SITE, so their default
    // bindings' classroot points outward.
    ctor = synthesize(base, el.tag, el, defaults, true, isShape) as ViewCtor;
    ANON.set(el, ctor);
  }
  return ctor;
}

/** One member source of an instance: a body whose attributes, methods and
 *  children the instance expands, and the `classroot` its members bind to. */
interface MemberSource {
  el: Element;
  croot: View | null;
}

/** The member sources of an instance — every family's one answer. The class
 *  chain's bodies come first, base → leaf: their members were written in the
 *  instance's own class, so they bind `classroot` to the instance itself. The
 *  use site comes last: its members bind to the enclosing scope — or, at the
 *  tree root, the root itself (its members are written in its own body: the
 *  anonymous App class's). */
function memberSources(el: Element, node: Node, outer: View | null, user: UserClass | undefined): MemberSource[] {
  const self = node as unknown as View;
  return [...(user?.chain ?? []).map((body) => ({ el: body, croot: self })), { el, croot: outer ?? self }];
}

/** Install the methods of `sources` on `node` — the one installer every
 *  family runs, a View's and a Spring's alike. Methods land first, before any
 *  literal, binding or init, because a sibling's constraint may call one
 *  during its first evaluation.
 *
 *  THE SUPER RULE: sources run base → leaf → use site, and each body's methods
 *  are compiled against a SNAPSHOT of what was installed before it — the
 *  `$base` object `super.name(…)` reaches (compile.ts rewrites the keyword).
 *  Nearest provider still wins the instance member; a base body's own `super`
 *  reaches ITS base, since its snapshot was taken before it. A body that never
 *  says super (compiled bodies spell it $base) shares the empty base, so a
 *  replicated row whose class never does pays no per-instance object.
 *
 *  The floor of every chain is the RUNTIME's own method, when the built-in
 *  has one: a declared `fetch()` on a DataSource replaces DataSource.fetch as
 *  an own property (the runtime's internal `this.fetch()` calls reach the
 *  override, which is the point), and the snapshot beneath the first body
 *  that names it carries the runtime implementation bound to the node, so
 *  `super.fetch()` calls it. A runtime member that is NOT a method — a field
 *  or accessor (`surface`, `parent`, `childViews`) — and a `$`-member (the
 *  compiled-form plumbing) stay refused: there is no method to replace.
 *
 *  Each method closes over the instance (rather than relying on call-site
 *  `this`), so an extracted reference — `const f = v.select; f()` — still
 *  works and `this`/`parent`/`classroot` inside the body always mean this
 *  node, its parent, and the scope the member was written in. The runtime-
 *  member facts are instantiation-context facts (the checker is runtime-free
 *  by design); the compiler's static twin is runtime-methods.ts. */
function installMethods(node: Node, sources: readonly MemberSource[], owner: string, eff: () => ClassSchema, ctx: Ctx): void {
  const methods = new Map<string, (...args: unknown[]) => unknown>();
  for (const s of sources) {
    const saysSuper = s.el.methods.some((m) => m.usesSuper === true);
    const base: Record<string, unknown> = saysSuper ? Object.fromEntries(methods) : (NO_BASE as Record<string, unknown>);
    for (const m of s.el.methods) {
      if (!ctx.trusted) {
        const r = checkMethod(eff(), m);
        if (!r.ok) throw r.error;
      }
      const rt = runtimeMember(node, m.name);
      if (rt.kind === "field") {
        throw new DeclareError(
          `${owner}.${m.name}: '${m.name}' is a built-in field of the runtime ${owner}, not a method — a method may not take its name`,
          m.pos
        );
      }
      if (rt.kind === "object") {
        throw new DeclareError(`${owner}.${m.name}: '${m.name}' is a member of every object — choose another name`, m.pos);
      }
      if (rt.kind === "plumbing") {
        throw new DeclareError(`${owner}.${m.name}: '${m.name}' is runtime plumbing (a $-member) — choose another name`, m.pos);
      }
      // The runtime's implementation is the floor: it enters the snapshot only
      // where no body beneath this one provided the name.
      if (rt.kind === "method" && saysSuper && !methods.has(m.name)) {
        const impl = rt.fn;
        base[m.name] = (...args: unknown[]) => impl.apply(node, args);
      }
      const c = compileBody(m.params.map((p) => p.name), m.body, bodyLabel(owner, m.name, m.bodyPos));
      if ("error" in c) throw new DeclareError(`${owner}.${m.name}(…) ${c.error}`, m.bodyPos);
      const fn = c.fn;
      const mcroot = s.croot;
      methods.set(m.name, (...args: unknown[]) => fn.call(node, node.parent, mcroot, base, ...args));
    }
  }
  for (const [name, installed] of methods) (node as unknown as Record<string, unknown>)[name] = installed;
}

/** What the runtime already has under `name` on `node`, if anything: a METHOD
 *  (a function on the prototype chain below Object.prototype — overridable,
 *  and the `super` floor), a FIELD (an instance property or an accessor —
 *  state, not behaviour), a `$`-member (compiled-form PLUMBING), or a member
 *  of every OBJECT (`toString`, `hasOwnProperty`). Read off descriptors, never
 *  by evaluating the member: an accessor's getter may have preconditions. */
type RuntimeMember =
  | { kind: "none" }
  | { kind: "method"; fn: (...args: unknown[]) => unknown }
  | { kind: "field" }
  | { kind: "plumbing" }
  | { kind: "object" };
function runtimeMember(node: object, name: string): RuntimeMember {
  if (!(name in node)) return { kind: "none" };
  if (name.startsWith("$")) return { kind: "plumbing" };
  if (Object.hasOwn(node, name)) return { kind: "field" };
  for (let p = Object.getPrototypeOf(node) as object | null; p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p) as object | null) {
    const d = Object.getOwnPropertyDescriptor(p, name);
    if (d === undefined) continue;
    return typeof d.value === "function" ? { kind: "method", fn: d.value as (...args: unknown[]) => unknown } : { kind: "field" };
  }
  return { kind: "object" };
}

/** The attribute channels of `sources`, nearest provider winning. Map-insertion
 *  order IS the ruled precedence — class bodies base → leaf, then the use site
 *  — so a derived body overrides its base's and the instance overrides the
 *  class's; only the winner installs, so a class-body `{ }` binding and an
 *  instance literal on one slot never fight over ownership. */
/** The geometry a layout places — where a class's own binding is a default. */
const CLASS_DEFAULT_GEOMETRY: ReadonlySet<string> = new Set(["x", "y", "width", "height"]);

function mergeAttrs(sources: readonly MemberSource[]): Map<string, { attr: Attr; croot: View | null; useSite: boolean }> {
  const attrs = new Map<string, { attr: Attr; croot: View | null; useSite: boolean }>();
  const last = sources.length - 1; // memberSources puts the USE SITE last
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    for (const a of s.el.attrs) attrs.set(a.name, { attr: a, croot: s.croot, useSite: i === last });
  }
  return attrs;
}

/** A bare `[ … ]` literal on an array slot, materialized: plain values —
 *  numbers, strings, booleans, null, colors — frozen, because a bare literal
 *  is set once and the value the slot holds is not something a later push
 *  should appear to change. check.ts vetted the item kinds. */
function literalList(items: readonly Literal[]): readonly unknown[] {
  return Object.freeze(items.map((it) => {
    if (it.kind === "number" || it.kind === "string" || it.kind === "value") return it.value;
    if (it.kind === "hexColor") { const c = coerce({ kind: "color" }, it); return c.ok ? c.value : null; }
    if (it.kind === "ident") {
      if (it.name === "null") return null;
      if (it.name === "true") return true;
      if (it.name === "false") return false;
      const c = coerce({ kind: "color" }, it);
      return c.ok ? c.value : null;
    }
    return null;
  }));
}

/** Land one attribute of a NON-VIEW node — a data node, an animator, a group,
 *  a source, a state's own slot. A bare list on an array slot materializes; a
 *  provision applies; a `{ }` binding installs in pass two; a literal lands
 *  now. A `:path` is refused (a cursor belongs to a view — `pathRefusal` says
 *  so in the family's words) and so is a percent (no axis to resolve against).
 *  Returns the landed literal, when one landed (a group reads its cascade off
 *  it), else null. */
function landNodeAttr(
  node: Node,
  attr: Attr,
  croot: View | null,
  owner: string,
  eff: () => ClassSchema,
  ctx: Ctx,
  pathRefusal: string
): { literal: unknown } | null {
  const self = node as unknown as Record<string, unknown>;
  if (attr.route === "list" && attr.value.kind === "list") {
    const items = literalList(attr.value.items);
    self[attr.name] = items;
    return { literal: items };
  }
  const r = routeAttr(attr, owner, eff, ctx);
  if (!r.ok) throw r.error;
  if (applyProvision(r, node, attr, ctx, croot)) return null;
  if ("binding" in r) {
    ctx.pending.push({ view: node, attr, code: r.binding.src, classroot: croot });
    return null;
  }
  if ("datapath" in r) {
    throw new DeclareError(`${owner}.${attr.name} = :${r.datapath.path}: ${pathRefusal}`, r.datapath.pos);
  }
  if (isPercent(r.value)) {
    throw new DeclareError(`${owner}.${attr.name}: no axis to resolve a percent against`, attr.value.pos);
  }
  self[attr.name] = r.value;
  return { literal: r.value };
}

/** A non-view node's declared defaults stand as rules exactly as a view's do
 *  (construct(), after its attributes): queued after the node's own attribute
 *  channels, so one installs only on a slot none of them set or bound. */
function queueDeclaredRules(node: Node, ctx: Ctx): void {
  for (const [n, rec] of declaredRules(node)) ctx.pending.push({ view: node as View, declDefault: n, rec });
}

/** The shared front of every non-view family's construction — the same steps
 *  construct() takes for a view: resolve the class (a built-in, or a program
 *  class synthesized over one, its declared attributes installed as reactive
 *  slots; inline use-site declarations the same way), take the effective
 *  schema, gather the member sources, install the methods. What differs per
 *  family — a data node's JSON body, a group's members, a state's overrides —
 *  is that path's own business after this. */
/** Where a node was written, so a refusal that lands inside a library class can
 *  name the place in the author's code that built it (errors.ts authorSite). */
function noteCreatedAt(node: object, el: Element): void {
  if (el.pos?.line !== undefined) (node as { $createdAt?: unknown }).$createdAt = { tag: el.tag, line: el.pos.line, col: el.pos.col, file: el.pos.file };
}

function beginNode(el: Element, family: Family, outer: View | null, ctx: Ctx): {
  node: Node; eff: () => ClassSchema; sources: MemberSource[];
} {
  if (el.raw !== undefined && family !== "data") {
    throw new DeclareError(`only a Dataset carries a { } body — a ${el.tag}'s members go in [ ]`, el.raw.pos);
  }
  const baseCtor = Object.hasOwn(ctx.tags, el.tag) ? ctx.tags[el.tag] : null;
  if (baseCtor === null) throw new DeclareError(`unknown class '${el.tag}'`, el.pos);
  const node = new (ctorWithDecls(el, baseCtor, (n) => ctx.shapes.has(n)))() as unknown as Node;
  node.classroot = outer;
  noteCreatedAt(node, el);
  const eff = effOf(el, ctx);
  const sources = memberSources(el, node, outer, ctx.classes.get(el.tag));
  installMethods(node, sources, el.tag, eff, ctx);
  return { node, eff, sources };
}

/** The effective schema of `el` (its class plus its inline declarations), for
 *  the validators of an untrusted tree — asked of the router, only then. */
function effOf(el: { tag: string; decls: readonly AttrDecl[] }, ctx: Ctx): () => ClassSchema {
  return () => {
    const eff = ctx.router().effOf(el.tag, el.decls);
    if (eff === null) throw new DeclareError(`unknown class '${el.tag}'`);
    return eff;
  };
}

/** Is `ctor` one of `table`'s classes, or a subclass of one? */
function inTable(ctor: abstract new () => object, table: Readonly<Record<string, abstract new () => object>>): boolean {
  for (const C of Object.values(table)) if (ctor === C || ctor.prototype instanceof C) return true;
  return false;
}

/** Which construction path `tag` takes, or null for a name the program does not
 *  construct. A program class is a real subclass of its base (synthesize), so
 *  its family is its base's: `class Feed extends DataSource` is data,
 *  `class Hot extends Keys` a source. */
function familyOf(tag: string, ctx: Ctx): Family | null {
  const known = ctx.families.get(tag);
  if (known !== undefined) return known;
  let family: Family | null = null;
  if (Object.hasOwn(ctx.layoutCtors, tag) || Object.hasOwn(LAYOUTS, tag)) family = "layout";
  else if (Object.hasOwn(ctx.tags, tag)) {
    const ctor = ctx.tags[tag];
    family = inTable(ctor, DATA) ? "data"
      : inTable(ctor, ANIMATORS) ? "animator"
      : inTable(ctor, ANIMATOR_GROUPS) ? "group"
      // SOURCES: Keys, Focus, Tooltips (sources.ts) and the transports (streams.ts)
      : inTable(ctor, SOURCES) ? "source"
      : inTable(ctor, STATES) ? "state"
      : ctor === View || ctor.prototype instanceof View ? "view"
      : "node";
  }
  ctx.families.set(tag, family);
  return family;
}

/** Build one element's node and its members — timed, by class, when a profile records. */
function construct(el: Element, outer: View | null, ctx: Ctx, parentEl: Element | null): Node {
  const p = profileHook;
  if (p === null) return constructNode(el, outer, ctx, parentEl);
  p.begin();
  const t0 = performance.now();
  try { return constructNode(el, outer, ctx, parentEl); }
  finally { p.spent("build", el.tag, performance.now() - t0); }
}
function constructNode(el: Element, outer: View | null, ctx: Ctx, parentEl: Element | null): Node {
  // Own-key lookups: a tag named `constructor` must not resolve through
  // Object.prototype.
  const baseCtor = Object.hasOwn(ctx.tags, el.tag) ? ctx.tags[el.tag] : null;
  const family = familyOf(el.tag, ctx);
  if (family === "layout") {
    // Mirrors check's refusal (a layout is never a tree element), so a
    // direct instantiate of an unchecked tree dies with the same guidance.
    throw new DeclareError(
      `'${el.tag}' is a layout — a layout is an attribute, not a child: write 'layout: ${el.tag} [ … ]' on the view it arranges`,
      el.pos
    );
  }
  if (family === "data") return constructData(el, outer, ctx);
  if (family === "animator") return constructAnimator(el, outer, ctx);
  if (family === "group") return constructAnimatorGroup(el, outer, ctx);
  if (family === "source") return constructSource(el, outer, ctx);
  if (family === "state") return constructState(el, outer, ctx, parentEl);
  if (baseCtor === null || family === null) throw new DeclareError(`unknown class '${el.tag}'`, el.pos);
  const user = ctx.classes.get(el.tag);
  const view = new (ctorWithDecls(el, baseCtor, (n) => ctx.shapes.has(n)))();
  view.classroot = outer;
  noteCreatedAt(view, el);
  // The `classroot` for members written at THIS element's site: the enclosing
  // scope — or, at the tree root, the root itself (its members are written
  // in its own body: the anonymous App class's).
  const croot = outer ?? view;
  const eff = effOf(el, ctx);

  // Merge the member sources: class-body chain base→leaf (classroot = this
  // instance), then the use site (classroot = the outer scope). Same-named
  // members: the nearest provider wins — a derived body overrides its base's,
  // the instance overrides the class's — and only the winner installs, so a
  // class-body `{ }` binding and an instance literal on one slot never fight
  // over ownership.
  const sources = memberSources(el, view, outer, user);
  // Stamp the navigation target (capabilities.md §6, links.ts): the leaf-most
  // source with a `link` wins — a use-site override beats the class body, the
  // same nearest-wins rule the methods/attrs merge below follows. Read only by
  // the static extractor; runtime navigation is the handler's own openURL(to).
  for (const s of sources) if (s.el.link) view.$navLink = s.el.link;
  // Attribute channels land in the ruled precedence order (mergeAttrs): class-
  // body sets base→leaf (rank 4), then the use site (rank 5). (The retired
  // `styles` bundle-on-a-view channel used to sit between them — provided values
  // and subclassing replace it; `style` bundles survive only as the `<span
  // class>` run vehicle in RichText.)
  const attrs = mergeAttrs(sources);
  // `keyBindings` is read layer by layer (key-bindings.md): every source that
  // declares it keeps its own table, use site first, then each class body from
  // the leaf down — declaring it adds a layer and never replaces one. The walk
  // reads them when a key arrives (focus.ts walkKeys); nothing is bound here.
  if (attrs.has("keyBindings")) {
    const layers: KeyLayer[] = [];
    for (let i = sources.length - 1; i >= 0; i--) {
      for (const a of sources[i].el.attrs) if (a.name === "keyBindings") layers.push({ attr: a, croot: sources[i].croot });
    }
    (view as unknown as { $keyLayers?: KeyLayer[] }).$keyLayers = layers;
    attrs.delete("keyBindings");
  }

  // Class-typed provisions (View.layout): the nearest provider wins across
  // class bodies → use site, in either form — the member `layout: SimpleLayout
  // [ … ]` or the cancelling literal `layout = null` (how a use site turns an
  // inherited arrangement off; the null itself lands through the ordinary
  // literal pass). Only the winning element builds a strategy, in pass two.
  // The winner keeps its source's `classroot`, like any member: a layout written
  // in a class body reads that class's instance, one written at the use site the
  // enclosing scope.
  // A layout arranges the children written beside it. Once a body names a
  // `defaultPlacement`, the later sources' children (a subclass's, the use site's)
  // go into that child, and a layout written with them goes there too, as that
  // child's. The instance keeps its own: the last one written in or before the
  // body that names the placement. One layout per view — two views, two slots.
  let layoutEl: Element | null = null;
  let layoutCroot: View = croot;
  let placedLayout: { el: Element; croot: View; from: Element } | null = null;
  let placing = false;
  for (const s of sources) {
    // `layout = null` cancels; another class-typed attribute (`restoresFocusTo`,
    // a program's `editor: Editor?`) set beside it leaves the layout alone
    for (const a of s.el.attrs) {
      if (a.route === "class" && a.name === "layout" && !placing) layoutEl = null;
    }
    for (const c of s.el.children) {
      if (c.classSlot === undefined) continue;
      if (placing) placedLayout = { el: c, croot: s.croot ?? croot, from: s.el };
      else { layoutEl = c; layoutCroot = s.croot ?? croot; }
    }
    if (placementName(s.el) !== null) placing = true;
  }
  // Methods first (installMethods: the super rule, the runtime-member guard),
  // then the attribute channels.
  installMethods(view, sources, el.tag, eff, ctx);
  for (const { attr, croot: acroot, useSite } of attrs.values()) {
    const route = attr.route;
    // A bare `[tl, tr, br, bl]` on a radius slot — check.ts vetted the shape.
    if (route === "corners" && attr.value.kind === "list") {
      (view as unknown as Record<string, unknown>)[attr.name] =
        Object.freeze(attr.value.items.map((it) => (it.kind === "number" ? it.value : 0)));
      continue;
    }
    // A bare `[ … ]` on an array slot — the literal form check.ts validated.
    // Frozen like the styling lists: a bare literal is set once, so the value
    // the slot holds is not something a later push should appear to change.
    if (route === "list" && attr.value.kind === "list") {
      (view as unknown as Record<string, unknown>)[attr.name] = literalList(attr.value.items);
      continue;
    }
    // `theme = Cupertino` → the named theme record (a declared Theme slot),
    // resolved against the presets plus the program's own `theme` declarations.
    if (route === "theme" && attr.value.kind === "ident" && attr.value.name !== "null") {
      (view as unknown as Record<string, unknown>)[attr.name] = themeByName(ctx, attr.value.name, attr.value.pos);
      continue;
    }
    // `fontFamily = ["Helvetica Neue", "sans-serif"]` → one ordered family chain.
    // A bare string falls through to coercion. A font is an object reached in a
    // { } (`fontFamily = { app.brand }`) — a bare name is refused by the checker
    // and thrown here for an unchecked tree.
    if (route === "font" && ((attr.value.kind === "ident" && attr.value.name !== "null") || attr.value.kind === "list")) {
      const items = attr.value.kind === "ident" ? [attr.value] : attr.value.items;
      const family = items.map((i) => {
        if (i.kind === "string") return i.value;
        throw new DeclareError(i.kind === "ident" ? diag`'${i.name}' is not a family — ${fontObjectHint(i.name)}` : diag`a fontFamily list holds family strings`, i.pos);
      }).join(", ");
      (view as unknown as Record<string, unknown>)[attr.name] = family;
      continue;
    }
    const r = routeAttr(attr, el.tag, eff, ctx);
    if (!r.ok) throw r.error;
    if (applyProvision(r, view, attr, ctx, acroot)) continue;
    if ("binding" in r) {
      if (route === "cursor") {
        ctx.pending.push({ view, attr, cursorCode: r.binding.src, classroot: acroot });
      } else if (!useSite && CLASS_DEFAULT_GEOMETRY.has(attr.name)) {
        // A CLASS'S OWN PLACE is a default, not a claim (TextLabel's optical
        // centring, an Icon's y): it stands where nothing else places the
        // view, and yields to a parent layout that does — as a literal does
        // (layout-ownership.md: a literal is a base). Only what the USE SITE
        // binds is a claim a layout conflicts with.
        ctx.pending.push({ view, attr, code: r.binding.src, classroot: acroot, yielding: true });
      } else {
        ctx.pending.push({ view, attr, code: r.binding.src, classroot: acroot });
      }
    } else if ("datapath" in r) {
      if (route === "cursor") {
        if (r.datapath.many) {
          // A many-path replicates the element it sits on — the PARENT's
          // walk consumes it (appendChildren); reaching here means the many
          // is on a body root or a direct construct, which check refuses.
          throw new DeclareError(
            `':${r.datapath.path}[]' makes many instances — a replication belongs on a child element, not here`,
            r.datapath.pos
          );
        }
        // The D4 legality table, enforced here too for the unchecked-tree
        // path (check refuses at compile time): a cursor is ONE static place.
        const cSegs = r.datapath.plan === undefined ? null : staticSegs(r.datapath.plan);
        if (r.datapath.plan !== undefined && cSegs === null) {
          throw new DeclareError(
            `datapath = :${r.datapath.path} — a cursor is ONE place; a selective or data-resolved path matches elsewhere. Read it as a value, or replicate over it: datapath = :${r.datapath.path}[]`,
            r.datapath.pos
          );
        }
        ctx.pending.push({ view, attr, cursorPath: cSegs ?? r.datapath.path });
      } else {
        ctx.pending.push({ view, attr, dataPath: r.datapath.path, type: slotTypeOf(attr, el.tag), plan: r.datapath.plan });
      }
    } else if (isPercent(r.value)) {
      // a class's own percent or alignment is a default too, like its { } (above)
      ctx.pending.push(!useSite && CLASS_DEFAULT_GEOMETRY.has(attr.name) ? { view, attr, percent: r.value.percent, yielding: true } : { view, attr, percent: r.value.percent });
    } else if (isAlign(r.value)) {
      ctx.pending.push(!useSite && CLASS_DEFAULT_GEOMETRY.has(attr.name) ? { view, attr, align: r.value.align, yielding: true } : { view, attr, align: r.value.align });
    } else {
      // checkAttr guarantees the value matches the field's declared type, so
      // this dynamic assignment (the parse-path bridge) is sound.
      (view as unknown as Record<string, unknown>)[attr.name] = r.value;
      // A literal installs no Constraint, so there is nowhere else to hang the
      // line that wrote it — and a geometry literal is exactly the value a
      // layout's claim can discard (layout.ts). Kept for those five slots only.
      if (useSite) noteUseSiteSet(view, attr.name, attr.value.pos);
    }
  }
  // Its declared defaults' rules, after its own attributes: one installs only
  // on a slot none of them set or bound (bindDeclDefault).
  for (const [n, rec] of declaredRules(view)) ctx.pending.push({ view: view as View, declDefault: n, rec });
  // THE LAYOUT INSTALLS AFTER THE VIEW'S OWN GEOMETRY. A strategy's first
  // probe decides which slots it claims — ResponsiveLayout picks its tier from
  // the room it is given — and until 2026-09-21 this arm was pushed BEFORE the
  // node's attribute channels, so a `width = 100%` view was probed at width 0:
  // the `from: 0` stack tier matched, claimed y, and a child's `y = center`
  // (the reference's own idiom for the cross axis of a row) was refused at
  // boot against a claim the real tier never makes. A literal `y` survived
  // only because the shape watcher rearmed once the width landed — which is
  // how the homepage came to carry `y = 15` where `center` belonged. After the
  // attrs, the probe reads what the author wrote. The children's own bindings
  // still land after this (a probe reads their literals now, and the pass
  // re-places on its tracked reads); only the ARRANGED view's geometry has to
  // precede the claim.
  const layoutEntry = layoutEl !== null ? { view, layoutEl, of: layoutEl.classSlot!, classroot: layoutCroot } : null;
  if (layoutEntry !== null) ctx.pending.push(layoutEntry);
  // Children: the class bodies' (they belong to every instance, scoped to
  // it), then the use site's — concatenated, never merged: tree order is
  // paint order, deliberately semantic. `slot` threads the block-position
  // anchor for replications across the sources (R8).
  //
  // DEFAULT PLACEMENT: a class body may name one of its own children
  // (`defaultPlacement = body`); the children every LATER source writes — a
  // subclass body, the use site — go into that child instead, appended in
  // order. The class's own children are never placed; a later class may name
  // a placement of its own for the sources after it. Placement carries VIEWS:
  // a member with no view — a Spring, an Animator, a State, Keys, a Dataset,
  // a Node — configures the instance it is written on, and stays on it (a
  // subclass's `Spring [ attribute = tiltA ]` drives the instance's tiltA,
  // not the placement target's).
  const slot: ChildSlot = { prev: null };
  let place: { target: View; slot: ChildSlot } | null = null;
  const into = (from: Element, fromCroot: View): void => {
    if (place === null) { appendChildren(from, view, fromCroot, ctx, el, slot); return; }
    // a child with `exists` is a State standing for it, and is placed as the child would be
    const isView = (c: Element): boolean =>
      c.classSlot !== undefined || familyOf(c.tag, ctx) === "view" || (c.existsOf === true && c.children.length === 1 && isView(c.children[0]));
    const members = from.children.filter((c) => !isView(c));
    if (members.length > 0) appendChildren({ ...from, children: members }, view, fromCroot, ctx, el, slot);
    const views = members.length > 0 ? { ...from, children: from.children.filter(isView) } : from;
    appendChildren(views, place.target, fromCroot, ctx, el, place.slot);
    hoistPlacedNames(views, view, place.target);
    // the layout written with them goes with them, to the view that holds them, in
    // place of that view's own (replaced, not swapped after the fact, so nothing it
    // placed is left behind)
    if (placedLayout !== null && from === placedLayout.from) {
      const target = place.target;
      const entry = { view: target, layoutEl: placedLayout.el, of: placedLayout.el.classSlot!, classroot: placedLayout.croot };
      const own = ctx.pending.findIndex((q) => "layoutEl" in q && q.view === target);
      if (own >= 0) ctx.pending.splice(own, 1, entry);
      else ctx.pending.push(entry);
    }
  };
  if (user !== undefined) {
    if (ctx.expanding.has(el.tag)) {
      throw new DeclareError(`class ${el.tag} contains itself — a class may not appear inside its own body`, el.pos);
    }
    ctx.expanding.add(el.tag);
    try {
      for (const body of user.chain) {
        into(body, view);
        const named = placementName(body);
        if (named !== null) {
          const target = findNamedChild(view, named);
          if (target === null) throw new DeclareError(`defaultPlacement = ${named} — '${el.tag}' has no child named '${named}' to place children into`, body.pos);
          place = { target, slot: { prev: target.children.length > 0 ? target.children[target.children.length - 1] : null } };
        }
      }
    } finally {
      ctx.expanding.delete(el.tag);
    }
  }
  into(el, croot);
  return view;
}

/** The child a class body names as its `defaultPlacement`, or null. */
function placementName(body: Element): string | null {
  const a = body.attrs.find((x) => x.name === "defaultPlacement");
  if (a === undefined) return null;
  const v = a.value as { kind: string; name?: string; value?: unknown };
  return v.kind === "ident" && typeof v.name === "string" ? v.name : typeof v.value === "string" ? v.value : null;
}

/** A named child anywhere under `root` (named children are properties on
 *  their own parent) — breadth-first, so the shallowest of a name wins. */
function findNamedChild(root: View, name: string): View | null {
  const queue: View[] = [root];
  while (queue.length > 0) {
    const v = queue.shift()!;
    const hit = (v as unknown as Record<string, unknown>)[name];
    if (hit instanceof View && hit.parent === v) return hit;
    for (const c of v.children) if (c instanceof View) queue.push(c);
  }
  return null;
}

/** A placed source's named children stay reachable from the instance that
 *  wrote them (`classroot.figs`), not only from the child they were placed in. */
function hoistPlacedNames(from: Element, view: View, target: View): void {
  if (target === view) return;
  for (const c of from.children) {
    // a child with `exists` comes and goes: its name reads the target's, live
    if (c.existsOf === true) {
      const name = c.children[0]?.name ?? null;
      if (name !== null && !(name in view)) {
        Object.defineProperty(view, name, { configurable: true, enumerable: false, get: () => (target as unknown as Record<string, unknown>)[name] });
      }
      continue;
    }
    if (c.name === null || c.classSlot !== undefined) continue;
    const child = (target as unknown as Record<string, unknown>)[c.name];
    if (child !== undefined && !(c.name in view)) (view as unknown as Record<string, unknown>)[c.name] = child;
  }
}

/** Construct a data node (R8): a Dataset adopts its embedded JSON, a
 *  DataSource waits for fetch. Members install like a view's (beginNode: the
 *  class chain then the use site — literals now, `{ }` bindings in pass two,
 *  methods with the super rule); only the JSON body is the family's own. A
 *  data node has no children: its structure is its data. Mirrors
 *  checkDataNode for unchecked trees. */
function constructData(el: Element, outer: View | null, ctx: Ctx): Node {
  const { node, eff, sources } = beginNode(el, "data", outer, ctx);
  // Members: a data node holds no views, but non-visual members — a derived
  // Dataset over its records, a Time — construct under it like any node's.
  const slot: ChildSlot = { prev: null };
  for (const s of sources) {
    for (const c of s.el.children) {
      const cf = familyOf(c.tag, ctx);
      if (cf === "view" || cf === "layout") throw new DeclareError(`a data node holds no views — its structure is its data; a non-visual member (a derived Dataset over its records, a Time) is welcome`, c.pos);
    }
    appendChildren(s.el, node as unknown as View, s.croot ?? (node as unknown as View), ctx, el, slot);
  }
  for (const { attr, croot } of mergeAttrs(sources).values()) {
    landNodeAttr(node, attr, croot, el.tag, eff, ctx, diag`a data node is where data lives — a :path reads a view's cursor`);
  }
  queueDeclaredRules(node, ctx);
  if (!(DATA.DataSource !== undefined && node instanceof DATA.DataSource)) {
    // A literal `{ }` body OR a derived `contents = { … }` (bound above via
    // pass two, from any member source) — one or the other. The derived case
    // leaves value null until the contents constraint first runs, which
    // mirrors it into value.
    const derived = sources.some((s) => s.el.attrs.some((a) => a.name === "contents"));
    if (el.raw === undefined && !derived) {
      throw new DeclareError(
        `a Dataset needs data — a JSON body '{ … }' or a derived 'contents = { … }'`,
        el.pos
      );
    }
    if (el.raw !== undefined) {
      let value: unknown;
      try {
        value = JSON.parse(el.raw.src);
      } catch (e) {
        throw jsonBodyError(el.name ?? el.tag, el.raw, e);
      }
      // Validate the EMBEDDED body against a declared schema at build —
      // static data fails loudly and early (B4; a DataSource validates the
      // same way at arrival, landing in .failed).
      const shape = (node as Dataset).schema;
      if (shape !== null) {
        const err = validateDoc(value, shape);
        if (err !== null) {
          throw new DeclareError(
            `${el.name ?? el.tag}: the embedded data does not match the schema — ${err}`,
            el.raw.pos
          );
        }
      }
      (node as Dataset).value = value;
    }
  } else if (el.raw !== undefined) {
    throw new DeclareError(`a ${el.tag}'s data arrives from its url — only a Dataset embeds a { } body`, el.raw.pos);
  }
  return node;
}

/** Construct an animator node (animation.md §1–§3): a non-visual Node member
 *  that drives a target slot. Members install like a view's (beginNode) —
 *  the on* handlers and any plain method, then the attributes; the built-in
 *  guard protects start()/stop()/tick exactly as it does a View's own. The
 *  numeric-slot check is the checker's (it needs parent context); the guards
 *  here mirror checkAnimatorNode so a direct instantiate of an unchecked tree
 *  still fails soundly. `target` defaults to the parent — resolved at start()
 *  (this.parent) — so nothing to wire here. */
function constructAnimator(el: Element, outer: View | null, ctx: Ctx): Node {
  const { node, eff, sources } = beginNode(el, "animator", outer, ctx);
  for (const s of sources) {
    for (const c of s.el.children) throw new DeclareError(`an animator drives an attribute — it has no children`, c.pos);
  }
  for (const { attr, croot } of mergeAttrs(sources).values()) {
    landNodeAttr(node, attr, croot, el.tag, eff, ctx, "an animator attribute is a value or a { }, not a data read");
  }
  queueDeclaredRules(node, ctx);
  return node;
}

/** Construct a SOURCE node — a non-visual member whose handlers are called from
 *  outside the tree (sources.ts: `Keys`, `Focus`, `Tooltips`; streams.ts: the transports).
 *  Like an animator it carries attributes plus handlers; unlike one it drives no
 *  slot, so none of the animator's target checking applies. Its subscriptions
 *  are wired by initTree's autoStart — the same lifecycle hook an animator uses,
 *  which is also why a source costs nothing for a handler nobody declared. */
function constructSource(el: Element, outer: View | null, ctx: Ctx): Node {
  const { node, eff, sources } = beginNode(el, "source", outer, ctx);
  for (const s of sources) {
    for (const c of s.el.children) {
      throw new DeclareError(`a ${el.tag} takes no children — it delivers events to its handlers, it is not a container`, c.pos);
    }
  }
  for (const { attr, croot } of mergeAttrs(sources).values()) {
    landNodeAttr(node, attr, croot, el.tag, eff, ctx, diag`a source attribute is a value or a { }, not a data read`);
  }
  queueDeclaredRules(node, ctx);
  return node;
}

/** The attributes an AnimatorGroup cascades to a member that omits its own (the
 *  LZX default-cascade, LzAnimatorGroup.lzs:373–399). Group-level controls
 *  (process / repeat / started / paused) and events / name are NOT cascaded. */
const CASCADE_ATTRS: ReadonlySet<string> = new Set([
  "attribute",
  "to",
  "from",
  "duration",
  "easing",
  "relative",
]);

/** Construct an animatorgroup node (animation.md §1, §4): a non-visual Node
 *  member that coordinates its child animators (and nested groups). Like an
 *  animator it installs on* handlers + built-in start()/stop() and lands its
 *  own literal attributes; unlike an animator its children are its MEMBERS —
 *  each is constructed, linked, marked group-driven (so it never self-registers
 *  with the clock), and given any of the group's cascadeable attributes it did
 *  not set itself. `inherited` carries an enclosing group's effective cascade
 *  (empty at the top level), so the LZX default-cascade threads transitively
 *  through nested groups — a member inherits from its group, which inherited
 *  from its group, own settings overriding at each level. The guards mirror
 *  checkAnimatorGroupNode so a direct instantiate of an unchecked tree still
 *  fails soundly. */
function constructAnimatorGroup(
  el: Element,
  outer: View | null,
  ctx: Ctx,
  inherited: Record<string, unknown> = {}
): Node {
  const { node, eff, sources } = beginNode(el, "group", outer, ctx);
  // The effective cascade for members: what this group inherited, overlaid with
  // its own cascadeable literals — from any member source, nearest winning (a
  // `{ }`-bound cascade attribute stays on the group — v1 does not cascade
  // bindings).
  const cascade: Record<string, unknown> = { ...inherited };
  for (const { attr, croot } of mergeAttrs(sources).values()) {
    const landed = landNodeAttr(node, attr, croot, el.tag, eff, ctx, "an animator attribute is a value or a { }, not a data read");
    if (landed !== null && CASCADE_ATTRS.has(attr.name)) cascade[attr.name] = landed.literal;
  }
  queueDeclaredRules(node, ctx);
  // Members: each child animator / nested group, linked under the group and
  // group-driven — the class bodies' members (they belong to every instance,
  // scoped to it), then the use site's, concatenated like a view's children.
  // An animator inherits the group's cascade for attributes it omitted; a
  // nested group is threaded the effective cascade so ITS members inherit
  // transitively (constructed directly, not via the generic dispatch, to carry
  // the cascade down). A member's own class chain is its own affair: a member
  // that SETS a cascaded attribute in its class body has set it.
  for (const s of sources) {
    for (const childEl of s.el.children) {
      const cf = familyOf(childEl.tag, ctx);
      if (cf !== "animator" && cf !== "group") {
        throw new DeclareError(
          `an ${el.tag} coordinates animators — '${childEl.tag}' is not an Animator or AnimatorGroup`,
          childEl.pos
        );
      }
      let member: Node;
      if (cf === "group") {
        member = constructAnimatorGroup(childEl, s.croot, ctx, cascade);
      } else {
        member = constructAnimator(childEl, s.croot, ctx);
        const memberSet = new Set<string>();
        for (const body of ctx.classes.get(childEl.tag)?.chain ?? []) for (const a of body.attrs) memberSet.add(a.name);
        for (const a of childEl.attrs) memberSet.add(a.name);
        for (const k of Object.keys(cascade)) {
          if (!memberSet.has(k)) (member as unknown as Record<string, unknown>)[k] = cascade[k];
        }
      }
      node.$appendChild(member);
      (member as Animator | AnimatorGroup).$markGrouped();
    }
  }
  return node;
}

/** Construct a state node (docs/system-design/states.md): a non-visual member whose
 *  body OVERRIDES the enclosing view's slots and adds a conditional child
 *  subtree, both switched by `applied`. Unlike an animator its body does NOT
 *  install onto itself — the overrides and child templates are CAPTURED for
 *  apply time (the enclosing view, the target, links only after this returns).
 *  `applied` (a literal now, a `{ }` gate in pass two) and the on* handlers do
 *  install on the node. `parentEl` (the enclosing view's element) is the view the
 *  overrides target. The guards mirror checkStateNode so a direct instantiate of
 *  an unchecked tree still fails soundly. */
function constructState(
  el: Element,
  outer: View | null,
  ctx: Ctx,
  parentEl: Element | null
): Node {
  const { node, eff, sources } = beginNode(el, "state", outer, ctx) as { node: State; eff: () => ClassSchema; sources: MemberSource[] };
  const label = el.name ?? el.tag;
  // Attributes: the state's OWN slots — `applied`, the control (a literal now,
  // a `{ }` gate in pass two), and any attribute its class declares — land on
  // the node. Every other attribute is an OVERRIDE on the enclosing view —
  // captured as a slot + a factory that builds a FRESH driving Constraint each
  // apply, coerced / compiled against the parent's schema (the view it
  // targets). Overrides come from every member source, nearest winning: a
  // state class's body carries the overrides every instance applies, and a
  // use site adds to or replaces them.
  const overrides: Override[] = [];
  for (const { attr: a, croot } of mergeAttrs(sources).values()) {
    if (a.route !== "override") {
      landNodeAttr(node, a, croot, el.tag, eff, ctx, diag`a state's own slot is a value or a { }, not a data read`);
      continue;
    }
    if (parentEl === null) {
      throw new DeclareError(`a ${el.tag} overrides its enclosing view's attributes, but '${a.name}' has no view to target here`, a.value.pos);
    }
    // An override literal coerces by the VIEW's slot. A state class's body is
    // written for whatever view each use puts it in, so a literal there that
    // stayed as written carries no type: it is asked of the router, here, where
    // the view is known.
    const viewEff = effOf(parentEl, ctx);
    if (!ctx.trusted && ctx.router().typeIn(viewEff(), a.name) === null) {
      throw new DeclareError(stateProvidedMessage(el, a), a.value.pos);
    }
    const v = a.value;
    const type = a.slotType !== undefined || v.kind === "value" || v.kind === "code" || v.kind === "path"
      ? a.slotType
      : ctx.router().typeIn(viewEff(), a.name);
    const r = routeAttr(a, parentEl.tag, viewEff, ctx, type);
    if (!r.ok) throw r.error;
    const slot = a.name;
    if ("binding" in r) {
      const c = compileExpr(r.binding.src, bodyLabel(parentEl.tag, slot, a.value.pos));
      if ("error" in c) throw new DeclareError(`${parentEl.tag}.${slot} = { … } ${c.error}`, a.value.pos);
      const fn = c.fn;
      overrides.push({
        slot,
        make: (t) => new Constraint(`${declareName(t)}.${slot} (state ${label})`, () => fn.call(t, t.parent, croot), (v) => setBound(t, slot, v)),
      });
    } else if ("datapath" in r) {
      throw new DeclareError(`${el.tag}.${slot}: a state override is a value or a { }, not a data read`, a.value.pos);
    } else if ("provision" in r) {
      throw new DeclareError(stateProvidedMessage(el, a), a.value.pos);
    } else {
      const value = r.value;
      const pos = a.value.pos;
      // a percent or a position literal resolves against the parent as the
      // same one declared on the view does — not stored as the literal
      overrides.push({
        slot,
        make: isPercent(value) ? (t) => percentRule(t, slot, value.percent, pos)
          : isAlign(value) && (slot === "x" || slot === "y") ? (t) => alignRule(t, slot, value.align, pos)
          : (t) => new Constraint(`${declareName(t)}.${slot} (state ${label})`, () => value, (v) => setBound(t, slot, v)),
      });
    }
  }
  node.overrides = overrides;
  // Child subtree: captured as templates + the materializer. Each template
  // keeps the classroot of the source it was written in — the state instance
  // for a class body's children, the use site's scope for its own.
  node.childTemplates = sources.flatMap((s) => s.el.children.map((c) => ({ el: c, croot: s.croot })));
  node.materialize = nodeMaterializer(ctx);
  return node;
}

/** Build a layout strategy from its element (checkClassValue has just
 *  validated it): construct the class, land the literal attributes through
 *  its reactive setters — axis and spacing get the full attribute lifecycle,
 *  which is what makes `strategy.spacing = 12` a live re-flow later. */
function buildLayout(el: Element, owner: View, croot: View, ctx: Ctx): Layout {
  const userClass = ctx.classes.get(el.tag);
  // A user-authored layout (`class X extends TweenLayout [ … ]`): the
  // synthesized ctor carries its declared attributes; install its class-chain
  // methods (place(), …) and any set attributes, mirroring construct().
  if (userClass !== undefined) {
    const layout = new (ctx.layoutCtors[el.tag] as new () => Layout)();
    (layout as unknown as { parent: unknown }).parent = owner;
    installLayoutClass(layout, el, userClass, croot, ctx);
    // THE LIBRARY'S OWN SimpleLayout, unmodified: its tag (a library name no
    // program may take) and nothing of its own at the use site but attribute
    // values. Its arrangement is then known exactly, and the runtime may compute
    // what follows from it without running place() (Layout.$canon). A subclass,
    // or a use site that declares a member or overrides a method, runs as written.
    if (el.tag === "SimpleLayout" && el.methods.length === 0 && el.decls.length === 0 && el.children.length === 0) layout.$canon = "simple";
    return layout;
  }
  // A built-in strategy (SimpleLayout): a literal lands directly; a `{ }` binding
  // installs a constraint over the strategy's slot — the same reactive path a user
  // layout subclass takes (installLayoutClass), so `axis`/`spacing` re-flow live.
  const strategy = new LAYOUTS[el.tag]();
  // Wire the arranged view (its `parent`) BEFORE the strategy's own attributes
  // bind, so an `axis`/`spacing` constraint reading `parent.width` resolves at its
  // first eval — attachTo re-wires the identical ref when the slot is pushed.
  (strategy as unknown as { parent: unknown }).parent = owner;
  const eff = effOf({ tag: el.tag, decls: [] }, ctx);
  for (const a of el.attrs) {
    if (a.value.kind === "code") {
      bindConstraint(strategy, a.name, a.value.src, a.value.pos, croot);
      continue;
    }
    const r = routeAttr(a, el.tag, eff, ctx);
    if (!r.ok) throw r.error;
    if (!("value" in r) || isPercent(r.value)) {
      throw new DeclareError(`${el.tag}.${a.name}: a layout attribute takes a literal or { }`, a.pos);
    }
    (strategy as unknown as Record<string, unknown>)[a.name] = r.value;
  }
  return strategy;
}

/** Install a user layout class's methods and attributes on a freshly-built
 *  strategy — the layout-side mirror of construct()'s install. Methods close
 *  over the layout, so `this` is the strategy and `this.view` its arranged
 *  view; `parent` in a body is that view (Layout.parent), `classroot` the
 *  classroot of the member source the layout was written in. Attributes land as
 *  literals or `{ }` bindings over the layout's own slots (place()/retarget read them). */
function installLayoutClass(layout: Layout, el: Element, uc: UserClass, croot: View, ctx: Ctx): void {
  const eff = effOf(el, ctx);
  const self = layout as unknown as Record<string, unknown>;

  // Methods: class chain base→leaf, then the use site; nearest provider wins,
  // the runtime's own method is the floor — the one installer (installMethods)
  // with every body binding the layout's classroot.
  installMethods(layout as unknown as Node, [...uc.chain, el].map((body) => ({ el: body, croot })), el.tag, eff, ctx);

  // Attributes: class chain base→leaf, then use site; a literal lands directly,
  // a `{ }` binding installs a constraint over the layout's slot.
  const attrs = new Map<string, Attr>();
  for (const body of uc.chain) for (const a of body.attrs) attrs.set(a.name, a);
  for (const a of el.attrs) attrs.set(a.name, a);
  for (const a of attrs.values()) {
    if (a.value.kind === "code") {
      bindConstraint(layout, a.name, a.value.src, a.value.pos, croot);
      continue;
    }
    const r = routeAttr(a, el.tag, eff, ctx);
    if (!r.ok) throw r.error;
    if (!("value" in r) || isPercent(r.value)) {
      throw new DeclareError(`${el.tag}.${a.name}: a layout attribute takes a literal or { }`, a.pos);
    }
    self[a.name] = r.value;
  }
}

/** The many-path attribute (`datapath = :items[]`) that makes an element a
 *  replication template, or null: a many-path on a cursor slot (routed). */
function manyPathOf(el: Element): Attr | null {
  for (const a of el.attrs) if (a.value.kind === "path" && a.value.many && a.route === "cursor") return a;
  return null;
}

/** The running "previous sibling" while a parent's children construct —
 *  what anchors a replication block's position (see replicate.ts). */
interface ChildSlot {
  prev: Node | Replicator | null;
}

/** Construct and link `from`'s child elements under `parentView`. A named
 *  child becomes a real member of its parent (language §4: reachable as
 *  `bg` / `this.bg`) — a plain property, structure like the tree itself.
 *  A member whose name is a class-typed attribute (`layout:`) is that
 *  attribute's VALUE, not a child — construct() consumed it above. A child
 *  whose datapath matches many (R8) is a TEMPLATE: it never constructs
 *  here — the parent gets a Replicator holding this pipeline as a value. */
function appendChildren(from: Element, parentView: View, croot: View, ctx: Ctx, parentEl: Element, slot: ChildSlot): void {
  for (const childEl of from.children) {
    if (childEl.classSlot !== undefined) continue;
    const many = manyPathOf(childEl);
    if (many !== null && many.value.kind === "path") {
      if (childEl.name !== null) {
        throw new DeclareError(
          `a replicated child cannot be named — ':${many.value.path}[]' makes one instance per record, and '${childEl.name}' can only name one; reach the instances through their data`,
          childEl.pos
        );
      }
      // `identityKey = :field` (optional): reconcile by this stable field
      // instead of object identity, so a re-derived collection reuses
      // instances by it.
      const keyAttr = childEl.attrs.find((a) => a.name === "identityKey" && a.value.kind === "path");
      const keyPath = keyAttr !== undefined ? (keyAttr.value as { path: string }).path : null;
      // `virtualize` — the policy slot: replication metadata like `identityKey`,
      // consumed here, stripped from the template by the Replicator. A
      // literal is resolved now; a `{ }` becomes a thunk the Replicator calls
      // from inside its match, so the reads are tracked and the block engages
      // or disengages when the answer changes. Scope note: no instance exists
      // for a block-level value, so `this` is the CONTAINER (the realistic
      // expressions read `app.…` or `classroot.…`). check() validated the form.
      const vAttr = childEl.attrs.find((a) => a.name === "virtualize");
      let policy: VirtualizePolicy = false;
      if (vAttr !== undefined) {
        const wv = vAttr.value as { kind: string; name?: string; src?: string; value?: unknown };
        if (wv.kind === "code") {
          const c = compileExpr(wv.src ?? "");
          if ("error" in c) throw new DeclareError(`virtualize = { … } ${c.error}`, vAttr.value.pos);
          const fn = c.fn;
          policy = () => !!fn.call(parentView, parentView.parent, croot);
        } else {
          policy = wv.kind === "value" ? wv.value === true : wv.name === "true";   // a compiled program carries the value
        }
      }
      // `classFor = { … }` — a class per record (class-for.ts, its own
      // capability: reached only when the program writes it).
      const classOf = childEl.attrs.some((a) => a.name === "classFor") ? classOfFor(childEl, parentView, croot) : null;
      // Windowing (virtualize.ts, its own capability) comes aboard only with
      // a `virtualize` the program wrote.
      const args = [parentView, childEl, many.value.path, croot, materializer(ctx), slot.prev, keyPath,
        (many.value as { plan?: readonly PathSeg[] }).plan ?? null, policy, vAttr !== undefined ? createWindowing : null] as const;
      const replicator = classOf === null ? new Replicator(...args) : new KindedReplicator(classOf, ...args);
      ctx.pending.push({ replicator });
      slot.prev = replicator;
      continue;
    }
    const child = construct(childEl, croot, ctx, parentEl);
    parentView.$appendChild(child);
    // A state caches its declaration-order precedence the moment it links —
    // before any gate fires in pass two or a sibling state inserts children.
    if (child instanceof State) child.$onLinked();
    slot.prev = child;
    if (childEl.name !== null) {
      if (childEl.name in parentView) {
        // The BACKSTOP. The checker refuses this in the source — both the
        // runtime's own surface and a member the class declares, the
        // second with the attribute door named — so what reaches here is a
        // path that skipped the checker (a direct instantiate).
        throw new DeclareError(
          `'${childEl.name}' is already a member of the running ${declareName(parentView)} — choose another name for this child`,
          childEl.pos
        );
      }
      (parentView as unknown as Record<string, unknown>)[childEl.name] = child;
    }
  }
}

const CONTEXTS = new WeakMap<object, Ctx>();

/** May the program `root` was built from mount the island program `name`? A
 *  name it neither writes as a literal nor declares in `ship [ islands ]` is
 *  refused in every mode: a production build never compiled it. Live-edit
 *  channels (`__page__`, `__raw__`) are the host's, not the program's. */
export function islandPermitted(root: object, name: string): boolean {
  if (name.startsWith("__")) return true;
  const allowed = CONTEXTS.get(root)?.permittedIslands ?? null;
  return allowed === null || allowed.has(name);
}

/** Imperative creation (planes.md §7): instantiate `tag` by NAME into
 *  `parent`, on the tree rooted at `root` — the same construct pipeline as
 *  replication (one materializer instance: construct → link → attach →
 *  finish), so a created view is a full citizen: bindings installed, init
 *  fired, discard reachable. `props` are ordinary post-init writes (a
 *  `datapath` prop gives the instance a record context — the replication
 *  convention, reused). Name resolution is the program's registry: a class
 *  referenced ONLY here is invisible to static tracing — keep it with
 *  `use [ Name ]` (instantiation.md §8). Throws loudly on unknown names. */
export function createViewIn(root: View, tag: string, parent: View, props?: Record<string, unknown>): View {
  const ctx = CONTEXTS.get(root);
  if (ctx === undefined) {
    throw new DeclareError(`createView: this tree was not built from a program (no registry to resolve '${tag}' against)`);
  }
  if (!Object.hasOwn(ctx.tags, tag)) {
    throw new DeclareError(diag`createView: no class named '${tag}' — declare the class, include its library, or keep it with 'use [ ${tag} ]'`);
  }
  const el = { tag, name: null, attrs: [], decls: [], methods: [], children: [], pos: { line: 0, col: 0 } } as unknown as Element;
  const made = materializer(ctx)(el, parent);
  parent.$insertChild(made.view, parent.children.length);
  made.provide();                                   // provisions before attach (partitionPending)
  const ps = parent.$surface;
  if (ps !== null && parent.$backend !== null) made.view.$attach(parent.$backend, ps, null);
  // Props land BEFORE finish — the replicator's own order ("linked, attached,
  // and cursored"): a `datapath` prop must be in place when the instance's
  // bindings first evaluate, or its `:path` reads boot against nothing. The
  // datapath slot holds a CURSOR — a raw record prop converts through
  // toCursor (it must be a tagged place: a record from a dataset's tree).
  if (props !== undefined) {
    for (const [k, v] of Object.entries(props)) {
      const val = k === "datapath" && v !== null && !(v as { data?: unknown })?.data
        ? toCursor(v, "createView: the datapath prop")
        : v;
      (made.view as unknown as Record<string, unknown>)[k] = val;
    }
    // A role given here, not by the class, is the one contract the compiler
    // could not see: check it now, in the compiler's words (a11y-roles.ts) —
    // a developer's check, which a production build leaves out with the table
    if ((typeof __DECLARE_PRODUCTION__ === "undefined" || !__DECLARE_PRODUCTION__)
      && (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__)
      && typeof props.accessibilityRole === "string" && props.accessibilityRole !== "none") {
      const role = props.accessibilityRole;
      const v = made.view as unknown as Record<string, unknown>;
      const gaps = contractGaps(role, (n) => n in props || isSet(made.view, n) || ownerOf(made.view, n) !== null,
        (m) => typeof v[m] === "function");
      if (gaps.length > 0) throw new DeclareError(`createView: ${contractMessage(tag, role, gaps)}`);
    }
  }
  made.finish();
  // The arrival notify (the replicator's once-per-reconcile call, here once
  // per verb): re-arm the parent's arrangement and install/re-run auto-extent
  // — a never-sized parent EMPTY until now becomes derivable at this moment,
  // which the structure cell alone cannot express (it wakes installed
  // subscribers; it cannot install one).
  parent.$childrenMutated();
  return made.view;
}

/** The construct pipeline as a value (replicate.ts's Materialize): build one
 *  instance with its OWN pending list — its relationships install (and its
 *  init fires) via `finish`, once the replicator has linked, attached, and
 *  cursored it. Identical machinery at build time and at every arrival. */
function materializer(ctx: Ctx) {
  const make = nodeMaterializer(ctx);
  return (template: Element, classroot: View): { view: View; provide: () => void; finish: () => void; suppressInit: () => void } => {
    const made = make(template, classroot);
    if (!(made.view instanceof View)) {
      throw new DeclareError(`a ${template.tag} cannot replicate — it is not a view`, template.pos);
    }
    return { ...made, view: made.view };
  };
}

/** The same pipeline for any node — a State's conditional subtree may hold a
 *  `Time`, a `Spring` or a media leaf as well as views. */
function nodeMaterializer(ctx: Ctx) {
  return (template: Element, classroot: View): { view: Node; provide: () => void; finish: () => void; suppressInit: () => void } => {
    const saved = ctx.pending;
    ctx.pending = [];
    try {
      const node = withScriptScope(ctx.scripts, () => construct(template, classroot, ctx, null));
      const { provisions, rest } = partitionPending(ctx.pending);
      // provide lands the instance's PROVISIONS — called by the consumer before
      // the instance attaches (see partitionPending); finish lands the rest and
      // covers a consumer that never called provide. Both COMPILE (installBatch
      // binds constraints, which capture the script scope at compile time) —
      // they need the scope exactly as construct does.
      let provided = false;
      const provide = (): void => {
        if (provided) return;
        provided = true;
        withScriptScope(ctx.scripts, () => installBatch(provisions, ctx));
      };
      return {
        view: node,
        provide,
        finish: () => {
          provide();
          withScriptScope(ctx.scripts, () => installBatch(rest, ctx));
          if (node instanceof View) initTree(node);
          else { initNodeTree(node); startMember(node); }
        },
        // Membership-anchored init (the D5 ruling): the reconciler calls this
        // before finish when the record's membership already fired its init —
        // a reconstructed window row, a keyed re-derivation — so initTree
        // stays silent for the whole subtree.
        suppressInit: () => { if (node instanceof View) markInited(node); else INITED.add(node); },
      };
    } finally {
      ctx.pending = saved;
    }
  };
}

/** Instantiate a PARSED element into a live parent — the Inspector's
 *  `Tag [ … ]` evaluation. Unlike createViewIn (which synthesizes an empty
 *  element from a tag name), this takes the real parsed node, so nested
 *  children, `{ }` constraints and declarations all materialize exactly as
 *  they would in source. Resolves against the SUBJECT tree's registry. */
export function createElementIn(root: View, el: Element, parent: View): View {
  const ctx = CONTEXTS.get(root);
  if (ctx === undefined) {
    throw new DeclareError("evaluate: this tree was not built from a program (no registry to resolve against)");
  }
  // The element arrived from a live parse (the Inspector\'s evaluation) — no
  // compiler vouches for it, so validate even inside a trusted tree. The whole
  // pipeline (construct → attach → finish) runs inside the window.
  const wasTrusted = ctx.trusted, tags = ctx.tags;
  ctx.trusted = false;
  ctx.tags = { ...ctx.allTags, ...tags };
  try {
    // …and route it, against the view it joins (what a State's overrides target)
    const router = ctx.router();
    router.routeElement(el, router.effOf(parent.constructor.name, []));
    const made = materializer(ctx)(el, parent);
    parent.$insertChild(made.view, parent.children.length);
    made.provide();                                 // provisions before attach (partitionPending)
    const ps = parent.$surface;
    if (ps !== null && parent.$backend !== null) made.view.$attach(parent.$backend, ps, null);
    made.finish();
    parent.$childrenMutated(); // the arrival notify — same as createViewIn
    return made.view;
  } finally {
    ctx.trusted = wasTrusted;
    ctx.tags = tags;
  }
}

provideViewCreator(createViewIn);

/** THE CLASS TABLE rich text's inline views resolve against (view.ts
 *  InlineViewHost). Registered here because this is where a program's classes
 *  become runtime classes; everything the feature DOES with the table — reading
 *  a tag, converting its attributes, keeping a matched view across a content
 *  change — lives in the rich-text engine, which only ships when a program uses
 *  it. `declares` admits exactly the program's own VIEW classes: a built-in tag
 *  name is not one (the whitelist owns lowercase tags, and a `<Text/>` in prose
 *  keeps meaning nothing), and a Layout or data class is not buildable in a line
 *  of text. */
provideInlineViewHost((root) => {
  const ctx = CONTEXTS.get(root as View);
  if (ctx === undefined) return null;
  return {
    declares: (name) => ctx.classes.has(name) && familyOf(name, ctx) === "view",
    nameOf: (value) => {
      if (typeof value !== "function") return null;
      for (const [name, c] of ctx.classes) if (c.ctor === value) return name;
      return null;
    },
    attrType: (cls, name) => ctx.router().attrTypeOf(cls, name),
    readOnly: (cls, name) => ctx.router().readOnlyOf(cls, name),
    create: (parent, cls, attrs, provides) => {
      // THE TAG IS THE USE SITE. Its attributes ride the synthesized element's
      // `attrs`, so they enter construct's ordinary channel merge (mergeAttrs)
      // as the leaf-most source — exactly as an instance's `[ … ]` literals do.
      // That is what makes `<Box width='120'/>` mean `Box [ width = 120 ]`: the
      // class body's set of the same slot loses, and because only the winner
      // installs, a class-body `{ }` constraint on that slot is never built and
      // cannot recompute over the tag's value. Landing them afterwards (as
      // plain writes) could not express this — the constraint installed first
      // and won every re-evaluation.
      const el = { tag: cls, name: null, attrs, decls: [], methods: [], children: [], pos: { line: 0, col: 0 } } as unknown as Element;
      // the tag's attributes arrive as literals, unrouted: route them like any
      // use site's before building
      ctx.router().routeElement(el, null);
      const made = materializer(ctx)(el, parent);
      // PROVISIONS FIRST — before provide(), before attach: a face slot's
      // default is a provided READ, and a read that finds nothing here tracks
      // the ancestor it fell through to instead of this instance. Landing them
      // after attach would leave the body wearing the document's face forever.
      for (const [k, v] of Object.entries(provides)) provideWrite(made.view, k, v);
      parent.$insertChild(made.view, parent.children.length);
      made.provide();
      const ps = parent.$surface;
      if (ps !== null && parent.$backend !== null) made.view.$attach(parent.$backend, ps, null);
      // `finish` lands the rest of the use site's own channels — a percent among
      // them (`width='50%'`), which resolves against the parent's extent like
      // any child's, and needs the link `insertChild` above just made.
      made.finish();
      // No childrenMutated() here (createViewIn's notify): the rebuild that
      // creates these slots notifies ONCE for the whole burst, like a
      // replicator's reconcile.
      return made.view;
    },
  };
});
