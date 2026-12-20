// include — the source-merge resolve phase (composition.md §1). On
// `include [ "x" ]` the compiler resolves and parses x, recursively resolves
// ITS includes, and folds every library's top-level declarations into the one
// program — into the flat namespace (no prefixes, all classes are peers).
//
// This module is PURE: it takes the file-access host as an injected parameter
// (composition.md §1 "resolution rides the host" — filesystem on CLI/server,
// fetch in the browser) and imports only the parser and the error type. So it
// stays inside the zero-dependency runtime graph (index.ts) exactly as the
// runtime does; the Node fs host lives in its own module (include-node.ts),
// which only the Node-side entry imports.
//
// Include-once by CANONICAL path (a visited set): this makes diamonds AND
// cycles terminate, and — just as importantly — keeps a diamond from folding a
// file's declarations twice and tripping a false name-collision. Every name is
// tracked to its origin file; an included declaration whose name is already
// present is a positioned collision error naming both files, and is skipped
// (the merged program stays instantiable). Within-file duplicates stay the
// checker's job, so the main program seeds the origin table with no self-check.

import { parseLibrary, mergeShip, ONE_FLAGS, type Ship, type Flags, type Program, type Library, type ClassDecl, type TopDecl, type Span, type Element, type ScriptBlock, type IncludeRef } from "./parser.js";
import { DeclareError, DeclareErrors } from "./errors.js";

/** A refusal from parsing an included file on its own, with that file named:
 *  its position is the file's own line, so without the name it reads as the
 *  main file's. */
function inFile(e: DeclareError, file: string): DeclareError[] {
  const one = (x: DeclareError): DeclareError =>
    x.pos === undefined || x.pos.file !== undefined ? x
      : new DeclareError(x.template, { ...x.pos, file }, { ...(x.code !== undefined ? { code: x.code } : {}), ...(x.hint !== undefined ? { hint: x.hint } : {}),
        ...(x.related !== undefined ? { related: x.related.map((r) => ({ ...r, file })) } : {}) });
  return e instanceof DeclareErrors ? e.errors.map(one) : [one(e)];
}
import { Diag } from "./diagnostics.js";

/** The file an included class or schema was declared in, as its `include`
 *  names it — for a message about the declaration made after the files are
 *  merged, whose position is that file's own line. */
const includedFrom = new WeakMap<object, string>();

/** Cut a source's `include [ … ]` directives out of its text, leaving the rest
 *  byte-for-byte (offsets after each cut shift left by its length). Splicing
 *  highest-offset first keeps earlier spans valid; directives never overlap.
 *  This is how a library's — or the main file's — source is made splice-ready
 *  for the merged, self-contained program (composition.md §1). */
/** Splice each `script [ "file.ts" ]` directive's span with the file's contents
 *  as a synthesized `script { … }` block — after which nothing downstream knows
 *  the script came from a file: the typecheck ambient, the resolver's names, the
 *  transpile pass, and the runtime all see an ordinary block. Paths resolve
 *  against `fromDir` (the directive's own file), through the same host as
 *  `include` — so the dependency closure records the file and the dev loop's
 *  freshness covers it. `export` modifiers on declarations are stripped (the
 *  module idiom, tolerated); a missing file is a positioned error. */
/** `dir` + a relative path, normalized with a plain segment stack — the include
 *  host's canonical coordinates (absolute paths on disk, URLs elsewhere). */
function joinPath(dir: string, rel: string): string {
  const lead = dir.startsWith("/") ? "/" : "";
  const stack = dir.replace(/\/+$/, "").split("/").filter((s) => s !== "");
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    else if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return lead + stack.join("/");
}

/** One edit the splice made, in the ORIGINAL text's coordinates: the span it
 *  replaced (`was`) and the text that replaced it. `files` names each script file whose
 *  `script {` block the text holds, at its offset in `text` — so a position in
 *  the spliced source can be carried back to the line the author wrote, in the
 *  program or in the script file. */
/** One applied splice; each spliced file's block starts at `at` in `text`,
 *  its body `open` characters in (the `script … {` header and its newline). */
export interface Splice { start: number; end: number; was: string; text: string; files: { at: number; file: string; open: number }[] }

/** How a file came into a program: named in an `include` (`by` the file that
 *  names it, null for the program's own), or pulled for a tag it declares
 *  (`name`, referenced `by` that file, null for the program's own). */
export interface SourceFrom { how: "include" | "auto"; by: string | null; name?: string }

export async function spliceScriptFiles(
  source: string,
  refs: readonly IncludeRef[] | undefined,
  spans: readonly Span[] | undefined,
  fromDir: string,
  host: IncludeHost,
  errors: DeclareError[],
  excise: readonly Span[] = [],
  applied?: Splice[]
): Promise<string> {
  if ((!refs || refs.length === 0 || !spans || spans.length === 0) && excise.length === 0) return source;
  // One directive may name several files; its span is replaced by their blocks
  // in order. Group refs to spans by position: a ref belongs to the last span
  // that starts before it.
  const bySpan = (spans ?? []).map((s) => ({ span: s, texts: [] as string[], files: [] as string[], opens: [] as number[] }));
  for (const ref of refs ?? []) {
    let home = bySpan[0];
    for (const b of bySpan) if (b.span.start <= ref.pos.offset) home = b;
    const resolved = await host.resolve(fromDir, ref.path);
    if (resolved === null) {
      errors.push(Diag.missingInclude(ref.path, ref.pos));
      continue;
    }
    // `export function f` → `function f` (and const/let/var/class/enum, and the
    // type declarations `type T =` and `interface I`): the file is written as a
    // module; here its top-level names enter program scope the way an inline
    // block's do. (`export { … }` and `export type { … }` lists and `export
    // default` stay — checkScripts refuses them with the reason.)
    let body = resolved.source.replace(/\bexport\s+(?=(async\s+)?(function|const|let|var|class|enum|interface|abstract\s+class)\b|type\s+[A-Za-z_$])/g, "");
    // The file's own RELATIVE imports resolve against the FILE's directory —
    // but the spliced text lives in the program, whose bundler resolves
    // against the program's directory. Rewrite each relative specifier onto
    // the file's dir so the bundle reads the file the author meant.
    body = body.replace(/(\bfrom\s+|\bimport\s*\(\s*)(["'])(\.{1,2}\/[^"']*)\2/g,
      (_m, lead: string, q: string, spec: string) => `${lead}${q}${joinPath(resolved.dir, spec)}${q}`);
    // a marked file keeps its mark on the block it becomes
    const open = ref.hosts !== undefined && ref.hosts.length > 0
      ? `script [ host = ${ref.hosts.length === 1 ? ref.hosts[0] : `[${ref.hosts.join(", ")}]`} ] {\n` : "script {\n";
    home.texts.push(`${open}${body}\n}`);
    home.files.push(resolved.canonical);
    home.opens.push(open.length);
  }
  // ONE back-to-front pass over splices and excisions together: every span is
  // in the ORIGINAL text's coordinates, and applying either kind first would
  // shift the other's.
  const edits: Splice[] = [
    ...bySpan.map((b) => {
      let at = 0;
      const files = b.texts.map((t, i) => { const f = { at, file: b.files[i], open: b.opens[i] }; at += t.length + 2; return f; });
      return { start: b.span.start, end: b.span.end, was: source.slice(b.span.start, b.span.end), text: b.texts.join("\n\n"), files };
    }),
    ...excise.map((s) => ({ start: s.start, end: s.end, was: source.slice(s.start, s.end), text: "", files: [] })),
  ].sort((a, c) => c.start - a.start);
  applied?.push(...[...edits].reverse());
  let out = source;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

export function exciseSpans(source: string, spans: readonly Span[]): string {
  let out = source;
  for (const s of [...spans].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, s.start) + out.slice(s.end);
  }
  return out;
}

/** The file-access abstraction include resolution rides (composition.md §1).
 *  `resolve` maps an include path (relative to the including file's dir) to a
 *  canonical key + the included file's own dir (for resolving ITS includes) +
 *  its source text, or null when the file does not exist. The canonical key is
 *  what include-once dedups on, so it must be stable per file (an absolute
 *  path on the fs host). */
export interface IncludeHost {
  resolve(fromDir: string, path: string): Resolved | null | Promise<Resolved | null>;
  /** The class library's folder, as this host names files: every canonical key
   *  under it is a library file. The host says it because only the host knows
   *  (an absolute folder on disk; `library` among deploy-relative keys). Absent:
   *  this host has no library. */
  libraryRoot?: string;
  /** The folder a relative `originDir` is relative to, where canonical keys are
   *  absolute (the filesystem host: the working directory). */
  here?: string;
  /** Whether a file or folder is there, by canonical key — what lets a compile
   *  report a `./` path that names nothing. Absent: this host cannot say
   *  cheaply (a fetch host would pay a request per path), and nothing is reported. */
  exists?(canonical: string): boolean | Promise<boolean>;
}

/** What a host hands back for one file. Named so the filesystem host and the
 *  fetch host state the same shape, and so `resolve` can say "or later". */
export interface Resolved { canonical: string; dir: string; source: string }

/** A host that resolves nothing — compile()'s default when it is given none:
 *  a source with no `include`s never calls it; a source WITH includes but no
 *  real host reports each as unresolvable rather than importing a filesystem
 *  into the zero-dependency graph. */
export const NO_INCLUDES: IncludeHost = { resolve: () => null };

/** Resolve a program's `include`s (composition.md §1): recursively parse each
 *  included library relative to the including file, fold every library's
 *  top-level declarations into the accumulator (the main program's first), and
 *  return the merged program with `includes` emptied. Collisions, missing
 *  files, and library parse errors are collected (positioned), never thrown —
 *  one report per problem, in resolve order.
 *
 *  ONE traversal, two products (so the Program-merge and the source-merge
 *  cannot drift): `program` is the folded declarations build()/instantiate
 *  consume; `sources` is each visited library's own source with ITS include
 *  directives excised, in DEPENDENCY-FIRST (post-order) order — a library is
 *  emitted only after the libraries it includes, so a base is always declared
 *  above its subclass. compile() concatenates `sources` ahead of the excised
 *  main source to emit ONE self-contained program the hostless runtime runs. */
export async function resolveIncludes(
  program: Program,
  host: IncludeHost,
  originDir: string
): Promise<{ program: Program; sources: string[]; sourceIds: string[]; sourceFrom: SourceFrom[]; sourceSplices: Splice[][]; errors: DeclareError[]; visited: Set<string> }> {
  const errors: DeclareError[] = [];
  const classes: ClassDecl[] = [...program.classes];
  const shapes = [...(program.shapes ?? [])];
  const themes: TopDecl[] = [...program.themes];
  const styles: TopDecl[] = [...program.styles];
  const fonts: TopDecl[] = [...program.fonts];
  // The keep-list folds across libraries too: a library declaring its own
  // `use [ … ]` contributes its dynamic deps to the merged program's list.
  const uses: string[] = [...program.uses];
  // …and its `ship [ … ]`: a class that reads a file or mounts a program
  // says so where it lives, and the merged program carries the union.
  let ship: Ship | undefined = program.ship;
  // …and the program's `defaultFlags [ … ]`, which it states once, in any one file.
  let flags: Flags | undefined = program.flags;
  let flagsFrom = "the app";
  // A library's `script { … }` helpers travel with it, in include order — the
  // program's own blocks lead, then each library's, so a helper is defined
  // before anything that could reference it downstream.
  const scripts: ScriptBlock[] = [...program.scripts];
  const sources: string[] = [];
  // `sourceIds[i]` is the canonical identity of `sources[i]` — what compile()
  // needs to rebase a merged-text position back onto the file it came from.
  const sourceIds: string[] = [];
  // `sourceFrom[i]` is how `sources[i]` came in, for a build's account of itself.
  const sourceFrom: SourceFrom[] = [];
  // `sourceSplices[i]` is what splicing did to `sources[i]`, to carry a
  // position back through it.
  const sourceSplices: Splice[][] = [];

  // name → the file that declared it. The main program seeds it as "the app"
  // (composition.md §1's wording) with NO self-collision check: two decls of
  // one name WITHIN a file stay the checker's duplicate-name job.
  const MAIN = "the app";
  const origin = new Map<string, string>();
  for (const c of program.classes) origin.set(c.name, MAIN);
  for (const d of program.shapes ?? []) origin.set(d.name, MAIN);
  for (const s of program.themes) origin.set(s.name, MAIN);
  for (const s of program.styles) origin.set(s.name, MAIN);
  for (const f of program.fonts) origin.set(f.name, MAIN);

  const visited = new Set<string>();

  /** Fold one included declaration into the flat namespace, or report a
   *  collision naming both files and skip it. Returns whether it was folded. */
  const fold = (name: string, pos: DeclareError["pos"], from: string): boolean => {
    const prev = origin.get(name);
    if (prev !== undefined) {
      errors.push(Diag.includeCollision(`'${name}' is declared twice — in "${from}" and "${prev}"`, pos));
      return false;
    }
    origin.set(name, from);
    return true;
  };

  // SEQUENTIAL, now that a host may answer later. The walk is order-dependent in
  // three ways a parallel fan-out would silently break: include-once dedups through
  // `visited` as it goes, collisions are reported in resolve order, and `sources`
  // must come out dependency-first (post-order) so a base is declared above its
  // subclass. A tracker recording the closure therefore sees the same sequence for
  // the same program, which is what keeps a compile-cache key stable. Awaiting one
  // file at a time costs latency on a fetch host and buys all four properties; any
  // faster shape has to preserve them to be correct.
  const walk = async (includes: readonly { path: string; pos: DeclareError["pos"] }[], fromDir: string, by: string | null): Promise<void> => {
    for (const inc of includes) {
      const resolved = await host.resolve(fromDir, inc.path);
      if (resolved === null) {
        errors.push(Diag.missingInclude(inc.path, inc.pos));
        continue;
      }
      if (visited.has(resolved.canonical)) continue; // include-once ⇒ diamonds + cycles terminate
      visited.add(resolved.canonical);
      let lib: Library;
      try {
        lib = parseLibrary(resolved.source);
      } catch (e) {
        if (e instanceof DeclareError) { errors.push(...inFile(e, inc.path)); continue; }
        throw e;
      }
      // DEPENDENCY-FIRST: resolve the library's OWN includes before folding /
      // emitting the library itself, so an included base is declared above the
      // subclass that extends it (post-order, relative to the library's dir).
      await walk(lib.includes, resolved.dir, resolved.canonical);
      // The file is named by the path it was included as — the spelling the
      // author reads in the `include` directive (composition.md §1's collision
      // message form).
      const from = inc.path;
      for (const c of lib.classes) if (fold(c.name, c.pos, from)) { classes.push(c); includedFrom.set(c, from); }
      for (const d of lib.shapes ?? []) if (fold(d.name, d.pos, from)) { shapes.push(d); includedFrom.set(d, from); }
      for (const s of lib.themes) if (fold(s.name, s.pos, from)) themes.push(s);
      for (const s of lib.styles) if (fold(s.name, s.pos, from)) styles.push(s);
      for (const f of lib.fonts) if (fold(f.name, f.pos, from)) fonts.push(f);
      uses.push(...lib.uses);
      ship = mergeShip(ship, lib.ship);
      if (lib.flags !== undefined) {
        if (flags !== undefined) errors.push(new DeclareError(`${ONE_FLAGS} — "${from}" and "${flagsFrom}" each have one`, inc.pos));
        else { flags = lib.flags; flagsFrom = from; }
      }
      scripts.push(...lib.scripts);
      // Its splice-ready source — script files spliced in and include
      // directives cut out, in ONE coordinate-safe pass — after its
      // dependencies' sources (the post-order recursion just ran).
      const splices: Splice[] = [];
      sources.push(await spliceScriptFiles(resolved.source, lib.scriptFiles, lib.scriptFileSpans, resolved.dir, host, errors, lib.includeSpans, splices));
      sourceIds.push(resolved.canonical);
      sourceFrom.push({ how: "include", by });
      sourceSplices.push(splices);
    }
  };
  await walk(program.includes, originDir, null);

  return {
    program: { classes, shapes, themes, styles, fonts, includes: [], includeSpans: [], uses: [...new Set(uses)], ...(ship === undefined ? {} : { ship }), ...(flags === undefined ? {} : { flags }), scripts, root: program.root },
    sources,
    sourceIds,
    sourceFrom,
    sourceSplices,
    errors,
    visited,
  };
}
/** The tags the auto-include manifest COULD supply, published for the checker's
 *  near-miss suggestion (see the note at the assignment below). Empty until an
 *  auto-include pass has run — a program compiled without the seam simply gets
 *  the runtime names, which is the behaviour that was there before. */
let autoIncludable: readonly string[] = [];
export function autoIncludableNames(): readonly string[] { return autoIncludable; }


/** A host that ALSO auto-includes class libraries by bare tag — the LZX
 *  `lzx-autoincludes` mechanism, ported (composition.md §1a). Using `Gauge [ … ]`
 *  with no `include` and no inline `class Gauge` pulls in the library that
 *  declares `Gauge`. `autoincludes()` is the tag→library-path manifest;
 *  `resolveLibrary(path)` reads a library file, keyed the SAME canonical way
 *  `resolve` is so an explicit include and an auto-include of one file dedup
 *  through the shared visited set. A plain IncludeHost lacks these, so
 *  auto-include is a no-op there (single-file compiles stay byte-identical). */
export interface AutoIncludeHost extends IncludeHost {
  autoincludes(): Record<string, string>;
  resolveLibrary(path: string): Resolved | null | Promise<Resolved | null>;
}

/** The class TAGS a tree references — every child element's tag (named and
 *  anonymous alike live in `children`), plus each class's `extends` base.
 *  Attribute declarations (`decls`) carry value-type names, not class tags,
 *  so they are not references. Deduped, in encounter order. */
function referencedTags(
  root: Element | null,
  classes: readonly ClassDecl[]
): { tag: string; pos: Element["pos"] }[] {
  const out: { tag: string; pos: Element["pos"] }[] = [];
  const seen = new Set<string>();
  const add = (tag: string, pos: Element["pos"]): void => {
    if (tag !== "" && !seen.has(tag)) { seen.add(tag); out.push({ tag, pos }); }
  };
  const walk = (el: Element): void => {
    for (const child of el.children) { add(child.tag, child.pos); walk(child); }
  };
  if (root !== null) walk(root);
  for (const c of classes) { add(c.base, c.basePos); walk(c.body); }
  return out;
}

/** The class NAMES a program STATICALLY references — its tree tags (children,
 *  including class-valued members like `layout:`/`data:`/animators/states)
 *  and every class's `extends` base. The static half of the used-set a production
 *  build keeps (the compiler adds `{ }`-body construction refs and the `use`
 *  list). The same walk `resolveAutoIncludes` trusts to pull libraries — so it is
 *  proven to see every static reference. Deduped. */
export function referencedClassNames(program: Program): string[] {
  const names = referencedTags(program.root, program.classes).map((r) => r.tag);
  names.push(program.root.tag); // the root's OWN tag (App) — walk() adds children, not the root itself
  return [...new Set(names)];
}

/** Pull the libraries that define a program's bare class tags — the
 *  auto-include phase, run AFTER explicit includes (composition.md §1a). A
 *  referenced tag that is neither provided (main or explicit include) nor a
 *  built-in is looked up in the manifest; if found, its library is spliced in
 *  exactly like an explicit include — dependency-first (a library's own magic
 *  bases/children are pulled before it is emitted), include-once through the
 *  shared `visited` set. A tag absent from the manifest is left alone: it is a
 *  genuine unknown class the checker reports after the merge.
 *
 *  Backends without the auto-include methods (NO_INCLUDES, a plain fs host)
 *  make this a no-op returning the program unchanged. */
export async function resolveAutoIncludes(
  program: Program,
  root: Element,
  host: IncludeHost,
  visited: Set<string>,
  /** The text being compiled — a library file compiled on its own (or under a
   *  verify probe) declares its own names by right. */
  mainSource?: string,
  /** The program's name as a class-name prefix (`Cadence`), for the rename a
   *  refused name is offered. */
  prefix = "My"
): Promise<{ program: Program; sources: string[]; sourceIds: string[]; sourceFrom: SourceFrom[]; sourceSplices: Splice[][]; errors: DeclareError[];
  /** A name the library already has, taken by the program: refused, but the
   *  program's own declaration is whole, so the compile goes on and says the
   *  rest of what is wrong beside it. */
  squats: DeclareError[] }> {
  const auto = host as Partial<AutoIncludeHost>;
  if (typeof auto.autoincludes !== "function" || typeof auto.resolveLibrary !== "function") {
    return { program, sources: [], sourceIds: [], sourceFrom: [], sourceSplices: [], errors: [], squats: [] };
  }
  const manifest = auto.autoincludes();
  // Record what COULD have been auto-included, for the checker's near-miss.
  // A misspelled tag never matches the manifest, so it is never pulled, so it
  // never reaches `schemas` — which is why `Tex` used to suggest `Text` (a
  // runtime schema, always present) while `Buton` suggested nothing at all.
  // Every control lives in the library, so that was every name an author is
  // most likely to fumble. The checker cannot ask the host itself — `check()`
  // takes only the program — so the manifest's keys are published here, the
  // same module-level seam shape the runtime already uses for its providers.
  autoIncludable = Object.keys(manifest);
  const errors: DeclareError[] = [];
  const classes: ClassDecl[] = [...program.classes];
  const shapes = [...(program.shapes ?? [])];
  const themes: TopDecl[] = [...program.themes];
  const styles: TopDecl[] = [...program.styles];
  const fonts: TopDecl[] = [...program.fonts];
  const scripts: ScriptBlock[] = [...program.scripts];
  // the keep-list folds here exactly as in resolveIncludes: an auto-pulled
  // library's `use [ … ]` (its by-name construction deps) joins the program's
  const uses: string[] = [...program.uses];
  let ship: Ship | undefined = program.ship;
  const sources: string[] = [];
  const sourceIds: string[] = [];                         // parallel to `sources`, as in resolveIncludes
  const sourceFrom: SourceFrom[] = [];
  const sourceSplices: Splice[][] = [];

  // name → the file that declared it (main + explicit includes seed it). A
  // referenced tag not present here and present in the manifest gets pulled;
  // built-in tags are never in the manifest, so they need no separate registry.
  const origin = new Map<string, string>();
  for (const c of program.classes) origin.set(c.name, "the app");
  for (const d of program.shapes ?? []) origin.set(d.name, "the app");
  for (const s of program.themes) origin.set(s.name, "the app");
  for (const s of program.styles) origin.set(s.name, "the app");
  for (const f of program.fonts) origin.set(f.name, "the app");

  // A NAME THE LIBRARY ALREADY HAS. The author's declaration would silently
  // win — the library's is then never pulled — so taking one is refused,
  // naming what it replaces. Not when the file being compiled IS that library
  // file (verifying library/card.declare declares Card by right).
  const squats: DeclareError[] = [];
  for (const d of [...program.classes, ...(program.shapes ?? [])]) {
    const path = manifest[d.name];
    if (path === undefined) continue;
    const lib = await auto.resolveLibrary(path);
    if (lib !== null && (visited.has(lib.canonical) || (mainSource !== undefined && mainSource.includes(lib.source)))) continue;
    const kind = "base" in d ? "a class" : "a schema";
    // a declaration from an included file is placed in that file
    const file = includedFrom.get(d);
    squats.push(new DeclareError(`'${d.name}' is a library class — ${kind} of the program can't take its name; rename yours, as '${prefix}${d.name}' (the library's is used as '${d.name} [ … ]')`, file !== undefined && d.pos.file === undefined ? { ...d.pos, file } : d.pos));
  }

  const foldOne = (name: string, pos: Element["pos"], from: string): boolean => {
    const prev = origin.get(name);
    if (prev !== undefined) {
      errors.push(Diag.includeCollision(`'${name}' is declared twice — in "${from}" and "${prev}"`, pos));
      return false;
    }
    origin.set(name, from);
    return true;
  };

  // Post-order: a library's OWN referenced magic tags are pulled before it is
  // emitted, so a base is declared above its subclass (dependency-first, like
  // explicit includes). `origin` reserves the file's names before recursion so
  // a self/mutual reference does not re-pull. The ROOT's own tag is pulled too
  // (referencedTags walks children only) — a root-position library tag then
  // reports its precise misplacement, not "unknown class".
  // A theme, style or font of the app shares the one namespace with classes,
  // so one named like a library class keeps that class from being pulled: a
  // tag naming it then finds no class. Said where the tag is written, once.
  const appKind = new Map<string, string>();
  for (const s of program.themes) appKind.set(s.name, "theme");
  for (const s of program.styles) appKind.set(s.name, "style");
  for (const f of program.fonts) appKind.set(f.name, "font");
  const hidden = new Set<string>();
  const pull = async (tag: string, pos: Element["pos"], by: string | null): Promise<void> => {
    if (origin.has(tag)) {
      const kind = appKind.get(tag);
      if (kind !== undefined && origin.get(tag) === "the app" && manifest[tag] !== undefined && !hidden.has(tag)) {
        hidden.add(tag);
        errors.push(new DeclareError(`'${tag} [ … ]' names the library class ${tag}, but this program's ${kind} ${tag} takes that name — themes, styles, fonts and classes share one namespace, so the ${kind} hides the class; rename the ${kind} (as '${tag}${kind[0].toUpperCase()}${kind.slice(1)}')`, pos));
      }
      return;
    }
    const path = manifest[tag];
    if (path === undefined) return; // not a magic tag → unknownClass, post-merge
    const resolved = await auto.resolveLibrary!(path);
    if (resolved === null) {
      errors.push(Diag.missingInclude(path, pos));
      origin.set(tag, path); // don't re-report per reference
      return;
    }
    if (visited.has(resolved.canonical)) { origin.set(tag, path); return; }
    visited.add(resolved.canonical);
    let lib: Library;
    try { lib = parseLibrary(resolved.source); }
    catch (e) { if (e instanceof DeclareError) { errors.push(...inFile(e, path)); return; } throw e; }
    const mine: ClassDecl[] = [];
    for (const c of lib.classes) if (foldOne(c.name, c.pos, path)) mine.push(c);
    // dependency-first: pull what this library references, then emit it
    for (const r of referencedTags(null, lib.classes)) await pull(r.tag, r.pos, resolved.canonical);
    for (const c of mine) classes.push(c);
    for (const d of lib.shapes ?? []) if (foldOne(d.name, d.pos, path)) shapes.push(d);
    for (const s of lib.themes) if (foldOne(s.name, s.pos, path)) themes.push(s);
    for (const s of lib.styles) if (foldOne(s.name, s.pos, path)) styles.push(s);
    for (const f of lib.fonts) if (foldOne(f.name, f.pos, path)) fonts.push(f);
    scripts.push(...lib.scripts);
    uses.push(...lib.uses);
    ship = mergeShip(ship, lib.ship);
    const splices: Splice[] = [];
    sources.push(await spliceScriptFiles(resolved.source, lib.scriptFiles, lib.scriptFileSpans, resolved.dir, host, errors, lib.includeSpans, splices));
    sourceIds.push(resolved.canonical);
    sourceFrom.push({ how: "auto", by, name: tag });
    sourceSplices.push(splices);
  };

  for (const r of referencedTags(root, program.classes)) await pull(r.tag, r.pos, null);
  await pull(root.tag, root.pos, null);
  // The keep-list is a reference too: `use [ Gauge ]` pulls Gauge's library even with
  // no static tag (the escape hatch for by-name construction). A built-in or
  // unknown name isn't in the manifest, so pull() no-ops — the checker validates
  // the name against the merged program afterwards. Indexed loop on purpose:
  // a pulled library can CONTRIBUTE uses (line ~139), and those pull too —
  // a class that `use`s what it createView's (Combobox → Menu) keeps its
  // dependency even when no static tag references it.
  for (let i = 0; i < uses.length; i++) await pull(uses[i], program.root.pos, null);

  return {
    // `uses` is the FOLDED list — the root's plus every included library's
    // (returning the root's alone silently dropped a library's keep-list,
    // which broke by-name construction inside classes).
    program: { classes, shapes, themes, styles, fonts, includes: [], includeSpans: [], uses: [...new Set(uses)], ...(ship === undefined ? {} : { ship }), ...(program.flags === undefined ? {} : { flags: program.flags }), scripts, root: program.root },
    sources,
    sourceIds,
    sourceFrom,
    sourceSplices,
    errors,
    squats,
  };
}
