#!/usr/bin/env node
// assemble — the SPINE assembler (docs/system-design/verification.md §5.2): one pipeline,
// three projections. Reads the live registries (the same modules the running
// system executes) plus the already-generated doc artifacts, and emits:
//
//   1. docs/declare-model.json — the comprehensive machine-readable structure:
//      meta + SPINE (schemas, api, enum vocabularies, flags, requests,
//      diagnostics, library, commands) + reference + types + guide. For
//      TOOLS, which read it from disk (declare-help, agents, tests). The docs app
//      and the desktop load small files of their own, written here too.
//   2. Marker-injected GENERATED blocks inside the human docs — the flags
//      table (operational/flags.md) and the setup commands
//      (operational/getting-started.md) — so the pages' tables are literally
//      projections, not prose kept honest by review.
//   3. A byte-copy of the authored skill/SKILL.md to .claude/skills/declare/
//      SKILL.md — the gated Claude Code discovery copy (cannot drift; divergence
//      fails docs.test).
//
// Markers: <!-- generated:<name> --> … <!-- /generated:<name> -->. Everything
// between is owned by this tool; docs.test gates staleness by re-running the
// assembly in-memory and comparing bytes.
//
//   node tools/internal/doc/assemble.mjs           # write all three projections
//   node tools/internal/doc/assemble.mjs --pages   # write the docs app's pages alone (below)
//   node tools/internal/doc/assemble.mjs --check   # exit 1 if any projection is stale
//
// Chain position: after extract (it reads its output and scans the corpus), before
// prewarm (nothing downstream reads it yet).

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FLAG_SPECS, DEFAULT_FLAGS, flagWords } from "../../../compiler/dist/flags.js";
import { REQ } from "../../../compiler/dist/reqtypes.js";
import { DIAGNOSTIC_CATALOG } from "../../../runtime/dist/diagnostics.js";
import { LANGUAGE_API } from "../../../compiler/dist/scaffold.js";
import { SCHEMAS, RichTextSchema, EVENT_PAYLOAD, PAYLOAD_TYPE_NAMES } from "../../../runtime/dist/schema.js";
import { DECLARED_TYPE_NAMES, declaredType } from "../../../runtime/dist/value.js";
import { CSS_COLORS } from "../../../runtime/dist/css-colors.js";
import { programSchemas } from "../../../runtime/dist/program-schema.js";
import { parseLibrary } from "../../../runtime/dist/parser.js";
import { CODE_PREFIX } from "../../../runtime/dist/diagnostics.js";
import { catalogFor, HOST_SOURCES } from "../error-codes.mjs";
import { MOTION_TOKENS } from "../../../runtime/dist/easing.js";
import { OPS } from "../ops.mjs";
import { committedDocs } from "./committed.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CHECK = process.argv.includes("--check");
const PAGES_ONLY = process.argv.includes("--pages");

// ── spine sections, each from its live source ───────────────────────────────

/** One attribute type as a published tag. Shared by both schema tiers so the
 *  kernel and the library can never encode the same type two ways. */
const attrTypeTag = (t) =>
  t.kind === "enum" ? (t.name.startsWith('"') ? `union(${t.name})` : `enum(${t.tokens.join("|")}${t.boolean ? "|true|false" : ""}${t.numeric ? "|number" : ""})`)
  : t.kind === "class" ? `class(${t.of})`
  : t.kind === "record" ? `record(${t.name})`
  : t.kind;

function schemaSpine() {
  const all = { ...SCHEMAS, RichText: RichTextSchema };
  const out = {};
  for (const [name, s] of Object.entries(all)) {
    out[name] = {
      base: s.base?.name ?? null,
      attrs: Object.fromEntries(Object.entries(s.attrs).map(([k, t]) => [k, attrTypeTag(t)])),
      readOnly: s.readOnly ?? [],
      events: s.events ?? [],
    };
  }
  return out;
}

/** The LIBRARY tier's schemas, in the same shape as `schemas` — synthesized by
 *  the checker's own `programSchemas()` over the parsed `library/*.declare`
 *  sources, so a class's published attribute surface is the one the checker
 *  enforces, not a hand-listed copy. `library` (tag → file) stays as it is; this
 *  is the surface a tool needs to KNOW that `Button` takes a `label`.
 *
 *  Kept SEPARATE from `schemas` (ruled 2026-07-29) because the tiers differ in
 *  kind: `schemas` is the kernel, read from live code and load-bearing;
 *  library classes are Declare source and explicitly scaffolding
 *  (composition.md §1a). A consumer that wants either can merge the two; one
 *  that must not confuse them is not forced to.
 *
 *  Bases must precede subclasses for the chain walk, so classes are emitted in
 *  dependency order — `AccordionPane extends Control` needs Control's schema built. A
 *  class whose base is neither a built-in nor a library class (impossible today)
 *  is skipped rather than failing the assembly. */
function librarySchemaSpine() {
  const dir = join(ROOT, "library");
  const decls = new Map(); // name → ClassDecl, across every library file
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".declare")).sort()) {
    for (const c of parseLibrary(readFileSync(join(dir, f), "utf8")).classes) decls.set(c.name, c);
  }
  // Dependency order: emit a class only once its base is available.
  const ordered = [];
  const placed = new Set();
  let progress = true;
  while (progress) {
    progress = false;
    for (const [name, c] of decls) {
      if (placed.has(name)) continue;
      if (Object.hasOwn(SCHEMAS, c.base) || placed.has(c.base)) {
        ordered.push(c); placed.add(name); progress = true;
      }
    }
  }
  const { schemas } = programSchemas(ordered);
  const out = {};
  for (const c of ordered) {
    const s = schemas[c.name];
    if (s === undefined) continue;             // a declaration the checker rejected
    out[c.name] = {
      base: s.base?.name ?? null,
      attrs: Object.fromEntries(Object.entries(s.attrs).map(([k, t]) => [k, attrTypeTag(t)])),
      readOnly: s.readOnly ?? [],
      events: s.events ?? [],
    };
  }
  return out;
}

/** The EVENT half of a signature's truth: which payload each event carries, and
 *  the legal payload type names. A handler's first parameter must be written
 *  with EXACTLY this type (check.ts refuses both the omission and a wrong one,
 *  ruled 2026-07-28), so a program — or an agent, an editor, a source-to-source
 *  tool — cannot write a legal handler without this table. It was private to
 *  runtime/src; the spine is the machine contract, so it belongs here. */
function eventSpine() {
  return {
    payload: { ...EVENT_PAYLOAD },
    payloadTypes: [...PAYLOAD_TYPE_NAMES].sort(),
    handlerPrefix: "on",
  };
}

/** The TYPE vocabulary a written signature or declaration may name: the
 *  built-in declarable types. (A class in the program is also legal — that
 *  part is per-program, not projectable.) */
function typeSpine() {
  return { declarable: [...DECLARED_TYPE_NAMES].sort(), shared: sharedTypes() };
}

/** The SHARED VOCABULARY a `{ }` body may name — every type and global function
 *  the scaffold's PRELUDE declares into each program's check block: `DrawContext` and
 *  its gradient, the event payloads a handler receives (`PointerEvent`,
 *  `KeyEvent`, …), the value types (`Color`, `Length`, `Fill`, `Stroke`,
 *  `Shadow`, `Gradient`, `Theme`, `DataCursor`), and the constructors (`stroke()`,
 *  `shadow()`, `gradient()`, the motion curves, the timers).
 *
 *  These are typechecked for every program and were in the reference NOWHERE —
 *  the same defect the callable surface had (library-charter §2a), one layer
 *  down and larger: `draw(d: DrawContext)` is a first-class member kind, and the only
 *  statement of what `d` offers was four examples and an ellipsis in declare.md.
 *  A handler's payload was worse — the reference documented `onKeyDown(e: KeyEvent)`
 *  while nothing said what is ON `e`.
 *
 *  Parsed from the PRELUDE text rather than re-declared here, so the reference
 *  cannot drift from what the compiler actually emits. */
/** Every prelude declaration's own doc comment, by name. The PRELUDE is where a
 *  shared type or function is DECLARED, so it is where the sentence explaining it
 *  belongs — and carrying it here is what puts it in the reference and in
 *  `declare-help`. Before this, 82 shared names projected with a signature and no
 *  prose: the help tool answered every one of them with a name, a type, and a
 *  blank body, which looks like an answer and teaches nothing.
 *
 *  Adjacency is the rule: the block must sit immediately above the declaration,
 *  so a comment about something else cannot be captured by accident. */
function preludeDocs(prelude) {
  const DECL = /^(?:declare\s+)?(?:interface|type|function|const|var|let|class|enum|namespace)\s+([A-Za-z]\w*)/;
  const docs = {};
  let pending = null, inBlock = false;
  for (const raw of prelude.split("\n")) {
    const l = raw.trim();
    if (!inBlock && l.startsWith("/**")) {
      pending = [];
      inBlock = !l.endsWith("*/");
      const body = l.replace(/^\/\*\*/, "").replace(/\*\/$/, "").trim();
      if (body) pending.push(body);
      continue;
    }
    if (inBlock) {
      inBlock = !l.endsWith("*/");
      const body = l.replace(/\*\/$/, "").replace(/^\*\s?/, "").trim();
      if (body) pending.push(body);
      continue;
    }
    const m = l.match(DECL);
    // The PRELUDE is a template literal, so its doc comments carry ESCAPED
    // backticks. Unescape them: the reader wants `0xRRGGBB`, not \\`0xRRGGBB\\`.
    if (m) { if (pending !== null) docs[m[1]] = pending.join(" ").replace(/\s+/g, " ").replace(/\\`/g, "`").trim(); pending = null; continue; }
    if (l) pending = null;                        // adjacency broken
  }
  return docs;
}

function sharedTypes() {
  const src = readFileSync(join(ROOT, "compiler/src/scaffold.ts"), "utf8");
  // The template literal closes with a backtick-semicolon at the END of its last
  // line, not on a line of its own — splitting on "\n`;" therefore ran to EOF and
  // scanned the whole of scaffold.ts. The three forms parsed here happen not to
  // appear after the prelude, so it produced correct output by luck; the
  // form-agnostic gate is what exposed it.
  const prelude = src.split("const PRELUDE = `")[1]?.split(/`;\s*$/m)[0] ?? "";
  const out = { interfaces: [], aliases: [], functions: [], namespaces: [] };
  const docs = preludeDocs(prelude);
  // Line-based, because the PRELUDE mixes forms: block interfaces, one-liners
  // (`interface Touch { id: number; x: number }`), and `extends` (`interface
  // WheelEvent extends PointerEvent { … }`). A block regex swallowed every
  // one-liner into the next `^}` it could find, which made `Touch` report the
  // remainder of the file as its members.
  const lines = prelude.split("\n");
  // at the top level only: a `;` inside a member's own type (`{ text: string; … }[]`) is not a split
  const splitMembers = (s) => {
    const parts = []; let depth = 0, from = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "{" || c === "(" || c === "[" || c === "<") depth++;
      else if ((c === "}" || c === ")" || c === "]" || c === ">") && s[i - 1] !== "=") depth--;
      else if (c === ";" && depth === 0) { parts.push(s.slice(from, i)); from = i + 1; }
    }
    parts.push(s.slice(from));
    return parts.map((x) => x.trim()).filter((x) => x && !x.startsWith("//"));
  };
  for (let i = 0; i < lines.length; i++) {
    // `declare class X { … }` is the same shape for the reader's purposes — a
    // named set of members (the host classes a body constructs: URL,
    // AbortController). Projected as an interface; the `new` is implied.
    const head = lines[i].match(/^(?:interface|declare class)\s+([A-Za-z]\w*)(?:\s+extends\s+([A-Za-z]\w*))?\s*\{(.*)$/);
    if (!head) continue;
    const [, name, base, rest] = head;
    let members = [];
    // each member's own doc comment, by name: what `declare-help PointerEvent.deltaX` says
    const memberDocs = {};
    if (rest.includes("}")) members = splitMembers(rest.slice(0, rest.lastIndexOf("}")));
    else {
      members = splitMembers(rest);
      let pending = null, open = false;
      for (i++; i < lines.length && !/^\}/.test(lines[i]); i++) {
        const l = lines[i].trim();
        if (l.startsWith("/**")) { pending = ""; open = true; }
        if (open) {
          pending += " " + l.replace(/^\/\*\*|\*\/$/g, "").replace(/^\*\s?/, "").trim();
          if (l.endsWith("*/")) open = false;
          continue;
        }
        if (!l || l.startsWith("//") || l.startsWith("*") || l.startsWith("/*")) continue;
        const got = splitMembers(l);
        if (pending !== null) for (const m of got) { const n = (m.match(/^([A-Za-z_$][\w$]*)/) ?? [])[1]; if (n) memberDocs[n] = pending.replace(/\\`/g, "`").trim(); }
        pending = null;
        members.push(...got);
      }
    }
    out.interfaces.push({ name, extends: base ?? null, members, doc: docs[name] ?? null, ...(Object.keys(memberDocs).length > 0 ? { memberDocs } : {}) });
  }
  // `declare const NAME: { … }` — the namespaced objects (`Themes.sanFrancisco(dark)`,
  // `Inspect.…`). A fourth declaration form the first pass skipped silently, which is
  // how `Themes` stayed absent from the reference while the theme page told readers to
  // call it. Same one-liner-or-block shape as the interfaces above.
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^declare const\s+([A-Za-z]\w*)\s*:\s*\{(.*)$/);
    if (!head) continue;
    const [, name, rest] = head;
    let members = [];
    // each member's own doc comment, by name: what `declare-help Color.mix` says
    const memberDocs = {};
    if (rest.includes("}")) members = splitMembers(rest.slice(0, rest.lastIndexOf("}")));
    else {
      members = splitMembers(rest);
      let pending = null, open = false;
      for (i++; i < lines.length && !/^\}/.test(lines[i]); i++) {
        const l = lines[i].trim();
        if (l.startsWith("/**")) { pending = ""; open = true; }
        if (open) {
          pending += " " + l.replace(/^\/\*\*|\*\/$/g, "").replace(/^\*\s?/, "").trim();
          if (l.endsWith("*/")) open = false;
          continue;
        }
        if (!l || l.startsWith("//")) continue;
        const got = splitMembers(l.replace(/^\{|\}$/g, ""));
        if (pending !== null) for (const m of got) { const n = (m.match(/^([A-Za-z_$][\w$]*)/) ?? [])[1]; if (n) memberDocs[n] = pending.replace(/\\`/g, "`").trim(); }
        pending = null;
        members.push(...got);
      }
    }
    out.namespaces.push({ name, members: members.filter(Boolean), doc: docs[name] ?? null, ...(Object.keys(memberDocs).length > 0 ? { memberDocs } : {}) });
  }
  for (const m of prelude.matchAll(/^type\s+([A-Za-z]\w*)\s*=\s*([^\n]+?);?$/gm)) {
    out.aliases.push({ name: m[1], type: m[2].trim().replace(/;$/, ""), doc: docs[m[1]] ?? null });
  }
  for (const m of prelude.matchAll(/^declare function\s+([A-Za-z]\w*)([^\n]*?);?$/gm)) {
    out.functions.push({ name: m[1], signature: (m[1] + m[2]).replace(/;$/, "").trim(), doc: docs[m[1]] ?? null });
  }
  return out;
}

/** The THEME TOKEN vocabulary, measured rather than asserted. Library classes
 *  read `theme.<token>`; a token read BARE is required (miss it and the class
 *  breaks), a token always behind a `typeof`/null guard has a built-in fallback
 *  and is tuning. The preset states the required set; the guarded ones are the
 *  extension surface a city theme reaches for.
 *
 *  Derived from the library sources and the SanFrancisco preset — the authored
 *  truth (gen-themes.mjs projects the same presets into the runtime) — so the
 *  documented vocabulary cannot drift from what the classes actually consult. */
function themeTokenSpine() {
  const files = [...readdirSync(join(ROOT, "library")).filter((f) => f.endsWith(".declare")).map((f) => "library/" + f),
                 ...readdirSync(join(ROOT, "library/icons")).filter((f) => f.endsWith(".declare")).map((f) => "library/icons/" + f)];
  const bare = new Set(), guarded = new Set(), readers = {};
  for (const f of files) {
    // comments carry `theme.x` in prose — strip them, or documentation counts as usage;
    // a read is spelled `provided("theme").x`, folded to `theme.x` for the scan
    let code = readFileSync(join(ROOT, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")
      .replaceAll('provided("theme")', "theme");
    // …and a local that holds the theme (`const t = this.ringTheme()`) reads it too
    for (const al of new Set([...code.matchAll(/const\s+(\w+)\s*=\s*(?:theme\b|this\.\w*[tT]heme\(\))/g)].map((m) => m[1])))
      code = code.replace(new RegExp(`\\b${al}\\.(?=[a-zA-Z])`, "g"), "theme.");
    const who = f.replace(/^library\//, "").replace(/\.declare$/, "");
    for (const line of code.split("\n")) {
      for (const mm of line.matchAll(/theme\.([a-zA-Z][A-Za-z0-9]*)/g)) {
        const t = mm[1];
        (readers[t] ??= new Set()).add(who);
        const g = new RegExp(`typeof\\s+theme\\.${t}\\b|theme\\.${t}\\s*!=\\s*null|theme\\.${t}\\s*==|theme\\.${t}\\s*\\?\\?`).test(line);
        (g ? guarded : bare).add(t);
      }
    }
  }
  // the optional tokens' defaults, laid under every theme (library/themes/defaults.declare):
  // a token stated there is optional however it is read
  const defSrc = readFileSync(join(ROOT, "library/themes/defaults.declare"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const defaults = Object.fromEntries([...(defSrc.split("theme ThemeDefaults [")[1] ?? "").matchAll(/([a-zA-Z]\w*)\s*=\s*((?:\([^)]*\)|[^,\n()])+)/g)].map((m) => [m[1], m[2].trim().replace(/,$/, "")]));
  for (const t of Object.keys(defaults)) { bare.delete(t); if (readers[t] !== undefined) guarded.add(t); }
  for (const t of bare) guarded.delete(t);            // read bare anywhere ⇒ required
  const presetSrc = readFileSync(join(ROOT, "library/themes/sanfrancisco.declare"), "utf8");
  const body = presetSrc.split("theme SanFrancisco [")[1]?.split("]")[0] ?? "";
  const stated = [...body.matchAll(/([a-zA-Z][\w]*)\s*=/g)].map((m) => m[1]);
  const row = (t) => ({ name: t, required: bare.has(t), read: [...(readers[t] ?? [])].sort(), stated: stated.includes(t), ...(t in defaults ? { default: defaults[t] } : {}) });
  return {
    required: [...bare].sort().map(row),
    optional: [...guarded].sort().map(row),
    // the light record each preset file declares, by its declared name (`SanFrancisco`)
    presets: readdirSync(join(ROOT, "library/themes")).filter((f) => f.endsWith(".declare")).sort()
      .flatMap((f) => [...readFileSync(join(ROOT, "library/themes", f), "utf8").matchAll(/^theme (\w+) \[/gm)].map((m) => m[1]).filter((n) => !/Dark$/.test(n) && n !== "ThemeDefaults")),
  };
}

function enumVocabularies() {
  const vocab = {};
  const all = { ...SCHEMAS, RichText: RichTextSchema };
  for (const s of Object.values(all)) {
    for (const [attr, t] of Object.entries(s.attrs)) {
      // an authored-style literal union (method, format) names itself by its
      // member list — the reference entry's type already shows it; it is not
      // a vocabulary with a name to look up
      if (t.kind === "enum" && !t.name.startsWith('"') && !(t.name in vocab)) vocab[t.name] = [...t.tokens];
    }
  }
  vocab.Easing = [...MOTION_TOKENS];
  // the declarable enum types the library's own attributes use (LayoutAxis, Justify,
  // CrossAlign, …) — registered in value.ts, not on a runtime schema
  for (const n of DECLARED_TYPE_NAMES) {
    const t = declaredType(n);
    if (t && t.kind === "enum" && !(n in vocab)) vocab[n] = [...t.tokens];
  }
  return vocab;
}

/** Diagnostic codes scanned from the catalog SOURCE — the factories construct
 *  lazily, so introspection can't enumerate them; the source scan is still
 *  source-derived (same file the compiler executes). */
function diagnosticSpine() {
  const src = readFileSync(join(ROOT, "runtime/src/diagnostics.ts"), "utf8");
  // The factories tag each diagnostic `code4(NNNN)` (code4 = the `DECLARE####`
  // formatter) — enumerate those, not string literals, which was the old miss.
  const codes = [...new Set([...src.matchAll(/code4\((\d{4})\)/g)].map((m) => CODE_PREFIX + m[1]))].sort();
  return { prefix: CODE_PREFIX, codes };
}

/** The RUNTIME error catalog: every `DeclareError` / `[Declare]` diagnostic a
 *  production build codes, as code → its sentence. A shipped app throws
 *  `[Declare E42] <values>` (tools/internal/error-codes.mjs strips the prose to
 *  save wire weight); this is what gives the sentence back, so
 *  `declare-help E42` answers from the same source the strip reads. */
function runtimeErrorSpine() {
  // the runtime's sources, and the web host's, whose reports the production
  // strip codes the same way
  const catalog = { ...catalogFor(join(ROOT, "browser"), (n) => HOST_SOURCES.includes(n)), ...catalogFor(join(ROOT, "runtime/src")) };
  return Object.fromEntries(Object.entries(catalog).map(([code, v]) => [code, { message: v.message, at: `${v.file}:${v.line}` }]));
}

function librarySpine() {
  const manifest = JSON.parse(readFileSync(join(ROOT, "library/autoincludes.json"), "utf8"));
  // Tag -> file only. `$`-prefixed keys are manifest DIRECTIVES, not classes
  // ($provide is an array of provision rules), and concatenating one onto a path
  // shipped `"library/[object Object],[object Object]"` in the published model.
  return Object.fromEntries(Object.entries(manifest)
    .filter(([tag, file]) => !tag.startsWith("$") && typeof file === "string")
    .map(([tag, file]) => [tag, "library/" + file]));
}

function buildSpine() {
  return {
    schemas: schemaSpine(),
    librarySchemas: librarySchemaSpine(),
    api: LANGUAGE_API,
    events: eventSpine(),
    types: typeSpine(),
    themeTokens: themeTokenSpine(),
    enums: enumVocabularies(),
    colors: colorSpine(),
    flags: FLAG_SPECS.map((f) => ({ ...f, default: DEFAULT_FLAGS[f.name] })),
    requests: REQ,
    diagnostics: diagnosticSpine(),
    runtimeErrors: runtimeErrorSpine(),
    library: librarySpine(),
    commands: OPS,
    concepts: conceptSpine(),
  };
}

// ── guide `teaches` stamps: which classes each chapter mentions ──────────────
// The same mention-scan the guide-coverage gate (surfaces.mjs) runs over the
// joined corpus, run per-chapter and stamped onto the model's guide entries —
// so declare-help can end a class answer with the chapters that teach it, and
// the pointers regenerate from the actual files (a guide rewrite cannot
// orphan them). Derived, zero curation.
function stampTeaches(guide, spine) {
  const classes = [...new Set([...Object.keys(spine.schemas), ...Object.keys(spine.librarySchemas)])];
  return (guide ?? []).map((g) => {
    let text = "";
    try { text = readFileSync(join(ROOT, "docs/guide", `${g.id}.md`), "utf8"); } catch { /* a chapter listed but not on disk keeps an empty stamp */ }
    // name → mention count, so a reader tool can rank "the chapter that teaches
    // this" above "a chapter that name-drops it" (sorted for stable bytes)
    const teaches = {};
    for (const n of classes.sort()) {
      const hits = text.match(new RegExp(`(^|[^A-Za-z0-9_])${n}([^A-Za-z0-9_]|$)`, "g"))?.length ?? 0;
      if (hits > 0) teaches[n] = hits;
    }
    return { ...g, teaches };
  });
}

// ── the concept table: declare-help's synonym → entry map + negative knowledge ─
// Curated in concepts.json BESIDE this tool (declare-help.md §4) and folded into the
// spine here so the staleness gate covers it; declare-help.test.mjs asserts every
// synonym target resolves and every negative entry answers its triggers.
// The doc tree comes from extract's working file (.derive/docs-extract.json) when there is one —
// the normal case, since derive orders extract before this — and from the committed pages otherwise
// (a standalone run, a fresh clone).
let DOC_TREE = null;
function docTree() {
  const EXTRACT = join(ROOT, ".derive/docs-extract.json");
  return DOC_TREE ??= existsSync(EXTRACT) ? JSON.parse(readFileSync(EXTRACT, "utf8")) : committedDocs(ROOT);
}

function conceptSpine() {
  const raw = JSON.parse(readFileSync(join(ROOT, "tools/internal/doc/concepts.json"), "utf8"));
  // The FORMS come from the registry (forms.md → the extract's `forms`), never
  // from concepts.json: one source for the language pages and the help tool's
  // answers. An answer is the syntax, the lead's first paragraph, and where the
  // page is. (The extract is read here directly — the spine is built before the
  // model is assembled.)
  const pagesOf = docTree().forms ?? { order: [], pages: {} };
  const forms = (pagesOf.order ?? []).map((slug) => {
    const f = pagesOf.pages[slug];
    const lead = f.lead.split("\n\n")[0].replace(/\n/g, " ");
    const answer = [...f.syntax.map((l) => "  " + l), lead, `${f.rules.length} rule${f.rules.length === 1 ? "" : "s"} the compiler enforces · docs: language/${slug} · declare.md ${f.spec}`].join("\n");
    return { terms: [...new Set([f.name, slug, ...f.terms])], answer, slug };
  });
  return { synonyms: raw.synonyms, forms, negative: raw.negative };
}

// the named colors a bare slot accepts — the CSS set, name → 0xRRGGBB
function colorSpine() {
  return Object.fromEntries(Object.entries(CSS_COLORS).map(([n, v]) => [n, "#" + v.toString(16).padStart(6, "0").toUpperCase()]));
}

// ── the BROWSE tree: the single walkable IA over everything documented ────────
// One hierarchy, every leaf placed exactly once — ZERO curation. It is the
// structure the desktop column-browser walks and any agent reads, generated
// here in the SAME pass as the flat sections, so it can never drift from them.
// Categories are the designed IA; a leaf carries a `ref` into the flat
// reference/guide/tenets (or a `path` for a doc file) plus a short preview for
// the browser's detail pane. The flat sections remain the leaves' content store.
const proseFile = (rel) => { try { return readFileSync(join(ROOT, rel), "utf8"); } catch { return ""; } };
const preview = (text, n = 240) => {
  const t = text
    .replace(/^\s*\/\*[\s\S]*?\*\//, "").replace(/<!--[\s\S]*?-->/g, "")   // leading block comment / html comments
    .replace(/^#{1,6}\s.*$/m, "").replace(/[#*`_>|\[\]]/g, "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n).trimEnd() + "…" : t;   // an ellipsis marks a truncated excerpt
};
const titleOf = (rel) => (proseFile(rel).match(/^#\s+(.+)$/m)?.[1] ?? rel.split("/").pop()).trim();
const segText = (segs) => (segs ?? []).map((s) => s.md || "").join(" ");
const segMd = (segs) => (segs ?? []).map((s) => s.md || "").filter(Boolean).join("\n\n");
const fileLeaf = (name, rel, label = "Markdown file", subtitle = "") => ({ name, subtitle, kind: "doc", label, path: rel, preview: preview(proseFile(rel)) });
// A doc leaf splits its H1 for a two-line row: the TITLE (before an em-dash, with
// a redundant leading "Declare" dropped — you are already inside Declare's docs)
// over a SUBTITLE (the descriptor after it). Uniform across every doc leaf; an H1
// with no descriptor simply has an empty subtitle.
const clean = (s) => s.replace(/`/g, "").trim();   // rows are plain text — drop inline-code marks
const docLeaf = (rel, label = "Markdown file") => {
  const h1 = clean(titleOf(rel).replace(/^Declare\b\s*[—–-]?\s*/i, ""));
  const m = h1.match(/^(.+?)(?:\s+[—–]\s+|:\s+)(.+)$/);
  const title = (m ? m[1] : h1).trim().replace(/^./, (c) => c.toUpperCase());
  return fileLeaf(title, rel, label, m ? m[2].trim() : "");
};
// Names double as selPath keys, so a folder's leaf names must stay unique; a rare
// near-duplicate H1 folds its descriptor back on to keep the two distinct.
const listDocs = (dir, label) => {
  const seen = new Set();
  return readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".md")).sort().map((f) => {
    const leaf = docLeaf(dir + "/" + f, label);
    while (seen.has(leaf.name)) { leaf.name = leaf.subtitle ? `${leaf.name} — ${leaf.subtitle}` : `${leaf.name} ·`; leaf.subtitle = ""; }
    seen.add(leaf.name);
    return leaf;
  });
};

// ── hydrators: a structured node → a finished Markdown page, for what has no page
// in the docs app (the vocabulary tables). MECHANICAL: same input, same page.
const enumsDoc = (spine, types) => ["# Enums", "", "*The language's fixed token sets — write the token itself, never a CSS-style value. Each has a page of its own in the reference (`type/<Name>`), with where it is used.*", "",
  ...Object.entries(spine.enums).flatMap(([n, toks]) => [
    `**${n}** — ${toks.map((t) => "`" + t + "`").join(" · ")}`,
    ...(types?.pages?.[n]?.doc ? ["", types.pages[n].doc] : []), ""])].join("\n");
const colorsDoc = (spine) => ["# Named colors", "",
  "*The color names a **bare** slot accepts — `fill = navy`, `textColor = slategray` — the CSS set, with the hex each stands for. Inside a `{ }` body write the number: `0x000080`, not `navy`; the checker names the rewrite. A hex literal takes alpha as a fourth pair: `#RRGGBBAA`.*", "",
  "| name | hex |", "|---|---|", ...Object.entries(spine.colors).map(([n, hex]) => `| \`${n}\` | \`${hex}\` |`)].join("\n");
const flagsDoc = (spine) => ["# Compile flags", "", "*Modifiers, one set of names and values, written `name = value` in a program's `defaultFlags`, `?name=value` on a URL, and `--name=value` to `declarec`.*", "",
  "| flag | what it does | default |", "|---|---|---|", ...spine.flags.map((f) => `| \`${f.name}\` | ${f.description} | \`${f.default}\` |`)].join("\n");
// One line per code, from the compiler's own catalog (diagnostics.ts), grouped by
// the phase that raises it — the page answers "what is DECLARE4014?" on sight.
const PHASE_TITLE = { syntax: "Syntax", structure: "Structure", type: "Values and types", name: "Names and scope", module: "Files and includes", typecheck: "Type checking", constraint: "Constraints" };
const diagnosticsDoc = (spine) => {
  const out = ["# Diagnostic codes", "", `*Every compiler diagnostic carries a \`${spine.diagnostics.prefix}####\` code, and its message names the fix. \`npx declare-help ${spine.diagnostics.prefix}4001\` answers one code in full.*`];
  const byPhase = new Map();
  for (const d of DIAGNOSTIC_CATALOG) (byPhase.get(d.phase) ?? byPhase.set(d.phase, []).get(d.phase)).push(d);
  for (const [phase, rows] of byPhase) {
    out.push("", `## ${PHASE_TITLE[phase] ?? phase}`, "", "| code | what it means |", "|---|---|");
    for (const d of rows) out.push(`| \`${d.code}\` | ${d.summary.replace(/\|/g, "\\|")} |`);
  }
  return out.join("\n");
};
// What each request returns and how a URL asks for it. Keyed by REQ value, so a new
// request type without a line here fails the build instead of shipping unexplained.
const REQUEST_LINES = {
  run: ["*(no key)*", "boot and run the program — what an ordinary link to a `.declare` file does"],
  build: ["`?build`", "the self-contained production package `declarec` makes, served as a directory"],
  reader: ["`?viewer`", "Declare Viewer's Reader: the source highlighted, its block comments rendered as prose"],
  source: ["`?viewer=source`", "the Viewer showing the source verbatim"],
  edit: ["`?viewer=edit`", "the Viewer's workbench: the source in an editor, the running program below it"],
  "sizes-tab": ["`?viewer=sizes`", "the Viewer's Sizes tab: what the production package is made of and what each part weighs, every file and runtime module with what brought it aboard"],
  file: ["`?file`", "the raw source file as plain text — what an `include` or `curl` reads"],
  segments: ["`?segments`", "the Reader's data alone — the highlighted segments as JSON, for tooling"],
  extract: ["`?extract`", "the HTML a crawler reads: the program's content at its first frame"],
  sizes: ["`?sizes`", "what the production package is made of and what each part weighs, as JSON — on the dev server, as `?build` is"],
};
const requestsDoc = (spine) => {
  const missing = Object.values(spine.requests).filter((r) => !REQUEST_LINES[r]);
  if (missing.length) throw new Error(`assemble: request type(s) with no line on the Requests page: ${missing.join(", ")} — add them to REQUEST_LINES`);
  return ["# Request types", "", "*What a program URL returns. One request per URL; with no request key, a program runs. A request combines with the compile flags — `?viewer=edit&render=canvas`.*", "",
    "| request | URL | what it returns |", "|---|---|---|",
    ...Object.values(spine.requests).map((r) => `| \`${r}\` | ${REQUEST_LINES[r][0]} | ${REQUEST_LINES[r][1]} |`)].join("\n");
};

// One line per shared type/function: what it is, and the thing a signature does
// not say. Keyed by name so the page stays generated — a type added to the
// PRELUDE appears here immediately, with an empty note rather than silently.
const VOCAB_NOTE = {
  DrawContext: "the recorder a `draw(d: DrawContext)` body receives — Canvas2D-shaped",
  DrawGradient: "a gradient built inside a drawing, via `d.createLinearGradient(…)`",
  DrawImageSource: "what `d.drawImage(…)` paints from — any `Image` view (its `loaded`, `naturalWidth`, `naturalHeight`)",
  Color: "a packed `0xRRGGBB` number in a `{ }` body — `null` means *no paint*, not black. **Alpha, by context**: a constant carries it in the literal — `0xRRGGBBAA` (or `#RRGGBBAA`), in bare slots and `{ }` bodies alike; a computed alpha calls `colorWithAlpha(rgb, a)` in a body; inside `draw()` the canvas takes its own CSS string (`\"rgba(51,102,153,0.5)\"`). `rgba(…)` is never a slot spelling",
  Length: "a number of pixels, or a percent of the parent from a bare `50%` literal",
  ClipPath: "a clip shape",
  Gradient: "colour stops along a line (`gradient(…)`), out from a centre (`radialGradient(…)`) or around one (`conicGradient(…)`)",
  Fill: "what paints a box: a `Color` or a `Gradient`",
  Stroke: "a width and a colour — build it with `stroke(w, c)`. A border *is* a stroke",
  Shadow: "offset, blur and colour — build it with `shadow(dx, dy, blur, c)`",
  Theme: "a design-token record; see **Theme tokens** for the vocabulary classes read",
  tint: "`tint(color, dark)` — an active tone derived from an accent (22% over the surface), for a theme that overrides the accent.",
  Inspect: "The running program's introspection surface, behind the same door as `__declare.explain` — dev tooling, stubbed in a production build unless you pass `declarec --debug`.",
  DataCursor: "a datapath's resolved position — `.data` and `.path`",
  PointerEvent: "a pointer went down, moved, or a view was clicked",
  PointerUpEvent: "a pointer release — carries **`canceled`**, true when the browser reclaimed the gesture",
  DragEndEvent: "a drag's end — a release, or taken back (**`canceled`**) by a system interruption, Escape, or the window losing focus",
  TouchEvent: "the multi-finger stream — carries the finger list",
  Touch: "one finger within a `TouchEvent`",
  WheelEvent: "a wheel or trackpad gesture — carries **`pinch`**, true for a trackpad pinch",
  KeyEvent: "a key went down or up — `key`, `code`, and modifier flags; never a numeric code",
  FocusGeometry: "the focused control's live silhouette, for a focus indicator",
  TooltipEvent: "a tooltip a view asks for: what `app.tooltipRequest` holds",
  ChangeEvent: "values this node tracks (`trackChanges`) changed in this settle — `changed`, one `ValueChange` each",
  ValueChange: "one changed value — its `name`, its `previousValue`, and its `currentValue`",
  StreamMessage: "one arrival from an `EventStream` or `Socket`",
  gradient: "build a `Gradient` from an angle and colours",
  stroke: "build a `Stroke`",
  shadow: "build a `Shadow` — the box's own, glyphs' (`textShadow`), or in a `visualFilter` list the painted alpha's",
  colorStop: "one colour stop, for `gradient(…)`",
  frost: "the material pair `[blur(radius), saturate(saturation)]` — what lies beneath the view, blurred under its own fill",
  VisualFilter: "one function of the filter vocabulary, for `visualFilter` (the view's own paint) and `backdrop` (what lies beneath); a list applies them in order",
  blur: "a Gaussian blur, radius in view units",
  brightness: "multiply the light: `brightness(0.8)` darkens, `1` is unchanged",
  contrast: "scale about mid-grey: `contrast(1.5)` deepens, `1` is unchanged",
  saturate: "scale the colour: `saturate(1.4)` deepens, `0` is grey, `1` is unchanged",
  grayscale: "toward grey, `0`…`1`",
  invert: "toward the negative, `0`…`1`",
  sepia: "toward sepia, `0`…`1`",
  hueRotate: "turn every hue by this many degrees",
  colorize: "the group's alpha in one colour — what `Image.tint` is sugar for",
  radialGradient: "a radial `Gradient` — `radialGradient(cx, cy, r, stops…)`, centre as fractions of the box, reach as a fraction of the farthest corner",
  conicGradient: "a conic `Gradient` — `conicGradient(cx, cy, angle, stops…)`, swept clockwise from the angle",
  Mask: "what a `mask` slot holds — a gradient's alpha, or a stencil view",
  colorWithAlpha: "an `0xRRGGBB` plus an alpha, as the packed form the paint slots take",
  escapeHtml: "a value, made safe to concatenate into rich-text content — escape what you interpolate, not the markup",
  cubicBezier: "a custom easing curve",
  back: "an overshooting easing curve",
  steps: "a stepped easing curve",
  laszlo: "the OpenLaszlo easing curve, kept",
  setTimeout: "deferred work — **a timer does not die with its node; cancel it yourself**",
  clearTimeout: "cancel a `setTimeout`",
  setInterval: "repeating work — same caveat as `setTimeout`",
  clearInterval: "cancel a `setInterval`",
  // The network and URL globals (scaffold PRELUDE, declared by hand because the
  // checker loads no DOM lib). Prefer a `DataSource` for data the screen derives
  // from — these are for the imperative remainder: a POST that returns nothing
  // the view reads, a one-off probe, a URL to build.
  fetch: "the host's `fetch` — for an imperative request; a `DataSource` is the declarative one, and the usual answer",
  Response: "what `fetch` resolves to — `ok`, `status`, `json()`, `text()`",
  RequestInit: "the options `fetch` takes — `method`, `headers`, `body`, `signal`",
  Headers: "a response's headers — `get(name)`",
  Blob: "a binary body",
  FormData: "a multipart body",
  AbortController: "cancel an in-flight `fetch` — pass `.signal`, call `.abort()`",
  AbortSignal: "the cancellation handle an `AbortController` issues",
  URL: "parse or build a URL — `new URL(path, base)`, then `.searchParams`, `.pathname`, `.href`",
  URLSearchParams: "a query string as a map — `get`, `set`, `append`, `toString()`",
  queueMicrotask: "run after the current turn, before anything else",
  structuredClone: "a deep copy",
  encodeURIComponent: "percent-encode one query value",
  decodeURIComponent: "the inverse of `encodeURIComponent`",
  encodeURI: "percent-encode a whole URL, keeping its structure",
  decodeURI: "the inverse of `encodeURI`",
};

const sharedTypesDoc = (spine) => {
  const t = spine.types.shared;
  // a union type (`number | Percent`) inside a table cell would end the column —
  // escape the pipe, or every value type renders truncated
  const cell = (s) => "`" + String(s).replace(/\|/g, "\\|") + "`";
  const note = (n) => (VOCAB_NOTE[n] ? " — " + VOCAB_NOTE[n] : "");
  const iface = (n) => t.interfaces.find((i) => i.name === n);
  const PAYLOADS = ["PointerEvent", "PointerUpEvent", "DragEndEvent", "WheelEvent", "TouchEvent", "Touch", "KeyEvent", "FocusGeometry", "TooltipEvent", "StreamMessage"];
  const draw = iface("DrawContext");
  const props = (draw?.members ?? []).filter((m) => !m.includes("("));
  const calls = (draw?.members ?? []).filter((m) => m.includes("("));
  const out = ["# Types and functions", "",
    "*The shared vocabulary every `{ }` body can name. The scaffold declares all of it into",
    "each program's check block, so it is typechecked for your code exactly as for the",
    "standard library's.*", "",
    "Beyond the tree, a bare name in a body may be one of three things, the same on every",
    "renderer: an **ES built-in** (`Math`, `JSON`, `Date`, `Promise`, `Map`, …); one of the",
    "**host chores declared below** (timers, `console`, `fetch` and the `URL` family) — each",
    "with the one narrow shape it has everywhere Declare runs; or a **runtime service**",
    "(`Focus`, `Keys`, `Themes`, `afterSettle`). Nothing else: `document`, `window`,",
    "`localStorage`, `process` are the host's, and the compiler refuses each by name with the",
    "Declare way beside it. A capability the language lacks arrives through an `external`",
    "attribute the host supplies, never through a bare global. A body is synchronous — there",
    "is no `await`; a value the screen derives from is a `DataSource`.", ""];

  out.push("## `DrawContext` — what a `draw(d)` method receives", "",
    "`draw(d: DrawContext)` is an ordinary method a view defines to paint itself. `View` calls it from a",
    "constraint of its own (`drawing = { record(draw) }` — the View page), so it runs on invalidation",
    "and re-runs when what it *read* changes, **never per frame** — the rule every method has when a",
    "constraint calls it. So a drawing composes with attributes and constraints instead of escaping",
    "them — `ink`, `width` and state are ordinary reads, and changing one re-records. What it records",
    "is a display list every renderer paints.",
    "",
    "This is how the library draws every mark a font cannot give it: a `Checkbox`'s tick and the",
    "whole `Icon` set are recorded paths, not glyphs. Author an icon in a 16×16 box and scale it",
    "inside the body (see `Icon`); **never animate a drawing's size** — reading size inside `draw`",
    "makes the recording size-dependent, so an animated size re-records and reallocates its backing",
    "canvas every frame.", "",
    "```declare-fragment",
    "draw(d: DrawContext) {",
    "    d.fillStyle = provided(\"theme\").accent",
    "    d.beginPath()",
    "    d.arc(width / 2, height / 2, 6, 0, Math.PI * 2, false)",
    "    d.fill()",
    "    }",
    "```", "",
    "`d.w` / `d.h` are the view's own size, for a drawing that sizes itself. Reading one is",
    "what opts a drawing into re-recording when the view resizes — a body that never mentions",
    "them never pays for the resize. (There is no `d.x`/`d.y`: a recording's origin IS the",
    "view's top-left, so they could only be 0.)", "");
  if (props.length) out.push("**State you set:** " + props.map(cell).join(" · "), "");
  if (calls.length) out.push("**Calls:** " + calls.map((m) => "`" + m.replace(/\s*\{.*$/, "") + "`").join(" · "), "");

  out.push("", "## Event payloads", "",
    "*What a handler's argument carries.*", "",
    "| type | what it is | members |", "|---|---|---|");
  for (const n of PAYLOADS) {
    const i = iface(n);
    // an `extends` payload carries its base's members too — show them, or a
    // reader concludes a WheelEvent has no x/y
    const inherited = i?.extends ? (iface(i.extends)?.members ?? []) : [];
    const all = [...inherited, ...(i?.members ?? [])];
    const shape = all.length ? all.map(cell).join(" · ") : "—";
    out.push(`| \`${n}\` | ${VOCAB_NOTE[n] ?? ""} | ${shape} |`);
  }

  const valueIfaces = t.interfaces.filter((i) => !PAYLOADS.includes(i.name) && i.name !== "DrawContext");
  out.push("", "## Value types", "", "| type | what it is | shape |", "|---|---|---|");
  for (const a of t.aliases) out.push(`| \`${a.name}\` |${note(a.name).replace(/^ — /, " ")} | ${cell(a.type)} |`);
  for (const i of valueIfaces) out.push(`| \`${i.name}\` |${note(i.name).replace(/^ — /, " ")} | ${i.members.map(cell).join(" · ")} |`);

  out.push("", "## Global functions", "", "| call | what it does |", "|---|---|");
  for (const f of t.functions) out.push(`| ${cell(f.signature)} | ${VOCAB_NOTE[f.name] ?? ""} |`);

  for (const ns of t.namespaces ?? []) {
    if (ns.name === "console") continue;                        // the platform's own, not ours
    out.push("", `## \`${ns.name}\``, "", VOCAB_NOTE[ns.name] ?? "", "",
      "| call | |", "|---|---|",
      ...ns.members.map((m) => `| ${cell(ns.name + "." + m)} | ${VOCAB_NOTE[ns.name + "." + m.replace(/[(:].*$/, "")] ?? ""} |`));
  }
  return out.join("\n");
};

// ── the TYPE PAGES — one reference page per named vocabulary ─────────────────
//
// A type printed in a signature (`easing: Easing`, `onKeyDown(e: KeyEvent)`) was
// a name and nothing else: no page to open, no tokens to read, no way to tell
// where the vocabulary is used. These build one page per ENUM (the fixed token
// sets, spine.enums) and per SHARED TYPE (the aliases and interfaces the scaffold
// PRELUDE declares into every check block, spine.types.shared) — the same shape
// the language forms have, so the docs app renders them with the form page's
// machinery and `declare-help` points at the same location.
//
// Functions and namespaces are deliberately NOT pages: a function is a call, not
// a type, and the Types-and-functions page plus `declare-help <name>` already
// answer for them.
//
// The rail's order, chosen rather than inherited — the same discipline
// CLASS_GROUPS (extract.mjs) applies to the classes. The gate below files every
// type exactly once, so a new enum or a new PRELUDE declaration fails the
// assembly until it is placed.
const TYPE_GROUPS = [
  ["Enums", ["AccessibilityCurrent", "AccessibilityLive", "AccessibilityRole", "AccessibilitySort", "LayoutAxis", "Backface", "BlendMode", "ClaimAxis", "RequestCredentials", "RequestFailure", "CrossAlign", "TextDirection", "SafeAreaMode",
             "FitAlign", "Focusable", "FocusScope", "FontLate", "FontWeight", "Justify", "Easing", "NumeralStyle", "NumeralWidth",
             "OutsidePress", "AnimatorOrder", "InputPurpose", "ImageRendering", "ScrollAnchor", "ScrollBelow", "Scrolls", "StreamStatus", "ImageFit", "TextAlign", "TextTransform", "UnsupportedTags", "ClockTick"]],
  ["Values", ["Color", "ColorName", "Fill", "Gradient", "Length", "Radius", "Inset", "ResourcePath", "ClipPath", "Stroke", "BoxStroke",
              "Shadow", "VisualFilter", "Theme", "DataCursor", "TextMetrics", "IslandMessage", "IslandNavigation", "DelayHandle", "AccessibilitySettings"]],
  ["Text", ["TextStyle", "TextStyles", "TagStyles", "TagViews", "BlockGeometry", "RichTextLayout"]],
  ["Event payloads", ["PointerEvent", "PointerUpEvent", "DragEndEvent", "TouchEvent", "Touch", "WheelEvent", "PinchEvent",
                      "KeyEvent", "FocusGeometry", "TooltipEvent", "StreamMessage", "ChangeEvent", "ValueChange",
                      "FilesOverEvent", "FilesDropEvent", "ClipboardEvent"]],
  ["Files", ["File", "FilePickOptions"]],
  ["Drawing", ["DrawContext", "DrawGradient", "DrawImageSource"]],
  ["Inspection", ["TraceSettle", "TraceChange", "RuntimeReport", "RuntimeAlert"]],
  ["Host", ["Headers", "AbortSignal", "AbortController", "RequestInit", "Response", "Blob", "FormData",
            "URLSearchParams", "URL"]],
];

/** The enum prose: `tools/internal/doc/prose/enums.md`, one `## <Name>` section
 *  each — the same keyed-Markdown channel the class prose files use. An enum has
 *  no declaration site to carry a doc comment (a token set is an `enumType(…)`
 *  call in a schema), so this file is its home; a SHARED type's prose stays in
 *  the PRELUDE beside the declaration, where `Color`'s sentence already lives. */
function enumProse() {
  const text = readFileSync(join(ROOT, "tools/internal/doc/prose/enums.md"), "utf8");
  const parts = text.split(/^## +(.+)$/m);
  const out = {};
  for (let i = 1; i < parts.length; i += 2) out[parts[i].trim()] = (parts[i + 1] ?? "").trim();
  return out;
}

/** Group an enum's tokens by their STEM when the set is built from directional
 *  suffixes (`quadIn`/`quadOut`/`quadBoth`) — derived, never hand-listed, so a
 *  new family groups itself. A set with no repeated stem stays one flat run. */
function tokenGroups(tokens) {
  const stem = (t) => t.replace(/(In|Out|Both)$/, "");
  const stems = tokens.map(stem);
  const flat = [{ name: "", tokens: tokens.map((t) => ({ name: t })) }];
  if (new Set(stems).size === tokens.length) return flat;
  const groups = [], loose = [];
  for (const t of tokens) {
    const s = stem(t);
    if (stems.filter((x) => x === s).length < 2) { loose.push({ name: t }); continue; }
    let g = groups.find((x) => x.name === s);
    if (!g) groups.push((g = { name: s, tokens: [] }));
    g.tokens.push({ name: t });
  }
  return [...(loose.length ? [{ name: "", tokens: loose }] : []), ...groups];
}

/** Where a type is USED, read off the doc tree and the PRELUDE rather than
 *  hand-listed: every documented attribute whose type IS this one (by name, or —
 *  for an enum the renderer prints as its token union — by that union), every
 *  event or method whose signature names it, every other type whose definition
 *  names it, and every shared function that takes or returns it. A member row
 *  links to its class page, which is where a member's own entry lives; a type row
 *  to that type's page; a function has no page of its own, so it carries no link. */
function typeUses(name, tokens, ref, shared, siblings) {
  const union = tokens ? tokens.join(" | ") : null;
  const named = new RegExp(`(^|[^A-Za-z0-9_$])${name}([^A-Za-z0-9_$]|$)`);
  const rows = [];
  for (const [other, def] of siblings) {
    if (other !== name && named.test(def)) rows.push({ label: other, cls: other, member: "", kind: "type", detail: "", loc: "type/" + other });
  }
  for (const f of shared.functions ?? []) {
    if (named.test(f.signature)) rows.push({ label: f.name, cls: f.name, member: "", kind: "function", detail: f.signature, loc: "" });
  }
  for (const n of Object.values(ref)) {
    if (n.api === false || n.internal === true) continue;
    const cls = n.parent;
    if (!cls || ref[cls] === undefined || ref[cls].api === false) continue;
    let detail = null;
    if (n.kind === "attribute") {
      const t = "" + (n.type ?? "");
      if (t === name || (union !== null && (t === union || t === union + " | number"))) detail = n.default != null ? "= " + n.default : "";
    } else if (n.kind === "event" || n.kind === "method") {
      const sig = "" + (n.signature ?? "");
      if (named.test(sig)) detail = sig;
    }
    if (detail === null) continue;
    rows.push({ label: cls + "." + n.name, cls, member: n.name, kind: n.kind, detail, loc: "reference/" + cls });
  }
  const rank = { attribute: 0, event: 1, method: 2, type: 3, function: 4 };
  return rows.sort((a, b) => (rank[a.kind] - rank[b.kind]) || a.label.localeCompare(b.label));
}

function buildTypes(spine, docsModel) {
  const ref = docsModel.reference;
  const prose = enumProse();
  const shared = spine.types.shared;
  const sentence = (s) => {
    if (!s) return "";
    const head = s[0].toUpperCase() + s.slice(1);
    return /[.!?)]$/.test(head) ? head : head + ".";
  };
  const raw = new Map();
  for (const [n, toks] of Object.entries(spine.enums)) raw.set(n, { name: n, kind: "enum", tokens: [...toks], doc: prose[n] ?? "" });
  for (const a of shared.aliases) raw.set(a.name, { name: a.name, kind: "alias", type: a.type, doc: a.doc ?? "" });
  for (const i of shared.interfaces) raw.set(i.name, { name: i.name, kind: "interface", members: i.members, extends: i.extends, doc: i.doc ?? "" });

  // the filing gate — every type in exactly one group, every group naming only
  // real types (the CLASS_GROUPS discipline, one tier down)
  const filed = new Map();
  const problems = [];
  for (const [g, names] of TYPE_GROUPS) for (const n of names) {
    if (filed.has(n)) problems.push(`type ${n} is filed twice (${filed.get(n)}, ${g})`);
    filed.set(n, g);
    if (!raw.has(n)) problems.push(`group '${g}' files ${n}, which is no enum or shared type`);
  }
  for (const n of raw.keys()) if (!filed.has(n)) problems.push(`type ${n} is in no group — file it in TYPE_GROUPS (assemble.mjs)`);
  if (problems.length) throw new Error("assemble: TYPE GROUPS\n  " + problems.join("\n  "));

  // every type's DEFINITION text, so a type can say which other types name it
  const siblings = [...raw.values()].map((t) => [t.name,
    t.kind === "alias" ? t.type : t.kind === "interface" ? (t.extends ?? "") + " " + t.members.join("; ") : ""]);

  const pages = {}, order = [], groups = [];
  for (const [gname, names] of TYPE_GROUPS) {
    const rows = [];
    for (const n of names) {
      const t = raw.get(n);
      // a host global carries no PRELUDE doc by policy (surfaces.mjs
      // "vocabulary": the host's surface is documented as a policy, never name
      // by name) — its one-line vocabulary note is what the page says instead
      const doc = (t.doc && t.doc.trim()) || sentence(VOCAB_NOTE[n] ?? "");
      const syntax = t.kind === "alias" ? `type ${n} = ${t.type}`
        : t.kind === "interface" ? [`interface ${n}${t.extends ? " extends " + t.extends : ""} {`,
            ...t.members.map((m) => "    " + m), "}"].join("\n")
        : "";
      const uses = typeUses(n, t.tokens ?? null, ref, shared, siblings);
      const page = {
        slug: n, name: n, kind: t.kind, group: gname, doc,
        gist: doc.split(/(?<=\.)\s/)[0].replace(/\n/g, " "),
        syntax, syntaxText: syntax,
        extends: t.extends ?? null,
        tokenGroups: t.tokens ? tokenGroups(t.tokens) : [],
        nTokens: t.tokens ? t.tokens.length : 0,
        members: (t.members ?? []).map((m) => ({ line: m })),
        usedBy: uses, nUsed: uses.length,
      };
      pages[n] = page; order.push(n);
      rows.push({ slug: n, name: n, kind: t.kind, gist: page.gist });
    }
    groups.push({ name: gname, types: rows });
  }

  // The LINK INDEX the reference's signatures resolve against: a printed name →
  // the location that documents it. Types first, then every documented class, so
  // `fontFamily: Font` reaches the Font page and `layout: Layout` the Layout one.
  // `unions` is the second door: the renderer prints a named enum as its TOKEN
  // LIST (`left | center | right`), which is the spelling a reader sees, so the
  // whole run is matched as written rather than changing what the page prints.
  const index = { link: {}, unions: {} };
  for (const n of order) index.link[n] = "type/" + n;
  for (const c of docsModel.tree ?? []) if (!(c.name in index.link)) index.link[c.name] = "reference/" + c.name;
  for (const [n, toks] of Object.entries(spine.enums)) {
    index.unions[toks.join(" | ")] = "type/" + n;
    index.unions[toks.join(" | ") + " | number"] = "type/" + n;   // a numeric enum (FontWeight, ClockTick)
  }

  return { groups, pages, order, index };
}

const themeTokensDoc = (spine) => {
  const t = spine.themeTokens;
  const row = (r) => `| \`${r.name}\` | ${r.read.slice(0, 6).join(", ")}${r.read.length > 6 ? ", …" : ""} |`;
  return ["# Theme tokens", "",
    "*The vocabulary the standard library reads off the `theme` provided value. Measured from",
    "the library sources, so it cannot drift from what the classes actually consult.*", "",
    "A `theme` is a plain record, a **provided value**: set it high in the tree and every",
    "descendant reads it with `provided(\"theme\")` until one overrides it. Start from a preset and",
    "spread to change a token — **an empty record is not a theme**, because the library reads",
    "specific names:", "",
    "```declare-fragment",
    "theme = { app.systemDark ? SanFranciscoDark : SanFrancisco },     // on the App",
    "theme = { { ...provided(\"theme\"), accent: 0xCC3333 } }       // override one token below",
    "```", "",
    `Presets, each with a light record and a \`…Dark\` companion: ${spine.themeTokens.presets.map((p) => `[\`${p}\`](declare-docs:${p})`).join(" · ")}.`, "",
    "## Required — the contract", "",
    `**${t.required.length} tokens are read bare**, with no fallback. A record missing one of these`,
    "breaks the classes that read it, which is why a theme is built from a preset rather than",
    "from scratch.", "",
    "| token | read by |", "|---|---|", ...t.required.map(row), "",
    "## Optional — the tuning surface", "",
    `**${t.optional.length} tokens have a default.** Every provided theme is laid over the library's`,
    "defaults record (`ThemeDefaults`), so a theme states only what it changes; a token whose",
    "default is another token (`trackFill` is `control` unless stated) is read with `??`.",
    "These are what a city preset reaches for to change platform character — button geometry,",
    "menu material, focus-ring behaviour, dialog arrangement.", "",
    "| token | default | read by |", "|---|---|---|", ...t.optional.map((r) => `| \`${r.name}\` | ${r.default !== undefined ? "`" + r.default + "`" : "—"} | ${r.read.slice(0, 6).join(", ")}${r.read.length > 6 ? ", …" : ""} |`), "",
  ].join("\n");
};

// ── the DOCS TREE (apps/desktop/docs-tree.json): the documentation as folders, for the
// desktop's Files window and nothing else, so it is a file of its own beside that app. Every
// leaf is a DOCUMENT, named by where it opens: a place in the docs app (`loc`), an authored
// .md (`path`), or — for the few with neither — its text here (`doc`). A page the docs app
// shows is never written out in it: they were once, with all each class inherits, 10 MB that
// both apps loaded and neither showed.
function buildBrowse(dm, spine, types) {
  const ref = dm.reference;
  const cat = (name, children, subtitle = "") => ({ name, subtitle, kind: "category", children });
  // `loc` — where the docs app shows a leaf (its location: guide/<chapter>,
  // reference/<Name>, language/<form>), so a browser of this tree can open the
  // leaf there; a leaf without one is a document the docs app does not show
  const elementLeaf = (id) => ({ name: ref[id].name, subtitle: ref[id].extends ? "extends " + ref[id].extends : "", kind: "element",
    label: ref[id].origin === "library" ? "Class" : ref[id].origin === "page" ? "Page API" : "Built-in element", loc: "reference/" + id,
    preview: preview(ref[id].doc || "") });
  const hydrated = (name, md) => ({ name, subtitle: "", kind: "reference", label: "Reference", doc: md, preview: preview(md) });
  const tenetLeaf = (t) => ({ name: t.name ?? t.title, subtitle: "", kind: "tenet", label: "Tenet", doc: segMd(t.segs), preview: preview(segText(t.segs)) });
  return [
    cat("Language", [
      fileLeaf("The language", "docs/declare.md", "Markdown file", "declare.md — the whole language"),
      cat("Tenets", (dm.tenets ?? []).map(tenetLeaf)),
      fileLeaf("FAQ", "apps/homepage/declare-faq.md"),
      fileLeaf("Getting started", "apps/homepage/getstarted.md"),
    ]),
    cat("Guide", (dm.guideParts ?? []).map((p) => cat(p.part,
      p.chapters.map((ch) => ({ ...fileLeaf(ch.num + ". " + (ch.short || ch.title), "docs/guide/" + ch.id + ".md", "Guide chapter"), loc: "guide/" + ch.id }))))),
    // the reference mirrors the docs app's rail: the language forms first, then
    // the classes by topic (extract's CLASS_GROUPS — the one place the order lives)
    cat("Reference", [
      cat("Language forms", ((dm.forms?.order) ?? []).map((slug) => {
        const f = dm.forms.pages[slug];
        const md = "# " + f.name + "\n\n```declare-fragment\n" + f.syntax.join("\n") + "\n```\n\n" + f.lead;
        return { name: f.name, subtitle: f.group, kind: "form", label: "Language form", slug, loc: "language/" + slug, preview: preview(md) };
      }), "every form the grammar accepts — docs: language/<form>"),
      ...(dm.classGroups ?? []).map((g) => cat(g.name, g.classes.map((c) => elementLeaf(c.name)))),
    ]),
    cat("Vocabulary", [
      hydrated("Types and functions", sharedTypesDoc(spine)),
      hydrated("Theme tokens", themeTokensDoc(spine)),
      hydrated("Enums", enumsDoc(spine, types)),
      hydrated("Named colors", colorsDoc(spine)),
      hydrated("Flags", flagsDoc(spine)),
      hydrated("Diagnostics", diagnosticsDoc(spine)),
      hydrated("Requests", requestsDoc(spine)),
    ]),
    cat("Operational", listDocs("docs/operational")),
  ];
}

// ── projection 1: the comprehensive JSON ─────────────────────────────────────

// ── the DOCS APP's files (apps/docs/): what its rail lists, and a file per page ──
// The model above is for tools, which read it from disk. The app reads these: the index
// when it opens, and a class, a form or a type when its page is shown, as a guide chapter
// is (extract.mjs writes those). `inherited.json` holds, once per class, the names a page
// lists for each of its ancestors, so no page repeats them.
//
// The index gives each class the address of its page, because a class and a function can
// differ by case alone (RuntimeMetrics, runtimeMetrics), which is one file on a Mac.
function docsPages(dm, types) {
  const forms = dm.forms ?? { groups: [], pages: {}, order: [] };
  const line = (x) => JSON.stringify(x) + "\n";
  const files = new Map();
  const add = (path, x) => {
    if ([...files.keys()].some((p) => p.toLowerCase() === path.toLowerCase())) throw new Error(`assemble: two docs pages would be written to ${path}`);
    files.set(path, line(x));
  };
  const byName = new Map(dm.tree.map((c) => [c.name, c]));
  const pageOf = (c) => `pages/${c.origin === "page" ? "page-api" : "reference"}/${c.name}.json`;
  for (const c of dm.tree) add(pageOf(c), c);
  for (const [slug, f] of Object.entries(forms.pages)) add(`pages/language/${slug}.json`, f);
  for (const [name, t] of Object.entries(types.pages)) add(`pages/type/${name}.json`, t);
  // a class's opening paragraph as plain text: the one line under an ancestor's name
  const lead = (md) => md.split("\n\n")[0].replace(/\n/g, " ").replace(/\*\*/g, "").replace(/`/g, "").replace(/\*/g, "").replace(/\s*\(docs\/system-design[^)]*\)/g, "").trim();
  const ancestors = [...new Set(dm.tree.flatMap((c) => (c.chain ?? []).slice(1)))].sort().filter((n) => byName.has(n));
  add("pages/inherited.json", Object.fromEntries(ancestors.map((n) => {
    const c = byName.get(n), reads = c.reads ?? { theme: [], provided: [] };
    return [n, { name: n, lead: lead(c.doc ?? ""), reads, n: reads.theme.length + reads.provided.length,
      attributes: c.attributes.map((a) => ({ name: a.name, label: a.name + ": " + a.type })),
      methods: c.methods.map((m) => ({ name: m.name, label: m.signature })),
      events: c.events.map((e) => ({ name: e.name, label: e.signature })) }];
  })));
  add("docs-index.json", {
    guide: dm.guide.map(({ id, num, title, short }) => ({ id, num, title, short })), guideParts: dm.guideParts,
    forms: { groups: forms.groups, docSegs: forms.docSegs }, types: { groups: types.groups, index: types.index },
    classGroups: (dm.classGroups ?? []).map((g) => ({ ...g, classes: g.classes.map((c) => ({ ...c, page: pageOf(byName.get(c.name)) })) })),
  });
  return [...files].map(([path, next]) => ({ name: path, isFile: true, pages: true, path: "apps/docs/" + path, next }));
}

function comprehensiveModel(spine) {   // → [the model, the desktop's docs tree, the docs app's files]
  const docsModel = docTree();
  const types = buildTypes(spine, docsModel);
  // the reference by name: each entry once, its prose whole. How the docs app lays that prose out
  // (`docSegs`: runs of text and live examples) is in the page files.
  const abstract = new Set(docsModel.tree.filter((c) => c.abstract === true).map((c) => c.id));
  const reference = Object.fromEntries(Object.entries(docsModel.reference).map(([id, { docSegs: _, ...e }]) => [id, abstract.has(id) ? { ...e, abstract: true } : e]));
  return [JSON.stringify({
    meta: {
      // The id comes from bundles/version.json, which stamp-version has already
      // written by the time this runs (assemble is last in the derive graph,
      // ordered by this very dependency). It used to come from extract, which
      // read it before stamp-version wrote it — a cycle whose symptom was the
      // committed model trailing every build by exactly one id.
      version: 1, buildId: (() => {
        try { return JSON.parse(readFileSync(join(ROOT, "bundles/version.json"), "utf8")).build ?? "dev"; }
        catch { return docsModel.meta?.buildId ?? "dev"; }
      })(),
      note: "The documentation model for tools, read from disk: declare-help, the link check, the eval harness, and any agent. It holds the reference by name (a class lists its members as ids to look up there), the spine, the types, the tenets and the guide's list. The docs app and the desktop read files of their own, written in the same pass: apps/docs/docs-index.json and pages/, which also hold the language forms, and apps/desktop/docs-tree.json.",
      pipeline: {
        assembledFrom: ["runtime schemas (live code)", "compiler/dist/scaffold LANGUAGE_API", "compiler/dist/flags FLAG_SPECS", "compiler/dist/reqtypes REQ", "runtime diagnostics catalog (source-scanned codes)", "library/autoincludes.json", "tools/ops.mjs (the operations registry)", ".derive/docs-extract.json (extract.mjs)"],
        chain: "tsc → build-compiler → build-boot → extract → ASSEMBLE → prewarm → bake",
        projections: ["docs/declare-model.json (this file — for programs)", "marker-injected blocks <!-- generated:NAME --> in docs/operational/flags.md + getting-started.md (for humans)", ".claude/skills/declare/SKILL.md (a gated byte-copy of the authored skill/SKILL.md for Claude Code auto-discovery)"],
        gates: ["docs.test: assemble --check (staleness)", "docs.test: links --check", "ops.test: executes spine.commands entries marked test:true"],
      },
    },
    spine,
    reference,
    guide: stampTeaches(docsModel.guide, spine),
    guideParts: docsModel.guideParts,
    tenets: docsModel.tenets,
    types,
  }, null, 1) + "\n", JSON.stringify({ tree: buildBrowse(docsModel, spine, types) }, null, 1) + "\n", docsPages(docsModel, types)];
}

// ── projections 2+3: marker-injected blocks ──────────────────────────────────

function injectStr(content, name, block) {
  const begin = `<!-- generated:${name} -->`, end = `<!-- /generated:${name} -->`;
  const i = content.indexOf(begin), j = content.indexOf(end);
  if (i < 0 || j < 0) throw new Error(`markers ${begin} … ${end} not found`);
  return content.slice(0, i + begin.length) + "\n" + block.trim() + "\n" + content.slice(j);
}

function inject(file, name, block) {
  const p = join(ROOT, file);
  const s = readFileSync(p, "utf8");
  const begin = `<!-- generated:${name} -->`, end = `<!-- /generated:${name} -->`;
  const i = s.indexOf(begin), j = s.indexOf(end);
  if (i < 0 || j < 0) throw new Error(`${file}: markers ${begin} … ${end} not found`);
  const next = s.slice(0, i + begin.length) + "\n" + block.trim() + "\n" + s.slice(j);
  return { p, current: s, next };
}

function flagsTable(spine) {
  const rows = spine.flags.map((f) => {
    const values = flagWords(f).map((w) => `\`${w}\``).join(", ");
    return `| **${f.name}** | ${f.description} | ${values} | \`${f.default}\` |`;
  });
  return ["| modifier | what it does | values | default |", "|---|---|---|---|", ...rows].join("\n");
}

function setupBlock(spine) {
  return spine.commands.setup.steps
    .map((s) => (s.cmd ? "```bash\n" + s.cmd + "\n```\n" + s.description : s.description))
    .join("\n\n");
}

// ── main ─────────────────────────────────────────────────────────────────────

const spine = buildSpine();
// SKILL.md is now fully AUTHORED (no generated block) — assemble no longer
// writes it, only READS it to project the Claude Code discovery copy below.
const skillSource = readFileSync(join(ROOT, "skill/SKILL.md"), "utf8");
const [model, docsTree, pages] = comprehensiveModel(spine);
const targets = [
  { name: "declare-model", isFile: true, path: "docs/declare-model.json", next: model },
  { name: "docs-tree", isFile: true, path: "apps/desktop/docs-tree.json", next: docsTree },
  ...pages,
  inject("docs/operational/flags.md", "flags-table", flagsTable(spine)),
  inject("docs/operational/getting-started.md", "setup-commands", setupBlock(spine)),
  inject("README.md", "setup-commands", setupBlock(spine)),
  // the Claude Code discovery copy — a BYTE-COPY of the authored skill/SKILL.md
  // (a symlink would silently break on Windows checkouts and zip downloads;
  // a gated generated copy cannot drift — divergence fails docs.test)
  { name: "skill-discovery-copy", isFile: true, path: ".claude/skills/declare/SKILL.md", next: skillSource },
  // the homepage's FAQ view: same authored-page discipline as Get Started —
  // the setup trio is a GENERATED block (the ops registry, compact form). The
  // DataSource reads the authored file ITSELF (format = "text"); the markers
  // are HTML comments, which Markdown drops — no JSON wrap beside it.
  (() => {
    const bare = "```\n" + spine.commands.setup.steps.filter((x) => x.cmd).map((x) => x.cmd).join("\n") + "\n```";
    const p = join(ROOT, "apps/homepage/declare-faq.md");
    const next = injectStr(readFileSync(p, "utf8"), "setup-commands-bare", bare);
    return { name: "faq-md", isFile: true, path: "apps/homepage/declare-faq.md", next };
  })(),
  // the homepage's Get Started view: an AUTHORED page (apps/homepage/
  // getstarted.md — the voice is the homepage's) whose commands are a
  // GENERATED block. The DataSource reads this file directly
  // (format = "text"); the in-app Language view reads docs/declare.md itself
  // the same way — the JSON-wrap projections retired with the text format.
  (() => {
    const p = join(ROOT, "apps/homepage/getstarted.md");
    let next = readFileSync(p, "utf8");
    next = injectStr(next, "setup-commands", setupBlock(spine));
    return { name: "getstarted-md", isFile: true, path: "apps/homepage/getstarted.md", next };
  })(),
];

let stale = 0;
// a page whose entry is gone goes with it
const PAGES = join(ROOT, "apps/docs/pages"), wanted = new Set(pages.map((t) => join(ROOT, t.path)));
for (const f of existsSync(PAGES) ? readdirSync(PAGES, { recursive: true }) : []) {
  const path = join(PAGES, f);
  if (!f.endsWith(".json") || wanted.has(path)) continue;
  if (CHECK) { console.log(`  STALE ${path.replace(ROOT + "/", "")} — its entry is gone`); stale++; } else unlinkSync(path);
}
let wrotePages = 0;
for (const t of targets) {
  if (PAGES_ONLY && !t.pages) continue;
  const path = t.isFile ? join(ROOT, t.path) : t.p;
  const current = t.isFile ? (() => { try { return readFileSync(path, "utf8"); } catch { return null; } })() : t.current;
  if (current === t.next) continue;
  if (CHECK) { console.log(`  STALE ${t.isFile ? t.path : t.p.replace(ROOT + "/", "")} — run \`node tools/internal/doc/assemble.mjs\``); stale++; }
  else if (t.pages) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, t.next); wrotePages++; }
  else { writeFileSync(path, t.next); console.log(`assemble: wrote ${t.isFile ? t.path : t.p.replace(ROOT + "/", "")}`); }
}
if (CHECK && stale === 0) console.log("assemble: all projections fresh");
if (CHECK && stale > 0) process.exit(1);
if (wrotePages > 0) console.log(`assemble: wrote ${wrotePages} of the docs app's ${pages.length} files`);
if (!CHECK) console.log("assemble: done");
