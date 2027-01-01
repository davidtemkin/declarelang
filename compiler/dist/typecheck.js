// typecheck — the tsc-over-{ }-bodies phase (APPROACH §5). The scaffold
// (scaffold.ts) turns the class schemas into an ambient TypeScript surface;
// this module appends a CHECK-BLOCK per resolved `{ }` body and runs stock tsc
// over the whole, then maps each TS diagnostic back to a `.declare` LINE through
// the diagnostics mechanism (diagnostics.ts, code DECLARE6001). HOST-AGNOSTIC: it
// imports `typescript` statically (the bundle already carries it for
// free-idents) and reads the `lib.*.d.ts` texts through ONE injected provider
// (provideLib below — Node registers a disk reader, the browser bundle embeds
// the es2022 closure), so the SAME checker runs on the compile front-end, in
// the browser, and in the compile worker — never in the zero-dependency runtime.
//
// The check-block SHAPE (scaffold.ts documents it): a resolved body has had its
// bare names rewritten to `this.slot` / `parent.…` / `classroot.…` (compile.ts),
// so each scope noun is typed as the function's `this` and two params:
//
//     const _cN: <SlotTsType> = (function (this: <Self>, parent: <Parent>, classroot: <Root>, <params: any…>) {
//       return ( <resolved expression body> );
//     }).call(inst, inst, inst, …);
//
//   • `this: <Self>` — the element the body is written on, typed by its
//     INSTANCE type: a synthesized anonymous subclass (`_E<n> extends <tag>`)
//     carrying the element's inline declarations, named children, and methods
//     (language §5 — an element with decls IS a one-off subclass; withDecls is
//     the checker's same currency), else the tag class. So `this.openHeightX`
//     is a TS2339 and `app.cardW` (a root-declared member) resolves.
//   • `: <SlotTsType>` — the slot's declared type: a boolean flowing into a
//     Length slot is a TS2322 across the [ ]/{ } seam (the whole point). A
//     declaration-default binding checks against ITS declared type.
//   • `parent` / `classroot` — the enclosing element and the body root, typed
//     by their instance types (deeper `parent.parent` rides View). A CLASS
//     body's root-level `parent` is `View` (an instance mounts under some
//     view, statically unknowable); the main root's parent is truly `null`.
//     A method (statement) body drops the `return (…)` and slot type and
//     declares its own params (typed `any` — a param LIST carries no
//     annotations by language rule; body-interior type syntax is fine, the
//     checker consumes it and strip-types.ts removes it before emission).
//   • `.call(inst, …)` — RELIES on strictBindCallApply (tsconfig `strict`) to
//     type the return against the slot and check the scope nouns.
//
// LINE MAPPING. Scope resolution only splices identifiers INLINE — it never
// adds or removes a newline — so a resolved body has the same line structure as
// the source. Each check-block reproduces the body's lines verbatim, so a TS
// diagnostic's line within a block maps to (block's original start line + the
// offset within the block). v1 reports at LINE granularity (what APPROACH asks).
//
// SCOPE: every `{ }` body (attribute expressions, declaration-default
// bindings, method statements) is checked. Datapath islands (`:path`) are no
// longer a skip class: compile-time resolution (compile.ts resolveBody,
// data-paths.md §5) lowers each to `this.$data([…])` BEFORE this phase runs,
// so a datapath body reaches tsc as plain TypeScript. schema-check.ts checks each
// path against the declared schemas, and its type (pathReadTypes) reaches the body
// through `this` in the block's header: the body's text is never edited. The island guard below remains for a source that somehow
// still carries one — skipped, never misparsed.
import ts from "typescript";
import {} from "../../runtime/dist/parser.js";
import { resolveShapes } from "../../runtime/dist/shape-resolve.js";
import { pathReadTypes } from "./schema-check.js";
let PATH_TYPES = new Map();
import { programSchemas, resolveWrittenType } from "../../runtime/dist/program-schema.js";
import { autoIncludableNames } from "../../runtime/dist/include.js";
import { generateScaffold, PRELUDE_NAMES, LANGUAGE_STATICS, memberSig, tsType, signatureTsType, shapeObjectText } from "./scaffold.js";
/** What one of Declare's names is, for the message that refuses a program's
 *  declaration under it: a service, a theme preset, a builder's type, or a type. */
function declareKindOf(name) {
    if (RUNTIME_SERVICE_NAMES.has(name))
        return `Declare's ${name} service`;
    const reached = TYPE_VALUES[name];
    if (reached !== undefined)
        return `Declare's ${name} type, ${reached}`;
    return "one of Declare's own types";
}
/** The types a body also reaches as a value, and how. */
const TYPE_VALUES = {
    Stroke: "which builds one (Stroke(width, color))", Shadow: "which builds one (Shadow(dx, dy, blur, color))",
    Gradient: "whose builders are Gradient.linear and its kin", VisualFilter: "whose builders are VisualFilter.blur and its kin",
    Easing: "whose builders are Easing.steps and its kin", Color: "whose operations are Color.withAlpha, Color.mix and the rest",
};
/** The services a body asks, by name (Focus, Keyboard): in use at run time. */
const RUNTIME_SERVICE_NAMES = new Set(["Focus", "Keyboard", ...Object.keys(LANGUAGE_STATICS)]);
import { SCHEMAS, attrType, descendsFrom, BUILTIN_PROVIDED } from "../../runtime/dist/schema.js";
import { declaredType, isAuthoredUnion, hexColor, DECLARED_TYPE_NAMES } from "../../runtime/dist/value.js";
import { CSS_COLORS } from "../../runtime/dist/css-colors.js";
import { fillDatapaths } from "../../runtime/dist/datapath.js";
/** TS primitives a Declare type name can resolve to — where "declare it" is
 *  not a fix (there is no slot to add to a `number`). */
const PRIMITIVE_TYPES = new Set(["number", "string", "boolean", "any[]", "Length", "Color"]);
import { Diag, extensionsOf, isInternalName, nearestName } from "../../runtime/dist/diagnostics.js";
import { memberHint, renamedClassMember } from "../../runtime/dist/teach.js";
import { DeclareError, insetOrRadiusShape, strokeShapeMessage } from "../../runtime/dist/errors.js";
/** Typecheck every `{ }` body of a program whose bodies are scope-resolved
 *  (bare names already paths). `text` is the source its positions index into —
 *  the lines a diagnostic is reported on. Returns coded DECLARE6001 diagnostics
 *  (empty when clean). Never throws on TS internals: a body that cannot be
 *  framed is skipped, not failed. */
/** The program being checked — read by the did-you-mean below, which looks
 *  inside a class's named children for the name that was missed. */
let CHECKING = null;
/** Where, inside class `cls`, a named child holds `name` — as a child or a
 *  declared member — as a path from the class (`mailBox.mail`), or null. A
 *  name missed on a class is most often a child's: `this.mail` written for
 *  `this.mailBox.mail` (Venue run 6). Two levels down, nearest first. */
/** A member a class's chain once had under another name, answered for that
 *  class only: `input` where the class hands its changes back through
 *  `commit(v)` (an ordinary name anywhere else), `show` and its kin on an
 *  overlay or a window, which open, and the renamed members teach.ts keeps (RENAMED_CLASS_MEMBERS —
 *  `selected` on a Table, `filter` on a view), each on its own class's chain. */
/** Whether a built-in enum type, by its name, has a `none` token. */
const NONE_ENUMS = new Map();
function enumHasNone(name) {
    const known = NONE_ENUMS.get(name);
    if (known !== undefined)
        return known;
    let has = false;
    for (const sc of Object.values(SCHEMAS)) {
        for (const a of Object.values(sc.attrs)) {
            const t = a;
            if (t.kind === "enum" && t.name === name && (t.tokens ?? []).includes("none"))
                has = true;
        }
    }
    NONE_ENUMS.set(name, has);
    return has;
}
function renamedMember(name, type) {
    const chain = [];
    const names = [];
    const seen = new Set();
    let t = type.replace(/^this /, "");
    for (; !seen.has(t);) {
        seen.add(t);
        names.push(t);
        const c = CHECKING?.classes.find((k) => k.name === t);
        if (c === undefined)
            break;
        chain.push(c);
        t = c.base;
    }
    // past the program's own classes, the runtime's (a class written without
    // `extends` is a View)
    for (let s = SCHEMAS[names[names.length - 1]]?.base ?? null; s !== null; s = s.base)
        names.push(s.name);
    const renamed = renamedClassMember(names, name);
    if (renamed !== "")
        return renamed;
    if (chain.some((c) => c.name === "Floating" || c.name === "Window")) {
        if (/^(show|showFor|showAt|showOver|hide)$/.test(name))
            return "it opens with open(), openFor(v) for a view or openAt(v, e) at the pointer, and closes with close()";
        if (name === "shown" || name === "isOpen")
            return "whether it is open is its 'visible'";
    }
    return "";
}
/** Type names an earlier Declare used, each answered with the name it has now. */
function childPath(cls, name, own) {
    // the App is no class: its tree is the program's root; an element's own
    // instance type (a named child read through its path) is that element
    const body = own ?? CHECKING?.classes.find((k) => k.name === cls)?.body ?? (cls === "this App" || cls === "App" ? CHECKING?.root : undefined);
    if (body === undefined)
        return null;
    // a step through an unnamed view has no name to reach it by: it is shown as
    // the view's class in angle brackets, and the message says to name it
    const step = (e) => e.name ?? `<${e.tag}>`;
    // a child with `exists` stands behind the State it is lowered to
    const kids = (e) => e.children.map((k) => (k.existsOf === true && k.children.length === 1 ? k.children[0] : k));
    let level = kids(body).map((e) => ({ el: e, path: step(e) }));
    for (let depth = 0; depth < 3 && level.length > 0; depth++) {
        for (const { el, path } of level) {
            if (kids(el).some((k) => k.name === name) || el.decls.some((d) => d.name === name))
                return `${path}.${name}`;
        }
        level = level.flatMap(({ el, path }) => kids(el).map((e) => ({ el: e, path: `${path}.${step(e)}` })));
    }
    return null;
}
/** The hint for a member held by a child: its path, and — where the path passes
 *  through a view with no name — that the view needs one to be reached. */
function heldHint(held) {
    const unnamed = held.split(".").filter((p) => p.startsWith("<")).length;
    return unnamed > 0
        ? `a child's is: '${held}', inside ${unnamed > 1 ? "views" : "a view"} with no name — name ${unnamed > 1 ? "them" : "it"} (box: View [ … ]) to read it through ${unnamed > 1 ? "those names" : "that name"}`
        : `a child's is: '${held}' (reached through the child that holds it)`;
}
export function typecheckBodies(text, program, mainStart = 0, prefix = "My") {
    CHECKING = program;
    const { schemas } = programSchemas(program.classes, new Set((program.shapes ?? []).map((s) => s.name)));
    WORD_TYPES = new Set();
    WORD_TOKENS = new Map();
    for (const sc of Object.values(schemas))
        for (const t of Object.values(sc.attrs))
            if (t.kind === "enum" && !isAuthoredUnion(t.name)) {
                WORD_TYPES.add(t.name);
                WORD_TOKENS.set(t.name, t.tokens);
            }
    const rprog = program;
    THEME_TOKENS = themeTokensOf(rprog);
    // Resolve the program's schemas (typed data): the named `schema =` forms
    // become resolved shape literals, which is what the Dataset `.value`
    // narrowing below projects from. Idempotent; errors were already reported by
    // check(); this run is for the projection.
    resolveShapes(rprog, (n) => Object.hasOwn(SCHEMAS, n));
    PATH_TYPES = pathReadTypes(rprog);
    const emitter = new CaseEmitter(schemas, rprog.shapes ?? []);
    // Pass 1 — synthesize each element's INSTANCE type (language §5: an element
    // with inline declarations is an anonymous one-off subclass — withDecls is
    // the checker's currency for the same fact). The root's instance type then
    // feeds the scaffold, so `app`/`this.$root` carries the root's declared
    // members program-wide.
    for (const cls of rprog.classes)
        emitter.classHasChildren.set(cls.name, cls.body.children.length > 0);
    for (const cls of rprog.classes)
        emitter.assignTypes(cls.body, true);
    const rootType = emitter.assignTypes(rprog.root, false);
    const globals = libGlobals();
    let scaffold = generateScaffold(schemas, program.classes, rootType, emitter.classExtras, emitter.signatureTypeNames, rprog.shapes ?? [], new Set(globals.keys()));
    // A program's `script { … }` blocks are ambient TypeScript for every body:
    // their declarations are real signatures, so appending the source to the
    // scaffold is what makes `dbl(app.v)` typecheck against the actual function
    // rather than resolving to `any` — and what makes a wrong argument an error
    // at the call site, in the body, where the author can act on it. An `import`
    // cannot ride along (one module statement flips the whole scaffold from a
    // script into a module and every ambient name dies) — each import is
    // replaced by `declare const <name>: any` per binding: the imported surface
    // types as `any` here, and the bundler makes it real.
    // Each unmarked block's place in the scaffold, so a name it uses that no host
    // promises can be reported at the block (portableNames below).
    const regions = [];
    // A script's `type`/`interface` is the program's own, and a class name is a
    // type too. One named like a library or built-in class is scoped to its
    // script — renamed there, so the class keeps its meaning in the library's
    // bodies and the script's signatures keep theirs. One named like a class this
    // program's own file declares is one name meaning two things: refused,
    // naming both. (`mainStart` is where the program's file begins in `text`.)
    const scoped = [];
    const ownClasses = new Set(program.classes.filter((c) => c.pos.offset >= mainStart).map((c) => c.name));
    {
        const byName = new Map(program.classes.map((c) => [c.name, c]));
        const isTheme = (n) => { const seen = new Set(); for (let c = byName.get(n); c !== undefined && !seen.has(c.name); c = c.base == null ? undefined : byName.get(c.base)) {
            if (c.name === "Theme")
                return true;
            seen.add(c.name);
        } return false; };
        LIBRARY_THEMES = new Set(["Theme", ...program.classes.filter((c) => !ownClasses.has(c.name) && isTheme(c.name)).map((c) => c.name)]);
    }
    const starts = lineStarts(text);
    for (const b of program.scripts) {
        const ambient = scopeScriptTypes(ambientScript(b.src), schemas, ownClasses, (name) => {
            const bodyOpen = b.span.end - b.src.length - 1;
            const at = Math.max(0, b.src.search(new RegExp(`\\b(type|interface)\\s+${name}\\b`)));
            scoped.push(Diag.typeError(`script { } declares the type '${name}', and this program declares class ${name} — a class name is also a type, so in a { } body the two would be one name; rename one of them`, offsetPos(bodyOpen + at, starts), 2300));
        });
        const start = scaffold.length + 1;
        scaffold += "\n" + ambient + "\n";
        if (b.hosts === undefined && b.compiled !== true)
            regions.push({ start, end: start + ambient.length, block: b, ambient });
    }
    // `@name`'s type is what the program puts in `name` (CaseEmitter.atTypesSrc): the names read
    // with `@`, and those the root sets (a declaration's default never reaches a read then)
    const atNames = new Set();
    const scanAt = (el) => {
        const see = (src) => { for (const m of src.matchAll(/this\.\$(?:at|above|provided)\("(\w+)"/g))
            atNames.add(m[1]); };
        for (const a of el.attrs)
            if (a.value.kind === "code")
                see(a.value.src);
        for (const d of el.decls)
            if (d.def?.kind === "code")
                see(d.def.src);
        for (const m of el.methods)
            see(m.body);
        for (const c of el.children)
            scanAt(c);
    };
    for (const cls of rprog.classes)
        scanAt(cls.body);
    scanAt(rprog.root);
    emitter.atNames = atNames;
    emitter.prepare(rprog.classes, rprog.root);
    // Pass 2 — the check-blocks, typed by the instance types pass 1 assigned.
    for (const cls of rprog.classes)
        emitter.walkElement(cls.body, [], true);
    emitter.walkElement(rprog.root, [], false);
    // A declared name one of Declare's own types holds: said whether or not the
    // program has a body to check (a program of no { } bodies still declares
    // names, and the structure check keeps such a class out of resolution).
    const declared = [
        ["class", rprog.classes], ["schema", rprog.shapes ?? []],
    ];
    // Every name Declare puts in a program's scope — a type, a builder's type, a
    // service, a theme preset — is refused as a program's own declaration: the
    // library's classes are typed in the program's namespace, so a program type
    // under the name would capture the library's own references.
    const takesDeclareType = (_kind, name) => PRELUDE_NAMES.has(name) || WORD_TYPES.has(name) || RUNTIME_SERVICE_NAMES.has(name)
        || (/^[A-Z]/.test(name) && DECLARED_TYPE_NAMES.includes(name));
    const declareTypeErrs = [];
    for (const [kind, list] of declared)
        for (const d of list)
            if (takesDeclareType(kind, d.name))
                declareTypeErrs.push(Diag.shadowsDeclareType(kind, d.name, prefix + d.name, d.pos, declareKindOf(d.name)));
    if (emitter.units.length === 0 && emitter.declTypePos.size === 0 && regions.length === 0)
        return { errors: [...scoped, ...declareTypeErrs], oracle: null };
    const { diags, program: tsProgram } = runTsc(scaffold, emitter.caseSrc);
    const synthTags = emitter.synthTags;
    const synthElements = emitter.instElements;
    const out = [...scoped];
    out.push(...portableNames(tsProgram, regions, starts));
    // A declared name the standard library holds as a VALUE (Map, Date), or
    // Declare's own value types hold: said once, at the declaration, before
    // TypeScript's errors at each use (or the silence where an interface merges
    // with it). A body's bare `Map` is the JS global when it runs, so the name
    // can't be the program's. One the library holds as a type alone (Pick,
    // Record) is the program's: its declarations shadow the library's (`$P`).
    for (const [kind, list] of declared)
        for (const d of list) {
            const lib = globals.get(d.name);
            if (lib !== undefined && lib.value)
                out.push(Diag.shadowsTsGlobal(kind, d.name, lib.file, prefix + d.name, d.pos));
            else if (takesDeclareType(kind, d.name))
                out.push(Diag.shadowsDeclareType(kind, d.name, prefix + d.name, d.pos, declareKindOf(d.name)));
        }
    for (const pos of emitter.literalPaths)
        out.push(Diag.literalDatapath(pos));
    for (const d of diags) {
        if (emitter.inferRanges.some(([a, b]) => d.line >= a && d.line <= b))
            continue;
        const u = emitter.unitAt(d.line);
        const dt = emitter.declTypePos.get(d.line);
        if (dt !== undefined) {
            const m = /Cannot find name '([^']+)'/.exec(d.message);
            out.push(Diag.typeError(m !== null
                ? `unknown type '${m[1]}' in '${dt.written}' — a declared type is TypeScript's: a built-in (string, Map, Record, Date, …), one of Declare's (Color, Length, …), a class, a schema, or a type a script block declares. For records of your own, declare one above the App: schema ${m[1]} [ id: string, title: string ]`
                : dt.isDefault === true ? `this default is not a ${dt.written} — ${d.message}` : `the type '${dt.written}' — ${d.message}`, dt.pos, d.code));
            continue;
        }
        if (u === null) {
            // Not inside a body — but it may be on a synthesized instance MEMBER, and
            // an instance is a singleton subclass, so its overrides are checked like
            // any subclass's. Report those at the member the author wrote.
            const mp = emitter.memberPos.get(d.line);
            // an unknown name in a signature's type is the probe's to report, at the parameter
            if (mp !== undefined && (d.code === 2304 || d.code === 2552))
                continue;
            if (mp !== undefined)
                out.push(Diag.typeError(explainMember(d, mp), mp.pos, d.code));
            continue;
        }
        // Clamp into the body's line range: an assignment error on the wrapper line
        // maps to the body's first line; a body-internal error maps line-for-line.
        // The COLUMN maps too, because the body is emitted verbatim: on a later
        // body line tsc's character IS the source column; on the first line the
        // body text follows the `{`, so it is offset by the brace's column. An
        // error on the wrapper itself (rel clamped) lands at the brace. Before
        // 2026-08-23 every typecheck position said col 1 — five files and a line
        // number into the wrong one was the whole of "is this mine?".
        // The body as checked carries the resolver's rewrites (`app.` is
        // `this.$root.`), so a column is carried back through them to the text the
        // author wrote.
        const inBody = d.line >= u.bodyStart && d.line < u.bodyStart + u.lineCount;
        // the wrapper's header declares the parameters' types: an unknown name
        // there is a signature's, reported at the parameter by its probe
        if (!inBody && (d.code === 2304 || d.code === 2552))
            continue;
        // `T?` inside a body is Declare's own spelling of "a T, or null", as in a
        // declaration. TypeScript parses it, types it T | null (exactly), and only
        // objects to the syntax (17019); strip-types removes the type with its `?`.
        // So inside a body it is accepted. (A script block is bundled by esbuild,
        // which does not take it, so there it is still refused.)
        if (inBody && d.code === 17019)
            continue;
        const rel = Math.min(Math.max(d.line - u.bodyStart, 0), u.lineCount - 1);
        let pos;
        if (!inBody)
            pos = posAt(u.origStartLine, u.origStartCol, starts);
        else {
            let at = 0;
            for (let i = 0; i < rel; i++)
                at = u.src.indexOf("\n", at) + 1;
            pos = offsetPos(u.braceOffset + 1 + unrewrite(at + d.character, u.rewrites), starts);
        }
        out.push(Diag.typeError(explainTs(d, u, synthTags, emitter.builtWhile, synthElements).replace(/\$script\b/g, ""), pos, d.code));
    }
    // Deterministic report: same input → same diagnostics, same order (position,
    // then TS code, then text — the loop-stability guarantee evals depend on).
    out.sort((a, b) => (a.pos?.offset ?? 0) - (b.pos?.offset ?? 0) || a.message.localeCompare(b.message));
    return { errors: out, oracle: buildOracle(tsProgram, emitter), colors: colorLiterals(tsProgram, emitter) };
}
/** Every string literal in a body that is headed for a color — TypeScript's
 *  contextual type is `Color` (or holds it, with no plain `string` beside it) —
 *  with the number it stands for. `Color` is known by holding the color names: a
 *  program's own `` `#${string}` `` type is text, and its strings stay strings. A color in code is written as CSS writes it
 *  (`"#4169E1"`, `"royalblue"`) and runs as the number: the CSS names' table
 *  stays out of the running program. */
function colorLiterals(tsProgram, emitter) {
    const out = new Map();
    const sf = tsProgram.getSourceFile("case.ts");
    if (sf === undefined || emitter.units.length === 0)
        return out;
    const checker = tsProgram.getTypeChecker();
    const isColorType = (t) => {
        const parts = t.isUnion() ? t.types : [t];
        if (parts.some((p) => (p.flags & ts.TypeFlags.String) !== 0))
            return false;
        return parts.some((p) => (p.flags & ts.TypeFlags.TemplateLiteral) !== 0 && p.texts?.[0] === "#")
            && parts.some((p) => p.isStringLiteral() && p.value === "rebeccapurple");
    };
    const visit = (n) => {
        if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
            const v = hexColor(n.text) ?? (Object.hasOwn(CSS_COLORS, n.text) ? CSS_COLORS[n.text] : undefined);
            if (v !== undefined) {
                const ct = checker.getContextualType(n);
                if (ct !== undefined && isColorType(ct)) {
                    const start = n.getStart(sf);
                    const line = sf.getLineAndCharacterOfPosition(start).line + 1;
                    const u = emitter.unitAt(line);
                    if (u !== null && line >= u.bodyStart && line < u.bodyStart + u.lineCount) {
                        const from = sf.getPositionOfLineAndCharacter(u.bodyStart - 1, 0);
                        const list = out.get(u.owner) ?? (out.set(u.owner, []), out.get(u.owner));
                        list.push({ start: start - from, end: n.end - from, text: v < 0x1000000 ? "0x" + v.toString(16).padStart(6, "0").toUpperCase() : String(v) });
                    }
                }
            }
            return;
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}
/** A script with no `host` mark runs on every host, so it may use only what
 *  every host provides: the ES built-ins and the prelude's host names. A name
 *  it uses that neither declares — `document`, `navigator`, `window` — is
 *  refused at the block, naming the mark that admits it. Asked only of the
 *  scaffold's unmarked script regions (their checking costs nothing for a
 *  program without one). */
function portableNames(tsProgram, regions, starts) {
    if (regions.length === 0)
        return [];
    const sf = tsProgram.getSourceFile("scaffold.ts");
    if (sf === undefined)
        return [];
    const checker = tsProgram.getTypeChecker();
    const out = [];
    const seen = new Set();
    // Only the blocks' own names are asked about — not the whole scaffold's
    // diagnostics, which cost a full check of the generated declarations. A name
    // in a value or type reference that resolves to nothing is one no host
    // promises (the scaffold declares the ES built-ins, the prelude's host names,
    // and every name the program declares).
    const isReference = (id) => {
        const p = id.parent;
        if (ts.isPropertyAccessExpression(p) && p.name === id)
            return false;
        if (ts.isQualifiedName(p) && p.right === id)
            return false;
        if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p)
            || ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p)) && p.name === id)
            return false;
        if ((ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isInterfaceDeclaration(p)
            || ts.isTypeAliasDeclaration(p) || ts.isEnumDeclaration(p) || ts.isParameter(p) || ts.isTypeParameterDeclaration(p)
            || ts.isBindingElement(p) || ts.isFunctionExpression(p) || ts.isClassExpression(p) || ts.isImportSpecifier(p)
            || ts.isNamespaceImport(p) || ts.isImportClause(p) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)
            || ts.isJsxAttribute(p) || ts.isModuleDeclaration(p)) && p.name === id)
            return false;
        if (ts.isBindingElement(p) && p.propertyName === id)
            return false;
        if (ts.isShorthandPropertyAssignment(p))
            return true;
        return true;
    };
    for (const r of regions) {
        const visit = (n) => {
            if (ts.isIdentifier(n) && isReference(n) && n.text !== "undefined" && n.text !== "arguments"
                && checker.getSymbolAtLocation(n) === undefined) {
                const name = n.text;
                const start = n.getStart(sf);
                let at = r.ambient === r.block.src ? start - r.start : r.block.src.search(new RegExp(`\\b${name.replace(/[$]/g, "\\$")}\\b`));
                if (at < 0)
                    at = 0;
                const bodyOpen = r.block.span.end - r.block.src.length - 1;
                const key = `${name}@${bodyOpen}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    out.push(Diag.typeError(`'${name}' is not something every host provides — this script runs everywhere, so it may use only what all of them do (the ES built-ins, fetch, the timers, URL, console, …). If it is written for the browser, mark it: script [ host = browser ] { … } (a file: script [ "file.ts", host = browser ]); to use it only where a host has it, read it from globalThis and test for it`, offsetPos(bodyOpen + at, starts), 2304));
                }
            }
            ts.forEachChild(n, visit);
        };
        // the statements whose text lies in this block's region
        for (const st of sf.statements) {
            const at = st.getStart(sf);
            if (at >= r.start && at < r.end)
                visit(st);
        }
    }
    return out;
}
function buildOracle(tsProgram, emitter) {
    const sf = tsProgram.getSourceFile("case.ts");
    if (sf === undefined)
        return null;
    const checker = tsProgram.getTypeChecker();
    const byKey = new Map();
    for (const u of emitter.units)
        byKey.set(u.origStartLine + ":" + u.origStartCol, u);
    const instEls = emitter.instElements;
    const text = sf.text;
    const starts = [0];
    for (let i = 0; i < text.length; i++)
        if (text[i] === "\n")
            starts.push(i + 1);
    const lineStart = (line1) => starts[Math.min(line1 - 1, starts.length - 1)] ?? 0;
    return {
        methodTargets(line, col, method) {
            const u = byKey.get(line + ":" + col);
            if (u === undefined)
                return null;
            // the block's character span in case.ts — the search never leaves it
            const from = lineStart(u.blockStart);
            const to = u.blockEnd < starts.length ? lineStart(u.blockEnd + 1) : text.length;
            const classes = new Set();
            const braces = [];
            let any = false;
            let found = false;
            const consider = (t) => {
                if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))
                    return; // strict-null unions strip
                if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
                    any = true;
                    return;
                }
                if (t.isUnion()) {
                    for (const p of t.types)
                        consider(p);
                    return;
                }
                const name = t.getSymbol()?.getName();
                if (name === undefined || name === "" || name.startsWith("__")) {
                    any = true;
                    return;
                }
                const el = instEls.get(name);
                if (el !== undefined) {
                    // a synthesized one-off subclass: its OWN method wins, else its tag's chain
                    const m = el.methods.find((mm) => mm.name === method);
                    if (m !== undefined)
                        braces.push({ line: m.bodyPos.line, col: m.bodyPos.col });
                    else
                        classes.add(el.tag);
                }
                else {
                    classes.add(name);
                }
            };
            const visit = (n) => {
                if (n.getEnd() < from || n.getStart(sf) >= to)
                    return;
                if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === method) {
                    found = true;
                    consider(checker.getTypeAtLocation(n.expression.expression));
                }
                n.forEachChild(visit);
            };
            visit(sf);
            if (!found || any)
                return "any";
            return { classes: [...classes], braces };
        },
    };
}
// ── The message layer — a tsc diagnostic, re-said for the language's primary
// reader (diagnostics.md §4: name the fix, one canonical rewrite, quote the
// rule, never leak internals). tsc DETECTS; these templates EXPLAIN — the
// repair literature's measured gap between stock compiler text and
// explanation-grade text as LLM repair input is the whole reason this layer
// exists. tsc's own near-miss suggestions ("Did you mean 'isDark'?") are kept:
// the scaffold now models real instance types, so they are grounded in the
// correct member set. Unmatched codes keep tsc's text (translated of synth
// names) — honest fallback, upgraded family by family as evals surface what
// models actually trip on. ──
/** A diagnostic on a synthesized instance MEMBER. An instance that adds members
 *  is a singleton subclass of the tag it instantiates — free to ADD anything,
 *  but bound by the ordinary rule when it OVERRIDES: the signature must stay
 *  compatible with the one it is replacing, or every caller holding the class
 *  type is wrong. (This is what TypeScript reports as TS2416; the language says
 *  it in its own terms.) */
function explainMember(d, mp) {
    if (d.code === 2416) {
        return `'${mp.name}' overrides ${mp.tag}'s '${mp.name}' with an incompatible signature — an instance may ADD members freely, but one it replaces must keep the original's parameters and return, or a caller holding a ${mp.tag} would be wrong`;
    }
    return d.message;
}
function explainTs(d, u, synthTags, builtWhile, instElements = new Map()) {
    // the element whose own instance type a missing member was read on, if any
    const missedOn = () => {
        const t = d.message.match(/Property '.+?' does not exist on type '(_E\d+)'/s);
        return t !== null ? instElements.get(t[1]) : undefined;
    };
    // Internal synthesized type names (`_E7`) → the language's vocabulary: the
    // element's tag, spoken as an instance ("this View").
    const say = (typeName) => {
        const tag = synthTags.get(typeName);
        return tag === undefined ? `${typeName}` : `this ${tag}`;
    };
    // A theme read is typed `$ThemeTokens` (scaffold.ts), which an author knows as Theme.
    const msg = d.message.replace(/_E\d+/g, (n) => say(n)).replace(/\$ThemeTokens\b/g, "Theme");
    const home = u.slot !== null ? `the { } body of '${u.slot}'` : "this method body";
    let m;
    // app.location as a string: it is where the user is, whose shareable part is
    // its address (written, compared and shown as app.location.address)
    if (/'Location'/.test(msg) && /'string'/.test(msg)) {
        return `app.location is where the user is, not a string — its address is app.location.address: compare it, show it, or write it to move (app.location.address = "why")`;
    }
    // A WORD THAT WIDENED. `const tag = { fontWeight: "semibold" }` types its
    // field `string` — a string held in a local before it is passed loses its
    // literal type. TypeScript's remedies are the language's: give the local its
    // type, or write the record where it is passed; a text style can also be
    // named once.
    m = msg.match(/(?:Type|Argument of type) 'string' is not assignable to (?:parameter of )?type '([^']+)'/);
    if (m !== null && (d.code === 2345 || d.code === 2769 || (d.code === 2322 && u.slot === null))) {
        const want = m[1].replace(/ \| (undefined|null)/g, "");
        if (WORD_TYPES.has(want) || declaredType(want)?.kind === "enum" || /^"[^"]*"( \| "[^"]*")+$/.test(want)) {
            const fix = TEXT_STYLE_WORDS.has(want)
                ? `Give the local its type (const tag: TextStyle = { fontWeight: "semibold" }), write the record where it is passed (d.fillText(s, x, y, { fontWeight: "semibold" })), or name the style once — class Tag extends Style [ fontWeight = semibold ], an instance tag: Tag [ ] — and pass it`
                : `Give the local its type, or write the value where it is passed, where the expected type applies`;
            return `${article(want)} is one of a fixed set of words, and this one reached here as a plain string: a word kept in a local object or variable before it is passed loses its exactness. ${fix}`;
        }
    }
    // a class written where an instance of one goes (any class-typed attribute: `theme`, `layout`, a
    // program's own): say so, and how to write the instance
    const cls = /Type 'typeof (\w+)' is missing the following properties from type '(\w+)'/.exec(msg);
    if (cls !== null && u.slot !== null) {
        const inst = cls[1][0].toLowerCase() + cls[1].slice(1);
        return `'${cls[1]}' is a class, and ${u.slot} takes an instance of one: write it in place ('${u.slot}: ${cls[1]} [ ]'), or make one where it can be reached ('${inst}: ${cls[1]} [ ]' on the App) and give that: ${u.slot} = { app.${inst} }`;
    }
    switch (d.code) {
        // A member named by a written string the view does not have (writtenMemberMissing).
        case 7053:
            m = msg.match(/expression of type '"([^"]*)"' can't be used to index type '([^']+)'/s);
            if (m !== null)
                return `nothing named '${m[1]}' is a member of ${m[2]} — a member named by a written string is checked as a path is: v["${m[1]}"] is v.${m[1]}`;
            return msg;
        // The SEAM error — the body's value doesn't fit the slot's declared type.
        case 2739:
        case 2740:
        case 2741:
            if (u.slotTs !== null && /^Shadow\b/.test(u.slotTs))
                return `${u.slot} takes a Shadow, which is built: { Shadow(0, 2, 8, "#00000026") } — across, down, blur and color`;
            return msg;
        case 2345:
            if (/type 'Color'/.test(msg))
                return `${msg.replace(/\s+/g, " ")} — a color in a body is a CSS color name or "#RRGGBB", with two more digits for its opacity: "#00000026"`;
            return msg;
        case 2322:
            m = msg.match(/Type '(.+?)' is not assignable to type '(.+?)'/s);
            // `undefined` into "a T, or null" (a `T?` local, a `T | null`): Declare's
            // absent value is null, and `?.` or a missing field gives undefined —
            // say the one conversion, not TypeScript's bare mismatch (Ledger run 7)
            if (m !== null && /(^| \| )undefined( \| |$)/.test(m[1]) && /(^| \| )null( \| |$)/.test(m[2]) && !/(^| \| )undefined( \| |$)/.test(m[2])) {
                return `this gives undefined (as ?. and a missing field do), but it goes where the type is ${m[2]}: Declare's "nothing" is null — end the expression with ?? null`;
            }
            // `value <-> app.size` with `size` a number: the place holds another type
            // than the control shows, and the shorthand has no conversion to write
            if (m !== null && u.shorthand !== null && u.slot !== null) {
                return `'${u.slot} <-> ${u.shorthand}' binds ${article(m[1])} place, but '${u.slot}' is ${article(u.slotTs ?? m[2])} — the shorthand converts nothing. Bind ${article(u.slotTs ?? m[2])} place, or show it converted and convert back: '${u.slot} = { … }' with a commit(v) that writes ${u.shorthand}`;
            }
            // A mismatch INSIDE the value (a record's field, an array's item) is not
            // the slot's own type: name the slot's type, and keep TypeScript's detail.
            if (m !== null && u.slot !== null && u.slotTs !== null && m[2] !== u.slotTs && !u.slotTs.startsWith(m[2] + " |")) {
                // a tagViews entry that is not a view class: say what the map holds
                if (u.slotTs === "TagViews")
                    return `${home} does not fit '${u.slot}' — each entry maps a tag to one of your view classes, written as its name: { Chip: Chip }, not { Chip: "Chip" }; found ${m[1].replace(/^typeof /, "")}`;
                return `${home} does not fit '${u.slot}', typed ${u.slotTs} — ${msg.replace(/\s+/g, " ")}`;
            }
            if (m !== null && u.slot !== null) {
                const sizeSlot = u.slot === "width" || u.slot === "height";
                const canon = m[1] === "boolean" && u.slotTs === "Length"
                    ? ` — a condition belongs in a ternary that yields numbers: { cond ? 40 : 25 }`
                    // `width = { cond ? null : 100% }` means "no width of mine in this
                    // case": say how to get that, by what the author is after (Venue run
                    // 20 met it twice)
                    : (m[1] === "null" || m[1] === "undefined") && sizeSlot
                        ? ` — a size can't be unset by a value. To take the parent's room only sometimes, give it in a State: State [ applied = { … }, ${u.slot} = 100% ]; to be as ${u.slot === "width" ? "wide" : "tall"} as a layout's band, align = stretch on that layout`
                        // The font slot's accepted forms, stated where the mistake is made
                        // (borrowed from coerceFont's own failure text — the type alone
                        // says "string" without saying WHICH string).
                        // A null family is no family: the face from above is read where it is
                        // meant, never implied by a missing value (Cadence run 30 wrote
                        // `{ big ? app.display : null }` and got the browser's default serif)
                        // `classFor` from a script function that returns the class itself: the
                        // body names classes inline; a function answers the class's NAME (Presentify run 8)
                        : u.slot === "classFor" && /^typeof /.test(m[1])
                            ? ` — inline, a class is named bare ({ :kind == "group" ? GroupShape : Shape }); a script function answers its name as a string: return "${m[1].replace(/^typeof /, "")}"`
                            // An enum with a `none` token says "no value" with that word, not with
                            // null (Ledger runs 7 and 8: `{ on ? page : null }` for
                            // accessibilityCurrent, `null` for accessibilitySort)
                            : (m[1] === "null" || m[1] === "undefined") && enumHasNone(m[2])
                                ? ` — "no value" is the token "none" here: { ${u.slot === "accessibilityCurrent" ? 'on ? "page" : "none"' : 'cond ? … : "none"'} }`
                                : (m[1] === "null" || m[1] === "undefined") && u.slot === "fontFamily"
                                    ? ` — a family is never null. For the face provided from above in this case, read it: { big ? app.display : @fontFamily }`
                                    : u.slot === "fontFamily" || u.slot === "codeFamily"
                                        ? ` — a Font (fontFamily = { app.brand }), a family string like "Helvetica, sans-serif", or a list of them`
                                        // The one-or-four stroke: `BoxStroke` is a scaffold type NAME, not
                                        // something an author has ever written, so the bare "yield a
                                        // BoxStroke" tells them nothing. Say the shape instead — the same
                                        // sentence the literal form's coercion says (errors.ts).
                                        : m[2] === "BoxStroke"
                                            ? ` — ${strokeShapeMessage()}`
                                            // The other two one-or-four slots. `Radius` is the KIND both
                                            // `cornerRadius` and `padding` carry, so the bare type name
                                            // tells a padding mistake in corner words — the very thing
                                            // insetOrRadiusShape exists to prevent on the literal path.
                                            : m[2] === "Radius"
                                                ? ` — ${insetOrRadiusShape(u.slot)}`
                                                // A plain string headed for a color: text is not a color until it
                                                // is read as one
                                                : m[1] === "string" && (m[2] === "Color" || m[2] === "Fill")
                                                    ? ` — a string is text, not a color: read it as one with Color.from(s), which gives null when the text is not a color`
                                                    : ` — make the expression yield a ${m[2]}`;
                const named = wordAsName(u.rewrites, m[2]);
                return `${home} computes ${article(m[1])}, but '${u.slot}' is typed ${m[2]}${named !== "" ? named : canon}`;
            }
            return msg;
        // An object literal's unknown field — a style record (`textStyles`, a
        // drawing's text style) that names a field the hint table answers, `outline`.
        case 2353:
            m = msg.match(/'(.+?)' does not exist in type '(.+?)'/s);
            if (m !== null && memberHint(m[1]) !== "")
                return `'${m[1]}' is not a field of ${quoteType(m[2])} — ${memberHint(m[1])}`;
            return msg;
        // A list called as a function — `e.changed("seat")`, which reads as "did seat
        // change?": `changed` is the list of what changed (Venue runs 15, 17, 18, 19)
        case 2349:
            if (/ValueChange\[\]/.test(msg))
                return `${msg} — 'changed' is the list of what changed, not a question: e.changed.some((c) => c.name == "seat") asks whether seat did`;
            return msg;
        // A newer library's method (`findLast`, ES2023). tsc's advice — change the
        // 'lib' option — names a setting no program has: `{ }` code is ES2022, so
        // say that, and the ES2022 form.
        case 2550:
            m = msg.match(/Property '(.+?)' does not exist on type '(.+?)'.*?'(es\d+)'/is);
            if (m !== null) {
                const es2022 = {
                    findLast: "[...xs].reverse().find(…), or a loop from the end",
                    findLastIndex: "a loop from the end (for (let i = xs.length - 1; i >= 0; i--) …)",
                    toSorted: "[...xs].sort(…)",
                    toReversed: "[...xs].reverse()",
                    toSpliced: "a copy spliced: const ys = [...xs]; ys.splice(…)",
                    with: "xs.map((x, j) => j == i ? v : x)",
                };
                const form = Object.hasOwn(es2022, m[1]) ? es2022[m[1]] : null;
                return `'${m[1]}' is ${m[3].toUpperCase()}, and { } code is ES2022 — ${form !== null ? `write ${form}` : `use an ES2022 form`}`;
            }
            return msg;
        // A missing member — with tsc's suggestion when it has one (grounded in
        // the real instance type since the scaffold models it).
        case 2551:
            m = msg.match(/Property '(.+?)' does not exist on type '(.+?)'\. Did you mean '(.+?)'\?/s);
            if (m !== null && LIBRARY_THEMES.has(m[2]))
                return themeTokenMiss(m[1], m[3]);
            if (m !== null && renamedMember(m[1], m[2]) !== "")
                return `'${m[1]}' is not a member of ${quoteType(m[2])} — ${renamedMember(m[1], m[2])}`;
            if (m !== null && memberHint(m[1]) !== "")
                return `'${m[1]}' is not a member of ${quoteType(m[2])} — ${memberHint(m[1])}`;
            if (m !== null) {
                // a member one level down first: a view path after a rename (`app.listPage`
                // for `app.pages.listPage`) is the commonest miss of all
                const on = missedOn();
                const held = childPath(m[2], m[1], on);
                // read on a named child (`app.tickets.head`): said by its name, the path from it
                if (held !== null && on?.name != null)
                    return `'${m[1]}' is not a member of '${on.name}' (a ${on.tag}) — ${heldHint(`${on.name}.${held}`)}`;
                if (held !== null)
                    return `'${m[1]}' is not a member of ${quoteType(m[2])} — ${heldHint(held)}`;
                // tsc's nearest name may be runtime machinery a program cannot write ($root,
                // $provided), or a class's internal member (`_field`): say what is true
                // without offering it — unless the name written is itself so marked
                if (isInternalName(m[3]) && m[3][0] !== m[1][0])
                    return `'${m[1]}' is not a member of ${quoteType(m[2])} — declare it (${m[1]}: <type> = …) or fix the name`;
                return `'${m[1]}' is not a member of ${quoteType(m[2])} — did you mean '${m[3]}'?`;
            }
            return msg;
        case 2339:
            m = msg.match(/Property '(.+?)' does not exist on type '(.+?)'/s);
            if (m !== null && LIBRARY_THEMES.has(m[2]))
                return themeTokenMiss(m[1], null);
            if (m !== null && renamedMember(m[1], m[2]) !== "")
                return `'${m[1]}' is not a member of ${quoteType(m[2])} — ${renamedMember(m[1], m[2])}`;
            if (m !== null && memberHint(m[1]) !== "")
                return `'${m[1]}' is not a member of ${quoteType(m[2])} — ${memberHint(m[1])}`;
            if (m !== null) {
                const on = missedOn();
                const held = childPath(m[2], m[1], on);
                // read on a named child (`app.tickets.head`): said by its name, the path from it
                if (held !== null && on?.name != null)
                    return `'${m[1]}' is not a member of '${on.name}' (a ${on.tag}) — ${heldHint(`${on.name}.${held}`)}`;
                if (held !== null)
                    return `'${m[1]}' is not a member of ${quoteType(m[2])} — ${heldHint(held)}`;
                // held elsewhere in the tree this body is written in (`parent.list` for
                // a list that is a sibling's child): the path that reaches it
                const elsewhere = on !== undefined || m[2].startsWith("this ") ? u.heldInRoot?.(m[1]) ?? null : null;
                if (elsewhere !== null)
                    return `'${m[1]}' is not a member of ${on?.name != null ? `'${on.name}' (a ${on.tag})` : quoteType(m[2])} — the one in this tree is '${elsewhere}'${elsewhere.includes("<") ? " (name the views marked <…> to reach it)" : ""}: read it there`;
            }
            if (m !== null) {
                // A `:path` LOWERS to `this.$data(…)`, so a path written on a non-view
                // node surfaces here as a missing `$data` member — and the generic advice
                // ("declare it: $data: <type> = …") is nonsense the author cannot act on.
                // Two independent agents followed it. The real fact is that a cursor
                // belongs to a VIEW; a State, Spring or Animator is a non-visual member
                // with no datapath of its own, so the path has to be read on the view and
                // pointed at from here.
                if (m[1] === "$setData") {
                    const t = quoteType(m[2]);
                    return `a two-way ':path' WRITES the enclosing view's data, and ${t} is not a view. Reading a path here is fine; ` +
                        `an edit belongs to the leaf that owns it (a TextInput) — bind the path there, and read it from here.`;
                }
                // Reading INTO a stroke. The slot holds one Stroke or four, so `width`
                // and `color` are there only in the uniform form; TypeScript prints the
                // union expanded, which names no fix. The narrowing is the fix, and it
                // is a property test — `Array.isArray` does NOT narrow the other arm out
                // of a readonly tuple union, so the corpus idiom is `"width" in …`.
                if (/readonly \[Stroke \| null/.test(m[2])) {
                    return `'${m[1]}' is not a member of a stroke — the attribute holds one Stroke on all four sides OR four of them, ` +
                        `so ask which before reading into it: { v.stroke && "width" in v.stroke ? v.stroke.width : 0 }`;
                }
                // "declare it" is only advice on a CLASS, where a declaration is
                // the fix. On a primitive (a typed parameter's `number`, a `string`)
                // there is nothing to declare — the name is simply wrong, or the
                // parameter's written type is.
                // `classroot.X` where X is the state of an instance this body sits inside
                // (content placed in a frame class): classroot is the class written,
                // and the frame's state is read from above
                const above = u.declaresAbove?.(m[1]) ?? null;
                if (above !== null && new RegExp(`\\bclassroot\\s*\\??\\.\\s*${m[1]}\\b`).test(u.src))
                    return `'${m[1]}' is not a member of ${quoteType(m[2])} — classroot is the class this is written in, and '${m[1]}' belongs to the ${above} this is placed inside: read the value in force there with @${m[1]}`;
                // On an object type — a record, or a lookup written as an object — there is nothing to
                // declare either: the name is wrong, or the lookup lacks the entry its key can take
                // (a schema's literal union, read as the key, names every value it may hold)
                if (m[2].trimStart().startsWith("{"))
                    return `'${m[1]}' is not a member of ${quoteType(m[2])} — fix the name; or, where this is a lookup indexed by a value that can be '${m[1]}', add that entry, or type the lookup Record<string, …> so a missing key reads undefined and a ?? fallback takes it`;
                // an event, or a library class that is no view: nothing can be declared on it here
                if (/Event$/.test(m[2]) || (m[2] in SCHEMAS && !descendsFrom(SCHEMAS[m[2]], "View")))
                    return `'${m[1]}' is not a member of ${m[2]} — fix the name: npx declare-help ${m[2]} lists what it has`;
                return PRIMITIVE_TYPES.has(m[2])
                    ? `'${m[1]}' is not a member of ${m[2]} — fix the name, or widen the type it was read through`
                    : `'${m[1]}' is not a member of ${quoteType(m[2])} — declare it (${m[1]}: <type> = …) or fix the name`;
            }
            return msg;
        // `await` in a body. A handler is synchronous by design: a value the screen
        // derives from is a DataSource (arrival is a write burst the tree settles
        // on), and a one-off sequence chains .then(). Said in Declare's words,
        // not TypeScript's ("only allowed within async functions" names a fix the
        // language does not have — there is no `async` handler).
        // Assigning a read-only intrinsic. For `.value` the answer is the verb the
        // guide teaches — `set([], v)` replaces the whole document — because the
        // raw TS text sends an author to a dead end (field report 2026-08-21:
        // guide says set([], v), runtime said "assign .value", TS refused that).
        case 2540:
            m = msg.match(/Cannot assign to '(.+?)'/s);
            if (m?.[1] === "value")
                return `'value' is read-only — data changes through the verbs: set(path, v) writes one place, set([], v) replaces the whole document, insert/removeAt/move reshape arrays; a source's value changes by arrival (fetch/reload)`;
            if (m?.[1] === "scrollY" || m?.[1] === "scrollX")
                return `'${m[1]}' is read-only: it says where the pane is — to move it, call scrollTo(${m[1] === "scrollY" ? "0" : "{ x: 0 }"})`;
            if (m !== null)
                return `'${m[1]}' is read-only — a fact the class maintains; write the thing it derives from, not the fact`;
            return msg;
        // `T?` inside a body: the declaration sugar is not TypeScript, and tsc's
        // suggestion (`T | undefined`) is wrong for Declare, whose absent value is null
        case 17019:
            m = msg.match(/Did you mean to write '(.+?) \| undefined'\?/s);
            return `'?' after a type is the declaration's shorthand (a slot's or a parameter's: string? is string | null), not a { } body's — a body is TypeScript, so write ${m !== null ? `${m[1]} | null` : "the type | null"}`;
        case 1308:
            return `a { } body is synchronous — there is no 'await' (and no async handler). A request is a DataSource: its fetch() sends it, the screen derives from .value / .loading / .failed, and work that must follow the reply goes in its onLoad() — a POST and then a write is a DataSource with method = "POST" whose onLoad does the write`;
        // A host global the resolver let through (it admits only the prelude and
        // the ES built-ins, so this is rare) — never TypeScript's advice to add
        // lib.dom or @types/node, which names a fix the language does not take.
        case 2584:
        case 2591:
            m = msg.match(/Cannot find name '(.+?)'/s);
            if (m !== null)
                return `'${m[1]}' is the host's, and a program can't use it. What a body may name is listed in the reference, under Types and functions`;
            return msg;
        // A bare name that resolved to nothing (scope resolution already rewrote
        // members, so what is left must be a parameter, a local, or a global).
        case 2304:
            m = msg.match(/Cannot find name '(.+?)'/s);
            if (m !== null) {
                // Name what "a global" means, because the old wording listed it as an
                // option and an author whose `fetch` had just been refused read that as
                // "fetch is a global, so why not?" — and reached for (globalThis as any).
                // a library class the program names only in code (a cast, an instanceof)
                // joins the build by tag, so it is not here yet: say so, and how to bring it
                if (autoIncludableNames().includes(m[1]))
                    return `'${m[1]}' is a library class this program never writes as a tag, so it is not part of the build and a body cannot name it — add \`use [ ${m[1]} ]\` at the top level`;
                return `nothing in scope is named '${m[1]}' — a bare name in a { } body is a member (written this.${m[1]}, or via parent/classroot/app), a method parameter, or one of the globals a body may use (Math, JSON, Date, URL, console, …); '${m[1]}' is none of these`;
            }
            return msg;
        // Arithmetic over a non-number.
        case 2362:
        case 2363:
            if (d.colorOperand === true)
                return `the ${d.code === 2362 ? "left" : "right"} operand of this arithmetic is a Color — a color with alpha is held in an encoding of its own, so compute with Color's operations: Color.mix(a, b, t), Color.withAlpha(c, a), Color.lighter(c, k), Color.components(c)`;
            return `the ${d.code === 2362 ? "left" : "right"} operand of this arithmetic is not a number — ${home} must compute with numeric attributes or convert explicitly`;
        case 2365:
            m = msg.match(/Operator '(.+?)' cannot be applied to types '(.+?)' and '(.+?)'/s);
            if (m !== null)
                return `'${m[1]}' cannot compare ${article(m[2])} with ${article(m[3])} — make both sides the same type`;
            return msg;
        // Argument-count mismatch, in BOTH directions. Excess always fired; a
        // MISSING argument fires only for a parameter with a written type, which
        // is what makes the signature a contract (an untyped parameter stays
        // optional — the grammar has no required-marker, so tsc reports the range
        // form "Expected 0-2 arguments, but got 3" and only the upper bound binds).
        case 2554:
            m = msg.match(/Expected (?:(\d+)-)?(\d+) arguments?, but got (\d+)/s);
            if (m !== null) {
                const low = m[1] === undefined ? Number(m[2]) : Number(m[1]);
                const high = Number(m[2]);
                const got = Number(m[3]);
                const plural = (n) => (n === 1 ? "" : "s");
                if (got > high) {
                    return `this call passes ${got} arguments but the method declares ${high} parameter${plural(high)} — drop the extra${plural(got - high)}`;
                }
                return `this call passes ${got} argument${plural(got)} but ${low} ${low === 1 ? "is" : "are"} required — a parameter with a written type must be given a value`;
            }
            return msg;
        // A possibly-absent value read without a check. Names BOTH repairs, since
        // which is right depends on who knows: the body can check, or the signature
        // can drop the `?` and make the CALLER guarantee it — except for a child
        // built only while a State or `exists` applies, which no type can promise.
        // the same, of something with no name to say (`theme.accent`, a theme that may be none)
        case 2531:
        case 2532:
        case 2533:
            return `what is read here may be absent — check it first ('?.', or 'if (x != null) …')${/(?<![\w$.@])(?:app\s*\.\s*|this\s*\.\s*)?theme\s*\./.test(u.src ?? "") ? `. To read a setting of the theme in force, write @theme: '@theme.colorAccent'` : ""}`;
        case 18047:
        case 18048:
            m = msg.match(/'(.+?)' is possibly '(null|undefined)'/s);
            if (m !== null && builtWhile.has(m[1].slice(m[1].lastIndexOf(".") + 1))) {
                return `'${m[1]}' may be absent here — it is built only while its 'exists' (or its State) applies; check it ('if (${m[1]} != null) …')`;
            }
            if (m !== null) {
                return `'${m[1]}' may be absent here — check it ('if (${m[1]} != null) …'); or, if it is always there, declare its type without '?' (an attribute or parameter written 'Menu' is never empty, 'Menu?' may be)`;
            }
            return msg;
        default:
            return msg;
    }
}
/** A plain literal — a number, a string, a boolean, null, or a list of them —
 *  as the TypeScript expression it writes; undefined for any other literal. */
function plainLiteralText(lit) {
    const l = lit;
    if (l.kind === "number" || l.kind === "string")
        return JSON.stringify(l.value);
    if (l.kind === "ident")
        return l.name === "true" || l.name === "false" || l.name === "null" ? l.name : undefined;
    if (l.kind === "list") {
        const items = (l.items ?? []).map((it) => plainLiteralText(it));
        return items.every((x) => x !== undefined) ? `[${items.join(", ")}]` : undefined;
    }
    return undefined;
}
/** One of the slot's words written bare in a body where it is also a name
 *  (`axis = { wide ? x : y }` reads the view's x and y): said, with its
 *  spelling. A bare name the resolver rewrote to the member it reads ends in
 *  that name, and spans exactly it in the author's text. */
function wordAsName(rewrites, type) {
    const words = WORD_TOKENS.get(type) ?? [];
    const hit = rewrites.map((r) => /[\w$]+$/.exec(r.text)?.[0] ?? "")
        .find((n, i) => n !== "" && words.includes(n) && rewrites[i].end - rewrites[i].start === n.length);
    return hit === undefined ? "" : ` — here '${hit}' is a name, read as the member it names, not the word. Inside { } a word is a string: "${hit}"`;
}
/** The scaffold's named word sets — the enum aliases, whose values are a
 *  closed list of strings (set per typecheck from the schemas, as the scaffold
 *  emits them) — and the one of them a text style names. */
let WORD_TYPES = new Set();
/** Each word set's words, by its name. */
let WORD_TOKENS = new Map();
const TEXT_STYLE_WORDS = new Set(["FontWeight"]);
/** Every token `@theme` can be read for: the attributes of `Theme` and the program's classes
 *  derived from it (set per typecheck, as the scaffold's `$ThemeTokens` is emitted). */
let THEME_TOKENS = [];
/** `Theme` and the library's presets: a token missing on one is answered as a theme token
 *  (the near miss, or a theme class of your own), not as a member of the program's own class. */
let LIBRARY_THEMES = new Set(["Theme"]);
function themeTokensOf(program) {
    const byName = new Map(program.classes.map((c) => [c.name, c]));
    const out = new Set();
    for (const c of program.classes) {
        let isTheme = false;
        const seen = new Set();
        for (let k = c; k !== undefined && !seen.has(k.name); k = k.base == null ? undefined : byName.get(k.base)) {
            if (k.name === "Theme") {
                isTheme = true;
                break;
            }
            seen.add(k.name);
        }
        if (isTheme)
            for (const d of c.body.decls)
                out.add(d.name);
    }
    return [...out];
}
/** The names other systems give a palette role, each with the token that
 *  plays it here — what a near-miss by spelling cannot find (`bg` is eight
 *  edits from `background`). */
const THEME_TOKEN_ALIASES = {
    bg: "colorBackground", background: "colorBackground", backgroundColor: "colorBackground", fg: "colorText", foreground: "colorText",
    text: "colorText", textColor: "colorText", border: "colorLine", borderColor: "colorLine", divider: "colorLine", line: "colorLine",
    primary: "colorAccent", accent: "colorAccent", danger: "colorError", error: "colorError", surface: "colorSurface",
};
/** A read of a theme token that no theme declares. The suggestion is the
 *  calibrated near-miss, then the role the name means elsewhere, then the
 *  tokens that extend it; tsc's own guess is the last resort. */
function themeTokenMiss(name, tsGuess) {
    const alias = Object.hasOwn(THEME_TOKEN_ALIASES, name) ? THEME_TOKEN_ALIASES[name] : null;
    const longer = extensionsOf(name, THEME_TOKENS);
    // (declared by a theme of the program's own, and read where another may be in force)
    if (THEME_TOKENS.includes(name))
        return `'${name}' is a token of a theme class of this program, but not of every theme that can be in force where this is read — give it to the theme they share, or read it only under that one`;
    const near = nearestName(name, THEME_TOKENS)
        ?? (alias !== null && THEME_TOKENS.includes(alias) ? alias : null)
        ?? (longer.length === 1 ? longer[0] : null)
        ?? tsGuess;
    const list = near === null && longer.length > 1 && longer.length <= 4 ? longer : null;
    const fix = near !== null ? ` — did you mean '${near}'?`
        : list !== null ? ` — did you mean ${list.map((n) => `'${n}'`).join(", ")}?`
            : ` — fix the name, or declare the token in a theme class of your own (class Brand extends SanFrancisco [ ${name}: Color = … ]) and provide an instance of it: theme = { brand }`;
    return `'${name}' is not a token any theme declares${fix}`;
}
/** "boolean" → "a boolean", "unknown"/"any" pass bare — tiny readability. A
 *  view's own instance type ("this View", say's rendering of its synthesized
 *  name) is spoken as its class where an article goes: "a View | undefined". */
function article(type) {
    const t = type.replace(/\bthis (?=[A-Z])/g, "");
    return /^(a|e|i|o|u)/i.test(t) ? `an ${t}` : `a ${t}`;
}
/** A type name in a message: synth names were already translated to "this
 *  <Tag>" (leave those bare); real class names get quotes. */
function quoteType(t) {
    return t.startsWith("this ") ? t : `${t}`;
}
/** Emits the case.ts (scaffold-relative) check-blocks and records each one's
 *  line footprint. Two passes over each tree: `assignTypes` synthesizes an
 *  ambient INSTANCE type per element that widens its tag class (inline
 *  declarations, named children, element methods — the anonymous one-off
 *  subclass of language §5); `walkElement` then emits the check-blocks with an
 *  innermost-first ancestor stack, so a body's `this`, `parent` (the enclosing
 *  element) and `classroot` (the body root) each get the INSTANCE type, not
 *  just the tag class. */
class CaseEmitter {
    schemas;
    units = [];
    lines = [];
    counter = 0;
    typeCounter = 0;
    /** Element → the name of its instance type (a synthesized `_E<n>` when the
     *  element widens its tag, else the tag class itself). */
    instType = new Map();
    constructor(schemas, 
    /** The program's schema declarations (typed data) — record-slot decl
     *  resolution and the Dataset `.value` narrowing ask these. */
    shapes = []) {
        this.schemas = schemas;
        this.shapeNames = new Set(shapes.map((d) => d.name));
    }
    shapeNames;
    get caseSrc() {
        return this.lines.join("\n") + "\n" + this.atTypesSrc();
    }
    // ── `@name`'s type: what the read can find above it ──────────────────────
    // (language §9) At run time `@name` goes up from its view to the nearest one that sets `name`
    // and takes that value. The check does the same ahead of time: from where the read is written,
    // up through its ancestors; in a class's body, on from each place the class is used. The type
    // is that of the value set where the search stops (a body is checked a second time with nothing
    // to steer it, so TypeScript says what it gives), or of everything it can stop at, when a class
    // is used in several places. A setting that derives from the value above it
    // (`theme = { @theme.adjusted(…) }`, whose result is the class it was called on) passes the
    // search on up. Where nothing sets it, the declaration's type.
    /** The names some body reads with `@` (set before prepare). */
    atNames = new Set();
    /** Case-file lines of the untyped copies: their diagnostics are the typed copy's, said once. */
    inferRanges = [];
    declTypes = new Map();
    siteId = new Map();
    classDecl = new Map();
    bodyClass = new Map();
    uses = new Map();
    found = new Map();
    /** The program's App. */
    rootOf = null;
    addDecl(name, ts) {
        if (ts === null || ts === "unknown")
            return;
        let s = this.declTypes.get(name);
        if (s === undefined)
            this.declTypes.set(name, (s = new Set()));
        s.add(ts);
    }
    /** Before the walk: each setting of a name read with `@` checked untyped, and where each class is used. */
    prepare(classes, root) {
        this.rootOf = root;
        for (const c of classes) {
            this.classDecl.set(c.name, { body: c.body, base: c.base ?? null });
            this.bodyClass.set(c.body, c.name);
        }
        for (const name of this.atNames)
            for (const sc of Object.values(this.schemas)) {
                // (a platform attribute's null is "not set here": a read finds the value in force above)
                if (Object.hasOwn(sc.attrs, name))
                    this.addDecl(name, tsSlotType(this.schemas, sc.name, name).replace(/ \| null$/, ""));
            }
        const walk = (el, ancestors, classBody, cls) => {
            const levels = [el, ...ancestors];
            const used = (tag) => {
                let u = this.uses.get(tag);
                if (u === undefined)
                    this.uses.set(tag, (u = []));
                u.push({ levels, cls });
            };
            if (ancestors.length > 0 && this.classDecl.has(el.tag))
                used(el.tag);
            // a row whose class its record chooses (`classFor`) is a use of each class it names (the
            // compile writes those names as strings)
            const cf = el.attrs.find((a) => a.name === "classFor");
            if (cf !== undefined && cf.value.kind === "code") {
                let named = 0;
                for (const m of cf.value.src.matchAll(/["']([A-Z]\w*)["']|\b([A-Z]\w*)\b/g)) {
                    const n = m[1] ?? m[2];
                    if (n === el.tag)
                        continue;
                    named++;
                    if (this.classDecl.has(n))
                        used(n);
                }
                // a value that names no class (a setting holding one, `{ @theme.stageClass }`) on a line of a
                // class of the program's own may build any class extending it: each is a use here (on a
                // built-in class's line — a View built from a name in data — that would be every class)
                if (named === 0 && this.classDecl.has(el.tag))
                    for (const [n, d] of this.classDecl) {
                        for (let b = d.base, i = 0; b !== null && i < 64; b = this.classDecl.get(b)?.base ?? null, i++)
                            if (b === el.tag) {
                                used(n);
                                break;
                            }
                    }
            }
            for (const a of el.attrs)
                if (this.atNames.has(a.name) && a.value.kind === "code" && !this.derivesFromAbove(a.value.src, a.name)) {
                    const id = this.emitInfer(a.value.src, a.value.pos, levels, classBody, a.value);
                    if (id !== null)
                        this.siteId.set(a.value, id);
                }
            for (const d of el.decls)
                if (this.atNames.has(d.name)) {
                    const dt = resolveWrittenType(d.type, (n) => this.schemas[n] !== undefined || this.classHasChildren.has(n), (n) => this.shapeNames.has(n));
                    this.addDecl(d.name, dt === null ? null : tsType(dt));
                    if (d.def?.kind === "code" && !this.derivesFromAbove(d.def.src, d.name)) {
                        const id = this.emitInfer(d.def.src, d.def.pos, levels, classBody, d.def);
                        if (id !== null)
                            this.siteId.set(d.def, id);
                    }
                }
            const ss = this.schemas[el.tag];
            const state = ancestors.length > 0 && (el.tag === "State" || (ss !== undefined && descendsFrom(ss, "State")));
            for (const c of el.children)
                walk(c, state ? ancestors : levels, classBody, cls);
        };
        for (const c of classes)
            walk(c.body, [], true, c.name);
        walk(root, [], false, null);
    }
    /** What `e` itself sets `name` to — its own attribute or declaration, else its class's body, then
     *  its base's: the types of the value, `derived` when it is computed from the value above, or null. */
    setterAt(e, name) {
        const own = (x) => {
            const a = x.attrs.find((y) => y.name === name);
            if (a !== undefined) {
                if (a.value.kind !== "code") {
                    const ts = tsSlotType(this.schemas, x.tag, name);
                    return { derived: false, types: ts === "unknown" ? [] : [ts] };
                }
                if (this.derivesFromAbove(a.value.src, name))
                    return { derived: true, types: [] };
                const id = this.siteId.get(a.value);
                return { derived: false, types: id === undefined ? [] : [`typeof ${id}`] };
            }
            const d = x.decls.find((y) => y.name === name && y.def != null);
            if (d !== undefined) {
                if (d.def.kind === "code") {
                    if (this.derivesFromAbove(d.def.src, name))
                        return { derived: true, types: [] };
                    const id = this.siteId.get(d.def);
                    return { derived: false, types: id === undefined ? [] : [`typeof ${id}`] };
                }
                const dt = resolveWrittenType(d.type, (n) => this.schemas[n] !== undefined || this.classHasChildren.has(n), (n) => this.shapeNames.has(n));
                return { derived: false, types: dt === null ? [] : [tsType(dt)] };
            }
            // an instance written in place for a class-typed attribute (`theme: Paper [ … ]`) is its value
            const slotType = this.schemas[x.tag] !== undefined ? attrType(this.schemas[x.tag], name) : null;
            const c = slotType?.kind === "class" ? x.children.find((k) => k.name === name) : undefined;
            if (c !== undefined)
                return { derived: false, types: this.schemas[c.tag] !== undefined ? [c.tag] : [] };
            return null;
        };
        const r = own(e);
        if (r !== null)
            return r;
        const seen = new Set();
        for (let c = this.classDecl.get(e.tag); c !== undefined; c = c.base === null ? undefined : this.classDecl.get(c.base)) {
            if (seen.has(c.body.tag + "|" + c.base))
                break;
            seen.add(c.body.tag + "|" + c.base);
            const rc = own(c.body);
            if (rc !== null)
                return rc;
        }
        return null;
    }
    /** The types `@name` can find going up `levels` from `start`; null where nothing sets it. */
    findAbove(levels, start, name) {
        for (let i = start; i < levels.length; i++) {
            const r = this.setterAt(levels[i], name);
            if (r === null || r.derived)
                continue;
            return r.types.length === 0 ? null : new Set(r.types);
        }
        // the top of a class's body: on from each place the class (or one extending it) is used
        const cls = this.bodyClass.get(levels[levels.length - 1]);
        if (cls === undefined)
            return null;
        const fromUse = start >= levels.length ? 1 : 0;
        const key = `${cls}|${name}|${fromUse}`;
        if (this.found.has(key))
            return this.found.get(key);
        this.found.set(key, null); // (a class used inside itself: what is found so far)
        const out = new Set();
        let none = false, any = false;
        for (const [tag, list] of this.uses) {
            if (!this.extendsClass(tag, cls))
                continue;
            for (const u of list) {
                any = true;
                const f = this.findAbove(u.levels, fromUse, name);
                if (f === null)
                    none = true;
                else
                    for (const x of f)
                        out.add(x);
            }
        }
        // (used nowhere yet: as if it were used in the App, under what the App gives)
        if (!any && this.rootOf !== null) {
            const r = this.setterAt(this.rootOf, name);
            if (r !== null && !r.derived)
                for (const t of r.types)
                    out.add(t);
            if (out.size > 0) {
                this.found.set(key, out);
                return out;
            }
        }
        const res = !any || none ? (out.size === 0 ? null : this.withDeclared(out, name)) : out;
        this.found.set(key, res);
        return res;
    }
    withDeclared(s, name) {
        for (const x of this.declTypes.get(name) ?? [])
            s.add(x);
        return s;
    }
    extendsClass(tag, cls) {
        const seen = new Set();
        for (let c = tag; c !== null && !seen.has(c); c = this.classDecl.get(c)?.base ?? null) {
            if (c === cls)
                return true;
            seen.add(c);
        }
        return false;
    }
    /** A body's own `$at`/`$above` signatures: each name it reads, typed by what it can find. */
    atSignatures(src, levels) {
        const sigs = [];
        const done = new Set();
        // (`provided("name")`, the explicit form, finds what `@name` does)
        for (const m of src.matchAll(/this\.\$(at|above)\("(\w+)"/g)) {
            const k = m[1] + "|" + m[2];
            if (done.has(k))
                continue;
            done.add(k);
            const f = this.findAbove(levels, m[1] === "above" ? 1 : 0, m[2]);
            const types = f === null ? this.declTypes.get(m[2]) : f;
            if (types === undefined || types.size === 0)
                continue;
            sigs.push(`$${m[1]}(name: ${JSON.stringify(m[2])}): ${[...types].map((x) => `(${x})`).join(" | ")};`);
        }
        return sigs.length === 0 ? "" : `{ ${sigs.join(" ")} }`;
    }
    atTypesSrc() {
        const rows = [];
        for (const [name, types] of this.declTypes)
            if (this.atNames.has(name) && types.size > 0)
                rows.push(`  ${JSON.stringify(name)}: ${[...types].map((x) => `(${x})`).join(" | ")};`);
        // (inside the case file's `namespace $P`: the scaffold's global $AtTypes extends it)
        return `export interface $AtTypesP {\n${rows.join("\n")}\n}`;
    }
    inferring = null;
    /** Emit `src` once more with nothing to steer it, as `const _iN = …`: its type is what the value gives. */
    emitInfer(src, pos, levels, classBody, owner) {
        const id = `_i${this.counter++}`;
        const start = this.lines.length + 1;
        this.inferring = id;
        try {
            this.emit(src, pos, null, null, levels, true, [], classBody, owner);
        }
        finally {
            this.inferring = null;
        }
        if (this.lines.length < start)
            return null;
        this.inferRanges.push([start, this.lines.length]);
        return id;
    }
    derivesFromAbove(src, name) {
        return src.includes(`this.$above(${JSON.stringify(name)})`) || src.includes(`this.$at(${JSON.stringify(name)})`);
    }
    /** Class name → instance members computed from its BODY (named children,
     *  children override) — handed to generateScaffold so they live ON the
     *  class's own `declare class`, where a cross-reference through the class
     *  NAME (`section.area`) sees them too. */
    classExtras = new Map();
    /** Every written signature type name seen anywhere in the tree. An enum or
     *  record named ONLY by a signature still needs its alias emitted into the
     *  scaffold, or the ambient text references an undeclared type. */
    signatureTypeNames = [];
    /** Case-file line → the author position of the synthesized class MEMBER on
     *  it. A customized instance is emitted as `declare class _E7 extends B`: a
     *  singleton subclass, so ordinary subclass rules apply and an incompatible
     *  override is a real error (TS2416). Those land OUTSIDE any body unit, and
     *  were being dropped — this is what gives them a position to be reported at. */
    memberPos = new Map();
    /** Case-file line → a declaration whose TypeScript type a probe line names
     *  (`type _D3 = Map<string, Strng>;`): an error on it is the declaration's. */
    declTypePos = new Map();
    /** Pass 1 — bottom-up: assign every element its instance type, emitting a
     *  `declare class _E<n> extends <tag> { … }` for each element that adds
     *  members beyond its tag class. Members:
     *    • inline declarations, via the SAME declaredType table the checker uses
     *      (a length decl gets the read/write accessor pair, like schema slots);
     *    • named children, typed by THEIR instance types (a replicated named
     *      child is typed as a single instance — v1, like the extractor);
     *    • element methods, `(p?: any, …): any` — no written types yet, params
     *      optional (the grammar has no required-marker; trailing omission is
     *      legal JS), excess arguments still error;
     *    • a `children` override when the element's static child list is
     *      HOMOGENEOUS (one instance type — e.g. one replicated template), so
     *      `for (const c of this.children) c.dayKey` checks exactly. A MIXED
     *      list falls to `any[]`: the guard idiom (`c.dayKey != null`) is how a
     *      body legally discriminates, and TS cannot narrow member-existence on
     *      a union, so a union type would flag the guard itself. Static child
     *      lists are COMPLETE (trees are declared + replicated, never built
     *      imperatively), which is what makes the homogeneous case exact.
     *  A CLASS-BODY root contributes its members to `classExtras` (its schema
     *  class already carries decls and methods — only named children and the
     *  children override are new facts) and keeps the class's own name as its
     *  instance type. Returns the assigned type name. */
    /** Class name → the instance types of its BODY's children — an instance of
     *  the class starts from these (composition: instance children APPEND to the
     *  class's). Recorded in declaration order; `classHasChildren` covers a
     *  forward reference (tag used before its class is processed). */
    classChildTypes = new Map();
    /** Class name → whether its body declares any children — the pre-scanned
     *  fact that lets a forward-referenced class tag force the safe `any[]`. */
    classHasChildren = new Map();
    /** Element → its named-member lines (own named children + any hoisted up
     *  from State children) — what a State ancestor hoists again, so nesting
     *  chains. */
    namedMembers = new Map();
    /** The names of children built only while a State applies (`exists = { … }`
     *  lowers to one): absent by the program's own logic, not by a written '?'. */
    builtWhile = new Set();
    assignTypes(el, classRoot) {
        this.probeTypes(el);
        const members = [];
        const childTypes = new Set();
        const named = [];
        for (const child of el.children) {
            const childType = this.assignTypes(child, false);
            childTypes.add(childType);
            if (child.name !== null)
                named.push(`  ${child.name}: ${childType};`);
            // A State's children REPARENT to the state's owner when it applies, so
            // its named children are members of THIS element at runtime — hoist them
            // (they also stay on the State's own type; both paths are addressable).
            // Hoisted, they MAY BE ABSENT — built only while the state applies (and
            // `exists = { … }` lowers to exactly this) — so a reader must say what
            // happens when one is not there.
            const cs = this.schemas[child.tag];
            if (cs !== undefined && descendsFrom(cs, "State")) {
                const hoisted = this.namedMembers.get(child) ?? [];
                for (const l of hoisted) {
                    const n = /^\s*(\w+):/.exec(l);
                    if (n !== null)
                        this.builtWhile.add(n[1]);
                }
                named.push(...hoisted.map((l) => (l.endsWith("| null;") ? l : l.replace(/;$/, " | null;"))));
            }
        }
        members.push(...named);
        this.namedMembers.set(el, named);
        if (classRoot) {
            // A class instance's runtime children = the class body's ++ whatever the
            // instantiation site appends — unknowable at the class, so the class's
            // own `children` is the safe `any[]` whenever iteration is plausible.
            this.classChildTypes.set(el.tag, childTypes);
            if (el.children.length > 0)
                members.push(`  readonly children: any[];`);
            // a class's own `schema =` types its value, as an instance's does (below);
            // a Dataset class is given its data where it is used, so only a
            // DataSource's — which arrives later — may be null
            const doc = this.docTypeOf(el);
            if (doc !== null)
                members.push(`  value: ${doc}${this.isDataSource(el) ? " | null" : ""};`);
            const refusal = this.docTypeOf(el, "errorSchema");
            if (refusal !== null)
                members.push(`  readonly errorBody: ${refusal} | null;`);
            if (members.length > 0)
                this.classExtras.set(el.tag, members);
            this.instType.set(el, el.tag);
            return el.tag;
        }
        // An instance's children include its TAG class's body children (if the tag
        // is a user class): union them in. A tag whose class is not yet processed
        // (forward reference) but does declare children falls to mixed → `any[]`.
        const inherited = this.classChildTypes.get(el.tag);
        const unresolved = inherited === undefined && this.classHasChildren.get(el.tag) === true;
        if (inherited !== undefined)
            for (const t of inherited)
                childTypes.add(t);
        if (childTypes.size > 0 || unresolved) {
            // Exact only for VIEW children: the root declares `children: View[]`, so a
            // faceless child list (a Font's Faces, a node's clocks) typed exactly would
            // be an incompatible override — and the instance would stop being its tag
            // (`fontFamily = { app.brand }` refused). Those widen to `any[]`.
            const only = [...childTypes][0];
            const onlyTag = this.synthTags.get(only) ?? only;
            const viewChild = this.schemas[onlyTag] !== undefined && descendsFrom(this.schemas[onlyTag], "View");
            const exact = !unresolved && childTypes.size === 1 && viewChild;
            members.push(`  readonly children: ${exact ? `${[...childTypes][0]}[]` : "any[]"};`);
        }
        for (const d of el.decls) {
            // A declared attribute may be typed by a CLASS CLASS (`w: Menu = null`),
            // not only by the value vocabulary — same fallback program-schema's
            // checkDecl makes, or this path would silently under-report the slot as
            // `any` and a typo through it would compile.
            const isC = (n) => this.schemas[n] !== undefined || this.classHasChildren.has(n);
            const isShape = (n) => this.shapeNames.has(n);
            const arrayOf = (n) => n.endsWith("[]") && (declaredType(n.slice(0, -2)) !== null || isC(n.slice(0, -2)) || isShape(n.slice(0, -2)) || arrayOf(n.slice(0, -2)) !== null)
                ? { kind: "array", of: n.slice(0, -2) } : null;
            // THE SAME resolver checkDecl uses — see resolveWrittenType's note. These
            // were separate copies until a literal union taught to one and not the
            // other made every assignment report "read-only" (2026-09-04).
            const t = resolveWrittenType(d.type, isC, isShape);
            // A color with a concrete (non-null) default is non-null (see memberSig):
            // nullable only where it means inherit/absent (`= null` or no default).
            const nonNullColor = t !== null && t.kind === "color" && d.def !== null && !(d.def.kind === "ident" && d.def.name === "null");
            if (t === null)
                members.push(`  readonly ${d.name}: any;`); // outside the declarable vocabulary — under-report
            else if (d.readOnly)
                members.push(`  readonly ${d.name}: ${t.kind === "length" || nonNullColor ? "number" : tsType(t)};`);
            else
                members.push(...memberSig(d.name, t, nonNullColor));
        }
        for (const m of el.methods) {
            // Same rule as scaffold's methodSig, for an INLINE element's synthesized
            // type: a written type is emitted and REQUIRED, a bare parameter stays
            // optional `any`. Both sites must agree or a method checks differently
            // depending on whether it sits in a `class` or in the tree.
            const ps = m.params.map((prm, i) => {
                const t = prm.type === undefined ? null : signatureTsType(prm.type, (n) => this.schemas[n] !== undefined || this.shapeNames.has(n), prm.nullable === true);
                // See scaffold's methodSig: a parameter is optional only while nothing
                // REQUIRED follows it (TypeScript's TS1016).
                const req = (q) => q.type !== undefined && q.nullable !== true;
                const omittable = !req(prm) && !m.params.slice(i + 1).some(req);
                if (t === null)
                    return `${prm.name}${omittable ? "?" : ""}: any`;
                return `${prm.name}${omittable ? "?" : ""}: ${t}`;
            }).join(", ");
            const ret = m.returns === undefined ? "any" : (signatureTsType(m.returns, (n) => this.schemas[n] !== undefined || this.shapeNames.has(n), m.returnsNullable === true) ?? "any");
            members.push(`  ${m.name}(${ps}): ${ret};`);
            for (const prm of m.params)
                if (prm.type !== undefined)
                    this.signatureTypeNames.push(prm.type);
            if (m.returns !== undefined)
                this.signatureTypeNames.push(m.returns);
        }
        // TYPED DATASET VALUE (typed data, 2026-09-01): a Dataset/DataSource
        // element with a resolved `schema =` narrows its `.value` to the document
        // type — `app.nest.value.tasks` is `Task[]` to every body and method, so
        // the `as Task[]` coercion tax is retired at its source. A named form
        // projects the NAME; the inline literal projects structurally.
        // A DataSource has no document until a fetch lands, so its value may be null;
        // a Dataset with a literal body or a `contents` constraint always has one.
        const doc = this.docTypeOf(el);
        if (doc !== null)
            members.push(`  value: ${doc}${this.valueAlwaysHeld(el) ? "" : " | null"};`);
        // a refusal's declared shape types what the server said, as `schema` types the value
        const refusal = this.docTypeOf(el, "errorSchema");
        if (refusal !== null)
            members.push(`  readonly errorBody: ${refusal} | null;`);
        if (members.length === 0) {
            this.instType.set(el, el.tag);
            return el.tag;
        }
        const name = `_E${this.typeCounter++}`;
        // exported: the check-blocks run in `namespace $P`, and the scaffold names it there
        this.lines.push(`export declare class ${name} extends ${el.tag} {`);
        for (const line of members) {
            this.lines.push(line);
            const m = /^ {2}([a-zA-Z_$][\w$]*)[(<]/.exec(line);
            const src = m === null ? undefined : el.methods.find((x) => x.name === m[1]);
            if (src !== undefined)
                this.memberPos.set(this.lines.length, { pos: src.pos, name: src.name, tag: el.tag });
        }
        this.lines.push(`}`);
        this.instType.set(el, name);
        return name;
    }
    /** Does this dataset always hold a value? A DataSource has none until a
     *  fetch lands; a Dataset with a literal body or a `contents` constraint
     *  always has one. */
    valueAlwaysHeld(el) {
        return !this.isDataSource(el) && (el.raw !== undefined || el.attrs.some((a) => a.name === "contents"));
    }
    isDataSource(el) {
        return el.tag === "DataSource" || (this.schemas[el.tag] !== undefined && descendsFrom(this.schemas[el.tag], "DataSource"));
    }
    /** WRITTEN TYPES, checked by TypeScript where the author wrote them — a
     *  class's or an instance's. A declaration's type outside Declare's
     *  vocabulary (`Map<string, Row>`) gets one probe line naming it, and so does
     *  a method's parameter or return type; a plain literal default — a number,
     *  a string, a boolean, null, a list of them — is checked against its type.
     *  An error on a probe line is reported at the written type (declTypePos).
     *  Declare's own literal forms (#hex, bare tokens, percents) are read by the
     *  slot's coercion, which reports its own mismatches; and a `null` default
     *  on one of Declare's own types is that type's rule (an `array` slot admits
     *  it), on a TypeScript type TypeScript's. */
    probeTypes(el) {
        const isC = (n) => this.schemas[n] !== undefined || this.classHasChildren.has(n);
        const isShape = (n) => this.shapeNames.has(n);
        // (a parameter's `?` is its own nullability; the names are the type's)
        const probe = (written, pos) => {
            const t = resolveWrittenType(written.replace(/\?$/, ""), isC, isShape);
            if (t === null || !((t.kind === "object" && t.written !== undefined) || t.kind === "fn"))
                return;
            // (`this`, the object's own class, is named here: a probe stands outside any class)
            const cls = this.instType.get(el) ?? el.tag;
            this.lines.push(`type _D${this.typeCounter++} = ${tsType(t).replace(/(?<![\w$.])this(?![\w$])/g, cls)};`);
            this.declTypePos.set(this.lines.length, { pos, written });
        };
        for (const d of el.decls) {
            probe(d.type, d.typePos);
            const t = resolveWrittenType(d.type, isC, isShape);
            const plain = t === null || d.def === null ? undefined : plainLiteralText(d.def);
            if (plain !== undefined && !(plain === "null" && !(t.kind === "object" && t.written !== undefined))) {
                this.lines.push(`const _V${this.typeCounter++}: ${tsType(t)} = ${plain};`);
                this.declTypePos.set(this.lines.length, { pos: d.def.pos, written: d.type, isDefault: true });
            }
        }
        for (const m of el.methods) {
            for (const p of m.params)
                if (p.type !== undefined)
                    probe(p.type, p.typePos ?? m.pos);
            if (m.returns !== undefined)
                probe(m.returns, m.returnsPos ?? m.pos);
        }
    }
    /** The DOCUMENT type text a Dataset element's resolved `schema =` declares
     *  (`{ cols: Col[] }`, `TaskDoc`, `Task[]`), or null. Feeds two walls: the
     *  `.value` narrowing (readers) and the `contents` slot annotation below
     *  (the producer) — one declaration, both ends of a derived dataset. */
    docTypeOf(el, attr = "schema") {
        const dsSchema = this.schemas[el.tag];
        if (dsSchema === undefined || (el.tag !== "Dataset" && !descendsFrom(dsSchema, "Dataset")))
            return null;
        const sa = el.attrs.find((a) => a.name === attr && a.value.kind === "schema");
        if (sa === undefined || sa.value.kind !== "schema")
            return null;
        const v = sa.value;
        return v.refName !== undefined
            ? (v.arrayRoot === true ? `${v.refName}[]` : v.refName)
            : (v.arrayRoot === true ? `${shapeObjectText(v.shape)}[]` : shapeObjectText(v.shape));
    }
    /** Pass 2 — emit a check-block per `{ }` body. `classBody` marks a walk
     *  rooted at a class declaration's body (its root-level `parent` is typed
     *  `View`: an instance mounts under SOME view, statically unknowable — while
     *  the main tree's root is the App, whose parent truly is null). */
    /** `datapath = { … }` bodies that are LITERALS (typecheckBodies reports them). */
    literalPaths = [];
    /** Does a datapath's body only name an attribute of the program's that is declared holding a
     *  plain list or record (`datapath = { app.items }`, `items: any[] = { [ … ] }`)? Asked where
     *  the tree is in hand up to the App. */
    namesPlainList(src, levels, classBody) {
        // (names are resolved by now: `app.items` reads `this.$root.items`)
        const m = /^\s*(this\.\$root|this)\s*\.\s*([A-Za-z_]\w*)\s*$/.exec(src);
        if (m === null || classBody)
            return false;
        const at = m[1] === "this" ? levels.slice(0, 1) : levels.slice(-1);
        const d = at.map((el) => el.decls.find((x) => x.name === m[2])).find((x) => x !== undefined);
        return d !== undefined && d.def !== null && (d.def.kind === "list" || (d.def.kind === "code" && isFreshValue(d.def.src)));
    }
    walkElement(el, ancestors, classBody) {
        const levels = [el, ...ancestors];
        // A State placed in a tree is transparent where the runtime runs its
        // contents on the view (compile.ts resolveElement says why): an override
        // value checks as the view's — `this` the view, against the view's slot —
        // and its children walk with the view as their scope.
        const ss = this.schemas[el.tag];
        const state = ancestors.length > 0 && (el.tag === "State" || (ss !== undefined && descendsFrom(ss, "State")));
        const ownSlot = (name) => {
            for (let s = ss ?? this.schemas.State ?? null; s !== null && s.name !== "Node"; s = s.base)
                if (Object.hasOwn(s.attrs, name))
                    return true;
            return el.decls.some((d) => d.name === name);
        };
        for (const a of el.attrs) {
            if (state && a.value.kind === "code" && !ownSlot(a.name)) {
                this.emit(a.value.src, a.value.pos, a.name, tsSlotType(this.schemas, ancestors[0].tag, a.name), ancestors, true, [], classBody, a.value);
                continue;
            }
            if (a.value.kind === "code" && a.name === "datapath" && (isFreshValue(a.value.src) || this.namesPlainList(a.value.src, levels, classBody)))
                this.literalPaths.push(a.value.pos);
            if (a.value.kind === "code") {
                // THE PRODUCER'S WALL (typed data, 2026-09-02): on a schema'd derived
                // dataset, `contents` is checked against the DOCUMENT type — the
                // compiler guards data the program constructs, the runtime guards
                // data it doesn't. (An `any`-returning helper silences this, as any
                // `any` does; a typed signature — `buildCols() -> Board` — closes
                // the chain end to end.)
                const slotType = a.name === "contents" ? (this.docTypeOf(el) ?? tsSlotType(this.schemas, el.tag, a.name)) : tsSlotType(this.schemas, el.tag, a.name);
                this.emit(a.value.src, a.value.pos, a.name, slotType, levels, true, [], classBody, a.value, a.shorthand === true ? a.place ?? null : null);
            }
        }
        for (const d of el.decls) {
            if (d.def?.kind === "code") {
                // A declaration-default binding checks against the DECL's own declared
                // type (the tag schema does not carry an inline decl) — resolved as
                // the declaration itself is, so a TypeScript type checks its default.
                const t = resolveWrittenType(d.type, (n) => this.schemas[n] !== undefined || this.classHasChildren.has(n), (n) => this.shapeNames.has(n));
                this.emit(d.def.src, d.def.pos, d.name, t === null ? "unknown" : tsType(t), levels, true, [], classBody, d.def);
            }
        }
        for (const m of el.methods)
            this.emit(m.body, m.bodyPos, null, null, levels, false, m.params, classBody, m);
        for (const child of el.children)
            this.walkElement(child, state ? ancestors : levels, classBody);
    }
    /** `slot`/`slotTs` are the slot's name and TS type (an expression body
     *  checks against it), null for a method. `params` are a method's parameters
     *  — declared in the check-block header (typed `any`; the grammar carries no
     *  written types), so a handler body's `e.x` resolves instead of failing as
     *  an unknown name. `brace` is the `{` position; the body starts on its
     *  line. */
    emit(src, brace, slot, slotTs, levels, expression, params, classBody, owner, shorthand = null) {
        // A body that still embeds a datapath island is not TypeScript — compile()
        // lowers islands before this phase, so this only guards a caller handing
        // in un-resolved source; skipped, never misparsed.
        if (fillDatapaths(src) !== src)
            return;
        // `array` and `object` mean in a cast what they mean in a declaration: a list
        // or a record of no declared shape. Same length, so no position moves
        src = src.replace(/(?<![\w$.])as(\s+)array(?![\w$])/g, "as$1any[]").replace(/(?<![\w$.])as(\s+)object(?![\w$])/g, "as$1any   ");
        const ty = (el) => this.instType.get(el) ?? el.tag;
        const self = ty(levels[0]);
        // The runtime `parent` is the nearest ancestor that IS a view: a non-View
        // wrapper's children reparent to its owner (a State's children mount onto
        // the state's host view when it applies), so the static tree parent is
        // skipped when its tag does not descend from View. No view ancestor at
        // all → a class root (`View` — an instance mounts under SOME view) or the
        // main root (truly `null` — the App has no parent).
        let parent = classBody ? "View" : "null";
        for (let i = 1; i < levels.length; i++) {
            const s = this.schemas[levels[i].tag];
            if (s === undefined || descendsFrom(s, "View")) {
                parent = ty(levels[i]);
                break;
            }
        }
        const root = ty(levels[levels.length - 1]);
        const inst = (t) => `(undefined as unknown as ${t})`;
        // A parameter's WRITTEN type is what makes the body check: `f(v: number)`
        // gives `v.toUpperCase()` a TS2339 here. A bare parameter stays `any` —
        // the under-report constraints.md §2 names, and the reason a bare
        // parameter also blinds dep-extraction to every read through it.
        const paramTs = (p) => ((p.type === undefined ? null : signatureTsType(p.type, (n) => this.schemas[n] !== undefined || this.shapeNames.has(n), p.nullable === true)) ?? "any")
            .replace(/(?<![\w$.])this(?![\w$])/g, self);
        // A method body's `super.name(…)` arrives here as `$base.name(…)` (the
        // super rule, compile.ts): `$base` is typed as what super reaches — a
        // class body's BASE class, any other element's own class — so the call
        // checks against the base method's real signature.
        const baseName = expression ? null
            : (classBody && levels.length === 1 ? (this.schemas[levels[0].tag]?.base?.name ?? "Node") : levels[0].tag);
        const baseTs = baseName;
        const baseSig = baseTs === null ? "" : `, $base: ${baseTs}`;
        const baseArg = baseTs === null ? "" : `, undefined as any`;
        const paramSig = params.map((p) => `, ${p.name}: ${paramTs(p)}`).join("");
        const paramArgs = params.map(() => `, undefined as any`).join("");
        // A DataSource's own onLoad runs when its value has landed: there, the
        // value is not null.
        const loaded = !expression && slot === null && owner instanceof Object && owner.name === "onLoad" && this.isDataSource(levels[0]);
        const selfTs = loaded ? `${self} & { value: NonNullable<${self}["value"]> }` : self;
        // A `:path` read is its schema's type (schema-check.ts pathReadTypes): `this` carries one
        // `$data` signature per path the body reads, ahead of the scaffold's own (`any`), so the
        // read is typed where it stands — in the header line, and the body's text is untouched
        const reads = PATH_TYPES.get(owner) ?? [];
        const thisTs0 = reads.length === 0 ? selfTs
            : `{ ${reads.map((r) => `$data(path: readonly ${r.text.slice("this.$data(".length, -1)}): ${r.type};`).join(" ")} } & ${selfTs}`;
        // `@name` here: what it can find above this body (the untyped copies keep the declared types)
        const atSigs = this.inferring !== null ? "" : this.atSignatures(src, levels);
        const thisTs = atSigs === "" ? thisTs0 : `${atSigs} & ${thisTs0}`;
        const header = `(function (this: ${thisTs}, parent: ${parent}, classroot: ${root}${baseSig}${paramSig}) {`;
        const footer = `}).call(${inst(thisTs)}, ${inst(parent)}, ${inst(root)}${baseArg}${paramArgs});`;
        // Emit the body verbatim across its own lines, so a diagnostic line maps
        // straight back. The body opens on `brace.line` (just after `{`).
        const bodyLines = src.split("\n");
        const id = `_c${this.counter++}`;
        const blockStart = this.lines.length + 1;
        let bodyStart;
        if (expression) {
            // `const _cN: T = (function(): T { return (` … body lines … `); }).call(…);`
            // The slot type is ALSO the function's return type, so the body is
            // contextually typed: `[4, 0, 4, 0]` under a `?:` reads as a Radius tuple
            // rather than widening to number[] and failing the const's assignment
            // afterwards. Same for a literal-union slot's string branches.
            // a slot whose nothing is null (`T?`) also takes `?.`'s undefined: it stores null
            const takesTs = slotTs !== null && /\| null$/.test(slotTs) ? `${slotTs} | undefined` : slotTs;
            // …which the emitted body turns to null (compile.ts, the strip pass)
            if (takesTs !== slotTs)
                owner.$nullsUndefined = true;
            const typedHeader = takesTs === null ? header : header.replace(/\) \{$/, `): ${takesTs} {`);
            this.lines.push(this.inferring !== null ? `const ${this.inferring} = ${header} return (` : `const ${id}: ${takesTs ?? "unknown"} = ${typedHeader} return (`);
            bodyStart = this.lines.length + 1;
            this.lines.push(...bodyLines);
            this.lines.push(`); ${footer}`);
        }
        else {
            // A method's body checks against its return type, as an expression body
            // checks against its slot: the declared `-> Ret`, or — where the method
            // omits it or declares only `any`/`array`/`object` — what the method it
            // overrides declares (an override cannot loosen the base's contract).
            // (`-> this`, the object's own class: in a standalone check function the class is named)
            const ret0 = slot === null ? this.methodReturnTs(owner, baseTs) : null;
            const ret = ret0 === null ? null : ret0.replace(/(?<![\w$.])this(?![\w$])/g, self);
            this.lines.push(ret === null ? header : header.replace(/\) \{$/, `): ${ret} {`));
            bodyStart = this.lines.length + 1;
            this.lines.push(...bodyLines);
            this.lines.push(footer);
        }
        if (this.inferring !== null)
            return;
        this.units.push({
            owner,
            src,
            braceOffset: brace.offset,
            rewrites: bodyRewrites.get(owner) ?? [],
            blockStart,
            blockEnd: this.lines.length,
            bodyStart,
            origStartLine: brace.line,
            origStartCol: brace.col,
            lineCount: bodyLines.length,
            tag: levels[0].tag,
            slot,
            slotTs,
            shorthand,
            declaresAbove: (name) => {
                for (const l of levels.slice(1, -1)) {
                    const sc = this.schemas[l.tag];
                    if (l.decls.some((d) => d.name === name) || (sc !== undefined && attrType(sc, name) !== null))
                        return l.tag;
                }
                return null;
            },
            heldInRoot: (name) => {
                const top = levels[levels.length - 1];
                const held = childPath("", name, top);
                return held === null ? null : `${classBody ? "classroot" : "app"}.${held}`;
            },
        });
    }
    /** The return type a method body checks against (see emit), or null for
     *  none: its own written return type unless that is a loose one, else the
     *  overridden method's, read from the base class by TypeScript itself (a
     *  base without the method, or one that declares no return, yields `any`). */
    methodReturnTs(owner, baseTs) {
        const m = owner;
        if (typeof m.name !== "string" || typeof m.body !== "string")
            return null;
        const own = m.returns === undefined ? null
            : signatureTsType(m.returns, (n) => this.schemas[n] !== undefined || this.shapeNames.has(n), m.returnsNullable === true);
        if (own !== null && !LOOSE_RETURNS.has(own.replace(/ \| null$/, "")))
            return own;
        if (baseTs === null)
            return own;
        const base = `(${baseTs} extends { ${m.name}(...a: any[]): infer R } ? R : any)`;
        // an override that writes no return type may return nothing (`fetch() {
        // …; super.fetch() }`); what it does return still meets the base's type
        if (own === null)
            return `${base} | void`;
        // a loose own type that admits null keeps admitting it
        return own.endsWith(" | null") ? `${base} | null` : base;
    }
    /** Synthesized type name (`_E<n>`) → the tag it widens — so a diagnostic can
     *  translate internal names back to the language's vocabulary before a user
     *  (or a model) ever sees them. */
    get synthTags() {
        const m = new Map();
        for (const [el, name] of this.instType)
            if (name !== el.tag)
                m.set(name, el.tag);
        return m;
    }
    /** Synthesized instance-type name → its ELEMENT — the L-21 oracle's bridge:
     *  an `_E<n>`-typed receiver resolves to that element's own method (by its
     *  body's brace position), else falls to its tag's class chain. */
    get instElements() {
        const m = new Map();
        for (const [el, name] of this.instType)
            if (name !== el.tag)
                m.set(name, el);
        return m;
    }
    /** The block whose case-file span contains `line`, or null. */
    unitAt(line) {
        for (const u of this.units) {
            if (line >= u.blockStart && line <= u.blockEnd)
                return u;
        }
        return null;
    }
}
/** Written return types that state no contract of their own: an override
 *  declaring one is checked against the base's return type instead. */
const LOOSE_RETURNS = new Set(["any", "any[]", "unknown"]);
/** A slot's TypeScript type, resolved through the schema chain (the value
 *  check's teeth). Unknown slots — a typo — fall to `unknown`; the TS2339 that
 *  names the missing property is the real report. */
function tsSlotType(schemas, tag, slot) {
    const schema = schemas[tag];
    if (schema === undefined)
        return "unknown";
    // A built-in provided value set on a view that does not read it itself —
    // `textStyles` or `theme` on a container, for its subtree — is typed as the
    // classes that read it declare it (compile.ts slotTypeOf, the same rule).
    const t = attrType(schema, slot) ?? (BUILTIN_PROVIDED.has(slot) ? providedType(slot) : null);
    if (t === null)
        return "unknown";
    // The check-block annotates the slot with its WRITE type, and a cursor
    // slot's write side accepts a place-bearing VALUE (`datapath = { d.value }`
    // — toCursor's contract; scaffold memberSig carries the same asymmetry).
    if (t.kind === "cursor")
        return "DataCursor | object | null";
    return tsType(t);
}
function providedType(slot) {
    for (const sc of [SCHEMAS.Text, ...Object.values(SCHEMAS)]) {
        const t = sc === undefined ? null : attrType(sc, slot);
        if (t !== null)
            return t;
    }
    return null;
}
// ── The standard-library provider (the ONE host seam) ────────────────────────
// tsc needs the ES `lib.*.d.ts` declaration files (data, not code — the typed
// surface of the JS standard library). WHERE they come from is the only
// host-specific fact in this module: Node reads them from disk beside the
// `typescript` package (compile-node.ts registers that provider at load);
// the browser bundle EMBEDS the es2022 closure (~52 KB gz) and registers it at
// bundle init (tools/internal/build-compiler.mjs) — which is what makes `typecheck` a
// real flag in the browser and the worker, not a Node-only capability. A
// typecheck attempted with NO provider registered throws loudly (a wiring bug
// must never degrade into silently-unchecked code).
let libProvider = null;
/** The standard library the bodies are checked against. */
const LIB_FILE = "lib.es2022.d.ts";
/** Is `src` — a `{ }` body — a literal value: an array, an object, a string, a
 *  number, a boolean, or a template with nothing interpolated (parentheses
 *  unwrapped)? Parsed, not pattern-matched: `[app.d.value][0]` is an element
 *  access, not a literal. */
/** A value made as it is written, which no Dataset can hold: a literal list or record, or a list
 *  made from another (`rows.filter(…)`). */
function isFreshValue(src) {
    if (isLiteralExpression(src))
        return true;
    const sf = ts.createSourceFile("e.ts", `(${src}\n)`, ts.ScriptTarget.ES2022, false);
    const st = sf.statements[0];
    let e = st !== undefined && ts.isExpressionStatement(st) && sf.statements.length === 1 ? st.expression : null;
    while (e !== null && ts.isParenthesizedExpression(e))
        e = e.expression;
    return e !== null && ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && /^(map|filter|flatMap)$/.test(e.expression.name.text)
        && e.arguments.length > 0 && ts.isArrowFunction(e.arguments[0]);
}
function isLiteralExpression(src) {
    const sf = ts.createSourceFile("literal.ts", `(${src}\n)`, ts.ScriptTarget.ES2022, false);
    const st = sf.statements[0];
    if (sf.statements.length !== 1 || st === undefined || !ts.isExpressionStatement(st))
        return false;
    let e = st.expression;
    while (ts.isParenthesizedExpression(e))
        e = e.expression;
    return ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e) || ts.isStringLiteral(e) || ts.isNumericLiteral(e)
        || ts.isNoSubstitutionTemplateLiteral(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword;
}
/** Every name the standard library the bodies are checked against declares at
 *  its top level: the lib file that declares it, and whether it is a VALUE
 *  (`Map`, `Date`, `parseInt` — what a body's bare name is at run time, the JS
 *  global) or a type alone (`Pick`, `Record`, `Iterator`). Read off the
 *  library's own syntax trees, following its `/// <reference lib>`s from the
 *  one the check loads (no list to keep). Cached: the library does not change
 *  in a run. Empty while no library is registered. */
let LIB_GLOBALS = null;
function libGlobals() {
    if (LIB_GLOBALS !== null)
        return LIB_GLOBALS;
    const out = new Map();
    if (libProvider === null)
        return out;
    const queue = [LIB_FILE];
    const seen = new Set();
    while (queue.length > 0) {
        const file = queue.shift();
        if (seen.has(file))
            continue;
        seen.add(file);
        const text = libProvider(file);
        if (text === undefined)
            continue;
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, false);
        for (const ref of sf.libReferenceDirectives)
            queue.push(`lib.${ref.fileName.toLowerCase()}.d.ts`);
        for (const st of sf.statements) {
            const names = [];
            if (ts.isVariableStatement(st)) {
                for (const d of st.declarationList.declarations)
                    if (ts.isIdentifier(d.name))
                        names.push([d.name.text, true]);
            }
            else if ((ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isClassDeclaration(st) || ts.isFunctionDeclaration(st) || ts.isEnumDeclaration(st) || ts.isModuleDeclaration(st)) && st.name !== undefined && ts.isIdentifier(st.name)) {
                names.push([st.name.text, !(ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st))]);
            }
            for (const [n, value] of names) {
                const had = out.get(n);
                if (had === undefined)
                    out.set(n, { file, value });
                else if (value && !had.value) {
                    had.value = true;
                    had.file = file;
                } // the file that declares the value
            }
        }
    }
    LIB_GLOBALS = out;
    return out;
}
/** Register where `lib.*.d.ts` texts come from (Node: disk; browser: embedded).
 *  Consulted lazily, only when a typecheck actually runs. */
export function provideLib(provider) {
    libProvider = provider;
}
/** Run stock tsc over the scaffold + the case file in an in-memory host (libs
 *  via the registered provider), under `strict`. Returns the case file's
 *  diagnostics. */
function runTsc(scaffold, caseSrc) {
    // The check-blocks run inside `namespace $P`, beside the program's classes and
    // schemas (scaffold.ts), so a program name shadows a library type of the same
    // name. The opening shares line 1, which is never a body's (a body follows its
    // header), so lines and body columns map unchanged.
    const files = { "scaffold.ts": scaffold, "case.ts": `namespace $P { ${caseSrc}\n}` };
    // A lib request may arrive as a bare name or prefixed by the default-lib
    // location ("./lib.es2021.d.ts") — normalize to the basename for the provider.
    const lib = (name) => {
        if (libProvider === null)
            throw new Error("typecheck: no lib.d.ts provider registered (provideLib) — the host wiring is broken");
        const base = name.split("/").pop() ?? name;
        return base.startsWith("lib.") && base.endsWith(".d.ts") ? libProvider(base) : undefined;
    };
    const readFile = (name) => (Object.hasOwn(files, name) ? files[name] : lib(name));
    const options = {
        strict: true, // strictBindCallApply — the check-block shape depends on it
        target: ts.ScriptTarget.ES2022,
        lib: [LIB_FILE], // ES only — no DOM globals to collide with Text / Image
        skipLibCheck: true,
        noEmit: true,
        types: [],
    };
    const host = {
        getSourceFile: (name, target) => {
            const text = readFile(name);
            return text === undefined ? undefined : ts.createSourceFile(name, text, target, true);
        },
        getDefaultLibFileName: (o) => ts.getDefaultLibFileName(o),
        getDefaultLibLocation: () => "",
        writeFile: () => { },
        getCurrentDirectory: () => "/",
        getDirectories: () => [],
        fileExists: (name) => Object.hasOwn(files, name) || lib(name) !== undefined,
        readFile,
        getCanonicalFileName: (n) => n,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => "\n",
        directoryExists: () => true,
        realpath: (n) => n,
    };
    const program = ts.createProgram(["scaffold.ts", "case.ts"], options, host);
    const sf = program.getSourceFile("case.ts");
    if (sf === undefined)
        return { diags: [], program };
    const diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf), ...childByNameDiags(ts, program, sf)]
        .filter((d) => !UNSATISFIABLE.has(d.code) || writtenMemberMissing(d))
        .map((d) => {
        const lc = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
        // arithmetic on a color: the operand's type says so, and the message names Color's operations
        let colorOperand = false;
        if ((d.code === 2362 || d.code === 2363) && d.file !== undefined && d.start !== undefined) {
            const find = (n) => n.getStart(sf) === d.start && n.end === d.start + (d.length ?? 0) ? n : ts.forEachChild(n, (c) => (c.pos <= d.start && c.end >= d.start ? find(c) : undefined));
            const node = find(sf);
            if (node !== undefined) {
                const t = program.getTypeChecker().getTypeAtLocation(node);
                colorOperand = (t.isUnion() ? t.types : [t]).some((p) => (p.flags & ts.TypeFlags.TemplateLiteral) !== 0 && p.texts?.[0] === "#");
            }
        }
        return {
            ...(colorOperand ? { colorOperand: true } : {}),
            code: d.code,
            message: ts.flattenDiagnosticMessageText(d.messageText, "\n").replace(/\$P\./g, ""), // the namespace is the scaffold's, not the author's
            line: lc ? lc.line + 1 : 0,
            character: lc ? lc.character : 0, // 0-based, within that case-file line
        };
    });
    return { diags, program };
}
/** TS's implicit-`any` family: each of these demands a WRITTEN type annotation
 *  on a BINDING — and while a `{ }` body may carry expression-level type syntax
 *  (`as`/`satisfies`, checked then stripped), the language keeps parameter
 *  lists and declarations annotation-free, so on correct code the demand is
 *  unsatisfiable and the diagnostic a guaranteed false positive
 *  (`const c = (x, y) => …` in a method body). They
 *  are SUPPRESSED at the report, not via `noImplicitAny: false` — the flag
 *  also changes INFERENCE (`const a = []` becomes `never[]` instead of an
 *  evolving array, spraying downstream ghosts on every later push), and the
 *  inference must stay stock. Filtering the report keeps checking and
 *  inference intact and drops only the unactionable demands. */
/** A CHILD NAMED AT RUN TIME — `form[name].width`, `name` a string. TypeScript
 *  gives `form[name]` no type (no type says which member a string names), so
 *  what is done with it would go unchecked. But the view's children are known:
 *  what is read off it must be something EVERY child has, and a member one of
 *  them lacks is said here, naming them. (A name with a type that says which —
 *  `"alpha" | "beta"` — is checked by TypeScript itself, exactly.) */
const CHILD_BY_NAME = 90053;
function childByNameDiags(ts, program, sf) {
    const checker = program.getTypeChecker();
    const viewSym = checker.resolveName("View", sf, ts.SymbolFlags.Class, false);
    if (viewSym === undefined)
        return [];
    const viewType = checker.getDeclaredTypeOfSymbol(viewSym);
    const out = [];
    const visit = (n) => {
        if (ts.isPropertyAccessExpression(n) && ts.isElementAccessExpression(n.expression)) {
            const ea = n.expression;
            const key = checker.getTypeAtLocation(ea.argumentExpression);
            const plainString = (key.flags & ts.TypeFlags.String) !== 0;
            if (plainString) {
                const holder = checker.getTypeAtLocation(ea.expression);
                const children = checker.getPropertiesOfType(holder).filter((p) => {
                    if (checker.getPropertyOfType(viewType, p.name) !== undefined)
                        return false;
                    const t = checker.getTypeOfSymbolAtLocation(p, ea);
                    return (t.flags & ts.TypeFlags.Any) === 0 && checker.isTypeAssignableTo(t, viewType);
                });
                const want = n.name.text;
                const lacking = children.filter((c) => checker.getPropertyOfType(checker.getTypeOfSymbolAtLocation(c, ea), want) === undefined);
                if (children.length > 0 && lacking.length > 0) {
                    out.push({
                        file: sf, start: n.name.getStart(sf), length: n.name.getWidth(sf), category: ts.DiagnosticCategory.Error, code: CHILD_BY_NAME,
                        messageText: `'${want}' is not something every child of ${ea.expression.getText(sf).replace(/^this\.\$root\./, "app.")} has — a name known only at run time may be any of them, and ${lacking.map((c) => c.name).join(", ")} ${lacking.length === 1 ? "has" : "have"} no '${want}'. Narrow the name's type to the children that do ("a" | "b"), or test which child it is first`,
                    });
                }
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}
/** A member named by a WRITTEN string — `form["beta"]` — that the view does not
 *  have: TypeScript files it with the implicit-any family (7053), but it is the
 *  same mistake as a misspelled path, and is reported as one. A name computed at
 *  run time stays unchecked: no type says which children a string will name. */
function writtenMemberMissing(d) {
    if (d.code !== 7053)
        return false;
    const text = typeof d.messageText === "string" ? d.messageText : d.messageText.messageText;
    return /^Element implicitly has an 'any' type because expression of type '"[^"]*"' can't be used to index/.test(text);
}
const UNSATISFIABLE = new Set([
    7005, 7006, 7008, 7009, 7010, 7011, 7015, 7017, 7018, 7019, 7022, 7023, 7024, 7031, 7033, 7034, 7051, 7053,
]);
// ── line arithmetic on the original source ───────────────────────────────────
function lineStarts(src) {
    const starts = [0];
    for (let i = 0; i < src.length; i++)
        if (src[i] === "\n")
            starts.push(i + 1);
    return starts;
}
/** A script block's source made scaffold-safe: every `import` declaration is
 *  replaced (same length is NOT needed — the ambient copy carries no positions)
 *  by `declare const <name>: any;` per value binding it introduces. */
function ambientScript(src) {
    let sf;
    try {
        sf = ts.createSourceFile("s.ts", src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
    }
    catch {
        return src;
    }
    const edits = [];
    for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st))
            continue;
        const names = [];
        const c = st.importClause;
        if (c !== undefined && !c.isTypeOnly) {
            if (c.name !== undefined)
                names.push(c.name.text);
            const b = c.namedBindings;
            if (b !== undefined) {
                if (ts.isNamespaceImport(b))
                    names.push(b.name.text);
                else
                    for (const s of b.elements)
                        if (!s.isTypeOnly)
                            names.push(s.name.text);
            }
        }
        edits.push({ start: st.getStart(sf), end: st.end, text: names.map((n) => `declare const ${n}: any;`).join(" ") });
    }
    let out = src;
    for (const e of edits.sort((a, b) => b.start - a.start))
        out = out.slice(0, e.start) + e.text + out.slice(e.end);
    return out;
}
/** A script's type declarations scoped away from the scaffold's classes:
 *  each top-level `type`/`interface` named like a class in `schemas` is renamed
 *  `<name>$script` in this script's text — its declaration and every type
 *  reference to it — unless `own` holds the name, which is reported through
 *  `clash` and left as written. */
function scopeScriptTypes(src, schemas, own, clash) {
    let sf;
    try {
        sf = ts.createSourceFile("s.ts", src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
    }
    catch {
        return src;
    }
    const renamed = new Set();
    for (const st of sf.statements) {
        if (!ts.isTypeAliasDeclaration(st) && !ts.isInterfaceDeclaration(st))
            continue;
        const name = st.name.text;
        if (!Object.hasOwn(schemas, name))
            continue;
        if (own.has(name))
            clash(name);
        else
            renamed.add(name);
    }
    if (renamed.size === 0)
        return src;
    const edits = [];
    const visit = (n) => {
        if (ts.isIdentifier(n) && renamed.has(n.text)) {
            const p = n.parent;
            const isType = ((ts.isTypeAliasDeclaration(p) || ts.isInterfaceDeclaration(p)) && p.name === n)
                || (ts.isTypeReferenceNode(p) && p.typeName === n)
                || (ts.isExpressionWithTypeArguments(p) && p.expression === n && ts.isHeritageClause(p.parent) && ts.isInterfaceDeclaration(p.parent.parent));
            if (isType)
                edits.push([n.getStart(sf), n.end]);
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    let out = src;
    for (const [a, b] of edits.sort((x, y) => y[0] - x[0]))
        out = out.slice(0, a) + out.slice(a, b) + "$script" + out.slice(b);
    return out;
}
/** The position of a source offset. */
function offsetPos(offset, starts) {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset)
            lo = mid;
        else
            hi = mid - 1;
    }
    return { line: lo + 1, col: offset - starts[lo] + 1, offset };
}
/** Each rewritten body's rewrites, keyed by the body's owner (an attribute's
 *  code value, a declaration's default, a method) — recorded as compile()
 *  applies them, so a diagnostic in the rewritten text is carried back. */
export const bodyRewrites = new WeakMap();
/** An offset in a rewritten body, carried back to the author's text: a
 *  position inside a rewrite lands at its start. */
function unrewrite(offset, rewrites) {
    let delta = 0;
    for (const r of rewrites) {
        const at = r.start + delta;
        if (offset < at)
            break;
        if (offset < at + r.text.length)
            return r.start;
        delta += r.text.length - (r.end - r.start);
    }
    return offset - delta;
}
function posAt(line, col, starts) {
    const lineStart = starts[Math.min(line - 1, starts.length - 1)] ?? 0;
    return { line, col, offset: lineStart + Math.max(0, col - 1) };
}
//# sourceMappingURL=typecheck.js.map