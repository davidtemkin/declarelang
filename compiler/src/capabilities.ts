// capabilities — WHAT A PRODUCTION BUILD CARRIES, as one inclusion graph.
//
// A capability is a piece of the runtime a program may never reach: a module (or
// a few) plus the TRIGGERS that say a program reaches it. The build takes the
// capabilities a program triggers, closes them over `requires` (C needs B needs
// A: all three come in; name only A and only A does) — the same shape as the
// include and auto-include graphs — and every capability left out has its
// modules replaced by a stand-in GENERATED from the real module's exports, so a
// stand-in can never drift from its module.
//
// Triggers come in a fixed set of kinds, each read off the program by ONE walk
// (programFacts): a class the program constructs, a method it declares, an
// attribute it sets or writes, a name a `{ }` body mentions, calls or writes (by
// TypeScript's own parser, never a pattern), a slot set to a value the build
// cannot read, a syntax construct, and the build's own context. No capability
// has analysis code of its own: adding one is a manifest entry.
//
// A stand-in answers two ways. An export the core calls whether or not the
// program uses the capability is INERT — a benign value from a fixed vocabulary,
// declared in the manifest. Every other export REFUSES: reaching it means the
// program did need the capability, so it throws a coded "not aboard" error
// (runtime/src/errors.ts notAboard) naming the capability. A constant that can
// neither be inert-by-declaration nor throw is a build error, so every export
// gets a decision.
//
// A SUBSET capability is a table a program reaches only by the names it writes
// (the built-in class schemas): left out, its module ships as itself with
// the table cut to the entries the program names.
//
// docs/system-design/app-slimming.md is the account of all this; test/slim.test.mjs
// and test/slim-signals.test.mjs hold each trigger to the capability it carries.

import ts from "typescript";
import { SCHEMAS, descendsFrom } from "../../runtime/dist/schema.js";

// ── the vocabulary ─────────────────────────────────────────────────────────

/** What an absent export is. For a function: what it returns (`noop` returns
 *  undefined). For a constant: its value. For a class: an empty class. */
export type Inert =
  | "noop" | "null" | "false" | "true" | "zero" | "empty-string"
  | "array" | "set" | "map" | "object"
  | "identity"      // a function returning its first argument
  | "unsubscribe"   // a function returning a no-op function
  | "class"         // an empty class (instanceof answers false)
  | "rejects"       // an async function whose promise rejects "not aboard"
  | { returns: Inert }
  | { resolves: Inert }
  | { wrap: string }   // a function returning its first argument under this key: `(src) => ({ src })`
  | { members: Record<string, Inert> };

/** Which "not aboard" sentence a refusal speaks (errors.ts notAboard). */
export type Refusal = "unused" | "checker" | "inspector" | "bridge" | "selectors";

/** A construct the walk marks: a replicating datapath (`:items[]`), `<->`, a
 *  selector segment in a path, a data shape, any read of data at all (a
 *  `:path`, a datapath, `$data`), a literal the compile could not turn into
 *  its value (program-build.ts, lower-literals.ts), and an attribute whose
 *  wiring the compile could not decide (runtime/src/route.ts). */
export type Construct = "replication" | "two-way" | "selector-path" | "schema" | "data-read" | "raw-literal" | "unrouted";

/** One way a program reaches a capability. A capability is needed when ANY of
 *  its triggers matches; a trigger matches when ANY of its conditions does. */
export interface Trigger {
  /** the program constructs one, or one descending from it (tags, `extends`
   *  bases, `new X()`, `use [ … ]`, and each built-in's own bases) */
  classes?: readonly string[];
  /** the program constructs this class itself — a built-in that descends from
   *  it (Spring from Animator) does not count */
  ownClasses?: readonly string[];
  /** an element declares a method of this name — a handler, `draw` */
  methods?: readonly string[];
  /** an element sets it, or a body writes it */
  attributes?: readonly string[];
  /** literal values that do NOT count for an attribute (`focusable = false`) */
  attributesUnless?: Readonly<Record<string, string>>;
  /** a body names it: as an identifier, a property, or a callee */
  mentions?: readonly string[];
  /** a body calls it, or a slot's literal value constructs it */
  calls?: readonly string[];
  /** a body assigns this property */
  writes?: readonly string[];
  /** a slot of this name is set to a value the build cannot read (a `{ }` body, a `:path`) */
  dynamicSlots?: readonly string[];
  /** a slot of this name is set at all */
  slots?: readonly string[];
  /** an attribute that counts only on these classes: an element descending from
   *  one of `on` sets it, or the program constructs one of `on` and a body names
   *  or writes it (a body's receiver cannot be seen, so any mention counts) */
  scoped?: { attributes: readonly string[]; on: readonly string[] };
  syntax?: readonly Construct[];
  /** the build itself: its renderer, and what it was asked to carry */
  build?: { render?: "dom" | "canvas" | "gpu"; debug?: true; inspector?: true; compiler?: true; bridge?: true };
}

export interface Capability {
  id: string;
  /** its name where a reader sees it: the size report's lines */
  title: string;
  /** what it is, for `--why` and BUILD.json */
  describe: string;
  /** the files it replaces when absent: runtime/dist/<m>.js, or browser/<m>.js with the `browser/` prefix */
  modules: readonly string[];
  /** needed when any of these matches; none at all means needed only through `requires` */
  when: readonly Trigger[];
  requires?: readonly string[];
  /** a page that HOSTS programs (islands) keeps it: a hosted program may need what the page never names */
  hostsKeep?: boolean;
  /** exports the core calls whether or not the capability is used */
  inert?: Readonly<Record<string, Inert>>;
  refusal: Refusal;
  /** a `--debug` build keeps every capability except those whose absence is the
   *  build's own shape — another renderer, or a compiler the program never asked for */
  debugKeeps?: false;
  /** A TABLE a program reaches only by name: when the capability is not needed
   *  whole, its module ships as itself with this export's object literal cut to
   *  the entries the program names (subsetModule), instead of a stand-in — and
   *  whatever only the cut entries referenced is left for the bundler to drop.
   *  `keys` says which names: `classes`, what it constructs, closed over bases;
   *  `mentions`, the names its bodies say; `always`, entries the runtime reaches
   *  on its own (a default). */
  subset?: { export: string; keys: "classes" | "mentions"; always?: readonly string[] };
}

// ── the manifest ───────────────────────────────────────────────────────────

/** The rich text classes: what reads tags and attributes from text as it arrives. */
const RICH_TEXT = ["Markdown", "HTMLText", "RichText"] as const;

/** The globals whose builders live in effects.ts: every `VisualFilter`, and the
 *  radial and conic `Gradient`s. Keyed on the GLOBAL, a signal with no exceptions
 *  (never on a member's name): a program naming `Gradient` carries the module,
 *  though `Gradient.linear` alone would not need it. */
const EFFECT_GLOBALS = ["VisualFilter", "Gradient"] as const;

export const CAPABILITIES: readonly Capability[] = [
  // ── what a production build leaves out unless the build asks ─────────────
  { id: "checker", title: "Runtime checker", describe: "the runtime checker (a program is checked when it is compiled)",
    modules: ["check"], when: [{ build: { debug: true } }], refusal: "checker" },
  { id: "bridge", title: "Introspection bridge", describe: "the __declare introspection bridge",
    // (the engine's bridge, and the tools' cores it answers through: engine/bridge.ts)
    modules: ["inspect", "engine/bridge", "bridge-core", "evaluate-core", "boot-check-core", "wake-trace-core", "profile-core", "driven-clock"],
    when: [{ build: { debug: true } }, { build: { inspector: true } }, { build: { bridge: true } }], refusal: "bridge",
    inert: { find: "null", explain: "null", clock: "object", BRIDGE_HELP: "object" } },
  { id: "inspector-service", title: "Inspector service", describe: "the Inspector's object-browser service",
    modules: ["engine/inspect-service"], when: [{ build: { debug: true } }, { build: { inspector: true } }], refusal: "inspector",
    inert: { EngineInspect: { members: { ready: "false" } } } },
  { id: "inspector-boot", title: "Inspector page wiring", describe: "the Inspector's page wiring",
    modules: ["browser/inspector-boot", "browser/inspector-boot-engine"], when: [{ build: { debug: true } }, { build: { inspector: true } }], refusal: "inspector",
    inert: { openInspector: "noop", provideInspectorProgram: "noop", closeInspector: "noop", originOfElement: "noop", wireInspector: "noop",
      openEngineInspector: "noop", closeEngineInspector: "noop", wireEngineInspector: "noop" } },
  { id: "datapath-scanner", title: "Datapath scanner", describe: "the datapath scanner (compile-time work a built program never repeats)",
    modules: ["datapath"], when: [{ build: { debug: true } }], hostsKeep: true, refusal: "unused",
    inert: { rewriteDatapaths: { wrap: "src" }, scanDatapaths: "array" } },
  { id: "compiler", title: "In-page compiler", describe: "the in-page compiler and live edit", modules: ["browser/compiler-client", "browser/live-edit"],
    when: [{ build: { compiler: true } }], refusal: "unused", debugKeeps: false,
    inert: { COMPILER_ABOARD: "false", loadCompiler: "rejects", loadCompilerInline: "rejects",
      ensureLibrary: { resolves: "identity" }, loadLibraryOnce: { resolves: "object" },
      installLiveEdit: { returns: { members: { watchAll: "noop", watchChild: "noop" } } } } },
  { id: "canvas-renderer", title: "Canvas renderer", describe: "the canvas renderer", modules: ["canvas-backend"],
    when: [{ build: { render: "canvas" } }], refusal: "unused", debugKeeps: false },

  // ── what the program reaches ─────────────────────────────────────────────
  // A program reaches a capability below only through one of three facts, each
  // with no exceptions (docs/system-design/app-slimming.md, "The signals"): a
  // class it uses (constructed, extended, named as a value, picked by classFor,
  // or kept with `use`; a class named by a string outside that set is refused
  // the same way in every mode), a global its code names (the decoration
  // constructors, the theme presets; a direct `eval` keeps them all), or syntax
  // its source contains. Anything a view's member can reach (an attribute, a
  // method, a handler), whether set in the tree, by code or from data, is not
  // here: it ships in every build.
  // Color's operations, behind the one global a body reaches them by: a program
  // whose code never names `Color` carries none (an 0xRRGGBBAA literal compiles
  // to its number, not a call). The body scope holds the stand-in, never reached.
  { id: "color", title: "Color", describe: "Color's operations: withAlpha, mix, lighter, darker, contrast, components", modules: ["color"], hostsKeep: true, refusal: "unused",
    when: [{ mentions: ["Color", "eval"] }], inert: { ColorOps: { members: {} } } },
  // measureText, behind its own name: a program whose code never writes
  // `measureText` carries no measurer of its own (a Text's measuring is measure.ts,
  // in every build). The body scope holds the stand-in, never reached.
  { id: "text-measure", title: "Text measuring", describe: "measureText: a run of text measured in a style", modules: ["text-measure"], hostsKeep: true, refusal: "unused",
    when: [{ mentions: ["measureText", "eval"] }] },
  // RuntimeMetrics: a program that never names it carries none of it — not the
  // report, the checkpoints, nor the member. The counters it reads (the kernel's,
  // the renderers' and the data layer's) ship always. The body scope
  // holds the stand-in.
  { id: "runtime-metrics", title: "Runtime metrics", describe: "RuntimeMetrics: how a running program is doing, its checkpoints and alerts", modules: ["runtime-metrics-core", "classes/runtime-metrics"], hostsKeep: true, refusal: "unused",
    when: [{ classes: ["RuntimeMetrics"] }, { mentions: ["RuntimeMetrics", "eval"] }], inert: { RuntimeMetrics: { members: {} }, RuntimeMetricsService: { members: {} }, pageReport: "null" } },
  { id: "effects", title: "Effects", describe: "the filter, gradient and backdrop constructors", modules: ["effects"], hostsKeep: true, refusal: "unused",
    when: [{ mentions: [...EFFECT_GLOBALS, "eval"] }] },
  { id: "rich-dom", title: "Rich text on the DOM", describe: "rich text's DOM flow", modules: ["dom-rich"], hostsKeep: true, refusal: "unused",
    when: [{ classes: RICH_TEXT }],
    inert: { richInlineSlots: "false", richBlocks: "false", revealRichAnchor: "false" } },
  { id: "rich-views", title: "Rich text as views", describe: "rich text laid out as views (canvas, and a line budget)", modules: [],
    hostsKeep: true, refusal: "unused",
    // the DOM lays rich text out itself; a clamped rich text needs the view path
    // there, and a clamp can arrive from data, so any rich text carries it
    when: [{ build: { render: "canvas" } }, { build: { render: "gpu" } }, { classes: RICH_TEXT }] },
  // (the document a rich text is: the DOM lays it out whole, and the engine builds it on every
  // renderer — laid out as views where the renderer lays out no document, engine/rich-views.ts)
  { id: "rich-doc", title: "Rich text's document", describe: "rich text as one document, which the DOM lays out", modules: ["rich-doc"], hostsKeep: true, refusal: "unused",
    when: [{ build: { render: "dom" } }, { classes: RICH_TEXT }] },
  // Literal TEXT reaches the runtime only in rich text's inline-view tags,
  // read as the text arrives, and in a literal the compile could not ship as its
  // value (program-build.ts: none in the corpus). Everywhere else the program
  // carries values, and the parsers — with the color names — stay out.
  { id: "literal-parsing", title: "Literal parsing", describe: "the literal parsers: every literal as written — colors and their names, decoration constructors, motion, shapes",
    modules: ["literal-parse"], requires: ["easing", "effects"], hostsKeep: true, refusal: "unused",
    when: [{ classes: ["RichText"] }, { syntax: ["raw-literal", "unrouted"] }], inert: { FILL: "empty-string" } },
  // A compiled program arrives routed: how each attribute is wired is on the
  // tree, and the runtime asks no schema. The router — and with it the class
  // schemas — comes aboard for what arrives unrouted: a rich text's inline
  // views (read from the text as it arrives), the Inspector's evaluation, and a
  // wiring the compile could not decide.
  { id: "routing", title: "Routing", describe: "the router: the class schemas, for a tree that arrives unrouted",
    modules: ["route"], hostsKeep: true, refusal: "checker",
    when: [{ classes: ["RichText"] }, { syntax: ["unrouted"] }, { build: { debug: true } }, { build: { inspector: true } }] },
  { id: "schema-table", title: "Class schemas", describe: "the built-in class schemas, whole (a build ships the ones its program constructs)",
    modules: ["schema"], when: [], hostsKeep: true, refusal: "unused", subset: { export: "SCHEMAS", keys: "classes" } },
  { id: "size-report", title: "Size reports", describe: "the authoring reports of a size nothing decides: a child sized from a parent with no size to give, a container whose children all take their size from it",
    modules: ["engine/negative-size"], when: [{ build: { debug: true } }], refusal: "unused",
    inert: { noteNegative: "noop" } },
  // ── classes and constructs the core recognises but need not carry ─────────
  // (data — Dataset, cursors, region cells and the path selectors — ships in
  // every build: a datapath can arrive as a view's member, from createView's
  // props, which no signal bounds, and core reads it through the data module)
  // (typed data — the shape validator and resolver — ships too: data checks a
  // document against a dataset's `schema`, and a member can hold one)
  { id: "replication", title: "Replication", describe: "replication: one instance per record", modules: [],
    hostsKeep: true, refusal: "unused", when: [{ syntax: ["replication"] }] },
  // virtualize and classFor are replication's own metadata, read only from the
  // replicated child's element where it is set up (instantiate.ts): an element
  // of the tree or a class body, which the compile sees whole (rich text cannot
  // make one: a path written as text is refused). Present at all, with any value,
  // is the signal: `virtualize = false` still hands replication the windowing.
  { id: "virtualize", title: "Virtualized lists", describe: "virtualize: windowing a long replication",
    // (the engine's window, and the ledger it measures by)
    modules: ["engine/window", "window-ledger"], requires: ["replication"],
    inert: { DEFAULT_UNIT: "zero", POOL_SCREENS: "zero", POOL_QUIET: "zero", LOOKAHEAD_PER_PASS: "zero", JUMP_QUIET: "zero", HAS_FRAMES: "false", EXTENT_CAP: "zero", ExtentLedger: "class" },
    hostsKeep: true, refusal: "unused", when: [{ slots: ["virtualize"] }] },
  { id: "class-for", title: "classFor", describe: "classFor: the class an element is built as, per record or from a value", modules: [], requires: ["replication"],
    hostsKeep: true, refusal: "unused", when: [{ slots: ["classFor"] }] },
  // what runs a scroll behavior is in every build: a script can set one as a plain object, naming nothing
  { id: "scroll-value", title: "Scroll builders", describe: "Scroll's builders: stays, changes, ignores, passage",
    modules: ["scroll-value"], hostsKeep: true, refusal: "unused", when: [{ mentions: ["Scroll", "eval"] }],
    inert: { ScrollBuilders: { members: {} } } },
  { id: "exit", title: "Entrances and exits", describe: "a view's enter and exit animations: held while it leaves, inert, showing what it showed",
    modules: ["engine/exit"], hostsKeep: true, refusal: "unused",
    // only a view's own animations are played (engine/exit.ts namedMotions), however the attribute is set
    when: [{ classes: ["Animator", "AnimatorGroup"] }],
    inert: { HOLD_CAP_MS: "zero", noteStart: "noop", startOf: "null", exitMotionsOf: "array", enterMotionsOf: "array", isEnterMotion: "false",
      carriesView: "false", booted: "false", quietArrival: "noop", isQuietArrival: "false", isExiting: "false", exitingHolder: "null",
      insideExiting: "false", shouldHold: "false", provideFlight: "noop", provideLandWithin: "noop", provideFocusLeave: "noop",
      provideHandHeld: "noop", entered: "noop", beginExit: "noop", cameAtOnce: "noop", cancelExit: "false", arriving: "false",
      provideSpringShown: "noop", visibleTurned: "noop", wantVisible: "noop", watchGoing: "noop", namesExit: "false", startEntrance: "noop" } },
  { id: "state", title: "State", describe: "State: a named set of overrides", modules: [], hostsKeep: true, refusal: "unused",
    when: [{ classes: ["State"] }] },
  { id: "islands", title: "Islands", describe: "islands: DOMIsland, AppIsland, the tenant link",
    // (what the page boot says to it regardless: where a program is found, and who hears of one)
    modules: ["engine/islands"], hostsKeep: true, refusal: "unused",
    inert: { provideIslandPrograms: "noop", onTenantMounted: "noop", remountIsland: "noop", tenantBaseOf: "null" },
    when: [{ classes: ["Island", "DOMIsland", "AppIsland"] }, { build: { render: "gpu" } }] },   // (the GPU's worker is a host itself)
  // motion: a Spring follows physics; the timed run, its curves, groups and the
  // tweening layout come only with the classes that use them (`easing` is an
  // Animator's and an AnimatorGroup's attribute, so the class carries the curves)
  { id: "animator", title: "Animator", describe: "Animator: the motion family's shared base", modules: [], hostsKeep: true, refusal: "unused",
    when: [{ classes: ["Animator"] }] },
  { id: "spring", title: "Spring", describe: "Spring: physics toward a reactive target", modules: ["classes/spring"], requires: ["animator"],
    hostsKeep: true, refusal: "unused", when: [{ classes: ["Spring"] }], inert: { Spring: { members: {} } } },
  { id: "keep", title: "Keep", describe: "Keep: an attribute held at a value for a group's run", modules: ["classes/keep"], requires: ["animator"],
    hostsKeep: true, refusal: "unused", when: [{ classes: ["Keep"] }], inert: { Keep: { members: {} } } },
  { id: "momentum", title: "Momentum", describe: "Momentum: a throw that coasts and slows", modules: ["classes/momentum"], requires: ["animator", "spring"],
    hostsKeep: true, refusal: "unused", when: [{ classes: ["Momentum"] }], inert: { Momentum: { members: {} } } },
  { id: "tween", title: "Tweens", describe: "an Animator's timed run", modules: [], requires: ["animator"], hostsKeep: true, refusal: "unused",
    when: [{ ownClasses: ["Animator"] }, { classes: ["AnimatorGroup"] }] },
  { id: "animator-group", title: "Animator groups", describe: "AnimatorGroup", modules: [], requires: ["tween"], hostsKeep: true, refusal: "unused",
    when: [{ classes: ["AnimatorGroup"] }] },
];

// ── the walk ───────────────────────────────────────────────────────────────

/** What the build reads off one program — once, for every capability. */
export interface ProgramFacts {
  /** what the program constructs, closed over each built-in's bases */
  classes: Set<string>;
  /** what the program constructs, as written */
  ownClasses: Set<string>;
  methods: Set<string>;
  /** attribute name → the literal values it was set to ("" for a value the build cannot read) */
  attributes: Map<string, Set<string>>;
  mentions: Set<string>;
  calls: Set<string>;
  writes: Set<string>;
  dynamicSlots: Set<string>;
  syntax: Set<Construct>;
  /** attribute name → the built-in classes of the elements that set it (a
   *  program class resolved through its `extends` chain, with each built-in's bases) */
  attributeOn: Map<string, Set<string>>;
}

export interface BuildContext {
  render: "dom" | "canvas" | "gpu";
  debug: boolean;
  inspector: boolean;
  compiler: boolean;
  /** the page hosts other programs (islands) */
  hosts: boolean;
  /** the build carries the `__declare` bridge and nothing else the debug shape
   *  would — how the corpus gate drives a slimmed build through verify's rungs */
  bridge?: boolean;
}

// The program tree, as far as the walk reads it (parser.ts Element).
interface Val { kind?: string; src?: string; name?: string; plan?: unknown[]; value?: unknown; args?: unknown[] }
interface El { tag?: string; attrs?: Array<{ name: string; value?: Val; bind?: string }>; decls?: Array<{ name: string; def?: Val | null }>;
  methods?: Array<{ name: string; body?: string }>; children?: El[] }
interface ProgramLike { root: El; classes: Array<{ name?: string; base?: string | null; body: El }>; scripts?: Array<{ src: string }>; shapes?: readonly unknown[] }

const DYNAMIC = new Set(["code", "path", "query"]);

/** Read a `{ }` body with TypeScript's parser: the names it mentions, calls and writes. */
function readBody(src: string, into: ProgramFacts): void {
  const file = ts.createSourceFile("body.ts", `(function(){${src}\n})`, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) into.mentions.add(n.text);
    else if (ts.isPropertyAccessExpression(n)) into.mentions.add(n.name.text);
    if (ts.isCallExpression(n)) {
      const c = n.expression;
      if (ts.isIdentifier(c)) into.calls.add(c.text);
      else if (ts.isPropertyAccessExpression(c)) into.calls.add(c.name.text);
      // an emitted datapath plan with a selector segment: $data([ …, { … } ])
      const callee = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : "";
      if (callee === "$data") into.syntax.add("data-read");
      if (callee === "$data" && n.arguments.length > 0) {   // `$data([…])` or the emitted `this.$data([…])`
        const a0 = n.arguments[0];
        if (ts.isArrayLiteralExpression(a0) && a0.elements.some((e) => ts.isObjectLiteralExpression(e))) into.syntax.add("selector-path");
      }
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const t = n.left;
      if (ts.isPropertyAccessExpression(t)) into.writes.add(t.name.text);
      else if (ts.isIdentifier(t)) into.writes.add(t.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
}

/** Builder calls inside a literal value (`visualFilter = [VisualFilter.blur(3)]`,
 *  `fill = Gradient.linear(…)`). Not a mention of the global: the compile turns
 *  the literal into its value, so the runtime's builder is never called for it. */
function literalCalls(v: unknown, into: Set<string>): void {
  if (v === null || typeof v !== "object") return;
  const o = v as Record<string, unknown>;
  if (o.kind === "call" && typeof o.name === "string") into.add(o.name);
  for (const k of Object.keys(o)) {
    const x = o[k];
    if (Array.isArray(x)) for (const y of x) literalCalls(y, into);
    else if (x !== null && typeof x === "object") literalCalls(x, into);
  }
}

/** ONE walk over the program — its tree, its classes, every `{ }` body, and its
 *  script, whose helpers a body calls and which can do what a body would. */
export function programFacts(program: ProgramLike, usedClasses: Iterable<string>): ProgramFacts {
  const f: ProgramFacts = { classes: new Set(usedClasses), ownClasses: new Set(usedClasses), methods: new Set(), attributes: new Map(), mentions: new Set(),
    calls: new Set(), writes: new Set(), dynamicSlots: new Set(), syntax: new Set(), attributeOn: new Map() };
  // a tag's built-in class chain: a program class through its `extends`, then the built-in's bases
  const baseOf = new Map(program.classes.filter((c) => c.name).map((c) => [c.name as string, c.base ?? null]));
  const chainOf = (tag: string | null | undefined): string[] => {
    const out: string[] = [];
    let t = tag ?? null;
    for (let guard = 0; t !== null && baseOf.has(t) && guard < 64; guard++) t = baseOf.get(t) ?? null;
    for (let s2 = t !== null && Object.hasOwn(SCHEMAS, t) ? SCHEMAS[t] : null; s2 !== null; s2 = s2.base) out.push(s2.name);
    return out;
  };
  const planful = (v: Val | null | undefined): boolean => v != null && v.kind === "path" && Array.isArray(v.plan) && v.plan.some((s) => typeof s !== "string");
  const walk = (el: El, tag: string | null | undefined = el.tag): void => {
    for (const m of el.methods ?? []) { f.methods.add(m.name); if (m.body) readBody(m.body, f); }
    const chain = chainOf(tag);
    for (const a of el.attrs ?? []) {
      const v = a.value;
      let on = f.attributeOn.get(a.name);
      if (on === undefined) { on = new Set(); f.attributeOn.set(a.name, on); }
      for (const c of chain) on.add(c);
      const dynamic = v != null && DYNAMIC.has(v.kind ?? "");
      const lit = v != null && v.kind === "ident" ? (v.name ?? "") : "";   // a bare identifier: `focusable = false`
      let seen = f.attributes.get(a.name);
      if (seen === undefined) { seen = new Set(); f.attributes.set(a.name, seen); }
      seen.add(dynamic ? "" : lit);
      if (dynamic) f.dynamicSlots.add(a.name);
      if (v?.kind === "path" || v?.kind === "query" || a.name === "datapath") f.syntax.add("data-read");
      if (v?.kind === "code" && v.src) readBody(v.src, f);
      literalCalls(v, f.calls);
      if (planful(v)) f.syntax.add("selector-path");
      if (v?.kind === "schema" || (a.name === "schema" && v?.kind === "ident" && v.name !== "null")) f.syntax.add("schema");
      if (v?.kind === "path" && (v as { many?: boolean }).many === true) f.syntax.add("replication");
      if (a.bind === "two") f.syntax.add("two-way");
    }
    for (const d of el.decls ?? []) {
      if (planful(d.def)) f.syntax.add("selector-path");
      if (d.def?.kind === "path" || d.def?.kind === "query") f.syntax.add("data-read");
      if (d.def?.kind === "code" && d.def.src) readBody(d.def.src, f);
      literalCalls(d.def, f.calls);
    }
    for (const c of el.children ?? []) walk(c);
  };
  walk(program.root);
  if ((program.shapes ?? []).length > 0) f.syntax.add("schema");   // a declared schema, even one only a slot's type names
  for (const c of program.classes) walk(c.body, c.name ?? c.body.tag);
  for (const b of program.scripts ?? []) readBody(b.src, f);
  for (const name of [...f.classes]) {   // a built-in constructs its bases too: Video is a Media
    for (let s = Object.hasOwn(SCHEMAS, name) ? SCHEMAS[name].base : null; s !== null; s = s.base) f.classes.add(s.name);
  }
  return f;
}

/** Each construct as a reader would name what in a program it is. */
const CONSTRUCT_SAYS: Record<Construct, string> = {
  "replication": "uses :items[]", "two-way": "uses <->", "selector-path": "a selector in a datapath",
  "schema": "declares a schema", "data-read": "reads data", "raw-literal": "a literal the compiler cannot pre-read",
  "unrouted": "a tree that arrives unrouted",
};

/** A development tool: a capability only a build that asks for it carries (a
 *  `--debug` build, the Inspector, the in-page compiler, the bridge), so no
 *  program brings it in by what it writes. Another renderer is not one: a
 *  program chooses its renderer. */
export function isBuildTool(c: Capability): boolean {
  return c.when.length > 0 && c.when.every((t) => Object.keys(t).length === 1 && t.build !== undefined && t.build.render === undefined);
}

/** What in a program would bring a capability in, said once and plainly, for the
 *  size report's excluded parts: the construct it exists for when it has one (a
 *  literal the compiler cannot pre-read, `:items[]`), else its first trigger. One
 *  with no trigger of its own comes in with the capabilities that require it. */
export function triggerSays(c: Capability): string {
  const t = c.when.find((w) => (w.syntax?.length ?? 0) > 0) ?? c.when[0];
  if (t === undefined) {
    const by = CAPABILITIES.filter((o) => o.requires?.includes(c.id)).map((o) => o.id);
    return by.length > 0 ? `comes in with ${by.join(" or ")}` : "";
  }
  // (`eval` is the escape every body-reading trigger keeps, not a name an author writes)
  const some = (xs: readonly string[] | undefined) => {
    const named = (xs ?? []).filter((x) => x !== "eval");
    return named.length > 0 ? named.slice(0, 2).join(" or ") : null;
  };
  if (some(t.classes) !== null) return `constructs ${some(t.classes)}`;
  if (some(t.ownClasses) !== null) return `constructs ${some(t.ownClasses)} itself`;
  if (some(t.methods) !== null) return `declares ${some(t.methods)}()`;
  if (some(t.attributes) !== null) return `sets ${some(t.attributes)}`;
  if (some(t.mentions) !== null) return `names ${some(t.mentions)}`;
  if (some(t.calls) !== null) return `calls ${some(t.calls)}()`;
  if (some(t.writes) !== null) return `writes .${some(t.writes)}`;
  if (some(t.slots) !== null) return `sets ${some(t.slots)}`;
  if (some(t.dynamicSlots) !== null) return `sets ${some(t.dynamicSlots)} to a value known only at run time`;
  if (t.scoped !== undefined) return `sets ${t.scoped.attributes[0]} on ${t.scoped.on[0]}`;
  if (t.syntax !== undefined && t.syntax.length > 0) return CONSTRUCT_SAYS[t.syntax[0]];
  if (t.build?.render !== undefined) return `render = ${t.build.render}`;
  if (t.build?.compiler) return "ship [ compiler ]";
  if (t.build?.inspector) return "ship [ inspector ]";
  return "a --debug build";
}

/** Does this trigger match? Returns what matched, for `--why`, or null. */
function matches(t: Trigger, f: ProgramFacts, b: BuildContext): string | null {
  for (const n of t.classes ?? []) if (f.classes.has(n)) {
    if (f.ownClasses.has(n)) return `constructs ${n}`;
    const by = [...f.ownClasses].find((c) => Object.hasOwn(SCHEMAS, c) && descendsFrom(SCHEMAS[c], n));
    const an = /^[AEIOU]/.test(n) ? "an" : "a";
    return by !== undefined ? `constructs ${by}, ${an} ${n}` : `constructs ${an} ${n}`;
  }
  for (const n of t.ownClasses ?? []) if (f.ownClasses.has(n)) return `constructs ${n} itself`;
  for (const n of t.methods ?? []) if (f.methods.has(n)) return `declares ${n}()`;
  for (const n of t.attributes ?? []) {
    const vals = f.attributes.get(n);
    const unless = t.attributesUnless?.[n];
    if (vals !== undefined && [...vals].some((v) => unless === undefined || v !== unless)) return `sets ${n}`;
    if (f.writes.has(n)) return `writes ${n}`;
  }
  for (const n of t.mentions ?? []) if (f.mentions.has(n)) return `names ${n}`;
  for (const n of t.calls ?? []) if (f.calls.has(n)) return `calls ${n}()`;
  for (const n of t.writes ?? []) if (f.writes.has(n)) return `writes .${n}`;
  for (const n of t.slots ?? []) if (f.attributes.has(n)) return `sets ${n}`;
  for (const n of t.dynamicSlots ?? []) if (f.dynamicSlots.has(n)) return `sets ${n} to a value known only at run time`;
  if (t.scoped !== undefined) {
    for (const n of t.scoped.attributes) {
      const set = f.attributeOn.get(n);
      const on = t.scoped.on.find((c) => set?.has(c));
      if (on !== undefined) return `sets ${n} on ${/^[AEIOU]/.test(on) ? "an" : "a"} ${on}`;
      const built = t.scoped.on.find((c) => f.classes.has(c));
      if (built !== undefined && (f.mentions.has(n) || f.writes.has(n))) return `constructs ${built}, and a body names ${n}`;
    }
  }
  for (const s of t.syntax ?? []) if (f.syntax.has(s)) return CONSTRUCT_SAYS[s];
  if (t.build !== undefined) {
    const w = t.build;
    if (w.render !== undefined && b.render === w.render) return `renders on ${w.render}`;
    if (w.debug && b.debug) return "a --debug build";
    if (w.inspector && b.inspector) return "ship [ inspector ]";
    if (w.compiler && b.compiler) return "ship [ compiler ]";
    if (w.bridge && b.bridge) return "a build that carries the bridge";
  }
  return null;
}

/** The capabilities a program needs, closed over `requires`, each with why. */
export function neededCapabilities(f: ProgramFacts, b: BuildContext, manifest: readonly Capability[] = CAPABILITIES): Map<string, string> {
  const why = new Map<string, string>();
  const byId = new Map(manifest.map((c) => [c.id, c]));
  const add = (id: string, reason: string): void => {
    if (why.has(id)) return;
    why.set(id, reason);
    for (const r of byId.get(id)?.requires ?? []) add(r, `required by ${id}`);
  };
  for (const c of manifest) {
    if (b.debug && c.debugKeeps !== false) { add(c.id, "a --debug build"); continue; }
    if (b.hosts && c.hostsKeep) { add(c.id, "the page hosts programs"); continue; }
    for (const t of c.when) { const m = matches(t, f, b); if (m !== null) { add(c.id, m); break; } }
  }
  return why;
}

// ── the stand-in ───────────────────────────────────────────────────────────

/** A module's exports, read with TypeScript's parser from its built JavaScript. */
export interface ModuleExport { name: string; kind: "function" | "class" | "const" | "reexport"; local?: string; from?: string }
export function exportsOf(source: string): ModuleExport[] {
  const file = ts.createSourceFile("m.js", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const out: ModuleExport[] = [];
  const isExported = (n: ts.Node): boolean => (ts.getCombinedModifierFlags(n as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
  for (const s of file.statements) {
    if (ts.isFunctionDeclaration(s) && s.name && isExported(s)) out.push({ name: s.name.text, kind: "function" });
    else if (ts.isClassDeclaration(s) && s.name && isExported(s)) out.push({ name: s.name.text, kind: "class" });
    else if (ts.isVariableStatement(s) && isExported(s)) {
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const init = d.initializer;
        const fn = init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
        out.push({ name: d.name.text, kind: fn ? "function" : "const" });
      }
    } else if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause)) {
      // a re-export belongs to the module it comes from: the stand-in passes it through
      const from = s.moduleSpecifier !== undefined && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : undefined;
      for (const e of s.exportClause.elements) {
        out.push(from !== undefined ? { name: e.name.text, kind: "reexport", local: (e.propertyName ?? e.name).text, from } : { name: e.name.text, kind: "const" });
      }
    }
  }
  return out;
}

/** The JavaScript expression for an inert value. */
function inertValue(v: Inert, asFunction: boolean, ref: string): string {
  if (typeof v === "object") {
    if ("returns" in v) return `() => (${inertValue(v.returns, false, ref)})`;
    if ("resolves" in v) return v.resolves === "identity" ? `(x) => Promise.resolve(x)` : `() => Promise.resolve(${inertValue(v.resolves, false, ref)})`;
    if ("wrap" in v) return `(x) => ({ ${JSON.stringify(v.wrap)}: x })`;
    const members = Object.entries(v.members).map(([k, m]) => `${JSON.stringify(k)}: ${inertValue(m, true, `${ref}.${k}`)}`).join(", ");
    return `refuseRest({ ${members} }, ${JSON.stringify(ref)}, W)`;
  }
  const value: Record<string, string> = {
    noop: "undefined", null: "null", false: "false", true: "true", zero: "0", "empty-string": '""',
    array: "[]", set: "new Set()", map: "new Map()", object: "Object.freeze({})",
  };
  if (v === "identity") return "(x) => x";
  if (v === "unsubscribe") return "() => () => {}";
  if (v === "class") return "class {}";
  if (v === "rejects") return `() => Promise.reject(refusal(${JSON.stringify(ref)}, W))`;
  return asFunction ? `() => ${value[v]}` : value[v];
}

/** The module a SUBSET capability ships when it is not needed whole: the
 *  module's own source, its table export's object literal holding only the
 *  entries `facts` names. */
export function subsetModule(cap: Capability, moduleName: string, source: string, facts: ProgramFacts): string {
  const sub = cap.subset!;
  const names = facts[sub.keys];
  const file = ts.createSourceFile(moduleName + ".js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let table: ts.ObjectLiteralExpression | null = null;
  for (const st of file.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || d.name.text !== sub.export || d.initializer === undefined) continue;
      // the literal itself, or the one a call wraps (`Object.freeze({ … })`)
      const init = ts.isCallExpression(d.initializer) && d.initializer.arguments.length === 1 ? d.initializer.arguments[0] : d.initializer;
      if (ts.isObjectLiteralExpression(init)) table = init;
    }
  }
  if (table === null) throw new Error(`capability "${cap.id}": ${moduleName} has no object literal '${sub.export}' to cut`);
  const kept: string[] = [];
  for (const p of table.properties) {
    const key = p.name !== undefined && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;
    if (key === null) throw new Error(`capability "${cap.id}": ${sub.export} has an entry the cut cannot name`);
    // a direct eval can name any of them
    if (names.has(key) || names.has("eval") || sub.always?.includes(key) === true) kept.push(p.getText(file));
  }
  return source.slice(0, table.getStart(file)) + `{ ${kept.join(", ")} }` + source.slice(table.getEnd());
}

/** The stand-in for one module of an absent capability. `helpersFrom` is the
 *  import specifier for runtime/dist/stand-in.js as seen from the module's folder. */
export function standIn(cap: Capability, moduleName: string, source: string, helpersFrom: string): string {
  const inert = cap.inert ?? {};
  const lines = [
    `// STAND-IN for ${moduleName} — capability "${cap.id}" (${cap.describe}) is not aboard this build.`,
    `import { refusal, refuse, refuseRest } from ${JSON.stringify(helpersFrom)};`,
    `const W = ${JSON.stringify(cap.refusal)};`,
    // one refuser per module, named by the capability: a stand-in's names cost
    // bytes in every build that leaves the capability out
    `const R = refuse(${JSON.stringify(cap.id)}, W);`,
  ];
  for (const e of exportsOf(source)) {
    const v = inert[e.name];
    if (e.kind === "reexport") {
      lines.push(`export { ${e.local === e.name ? e.name : `${e.local} as ${e.name}`} } from ${JSON.stringify(e.from)};`);
    } else if (v !== undefined) {
      lines.push(`export const ${e.name} = ${inertValue(v, e.kind === "function", e.name)};`);
    } else if (e.kind === "function") {
      lines.push(`export const ${e.name} = R;`);
    } else if (e.kind === "class") {
      lines.push(`export class ${e.name} { constructor() { R(); } }`);
    } else {
      throw new Error(`capability "${cap.id}": ${moduleName} exports the constant '${e.name}', which a stand-in cannot refuse — declare it inert in the manifest (compiler/src/capabilities.ts)`);
    }
  }
  return lines.join("\n") + "\n";
}
