import { type Pos } from "./errors.js";
import type { PathSeg } from "./path-plan.js";
import type { AttrType } from "./value.js";
import { type CompileFlags } from "./flags.js";
/** A literal value as written — the parser classifies syntax, not type.
 *  `hex` preserves whether a number was written `0x…`: the Color type only
 *  admits the hex-written numeric form (language §6), so the written form is
 *  part of the literal, not a lexer detail to discard. */
export type Literal = {
    kind: "number";
    value: number;
    hex: boolean;
    hexLen?: number;
    pos: Pos;
} | {
    kind: "percent";
    value: number;
    pos: Pos;
} | {
    kind: "string";
    value: string;
    pos: Pos;
} | {
    kind: "hexColor";
    raw: string;
    pos: Pos;
} | {
    kind: "ident";
    name: string;
    pos: Pos;
} | {
    kind: "code";
    src: string;
    pos: Pos;
    deps?: readonly string[];
    expr?: string;
    uses?: number;
} | {
    kind: "path";
    path: string;
    many: boolean;
    pos: Pos;
    plan?: PathSeg[];
} | {
    kind: "schema";
    shape: ShapeField[];
    pos: Pos;
    arrayRoot?: boolean;
    refName?: string;
} | {
    kind: "call";
    name: string;
    args: Literal[];
    pos: Pos;
} | {
    kind: "list";
    items: Literal[];
    pos: Pos;
} | {
    kind: "value";
    value: unknown;
    pos: Pos;
};
/** `name = value`. */
export interface Attr {
    name: string;
    value: Literal;
    pos: Pos;
    /** `two` when written with the two-way arrow `name <-> :path` (language §9,
     *  the leaf-input exception): the slot both READS the datapath and WRITES
     *  edits back to it. Absent = an ordinary one-way `name = value`. */
    bind?: "two";
    /** Written as the `<->` shorthand and lowered at parse (lowerTwoWay) to this one-way
     *  attribute plus a `commit` — kept so a check can name the shorthand it came from. */
    shorthand?: true;
    /** The `<->` place as written (`app.size`, `:title`), for a message about it. */
    place?: string;
    /** HOW THE ATTRIBUTE IS WIRED, where its slot's type decides it (route.ts):
     *  absent for the ordinary case — a `{ }` is a constraint, a `:path` a data
     *  read, a literal a value. Set on a routed program (Program.routed). */
    route?: Route;
    /** The slot's declared type, on a routed program only where the runtime
     *  still needs it: a data read or a two-way binding converts arriving values
     *  to it, and a literal the compile could not ship as a value coerces by it. */
    slotType?: AttrType;
}
/** The type-directed ways an attribute is wired (route.ts decides them):
 *  `provision` — a bare set of a built-in provided value the class does not
 *  declare; `cursor` — a cursor-typed slot (`datapath`); `theme` — a Theme slot
 *  naming a theme the program declares; `font` — a font slot given a family
 *  list; `list` — an array slot given a bare list; `corners` — a radius or inset
 *  slot given its four-number list; `class` — a class-typed slot set by literal
 *  (`layout = null`); `override` — on a State, an attribute of the enclosing
 *  view rather than of the state. */
export type Route = "provision" | "cursor" | "theme" | "font" | "list" | "corners" | "class" | "override";
/** One parameter of a method signature. `type` is the WRITTEN type name —
 *  resolving it against the value vocabulary (a primitive, or a class
 *  class) is the checker's job, exactly as for an attribute declaration's
 *  `type`. Absent means the author wrote a bare name; scaffold emits `any` for
 *  it, which under-reports both typechecking AND dep-extraction (they are one
 *  analysis viewed twice — constraints.md §2), so bare params are on their way
 *  out of the corpus. */
export interface Param {
    name: string;
    type?: string;
    /** Written `c: Menu?` — the value may be absent. A class-typed SLOT is
     *  null-defaulted, so passing one to a non-null parameter is an error; this
     *  is how a method says it accepts that. TypeScript's narrowing then does the
     *  rest: a body that checks (`c != null && c.shown`) reads cleanly, and one
     *  that does not is told so. */
    nullable?: boolean;
    /** Position of the written type name, for a positioned "unknown type" —
     *  the same role `AttrDecl.typePos` plays for a declaration. */
    typePos?: Pos;
}
/** `name(params) -> Ret { body }` — a method member. This is language §4's
 *  canonical typed form: "A method is a named field of function type …
 *  Parameters are name-first (`h: int`) … Omit `-> Ret` for a void method."
 *  Both `-> Ret` and `: Ret` parse; `->` is house style. The body is raw TS
 *  *statement* source, captured by the same balanced-brace scan as a `{ }`
 *  value; `bodyPos` points at its opening brace so syntax errors land on the
 *  code, not the name. */
export interface Method {
    name: string;
    params: Param[];
    returns?: string;
    /** Written `-> Menu?` (see `Param.nullable`). */
    returnsNullable?: boolean;
    /** Position of the written return type name (see `Param.typePos`). */
    returnsPos?: Pos;
    body: string;
    pos: Pos;
    bodyPos: Pos;
    /** The body reaches `super` (compiled as `$base`), so instantiate builds the
     *  object it reads. Read from the compiled body when a compiled source is
     *  parsed. */
    usesSuper?: boolean;
}
/** `name: Type = default` — declare a NEW typed, reactive attribute on this
 *  class (language §4: "`name = value` *sets*; `name: Type = value`
 *  *declares*"). `type` is the written type name — resolving it against the
 *  value vocabulary is the checker's job, like every other literal meaning.
 *  `def` is null when no default was written ("starts undefined until set"). */
export interface AttrDecl {
    name: string;
    type: string;
    typePos: Pos;
    def: Literal | null;
    /** Declared `readonly name: Type = { … }`: a computed slot a constraint may
     *  read but nothing may set — the checker refuses an assignment and the
     *  runtime setter throws. Part of the slot's identity, like its type. */
    readOnly: boolean;
    pos: Pos;
    /** On a routed program: `list` / `corners` when the default is a bare list
     *  on an array / radius-or-inset slot, and the declared type when the
     *  default is a literal the compile could not ship as a value. */
    route?: "list" | "corners";
    slotType?: AttrType;
}
/** A navigable target extracted from an activation handler's `openURL(to)`
 *  call (capabilities.md §6, links.ts): a literal URL, or a read-path to
 *  evaluate against the instance at t=0 (`this.url` — the value carries the
 *  URL, and its emptiness carries the conditionality). Compiler-attached and
 *  transported alongside the program like `deps`; the runtime stamps it onto
 *  each instance (`_navLink`) and the static extractor wraps the subtree in
 *  `<a href>`. NOT a language attribute — no Declare source names it. */
export type LinkTarget = {
    href: string;
} | {
    read: string;
};
/** A class instance: a tag with attributes, declarations, methods, and
 *  child instances. `name` is the member name when the instance was written
 *  `name: Type [ … ]` — a named child is a member of its parent (language
 *  §4: "reachable as `bg` / `this.bg`"), null when anonymous. */
export interface Element {
    tag: string;
    name: string | null;
    attrs: Attr[];
    decls: AttrDecl[];
    methods: Method[];
    children: Element[];
    /** `record: Seat` in a class (or on an instance): the schema the `:` reads
     *  inside stand on, for the schema check — written where a class's use sites
     *  give it records of different schemas. Not a member. */
    recordType?: {
        name: string;
        pos: Pos;
    };
    /** An embedded raw `{ }` body (`events: Dataset { …json… }`, language §9) —
     *  captured verbatim; whether the tag admits one (and what the text means)
     *  is the checker's question. Absent for `[ ]`-bodied elements. */
    raw?: {
        src: string;
        pos: Pos;
    };
    /** A class-keyed ENTRY (`Button: [ fill = … ]`): `tag` is the keyed class
     *  name. The parser shapes it; the checker refuses it (no declaration admits
     *  a class-keyed entry) — like every other meaning, the checker's question. */
    entry?: true;
    /** The `State` an `exists = { … }` child was lowered to (lowerExists). It
     *  stands for that one child: it is placed where the child would be, and the
     *  child's name belongs to the element it is written in. */
    existsOf?: true;
    /** The navigable target of this element's activation handler, when the
     *  compiler's link extraction (compiler/src/links.ts) found an `openURL(to)`
     *  call in it. Rides the serialized program / a walk-order side-list. */
    link?: LinkTarget;
    /** On a routed program: this named child is the VALUE of a class-typed slot
     *  of its parent (`layout: SimpleLayout [ … ]`), and this is the class the
     *  slot holds — not a child of the tree. */
    classSlot?: string;
    pos: Pos;
}
/** `class Name extends Base [ … ]` (language §5). The body is an ordinary
 *  Element whose tag is the class's own name — a class body IS the member
 *  list its instances start from, so the checker and instantiator reuse the
 *  Element machinery on it unchanged. */
export interface ClassDecl {
    name: string;
    base: string;
    basePos: Pos;
    body: Element;
    pos: Pos;
}
/** A top-level `theme Name [ … ]` (a named record value of type Theme) or
 *  `style name [ … ]` (a run-style bundle) declaration.
 *  The body is an Element tagged with the declaration's own name, so the member
 *  machinery is reused unchanged; the checker owns what each body may carry. */
export interface TopDecl {
    name: string;
    body: Element;
    pos: Pos;
}
/** One field of a data-shape literal (B4, language §9's optional `schema`):
 *  `name: string`, `name?: number` (optional — absent or null is fine),
 *  `rows[]: [ … ]` (an array whose ELEMENTS have the nested shape; the array
 *  marker lives in the shape, which is what lets a shape and a replication
 *  walk agree), and `tags[]: string` (an array of scalars). Identity is NOT
 *  declared — it is INFERRED from a record's `id` field by convention (ruled
 *  2026-07-30, the invisible version; `identityKey = :field` is the explicit
 *  override, the structural-equality fallback beneath). `type` is null
 *  exactly when `fields` carries a nested shape. */
export interface ShapeField {
    name: string;
    array: boolean;
    optional: boolean;
    type: "string" | "number" | "boolean" | "any" | null;
    fields?: ShapeField[];
    /** A literal union's members — `status: "open" | "closed"` or
     *  `col: 0 | 1 | 2` (homogeneous; `type` records which). The value must be
     *  one of these — membership is the whole check. */
    tokens?: (string | number)[];
    /** A NAMED schema in field-type position (`owner: Person`) — resolved to
     *  its fields by the checker (check.ts resolveShapeRefs); `fields` is
     *  populated there, by reference, so recursion costs nothing. */
    ref?: string;
    /** The ref's source position, for the unknown-name refusal. */
    refPos?: Pos;
}
/** A top-level `schema Name [ … ]` declaration (typed data, 2026-09-01): a
 *  named data shape — ONE type, projected as a TS interface for every `{ }`
 *  body and enforced by the runtime at every boundary data crosses. */
export interface SchemaDecl {
    name: string;
    fields: ShapeField[];
    pos: Pos;
}
/** One `include` entry — a quoted, relative path and the position of its
 *  string literal (composition.md §1). The directive `include [ "a", "b" ]`
 *  yields one IncludeRef per path; resolution is a front-end phase
 *  (include.ts), so the parser only records the reference. */
export interface IncludeRef {
    path: string;
    pos: Pos;
    /** A script file's hosts (`script [ "camera.ts", host = browser ]`). */
    hosts?: string[];
}
/** The hosts a script can be marked for (`script [ host = browser ] { … }`):
 *  code that reaches past what every host provides names the hosts it runs
 *  on. A new host is a new name here. */
export declare const SCRIPT_HOSTS: readonly string[];
/** The half-open source span `[start, end)` of one whole `include [ … ]`
 *  directive — from the `include` keyword through the closing `]`. The
 *  source-merge (include.ts) excises these to splice included libraries into a
 *  single self-contained source; a directive listing several paths is ONE
 *  span (composition.md §1). */
export interface Span {
    start: number;
    end: number;
}
export interface ScriptBlock {
    src: string;
    pos: Pos;
    /** The block's source span, so the source-merge can splice or excise it the
     *  way it does an `include` directive. */
    span: Span;
    /** A block the compiler produced: it ends in its own bindings return, so it
     *  evaluates alone (instantiate). Read from the compiler's bindings marker
     *  when a compiled source is parsed. */
    compiled?: boolean;
    /** The hosts this block runs on, when it is marked (`script [ host = browser ]`);
     *  absent = every host, so it may use only what every host provides. */
    hosts?: string[];
}
/** A whole source: `include` directives, top-level declarations (classes,
 *  themes, style bundles — any order), then the root instance. (The
 *  module/file model is an open language question — one file, declarations
 *  above the root, is the R6 shape; see HANDOFF §R6.) `includes` is the raw
 *  reference list; the resolve phase (include.ts) folds included libraries in
 *  and empties it. */
export interface Program {
    /** Every body carries what the compiler found it uses (compiler dep-extract.ts BODY_USES). */
    bodyFacts?: true;
    classes: ClassDecl[];
    /** Top-level `schema Name [ … ]` declarations (typed data). Optional so
     *  hand-built Program literals stay valid. */
    shapes?: SchemaDecl[];
    /** Top-level `theme Name [ … ]` declarations — named record values of type
     *  Theme (design-token presets and app brand themes). */
    themes: TopDecl[];
    styles: TopDecl[];
    fonts: TopDecl[];
    includes: IncludeRef[];
    /** The source spans of the `include [ … ]` directives (one per directive) —
     *  what the source-merge excises to emit a self-contained program. */
    includeSpans: Span[];
    /** The `use [ … ]` keep-list: class NAMES the app may construct by a name
     *  static analysis can't trace (create-by-string, instantiation.md §8), so the
     *  build force-includes them — a built-in runtime class, an autoinclude
     *  library, or a developer class alike (one declaration, all three backends).
     *  Additive to what the tree + body scan already discover. */
    uses: string[];
    /** The built-in classes this program may construct, set by the compile
     *  (program-build usedClassNames: what it names, plus `use`). A class named by
     *  a string outside it is refused in every mode, as a production build — whose
     *  registry holds only these — would refuse it; the program's own classes are
     *  always constructible. Absent on a program no compile has seen. */
    permitted?: string[];
    /** The programs its islands may mount, set by the compile: the names an
     *  `AppIsland`'s `program` gives as a literal, plus `ship [ islands = … ]`.
     *  Null when the program carries the compiler (`ship [ compiler ]`), which
     *  compiles any program it is handed. A name outside it is refused in every
     *  mode, as a build that did not compile it must refuse it. */
    permittedIslands?: string[] | null;
    /** The `ship [ … ]` declaration: what a self-contained package of this
     *  program must carry beyond what its source names (hosting.md, model 1).
     *  Absent when the program declares nothing; merged across `include`s. */
    ship?: Ship;
    /** `declareVersion [ "0.6" ]`: the release this program was written for
     *  (migration.md §2.1) — written by `declare-changes --done`, never required.
     *  The main file's is the program's. */
    declareVersion?: DeclareVersion;
    /** Top-level `script { … }` blocks, in source order. */
    scripts: ScriptBlock[];
    /** `script [ "file.ts" ]` directives — script from a FILE, spelled like
     *  `include` (composition.md §2). The compile splices each file's contents in
     *  as a synthesized `script { … }` block, so downstream nothing knows the
     *  difference. Optional: most Program literals are built without them. */
    scriptFiles?: IncludeRef[];
    scriptFileSpans?: Span[];
    root: Element;
    /** Stamped `true` by the compiler ONLY on a program it fully checked
     *  (declarec's build). instantiate.ts then skips the validators — which a
     *  production bundle substitutes with a stub. Never set by the parser:
     *  parsing proves syntax, not types. */
    trusted?: boolean;
    /** The `defaultFlags [ … ]` declaration: the program's own defaults for the
     *  platform's flags, which a host reads before it builds the app. Absent
     *  when the program declares none; one per program, across its `include`s. */
    flags?: Flags;
    /** Stamped `true` once every attribute that its slot's type wires carries the
     *  decision (route.ts): the compiler routes the program it checked, and
     *  instantiate routes any other program before building it. */
    routed?: boolean;
}
/** `ship [ … ]` — what a self-contained package of the program must carry
 *  beyond what its source names, each member a FACT about the program (never
 *  a build option): the programs it may mount as an `AppIsland` when the name
 *  is computed (`islands`, spelled as `AppIsland.program` spells them); the
 *  files it reads that no literal names, or that live outside its folder
 *  (`files`, relative to the program); whether it compiles source at run time
 *  (`compiler` — live editing, programs typed in); whether it answers
 *  questions about itself in production (`inspector` — the Inspector, the
 *  bridge, positions, error prose). A literal `program = "x"` or `url = "x"`
 *  needs no entry. Read by `declarec` only; the hosts that carry sources and
 *  a compiler need none of it. */
export interface Ship {
    islands: string[];
    files: string[];
    compiler: boolean;
    inspector: boolean;
}
/** Two ship declarations as one — lists unioned, facts OR-ed. A program may
 *  state its block before or after the root, and each included class may
 *  bring its own. */
export declare function mergeShip(a: Ship | undefined, b: Ship | undefined): Ship | undefined;
/** `defaultFlags [ … ]` — the program's defaults for the platform's flags (the
 *  registry in flags.ts): each is what the program gets when the
 *  request, the `declarec` command or the outer program names no value of its
 *  own. `render` is the renderer a web host mounts it on, `kernel` the
 *  reactive kernel a build carries, `crawler` whether a build or a run page
 *  embeds the crawled document. A program running as an island takes the
 *  outer program's; the Mac host runs its own renderer and kernel. */
export type Flags = Partial<CompileFlags>;
/** Each member's words — the registry's, as on every surface. */
export declare const FLAG_WORDS: {
    readonly [K in keyof Flags]-?: readonly string[];
};
/** An included file (composition.md §1): a library of top-level declarations
 *  — classes, themes, styles, and its own `include`s — with NO root. It is
 *  not a Program: it never declares an App, so it has no `root`. */
export interface Library {
    classes: ClassDecl[];
    /** A library's own `schema Name [ … ]` declarations, merged like classes. */
    shapes?: SchemaDecl[];
    themes: TopDecl[];
    styles: TopDecl[];
    fonts: TopDecl[];
    includes: IncludeRef[];
    /** This library's own `include [ … ]` directive spans — excised when the
     *  library's source is spliced into the merged program. */
    includeSpans: Span[];
    /** A library may carry its OWN `use [ … ]` keep-list (its dynamic deps); the
     *  source-merge folds these into the program's `uses`. */
    uses: string[];
    /** …and its own `ship [ … ]`, folded the same way (a class that reads
     *  a file or mounts a program says so where it lives). */
    ship?: Ship;
    /** …and the program's `defaultFlags [ … ]`, when this file is where it is stated,
     *  with its position: a program states its flags once, in any of its files. */
    flags?: Flags;
    flagsPos?: Pos;
    /** A library may declare its own `script { … }` helpers; the source-merge
     *  folds these into the program's blocks, in include order. */
    scripts: ScriptBlock[];
    /** A library's own `script [ "file.ts" ]` directives — spliced into its
     *  source (relative to the library's directory) before the merge. */
    scriptFiles?: IncludeRef[];
    scriptFileSpans?: Span[];
}
/** Parse a class fragment — one element, no class declarations. The
 *  entry tools and tests use for pieces; a whole source goes through
 *  parseProgram (which build()/render() call). */
export declare function parse(source: string): Element;
/** The release a file says it was written for, as written, and where. */
export interface DeclareVersion {
    version: string;
    pos: Pos;
}
export declare const ONE_DECLARE_VERSION = "a file says once which release it was written for, and this is a second declareVersion";
/** A program states its flags once, in whichever of its files. */
export declare const ONE_FLAGS = "a program has one defaultFlags block, and this is a second";
/** Parse a whole Declare source: `include`s and top-level declarations
 *  (classes, themes, style bundles), the root instance, and — ruled
 *  2026-08-06 — declarations may FOLLOW the root too, in any order. The
 *  reading convention stays declarations-first (the guide says so; the
 *  formatter never reorders), but the parser accepts the natural writing
 *  motion: a class extracted from the tree and pasted at the bottom of the
 *  file compiles. The languages Declare keeps company with (Go, Rust, Swift,
 *  Kotlin, LZX) are all order-free at the top level; the define-before-use
 *  holdouts (C, F#, XAML's StaticResource) are the resented company. */
/** Rewrite a program's positions with a line map (the compiler's LineMap:
 *  `files`, file 0 the program's own, and runs `[firstLine, count, fileIndex,
 *  firstFileLine]`), so a position names the file and line its author wrote.
 *  The offset is left as it is — it indexes the text the program was parsed
 *  from. In place; each position is rewritten once. */
export declare function applyLineMap(program: Program, map: {
    files: readonly string[];
    runs: readonly (readonly number[])[];
}): void;
export declare function parseProgram(source: string): Program;
/** Parse an INCLUDED file (composition.md §1): the same top-level
 *  declarations as a program, then eof — a library declares classes, themes,
 *  and styles, never a root. A stray root element is a positioned error: an
 *  included file is a library of definitions, not an App. */
export declare function parseLibrary(source: string): Library;
