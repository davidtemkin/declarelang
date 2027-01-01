// compile — the source-level front-end: parse + check + compile-time scope
// resolution, producing a *resolved* program source whose `{ }` bodies read
// enclosing-scope members through explicit paths. This is where bare names
// (language §11) become meaning:
//
//   Bare names resolve up the BRACKET NESTING, innermost first — the brackets
//   are the scope exactly as they are the tree. Each enclosing element is a
//   level whose surface is its full member set (its class chain's attributes,
//   methods, and named children, plus anything declared inline); the nearest
//   level owning the name wins, and the rewrite is the explicit read the R4
//   ruling demands (compile-time resolution, never runtime `with`/Proxy
//   scoping): `this.x` at the code's own node, `parent.…x` at an intermediate
//   ancestor, `classroot.x` at the enclosing body root (a class root, or the
//   App root — the whole main tree is the anonymous App class of §5). Writes
//   rewrite identically, so `count = count + 1` in a class handler mutates
//   classroot state through the reactive setter.
//
//   Because every View level carries the built-in attributes, a bare `width`
//   always means `this.width` — outer built-ins are unreachable by shadowing,
//   which makes the doc's `opacity = { shown ? 1 : 0 }` (Screen, Appendix A)
//   work while keeping bare geometry predictable. A *user-declared* outer
//   member shadowed by a nearer resolution is the confusable case, and warns,
//   naming the qualified spelling. A name no level, parameter, or global
//   answers is a positioned error — the typo'd `lable` dies at compile time.
//
//   `App.zip` (§11's qualified form) resolves lexically: `App` names the root
//   level wherever the main tree encloses the code. Inside a named class's
//   body the App is NOT in scope — classes are lexically top-level (the
//   App-as-global question is recorded in HANDOFF §R6).
//
// Identifier classification rides the TypeScript parser (free-idents.ts —
// sanctioned reuse; see that file's header), which is exactly why this module
// is NOT part of the runtime graph: dist/index.js stays zero-dependency and
// browser-loadable, and the browser path consumes this module's *output* (a
// resolved source), compiling on the Node side of the pipeline — the same
// place the APPROACH §5 tsc front-end will live. Import it as
// `neolang/dist/compile.js`.
//
// The output is source-to-source: the input with each bare occurrence spliced
// to its explicit path (object-literal shorthand `{ count }` becomes
// `count: classroot.count`). Diagnostics always carry ORIGINAL positions —
// resolution runs on the un-rewritten tree. Resolution runs only once check()
// is clean: under an unknown tag or member the scope surfaces would be
// guesses, and phased diagnostics (syntax → types → resolution) beat noisy
// ones.
import { DECLARE_VERSION, compareReleases } from "./version.js";
import { parseProgram, applyLineMap } from "../../runtime/dist/parser.js";
import { DeclareError, DeclareErrors } from "../../runtime/dist/errors.js";
import { check } from "../../runtime/dist/check.js";
import { programSchemas } from "../../runtime/dist/program-schema.js";
import { SCHEMAS, descendsFrom, attrType, eventsOf, eventOfHandler, handlerName, BUILTIN_PROVIDED } from "../../runtime/dist/schema.js";
import { resolveShapes } from "../../runtime/dist/shape-resolve.js";
import { serializeDeps } from "../../runtime/dist/deps.js";
import { serializeLinks } from "../../runtime/dist/links.js";
import { annotateProgram, BODY_USES } from "./dep-extract.js";
import { schemaCheck } from "./schema-check.js";
import { extractLinks, attachAuthoredLinks } from "./links.js";
import { buildRegistry, checkReferences } from "./registry.js";
import ts from "typescript";
import { stripEditsFor, tsBodySyntax } from "./strip-types.js";
/** Marks a script body the compiler has already given its bindings tail, so a
 *  recompile of emitted output (serve/prod parity paths) doesn't append twice. */
const BINDINGS_MARK = "/*$b*/";
/** The top-level names a `script { … }` block declares — functions, classes,
 *  enums, and variables, including the names inside destructuring patterns.
 *  These become the block's bindings object; nothing nested is reachable, which
 *  is the point (a script block is module scope, not a scope noun). */
function topLevelBindings(src) {
    const names = [];
    const addFromName = (n) => {
        if (ts.isIdentifier(n)) {
            names.push(n.text);
            return;
        }
        for (const el of n.elements) {
            if (ts.isBindingElement(el))
                addFromName(el.name);
        }
    };
    let sf;
    try {
        sf = ts.createSourceFile("script.ts", src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
    }
    catch {
        return names;
    }
    for (const st of sf.statements) {
        if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) {
            if (st.name !== undefined)
                names.push(st.name.text);
        }
        else if (ts.isVariableStatement(st)) {
            for (const d of st.declarationList.declarations)
                addFromName(d.name);
        }
        else if (ts.isImportDeclaration(st)) {
            names.push(...importedNames(st));
        }
    }
    return [...new Set(names)];
}
/** The value bindings one `import` declaration introduces — default, namespace,
 *  and named (as-renamed) alike. Type-only imports bind nothing at runtime. */
export function importedNames(st) {
    const names = [];
    const c = st.importClause;
    if (c === undefined || c.isTypeOnly)
        return names;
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
    return names;
}
/** The MUTABLE subset of a script block's top-level bindings: `let` and `var`.
 *  A body receives every script binding as a `const` copy (expr.ts
 *  scriptPrelude), so a read of a `let` sees its value at that moment and a
 *  write throws at runtime — "Assignment to constant variable", once per
 *  frame from a per-frame Time, with a minified stack naming nothing (field report
 *  2026-08-21). The resolver refuses the write instead. */
function topLevelMutableBindings(src) {
    const names = [];
    const addFromName = (n) => {
        if (ts.isIdentifier(n)) {
            names.push(n.text);
            return;
        }
        for (const el of n.elements)
            if (ts.isBindingElement(el))
                addFromName(el.name);
    };
    let sf;
    try {
        sf = ts.createSourceFile("script.ts", src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
    }
    catch {
        return names;
    }
    for (const st of sf.statements) {
        if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Const) === 0) {
            for (const d of st.declarationList.declarations)
                addFromName(d.name);
        }
    }
    return names;
}
/** Does a method body READ the named binding anywhere (as a value, not as a
 *  property name or a declaration)? The parser's word, not a regex: `dt` inside
 *  a string or a comment is not a read. */
function bodyMentions(src, name) {
    let sf;
    try {
        sf = ts.createSourceFile("body.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    }
    catch {
        return true;
    } // unparseable → not our call; the checker reports it
    let found = false;
    const visit = (n) => {
        if (found)
            return;
        if (ts.isIdentifier(n) && n.text === name) {
            const p = n.parent;
            const isName = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n)
                || ((ts.isVariableDeclaration(p) || ts.isParameter(p)) && p.name === n);
            if (!isName) {
                found = true;
                return;
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
}
/** Does a { } body read the AMBIENT clock — `Date.now()`, `new Date()` with no
 *  argument, `performance.now()`? A read with no cell behind it: the body
 *  evaluates once and never again (the stopped clock, open-items L-25). The
 *  current time is a Time member's facts. `new Date(value)` projects a VALUE
 *  and is not judged. Returns the spelling found, or null. */
function ambientRead(src) {
    let sf;
    try {
        sf = ts.createSourceFile("body.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    }
    catch {
        return null;
    }
    let found = null;
    const visit = (n) => {
        if (found !== null)
            return;
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)
            && n.expression.name.text === "now" && (n.expression.expression.text === "Date" || n.expression.expression.text === "performance")) {
            found = `${n.expression.expression.text}.now()`;
            return;
        }
        if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Date" && (n.arguments === undefined || n.arguments.length === 0)) {
            found = "new Date()";
            return;
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
}
/** Is this element's `tick` written `frame` at its own site? Conservative: an
 *  inherited class default is not seen and a `{ }` is unknown — no warning. */
function tickIsFrame(el) {
    for (const a of el.attrs)
        if (a.name === "tick")
            return a.value.kind === "ident" && a.value.name === "frame";
    return false;
}
import { setBodySyntaxValidator } from "../../runtime/dist/expr.js";
// Bodies are authored as TypeScript: when the compiler is present, the
// check-phase body-syntax gate parses TS (the type-level syntax is stripped
// before emission, below). Installed at module load — every compile() on
// every host goes through this file.
setBodySyntaxValidator(tsBodySyntax);
import { freeIdentifiers, hexColor8Literals } from "./free-idents.js";
import { fillDatapaths, isWriteTarget, scanDatapaths, loweredPieces, islandEdits } from "../../runtime/dist/datapath.js";
import { CONSTRUCTOR_NAMES, bodyScopeNames } from "../../runtime/dist/expr.js";
import { CSS_COLORS } from "../../runtime/dist/css-colors.js";
import { isAuthoredUnion, colorWithAlpha, isPathType, writesPathType } from "../../runtime/dist/value.js";
import { SourcePaths, bodyStrings, isPlainPath, pathCalls } from "./paths.js";
import { hostGlobalHint, memberHint } from "../../runtime/dist/teach.js";
import { PRELUDE_NAMES, sharedFunctionSignature } from "./scaffold.js";
import { runtimeMethodsOf } from "../../runtime/dist/runtime-methods.js";
import { accessibilityDiagnostics } from "./a11y-check.js";
import { resolveIncludes, resolveAutoIncludes, spliceScriptFiles, NO_INCLUDES } from "../../runtime/dist/include.js";
import { libraryFileOf } from "../../runtime/dist/library-files.js";
import { typecheckBodies, bodyRewrites } from "./typecheck.js";
import { Diag, toDiagnostic, formatDiagnostic, renderReport, quietedBy } from "../../runtime/dist/diagnostics.js";
/** A value body wrapped ENTIRELY in one pair of parentheses — `(expr)`, and the
 *  once-idiomatic `({ … })` object form. The runtime wraps every expression body
 *  in `return (…)` already (expr.ts), so the author's outer parens are always
 *  redundant. Returns the inner expression's text and offset within `src` when
 *  the whole body is exactly one ParenthesizedExpression, else null — so a
 *  partial paren (`(a + b) * c`, an arrow `(a) => a`) is left alone. Runs on the
 *  datapath-neutralized text so an island body still parses. */
function wholeBodyParen(src) {
    // the body as written opens with the parenthesis — a datapath's fill blanks its
    // `:@[`, which left `{ :@[(key)] }`'s key looking like a whole-body ( … )
    if (!src.trimStart().startsWith("("))
        return null;
    const text = fillDatapaths(src);
    const sf = ts.createSourceFile("paren.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    if (sf.statements.length !== 1)
        return null;
    const st = sf.statements[0];
    if (!ts.isExpressionStatement(st) || !ts.isParenthesizedExpression(st.expression))
        return null;
    const inner = st.expression.expression;
    const start = inner.getStart(sf);
    return { inner: src.slice(start, inner.getEnd()).trim(), start };
}
/** How many parts a written release names — `"0.6"` two, `"0.6.1"` three — so a
 *  program written for "0.6" is current under 0.6.4. */
function releaseDepth(v) { return v.split(".").length; }
/** Attach `program` to a compile result, non-enumerable (Compiled.program). */
function attachProgram(target, program) {
    if (program !== undefined)
        Object.defineProperty(target, "program", { value: program, enumerable: false });
    return target;
}
/** A copy of a compile result (`{ ...from, ...extra }`) that keeps its program. */
export function carryProgram(from, extra) {
    return attachProgram({ ...from, ...extra }, from.program);
}
/** Assemble the unified diagnostic view: each error/warning becomes a coded
 *  Diagnostic (its own catalog code if a factory set one, else the phase
 *  fallback) CARRYING its rendered form, plus the whole-compile `report` —
 *  spread into every result literal so no exit path can omit either. Errors
 *  precede warnings; a caller wanting source order can sort on `pos`. */
/** COLLAPSE one phase's diagnostics. The compiler reports every independent
 *  problem in a phase together, which is right — but one CAUSE often lights up
 *  many sites, and a wall of the same sentence is harder to act on than the
 *  sentence once. Two reductions, in order:
 *
 *    1. An EXACT duplicate — same message at the same position — is dropped.
 *       Nothing is lost; the same sentence at the same place said twice is a
 *       reporting artifact, not two problems.
 *    2. The same message at DIFFERENT positions becomes ONE entry, keeping the
 *       first position and naming the others. The count is always stated, so a
 *       collapsed report never looks like a smaller problem than it is — the
 *       thing a collapse must not do.
 *
 *  Order is preserved: the first occurrence keeps its place in the list. */
function collapse(list) {
    const groups = new Map();
    for (const d of list) {
        const g = groups.get(d.message);
        if (g === undefined) {
            groups.set(d.message, { first: d, sites: [d] });
            continue;
        }
        // an exact duplicate (same message AND same position) adds no site
        if (g.sites.some((s) => s.pos?.line === d.pos?.line && s.pos?.col === d.pos?.col))
            continue;
        g.sites.push(d);
    }
    const out = [];
    for (const { first, sites } of groups.values()) {
        if (sites.length === 1) {
            out.push(first);
            continue;
        }
        // Name the LINES, deduped — several sites on one line is common (a row of
        // sibling views) and "line 2, line 2, line 2" helps nobody. A site in
        // another file than the first is named with its file: a bare line number
        // would be read as this file's.
        const fileOf = (x) => x.pos?.file;
        const lines = [...new Set(sites.slice(1).filter((x) => x.pos?.line !== undefined)
                .map((x) => fileOf(x) !== fileOf(first) && fileOf(x) !== undefined ? `${fileOf(x)}:${x.pos.line}` : String(x.pos.line)))];
        const named = lines.slice(0, 4).join(", ");
        const more = lines.length > 4 ? `, and ${lines.length - 4} more` : "";
        const also = lines.length === 0 ? ` — ${sites.length} sites`
            : lines.length === 1 && lines[0] === String(first.pos?.line) ? ` — ${sites.length} sites on this line`
                : ` — ${sites.length} sites, also on ${lines.length === 1 ? "line" : "lines"} ${named}${more}`;
        const merged = { ...first, message: first.message + also };
        out.push({ ...merged, rendered: formatDiagnostic(merged) });
    }
    return out;
}
function diagnose(errors, warnings, errPhase, warnPhase = "name", hints = []) {
    // Errors, warnings and hints collapse SEPARATELY: the same sentence at one
    // severity is one problem; across severities it is two different claims.
    const diagnostics = [
        ...collapse(errors.map((e) => toDiagnostic(e, "error", errPhase))),
        ...collapse(warnings.map((w) => toDiagnostic(w, "warning", warnPhase))),
        ...collapse(hints.map((h) => toDiagnostic(h, "hint", warnPhase))),
    ];
    return { diagnostics, report: renderReport(diagnostics) };
}
/** The gesture model's ordinary-apps clause (Rule 3, docs/guide Gestures
 *  chapter): iOS zooms the whole page toward a focused text field whose text
 *  is smaller than 16px — factor = 16 ÷ fontSize, measured — and back on
 *  blur. The runtime leaves that behavior alone, so the fix belongs in the
 *  source, and the compiler names it here: a WARNING, never blocking. Only
 *  written knowledge speaks — a field whose effective size comes from a
 *  literal number below 16 (its own `fontSize`, or the nearest enclosing
 *  literal; the provided value follows containment). A `{ }`-computed
 *  size is unknowable at compile time and stays silent. Two exemptions: an
 *  app with full gesture control (its App declares the raw touch family) —
 *  the runtime suspends the auto-zoom for it (viewport-lock.ts) — and
 *  merged-in library source (below `mainStart`), which the author cannot
 *  edit; their own fields are the ones they can fix. */
function smallFieldWarnings(program, mainStart) {
    const out = [];
    if (program.root.methods.some((m) => m.name.startsWith("onTouch")))
        return out;
    const bases = new Map(program.classes.map((c) => [c.name, c.base]));
    const isField = (tag) => {
        for (let t = tag; t !== undefined; t = bases.get(t))
            if (t === "TextInput")
                return true;
        return false;
    };
    const walk = (el, inherited) => {
        let size = inherited;
        let ownPos = null;
        const own = el.attrs.find((a) => a.name === "fontSize");
        if (own !== undefined) {
            // A written number is knowledge; anything else (a `{ }` body, a theme
            // derive) means "unknowable below here" — silence, not a guess.
            size = own.value.kind === "number" ? own.value.value : null;
            ownPos = own.pos;
        }
        if (isField(el.tag) && size !== null && size < 16 && el.pos.offset >= mainStart) {
            const at = ownPos !== null && size !== inherited ? ownPos : el.pos;
            out.push(Diag.smallField(`a text field at ${size}px: iOS zooms the whole page toward any focused field smaller than 16px, and back on blur — set fontSize = 16 on the field (or the ancestor it inherits from) to keep the viewport still`, at, `measured: the zoom factor is 16 ÷ fontSize — at ${size}px the page jumps to ×${(16 / size).toFixed(2)}; at 16px it stays put`));
        }
        for (const c of el.children)
            walk(c, size);
    };
    for (const cls of program.classes)
        walk(cls.body, null);
    walk(program.root, null);
    return out;
}
/** 4033 — a browser script that looks up elements in the page. Decided by
 *  the AST: a lookup method called on `document` (or `document.body`), or
 *  `document.forms`. A script handed an element of its own (a DOMIsland's)
 *  searches inside that, which this does not judge. One warning per block. */
const PAGE_LOOKUPS = new Set(["querySelector", "querySelectorAll", "getElementById", "getElementsByClassName",
    "getElementsByTagName", "getElementsByName", "elementFromPoint", "elementsFromPoint", "forms"]);
function pageLookupWarnings(program) {
    const out = [];
    for (const sc of program.scripts) {
        if (sc.compiled === true || sc.hosts === undefined || !sc.src.includes("document"))
            continue;
        const sf = ts.createSourceFile("script.ts", sc.src, ts.ScriptTarget.ESNext, true);
        let found = null;
        const onDocument = (e) => {
            const x = ts.isPropertyAccessExpression(e) && e.name.text === "body" ? e.expression : e;
            return ts.isIdentifier(x) && x.text === "document";
        };
        const visit = (n) => {
            if (found !== null)
                return;
            if (ts.isPropertyAccessExpression(n) && PAGE_LOOKUPS.has(n.name.text) && onDocument(n.expression)) {
                found = n.getText(sf);
                return;
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
        if (found !== null)
            out.push(Diag.scriptSearchesPage(found, sc.pos));
    }
    return out;
}
// ── The idiom passes (DECLARE4011 hint, 4012 / 4013 warnings) ────────────────
// Three precise misses: a program that says by hand what the language has a
// word for, an animation nothing can ever run, and a control wired to the one
// slot that does not answer the pointer. Each is decided structurally — an AST
// shape or a schema chain — so no site needs a judgement call.
/** How tangled a `{ }` body's decisions are: the deepest nesting of `? :`
 *  (a choice inside a branch or a test of another), and the longest run of one
 *  `&&` or `||` operator (`a && b && c && d` is four parts; a bracketed group of
 *  the other operator counts as one). A function written inside the body (a `map` or
 *  `filter` callback) is its own matter and is not counted. `:path` reads are
 *  not TypeScript, so each becomes a placeholder name first; a body that still
 *  does not parse is not judged (null). */
function decisionShape(src) {
    const clean = src.replace(/:@/g, "_p_at").replace(/(^|[\s(\[{,!?=<>&|+\-*/%])\s*:(?=[A-Za-z_])/g, (m) => m.replace(/:$/, "_p_"));
    const sf = ts.createSourceFile("shape.ts", "(" + clean + ")", ts.ScriptTarget.ESNext, true);
    if (sf.parseDiagnostics?.length)
        return null;
    const isLogic = (n) => ts.isBinaryExpression(n)
        && (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken);
    const peel = (n) => (ts.isParenthesizedExpression(n) ? peel(n.expression) : n);
    let depth = 0, parts = 0;
    // A part that only reads a member (`app.ready`, `!s.loaded`, `:done`) is
    // already a named fact: the remedy, naming the facts, cannot apply to it.
    const named = (n) => {
        const p = peel(n);
        if (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken)
            return named(p.operand);
        if (ts.isIdentifier(p) || p.kind === ts.SyntaxKind.ThisKeyword)
            return true;
        return ts.isPropertyAccessExpression(p) && named(p.expression);
    };
    // the parts of one run of the same operator (`a && b && c`); a bracketed
    // group of the other operator is one part
    const count = (n, op) => {
        const p = peel(n);
        return isLogic(p) && p.operatorToken.kind === op ? count(p.left, op) + count(p.right, op) : named(p) ? 0 : 1;
    };
    const visit = (n, d) => {
        if (ts.isArrowFunction(n) || ts.isFunctionExpression(n))
            return;
        const p = peel(n);
        if (isLogic(p))
            parts = Math.max(parts, count(p, p.operatorToken.kind));
        const nd = ts.isConditionalExpression(n) ? d + 1 : d;
        if (nd > depth)
            depth = nd;
        ts.forEachChild(n, (c) => visit(c, nd));
    };
    visit(sf, 0);
    return { depth, parts };
}
/** Does this `{ }` body say, in arithmetic, exactly what `x = center` says?
 *
 *  `(parent.width - this.width) / 2` and the spellings that mean the same
 *  thing: `* 0.5` in either order, `classroot` for `parent` where the class
 *  root IS this box's parent, the bare `width` that resolves to `this.width`,
 *  the distributed `parent.width / 2 - this.width / 2`, and any nesting of
 *  parentheses.
 *
 *  Nothing looser, deliberately. An added term is a margin and not a centering;
 *  `(parent.width - 18) / 2` halves a slack the compiler cannot know is this
 *  box (datagrid's checkbox cell writes exactly that); and the same arithmetic
 *  in any slot but `x`/`y` — a half-gap, a column's share — is arithmetic. */
function centersByHand(src, axis, classrootIsParent) {
    const sf = ts.createSourceFile("center.ts", src, ts.ScriptTarget.ESNext, true);
    if (sf.statements.length !== 1)
        return false;
    const st = sf.statements[0];
    if (!ts.isExpressionStatement(st))
        return false;
    const dim = axis === "x" ? "width" : "height";
    const peel = (e) => (ts.isParenthesizedExpression(e) ? peel(e.expression) : e);
    const num = (e, v) => {
        const p = peel(e);
        return ts.isNumericLiteral(p) && Number(p.text) === v;
    };
    /** The box's own extent — `this.width`, or the bare `width` that resolves to it. */
    const own = (e) => {
        const p = peel(e);
        if (ts.isIdentifier(p))
            return p.text === dim;
        return ts.isPropertyAccessExpression(p) && p.name.text === dim && p.expression.kind === ts.SyntaxKind.ThisKeyword;
    };
    /** The extent it is centered IN — `parent.width`, and `classroot.width` only
     *  where the class root is this box's own parent (one level down). */
    const outer = (e) => {
        const p = peel(e);
        if (!ts.isPropertyAccessExpression(p) || p.name.text !== dim)
            return false;
        if (!ts.isIdentifier(p.expression))
            return false;
        return p.expression.text === "parent" || (classrootIsParent && p.expression.text === "classroot");
    };
    const halved = (e, of) => {
        const p = peel(e);
        if (!ts.isBinaryExpression(p))
            return false;
        if (p.operatorToken.kind === ts.SyntaxKind.SlashToken)
            return of(p.left) && num(p.right, 2);
        if (p.operatorToken.kind === ts.SyntaxKind.AsteriskToken) {
            return (of(p.left) && num(p.right, 0.5)) || (num(p.left, 0.5) && of(p.right));
        }
        return false;
    };
    const slack = (e) => {
        const p = peel(e);
        return ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.MinusToken && outer(p.left) && own(p.right);
    };
    const top = peel(st.expression);
    if (halved(top, slack))
        return true;
    return ts.isBinaryExpression(top) && top.operatorToken.kind === ts.SyntaxKind.MinusToken
        && halved(top.left, outer) && halved(top.right, own);
}
/** The three idiom findings, walked over every class body and the main tree.
 *  `schemas` is the resolver's own map, so a program class answers the family
 *  questions through the same chain a built-in tag does. */
function idiomDiagnostics(program, schemas) {
    const warnings = [];
    const errors = [];
    const hints = [];
    const classByBody = new Map(program.classes.map((c) => [c.body, c]));
    const classByName = new Map(program.classes.map((c) => [c.name, c]));
    // Every method body in the program — the search space for a start() call.
    const bodies = [];
    const collect = (el) => {
        for (const m of el.methods)
            bodies.push(m.body);
        for (const c of el.children)
            collect(c);
    };
    for (const c of program.classes)
        collect(c.body);
    collect(program.root);
    const allBodies = bodies.join("\n");
    // A `.start(` whose receiver is not a plain name path — `(w as Anim).start()`,
    // `rows[i].start()` — is a call this pass cannot attribute to a member, so one
    // anywhere silences 4012 for the whole program. Under-reporting is the right
    // way to be wrong here: a warning about an animator that IS started is worse
    // than silence about one that is not.
    const opaqueStart = /[)\]]\s*\.\s*start\s*\(/.test(allBodies);
    /** The user-class chain above `tag`, nearest first — the bodies a use site
     *  inherits `started` (and a start()-calling method) from. Empty for a
     *  built-in tag. */
    const chainBodies = (tag) => {
        const out = [];
        const seen = new Set();
        for (let t = tag; !seen.has(t);) {
            seen.add(t);
            const c = classByName.get(t);
            if (c === undefined)
                break;
            out.push(c.body);
            t = c.base;
        }
        return out;
    };
    // ── Member calls, resolved through the element they are written in ─────────
    // A call names its receiver the way any body names a member: `app.a.b` from
    // the App down, `this.a` / `parent.a` / `classroot.a` from where the body
    // sits, and a bare `a` through the scope chain — the element the method is
    // written in, then its parents, up to the class body (a class boundary) or
    // the App. A name means the element it resolves to, never every element of
    // that spelling: a local `rows`, another class's `fade` and a library's
    // `cols` are other things. A receiver this pass cannot follow (a local, a
    // parameter, a member that is not a named element) resolves to null.
    /** A named child of `el`, its own or one its class chain declares. */
    const childNamed = (el, name) => {
        for (const b of [el, ...chainBodies(el.tag)]) {
            const c = b.children.find((ch) => ch.name === name);
            if (c !== undefined)
                return c;
        }
        return null;
    };
    /** Does `el` (or its class chain) declare `name` as any member? */
    const hasMember = (el, name) => [el, ...chainBodies(el.tag)].some((b) => b.children.some((c) => c.name === name) || b.decls.some((d) => d.name === name) || b.methods.some((m) => m.name === name));
    const calls = [];
    const scanCalls = (body, params, levels, inClass) => {
        const src = fillDatapaths(body);
        const free = freeIdentifiers(src, { expression: false, bound: [...BOUND, ...params] });
        if (free === null)
            return;
        const freeAt = new Set(free.map((f) => f.start));
        const sf = ts.createSourceFile("body.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        /** The element a receiver's head names, before its dotted path. */
        const headOf = (r) => {
            if (r.kind === ts.SyntaxKind.ThisKeyword)
                return levels[0];
            if (!ts.isIdentifier(r))
                return null;
            if (r.text === "parent")
                return levels[1] ?? null;
            if (!freeAt.has(r.getStart(sf)))
                return null; // a local or a parameter
            if (r.text === "app")
                return program.root;
            if (r.text === "classroot")
                return inClass ? levels[levels.length - 1] : null;
            const at = levels.find((lv) => hasMember(lv, r.text));
            return at === undefined ? null : childNamed(at, r.text);
        };
        const visit = (n) => {
            if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
                const segs = [];
                let r = n.expression.expression;
                while (ts.isPropertyAccessExpression(r)) {
                    segs.unshift(r.name.text);
                    r = r.expression;
                }
                let target = headOf(r);
                for (const s of segs)
                    target = target === null ? null : childNamed(target, s);
                const last = segs.length > 0 ? segs[segs.length - 1] : ts.isIdentifier(r) ? r.text : "";
                calls.push({ method: n.expression.name.text, target, last });
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    };
    const collectCalls = (el, outer, inClass) => {
        const levels = [el, ...outer];
        for (const m of el.methods)
            scanCalls(m.body, m.params.map((p) => p.name), levels, inClass);
        for (const c of el.children)
            collectCalls(c, levels, inClass);
    };
    for (const c of program.classes)
        collectCalls(c.body, [], true);
    collectCalls(program.root, [], false);
    // ── 2010 / 2011 — `buildWhenShown`: a word, and a closed box until first shown ──────────
    // A view that waits to be built (runtime engine/build.ts) holds nothing until it is first shown,
    // so a body written outside it may not name what it holds: its children, members, their names.
    // A path is followed through the element tree as the member-call pass above follows a receiver;
    // one that steps from such a view into what it holds, written in a body that is not inside it, is
    // refused. Inside means below it, or one of its own methods and handlers (a call builds it first:
    // runtime objects.ts callOn; a handler runs only once it is live), or one of its own values: a value
    // of its own that reads what it holds waits with it (marked below, OWN_CONTENTS). Reads out of it,
    // and of its own attributes, are free.
    const waits = (el) => {
        for (const b of [el, ...chainBodies(el.tag)]) {
            const a = b.attrs.find((x) => x.name === "buildWhenShown");
            if (a !== undefined)
                return a.value.kind === "ident" && a.value.name === "true";
        }
        return false;
    };
    const elName = (el) => el.name ?? el.tag;
    const scanReadsIn = (src0, expression, params, levels, inClass, pos, ownValue) => {
        const src = fillDatapaths(src0);
        const free = freeIdentifiers(src, { expression, bound: [...BOUND, ...params] });
        if (free === null)
            return;
        const shift = expression ? 1 : 0;
        const freeAt = new Set(free.map((f) => f.start + shift));
        const sf = ts.createSourceFile("body.ts", expression ? `(${src})` : src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const inside = new Set(ownValue ? levels.slice(1) : levels);
        const headOf = (r) => {
            if (r.kind === ts.SyntaxKind.ThisKeyword)
                return levels[0];
            if (!ts.isIdentifier(r))
                return null;
            if (r.text === "parent")
                return levels[1] ?? null;
            if (!freeAt.has(r.getStart(sf)))
                return null;
            if (r.text === "app")
                return program.root;
            if (r.text === "classroot")
                return inClass ? levels[levels.length - 1] : null;
            const at = levels.find((lv) => hasMember(lv, r.text));
            return at === undefined ? null : childNamed(at, r.text);
        };
        const reported = new Set();
        const visit = (n) => {
            // the outermost access of a chain: `a.b.c` (not its inner `a.b`)
            if (ts.isPropertyAccessExpression(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n)) {
                const segs = [];
                let r = n;
                while (ts.isPropertyAccessExpression(r)) {
                    segs.unshift(r.name.text);
                    r = r.expression;
                }
                let at = headOf(r);
                let path = r.kind === ts.SyntaxKind.ThisKeyword ? "this" : ts.isIdentifier(r) ? r.text : "";
                for (const s of segs) {
                    if (at === null)
                        break;
                    if (waits(at) && !inside.has(at) && !(ownValue && at === levels[0]) && childNamed(at, s) !== null) {
                        const shown = `${path}.${s}`;
                        if (!reported.has(shown)) {
                            reported.add(shown);
                            errors.push(Diag.readsIntoWaiting(shown, elName(at), pos));
                        }
                        break;
                    }
                    path += "." + s;
                    at = childNamed(at, s);
                }
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    };
    const checkWaiting = (el, outer, inClass) => {
        const levels = [el, ...outer];
        for (const a of el.attrs) {
            if (a.name === "buildWhenShown" && a.value.kind === "code")
                errors.push(Diag.buildWhenShownComputed(a.value.pos));
            if (a.value.kind === "code")
                scanReadsIn(a.value.src, true, [], levels, inClass, a.value.pos, true);
        }
        for (const d of el.decls)
            if (d.def !== null && d.def.kind === "code")
                scanReadsIn(d.def.src, true, [], levels, inClass, d.def.pos, true);
        for (const m of el.methods)
            scanReadsIn(m.body, false, m.params.map((p) => p.name), levels, inClass, m.pos, false);
        for (const c of el.children)
            checkWaiting(c, levels, inClass);
    };
    for (const c of program.classes)
        checkWaiting(c.body, [], true);
    checkWaiting(program.root, [], false);
    // A view's own formula that reads what it holds — a child or member it names, by its name or
    // through `this` (`width = { _panel.width }`) — is marked: on a view that waits to be built, the
    // runtime binds it once the view is built (engine/rules.ts bindRules), and until then the attribute
    // keeps its default. Marked whether or not this element waits: a class's formula is the same for
    // the subclass or use site that sets `buildWhenShown`.
    const readsOwnContents = (el, levels, src0) => {
        const src = fillDatapaths(src0);
        const free = freeIdentifiers(src, { expression: true, bound: [...BOUND] });
        if (free !== null)
            for (const f of free) {
                if (levels.find((lv) => hasMember(lv, f.name)) === el && childNamed(el, f.name) !== null)
                    return true;
            }
        for (const m of src.matchAll(/\bthis\s*\.\s*([A-Za-z_$][\w$]*)/g))
            if (childNamed(el, m[1]) !== null)
                return true;
        return false;
    };
    const markContents = (el, outer) => {
        const levels = [el, ...outer];
        // (a fact on the formula, with the others the compiler finds: annotateProgram adds to it)
        const mark = (v) => { if (readsOwnContents(el, levels, v.src))
            v.uses = (v.uses ?? 0) | BODY_USES.OWN_CONTENTS; };
        for (const a of el.attrs)
            if (a.value.kind === "code")
                mark(a.value);
        for (const d of el.decls)
            if (d.def !== null && d.def.kind === "code")
                mark(d.def);
        for (const c of el.children)
            markContents(c, levels);
    };
    for (const c of program.classes)
        markContents(c.body, []);
    markContents(program.root, []);
    /** Calls of one of `methods` whose receiver resolves to `target`. */
    const callsOn = (target, methods) => calls.filter((c) => c.target === target && methods.has(c.method));
    const START = new Set(["start"]);
    const HAND = new Set(["hold", "glideTo"]);
    const WRITES = new Set(["set", "insert", "removeAt", "remove", "move", "append", "push"]);
    // every attribute name the program declares, and all the code it writes (each worked out once, when asked)
    let namesDeclared = null, codeWritten = null;
    const everyElement = (visit) => {
        const go = (el) => { visit(el); for (const c of el.children)
            go(c); };
        for (const c of program.classes)
            go(c.body);
        go(program.root);
    };
    const declaredNames = () => {
        if (namesDeclared === null) {
            const out = new Set();
            everyElement((el) => { for (const d of el.decls)
                out.add(d.name); });
            namesDeclared = out;
        }
        return namesDeclared;
    };
    const authorCode = () => {
        if (codeWritten === null) {
            const out = [];
            everyElement((el) => {
                for (const m of el.methods)
                    out.push(m.body);
                for (const a of el.attrs)
                    if (a.value.kind === "code")
                        out.push(a.value.src);
                for (const d of el.decls)
                    if (d.def !== null && d.def.kind === "code")
                        out.push(d.def.src);
            });
            codeWritten = out.join("\n");
        }
        return codeWritten;
    };
    const walk = (el, parent, classRoot) => {
        const decl = classByBody.get(el);
        // 4011 — a hand-written centering on x/y. `classroot` means the parent only
        // one level down from the class body root; at the root itself it is `this`.
        for (const a of el.attrs) {
            if ((a.name !== "x" && a.name !== "y") || a.value.kind !== "code")
                continue;
            if (centersByHand(a.value.src, a.name, classRoot !== null && parent === classRoot)) {
                hints.push(Diag.centersByHand(a.name, a.value.pos));
            }
        }
        // 4019 — a method named like a handler that answers no event of the
        // element's class: an ordinary method, or a misspelt handler that never fires.
        const answering = decl !== undefined ? schemas[decl.name] ?? schemas[decl.base] : schemas[el.tag];
        if (answering !== undefined) {
            const events = eventsOf(answering);
            for (const m of el.methods) {
                const ev = eventOfHandler(m.name);
                // an override of a method a base class declares (TextInput's onEnter) is no
                // misspelt handler (the library's own declaration of such a hook is dropped below)
                const overrides = chainBodies(decl !== undefined ? decl.base : el.tag).some((bd) => bd.methods.some((x) => x.name === m.name));
                if (ev !== null && !events.includes(ev) && !overrides && !/^onMouse(Down|Up|Move|Over|Out)$/.test(m.name)) {
                    warnings.push(Diag.unknownHandler(decl !== undefined ? decl.name : el.tag, m.name, events.map(handlerName), m.pos));
                }
            }
        }
        // 4055 — press() on a view that is no Control, which nothing calls: the program neither calls it
        // nor names it to a command
        const pressed = el.methods.find((m) => m.name === "press");
        if (pressed !== undefined && answering !== undefined && descendsFrom(answering, "View") && !descendsFrom(answering, "Control")
            && !calls.some((c) => c.method === "press") && !/["']press["']|\.\s*press\b/.test(authorCode())) {
            warnings.push(Diag.pressOffControl(decl !== undefined ? decl.name : el.tag, pressed.pos));
        }
        // 4056 — a plain string holding a name of the program's in braces, as a template would
        for (const a of el.attrs) {
            if (a.value.kind !== "string")
                continue;
            // (`{ app.w }`, spaced, is code shown on purpose)
            const held = /(?:\$\{\s*((?:(?:app|parent|this|classroot)\.)?([A-Za-z_]\w*)[\w.]*)\s*\}|\{((?:(?:app|parent|this|classroot)\.)?([A-Za-z_]\w*)[\w.]*)\})/.exec(a.value.value);
            if (held === null || !declaredNames().has(held[2] ?? held[4]))
                continue;
            const shown = a.value.value.replace(/\$?\{\s*([\w.]+)\s*\}/g, "${$1}");
            warnings.push(Diag.bracesInString(a.name, held[0], shown, a.value.pos));
        }
        // 4041 — an onChange at a use site whose node, and every class it is made
        // from, tracks nothing: change events fire only for trackChanges, so the
        // handler can never run (a class body is left alone — a use site may name
        // what it tracks)
        if (decl === undefined && el.methods.some((m) => m.name === "onChange")) {
            const tracks = [el, ...chainBodies(el.tag)].some((b) => b.attrs.some((a) => a.name === "trackChanges") || b.decls.some((d) => d.name === "trackChanges"));
            if (!tracks)
                warnings.push(Diag.changeTracksNothing(el.tag, el.methods.find((m) => m.name === "onChange").pos));
        }
        // 4044 — onHold beside onPointerMove, with no drag event: on a touch screen a
        // hold hands the finger to the view only when it is a drag owner (onDragStart,
        // onDrag, onDragEnd), so a hold that picks a thing up and onPointerMove that
        // carries it leaves the carry to the page's scroll. Said where onPointerMove
        // is written, reading the class it is made from for the rest.
        {
            const mover = el.methods.find((m) => m.name === "onPointerMove");
            if (mover !== undefined) {
                const all = [el, ...chainBodies(el.tag)];
                const has = (n) => all.some((b) => b.methods.some((m) => m.name === n));
                if (has("onHold") && !has("onDragStart") && !has("onDrag") && !has("onDragEnd"))
                    warnings.push(Diag.holdMovesWithoutDrag(decl !== undefined ? decl.name : el.tag, mover.pos));
            }
        }
        // 4030 — minWidth/maxWidth (or the heights) beside a width the view states
        // itself, at the same level, where nothing in its class reads the range
        // (Window's resize and Menu's own width do): a range bounds a size a layout
        // gives, so here it bounds nothing.
        for (const [range, size] of [["minWidth", "width"], ["maxWidth", "width"], ["minHeight", "height"], ["maxHeight", "height"]]) {
            const r = el.attrs.find((a) => a.name === range);
            if (r === undefined || !el.attrs.some((a) => a.name === size))
                continue;
            const word = new RegExp(`\\b${range}\\b`);
            const levels = [el, ...chainBodies(decl !== undefined ? decl.base : el.tag)];
            const readsIt = levels.some((b) => b.methods.some((m) => word.test(m.body)) ||
                b.attrs.some((a) => a !== r && a.value.kind === "code" && word.test(a.value.src)) ||
                b.decls.some((d) => d.def?.kind === "code" && word.test(d.def.src)));
            // the cap to suggest is the author's own number, when the range wrote one
            const lit = r.value;
            const bound = lit.kind === "number" ? String(lit.value) : null;
            if (!readsIt)
                warnings.push(Diag.rangeWithoutEffect(decl !== undefined ? decl.name : el.tag, range, size, r.pos, bound));
        }
        // 4013 — a press() override where the receiver descends from Button. A
        // class BODY is judged by its base, so `class Button extends Control`
        // declaring press() is the definition, not an override of itself, while
        // `class Fancy extends Button` overriding it is caught like any use site.
        const receiving = decl !== undefined ? schemas[decl.base] : schemas[el.tag];
        // `<->` binds what a class DELIVERS through its `commit(v)` — a control's
        // value, an overlay's `shown`, a Disclosure's `open`, a Table's `selection`:
        // the shorthand's commit is one only such a class calls, so on anything else
        // — a View's width, a field's placeholder — it would be a one-way constraint
        // that silently never writes back.
        for (const a of el.attrs) {
            if (a.shorthand !== true)
                continue;
            const who = decl !== undefined ? decl.name : el.tag;
            const bases = chainBodies(decl !== undefined ? decl.base : el.tag);
            const hook = bases.flatMap((b) => b.methods).find((m) => m.name === "commit");
            if (receiving === undefined || hook === undefined) {
                errors.push(new DeclareError(`'${a.name} <-> …' binds what a class hands back through commit(v) — a control's value, an overlay's shown, a Disclosure's open — and ${who} has no commit. Constrain it one way, '${a.name} = { … }', and write your state from what the person did`, a.pos));
                continue;
            }
            if (hook.params.length > 1) {
                errors.push(new DeclareError(`'${a.name} <-> …' binds one value, and ${who} hands back ${hook.params.length} at once — commit(${hook.params.map((p) => p.name).join(", ")}). Constrain each one way and write your state in your own commit(…)`, a.pos));
                continue;
            }
            // the delivered attribute: a value control's fieldValue (`fieldValue = { checked }`),
            // else the attribute the class's own commit writes with what it is given
            const valueControl = descendsFrom(receiving, "ValueControl");
            const fv = [el, ...bases].flatMap((b) => b.attrs).find((x) => x.name === "fieldValue" && x.value.kind === "code");
            const p = hook.params[0]?.name;
            const named = valueControl
                ? (fv === undefined ? null : /^\s*(?:this\.)?([A-Za-z_$][\w$]*)\s*$/.exec(fv.value.src)?.[1] ?? null)
                : p === undefined ? null : new RegExp(`^\\s*\\{?\\s*(?:this\\.)?([A-Za-z_$][\\w$]*)\\s*=\\s*${p}\\s*(?:;|\\n|\\}|$)`).exec(hook.body)?.[1] ?? null;
            if (named === null && !valueControl) {
                errors.push(new DeclareError(`'${a.name} <-> …' — ${who}'s commit(v) hands the change on without keeping it, so there is no value to bind both ways. Write your state in a commit(v) of your own`, a.pos));
            }
            else if (named !== null && named !== a.name) {
                errors.push(new DeclareError(`'${a.name} <-> …' — ${who}'s value is '${named}', and the person's change goes only there: write '${named} <-> …'. To drive '${a.name}', constrain it: '${a.name} = { … }'`, a.pos));
            }
        }
        if (receiving !== undefined && descendsFrom(receiving, "Button")) {
            for (const m of el.methods) {
                if (m.name === "press")
                    warnings.push(Diag.buttonPressOverride(decl !== undefined ? decl.name : el.tag, m.pos));
            }
        }
        // 4031 — an onKeyDown that never hands a key on (key-bindings.md): the base
        // onKeyDown is the walk, so every key it doesn't take stops there — Tab no
        // longer moves on, and the view's bindings (a Control's Space, Enter and
        // arrows) and its containers' never see a key, in silence. A view that
        // means every key says so: `takesAllKeys = true`.
        if (receiving !== undefined && descendsFrom(receiving, "View")) {
            const levels = [el, ...chainBodies(decl !== undefined ? decl.base : el.tag)];
            const takesAll = levels.some((b) => b.attrs.some((x) => x.name === "takesAllKeys" && x.value.kind === "ident" && x.value.name === "true"));
            if (!takesAll) {
                for (const m of el.methods) {
                    if (m.name === "onKeyDown" && !/\bsuper\s*\.\s*onKeyDown\s*\(/.test(m.body))
                        warnings.push(Diag.keyDownWithoutSuper(decl !== undefined ? decl.name : el.tag, m.pos, descendsFrom(receiving, "Control")));
                }
            }
        }
        // 4037–4040 — a written key table's records (key-bindings.md): a command
        // that names no method, a key no press can match, the clipboard's keys
        // taken from the platform, a standard key bound on the App without
        // `everywhere`. Read from the record literals as written; a table computed
        // at run time is read when it runs.
        for (const a of el.attrs) {
            if (a.name !== "keyBindings" || a.value.kind !== "code")
                continue;
            const owner = decl !== undefined ? decl.name : el.name ?? el.tag;
            const levels = [el, ...chainBodies(decl !== undefined ? decl.base : el.tag)];
            const methods = new Set(levels.flatMap((b) => b.methods.map((m) => m.name)));
            const isApp = el.tag === "App" || (decl !== undefined && decl.name === "App");
            for (const rec of a.value.src.split("({").slice(1)) {
                const body = rec.slice(0, rec.indexOf("})") < 0 ? rec.length : rec.indexOf("})"));
                const key = /\bkey\s*:\s*"([^"]*)"/.exec(body)?.[1];
                const cmd = /\bcommand\s*:\s*"([^"]*)"/.exec(body)?.[1];
                const shown = key !== undefined ? `"${key}"` : "a command";
                if (cmd !== undefined && cmd !== "native" && !methods.has(cmd) && !RUNTIME_METHODS_VIEW.has(cmd))
                    warnings.push(Diag.bindingCommandMissing(owner, shown, cmd, a.pos));
                if (key === undefined)
                    continue;
                const parts = key.trim().split(/\s+/);
                if (parts.length > 2 || (parts.length === 2 && !/^(Escape|Esc|⎋)$/i.test(parts[0])))
                    warnings.push(Diag.bindingKeyUnmatchable(owner, key, "a sequence starts with Escape (\"Escape Tab\"); no other sequence exists", a.pos));
                const last = parts[parts.length - 1];
                const m = /^(?:.*[+-])?([^+\-]|[+-])$/.exec(last);
                if (/(^|[+-])shift[+-]/i.test(last) && m !== null && /[^A-Za-z0-9]/.test(m[1]))
                    warnings.push(Diag.bindingKeyUnmatchable(owner, key, `a symbol is spelled as the one the keys type, without Shift — "Ctrl+}" for Ctrl+Shift+]`, a.pos));
                if (/^(ctrl|cmd|command|⌘)[+-]?[cxv]$/i.test(last.replace(/\s/g, "")) && cmd !== undefined && cmd !== "native" && cmd !== "copy" && cmd !== "cut" && cmd !== "paste")
                    warnings.push(Diag.bindingClipboardKey(owner, key, cmd, a.pos));
                if (isApp && /^((shift[+-])?(tab|f6)|⇧?⇥)$/i.test(last) && parts.length === 1 && !/\beverywhere\s*:\s*true/.test(body))
                    warnings.push(Diag.bindingStandardKey(owner, key, a.pos));
            }
        }
        // 4012 — an Animator (or AnimatorGroup) nothing can start. A class body is
        // a definition and is skipped: the use site is where `started` is set.
        if (decl === undefined) {
            const s = schemas[el.tag];
            // A Spring is excluded by design — it is never start()-triggered (it
            // wakes on its reactive `to`), so "never started" is its normal life.
            const family = s === undefined || descendsFrom(s, "Spring") ? null
                : descendsFrom(s, "Animator") || descendsFrom(s, "AnimatorGroup") ? s : null;
            if (family !== null) {
                const parentSchema = parent === null ? undefined : schemas[parent.tag];
                // a member of a group is driven by the group; its own `started` is ignored
                const grouped = parentSchema !== undefined && descendsFrom(parentSchema, "AnimatorGroup");
                const levels = [el, ...chainBodies(el.tag)];
                const setsStarted = levels.some((b) => b.attrs.some((a) => a.name === "started") || b.decls.some((d) => d.name === "started"));
                const ownStart = levels.some((b) => b.methods.some((m) => /\bstart\s*\(/.test(m.body)));
                // started by a call whose receiver resolves to this Animator — or one
                // this pass cannot follow that ends in its name (under-reporting again)
                const byName = el.name !== null && (callsOn(el, START).length > 0
                    || calls.some((c) => c.method === "start" && c.target === null && c.last === el.name));
                // an animation its view enters or exits with is started by the coming and
                // going; a Momentum, by a hand on it (hold), a place it is sent (glideTo) or a speed written to it
                const animName = (a) => a.value.kind === "ident" ? [a.value.name ?? ""] : a.value.kind === "list" ? (a.value.items ?? []).map((it) => it.name ?? "") : [];
                // (chosen in a { }, it is named in the body)
                const inBody = (a) => a.value.kind === "code" && new RegExp(`\\b${el.name}\\b`).test(a.value.src ?? "");
                const bySelf = el.name !== null && parent !== null && parent.attrs.some((a) => (a.name === "enterAnimation" || a.name === "exitAnimation") && (animName(a).includes(el.name) || inBody(a)));
                const byHand = descendsFrom(s, "Momentum") && el.name !== null && (callsOn(el, HAND).length > 0
                    || calls.some((c) => HAND.has(c.method) && c.target === null && c.last === el.name)
                    || levels.some((b) => b.attrs.some((a) => a.name === "velocity")));
                if (!grouped && !setsStarted && !ownStart && !opaqueStart && !byName && !bySelf && !byHand) {
                    warnings.push(Diag.animatorNeverStarts(el.tag, el.name, el.pos));
                }
            }
        }
        // 4023 — a bare rowIndex on a view that is not itself replicated: its own,
        // never the row's. A class body's root is exempt (its instances are the rows).
        const replicated = el.attrs.some((a) => a.name === "datapath" && a.value.kind === "path" && a.value.many === true);
        if (!replicated && el !== classRoot) {
            const bare = /(?<![.\w$])rowIndex\b/;
            const at = el.attrs.find((a) => a.value.kind === "code" && bare.test(a.value.src))
                ?? el.decls.find((d) => d.def !== null && d.def.kind === "code" && bare.test(d.def.src));
            if (at !== undefined)
                warnings.push(Diag.rowIndexUnreplicated(el.name ?? el.tag, at.pos));
        }
        // 4024 — a write to a dataset that computes its value with `contents`:
        // refused at run time, so nothing the write meant to keep is kept
        if (el.name !== null && el.attrs.some((a) => a.name === "contents")) {
            // only a write whose receiver resolves to THIS dataset: a local of the
            // same name, or another element's member, is something else
            const w = callsOn(el, WRITES)[0];
            if (w !== undefined)
                warnings.push(Diag.writeToComputedDataset(el.name, w.method, el.pos));
        }
        // 4025 — a constraint whose decisions are tangled: nested three deep, or
        // one condition of four or more parts.
        for (const [name, lit] of [...el.attrs.map((a) => [a.name, a.value]), ...el.decls.map((d) => [d.name, d.def])]) {
            if (lit === null || lit.kind !== "code")
                continue;
            // an classFor names classes, read best as a choice of a few: the lookup
            // this would ask for is the one shape it should not be pushed out of
            if (name === "classFor")
                continue;
            const shape = decisionShape(lit.src);
            if (shape !== null && (shape.depth >= 3 || shape.parts >= 4))
                warnings.push(Diag.tangledConstraint(name, shape.depth, shape.parts, lit.pos));
        }
        for (const c of el.children)
            walk(c, el, classRoot);
    };
    for (const c of program.classes)
        walk(c.body, null, c.body);
    walk(program.root, null, null);
    return { warnings, hints, errors };
}
/** Names bound in every body without being members: the scope-noun arguments of
 *  the compiled Function (expr.ts) and its own `arguments`. `this` is not an
 *  identifier and needs no entry. `classroot` is deliberately NOT here — it is
 *  surfaced as a free identifier so the resolver can REJECT it in the App body
 *  (there is no class to root there) and pass it through untouched in a
 *  class body, where the runtime binds it. */
// `$base` is the resolved spelling of `super` (the super rule below): bound
// in every method body, so resolving emitted output again is a fixpoint.
const BOUND = ["parent", "arguments", "$base"];
// What a bare name in a { } body may resolve to beyond the tree — ONE list,
// the same on every host, and the checker's prelude is the law:
//   1. the ES built-ins (a fixed set — NOT `name in globalThis`, which on a
//      Node compile admitted `process` and `Buffer`, and in a browser compile
//      `document`, each then refused at the typecheck with TypeScript's own
//      advice: "change lib to dom", "npm i @types/node");
//   2. the host chores the prelude declares by hand (console, the URL family —
//      scaffold.ts), the same shape on all three renderers;
//   3. the runtime services in body scope (expr.ts setBodyServices).
// Everything else is unresolved — and a known host global (document, window,
// process, …) is refused BY NAME with the Declare way (teach.ts).
// A name with a teach.ts answer is refused in a body even when a list below
// admits it: `globalThis`, the timers and `fetch` stay declared (a script
// block, which shares the prelude, may use them) but a body is answered with
// the Declare way — after, Time, DataSource.
const ES_GLOBALS = new Set([
    "globalThis", "Object", "Function", "Array", "Number", "Boolean", "String", "Symbol", "BigInt",
    "Date", "RegExp", "Math", "JSON", "Intl", "Reflect", "Proxy", "Promise",
    "Error", "AggregateError", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError",
    "Map", "Set", "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry",
    "ArrayBuffer", "SharedArrayBuffer", "DataView", "Atomics",
    "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
    "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
    "parseInt", "parseFloat", "isNaN", "isFinite", "Infinity", "NaN", "undefined", "eval",
    "encodeURI", "encodeURIComponent", "decodeURI", "decodeURIComponent", "escape", "unescape",
]);
// The runtime services in body scope (expr.ts setBodyServices): bare `Focus`
// in a handler is the service, never a member to resolve; the built-in theme
// presets are in scope by name (`SanFrancisco`, `CupertinoDark`, …), so a body
// names one.
/** View's own runtime methods a key binding may name as its command. */
const RUNTIME_METHODS_VIEW = new Set(["scrollTo", "scrollToX", "scrollIntoView", "focus", "blur", "bringToFront", "sendToBack", "raise"]);
const RUNTIME_SERVICES = new Set(["Focus", "Keyboard", "FilePicker", "Clipboard", "Commands", "Inspect", "Accessibility", "RuntimeMetrics"]);
/** Every name the runtime binds in a { } body's own scope (expr.ts SCOPE): the
 *  value constructors, the literal-lowering helper, the services and presets.
 *  A script binding cannot share one — both would be declared in one body. */
const runtimeBodyNames = () => new Set([...CONSTRUCTOR_NAMES, "measureText", "escapeHtml", "ResourcePath", ...RUNTIME_SERVICES, ...bodyScopeNames()]);
/** The calls a { } body rewrites to a method of its own node (the walk below):
 *  meaningful only where there is a node, so a script block refuses them. */
const VIEW_BOUND_CALLS = new Set(["providedTextStyle", "afterDelay", "afterSettle"]);
const isKnownGlobal = (name) => hostGlobalHint(name) === null && (ES_GLOBALS.has(name) || PRELUDE_NAMES.has(name) || RUNTIME_SERVICES.has(name));
/** The program's name as a class-name prefix: `cadence.declare` → `Cadence`,
 *  `murmur-virt` → `MurmurVirt`; the folder's name when there is no file, else `My`. */
function programPrefix(opts) {
    const path = opts.mainId ?? opts.originDir ?? "";
    const base = path.replace(/\/+$/, "").split("/").pop().replace(/\.declare$/, "");
    const words = base.split(/[^A-Za-z0-9]+/).filter((w) => w !== "" && /^[A-Za-z]/.test(w));
    return words.length === 0 ? "My" : words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");
}
/** Compile a Declare source: full diagnostics (include resolve + check + scope
 *  resolution), and a SELF-CONTAINED resolved source the zero-dependency
 *  runtime consumes with NO include host. Included libraries are spliced in
 *  (each with its own `include` directives excised, dependency-first so a base
 *  is declared above its subclass) ahead of the main file (its directives
 *  excised too), producing ONE merged source: parse → check → scope-resolve →
 *  emit all run over its identical offsets, so the output contains every
 *  included class/theme/style, carries no `include` directive, and has
 *  every body — the main file's AND the included files' — bare-name-resolved.
 *
 *  Diagnostics trade-off (composition.md §1): the file-named collision /
 *  missing-file / stray-root reports come from the include walk (before the
 *  merge). Everything after — check and scope-resolution — runs on the merged
 *  source, so a type error inside an INCLUDED file is positioned within the
 *  merged text, not its own file. This is the v1 reading §1 already defers
 *  (multi-file `Pos`); it keeps the emit path drift-free — one source feeds
 *  check, the Resolver, and the output, so their offsets cannot disagree. */
/** Compile, then quiet what the run's and the program's flags say to: ONE place,
 *  after every phase and on every path out, so no phase decides it alone. What
 *  was quieted is counted in the report, never dropped silently. */
export async function compile(source, opts = {}) {
    const seen = {};
    const out = withHeld(await compileUnquieted(source, opts, seen), seen.held ?? []);
    const flags = {
        lint: opts.lint ?? seen.flags?.lint ?? true,
        devices: opts.devices ?? seen.flags?.devices ?? "all",
    };
    const quiet = new Map();
    const kept = out.diagnostics.filter((d) => {
        const by = quietedBy(d, flags);
        if (by !== null)
            quiet.set(by, (quiet.get(by) ?? 0) + 1);
        return by === null;
    });
    if (quiet.size === 0)
        return out;
    const gone = new Set(out.diagnostics.filter((d) => !kept.includes(d)).map((d) => `${d.code} ${d.pos?.file ?? ""}:${d.pos?.line}:${d.pos?.col}`));
    const keep = (e) => !gone.has(`${e.code} ${e.pos?.file ?? ""}:${e.pos?.line}:${e.pos?.col}`);
    const said = [...quiet].map(([by, n]) => `${n} quieted by ${by}`).join(", ");
    return carryProgram(out, {
        warnings: out.warnings.filter(keep),
        ...(out.hints !== undefined ? { hints: out.hints.filter(keep) } : {}),
        diagnostics: kept,
        quieted: [...quiet].map(([by, count]) => ({ by, count })),
        report: [renderReport(kept), said].filter((x) => x !== "").join("\n"),
    });
}
/** Errors an early phase refused without stopping (a library name the program
 *  took), joined to whatever the rest of the compile found: first in the
 *  report, and the compile fails with them though every later phase passed. */
function withHeld(out, held) {
    if (held.length === 0)
        return out;
    const errors = [...held, ...out.errors];
    const diagnostics = [...collapse(held.map((e) => toDiagnostic(e, "error", "module"))), ...out.diagnostics];
    return {
        source: null, errors, warnings: out.warnings, ...(out.hints !== undefined ? { hints: out.hints } : {}),
        ...(out.sources !== undefined ? { sources: out.sources } : {}),
        diagnostics, report: renderReport(diagnostics),
    };
}
async function compileUnquieted(source, opts, seen) {
    let main;
    try {
        main = parseProgram(source);
    }
    catch (e) {
        // The recognition layer (parser.ts) recovers through known TS-isms and
        // raises them ALL as one DeclareErrors — flatten, so each gets its own
        // positioned diagnostic like check()'s errors always have.
        if (e instanceof DeclareErrors)
            return { source: null, errors: [...e.errors], warnings: [], ...diagnose([...e.errors], [], "syntax") };
        if (e instanceof DeclareError)
            return { source: null, errors: [e], warnings: [], ...diagnose([e], [], "syntax") };
        throw e;
    }
    const host = opts.host ?? NO_INCLUDES;
    // (which files are the class library's is the host's to say: IncludeHost.libraryRoot)
    const libraryRoot = host.libraryRoot === undefined ? null : host.libraryRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    const isLibraryFile = (id) => libraryRoot !== null && id.replace(/\\/g, "/").startsWith(libraryRoot + "/");
    const show = (id) => displayFile(id, opts.originDir ?? "", libraryRoot);
    const resolved = await resolveIncludes(main, host, opts.originDir ?? "");
    if (resolved.errors.length > 0) {
        return { source: null, errors: resolved.errors, warnings: [], ...diagnose(resolved.errors, [], "module") };
    }
    // Auto-include: pull the libraries that define the program's bare class
    // tags (`Gauge [ … ]` with no `include`, no inline class) — after explicit
    // includes, sharing their visited set so the two dedup. A no-op on a host
    // without the manifest (single-file compiles stay byte-identical).
    const auto = await resolveAutoIncludes(resolved.program, main.root, host, resolved.visited, source, programPrefix(opts));
    if (auto.errors.length > 0) {
        const es = [...auto.squats, ...auto.errors];
        return { source: null, errors: es, warnings: [], ...diagnose(es, [], "module") };
    }
    // a library name the program took is refused, but its declaration is whole:
    // the compile goes on, so the rest of what is wrong is said in the same run
    if (auto.squats.length > 0)
        seen.held = auto.squats;
    // The one self-contained source: explicit-include libraries, then auto-
    // included class libraries (both dependency-first, their own directives
    // cut), then the main file (its directives cut). With no includes and no
    // magic tags this is `source` unchanged, so single-file offsets are identical.
    // Script files splice in and include directives cut out in ONE pass (both
    // span sets are in the original text's coordinates). A missing script file
    // reports like a missing include.
    const scriptFileErrors = [];
    const mainSplices = [];
    const mainSource = await spliceScriptFiles(source, main.scriptFiles, main.scriptFileSpans, opts.originDir ?? "", host, scriptFileErrors, main.includeSpans, mainSplices);
    if (scriptFileErrors.length > 0) {
        return { source: null, errors: scriptFileErrors, warnings: [], ...diagnose(scriptFileErrors, [], "module") };
    }
    const libSources = [...resolved.sources, ...auto.sources];
    // Parallel to libSources: which FILE each prelude segment is, so a position
    // that lands in the prelude is rebased onto that file (makeRebaser).
    const libIds = [...resolved.sourceIds, ...auto.sourceIds];
    const libSplices = [...resolved.sourceSplices, ...auto.sourceSplices];
    const libFrom = [...resolved.sourceFrom, ...auto.sourceFrom];
    // Library-provided singletons ride in by MANIFEST RULE (`$provide` in
    // autoincludes.json): the FocusRing with any Control descendant (OL's
    // `canvas.focusclass` default, reborn), the Tooltip with any `tooltipLabel`
    // attribute — each suppressed when the author declares that name
    // themselves (the customization path). The trigger vocabulary and the
    // executor live below; the ASSOCIATIONS are the library's data.
    // The provided singletons the manifest grants this program, in rule order:
    // each becomes the LAST App child — appended to the tree after the parse, and
    // written into the emitted source at the App's close.
    const provided = [];
    {
        const byName = new Map(auto.program.classes.map((c) => [c.name, c]));
        const treeHas = (el, tag) => el.tag === tag || el.children.some((ch) => treeHas(ch, tag));
        // ── PROVIDED SINGLETONS — data, not code paths ────────────────────────
        // The library manifest's `$provide` rules say when a program has EARNED a
        // library-provided singleton (the FocusRing with any Control descendant;
        // the Tooltip with any `tooltipLabel` attribute). The compiler executes ONE
        // generic rule over a small trigger vocabulary — `baseUsed` (a declared
        // class descends from the named base) and `attributeUsed` (any element
        // sets the named attribute) — includes the class's own manifest file, and
        // splices `Class [ ],` as the LAST App child (source order stacks, so
        // last = above content). A program that declares its own instance or
        // class of that name suppresses the provision — the customization path.
        // Adding a provided singleton is a manifest edit, never a compiler edit.
        const descendsFromNamed = (name, base) => {
            const seen = new Set();
            for (let c = byName.get(name); c !== undefined && !seen.has(c.name); c = byName.get(c.base ?? "")) {
                if (c.name === base)
                    return true;
                seen.add(c.name);
                if (c.base === undefined || c.base === null)
                    break;
                if (c.base === base)
                    return true;
            }
            return false;
        };
        // An element's tag descends from a BUILT-IN base: walk the declared-class
        // chain to its terminal name, then the schema chain. This is what scopes
        // `attributeUsed` — on a View descendant a schema-owned name like `tooltipLabel`
        // can only mean the schema's slot (redeclaration is refused), but on a
        // Node-descended class an attribute named `tooltipLabel` is the AUTHOR'S slot and
        // must never trigger provision (David's catch).
        const tagDescendsFrom = (tag, base) => {
            let name = tag;
            const seen = new Set();
            while (byName.has(name) && !seen.has(name)) {
                seen.add(name);
                const b = byName.get(name)?.base;
                if (b === undefined || b === null)
                    return false;
                name = b;
            }
            const schema = Object.hasOwn(SCHEMAS, name) ? SCHEMAS[name] : null;
            return schema !== null && (schema.name === base || descendsFrom(schema, base));
        };
        const elUsesAttr = (el, name, onBase) => (el.attrs.some((a) => a.name === name) && (onBase === null || tagDescendsFrom(el.tag, onBase))) ||
            el.children.some((ch) => elUsesAttr(ch, name, onBase));
        const attrUsed = (name, onBase) => elUsesAttr(main.root, name, onBase) || auto.program.classes.some((c) => elUsesAttr(c.body, name, onBase));
        // The PROGRAM's own: its file and what it includes, never the library the
        // auto-include brought in — the library's controls bind keys of their own
        // (a Button's Space), which earn nothing.
        const libraryFiles = new Set(auto.sourceIds);
        const ownClasses = () => auto.program.classes.filter((c) => !libraryFiles.has(c.pos.file ?? ""));
        // `labelledKeyBindings` — a key binding the program labels (`label:` in a
        // `keyBindings` record): something a panel of shortcuts has to show
        const elLabelsKeys = (el) => el.attrs.some((a) => a.name === "keyBindings" && a.value.kind === "code" && /\blabel\s*:/.test(a.value.src)) ||
            el.children.some(elLabelsKeys);
        const labelledKeys = () => elLabelsKeys(main.root) || ownClasses().some((c) => elLabelsKeys(c.body));
        // `tagUsed` — the program writes an element of that class
        const tagUsed = (tag) => treeHas(main.root, tag) || ownClasses().some((c) => treeHas(c.body, tag));
        // The host's own type, not a convenient re-description of it. This cast used
        // to declare `resolveLibrary` SYNCHRONOUS — and when the include seam went
        // async the compiler believed the cast: `lib` became a Promise, `lib.canonical`
        // undefined, and `libSources.push(lib.source)` pushed undefined, so a
        // $provide'd class was silently never spliced. tsc could not object,
        // because the lie was written here. Reuse AutoIncludeHost's shape instead.
        const autoHost = host;
        // A provided class's file is spliced whole, after the include phase — so
        // the libraries it includes (a Tooltip is a Floating) are spliced first,
        // dependency-first and include-once, and its own `include` lines are
        // blanked (same length, so every position stays true). "missing" when there
        // is no such file, "present" when it is already in the program.
        const spliceProvided = async (path, from) => {
            const lib = await autoHost.resolveLibrary(path);
            if (lib === null || lib === undefined)
                return "missing";
            if (resolved.visited.has(lib.canonical) || libIds.includes(lib.canonical))
                return "present";
            const deps = [];
            const src = lib.source.replace(/^[ \t]*include[ \t]*\[([^\]]*)\]/gm, (m, list) => {
                for (const q of list.matchAll(/"([^"]+)"/g))
                    deps.push(q[1]);
                return m.replace(/[^\n]/g, " ");
            });
            // (a path is the including file's, beside it, as the include phase resolves one)
            const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
            for (const d of deps)
                await spliceProvided(dir + d, { how: "include", by: lib.canonical });
            libSources.push(src);
            libIds.push(lib.canonical);
            libFrom.push(from);
            libSplices.push([]); // a library file has no script splices of its own here
            return "added";
        };
        if (typeof autoHost.autoincludes === "function" && typeof autoHost.resolveLibrary === "function") {
            const manifest = autoHost.autoincludes();
            const rules = manifest["$provide"];
            if (Array.isArray(rules)) {
                for (const rule of rules) {
                    if (rule === null || typeof rule !== "object")
                        continue;
                    const r = rule;
                    const cls = typeof r.class === "string" ? r.class : null;
                    if (cls === null)
                        continue;
                    const when = r.when ?? {};
                    const triggered = (typeof when.baseUsed === "string" && auto.program.classes.some((c) => descendsFromNamed(c.name, when.baseUsed))) ||
                        (typeof when.attributeUsed === "string" &&
                            attrUsed(when.attributeUsed, typeof when.onBase === "string" ? when.onBase : null)) ||
                        (typeof when.tagUsed === "string" && tagUsed(when.tagUsed)) ||
                        (when.labelledKeyBindings === true && labelledKeys());
                    if (!triggered)
                        continue;
                    // the program provides its own
                    if (byName.has(cls) || treeHas(main.root, cls))
                        continue;
                    const path = manifest[cls];
                    if (typeof path !== "string")
                        continue;
                    const spliced = await spliceProvided(path, { how: "provided", by: null, name: cls });
                    // (a singleton's file already in the program is the program's own instance)
                    if (spliced !== "added")
                        continue;
                    provided.push({ cls, comment: typeof r.comment === "string" ? r.comment : `${cls} — provided with the class library` });
                }
            }
        }
        // ── DEFAULTS THAT ARE INSTANCES — the class's own data, read by one rule ──────
        // A built-in class may say a class-typed attribute's default is an instance of a class it names
        // (schema `defaultInstances`: the runtime imports no library class). Where the program's top view
        // can read that default — it sets nothing for the attribute, or its own definition reads `@name`
        // there (or calls a method, which may) — the class is included and the instance written in place:
        // the view's value where it sets none, beside its own setting its default (build.ts).
        if (typeof autoHost.autoincludes === "function" && typeof autoHost.resolveLibrary === "function") {
            const manifest = autoHost.autoincludes();
            const declared = new Map(auto.program.classes.map((c) => [c.name, c]));
            let terminal = main.root.tag;
            for (const seen = new Set(); declared.has(terminal) && !seen.has(terminal);) {
                seen.add(terminal);
                const b = declared.get(terminal).base;
                if (b === undefined || b === null)
                    break;
                terminal = b;
            }
            const seenAttr = new Set();
            for (let s = Object.hasOwn(SCHEMAS, terminal) ? SCHEMAS[terminal] : null; s !== null && s !== undefined; s = s.base) {
                for (const [attr, cls] of Object.entries(s.defaultInstances ?? {})) {
                    if (seenAttr.has(attr))
                        continue;
                    seenAttr.add(attr);
                    if (main.root.children.some((c) => c.name === attr))
                        continue; // an instance of its own, in place
                    const own = main.root.attrs.find((a) => a.name === attr);
                    const readsDefault = own !== undefined && own.value.kind === "code"
                        && (new RegExp("[@$]" + attr + "\\b").test(own.value.src) || /(?<![@\w$])[A-Za-z_$][\w$]*\s*\(/.test(own.value.src.replace(/@\w+(?:\.\w+)*\s*\(/g, "")));
                    if (own !== undefined && !readsDefault)
                        continue;
                    const path = manifest[cls];
                    if (typeof path !== "string")
                        continue;
                    const spliced = await spliceProvided(path, { how: "provided", by: null, name: cls });
                    if (spliced === "missing")
                        continue;
                    provided.push({ cls, name: attr, comment: `${main.root.tag}'s ${attr} by default: ${cls}`, ...(own !== undefined ? { asDefault: true } : {}) });
                }
            }
        }
    }
    let merged = libSources.length > 0
        ? libSources.join("\n") + "\n" + mainSource
        : mainSource;
    // Every phase below indexes into `merged`; the author indexes into their own
    // files. `rb` closes that gap on the way out (see makeRebaser): the prelude is
    // a sequence of whole files, each `source + "\n"`, so its segment table is
    // known exactly here — captured BEFORE the shows-lowering below edits the
    // main region.
    const preludeLen = merged.length - mainSource.length; // bytes; smallFieldWarnings scopes by it
    const segments = [];
    {
        let startLine = 1;
        for (let i = 0; i < libSources.length; i++) {
            const lines = countLines(libSources[i]);
            segments.push({ file: show(libIds[i]), source: libSources[i], splices: libSplices[i], startLine, lines });
            startLine += lines; // the joining "\n" closes the segment's last line; no blank line is added
        }
    }
    const posMap = makePosMapper(mainSource, mainSplices, segments, show);
    const rb = makeRebaser(mainSource, mainSplices, segments, show);
    const rbAll = (es) => es.map(rb);
    // Re-parse the merged source so every later phase indexes into ONE text.
    // (Each piece parsed cleanly on its own as a library / program, and a run of
    // top-level declarations followed by the main root is itself a valid program.)
    let program;
    try {
        program = parseProgram(merged);
        seen.flags = program.flags;
    }
    catch (e) {
        if (e instanceof DeclareError) {
            const es = rbAll([e]);
            return { source: null, errors: es, warnings: [], ...diagnose(es, [], "syntax") };
        }
        throw e;
    }
    // THE ONE PARSE. Every later phase works on this tree, and every position in
    // it is where the author wrote it. A phase that rewrites a body rewrites the
    // body's own text in place; the emitted source is the merged text with each
    // body put back over the span it came from (emittedSource, at the end).
    const spans = new Map();
    registerSpans(program, merged, spans);
    for (const p of provided) {
        // (a named default is the App's instance for the attribute of that name: `theme`, the App's
        // theme when it sets none, written in place as a program writes `theme: Paper [ ]`)
        const el = providedElement(p.cls, program.root.pos, p.name);
        if (p.asDefault === true)
            el.defaultOf = true;
        program.root.children.push(el);
    }
    // ── the LINK REGISTRY (location.md §0.3, registry.ts) ───────────────────
    // BEFORE the lowering, deliberately: these checks read the AUTHORED program
    // — the double-gate lint must see the author's visible, not the location
    // gate the lowering is about to synthesize. Authored names collected and
    // uniqueness-enforced; every literal reference resolved; the migration lint.
    const regResult = buildRegistry(program);
    const refResult = checkReferences(program, regResult.registry);
    const regErrors = rbAll([...regResult.errors, ...refResult.errors]);
    const regWarnings = rbAll([...regResult.warnings, ...refResult.warnings]);
    if (regErrors.length > 0)
        return { source: null, errors: regErrors, warnings: regWarnings, ...diagnose(regErrors, regWarnings, "structure") };
    const linkRegistry = {
        destinations: [...regResult.registry.destinations],
        anchors: Object.fromEntries(regResult.registry.anchors),
    };
    // Warnings this phase finds but cannot push yet — the Resolver (`r`, below)
    // owns the warning list and does not exist until after the lowering.
    const coldLoadWarnings = [];
    // ── `shows` LOWERING (location.md §0.4) ─────────────────────────────────
    // `shows = "why"` implies the visibility: the location's DESTINATION part
    // (the runtime strips its own trailing `@name` — app.destinationOf) equals
    // the name. Lowered HERE, on the tree, before check: everything downstream —
    // check, resolution, typecheck, DEP EXTRACTION, emission — then treats the
    // implied binding as authored code, so its `app.location` read is statically
    // wired like any other and the trusted path needs no special case. An
    // authored `visible` constraint ANDs on top (wrapped in place); an authored
    // literal `false` wins whole (shows adds a gate, never resurrects a hidden
    // view). The gate's code carries the `shows` attribute's position.
    {
        // Every `shows` name in the tree, with where it was written — so the
        // cold-load check below can say which names WOULD have worked.
        const showsNames = [];
        const gate = (name) => `app.destinationOf(app.location.address) == ${JSON.stringify(name)}`;
        const walk = (el) => {
            const sh = el.attrs.find((a) => a.name === "shows");
            if (sh !== undefined && sh.value.kind === "string") {
                showsNames.push({ name: sh.value.value, pos: sh.pos });
                const vis = el.attrs.find((a) => a.name === "visible");
                if (vis === undefined) {
                    const value = { kind: "code", src: ` ${gate(sh.value.value)} `, pos: sh.pos };
                    el.attrs.splice(el.attrs.indexOf(sh), 0, { name: "visible", value, pos: sh.pos });
                    spans.set(value, { start: sh.pos.offset, end: sh.pos.offset, field: "src", prefix: "visible = {", suffix: "}, " });
                }
                else if (vis.value.kind === "ident" && vis.value.name === "true") {
                    const at = vis.value.pos;
                    vis.value = { kind: "code", src: ` ${gate(sh.value.value)} `, pos: at };
                    spans.set(vis.value, { start: at.offset, end: at.offset + 4, field: "src", prefix: "{", suffix: "}" });
                }
                else if (vis.value.kind === "code") {
                    vis.value.src = ` (${gate(sh.value.value)}) && (${vis.value.src}) `;
                }
            }
            for (const c of el.children)
                walk(c);
        };
        walk(program.root); // App tree only — `shows` in a class body is a check error (§0.4)
        // THE COLD-LOAD CHECK (field report 2026-09-04). A `shows` name is not a
        // label — it lowers to `destinationOf(location) == name`, so it IS that
        // view's visibility. When the program's own initial `location` matches no
        // `shows` name, every such screen is born hidden and NOTHING says so: the
        // report's app rendered display:none forever on `location = ""` with
        // `shows = "home"`, and each screen's separately-authored `visible` was
        // evaluating correctly the whole time, which is what made it invisible in
        // both senses. Only a LITERAL location is judged — a `{ }` computes its
        // start and is none of this pass's business.
        // Only when EVERY top-level screen is `shows`-gated: an app whose default
        // view is an ordinary ungated child (birds' shelf IS the empty address) is
        // correct with a location no `shows` name matches, and warning there would
        // be noise on a working program. The bug is "nothing at all is visible on
        // a cold load", not "some screen isn't".
        if (showsNames.length > 0) {
            // the starting address: the program's own `location: Location [ address = … ]`, else ""
            const own = program.root.children.find((c) => c.name === "location" && c.tag === "Location");
            const loc = own?.attrs.find((a) => a.name === "address");
            const literal = loc === undefined ? "" : loc.value.kind === "string" ? loc.value.value : null;
            if (literal !== null) {
                // the runtime strips its own trailing `@anchor` before comparing
                const dest = literal.split("@")[0];
                const names = showsNames.map((s2) => s2.name);
                // Is there any VIEW child of the root that is NOT shows-gated (and not
                // hidden outright)? That child is the cold-load screen, and the app is
                // fine. Only children — a `shows` deeper in the tree gates a section of
                // an already-visible screen. And only views: a Dataset, a Time, a
                // layout at root is a child Element too, and counting one as "the
                // visible screen" silenced this warning on exactly the report's shape
                // (every real app keeps data at root) — caught in review, 2026-09-04.
                const bases = new Map(program.classes.map((c) => [c.name, c.base]));
                const isView = (tag) => {
                    const seen = new Set();
                    for (let t = tag; t !== undefined && !seen.has(t); t = bases.get(t)) {
                        seen.add(t);
                        const sch = SCHEMAS[t];
                        if (sch !== undefined)
                            return descendsFrom(sch, "View");
                    }
                    return false;
                };
                const ungated = program.root.children.some((c) => {
                    if (!isView(c.tag))
                        return false;
                    const sh = c.attrs.find((a) => a.name === "shows");
                    if (sh !== undefined)
                        return false;
                    const vis = c.attrs.find((a) => a.name === "visible");
                    return !(vis !== undefined && vis.value.kind === "ident" && vis.value.name === "false");
                });
                if (!ungated && !names.includes(dest)) {
                    for (const s2 of showsNames)
                        coldLoadWarnings.push(Diag.showsUnreachable(s2.name, dest, names, s2.pos));
                }
            }
        }
    }
    // ── `ResourcePath(path, true)` (paths.ts) ───────────────────────────────
    // Which source file each position of the merged text is in, and so the
    // folder a call written there is relative to. A call written as a BARE value
    // (`source = ResourcePath("badge/star.png", true)`, a FontFace's list item,
    // inside `url(…)`, a declaration's default) is a literal like any bare value:
    // it becomes its path here, before the check, which then sees the string the
    // slot takes. A call in a `{ }`, a method or a script is completed after the
    // typecheck, below.
    const paths = (() => {
        const fileSpans = [];
        for (let i = 0, at = 0; i < libSources.length; at += libSources[i].length + 1, i++)
            fileSpans.push({ start: at, end: at + libSources[i].length + 1, id: libIds[i] });
        return new SourcePaths(opts.originDir ?? "", host.here, host.libraryRoot, fileSpans, opts.served ?? []);
    })();
    // Where the text of each script FILE (`script [ "x.js" ]`) was spliced in. Such a file is
    // normally another project's JavaScript, used as it is: the compiler does not read it for
    // `ResourcePath` calls, complete them or warn about them. Known here only so its blocks are
    // passed over.
    const scriptFileBlocks = [];
    {
        const note = (base, splices) => {
            let delta = 0;
            for (const sp of splices) {
                if (sp.files.length > 0)
                    scriptFileBlocks.push([base + sp.start + delta, base + sp.start + delta + sp.text.length]);
                delta += sp.text.length - (sp.end - sp.start);
            }
        };
        for (let i = 0, at = 0; i < libSources.length; at += libSources[i].length + 1, i++)
            note(at, libSplices[i] ?? []);
        note(preludeLen, mainSplices);
    }
    const literalEdits = [];
    const loweredPaths = new WeakSet();
    const bareErrors = lowerBarePathCalls(program, merged, paths, literalEdits, loweredPaths);
    const errors = rbAll([...bareErrors, ...check(program)]);
    if (errors.length > 0)
        return { source: null, errors, warnings: [], ...diagnose(errors, [], "structure") };
    // Resolve EVERY body — the main tree's and every included class/theme/
    // style's — so no unresolved bare name reaches the self-contained output.
    const r = new Resolver(merged, program);
    r.canBundleScripts = opts.bundleScripts !== undefined;
    r.paths = paths;
    r.loweredPaths = loweredPaths;
    r.checkScripts(program);
    for (const cls of program.classes)
        r.resolveElement(cls.body, [], null);
    r.resolveElement(program.root, [], program.root);
    // the release the program says it was written for (migration.md §2.1)
    if (program.declareVersion !== undefined) {
        const { version, pos } = program.declareVersion;
        const order = compareReleases(version, DECLARE_VERSION);
        if (order > 0)
            r.errors.push(Diag.versionNewer(version, DECLARE_VERSION, pos));
        // "0.6" means any 0.6 release; "0.6.4" names one exactly, so a step after it
        // (0.6.4.1) is newer than the program
        else if (compareReleases(version, releaseDepth(version) >= 3 ? DECLARE_VERSION : DECLARE_VERSION.split(".").slice(0, releaseDepth(version)).join(".")) < 0)
            r.warnings.push(Diag.versionOlder(version, DECLARE_VERSION, (opts.mainId ?? "app.declare").split("/").pop(), pos));
    }
    r.warnings.push(...smallFieldWarnings(program, preludeLen));
    r.warnings.push(...pageLookupWarnings(program));
    r.warnings.push(...coldLoadWarnings);
    const idiom = idiomDiagnostics(program, r.schemas);
    r.warnings.push(...idiom.warnings);
    r.errors.push(...idiom.errors);
    const accessible = opts.accessibility ?? program.flags?.accessibility ?? true;
    const libraryAt = inLibrary(preludeLen, libSources, libIds, libFrom, isLibraryFile);
    r.warnInheritedModes(libraryAt);
    r.warnDuplicateRoles(libraryAt);
    r.warnRoleLiterals(libraryAt);
    r.warnDatapathReplaced(libraryAt);
    // A program's script name meeting a member inside a LIBRARY class is no
    // concern of the program's: the library never calls the program's script,
    // and its code is not the author's to rename (Cadence run 19, `duration`)
    for (let i = r.errors.length - 1; i >= 0; i--) {
        const e = r.errors[i];
        if (e.code === "DECLARE4045" && e.pos != null && libraryAt(e.pos.offset))
            r.errors.splice(i, 1);
    }
    for (let i = r.warnings.length - 1; i >= 0; i--) {
        const w = r.warnings[i];
        // a library hook named on… (TextInput's onEnter) is declared on purpose, for programs to override
        if ((w.code === "DECLARE4019" || w.code === "DECLARE4055" || w.code === "DECLARE4056") && w.pos != null && libraryAt(w.pos.offset))
            r.warnings.splice(i, 1);
        // a library control that takes the keys itself (Table, a listbox: its own arrow travel,
        // Space and Enter) replaces Control's on purpose, and its code is not the author's to change
        else if (w.code === "DECLARE4031" && w.pos != null && libraryAt(w.pos.offset))
            r.warnings.splice(i, 1);
    }
    const a11y = accessibilityDiagnostics(program, r.schemas, { inLibrary: libraryAt, warnings: accessible });
    r.errors.push(...a11y.errors);
    r.warnings.push(...a11y.warnings);
    const byPos = (a, b) => (a.pos?.offset ?? 0) - (b.pos?.offset ?? 0);
    r.errors.sort(byPos);
    r.warnings.sort(byPos);
    idiom.hints.push(...r.hints);
    idiom.hints.sort(byPos);
    const hs = () => rbAll(idiom.hints);
    if (r.errors.length > 0) {
        const es = rbAll(r.errors), ws = rbAll(r.warnings), ht = hs();
        return { source: null, errors: es, warnings: ws, hints: ht, ...diagnose(es, ws, "name", "name", ht) };
    }
    // Each body takes its own rewrites, applied to its text in place.
    applyBodyEdits(r.edits);
    // tsc over the resolved `{ }` bodies — a phase of every compile. The checker
    // is a direct import: there is no front-end that can forget to wire it, on
    // any host — only the lib.d.ts SOURCE differs per host (typecheck.ts
    // provideLib; an unregistered provider throws, never silently skips). A type
    // error blocks emission like any other, mapped to its `.declare` line
    // (DECLARE6001).
    const tc = typecheckBodies(merged, program, preludeLen, programPrefix(opts));
    const typeOracle = tc.oracle;
    {
        const typeErrors = rbAll(tc.errors);
        if (typeErrors.length > 0) {
            const ws = rbAll(r.warnings), ht = hs();
            return { source: null, errors: typeErrors, warnings: ws, hints: ht, ...diagnose(typeErrors, ws, "typecheck", "name", ht) };
        }
    }
    // A color written as CSS writes it (`"#4169E1"`, `"royalblue"`), wherever
    // TypeScript types it as a Color, runs as its number (typecheck.ts
    // colorLiterals): the CSS names' table stays out of the running program.
    if (tc.colors !== undefined) {
        for (const [owner, list] of tc.colors) {
            const o = owner;
            const field = "bodyPos" in owner ? "body" : "src";
            o[field] = applyEdits(o[field], list);
        }
    }
    // TS-only syntax is checked (above), then STRIPPED for emission
    // (strip-types.ts): bodies run as JavaScript in the zero-dependency runtime,
    // so `x as T`/`x!`/`<T>x` are removed from each body's text. `script { … }`
    // blocks are not stripped: a script block is real TypeScript
    // (`function f(n: number): number`), so it is genuinely transpiled, below.
    {
        const strip = (src, expression) => applyEdits(src, stripEditsFor(src, expression).map((e) => ({ ...e, text: e.text ?? "" })));
        // a body on a slot whose nothing is null (`T?`) may yield `?.`'s undefined
        // (the type check admits it, typecheck.ts): it lands as null. The leading
        // space a body has becomes the paren, so its columns hold
        const nulls = (lit, src) => lit.$nullsUndefined !== true || !/\?\.|(?<![\w$.])undefined(?![\w$])/.test(src) ? src
            : src.startsWith(" ") ? `(${src.slice(1)})??null` : `(${src})??null`;
        const stripElement = (el) => {
            for (const a of el.attrs)
                if (a.value.kind === "code")
                    a.value.src = nulls(a.value, strip(a.value.src, true));
            for (const d of el.decls)
                if (d.def?.kind === "code")
                    d.def.src = nulls(d.def, strip(d.def.src, true));
            for (const m of el.methods)
                m.body = strip(m.body, false);
            for (const c of el.children)
                stripElement(c);
        };
        stripElement(program.root);
        for (const cls of program.classes)
            stripElement(cls.body);
    }
    // A program that leaves the accessibility layer out carries none of it: every
    // `accessibility…` attribute and method goes, the library's included, so a
    // control costs what it did before the layer existed. Checked first (a broken
    // contract is a broken class whether or not it ships), removed for emission.
    if (!accessible) {
        const leave = (el) => {
            el.attrs = el.attrs.filter((a) => !a.name.startsWith("accessibility"));
            el.methods = el.methods.filter((m) => !m.name.startsWith("accessibility"));
            for (const c of el.children)
                leave(c);
        };
        leave(program.root);
        for (const cls of program.classes)
            leave(cls.body);
    }
    // ── `ResourcePath(path, true)`, COMPLETED (paths.ts) ────────────────────
    // Every call in a `{ }` value, a method or handler body and a script block
    // is given the folder of the source file it is written in, as a third
    // argument: an insertion, after the typecheck, so a program is checked
    // against the two arguments it writes. A `script { }` block written in a
    // .declare file is the program's own code and is completed like a method. A
    // script FILE's text is not read for this at all (scriptFileBlocks, above):
    // foreign script is handed a path by the Declare code that uses it. What each
    // call names is noted for the missing-file report and for a build.
    {
        const pathWarnings = [];
        const complete = (src, expression, offset, slot) => {
            const calls = pathCalls(src, expression);
            if (calls === null || calls.length === 0)
                return src;
            const folder = paths.folderAt(offset);
            const inserts = [];
            for (const c of calls) {
                if (c.plain)
                    continue;
                if (c.insertAt >= 0)
                    inserts.push({ start: c.insertAt, end: c.insertAt, text: ", " + JSON.stringify(folder) });
                // (what it names: its quoted path, or the folder its computed path begins in — the
                // source file's own when it begins with no literal)
                paths.note(offset, c.literal ?? "", c.computed, slot !== null ? { address: slot.address, suffix: slot.suffix } : { program: true });
            }
            return applyEdits(src, inserts);
        };
        const bases = new Map(program.classes.map((c) => [c.name, c.base]));
        const isIsland = (tag) => {
            const seen = new Set();
            for (let t = tag; t != null && !seen.has(t); t = bases.get(t)) {
                if (t === "AppIsland")
                    return true;
                seen.add(t);
            }
            return false;
        };
        const slotOf = (name, holder) => ({ address: name === "url" || name === "link", suffix: name === "program" && isIsland(holder.tag) ? ".declare" : "" });
        const walk = (el, parent) => {
            // (a State's override is its view's attribute)
            const sc = r.schemas[el.tag] ?? SCHEMAS[el.tag];
            const holder = sc !== undefined && (sc.name === "State" || descendsFrom(sc, "State")) && parent !== null ? parent : el;
            for (const a of el.attrs)
                if (a.value.kind === "code")
                    a.value.src = complete(a.value.src, true, a.value.pos.offset + 1, slotOf(a.name, holder));
            for (const d of el.decls)
                if (d.def?.kind === "code")
                    d.def.src = complete(d.def.src, true, d.def.pos.offset + 1, slotOf(d.name, el));
            for (const m of el.methods)
                m.body = complete(m.body, false, m.bodyPos.offset + 1, null);
            for (const c of el.children)
                walk(c, el);
        };
        walk(program.root, null);
        for (const cls of program.classes)
            walk(cls.body, null);
        for (const sc of program.scripts) {
            if (sc.compiled === true)
                continue;
            const at = Math.min(sc.span.end - 1, sc.span.end - sc.src.length - 1 + 2);
            if (scriptFileBlocks.some(([from, to]) => at >= from && at < to))
                continue;
            sc.src = complete(sc.src, false, at, null);
        }
        // A call that names nothing: the compiler knows the folder, so it can say.
        // (Where the host can tell: the filesystem's does; a fetch host is not asked.
        // Not for a `url` or a `link`, which may name an endpoint or a routed page.)
        if (typeof host.exists === "function") {
            const asked = new Map();
            const there = async (t) => {
                let v = asked.get(t);
                if (v === undefined) {
                    v = await host.exists(t);
                    asked.set(t, v);
                }
                return v;
            };
            for (const ref of paths.references) {
                if (ref.address || await there(ref.target))
                    continue;
                // (outside an attribute's value the path may be an island's program, named without its `.declare`)
                if (ref.program && !ref.folder && await there(ref.target + ".declare"))
                    continue;
                pathWarnings.push(Diag.pathNotFound(ref.written, show(ref.target), ref.folder, posOf(merged, ref.offset)));
            }
        }
        if (pathWarnings.length > 0) {
            r.warnings.push(...pathWarnings);
            r.warnings.sort((a, b) => (a.pos?.offset ?? 0) - (b.pos?.offset ?? 0));
        }
    }
    // `script { … }` → JavaScript. Unlike a `{ }` body — where a type annotation
    // is an error and only casts need removing — a script block is ordinary
    // TypeScript, so it is genuinely transpiled. Each block keeps its line count
    // (keepLines), so the emitted source stays line-for-line with the author's.
    {
        const hasImports = (src) => {
            try {
                const sf = ts.createSourceFile("s.ts", src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
                return sf.statements.some((st) => ts.isImportDeclaration(st));
            }
            catch {
                return false;
            }
        };
        const scripts = program.scripts;
        // the file a script block came from, as its author names it: a `script [ "x.ts" ]`
        // file, or the program's own for an inline block
        const blockWhere = (b) => {
            // its first written character: a block's text starts at the brace's newline,
            // a character before the file it came from begins
            const at = merged.indexOf(b.src, b.span.start);
            const lead = b.src.length - b.src.trimStart().length;
            const p = posMap?.(posOf(merged, (at >= 0 ? at : b.span.start) + lead)) ?? posOf(merged, (at >= 0 ? at : b.span.start) + lead);
            // the line its text starts on: the first written line, less the blank ones before it
            return { file: p.file ?? "the program's script", fileLine: p.line - (b.src.slice(0, lead).split("\n").length - 1) };
        };
        const blockFile = (b) => blockWhere(b).file;
        if (scripts.length > 0 && opts.bundleScripts !== undefined
            && scripts.some((s) => s.compiled !== true && hasImports(s.src))) {
            // IMPORTS PRESENT → the program's script module is real: every block, in
            // source order, concatenates into ONE module (cross-block references and
            // hoisted imports are the module's own semantics), the host's bundler
            // resolves and inlines the imports, and the result is re-embedded as a
            // single block — as a STRING LITERAL evaluated with `new Function`, so
            // the artifact stays self-contained source and no brace of the bundled
            // JS ever meets the tokenizer.
            const blocks = [...scripts].sort((a, b) => a.span.start - b.span.start);
            const entry = blocks.map((s) => s.src).join("\n\n");
            const visible = [...new Set(blocks.flatMap((s) => topLevelBindings(s.src)))];
            const bundled = await opts.bundleScripts(entry + `\nmodule.exports = { ${visible.join(", ")} };\n`, opts.originDir ?? ".");
            if ("error" in bundled) {
                const es = rbAll([new DeclareError(`script imports failed to bundle — ${bundled.error}`, posOf(merged, blocks[0].span.start))]);
                return { source: null, errors: es, warnings: [], ...diagnose(es, [], "module") };
            }
            // the module shares the runtime scope the block runs in (`$d`, expr.ts evalScript).
            // Named for a profiler (`declare-scripts/bundle`), with the file each run of
            // its lines came from (scriptRuns): a block's own file, a file it imports, or a
            // package. The bundle starts one line into the function's body (after the
            // destructuring line); script-map.ts measures the engine's own header.
            const starts = [];
            let at = 0;
            for (const b of blocks) {
                starts.push({ line: at, ...blockWhere(b) });
                at += b.src.split("\n").length + 1;
            }
            const runs = scriptRuns(bundled.code, bundled.map, starts);
            const blockSrc = ` const js = ${JSON.stringify(bundled.code)}; { const m = (globalThis.__declareScriptMap = globalThis.__declareScriptMap || {}); m["declare-scripts/bundle"] = { lead: 1, runs: ${JSON.stringify(runs)} }; } const module = { exports: {} }; new Function("module", "exports", "$d", "const { " + Object.keys($d).join(", ") + " } = $d; return (function () {\\n" + js + "\\n})();\\n//# sourceURL=declare-scripts/bundle")(module, module.exports, $d); ${BINDINGS_MARK} return module.exports; `;
            for (const s of blocks)
                s.src = keepLines(s === blocks[0] ? blockSrc : " ", s.src);
            blocks[0].compiled = true;
        }
        else if (scripts.length > 0 && !scripts.some((s) => s.compiled === true)) {
            // NO imports → still ONE shared scope: every block, in source order,
            // transpiles and concatenates into a single evaluated body with ONE
            // bindings return — a block-2 function calling block-1's (or mutating
            // its state) resolves lexically, exactly as the checker, which
            // concatenates the blocks ambient, already vouches. The trailing
            // `return { … }` (the union of every block's top-level names) is what
            // lets the runtime evaluate with `new Function` and receive the
            // bindings — there is no other way to enumerate a function's scope,
            // and doing it here keeps the artifact self-contained. The FIRST block
            // carries the merged body, the rest are empty (the imports branch's shape).
            const blocks = [...scripts].sort((a, b) => a.span.start - b.span.start);
            // comments dropped: the bindings tail goes on the last line, where a
            // script's own trailing `// …` would swallow it ("A is not defined")
            const jsOf = blocks.map((s) => ts.transpileModule(s.src, {
                compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, isolatedModules: true, removeComments: true },
                reportDiagnostics: false,
            }).outputText.trim());
            const js = jsOf.join("\n;");
            const names = [...new Set(blocks.flatMap((s) => topLevelBindings(s.src)))];
            const tail = names.length > 0 ? ` ${BINDINGS_MARK} return { ${names.join(", ")} };` : "";
            // the file each block's lines came from, for a profiler (expr.ts evalScript
            // names the function `declare-scripts` and records where its lines start);
            // on the first line, so no line moves
            const runs = [];
            let line = 0;
            blocks.forEach((b, i) => { runs.push([line, blockFile(b)]); line += (jsOf[i] ?? "").split("\n").length; });
            const map = `{ const m = (globalThis.__declareScriptMap = globalThis.__declareScriptMap || {}); m["declare-scripts"] = Object.assign(m["declare-scripts"] || {}, { runs: ${JSON.stringify(runs)} }); }`;
            for (const s of blocks)
                s.src = keepLines(s === blocks[0] ? " " + map + " " + js + tail + " " : " ", s.src);
            if (tail !== "")
                blocks[0].compiled = true;
        }
    }
    // Final phase (NOT opt-in): static dependency extraction (docs/system-design/constraints.md
    // §5). Every reactive read in a resolved body is an explicit
    // `this.…`/`parent.…`/`classroot.…`/`:path`, so each `{ }` constraint is
    // annotated with its read-paths, serialized in walk order. Folding this INTO
    // compile() is the whole point: `deps` is part of the ONE result every caller
    // renders, so no client re-runs the extractor or forgets it. An analyzable
    // constraint is wired to its read-paths; an UNANALYZABLE one (a §3 residue)
    // is a BLOCKING error that names the fix (constraints.md §3 + diagnostics.md
    // §4) — never a silent fallback. Legitimate calls into language methods are
    // analyzable via their declared effect signatures (effects.ts), so only
    // genuinely-dynamic targets — indexing by a runtime value, a computed
    // datapath, node-collection aggregation, or an opaque call — reach this error.
    //
    // Static `:path` checking against declared schemas (B4, language §9) runs
    // first, where cursor expressions are explicit. The named `schema =` forms
    // resolve first (typed data — idempotent; errors were check()'s to report).
    const depProgram = program;
    resolveShapes(depProgram, (n) => Object.hasOwn(SCHEMAS, n));
    {
        const schemaErrors = rbAll(schemaCheck(depProgram));
        if (schemaErrors.length > 0) {
            const ws = rbAll(r.warnings), ht = hs();
            return { source: null, errors: schemaErrors, warnings: ws, hints: ht, ...diagnose(schemaErrors, ws, "structure", "name", ht) };
        }
    }
    const residue = annotateProgram(depProgram, typeOracle).errors;
    if (residue.length > 0) {
        const errs = rbAll(residue
            .sort((a, b) => a.offset - b.offset)
            .map((e) => Diag.residue(e.message, posOf(merged, e.offset))));
        const ws = rbAll(r.warnings), ht = hs();
        return { source: null, errors: errs, warnings: ws, hints: ht, ...diagnose(errs, ws, "constraint", "name", ht) };
    }
    // The navigation relation (capabilities.md §6): AUTHORED `link` attributes
    // are the ground truth (attachAuthoredLinks — a literal slot becomes {href}
    // directly); handler inference (extractLinks) remains for the un-migrated
    // corpus, attaching only where no authored link exists.
    attachAuthoredLinks(depProgram);
    extractLinks(depProgram);
    // the registry's warnings are on the author's files already (rebased where made)
    const okWarnings = [...rbAll(r.warnings), ...regWarnings];
    const okHints = hs();
    const shown = (id) => id === null ? null : show(id);
    const sources = [
        { file: "", how: "program", by: null },
        ...libIds.map((id, i) => ({ file: shown(id), ...libFrom[i], by: shown(libFrom[i].by) })),
    ];
    const resources = paths.references.map(({ path, target, folder, library, stem, address }) => ({ path, target, folder, library, stem, address }));
    const result = { sources, resources, source: emittedSource(merged, spans, provided, literalEdits), deps: serializeDeps(depProgram), links: serializeLinks(depProgram), linkRegistry, errors: [], warnings: okWarnings, hints: okHints, ...diagnose([], okWarnings, "name", "name", okHints) };
    // The program's own positions, from the merged text onto the author's
    // files — last, once nothing more here reads them as merged coordinates.
    // Every consumer builds from this program (programFromCompiled, the compile
    // worker, the cache's programJson); a bare re-parse of `source` does not
    // carry them, because the emitted text gathers the scripts into one block
    // and its lines are not the merged text's.
    if (posMap !== null)
        applyLineMap(depProgram, programLineMap(countLines(merged), (line) => posMap({ line, col: 1 })));
    return attachProgram(result, depProgram);
}
/** Apply non-overlapping edits to `text` in one pass, each span in `text`'s own
 *  coordinates. Insertions at the same offset land in reverse order of the
 *  list — what applying them one at a time, highest offset first, produces. */
function applyEdits(text, edits) {
    if (edits.length === 0)
        return text;
    const order = edits.map((e, i) => ({ e, i })).sort((a, b) => a.e.start - b.e.start || b.i - a.i);
    const parts = [];
    let at = 0;
    for (const { e } of order) {
        parts.push(text.slice(at, e.start), e.text);
        at = e.end;
    }
    parts.push(text.slice(at));
    return parts.join("");
}
/** Is `body` the text at `start`, but for each `@name` read the lexer carries as `$name`
 *  (parser.ts, style.md Part V.3)? */
function sameBody(text, body, start) {
    if (text.startsWith(body, start))
        return true;
    if (start + body.length > text.length)
        return false;
    for (let i = 0; i < body.length; i++) {
        const t = text.charCodeAt(start + i), b = body.charCodeAt(i);
        if (t !== b && !(b === 36 && t === 64))
            return false; // `$` in the body, `@` in the text
    }
    return true;
}
/** Record every body's span in `text` — each code value, method body, style
 *  field and script — keyed by the tree node that holds its text. A body whose
 *  text is not found verbatim at its span is left out (nothing to put back). */
function registerSpans(program, text, spans) {
    const add = (owner, field, start) => {
        const body = owner[field];
        if (!sameBody(text, body, start))
            return;
        // a bare `@name.a` value is emitted in the braces it stands for
        const bare = owner.bare === true;
        spans.set(owner, { start, end: start + body.length, field, prefix: bare ? "{ " : "", suffix: bare ? " }" : "" });
    };
    // `value <-> place` is emitted as what it lowered to — `value = { place }`
    // and `commit(v: any) { place = v }`, each body as resolved — so text that
    // is parsed again (a compile that crossed a worker boundary) holds no
    // shorthand to lower a second time, unresolved
    const twoWay = (el, a) => {
        const m = el.methods.find((x) => x.name === "commit" && x.bodyPos === a.pos);
        const op = text.indexOf("<->", a.pos.offset);
        const v = a.value;
        if (m === undefined || op < 0 || op > v.pos.offset)
            return false;
        let end;
        if (v.kind === "path") {
            const lit = /^:(?:[^\s,[\]]|\[[^\]]*\])+/.exec(text.slice(v.pos.offset));
            if (lit === null)
                return false;
            end = v.pos.offset + lit[0].length;
            spans.set({ src: "= " + lit[0] }, { start: op, end, field: "src", prefix: "", suffix: "" });
        }
        else if (text[v.pos.offset] === "{") {
            end = v.pos.offset + 1 + v.src.length + 1;
            if (text[end - 1] !== "}")
                return false;
            spans.set(a.value, { start: op, end, field: "src", prefix: "= {", suffix: "}" });
        }
        else {
            if (!text.startsWith(v.src, v.pos.offset))
                return false;
            end = v.pos.offset + v.src.length;
            spans.set(a.value, { start: op, end, field: "src", prefix: "= { ", suffix: " }" });
        }
        spans.set(m, { start: end, end, field: "body", prefix: ", commit(v: any) {", suffix: "}" });
        return true;
    };
    const walk = (el) => {
        for (const a of el.attrs) {
            if (a.shorthand === true && twoWay(el, a))
                continue;
            if (a.value.kind === "code")
                add(a.value, "src", a.value.pos.offset + 1);
        }
        for (const d of el.decls)
            if (d.def?.kind === "code")
                add(d.def, "src", d.def.pos.offset + 1);
        for (const m of el.methods)
            if (!spans.has(m))
                add(m, "body", m.bodyPos.offset + 1);
        for (const c of el.children)
            walk(c);
    };
    walk(program.root);
    for (const c of program.classes)
        walk(c.body);
    for (const sc of program.scripts)
        add(sc, "src", sc.span.end - sc.src.length - 1);
}
/** Apply the Resolver's rewrites to the bodies they belong to: each edit names
 *  its owner, and its offsets are the owner's body start plus a position in
 *  the body's text. */
function applyBodyEdits(edits) {
    const byOwner = new Map();
    for (const e of edits) {
        if (e.owner === undefined)
            throw new Error("compile: a rewrite with no body to apply it to");
        const list = byOwner.get(e.owner);
        if (list === undefined)
            byOwner.set(e.owner, [e]);
        else
            list.push(e);
    }
    for (const [owner, list] of byOwner) {
        const isMethod = "bodyPos" in owner;
        const o = owner;
        const field = isMethod ? "body" : "src";
        const base = (isMethod ? o.bodyPos : o.pos).offset + 1;
        const rel = list.map((e) => ({ start: e.start - base, end: e.end - base, text: e.text }));
        o[field] = applyEdits(o[field], rel);
        bodyRewrites.set(owner, rel.sort((a, b) => a.start - b.start));
        if (isMethod && list.some((e) => e.super === true))
            owner.usesSuper = true;
    }
}
/** A provided singleton's element, `Class [ ]`, placed at `pos`. */
function providedElement(cls, pos, name) {
    const el = parseProgram(`App [ ${name !== undefined ? name + ": " : ""}${cls} [ ] ]`).root.children[0];
    const place = (e) => { e.pos = pos; for (const c of e.children)
        place(c); };
    place(el);
    return el;
}
/** The emitted source: the merged text with every body's final text over its
 *  span, a lowering's created bodies written in, and the provided singletons
 *  as the App's last children. */
function emittedSource(merged, spans, provided, literalEdits = []) {
    // (a bare value the compile wrote as its literal — a ResourcePath call: paths.ts)
    const edits = [...literalEdits];
    for (const [owner, sp] of spans) {
        edits.push({ start: sp.start, end: sp.end, text: sp.prefix + owner[sp.field] + sp.suffix });
    }
    if (provided.length > 0) {
        // The preceding member may have closed INLINE (no trailing comma — the
        // inline-]& rule), so the terminator is added when the last non-space
        // character before the close isn't one already.
        const close = appCloseBracket(merged);
        if (close >= 0) {
            let i = close - 1;
            while (i >= 0 && /\s/.test(merged[i]))
                i--;
            const needsComma = i >= 0 && merged[i] !== "," && merged[i] !== "[";
            const text = (needsComma ? "," : "") + provided.map((p) => `\n    // ${p.comment}\n\n    ${p.name !== undefined ? p.name + ": " : ""}${p.cls} [ ],\n`).join("");
            edits.push({ start: close, end: close, text });
        }
    }
    return applyEdits(merged, edits);
}
/** A script block's emitted JavaScript, padded with trailing newlines to the
 *  line count of the source it replaces, so every later position still rebases
 *  by line (makeRebaser). Transpiling drops lines — an `interface` vanishes —
 *  and the merged body of several blocks lands in the first; when that body is
 *  longer than the first block, the lines after it shift by the excess. */
function keepLines(js, replaced) {
    const short = countLines(replaced) - countLines(js);
    return short > 0 ? js + "\n".repeat(short) : js;
}
/** The offset of the ROOT App's own closing `]` in `src` — a balanced scan
 *  from its opening bracket, skipping `{ }` code islands and string/template/
 *  comment spans, so a `]` anywhere else (a trailing `script { }` holding
 *  `lay[id]`, a `class` after the root, a bracket inside a `{ }` body) can
 *  never be mistaken for it. Returns -1 when the root cannot be located.
 *
 *  Replaces `lastIndexOf("]")`, whose "the App is the last thing in the file"
 *  assumption broke every documented-legal ordering that puts a declaration
 *  after the root (found 2026-09-02: an auto-provided singleton spliced INTO
 *  a trailing script's `lay[id]`, and the program died in evalScript). */
function appCloseBracket(src) {
    let rootStart;
    try {
        rootStart = parseProgram(src).root.pos.offset;
    }
    catch {
        return -1;
    }
    const n = src.length;
    // the root tag's own opening `[` (only whitespace/ident between the tag
    // start and it — no islands to worry about here)
    let i = src.indexOf("[", rootStart);
    if (i < 0)
        return -1;
    let depth = 0;
    for (; i < n; i++) {
        const c = src[i];
        if (c === '"' || c === "'") { // string
            i++;
            while (i < n && src[i] !== c) {
                if (src[i] === "\\")
                    i++;
                i++;
            }
            continue;
        }
        if (c === "`") { // template — skip to its close, honoring `${ }` (which may hold brackets)
            i++;
            for (let td = 0; i < n; i++) {
                if (src[i] === "\\") {
                    i++;
                    continue;
                }
                if (td === 0 && src[i] === "`")
                    break;
                if (src[i] === "$" && src[i + 1] === "{") {
                    td++;
                    i++;
                    continue;
                }
                if (td > 0 && src[i] === "}")
                    td--;
            }
            continue;
        }
        if (c === "/" && src[i + 1] === "/") {
            while (i < n && src[i] !== "\n")
                i++;
            continue;
        }
        if (c === "/" && src[i + 1] === "*") {
            i += 2;
            while (i < n && !(src[i] === "*" && src[i + 1] === "/"))
                i++;
            i++;
            continue;
        }
        if (c === "{") { // a `{ }` code body is opaque — skip it whole (its brackets are TS, not structure)
            let bd = 1;
            i++;
            for (; i < n && bd > 0; i++) {
                const d = src[i];
                if (d === '"' || d === "'") {
                    i++;
                    while (i < n && src[i] !== d) {
                        if (src[i] === "\\")
                            i++;
                        i++;
                    }
                    continue;
                }
                if (d === "`") {
                    i++;
                    for (let td = 0; i < n; i++) {
                        if (src[i] === "\\") {
                            i++;
                            continue;
                        }
                        if (td === 0 && src[i] === "`")
                            break;
                        if (src[i] === "$" && src[i + 1] === "{") {
                            td++;
                            i++;
                            continue;
                        }
                        if (td > 0 && src[i] === "}")
                            td--;
                    }
                    continue;
                }
                if (d === "/" && src[i + 1] === "/") {
                    while (i < n && src[i] !== "\n")
                        i++;
                    continue;
                }
                if (d === "/" && src[i + 1] === "*") {
                    i += 2;
                    while (i < n && !(src[i] === "*" && src[i + 1] === "/"))
                        i++;
                    i++;
                    continue;
                }
                if (d === "{")
                    bd++;
                else if (d === "}")
                    bd--;
            }
            i--; // the for-loop's i++ will re-advance past the closing brace
            continue;
        }
        if (c === "[")
            depth++;
        else if (c === "]") {
            depth--;
            if (depth === 0)
                return i;
        }
    }
    return -1;
}
/** A BARE `ResourcePath("path", true)` — an attribute's value, a declaration's
 *  default, an item of a list, the argument of a face's `url(…)` — becomes the
 *  string it means, in the tree and (through `edits`) in the emitted text. Its
 *  arguments are literals, as a bare value's are: a quoted path, and `true` or
 *  `false`. `lowered` collects the literals made, which are a source file's own
 *  paths already. Returns the calls written otherwise, as errors. */
function lowerBarePathCalls(program, text, paths, edits, lowered) {
    const errors = [];
    const bases = new Map(program.classes.map((c) => [c.name, c.base]));
    const descends = (tag, base) => {
        const seen = new Set();
        for (let t = tag; t != null && !seen.has(t); t = bases.get(t)) {
            if (t === base)
                return true;
            seen.add(t);
        }
        return false;
    };
    /** The end of the call that starts at `at`: past its closing parenthesis. */
    const callEnd = (at) => {
        let i = text.indexOf("(", at), depth = 0;
        for (; i >= 0 && i < text.length; i++) {
            const c = text[i];
            if (c === '"' || c === "'") {
                for (i++; i < text.length && text[i] !== c; i++)
                    if (text[i] === "\\")
                        i++;
            }
            else if (c === "(")
                depth++;
            else if (c === ")" && --depth === 0)
                return i + 1;
        }
        return -1;
    };
    const one = (lit, slot, holder) => {
        if (lit.kind === "list") {
            for (const i of lit.items)
                one(i, slot, holder);
            return;
        }
        if (lit.kind !== "call")
            return;
        if (lit.name !== "ResourcePath") {
            for (const a of lit.args)
                one(a, slot, holder);
            return;
        }
        const [p, rel] = lit.args;
        const flag = rel === undefined ? false : rel.kind === "ident" && (rel.name === "true" || rel.name === "false") ? rel.name === "true" : null;
        const end = callEnd(lit.pos.offset);
        if (lit.args.length < 1 || lit.args.length > 2 || p.kind !== "string" || flag === null || end < 0) {
            errors.push(Diag.pathCallNotLiteral(lit.pos));
            return;
        }
        const whole = /^[a-z][a-z0-9+.-]*:/i.test(p.value) || p.value.startsWith("/") || p.value === "";
        const value = flag && !whole ? paths.folderAt(lit.pos.offset) + p.value : p.value;
        if (flag)
            paths.note(lit.pos.offset, p.value, false, { address: slot === "url" || slot === "link", suffix: slot === "program" && descends(holder.tag, "AppIsland") ? ".declare" : "" });
        edits.push({ start: lit.pos.offset, end, text: JSON.stringify(value) });
        const o = lit, pos = lit.pos;
        for (const k of Object.keys(o))
            delete o[k];
        o.kind = "string";
        o.value = value;
        o.pos = pos;
        lowered.add(lit);
    };
    const walk = (el, parent) => {
        // (a State's override is its view's attribute)
        const holder = descends(el.tag, "State") && parent !== null ? parent : el;
        for (const a of el.attrs)
            one(a.value, a.name, holder);
        for (const d of el.decls)
            if (d.def !== null)
                one(d.def, d.name, el);
        for (const c of el.children)
            walk(c, el);
    };
    walk(program.root, null);
    for (const cls of program.classes)
        walk(cls.body, null);
    return errors;
}
function countLines(s) {
    let n = 1;
    for (let i = 0; i < s.length; i++)
        if (s[i] === "\n")
            n++;
    return n;
}
/** A canonical include id as the author would write it: relative to the
 *  program's directory when it lives under it (the usual `rooms/x.declare`),
 *  else as the host named it (a library file, an absolute path, a URL). */
/** Is a position in the class library — in the prelude, and not one of the
 *  program's own files? Those are the files the main file includes, and the
 *  files they include, outside the library: an app split into parts is
 *  checked in every part, as the library (which its own tests hold) is not. */
function inLibrary(preludeLen, sources, ids, from, isLibraryFile) {
    const index = new Map(ids.map((id, i) => [id, i]));
    const own = (i, depth = 0) => {
        const f = from[i];
        if (f === undefined || f.how !== "include" || isLibraryFile(ids[i]) || depth > ids.length)
            return false;
        if (f.by === null)
            return true;
        const by = index.get(f.by);
        return by !== undefined && own(by, depth + 1);
    };
    const ranges = [];
    for (let i = 0, at = 0; i < sources.length; at += sources[i].length + 1, i++)
        if (own(i))
            ranges.push([at, at + sources[i].length]);
    return (offset) => offset < preludeLen && !ranges.some(([a, b]) => offset >= a && offset < b);
}
function displayFile(id, originDir, libraryRoot) {
    if (originDir !== "") {
        const dir = originDir.endsWith("/") ? originDir : originDir + "/";
        if (id.startsWith(dir))
            return id.slice(dir.length);
    }
    // a class-library file (auto-included, so never under the program's
    // directory): name it from the library's root, `library/…`, the way the map
    // names it — the host says where that root is (IncludeHost.libraryRoot)
    const at = id.replace(/\\/g, "/");
    if (libraryRoot !== null && at.startsWith(libraryRoot + "/"))
        return "library/" + at.slice(libraryRoot.length + 1);
    return id;
}
function makeRebaser(mainSource, mainSplices, segments, display) {
    const map = makePosMapper(mainSource, mainSplices, segments, display);
    if (map === null)
        return (e) => e;
    // the error's own place, and any it names ("first at …"), mapped alike
    return (e) => e.pos === undefined ? e
        : new DeclareError(e.template, map(e.pos), { code: e.code, hint: e.hint, ...(e.related !== undefined ? { related: e.related.map((r) => map(r)) } : {}) });
}
/** A merged-text position → where the author wrote it (null: the merged text
 *  IS the author's file, nothing to map). The one mapping behind diagnostics
 *  (makeRebaser) and the program's own positions (programLineMap). */
function makePosMapper(mainSource, mainSplices, segments, display) {
    if (segments.length === 0 && mainSplices.length === 0)
        return null;
    const last = segments[segments.length - 1];
    const preludeLines = last === undefined ? 0 : last.startLine + last.lines - 1;
    const mainStarts = lineStarts(mainSource);
    const segStarts = new Map();
    const backs = new Map();
    const backOf = (spliced, splices, file) => {
        let back = backs.get(splices);
        if (back === undefined) {
            back = carryBack(spliced, splices, file, display);
            backs.set(splices, back);
        }
        return back;
    };
    return (p) => {
        const line = p.line - preludeLines;
        if (line < 1) {
            // inside the prelude: find the segment, rebase onto its own lines
            const seg = segments.find((s) => p.line >= s.startLine && p.line < s.startLine + s.lines) ?? last;
            let starts = segStarts.get(seg);
            if (starts === undefined) {
                starts = lineStarts(seg.source);
                segStarts.set(seg, starts);
            }
            const offset = (starts[p.line - seg.startLine] ?? 0) + Math.max(0, p.col - 1);
            return backOf(seg.source, seg.splices, seg.file)(offset);
        }
        return backOf(mainSource, mainSplices, undefined)((mainStarts[line - 1] ?? 0) + Math.max(0, p.col - 1));
    };
}
/** The program's positions as RUNS of lines — `[firstLine, count, fileIndex,
 *  firstFileLine]`, file 0 the program's own — so the runtime's positions
 *  (explain, the wake trace, a runtime error) name the author's file and line,
 *  not a line of the merged text the program was parsed from. `lineOf` maps a
 *  line of that text; `n` is its line count. */
function programLineMap(n, lineOf) {
    const files = [""];
    const runs = [];
    for (let line = 1; line <= n; line++) {
        const p = lineOf(line);
        let fi = files.indexOf(p.file ?? "");
        if (fi < 0) {
            fi = files.length;
            files.push(p.file);
        }
        const r = runs[runs.length - 1];
        if (r !== undefined && r[2] === fi && r[3] + r[1] === p.line && r[0] + r[1] === line)
            r[1]++;
        else
            runs.push([line, 1, fi, p.line]);
    }
    return { files, runs };
}
/** The offsets at which each line of `source` starts. */
function lineStarts(source) {
    const starts = [0];
    for (let i = 0; i < source.length; i++)
        if (source[i] === "\n")
            starts.push(i + 1);
    return starts;
}
/** Carry an offset in a spliced source back through its splices: to the line
 *  the author wrote in `file` (the program itself when undefined), or — inside
 *  a script file's spliced block — to that line of the script file, named. A
 *  position on a block's own `script {` wrapper lands on the directive. */
function carryBack(spliced, splices, file, display) {
    // the text the author wrote: each splice's text put back to what it replaced
    let original = "";
    let cursor = 0;
    let delta = 0;
    for (const sp of splices) {
        const at = sp.start + delta;
        original += spliced.slice(cursor, at) + sp.was;
        cursor = at + sp.text.length;
        delta += sp.text.length - (sp.end - sp.start);
    }
    original += spliced.slice(cursor);
    const starts = lineStarts(original);
    const posIn = (offset, lines, file) => {
        let lo = 0, hi = lines.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lines[mid] <= offset)
                lo = mid;
            else
                hi = mid - 1;
        }
        return { line: lo + 1, col: offset - lines[lo] + 1, offset, ...(file === undefined ? {} : { file }) };
    };
    return (offset) => {
        let delta = 0;
        for (const sp of splices) {
            const at = sp.start + delta;
            if (offset < at)
                break;
            if (offset < at + sp.text.length) {
                const rel = offset - at;
                let i = sp.files.length - 1;
                while (i >= 0 && sp.files[i].at > rel)
                    i--;
                if (i >= 0) {
                    // each block is `script … {\n<body>\n}`, joined to the next by a blank line
                    const block = sp.files[i];
                    const end = i + 1 < sp.files.length ? sp.files[i + 1].at - 2 : sp.text.length;
                    const body = sp.text.slice(block.at + block.open, end - 2);
                    const inBody = rel - block.at - block.open;
                    if (inBody >= 0 && inBody <= body.length)
                        return posIn(inBody, lineStarts(body), display(block.file));
                }
                return posIn(sp.start, starts, file);
            }
            delta += sp.text.length - (sp.end - sp.start);
        }
        return posIn(offset - delta, starts, file);
    };
}
/** Line/col/offset for a byte offset into `source` — positions a dep-residue
 *  error (a rare path, so a linear scan is fine). */
/** Where each run of a script bundle's lines came from: `[firstLine, file]`, a new
 *  run where the file changes. From the bundler's source map, where it gave one:
 *  a line of its input (`<stdin>`, the blocks joined) is the block's file (`starts`:
 *  the line each block starts on in that input, and its file); any other source is
 *  the file the bundle read (a relative import, `node_modules/<package>/…`).
 *  Without a map, from the bundler's own `// path` comments, the blocks unnamed. */
function scriptRuns(code, map, starts) {
    // `[firstLine, file]`, or for the program's own files `[firstLine, file, itsLine]`:
    // a new run wherever the file changes, or (with a line) where the two stop moving together
    const runs = [];
    const add = (line, file, fileLine) => {
        const last = runs[runs.length - 1];
        if (last !== undefined && last[1] === file && (fileLine === undefined || (last[2] !== undefined && last[2] - last[0] === fileLine - line)))
            return;
        runs.push(fileLine === undefined ? [line, file] : [line, file, fileLine]);
    };
    const blockAt = (line) => {
        let b0 = starts[0];
        for (const b of starts) {
            if (b.line > line)
                break;
            b0 = b;
        }
        return b0 === undefined ? { file: "the program's script" } : { file: b0.file, ...(b0.fileLine !== undefined ? { fileLine: b0.fileLine + (line - b0.line) } : {}) };
    };
    let parsed = null;
    try {
        parsed = map !== undefined ? JSON.parse(map) : null;
    }
    catch {
        parsed = null;
    }
    if (parsed !== null && typeof parsed.mappings === "string") {
        const sources = parsed.sources ?? [];
        let src = 0, orig = 0;
        parsed.mappings.split(";").forEach((line, g) => {
            let first = null;
            for (const seg of line.split(",")) {
                if (seg === "")
                    continue;
                const v = vlq(seg);
                if (v.length >= 4) {
                    src += v[1];
                    orig += v[2];
                    if (first === null)
                        first = [src, orig];
                }
            }
            if (first === null)
                return;
            const name = sources[first[0]] ?? "";
            // a package's own files are the package (its source map may name dozens)
            const pkg = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(name);
            if (/(^|\/)<stdin>$/.test(name)) {
                const b = blockAt(first[1]);
                add(g, b.file, b.fileLine);
            }
            else if (pkg !== null)
                add(g, `node_modules/${pkg[1]}`);
            else
                add(g, name.replace(/^(\.\/)+/, ""), first[1] + 1);
        });
        return runs;
    }
    code.split("\n").forEach((l, i) => { const m = /^\/\/ (<stdin>|\S+\.[cm]?[jt]sx?)$/.exec(l); if (m !== null)
        add(i, m[1] === "<stdin>" ? starts[0]?.file ?? "the program's script" : (/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(m[1]) !== null ? `node_modules/${/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(m[1])[1]}` : m[1])); });
    return runs;
}
/** A source map segment's Base64 VLQ values. */
function vlq(seg) {
    const out = [];
    let value = 0, shift = 0;
    for (const ch of seg) {
        const d = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(ch);
        if (d < 0)
            break;
        value += (d & 31) << shift;
        if (d & 32) {
            shift += 5;
            continue;
        }
        out.push(value & 1 ? -(value >>> 1) : value >>> 1);
        value = 0;
        shift = 0;
    }
    return out;
}
function posOf(source, offset) {
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < offset && i < source.length; i++) {
        if (source[i] === "\n") {
            line++;
            lineStart = i + 1;
        }
    }
    return { line, col: offset - lineStart + 1, offset };
}
class Resolver {
    errors = [];
    warnings = [];
    /** A correct program the compiler knows a shorter spelling for (the hint tier). */
    hints = [];
    edits = [];
    /** Which source file each position is in (paths.ts), for the plain-path
     *  warning. Null until the compile hands it over. */
    paths = null;
    /** The literals a bare `ResourcePath(…)` call became: already a file's own. */
    loweredPaths = new WeakSet();
    /** Public so the idiom passes below (DECLARE4011–4013) can ask the same
     *  schema chain the resolver asks, without rebuilding it. */
    schemas;
    /** Per-class inherited method/named-child members (attributes already ride
     *  the schema chain) and the user-declared name set, both accumulated
     *  through user bases, each base resolved before the class that extends it. */
    classExtras = new Map();
    surfaces = new Map();
    lineStarts = [0];
    /** Names the program's `script { … }` blocks declare. A body may call them
     *  like any global — they ARE globals, of the program's own module scope —
     *  so they resolve here rather than being reported unresolved. */
    scriptNames;
    /** The `let`/`var` subset of scriptNames — readable from a body (a copy),
     *  never writable (see topLevelMutableBindings). */
    scriptMutable;
    /** Names the program's `theme Name [ … ]` declarations bind — in body scope
     *  by name, like a preset (`theme = { app.systemDark ? BrandDark : Brand }`). */
    /** Names the program's `style Name [ … ]` bundles bind — plain text-style
     *  records, in body scope by name like a theme (`fillText(s, x, y, Caption)`). */
    /** Whether this compile can bundle script imports (CompileOptions.bundleScripts). */
    canBundleScripts = false;
    /** The program's user classes by name — the chain `super` walks. */
    classDecls = new Map();
    /** While an override value of a State resolves: the State's own member names,
     *  which are not in reach there (the value runs on the view). */
    stateOwn = null;
    /** Is this element a State (or a State class's instance)? */
    isState(el) {
        const s = this.schemas[el.tag];
        return el.tag === "State" || (s !== undefined && descendsFrom(s, "State"));
    }
    /** A State's own members: the slots State and its subclasses declare, the
     *  element's own declarations, and its methods and verbs. */
    stateMembers(el) {
        const out = new Set(["apply", "remove", "toggle"]);
        for (let s = this.schemas[el.tag] ?? this.schemas.State; s !== null && s.name !== "Node"; s = s.base) {
            for (const k of Object.keys(s.attrs))
                out.add(k);
        }
        for (const d of el.decls)
            out.add(d.name);
        for (const m of el.methods)
            out.add(m.name);
        for (const m of this.classExtras.get(el.tag)?.members ?? [])
            out.add(m);
        return out;
    }
    /** Each token a State of a theme class sets, with that State's name (the theme's modes). */
    // A theme class of the program's own (not the library's) that sets a token plainly where a mode it
    // inherits sets it too, with no State of its own setting it: the inherited mode shows in that mode
    // (DECLARE4051). Said once per token.
    // `lessMotion` is left out: it is the person's request for less motion, and meant to win.
    warnInheritedModes(inLib) {
        // a mode whose condition is one input compared with a word (`appearance == "dark"`) names that input
        const modesOf = (cls) => cls.body.children.filter((st) => st.tag === "State" && st.attrs.some((a) => a.name === "applied" && a.value.kind === "code"))
            .map((st) => {
            const applied = st.attrs.find((a) => a.name === "applied").value;
            const m = /^\s*(\w+)\s*===?\s*"([^"]*)"\s*$/.exec(applied.src ?? "");
            return { mode: st.name ?? "a", tokens: new Set(st.attrs.filter((a) => a.name !== "applied").map((a) => a.name)), input: m?.[1] ?? null, value: m?.[2] ?? null };
        });
        // The words a theme class's input is fixed to: set as a word on the class, or else on every
        // instance the program makes of it (a theme class no instance fixes may take any value). A mode
        // that compares that input with another word can never apply to the class, so it says nothing.
        const instancesOf = (cls) => (this.madeOf.get(cls) ?? []).filter((el) => el !== this.classDecls.get(cls)?.body); // not the class's own body
        const wordOf = (el, input) => {
            const a = el.attrs.find((x) => x.name === input);
            return a !== undefined && a.value.kind === "string" ? a.value.value : null;
        };
        const fixedTo = (cls, input) => {
            const own = wordOf(cls.body, input);
            if (own !== null)
                return new Set([own]);
            const made = instancesOf(cls.name);
            if (made.length === 0)
                return null;
            const words = made.map((el) => wordOf(el, input));
            return words.every((w) => w !== null) ? new Set(words) : null;
        };
        const neverApplies = (cls, m) => {
            if (m.input === null || m.value === null)
                return false;
            const fixed = fixedTo(cls, m.input);
            return fixed !== null && !fixed.has(m.value);
        };
        for (const cls of this.ownThemes(inLib)) {
            // its own States, an always-applied one included (declared after the base's, it wins over every mode)
            const own = new Set();
            for (const st of cls.body.children)
                if (st.tag === "State")
                    for (const x of st.attrs)
                        if (x.name !== "applied")
                            own.add(x.name);
            for (const a of cls.body.attrs) {
                if (own.has(a.name))
                    continue;
                for (let base = this.classDecls.get(cls.base), i = 0; base !== undefined && i < 64; base = this.classDecls.get(base.base), i++) {
                    const hit = modesOf(base).find((m) => m.mode !== "lessMotion" && m.tokens.has(a.name) && !neverApplies(cls, m));
                    if (hit !== undefined) {
                        this.hints.push(Diag.inheritedModeOverrides(cls.name, a.name, hit.mode, base.name, a.pos ?? cls.pos));
                        break;
                    }
                }
            }
        }
    }
    /** The program's own theme classes (not the library's). */
    ownThemes(inLib) {
        const isTheme = (name) => {
            for (let n = name, i = 0; n !== undefined && i < 64; n = this.classDecls.get(n)?.base, i++)
                if (n === "Theme")
                    return true;
            return false;
        };
        return [...this.classDecls.values()].filter((c) => isTheme(c.name) && !inLib(c.pos.offset ?? 0));
    }
    /** The roles other systems' names stand for: a setting of a theme's own by one of these names
     *  duplicates the role (DECLARE4053). Exact names only, so a setting that merely contains one
     *  (`bulkDanger`) is not taken for it. */
    static ROLE_ALIASES = {
        danger: "colorError", error: "colorError", destructive: "colorError",
        success: "colorSuccess", positive: "colorSuccess", warning: "colorWarning", caution: "colorWarning",
        hover: "colorControlHovered", hovered: "colorControlHovered", pressed: "colorControlPressed",
        selection: "colorControlSelected", selected: "colorControlSelected",
        muted: "colorTextMuted", textMuted: "colorTextMuted", faint: "colorTextFaint", textFaint: "colorTextFaint",
        fg: "colorText", foreground: "colorText", textColor: "colorText",
        bg: "colorBackground", background: "colorBackground", backgroundColor: "colorBackground",
        surface: "colorSurface", card: "colorSurface", cardColor: "colorSurface",
        border: "colorLine", borderColor: "colorLine", divider: "colorLine", hairline: "colorLine",
        link: "colorLink", linkColor: "colorLink", scrim: "colorScrim", primary: "accent",
    };
    /** The roles a drawing's own colors match without meaning them. */
    static NEUTRAL_ROLES = new Set(["colorText", "colorTextMuted", "colorTextFaint",
        "colorBackground", "colorSurface", "colorSurfaceRaised", "colorLine"]);
    /** A theme class's own settings that duplicate a role: by name, or by holding the color the same
     *  class gives a role (DECLARE4053). */
    warnDuplicateRoles(inLib) {
        const norm = (raw) => raw.replace(/^0x/i, "#").toUpperCase();
        for (const cls of this.ownThemes(inLib)) {
            // (by value, only a role a color says something by: text, ground, surface and line colors are
            // a drawing's ordinary ink too, and white and black are every theme's somewhere)
            const roleByColor = new Map();
            for (const a of cls.body.attrs)
                if (a.value.kind === "hexColor" && /^color[A-Z]/.test(a.name) && !Resolver.NEUTRAL_ROLES.has(a.name)) {
                    const k = norm(a.value.raw);
                    if (!/^#(FFFFFF|000000)(FF)?$/.test(k))
                        roleByColor.set(k, a.name);
                }
            for (const d of cls.body.decls) {
                const alias = Resolver.ROLE_ALIASES[d.name];
                if (alias !== undefined) {
                    this.hints.push(Diag.duplicatesRole(cls.name, d.name, alias, "name", d.pos ?? cls.pos));
                    continue;
                }
                const def = d.def;
                if (def?.kind === "hexColor" && def.raw !== undefined) {
                    const role = roleByColor.get(norm(def.raw));
                    if (role !== undefined)
                        this.hints.push(Diag.duplicatesRole(cls.name, d.name, role, "value", d.pos ?? cls.pos));
                }
            }
        }
    }
    /** A color a view writes that the program's own theme class gives a role, in its light values
     *  (DECLARE4052). Only a role the program set itself: a preset's values are not the program's to know. */
    warnRoleLiterals(inLib) {
        const norm = (raw) => raw.replace(/^0x/i, "#").toUpperCase();
        const roles = new Map();
        const themes = this.ownThemes(inLib);
        for (const cls of themes)
            for (const a of cls.body.attrs)
                if (a.value.kind === "hexColor" && /^color[A-Z]/.test(a.name)) {
                    const k = norm(a.value.raw);
                    // white and black are every theme's somewhere, and say nothing about intent
                    if (/^#(FFFFFF|000000)(FF)?$/.test(k))
                        continue;
                    if (!roles.has(k))
                        roles.set(k, { cls: cls.name, role: a.name });
                }
        if (roles.size === 0)
            return;
        const themeBodies = new Set(themes.map((c) => c.body));
        const inTheme = new Set();
        for (const b of themeBodies) {
            const mark = (el) => { inTheme.add(el); el.children.forEach(mark); };
            mark(b);
        }
        for (const els of this.madeOf.values())
            for (const el of els) {
                if (inTheme.has(el) || inLib(el.pos?.offset ?? 0))
                    continue;
                for (const a of el.attrs) {
                    if (a.value.kind !== "hexColor")
                        continue;
                    const hit = roles.get(norm(a.value.raw));
                    if (hit !== undefined)
                        this.hints.push(Diag.literalIsRole(a.value.raw, hit.cls, hit.role, a.value.pos ?? el.pos));
                }
            }
    }
    /** A `datapath` where a class is used, on a class that sets one itself and lists its children over it:
     *  the use's replaces the class's, and the list goes with it (DECLARE4054). */
    warnDatapathReplaced(inLib) {
        const own = (el) => el.attrs.find((a) => a.name === "datapath");
        const lists = (a) => (a !== undefined && a.value.kind === "path" && a.value.many ? String(a.value.path) : null);
        // the first list that reads the record of the view it is in: in the body, or in a view of it that
        // has no datapath of its own
        const listIn = (el) => {
            for (const c of el.children) {
                const a = own(c), hit = a === undefined ? listIn(c) : lists(a);
                if (hit !== null)
                    return hit;
            }
            return null;
        };
        const bodies = new Set([...this.classDecls.values()].map((c) => c.body));
        for (const [tag, els] of this.madeOf) {
            let from = null, list = null;
            for (let c = this.classDecls.get(tag), i = 0; c !== undefined && i < 64; c = this.classDecls.get(c.base), i++) {
                const a = own(c.body);
                if (from === null && a !== undefined && lists(a) === null)
                    from = c.name;
                list ??= listIn(c.body);
            }
            if (from === null || list === null)
                continue;
            for (const el of els) {
                const a = own(el);
                if (a === undefined || bodies.has(el) || inLib(el.pos?.offset ?? 0))
                    continue;
                this.warnings.push(Diag.datapathReplacesOwnList(tag, from, list, list.split(/[.[]/)[0], a.pos ?? el.pos));
            }
        }
    }
    /** Every element the resolver has visited, by its class: the instances a program makes. */
    madeOf = new Map();
    modeTokensCache = null;
    modeTokens() {
        if (this.modeTokensCache !== null)
            return this.modeTokensCache;
        const out = new Map();
        const isTheme = (name) => {
            for (let n = name, i = 0; n !== undefined && i < 64; n = this.classDecls.get(n)?.base, i++)
                if (n === "Theme")
                    return true;
            return false;
        };
        for (const cls of this.classDecls.values()) {
            if (!isTheme(cls.name))
                continue;
            for (const st of cls.body.children) {
                if (st.tag !== "State")
                    continue;
                // (a State that is always applied is the class's own values, not a mode)
                const always = st.attrs.find((a) => a.name === "applied");
                if (always !== undefined && always.value.kind !== "code")
                    continue;
                for (const a of st.attrs)
                    if (a.name !== "applied" && !out.has(a.name))
                        out.set(a.name, st.name ?? "a");
            }
        }
        this.modeTokensCache = out;
        return out;
    }
    constructor(source, program) {
        for (const cls of program.classes)
            this.classDecls.set(cls.name, cls);
        this.schemas = programSchemas(program.classes, new Set((program.shapes ?? []).map((s) => s.name))).schemas; // check-clean: no errors
        this.scriptNames = new Set(program.scripts.flatMap((b) => topLevelBindings(b.src)));
        this.scriptMutable = new Set(program.scripts.flatMap((b) => topLevelMutableBindings(b.src)));
        for (let i = 0; i < source.length; i++) {
            if (source[i] === "\n")
                this.lineStarts.push(i + 1);
        }
        // A base resolves before its subclass whatever order they are written in:
        // each class asks for its base's extras first. `visiting` stops a cyclic
        // chain (the checker reports it) from recursing.
        const visiting = new Set();
        const extrasOf = (name) => {
            const done = this.classExtras.get(name);
            if (done !== undefined)
                return done;
            const cls = this.classDecls.get(name);
            if (cls === undefined || visiting.has(name))
                return undefined;
            visiting.add(name);
            const base = extrasOf(cls.base);
            const members = new Set(base?.members);
            const declared = new Set(base?.declared);
            const methods = new Set(base?.methods);
            for (const d of cls.body.decls)
                declared.add(d.name);
            for (const m of cls.body.methods) {
                members.add(m.name);
                declared.add(m.name);
                methods.add(m.name);
            }
            for (const c of cls.body.children) {
                if (c.name !== null) {
                    members.add(c.name);
                    declared.add(c.name);
                }
            }
            const out = { members, declared, methods };
            this.classExtras.set(name, out);
            return out;
        };
        for (const cls of program.classes)
            extrasOf(cls.name);
    }
    /** `export`/`import` at the top of a `script { … }` block, refused WHERE IT
     *  IS WRITTEN.
     *
     *  A script block's source is appended to the typecheck scaffold, and in
     *  TypeScript a single top-level `export` turns that whole file from a script
     *  into a MODULE — at which point every ambient declaration the scaffold made
     *  (every class, every one of the program's own members) stops being a
     *  global and resolves to nothing. One `export` therefore produced a spray of
     *  unresolved-name errors naming innocent symbols at unrelated lines, with
     *  nothing at all pointing at the cause. Eighteen of them, into library source,
     *  in the report that prompted this.
     *
     *  It is refused rather than quietly stripped: a script block is not a module
     *  and has no importers. Its top-level names are ALREADY visible to every
     *  body in the program — that is what the block is for — so `export` is not
     *  merely redundant, it describes a mechanism that does not exist here.
     *  Accepting it silently would teach the wrong model of where these names go. */
    checkScripts(program) {
        for (const b of program.scripts) {
            // the body's start offset in the merged source: the span ends at the
            // closing brace, so backing up over the raw source and that brace lands
            // just past the `{` — the same arithmetic the transpile pass uses.
            const bodyOpen = b.span.end - b.src.length - 1;
            let sf;
            try {
                sf = ts.createSourceFile("script.ts", b.src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
            }
            catch {
                continue;
            }
            // The DELIMITER CROSSING (2026-09-02): braces hold the code itself,
            // brackets hold the files — so `script { "helpers.ts" }` is a legal
            // block whose whole body is one string expression that evaluates to
            // nothing, and the author's helpers silently never exist. The compiler
            // sees exactly what was meant; say so.
            if (sf.statements.length === 1 && ts.isExpressionStatement(sf.statements[0])) {
                const e = sf.statements[0].expression;
                if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
                    const fix = /\.(ts|tsx|js|mjs)$/.test(e.text)
                        ? `for script from a file write script [ ${JSON.stringify(e.text)} ]`
                        : `a script block declares functions and state; a lone string does nothing`;
                    this.errors.push(new DeclareError(`script { ${JSON.stringify(e.text)} } holds one string and no code — braces hold the script ITSELF; ${fix}`, this.posAt(bodyOpen + e.getStart(sf))));
                    continue;
                }
            }
            // A CLASS NAME IS NOT A VALUE. `Row` is a type and a tag, in Declare and
            // in script alike: a body cannot say `createView(Row, …)` either (it is
            // `createView("Row", …)`, with `use [ Row ]`). The typecheck scaffold
            // declares each class ambiently so signatures can name it, which let
            // `n instanceof Row` through to a runtime that has no such binding and
            // threw. Refused here, where the name is known, and only for classes
            // THIS program declares — a built-in's name may be a host global a
            // script legitimately means (`new Image()`, `new Audio()`).
            const declaredHere = new Set(program.classes.map((c) => c.name));
            const localNames = new Set(topLevelBindings(b.src));
            const walkValues = (n) => {
                if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
                    ts.isIdentifier(n.right) && declaredHere.has(n.right.text) && !localNames.has(n.right.text)) {
                    this.errors.push(new DeclareError(`'${n.right.text}' is a class this program declares, and a class name is a type and a tag — never a value, in script or in a { } body. To ask what a node is, read it from the node (n.constructor.name == ${JSON.stringify(n.right.text)}), or give the record an attribute that says so and test that`, this.posAt(bodyOpen + n.right.getStart(sf))));
                }
                // The body-scope functions that answer for the VIEW whose body calls
                // them (each is rewritten to a method of that node). A script block
                // shares the rest of the bodies' scope, but it belongs to no view.
                if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && VIEW_BOUND_CALLS.has(n.expression.text) && !localNames.has(n.expression.text)) {
                    this.errors.push(new DeclareError(`'${n.expression.text}(…)' answers for the view whose { } body calls it, and a script { } block belongs to no view — call it in that body and pass what the script needs as an argument`, this.posAt(bodyOpen + n.expression.getStart(sf))));
                }
                ts.forEachChild(n, walkValues);
            };
            walkValues(sf);
            for (const st of sf.statements) {
                const pos = (n) => this.posAt(bodyOpen + n.getStart(sf));
                if (ts.isImportEqualsDeclaration(st)) {
                    this.errors.push(new DeclareError(`a script { } block imports with ES \`import\`, not \`import =\` (the CommonJS-interop form)`, pos(st)));
                    continue;
                }
                if (ts.isImportDeclaration(st)) {
                    // ES import inside a script block IS the JS-module mechanism
                    // (composition.md §2: \`include\` moves Declare declarations,
                    // \`import\` moves JS bindings) — real wherever the compile host can
                    // bundle (Node: the dev server, declarec, verify). The in-browser
                    // compiler cannot resolve modules, so it refuses with the reason.
                    if (!this.canBundleScripts) {
                        this.errors.push(new DeclareError(`a script { } import needs a compile host with a bundler — the dev server, declarec, or verify. This compiler (the in-browser one) cannot resolve modules; run against the dev server, or ship a build`, pos(st)));
                    }
                    continue;
                }
                if (ts.isExportDeclaration(st) || ts.isExportAssignment(st)) {
                    this.errors.push(new DeclareError(`a script { } block cannot export — nothing imports it; drop the export, its top-level names are already visible to every { } in the program`, pos(st)));
                    continue;
                }
                const mod = ts.canHaveModifiers(st)
                    ? ts.getModifiers(st)?.find((m) => m.kind === ts.SyntaxKind.ExportKeyword)
                    : undefined;
                if (mod !== undefined) {
                    this.errors.push(new DeclareError(`'export' has no meaning in a script { } block — drop the keyword; a top-level name here is already visible to every { } in the program`, pos(mod)));
                }
                // A top-level name the runtime already puts in every { } body's scope —
                // a value constructor (`sepia`, `shadow`), a service (`escapeHtml`,
                // `Focus`), a theme preset. Both would be bound in the same body, so
                // the program could not start; refused where the name is declared.
                const named = [];
                const addIds = (n) => {
                    if (ts.isIdentifier(n))
                        named.push(n);
                    else
                        for (const el of n.elements)
                            if (ts.isBindingElement(el))
                                addIds(el.name);
                };
                if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) && st.name !== undefined)
                    named.push(st.name);
                else if (ts.isVariableStatement(st))
                    for (const d of st.declarationList.declarations)
                        addIds(d.name);
                for (const id of named) {
                    if (!runtimeBodyNames().has(id.text))
                        continue;
                    const shared = CONSTRUCTOR_NAMES.includes(id.text) ? null : sharedFunctionSignature(id.text);
                    if (shared !== null) {
                        this.errors.push(new DeclareError(`script { } declares '${id.text}', and '${id.text}' is the shared function ${shared} every { } body already has — use it, or name yours differently`, pos(id)));
                        continue;
                    }
                    this.errors.push(new DeclareError(`script { } declares '${id.text}', a name the runtime already gives every { } body (${CONSTRUCTOR_NAMES.includes(id.text) ? `the platform's ${id.text}, which builds values` : "a built-in service, type or preset"}) — a body could not tell the two apart; choose another name`, pos(id)));
                }
            }
        }
    }
    /** `value <-> :field` needs a DATASET to edit: the datapath resolves against the
     *  nearest enclosing `datapath`, and with none anywhere above it there is no place
     *  to show or to write — the control would do nothing in either direction, clean
     *  through every rung of verify. CLASS BODIES ARE EXEMPT: a class written to be
     *  dropped into a datapath'd context (`class Row extends View [ TextInput [ value
     *  <-> :name ] ]`) gets its cursor from the use site, which is not visible here.
     *  Only the main tree, where the chain up to `App` is in hand, can say for certain. */
    checkTwoWayScope(el, levels, mainRoot) {
        if (mainRoot === null)
            return; // class body — unknowable, see above
        const bound = el.attrs.filter((a) => a.shorthand === true && a.value.kind === "path");
        if (bound.length === 0)
            return;
        // a datapath anywhere up the chain, including one a State applies to a level
        const supplies = (e) => e.attrs.some((a) => a.name === "datapath") ||
            e.children.some((c) => c.attrs.some((a) => a.name === "datapath"));
        if (levels.some(supplies))
            return;
        for (const a of bound) {
            const wrote = a.value.kind === "path" ? `:${a.value.path}` : "…";
            this.errors.push(new DeclareError(`'${a.name} <-> ${wrote}' has no data to edit — a datapath resolves against the nearest enclosing 'datapath', and nothing above this declares one. Put the control inside a view with 'datapath = { … }' over a Dataset — or bind it to an attribute instead: '${a.name} <-> app.${a.name}'`, a.pos));
        }
    }
    /** A { } that reads the ambient clock is a stopped clock (open-items L-25):
     *  a warning naming the spelling and the member that carries time. */
    warnAmbient(src, pos) {
        const what = ambientRead(src);
        if (what !== null)
            this.warnings.push(Diag.ambientRead(what, pos));
    }
    /** The type of `slot` set on an element of `tag`: its own chain's slot (a
     *  program class through its bases), else — a built-in provided value the
     *  element provides to its subtree (`fontWeight` on a View) — the type the
     *  classes that read it declare. */
    /** `theme.adjusted(changes)` computes an adjustment, which becomes a theme only where it lands: a
     *  view's `theme = { … }`, or an attribute declared with a Theme type (runtime engine/adjust.ts).
     *  Anywhere else — a method, another attribute, a property read off its result — is refused. */
    checkAdjustedPlace(src, pos, lands) {
        const at = /\.adjusted\s*\(/g;
        for (let m = at.exec(src); m !== null; m = at.exec(src)) {
            // (the call's own closing parenthesis, and what follows it)
            let depth = 0, i = m.index + m[0].length - 1;
            for (; i < src.length; i++) {
                const c = src[i];
                if (c === "(")
                    depth++;
                else if (c === ")" && --depth === 0)
                    break;
            }
            const after = src.slice(i + 1).trimStart(), next = after.startsWith("?.") ? "?." : after[0];
            const where = this.posAt(pos.offset + 1 + m.index);
            if (!lands) {
                this.errors.push(new DeclareError("adjusted() gives a theme only where its value lands: a view's theme = { @theme.adjusted({ … }) }, or an attribute declared with a Theme type (reader: Theme = { app.look.adjusted({ … }) }) — not in a method or another attribute", where));
                return;
            }
            if (next === "." || next === "[" || next === "?.") {
                this.errors.push(new DeclareError("adjusted() gives a theme only where its value lands, so nothing is read from it in the same expression — give it to a Theme-typed attribute and read that (reader: Theme = { … }, then app.reader.colorAccent)", where));
                return;
            }
        }
    }
    /** The declared type of `name` on `el`: its own declaration's, else its class chain's, else the
     *  class a built-in attribute of its kind holds (View's `theme`). */
    declTypeOf(el, name) {
        const own = el.decls.find((d) => d.name === name);
        if (own !== undefined)
            return own.type;
        const builtin = this.slotTypeOf(el.tag, name);
        if (builtin !== null && builtin.kind === "class")
            return builtin.of;
        const seen = new Set();
        for (let t = el.tag; t !== undefined && !seen.has(t); t = this.classDecls.get(t)?.base) {
            seen.add(t);
            const d = this.classDecls.get(t)?.body.decls.find((x) => x.name === name);
            if (d !== undefined)
                return d.type;
        }
        return null;
    }
    /** Is `type` Theme or a class that extends it? */
    isThemeType(type) {
        const seen = new Set();
        for (let t = type?.replace(/\?$/, ""); t !== undefined && !seen.has(t); t = this.classDecls.get(t)?.base) {
            if (t === "Theme")
                return true;
            seen.add(t);
        }
        return false;
    }
    slotTypeOf(tag, slot) {
        const seen = new Set();
        for (let t = tag; t !== undefined && !seen.has(t); t = this.classDecls.get(t)?.base) {
            seen.add(t);
            const sc = this.schemas[t] ?? SCHEMAS[t];
            if (sc === undefined)
                continue;
            const type = attrType(sc, slot);
            if (type !== null)
                return type;
            break;
        }
        if (!BUILTIN_PROVIDED.has(slot))
            return null;
        for (const sc of [SCHEMAS.Text, ...Object.values(SCHEMAS)]) {
            const type = sc === undefined ? null : attrType(sc, slot);
            if (type !== null)
                return type;
        }
        return null;
    }
    /** THE PLAIN-PATH WARNING (paths.ts), over one element's attributes and
     *  declarations. A path is relative to the app's folder wherever it is written,
     *  so one written in a source file outside that folder — a file other apps can
     *  include, a library class — names a different file in each app. In the value
     *  of an attribute that names a file (its type `ResourcePath`, a FontFace's
     *  `source`), such a path is warned about: `ResourcePath(path, true)` is how a
     *  file names what is beside it. Only the quoted value, or the literal a `{ }`
     *  value is or begins with, is read; a full address, a `#place` and "" are not
     *  paths. A State's override takes its view's attribute's type. */
    resolvePaths(el, ancestors, stateOwn) {
        const paths = this.paths;
        if (paths === null)
            return;
        // (a State class's own body has no view yet: what an override there is given is not known)
        const classState = stateOwn === null && this.isState(el) && ancestors.length === 0;
        const isPath = (holder, slot) => {
            const d = holder.decls.find((x) => x.name === slot);
            return d !== undefined ? writesPathType(d.type) : isPathType(this.slotTypeOf(holder.tag, slot));
        };
        const one = (lit, slot) => {
            if (this.loweredPaths.has(lit))
                return;
            if (lit.kind === "list") {
                for (const i of lit.items)
                    one(i, slot);
                return;
            }
            // a face's `url("…")` (and `local("…")`, which names an installed face, not a file)
            if (lit.kind === "call") {
                if (lit.name === "url")
                    for (const a of lit.args)
                        one(a, slot);
                return;
            }
            if (lit.kind === "string") {
                if (paths.outside(lit.pos.offset) && isPlainPath(lit.value))
                    this.warnings.push(Diag.plainPathInSharedFile(lit.value, slot, paths.nameAt(lit.pos.offset), this.posAt(lit.pos.offset)));
                return;
            }
            if (lit.kind !== "code" || !paths.outside(lit.pos.offset + 1))
                return;
            for (const st of bodyStrings(lit.src) ?? []) {
                const at = lit.pos.offset + 1 + st.quote;
                if (st.leading && isPlainPath(st.text))
                    this.warnings.push(Diag.plainPathInSharedFile(st.text, slot, paths.nameAt(at), this.posAt(at)));
            }
        };
        for (const a of el.attrs) {
            const holder = stateOwn !== null && !stateOwn.has(a.name) ? ancestors[0] : el;
            if (classState && !this.stateMembers(el).has(a.name))
                continue;
            if (isPath(holder, a.name))
                one(a.value, a.name);
        }
        for (const d of el.decls)
            if (d.def !== null && isPath(el, d.name))
                one(d.def, d.name);
    }
    /** Walk one body root (a class body, or the main tree — `mainRoot` set
     *  there enables the lexical `App` self-name). `ancestors` is innermost
     *  first and ends at the body root. `scope` names WHICH kind of body this is,
     *  so `classroot` (valid only in a class) can be rejected everywhere else. */
    resolveElement(el, ancestors, mainRoot) {
        const made = this.madeOf.get(el.tag);
        if (made === undefined)
            this.madeOf.set(el.tag, [el]);
        else
            made.push(el);
        const scope = mainRoot === null ? "class" : "app";
        const levels = [el, ...ancestors];
        this.checkTwoWayScope(el, levels, mainRoot);
        // A State placed in a tree is TRANSPARENT where the runtime runs its
        // contents on the view (instantiate.ts): an override value is the view's,
        // computed with the view as `this`, and its children mount onto the view —
        // so both resolve as if written on the view, the State not a level of their
        // scope. Its own members (`applied`, its declarations, its handlers) are the
        // State's, `this` the State. A State class's own body has no view yet: as written.
        const state = this.isState(el) && ancestors.length > 0;
        const own = state ? this.stateMembers(el) : null;
        this.resolvePaths(el, ancestors, own);
        for (const a of el.attrs) {
            if (a.value.kind === "code") {
                if (own !== null && !own.has(a.name)) {
                    this.stateOwn = { names: own, state: el.name ?? el.tag, slot: a.name };
                    try {
                        this.resolveBody(a.value.src, a.value.pos, true, [], ancestors, mainRoot, scope, a.value, a.name);
                    }
                    finally {
                        this.stateOwn = null;
                    }
                }
                else
                    this.resolveBody(a.value.src, a.value.pos, true, [], levels, mainRoot, scope, a.value, a.name);
                this.warnAmbient(a.value.src, a.value.pos);
                this.checkAdjustedPlace(a.value.src, a.value.pos, this.isThemeType(this.declTypeOf(el, a.name)));
            }
        }
        if (own !== null) {
            for (const m of el.methods) {
                const ev = eventOfHandler(m.name);
                // its handlers, its verbs, and what a State class of its own declares
                const known = (ev !== null && eventsOf(this.schemas[el.tag] ?? this.schemas.State).includes(ev))
                    || ["apply", "remove", "toggle"].includes(m.name) || (this.classExtras.get(el.tag)?.members.has(m.name) ?? false);
                if (!known)
                    this.errors.push(Diag.methodInState(m.name, el.name ?? el.tag, m.pos));
            }
        }
        // A declaration default that is a binding (the ruled R6 unlock —
        // `labelColor: Color = { theme.buttonText }`) resolves at the
        // same levels an attribute body here does: the runtime evaluates it with
        // `this` = the instance (attributes.ts evalDefault), so `theme` means
        // `this.theme` exactly as it would in a set.
        for (const d of el.decls) {
            if (d.def?.kind === "code") {
                this.resolveBody(d.def.src, d.def.pos, true, [], levels, mainRoot, scope, d.def, d.name);
                this.warnAmbient(d.def.src, d.def.pos);
                this.checkAdjustedPlace(d.def.src, d.def.pos, this.isThemeType(d.type));
            }
        }
        for (const m of el.methods) {
            this.resolveBody(m.body, m.bodyPos, false, m.params.map((p) => p.name), levels, mainRoot, scope, m);
            this.checkAdjustedPlace(m.body, m.bodyPos, false);
            // A per-frame Time whose onTick never reads its step is not integrating —
            // it is polling (declare.md §1, "nothing waits"). A warning: the program
            // runs, but the handler's condition names what it was really waiting
            // for. Judged only at `tick = frame`: on a calendar tick, an onTick that
            // ignores dt is the "when the minute turns" event, not a poll.
            if (m.name === "onTick" && m.params.length > 0 && tickIsFrame(el)) {
                const schema = this.schemas[el.tag];
                const isTime = schema !== undefined && (schema.name === "Time" || descendsFrom(schema, "Time"));
                if (isTime && !bodyMentions(m.body, m.params[0].name))
                    this.warnings.push(Diag.timePolls(m.params[0].name, m.bodyPos));
            }
        }
        for (const child of el.children)
            this.resolveElement(child, state ? ancestors : levels, mainRoot);
    }
    /** A handler's `:field = v` writes the record the nearest enclosing
     *  `datapath` points at — from any member, as its reads do. The cursor is
     *  checked the way a `<->` is: in the main tree, where the whole chain up to
     *  the App is in hand; a class body's cursor arrives from its use site, which
     *  is not visible here. */
    checkWriteTarget(path, levels, mainRoot, pos) {
        if (mainRoot === null)
            return;
        const supplies = (e) => e.attrs.some((a) => a.name === "datapath") ||
            e.children.some((c) => c.attrs.some((a) => a.name === "datapath"));
        if (levels.some(supplies))
            return;
        this.errors.push(new DeclareError(`':${path} = …' has no record to write — a :path names a field of the record the nearest enclosing 'datapath' points at, and nothing above this declares one. Move the handler inside 'datapath = { … }', or write an ordinary attribute instead`, pos));
    }
    /** Resolve one body, tagging its rewrites with `owner` — the code value or
     *  method whose text they rewrite. */
    resolveBody(src, brace, expression, params, levels, mainRoot, scope, owner, slot) {
        const from = this.edits.length;
        this.resolveBodyText(src, brace, expression, params, levels, mainRoot, scope, slot);
        for (let i = from; i < this.edits.length; i++)
            this.edits[i].owner = owner;
    }
    resolveBodyText(src, brace, expression, params, levels, mainRoot, scope, slot) {
        const bodyStart = brace.offset + 1; // the body begins just after `{`
        // Redundant whole-body parentheses (`{ (expr) }`, `{ ({ … }) }`) — the { }
        // already delimits the expression, so the outer ( ) do nothing. TypeScript
        // writes them by habit (an arrow returning an object), and a body is
        // TypeScript, so they are a HINT naming the shorter form, never an error
        // (DT 2026-10-08, superseding the 2026-09-08 refusal).
        if (expression) {
            const rp = wholeBodyParen(src);
            if (rp !== null)
                this.hints.push(Diag.redundantParens(rp.inner, this.posAt(bodyStart + rp.start)));
        }
        // adjusted({ token: … }) fixing a token that one of the theme's modes changes: said once per key (a
        // value worked out from the theme follows its modes, and is no surprise)
        for (const m of src.matchAll(/\badjusted\(\s*\{([^{}]*)\}/g)) {
            for (const k of m[1].matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*:\s*(?:-?[\d.]+|0x[\da-f]+|"[^"]*"|'[^']*'|true|false|null|Color\.from\([^@()]*\))\s*(?=,|$)/gi)) {
                const mode = this.modeTokens().get(k[1]);
                if (mode !== undefined)
                    this.hints.push(Diag.adjustedUnderMode(k[1], mode, this.posAt(bodyStart + m.index + m[0].indexOf(k[1], k.index))));
            }
        }
        // Datapath islands (R8) resolve HERE, at compile time (data-paths.md §5's
        // emitted plans): each island becomes its explicit runtime form over
        // pre-parsed segments — `:location.city` → `this.$data(["location","city"])`
        // — so the emitted program carries no `:` value mode and the runtime's
        // island scanner is a dev-path affordance only (direct instantiate;
        // production builds stub it out, declarec.mjs). check() ran before
        // resolution, so islands here are clean single paths — trouble spellings
        // and many-paths were refused with their pointed errors. Resolve-twice
        // stays a fixpoint: the emitted form has no islands to find, and `$data`
        // is a member of `this`, never a free identifier.
        for (const p of scanDatapaths(src)) {
            const write = !expression && isWriteTarget(src, p);
            if (write)
                this.checkWriteTarget(p.path, levels, mainRoot, this.posAt(bodyStart + p.start));
            // a computed key's code stays in place between the pieces, resolved below
            for (const e of islandEdits(p, loweredPieces(p, write))) {
                this.edits.push({ start: bodyStart + e.start, end: bodyStart + e.end, text: e.text });
            }
        }
        // The TS-facing passes below still see the ORIGINAL body text (edits are
        // collected, not applied), so islands are neutralized with a same-length,
        // identifier-free filler to keep every offset true.
        this.resolveSuper(fillDatapaths(src), bodyStart, expression, levels, scope);
        const idents = freeIdentifiers(fillDatapaths(src), { expression, bound: [...BOUND, ...params] });
        if (idents === null)
            return; // TS could not parse what new Function did — leave the body alone
        for (const id of idents) {
            if (this.stateOwn !== null && this.stateOwn.names.has(id.name)) {
                this.errors.push(Diag.stateMemberInOverride(id.name, this.stateOwn.slot, this.stateOwn.state, this.posAt(bodyStart + id.start)));
                continue;
            }
            if (slot === "classFor") {
                // `classFor = { … }`: the class the element is built as — the element's own, or a subclass
                // of it, since the rest of the line was checked against the element's class. A class name
                // lowers to its string. On a list the record alone chooses; on one child the body reads
                // what is around it (`parent`, `app`) as any body does.
                const pos = this.posAt(bodyStart + id.start);
                const base = levels[0].tag;
                const sc = Object.hasOwn(this.schemas, id.name) ? this.schemas[id.name] : undefined;
                const perRecord = levels[0].attrs.some((a) => a.value.kind === "path" && a.value.many === true);
                if (sc !== undefined) {
                    if (id.name !== base && !descendsFrom(sc, base))
                        this.errors.push(new DeclareError(`classFor names '${id.name}', which does not extend ${base} — the element is ${base} or a subclass of it, the class the rest of this line is checked against`, pos));
                    else
                        this.edits.push({ start: bodyStart + id.start, end: bodyStart + id.end, text: JSON.stringify(id.name) });
                    continue;
                }
                // a function of the script's, called with what it reads — a lookup or a switch over a
                // kind — answers the class (or its name)
                if (id.callee && this.scriptNames.has(id.name))
                    continue;
                if (perRecord) {
                    this.errors.push(new DeclareError(`classFor on a list reads the record and names classes — '${id.name}' is neither (read a field with :field; each record's class is chosen from the record alone${id.name === "app" || id.name === "classroot" || id.name === "parent" ? ", so a member of the program cannot choose it: a function in script { } can, called with the fields it needs and returning the class's name as a string — classFor = { shapeClass(:kind) } with return \"RectShape\", and use [ RectShape, … ] to keep classes named only by a string" : ""})`, pos));
                    continue;
                }
            }
            // a value constructor, not a member — unless a method in scope takes the
            // name: then a bare call is the method's (a member shadows, as `blur` the
            // attribute shadows the filter); the bare-value form is never a body
            if (id.name.length > 1 && id.name[0] === "$" && /[A-Za-z_]/.test(id.name[1])) {
                // `@name`, a provided read (style.md Part V.3), which the lexer carries as `$name` (no
                // program writes a `$` name): the value in force at this node, or, in the definition of
                // `name` itself, the value from above it
                const name = id.name.slice(1);
                const fn = slot === name ? "this.$above" : "this.$at";
                this.edits.push({
                    start: bodyStart + id.start,
                    end: bodyStart + id.end,
                    text: `${id.shorthand ? `${name}: ` : ""}${fn}(${JSON.stringify(name)})`,
                });
                continue;
            }
            if (id.name === "app" && id.ownThis) {
                // (inside a `function`, a getter, a method or a class, `this` is that function's: the sugar
                // below would name the wrong object)
                this.errors.push(new DeclareError(`'app' inside a \`function\`, a getter or a class names the wrong object there — use an arrow function (\`(x) => …\`), or read it before (\`const a = app\`)`, this.posAt(bodyStart + id.start)));
                continue;
            }
            if (id.name === "app") {
                // `app` (language §11) — the running App at the top of the tree. Sugar
                // for `this.$root` (the `root` getter walks parent links to the top),
                // so it reads as a noun anywhere — `app.hostWidth`, `app.openURL(…)`
                // — and typechecks as `App` via View's `root: App` in the scaffold. A
                // scope noun, never a member, so it is intercepted before the surface
                // search; a param named `app` is forbidden (check.ts) so it cannot be
                // shadowed here.
                this.edits.push({
                    start: bodyStart + id.start,
                    end: bodyStart + id.end,
                    text: id.shorthand ? `${id.name}: this.$root` : "this.$root",
                });
                continue;
            }
            if (id.name === "afterDelay" && id.callee && expression) {
                // `afterDelay(ms, fn)` is the node's method, resolved below as any member
                // is; a value { } computes and never waits, so there it is refused.
                this.errors.push(Diag.afterInValue(this.posAt(bodyStart + id.start)));
                continue;
            }
            if (id.name === "classroot") {
                // `classroot` reaches the root of the class (class) the code is
                // written in — meaningful ONLY inside a class body, where it passes
                // through untouched and the runtime binds it (expr.ts). Anywhere else
                // (the App block, a style-bundle body) there is no class to root,
                // so it is an error naming where the code actually is.
                if (scope !== "class") {
                    const where = scope === "app" ? "the App" : "a style bundle";
                    this.errors.push(Diag.classrootOutsideClass(where, this.posAt(bodyStart + id.start)));
                }
                continue;
            }
            const pos = this.posAt(bodyStart + id.start);
            let k = levels.findIndex((lv) => this.surfaceOf(lv).all.has(id.name));
            // A write to a script block's `let` from a body: the body holds a const
            // COPY of the binding (expr.ts scriptPrelude), so the write can only
            // throw — and nothing else in the program could have noticed it anyway.
            // Refused here, where the name is known, with the Declare shape named.
            // A member of the scope chain shadows the script binding for a bare name
            // (the member search runs first), so a write that resolves to a member
            // writes the member and is not this case.
            if (k === -1 && id.assigned && this.scriptMutable.has(id.name)) {
                this.errors.push(Diag.scriptWrite(id.name, pos));
                continue;
            }
            // …and changing what a script binding holds (`box.v = 5`, `cache.push(…)`): nothing watches a
            // script's values, so a formula that read it keeps the old answer
            if (k === -1 && id.writesThrough && this.scriptNames.has(id.name)) {
                this.errors.push(new DeclareError(`changes what the script's '${id.name}' holds — nothing watches a script's values, so a { } that reads it would keep its old answer. Keep what changes in an attribute or a dataset; a script holds what does not`, pos));
                continue;
            }
            let selfName = false;
            if (k === -1 && mainRoot !== null && id.name === "App") {
                k = levels.length - 1; // the root level itself — `App.zip` reads the anonymous App class
                selfName = true;
            }
            // A CLASS NAME AS A VALUE — `v instanceof Card`, walking up from what
            // viewAt hit to the card it sits in. The type checker already knows the
            // class (the scaffold declares it, so the test narrows); at run time the
            // name reads the program's own table of constructors, which every body
            // has in scope as `$classes` (instantiate.ts) — one name, not one per class.
            if (k === -1 && !id.assigned && this.schemas[id.name] !== undefined && !isKnownGlobal(id.name)
                && !this.scriptNames.has(id.name)) {
                this.edits.push({ start: bodyStart + id.start, end: bodyStart + id.end, text: "$classes." + id.name });
                continue;
            }
            if (k === -1) {
                if (!isKnownGlobal(id.name) && !this.scriptNames.has(id.name)) {
                    const hostHint = hostGlobalHint(id.name);
                    // A bare enum token inside { } — `fontWeight = { bold ? semibold : regular }`
                    // — is the slot's OWN vocabulary spoken without quotes. The bare form is
                    // the literal-slot spelling (`fontWeight = semibold`); inside a body a
                    // token is a string. Name the quoted form rather than a flat "unresolved".
                    const slotType = slot !== undefined && levels.length > 0 ? this.slotTypeOf(levels[0].tag, slot) : null;
                    if (slotType !== null && slotType.kind === "enum" && slotType.tokens.includes(id.name)) {
                        this.errors.push(Diag.enumTokenInExpr(id.name, slot, pos, isAuthoredUnion(slotType.name)));
                        continue;
                    }
                    if (Object.hasOwn(CSS_COLORS, id.name)) {
                        // A bare CSS color name inside { } — a bare-slot literal, not an
                        // identifier here; name the quoted form rather than a flat "unresolved".
                        const hex = "0x" + CSS_COLORS[id.name].toString(16).padStart(6, "0");
                        this.errors.push(Diag.namedColorInExpr(id.name, hex, pos));
                    }
                    else if (hostHint !== null) {
                        this.errors.push(Diag.hostGlobal(id.name, hostHint, pos));
                    }
                    else if (libraryFileOf(id.name) !== undefined) {
                        this.errors.push(Diag.unknownClass(id.name, pos, [], libraryFileOf(id.name)));
                    }
                    else if (memberHint(id.name) !== "") {
                        // a member the hint table answers, written bare (`outline(1, 0xC0392B)`, `isHovered`):
                        // the table's answer, not the flat scope list
                        this.errors.push(Diag.unresolved(id.name, levels.map(describe).join(" → "), pos, false, memberHint(id.name)));
                    }
                    else {
                        this.errors.push(Diag.unresolved(id.name, levels.map(describe).join(" → "), pos, slot === "width" || slot === "height"));
                    }
                }
                continue;
            }
            const path = this.pathTo(k, levels.length, mainRoot !== null);
            const expr = selfName ? path : `${path}.${id.name}`;
            this.edits.push({
                start: bodyStart + id.start,
                end: bodyStart + id.end,
                text: id.shorthand ? `${id.name}: ${expr}` : expr,
            });
            // A member and a same-named script binding both answer to this bare name.
            // The member wins the search, so the read would mean something the
            // program's own top level didn't say: refused where it is read.
            if (this.scriptNames.has(id.name)) {
                this.errors.push(Diag.scriptNameTaken(id.name, describe(levels[k]), pos));
            }
            for (let j = k + 1; j < levels.length; j++) {
                if (this.surfaceOf(levels[j]).declared.has(id.name)) {
                    // The outer reach the user should WRITE. In the App body the root is
                    // `app`, never `classroot` (classroot is a class-only noun); in a
                    // class body it stays `classroot`.
                    const outer = (mainRoot !== null && j === levels.length - 1)
                        ? `app.${id.name}`
                        : `${this.pathTo(j, levels.length)}.${id.name}`;
                    this.warnings.push(Diag.shadowing(`bare '${id.name}' means ${describe(levels[k])}'s here, shadowing ${describe(levels[j])}'s '${id.name}' — write ${outer} to reach the outer one`, pos));
                    break;
                }
            }
        }
        // Lower every 0xRRGGBBAA (8-hex) literal to the number it is — the `0x` twin
        // of #RRGGBBAA, in the runtime's alpha encoding — typed Color, so a color in a
        // numeric slot fails by Color's nullability. A constant, not a call: the
        // program names `Color` only where it writes it (capabilities.ts).
        for (const c of hexColor8Literals(fillDatapaths(src), expression)) {
            this.edits.push({
                start: bodyStart + c.start,
                end: bodyStart + c.end,
                text: `(${colorWithAlpha(c.rgb, c.a)} as Color)`,
            });
        }
    }
    /** THE SUPER RULE. A method is a method (the draw ruling: no sixth member
     *  shape), and a subclass's method REPLACES its base's — so a body that
     *  wants the base's behaviour says so: `super.name(args)`, anywhere in the
     *  body, before, between, after, or not at all. It resolves to the nearest
     *  provider of `name` BENEATH the body in the class chain (a class body
     *  reaches its base's chain; a use-site body reaches the class's), and the
     *  runtime hands each body that provider set as `$base` (instantiate.ts).
     *  The floor of every chain is the built-in's own runtime method, when it
     *  has one: `super.fetch()` in `class Fetcher extends DataSource` reaches
     *  DataSource.fetch — known here from the static RUNTIME_METHODS table
     *  (runtime-methods.ts), pinned against the runtime classes. Refused where
     *  it cannot mean anything: outside a method body, in any form but a call,
     *  or with no provider up the chain — no class body declares the name and
     *  the built-in implements none (a handler: the built-in FIRES the event,
     *  it writes no body). Rewritten to `$base` — the same length, so every
     *  later offset in the body stays true for the typecheck. */
    resolveSuper(src, bodyStart, expression, levels, scope) {
        if (!/\bsuper\b/.test(src))
            return;
        const sf = ts.createSourceFile("body.ts", src, ts.ScriptTarget.Latest, true);
        const walk = (n) => {
            if (n.kind === ts.SyntaxKind.SuperKeyword) {
                const pos = this.posAt(bodyStart + n.getStart(sf));
                if (expression) {
                    this.errors.push(new DeclareError(`super is for a method body — a { } value has no base method to reach`, pos));
                    return;
                }
                const p = n.parent;
                const call = p !== undefined && ts.isPropertyAccessExpression(p) && p.expression === n && p.parent !== undefined && ts.isCallExpression(p.parent) && p.parent.expression === p ? p : null;
                if (call === null) {
                    this.errors.push(new DeclareError(`super is a call up the class chain — write super.name(…)`, pos));
                    return;
                }
                const name = call.name.text;
                const here = levels[0];
                // A class body reaches its BASE's chain; any other element (a use
                // site, a nested child) reaches its own tag's chain.
                const own = scope === "class" && levels.length === 1 ? this.classDecls.get(here.tag) : undefined;
                let cls = own !== undefined ? own.base : here.tag;
                let found = false;
                const seen = new Set();
                while (cls !== undefined && !seen.has(cls)) {
                    seen.add(cls);
                    const d = this.classDecls.get(cls);
                    // The chain's end is a built-in: its runtime methods are the floor.
                    if (d === undefined) {
                        found = runtimeMethodsOf(cls).has(name);
                        break;
                    }
                    if (d.body.methods.some((m) => m.name === name)) {
                        found = true;
                        break;
                    }
                    cls = d.base;
                }
                if (!found) {
                    // Uniform, for every name: super needs a provider beneath the body —
                    // a class body that declares the name, or the built-in root's own
                    // runtime method. A HANDLER has neither: the built-in FIRES the
                    // event rather than writing a body for it, so `super.onInit()` in a
                    // program's App reaches nothing.
                    const from = own !== undefined ? `${here.tag} extends ${own.base}` : here.tag;
                    this.errors.push(new DeclareError(`super.${name}(): no class beneath ${from} declares ${name}() — super reaches a method written in this program or the library, or a built-in's own runtime method; a built-in fires its events, so a handler has no base body to call`, pos));
                    return;
                }
                this.edits.push({ start: bodyStart + n.getStart(sf), end: bodyStart + n.getEnd(), text: "$base", super: true });
                return;
            }
            ts.forEachChild(n, walk);
        };
        walk(sf);
    }
    /** The explicit path to level `k` of `count` levels: the node itself, a
     *  parent chain, or the body root. In a CLASS body the root is `classroot`
     *  (the class instance). In the App body (`appRoot`) it is `this.$root`
     *  (i.e. `app`) — `classroot` never appears in App output, so a bare App-name
     *  rewrite is idempotent and cannot collide with the App-body classroot ban. */
    pathTo(k, count, appRoot = false) {
        if (k === 0)
            return "this";
        if (k === count - 1)
            return appRoot ? "this.$root" : "classroot";
        return Array(k).fill("parent").join(".");
    }
    /** A level's member surface (cached per element — a class body's elements
     *  are consulted once per body they appear over). */
    surfaceOf(el) {
        let s = this.surfaces.get(el);
        if (s !== undefined)
            return s;
        const all = new Set();
        // The tag's schema chain: built-in attributes and every class-declared
        // attribute, user chains included (check-clean ⇒ the tag is known).
        for (let sc = this.schemas[el.tag]; sc !== null; sc = sc.base) {
            for (const name of Object.keys(sc.attrs))
                all.add(name);
        }
        // …and the built-in METHODS the runtime class carries (`scrollTo`, `raise`,
        // `fetch`): a level's whole member set, so a bare `scrollTo(0)` in a view's
        // own method is the view's, as a bare `width` is — Venue run 19 was refused it
        const base = this.schemas[el.tag];
        const methods = new Set(base !== undefined ? runtimeMethodsOf(base) : []);
        for (const name of methods)
            all.add(name);
        const extras = this.classExtras.get(el.tag);
        for (const name of extras?.members ?? [])
            all.add(name);
        for (const name of extras?.methods ?? [])
            methods.add(name);
        const declared = new Set(extras?.declared);
        for (const d of el.decls) {
            all.add(d.name);
            declared.add(d.name);
        }
        for (const m of el.methods) {
            all.add(m.name);
            declared.add(m.name);
            methods.add(m.name);
        }
        for (const c of el.children) {
            if (c.name !== null) {
                all.add(c.name);
                declared.add(c.name);
            }
            // a State's children are built INTO this node (an `exists` child is one,
            // lowered at parse), so their names are this node's, as `this.name` says
            if (this.isState(c))
                for (const g of c.children)
                    if (g.name !== null) {
                        all.add(g.name);
                        declared.add(g.name);
                    }
        }
        s = { all, declared, methods };
        this.surfaces.set(el, s);
        return s;
    }
    posAt(offset) {
        let lo = 0;
        let hi = this.lineStarts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.lineStarts[mid] <= offset)
                lo = mid;
            else
                hi = mid - 1;
        }
        return { line: lo + 1, col: offset - this.lineStarts[lo] + 1, offset };
    }
}
const describe = (el) => (el.name !== null ? `${el.name}: ${el.tag}` : el.tag);
//# sourceMappingURL=compile.js.map