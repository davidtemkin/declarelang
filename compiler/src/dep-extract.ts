// dep-extract — static dependency extraction for `{ }` constraints
// (docs/system-design/constraints.md, Model Y). Given a RESOLVED program (post scope
// resolution, so every reactive read is an explicit `this.…` / `parent.…` /
// `classroot.…` chain or a `:path`), it produces, for each constraint, the set
// of reactive READ-PATHS it depends on — following method calls into their
// bodies and everything they call (interprocedural, fixpoint over the call
// graph) — or a positioned error for a §3 residue form.
//
// A read-path is a source sub-expression that, evaluated under read-tracking,
// yields exactly the cells it touches (`this.theme`, `this.$root.data.value`,
// `parent.width`, or a `:datapath`). The prewiring runtime evaluates each once
// at link time to bind its cell — versus re-discovering all deps every run.
//
// Soundness: over-approximate (branch-union; extra read-paths are harmless
// no-op edges) but never miss a real dep. An unresolved call target
// (host/JS interop) is NOT assumed pure — it falls to the residue.
//
// This lives in the compile layer (it imports `typescript`); nothing in the
// zero-dependency runtime graph imports it. `annotateProgram` attaches the
// read-paths onto the program AST for the runtime's static-constraint path.

import ts from "typescript";
import { scanDatapaths, splitPath, spliceIslands } from "../../runtime/dist/datapath.js";
import type { Program, Element, Attr, AttrDecl, Method } from "../../runtime/dist/parser.js";
import type { Pos } from "../../runtime/dist/errors.js";
import type { TypeOracle } from "./typecheck.js";
import { LANGUAGE_METHOD_EFFECTS } from "./effects.js";
import { SCHEMAS } from "../../runtime/dist/schema.js";

const SCOPE_ROOTS = new Set(["parent", "classroot"]); // `this` via ThisKeyword; `app` is `this.$root`

/** The DYNAMIC sentinel (the alias/closure door, 2026-08-25). A body whose
 *  cell reads the extractor can SEE but cannot NAME as static paths — an
 *  attribute read rooted at a local alias (`const a = this.roster.find(…);
 *  a.running`) or at an iterator closure's parameter (`team.filter((p) =>
 *  p.online)`) — used to drop those reads SILENTLY, and a prewired constraint
 *  then missed the edge and went permanently stale (the soundness contract
 *  says over-approximate, never miss). Such a body now contributes this
 *  sentinel instead: it flows up the summary graph like any read (rebase
 *  leaves unknown roots alone), and extractProgram turns it into "leave this
 *  constraint on the runtime-tracking path", where every one of those reads
 *  is live per run — the seam the header reserves for genuinely dynamic
 *  reads. The cost is one constraint's prewiring, never its correctness. */
const DYNAMIC = "~dynamic";

/** The root of a chain — `this.a.b` → `this`. */
function baseOfChain(n: ts.Node): ts.Node {
  let c: ts.Node = n;
  while (ts.isPropertyAccessExpression(c) || ts.isElementAccessExpression(c) || ts.isNonNullExpression(c) || ts.isParenthesizedExpression(c)) c = c.expression;
  return c;
}
const GLOBALS = new Set(["Inspect","RuntimeMetrics","Math","Object","JSON","Array","Number","String","Boolean","Date","console","parseInt","parseFloat","isNaN","isFinite","Infinity","NaN","undefined","null","RegExp","Symbol","Map","Set","Promise","Intl","Error"]);
// The builders and the Color operations: pure, their arguments carry any deps.
const CONSTRUCTORS = new Set(["Stroke","Shadow","Gradient","VisualFilter","Easing","Color","Scroll"]);
const ITER = new Set(["map","filter","find","findIndex","some","every","reduce","reduceRight","forEach","sort","flatMap","slice","concat","indexOf","includes","join","keys","values","entries","flat","at","reverse","fill","findLast"]);
const PURE_METHODS = new Set(["toFixed","toString","toPrecision","valueOf","toExponential","toUpperCase","toLowerCase","trim","trimStart","trimEnd","padStart","padEnd","charAt","charCodeAt","codePointAt","substring","substr","repeat","startsWith","endsWith","split","replace","replaceAll","match","matchAll","search","normalize","localeCompare","slice","at","indexOf","lastIndexOf","includes","getFullYear","getMonth","getDate","getDay","getHours","getMinutes","getSeconds","getTime","getMilliseconds","getTimezoneOffset","toISOString","toLocaleDateString","toLocaleTimeString","toLocaleString","toDateString","getUTCFullYear","getUTCMonth","getUTCDate"]);
const NODE_COLLECTIONS = new Set(["children","childViews","subviews","views","members","instances"]);
/** The face names `providedTextStyle()` reads — mirrors attributes.ts
 *  PROVIDED_FACE. Kept as names only: this module wires edges and never needs
 *  the defaults, and runtime/ is not importable from here. */
const PROVIDED_FACE_NAMES = ["textColor", "fontSize", "fontFamily", "fontWeight", "letterSpacing"] as const;

/** A code value (`{ }`) with the extracted deps optionally attached. */
type CodeValue = { kind: "code"; src: string; pos?: { offset?: number }; deps?: readonly string[] };
const asCode = (v: unknown): CodeValue | null =>
  v !== null && typeof v === "object" && (v as { kind?: string }).kind === "code" ? (v as CodeValue) : null;

class DepError {
  constructor(readonly message: string, readonly offset: number = 0) {}
}

/** A bare node reference — `this`, `parent`, `classroot`, or pure structural nav
 *  (`.root` / `.parent`). Indexing one dynamically selects an attribute slot at
 *  runtime (the residue); indexing anything deeper is array/value access. */
function isPureNodeNav(n: ts.Node): boolean {
  if (n.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (ts.isIdentifier(n)) return SCOPE_ROOTS.has(n.text);
  if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) return isPureNodeNav(n.expression);
  if (ts.isPropertyAccessExpression(n)) return (n.name.text === "$root" || n.name.text === "parent") && isPureNodeNav(n.expression);
  return false;
}

/** Rebase a summary read-path onto the call receiver. A method's (or inlined
 *  computed-default's) scope nouns are all relative to the instance that
 *  CARRIES the member — the receiver: `this.year` → `<receiver>.year`,
 *  `classroot.x` → `<receiver>.x` (a member's classroot IS the instance it
 *  is declared on), and `parent.x` → `<receiver>.parent.x` (2026-07-13: the
 *  left-as-is "rare" case became common and WRONG with the class library —
 *  Radio's computed default reads `parent.value`, inlined into a grandchild's
 *  constraint where a literal `parent` means the wrong node; the un-rebased
 *  path silently tracked a nonexistent slot and the constraint never re-fired). */
/** An effects-table read (effects.ts: a slot name, relative to `this`) as the
 *  read-path rebase() carries to the receiver. Written bare in the table, it
 *  once reached rebase() bare, which takes a bare name for a data path: the
 *  receiver's slots were never wired, and `{ parent.bounds().width }` froze. */
const effectPath = (rp: string): string => (rp.startsWith("this") || rp.startsWith(":") ? rp : "this." + rp);

function rebase(readPath: string, receiver: string | null): string {
  if (receiver === "this" || receiver == null) return readPath;
  if (readPath === "this" || readPath === "classroot") return receiver;
  if (readPath.startsWith("this.")) return receiver + readPath.slice(4);
  if (readPath.startsWith("this[")) return receiver + readPath.slice(4);
  if (readPath.startsWith("classroot.")) return receiver + readPath.slice(9);
  if (readPath === "parent") return receiver + ".parent";
  if (readPath.startsWith("parent.")) return receiver + ".parent" + readPath.slice(6);
  return readPath; // :path inside a method — cursor-relative, not noun-relative
}

/** A chain's canonical path text — the source text with the TS-invisible
 *  wrappers (parens a stripped cast leaves behind, non-null `!`) removed, so
 *  `(parent).value` records as `parent.value`: the runtime wires dep paths by
 *  probing them as expressions and the rebase above matches on noun prefixes —
 *  both need the bare spelling. */
function pathTextOf(n: ts.Node): string {
  if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) return pathTextOf(n.expression);
  if (ts.isPropertyAccessExpression(n)) return `${pathTextOf(n.expression)}.${n.name.text}`;
  if (ts.isElementAccessExpression(n)) return `${pathTextOf(n.expression)}[${n.argumentExpression.getText()}]`;
  return n.getText();
}

/** The `:path` dep-currency text of a LITERAL plan array (`["rows",{"s":[2,8,null]}]`
 *  → `rows[2:8]`), or null when any element is not a literal segment. The
 *  spelling only needs to be stable within one extraction — bind.ts keys on
 *  the leading `:` alone. */
function planLiteralText(arr: ts.ArrayLiteralExpression): string | null {
  const parts: string[] = [];
  for (const e of arr.elements) {
    if (ts.isStringLiteral(e)) { parts.push((parts.length > 0 ? "." : "") + e.text); continue; }
    if (!ts.isObjectLiteralExpression(e)) return null;
    const props = new Map<string, ts.Expression>();
    for (const p of e.properties) {
      if (!ts.isPropertyAssignment(p)) return null;
      const nm = ts.isIdentifier(p.name) ? p.name.text : ts.isStringLiteral(p.name) ? p.name.text : null;
      if (nm === null) return null;
      props.set(nm, p.initializer);
    }
    const num = (x: ts.Expression | undefined): number | null | undefined => {
      if (x === undefined) return undefined;
      if (x.kind === ts.SyntaxKind.NullKeyword) return null;
      if (ts.isNumericLiteral(x)) return Number(x.text);
      if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(x.operand)) return -Number(x.operand.text);
      return undefined;
    };
    if (props.has("i")) { const v = num(props.get("i")); if (typeof v !== "number") return null; parts.push(`[${v}]`); continue; }
    if (props.has("w")) { parts.push("[*]"); continue; }
    if (props.has("s")) {
      const sv = props.get("s")!;
      if (!ts.isArrayLiteralExpression(sv)) return null;
      const ns = sv.elements.map((el) => num(el));
      if (ns.some((v) => v === undefined)) return null;
      parts.push(`[${ns.map((v) => (v == null ? "" : String(v))).join(":").replace(/:+$/, ":").replace(/^(-?\d*:-?\d*):$/, "$1")}]`);
      continue;
    }
    return null;
  }
  return parts.join("");
}

function parseBody(src: string, expression: boolean): ts.SourceFile | null {
  const text = expression ? `(${rewriteDP(src)}\n)` : rewriteDP(src);
  const sf = ts.createSourceFile("b.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const diags = (sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics;
  if (diags && diags.length > 0) return null;
  return sf;
}
/** `:path` islands → `$DP0("path")` marker calls (`:arr[]` → `$DPM`). A path
 *  with computed keys marks the static part before the first key and passes
 *  each key's code as a further argument, so what the key reads is a
 *  dependency too: `:@[(f)]` → `$DP0("", (f))`. */
function rewriteDP(src: string): string {
  let islands;
  try { islands = scanDatapaths(src); } catch { return src; }
  if (!islands.length) return src;
  return spliceIslands(src, islands, (p) => {
    const head = p.path === "@" || p.path.startsWith("@") ? p.path.slice(1).replace(/^\./, "") : p.path;
    const stat = head.split("[(")[0].replace(/\.$/, "");
    const cs = p.computed ?? [];
    if (cs.length === 0) return [`${p.many ? "$DPM" : "$DP0"}(${JSON.stringify(stat)})`];
    return [`$DP0(${JSON.stringify(stat)}, (`, ...cs.slice(1).map(() => "), ("), "))"];
  });
}

/** A pure PATH — a chain of names off a single root, with only literal indices.
 *  Returns its canonical text, or null when the expression is anything else (a
 *  call, an operator, a literal). This is what a script call's argument must be
 *  for a read *through* the corresponding parameter to be nameable at the call
 *  site: `f(app.card)` can rebase `node.title` to `this.$root.card.title`;
 *  `f(pick())` has no name to rebase onto. */
function nameablePath(n: ts.Node): string | null {
  if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) return nameablePath(n.expression);
  if (n.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (ts.isIdentifier(n)) return n.text;
  // a datapath read is a path too, rooted at the cursor: `:@` is ":", `:who` is
  // ":who" — the same `:path` currency the reads are recorded in, so a method
  // reading `t.name` through a parameter handed `:@` reads `:name`
  if (ts.isCallExpression(n)) {
    const a0 = n.arguments[0];
    if (ts.isIdentifier(n.expression) && n.expression.text === "$DP0" && n.arguments.length === 1 && a0 !== undefined && ts.isStringLiteral(a0)) return ":" + a0.text;
    if (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "$data" && n.expression.expression.kind === ts.SyntaxKind.ThisKeyword && n.arguments.length === 1) {
      const text = ts.isArrayLiteralExpression(a0) ? planLiteralText(a0) : ts.isStringLiteral(a0) ? splitPath(a0.text).join(".") : null;
      return text === null ? null : ":" + text;
    }
    return null;
  }
  if (ts.isPropertyAccessExpression(n)) { const b = nameablePath(n.expression); return b === null ? null : joinPath(b, `.${n.name.text}`); }
  if (ts.isElementAccessExpression(n)) {
    const idx = n.argumentExpression;
    if (idx === undefined || !(ts.isNumericLiteral(idx) || ts.isStringLiteral(idx))) return null;
    const b = nameablePath(n.expression);
    return b === null ? null : joinPath(b, `[${idx.getText()}]`);
  }
  return null;
}

/** A path extended by a member or an index: the cursor's own record (`:`)
 *  takes the member as its first step (`:` + `.name` is `:name`). */
function joinPath(base: string, rest: string): string {
  return base === ":" ? ":" + rest.replace(/^\./, "") : base + rest;
}

// (The parameter-ESCAPE analysis that lived here — `paramEscape`, its `Escape`
// verdicts, and the DECLARE7001 refusals it produced for script helpers — was
// retired 2026-08-24 with the opacity ruling: a script call's body is never
// read, so where a parameter's value travels inside it is no longer this
// file's business. METHODS keep their parameter-roots analysis; their escapes
// were already deliberately tolerated — see buildMethodSummaries.)


/** A `script { }` free function the extractor can follow: its simple parameter
 *  names (in order) and its body. `params: null` marks a function with a
 *  destructured or rest parameter — unfollowable, since a read through it roots at
 *  a name the call site never wrote. */
interface ScriptFn { params: string[] | null; body: ts.Node }

/** Harvest each script block's top-level declarations. Function declarations and
 *  `const f = (…) => …` become followable callees; `let`/`var` bindings become
 *  MUTABLE MODULE STATE, which no constraint can depend on — a plain module
 *  variable has no cell, so neither prewiring nor runtime tracking can ever see it
 *  move. Reading one from a constraint is refused (below) rather than silently
 *  wired to nothing. A top-level `const` is a frozen constant and is fine. */
function scriptFunctions(sources: readonly string[]): { fns: Map<string, ScriptFn>; mutable: Set<string>; classes: Set<string> } {
  const fns = new Map<string, ScriptFn>();
  const mutable = new Set<string>();
  const classes = new Set<string>();
  const paramsOf = (ps: ts.NodeArray<ts.ParameterDeclaration>): string[] | null => {
    const out: string[] = [];
    for (const p of ps) {
      if (!ts.isIdentifier(p.name) || p.dotDotDotToken !== undefined) return null;
      out.push(p.name.text);
    }
    return out;
  };
  for (const src of sources) {
    // Parsed with parents, and WITHOUT rejecting diagnostics: by this point the
    // block carries the emitter's `return { … }` bindings tail, a top-level
    // `return` that TS flags but still parses into statements we can read.
    const sf = ts.createSourceFile("script.js", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name !== undefined && st.body !== undefined) {
        fns.set(st.name.text, { params: paramsOf(st.parameters), body: st.body });
      } else if (ts.isImportDeclaration(st)) {
        // Imported bindings are script-tier names: opaque callables/values.
        // Folding them into `fns` is what routes a call through the opaque
        // script path (node-arg check included) instead of "unresolved target".
        const c = st.importClause;
        if (c !== undefined && !c.isTypeOnly) {
          if (c.name !== undefined) fns.set(c.name.text, { params: null, body: st });
          const b = c.namedBindings;
          if (b !== undefined) {
            if (ts.isNamespaceImport(b)) fns.set(b.name.text, { params: null, body: st });
            else for (const s of b.elements) if (!s.isTypeOnly) fns.set(s.name.text, { params: null, body: st });
          }
        }
      } else if (ts.isClassDeclaration(st) && st.name !== undefined) {
        classes.add(st.name.text);
      } else if (ts.isVariableStatement(st)) {
        const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) { if (!isConst) collectBindingNames(d.name, mutable); continue; }
          const init = d.initializer;
          if (isConst && init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && init.body !== undefined) {
            fns.set(d.name.text, { params: paramsOf(init.parameters), body: init.body });
          } else if (isConst && init !== undefined && ts.isClassExpression(init)) {
            classes.add(d.name.text);
          } else if (!isConst) {
            mutable.add(d.name.text);
          }
        }
      }
    }
  }
  return { fns, mutable, classes };
}

/** Is this identifier a NAME rather than a value reference — an object-literal key,
 *  a destructuring property name, a declared binding, a label? Those spell a name
 *  that happens to match; they read nothing. */
function isNamePosition(n: ts.Identifier): boolean {
  const p: ts.Node | undefined = n.parent;
  if (p === undefined) return false;
  // `e.y` — the `y` is a member name, not the enclosing `y`. Missing this made
  // every `e.y == y` comparison look like the parameter being stored.
  if (ts.isPropertyAccessExpression(p)) return p.name === n;
  if (ts.isQualifiedName(p)) return p.right === n;
  if (ts.isPropertyAssignment(p) || ts.isEnumMember(p)) return p.name === n;
  if (ts.isBindingElement(p)) return p.name === n || p.propertyName === n;
  if (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) return p.name === n;
  if (ts.isLabeledStatement(p) || ts.isBreakStatement(p) || ts.isContinueStatement(p)) return true;
  return false;
}

function collectBindingNames(n: ts.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(n)) { into.add(n.text); return; }
  for (const el of n.elements) if (ts.isBindingElement(el)) collectBindingNames(el.name, into);
}

function collectLocals(sf: ts.Node, params: readonly string[]): Set<string> {
  const locals = new Set<string>(params);
  const add = (n: ts.BindingName): void => {
    if (ts.isIdentifier(n)) locals.add(n.text);
    else for (const el of n.elements) if (ts.isBindingElement(el)) add(el.name);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) add(n.name);
    if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) && n.name) locals.add(n.name.text);
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) for (const p of n.parameters) add(p.name);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return locals;
}

/** A callee the extractor must follow. Three kinds, because a callee's *frame* —
 *  what its body's reads are relative to — differs by kind:
 *
 *  - `method` (an in-program method, or a computed `{ }` default inlined like
 *    one): the frame is the RECEIVER plus the ARGUMENTS. `this.year` →
 *    `<receiver>.year`; a read through a parameter rebases onto the argument.
 *  - `script` (a `script { }` free function — the fourth analyzable kind, phase 4):
 *    there is no receiver, so the frame is the ARGUMENT LIST alone. A script body's
 *    only door to reactive state is its parameters.
 *  - `scriptValue`: a script function named but not called. Nothing rebases it —
 *    refused if the function reads anything through a parameter.
 *
 *  `args` entries are each argument's nameable path text, or `null` when the
 *  argument is not a path. `projected` records whether the call site reads
 *  *through* the result (`f(x).title`) — what makes a callee that returns one of
 *  its own parameters unsafe. */
type Call =
  | { kind: "method"; name: string; receiver: string; args: (string | null)[]; projected: boolean; tail: string | null; body?: Pos;
      /** `super.name(…)` (spelled `$base.name(…)` after resolution): the receiver
       *  is `this`, but the body to follow is the nearest provider BENEATH the
       *  calling body in its class chain — `baseKey` names that summary
       *  (filled in where the calling body's element is known). */
      viaBase?: boolean; baseKey?: string;
      /** A built-in's name (`split`, `find`) that a program's method also has:
       *  followed only if the receiver reaches a node with that method, and
       *  never refused — on a string or an array it is the built-in. */
      builtinName?: boolean;
      /** A READ of a computed `{ }` default (`x.count`), not a call: it follows
       *  defaults only, never a method that shares the name in another class. */
      ofDefault?: boolean;
      /** No language effect covers this name and it is not a member call on a
       *  parameter: when the receiver is known and carries no such method, the
       *  call is unanalyzable and refused (at `at`, the call's position). */
      unbacked?: boolean; at?: number }
  /** An iterator over a name spelled like a node collection (`x.children.map`).
   *  Refused only once `receiver` is known to be a node whose `coll` is that
   *  collection — never for a data field that happens to share the spelling. */
  | { kind: "collection"; receiver: string; coll: string; m: string; at: number }
  | { kind: "script"; name: string; args: (string | null)[]; projected: boolean; tail: string | null }
  | { kind: "scriptValue"; name: string };

/** Does the call site read through this expression's result? */
function isProjected(n: ts.Node): boolean {
  return projectionTail(n) !== null;
}

/** WHAT the call site reads off the result — `pickBox().width` → "width",
 *  `pickBox().a.b` → "a.b" — or null when the result is not read through.
 *
 *  The boolean was enough while the only question was whether to REFUSE (a
 *  callee handing back one of its parameters). To WIRE a returned node's
 *  attribute the tail is the other half of the path: the callee supplies
 *  `<receiver>.box`, this supplies `.width`. Property and literal-index steps
 *  only — a computed index is a runtime choice and stops the chain, which is
 *  the same line nameablePath() draws. */
function projectionTail(n: ts.Node): string | null {
  const p: ts.Node | undefined = n.parent;
  if (p === undefined) return null;
  if (ts.isNonNullExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p)) return projectionTail(p);
  if (ts.isPropertyAccessExpression(p) && p.expression === n) {
    const rest = projectionTail(p);
    return rest === null ? p.name.text : `${p.name.text}.${rest}`;
  }
  if (ts.isElementAccessExpression(p) && p.expression === n) {
    const idx = p.argumentExpression;
    if (idx === undefined || !(ts.isNumericLiteral(idx) || ts.isStringLiteral(idx))) return null;
    const rest = projectionTail(p);
    const head = `[${idx.getText()}]`;
    return rest === null ? head : `${head}.${rest}`;
  }
  return null;
}

interface BodyDeps { reads: Set<string>; calls: Call[]; errors: DepError[] }

/** Extract read-paths + callees + residue errors from one body.
 *
 *  `inlinable` decides whether `<receiver>.<name>` is a computed `{ }` default to
 *  be INLINED (no cell to subscribe to) or an ordinary subscribable slot, against
 *  the element the receiver resolves to: "inline" (that element's class chain
 *  declares the default), "slot" (it resolves, and declares none — a plain path
 *  read), or "defer" (not resolvable here). A deferred read keeps its whole path
 *  and records the default read for follow1 to settle once the receiver is
 *  rebased into the constraint's frame. Omitted (method summaries, whose frame is
 *  unknown until rebased) every candidate defers.
 *
 *  `extraRoots` names identifiers that are reactive ROOTS for this body beyond the
 *  three scope nouns — a `script { }` function's parameters, whose reads rebase
 *  onto the call site's arguments rather than onto a receiver. */
type Inline = "inline" | "slot" | "defer";

function extractBody(sf: ts.Node, locals: Set<string>, inlinable?: (receiver: string, name: string) => Inline, extraRoots?: Set<string>, bodyPos?: Pos): BodyDeps {
  const reads = new Set<string>();
  const calls: Call[] = [];
  const errors: DepError[] = [];
  const roots = extraRoots ?? EMPTY_ROOTS;

  const isReactiveRootId = (n: ts.Node): boolean =>
    // `$base` (the resolved `super`) roots a chain too: `$base.size()` is a call on this instance's base body
    (ts.isIdentifier(n) && (SCOPE_ROOTS.has(n.text) || roots.has(n.text) || n.text === "$base") && !locals.has(n.text)) || n.kind === ts.SyntaxKind.ThisKeyword;

  // ── the alias/closure door (see DYNAMIC above): which LOCALS may carry
  // cells. Two ways a cell-bearing value lands in a local the chain classifier
  // cannot see through: a `const`/`let` whose initializer touches reactive
  // state and is not provably a plain value, and an iterator closure's
  // parameter (the elements of whatever reactive chain the iterator ran
  // over). A property read rooted at either marks the body DYNAMIC — unless
  // the read is itself a pure projection (`.length`, `.toFixed(…)`, a further
  // iterator), which reaches no cell of its own.
  const dynamicRoots = new Set<string>();
  {
    /** Provably a VALUE: literals, template strings, arithmetic/comparison
     *  (operators destroy node-ness), pure-method calls. `||`/`??`/`?:` pass
     *  their operands through, so they are value-like only when both sides are. */
    const valueLike = (e: ts.Expression): boolean => {
      if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return valueLike(e.expression);
      if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || ts.isTemplateExpression(e)) return true;
      if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword || e.kind === ts.SyntaxKind.NullKeyword) return true;
      if (ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e) || ts.isTypeOfExpression(e)) return true;
      if (ts.isBinaryExpression(e)) {
        const op = e.operatorToken.kind;
        if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.QuestionQuestionToken)
          return valueLike(e.left) && valueLike(e.right);
        return true;
      }
      if (ts.isConditionalExpression(e)) return valueLike(e.whenTrue) && valueLike(e.whenFalse);
      if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && PURE_METHODS.has(e.expression.name.text)) return true;
      return false;
    };
    /** Does this subtree read reactive state at all? A local built from
     *  inert material (`new Map()`, a literal) can carry no cell. */
    const touchesReactive = (e: ts.Node): boolean => {
      let hit = false;
      const v = (n: ts.Node): void => {
        if (hit) return;
        if (n.kind === ts.SyntaxKind.ThisKeyword) { hit = true; return; }
        if (ts.isIdentifier(n) && (SCOPE_ROOTS.has(n.text) || roots.has(n.text)) && !isNamePosition(n)) { hit = true; return; }
        ts.forEachChild(n, v);
      };
      v(e);
      return hit;
    };
    // pass 1: cell-capable const/let aliases
    const scan1 = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined
          && touchesReactive(n.initializer) && !valueLike(n.initializer)) {
        dynamicRoots.add(n.name.text);
      }
      ts.forEachChild(n, scan1);
    };
    scan1(sf);
    // pass 2: iterator-closure parameters over a reactive (or aliased) chain
    const scan2 = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ITER.has(n.expression.name.text)) {
        // Over whatever touches reactive state — a chain (`this.team`), an
        // alias, or a value built from them (`[app.a, app.b]`, `Object.values(…)`):
        // its elements may be nodes, and a read through the parameter is a cell.
        // A datapath read (`:rows[0:2]`, compiled to `this.$data(…)`) yields
        // plain records, which the selective read itself tracks — not nodes.
        const recv = n.expression.expression;
        const b = baseOfChain(recv);
        const viaData = (() => { let c: ts.Node = recv; while (ts.isPropertyAccessExpression(c) || ts.isElementAccessExpression(c) || ts.isCallExpression(c) || ts.isNonNullExpression(c) || ts.isParenthesizedExpression(c)) { if (ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === "$data") return true; c = c.expression; } return false; })();
        const overReactive = (!viaData && touchesReactive(recv))
          || (ts.isIdentifier(b) && dynamicRoots.has(b.text));
        if (overReactive) {
          for (const a of n.arguments) {
            if ((ts.isArrowFunction(a) || ts.isFunctionExpression(a))) {
              for (const p of a.parameters) if (ts.isIdentifier(p.name)) dynamicRoots.add(p.name.text);
            }
          }
        }
      }
      ts.forEachChild(n, scan2);
    };
    scan2(sf);
  }

  const baseOf = (n: ts.Node): ts.Node => {
    let c: ts.Node = n;
    while (ts.isPropertyAccessExpression(c) || ts.isElementAccessExpression(c) || ts.isCallExpression(c) || ts.isNonNullExpression(c) || ts.isParenthesizedExpression(c)) c = c.expression;
    return c;
  };
  const isChainInterior = (n: ts.Node): boolean => {
    const p = n.parent;
    return !!p && ((ts.isPropertyAccessExpression(p) && p.expression === n) || (ts.isElementAccessExpression(p) && p.expression === n) || (ts.isCallExpression(p) && p.expression === n) || ts.isNonNullExpression(p));
  };

  // An argument is a path only when its root is one: a LOCAL's name (`const c = …;
  // amt(c)`) names nothing in the tree, and taken as a path it rebased to `this.c`,
  // an attribute that does not exist, so the callee's reads through it wired to
  // nothing. Unnameable instead, it reaches the callee's frame as null, which
  // tracks or drops by the parameter's type (see close()).
  const argPath = (a: ts.Expression): string | null => {
    const p = nameablePath(a);
    return p !== null && locals.has(p.split(/[.[]/, 1)[0]) ? null : p;
  };

  const recordRead = (node: ts.Node, base: ts.Node): void => {
    if (node === base) return;
    reads.add(pathTextOf(node));
  };

  /** A bare-identifier call whose callee is a `script { }` function. Post-resolution
   *  a bare name in a body can only be module scope — a member would have been
   *  spelled `this.…` — so this is unambiguous. Recorded with the argument PATHS,
   *  which are the frame its body's reads rebase onto. */
  // A DATASET'S VALUE HANDED TO A FUNCTION — JSON.stringify(app.book.value),
  // Object.keys(…), a script helper: the function reads INTO the tree, as deep
  // as it likes, and none of those reads is a path this extractor can name. The
  // static wiring would hold only the `value` slot, which a nested write never
  // changes — the constraint went stale in silence. Such a body takes the
  // tracking path (DYNAMIC), where the tree's tracked view records every key
  // the function reads.
  const intoTree = (args: readonly ts.Expression[]): void => {
    for (const a of args) {
      const p = nameablePath(a);
      if (p !== null && /(^|\.)value(\.|$)/.test(p)) { reads.add(DYNAMIC); return; }
    }
  };

  const noteScriptCall = (call: ts.CallExpression): void => {
    const callee = call.expression;
    if (!ts.isIdentifier(callee) || locals.has(callee.text) || !SCRIPT_FUNCTIONS.has(callee.text)) return;
    intoTree(call.arguments);
    calls.push({ kind: "script", name: callee.text, args: call.arguments.map((a) => nameablePath(a)), projected: isProjected(call), tail: projectionTail(call) });
  };

  const classifyChain = (top: ts.Node): void => {
    const base = baseOf(top);
    const reactive = isReactiveRootId(base);
    let n: ts.Node = top;
    const segs: ts.Node[] = [];
    while (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n) || ts.isNonNullExpression(n) || ts.isParenthesizedExpression(n)) {
      segs.push(n);
      if (ts.isCallExpression(n)) {
        noteScriptCall(n);
        // a function written in place and called — ((v) => v[k])(app.d.value) —
        // reads into what it is handed, as a script helper does
        let fn: ts.Expression = n.expression;
        while (ts.isParenthesizedExpression(fn)) fn = fn.expression;
        if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) intoTree(n.arguments);
        for (const a of n.arguments) walk(a);
      }
      if (ts.isElementAccessExpression(n) && n.argumentExpression) walk(n.argumentExpression);
      n = n.expression;
    }
    // a builtin handed a dataset's tree — JSON.stringify(app.book.value) — reads into it
    if (!reactive && ts.isIdentifier(base) && GLOBALS.has(base.text)) for (const sg of segs) if (ts.isCallExpression(sg)) intoTree(sg.arguments);
    // A chain can BOTTOM OUT in an EXPRESSION rather than a scope root —
    // `new Box(app).v`, and just as commonly the defensive-default idiom
    // `(chain || fallback).reduce(…)`: the parenthesized descent stops at the
    // BinaryExpression, so the base is no reactive root and the classify
    // returns — while walk() skips chain interiors, trusting classifyChain to
    // have consumed them. Unless the base is handed back to walk() here, every
    // dep inside it SILENTLY vanishes: measured, `(app.d.value.list ||
    // []).length` extracted no dataset dep at all, which is how the Files
    // strip's row width froze at its first-column value while the columns
    // grew. Identifiers and `this` are the ordinary roots the classifier
    // already judged; everything else gets walked.
    if (!ts.isIdentifier(n) && n.kind !== ts.SyntaxKind.ThisKeyword) walk(n);
    if (!reactive) {
      // measureText measures in whatever a Font in its style names NOW — reads
      // of the font's own cells, reached through a value the static path cannot
      // name. The body tracks at runtime instead, as a drawing always does.
      if (ts.isIdentifier(base) && base.text === "measureText") reads.add(DYNAMIC);
      // the alias/closure door: a chain rooted at a local that may CARRY
      // cells — a read through it is real but unnameable, so the body goes
      // DYNAMIC (tracking path) instead of silently dropping the edge. A pure
      // projection off the alias (`.length`, `.toFixed(…)`, a further
      // iterator whose own closure params are handled by pass 2) reaches no
      // cell of its own and keeps the static path.
      if (ts.isIdentifier(base) && dynamicRoots.has(base.text)) {
        const s0 = segs.length > 0 ? segs[segs.length - 1] : null;
        const nm = s0 !== null && ts.isPropertyAccessExpression(s0) ? s0.name.text : null;
        const pureTail = nm !== null && (nm === "length" || PURE_METHODS.has(nm) || ITER.has(nm));
        if (!pureTail) reads.add(DYNAMIC);
      }
      return;
    }
    const ordered = [...segs].reverse();
    let pathEnd: ts.Node = base;
    for (const s of ordered) {
      if (ts.isPropertyAccessExpression(s) && s.parent && ts.isCallExpression(s.parent) && s.parent.expression === s) continue;
      if (ts.isPropertyAccessExpression(s) && (NODE_SLOTS.has(s.name.text) || RECORD_SLOTS.has(s.name.text)) && s !== ordered[ordered.length - 1]) {
        // L-20: a chain THROUGH a node-typed slot. The slot read is the wired
        // edge (repointing wakes every reader); everything beyond rides the
        // tracking path — a prewired edge would pin the previous node's cells.
        // Placed BEFORE the computed-default arm: a pointer slot with a { }
        // default is both, and inlining would silently drop the tail (L-29).
        reads.add(pathTextOf(s));
        reads.add(DYNAMIC);
        pathEnd = base;
        break;
      }
      const inl: Inline | null = ts.isPropertyAccessExpression(s) && COMPUTED_DEFAULTS.has(s.name.text)
        ? (inlinable === undefined ? "defer" : inlinable(pathTextOf(s.expression), s.name.text)) : null;
      if (inl === "defer" && ts.isPropertyAccessExpression(s)) {
        // A candidate default whose receiver is not resolvable here: the name
        // alone says nothing about whose slot this is. Keep the whole path (the
        // tail may be the real edge — a plain slot of an element that declares
        // no such default) and let follow1 settle the default read against the
        // rebased receiver.
        calls.push({ kind: "method", name: s.name.text, receiver: pathTextOf(s.expression), args: [], projected: false, tail: null, body: bodyPos, ofDefault: true });
        pathEnd = s;
        continue;
      }
      if (inl === "inline" && ts.isPropertyAccessExpression(s)) {
        // A read of a computed `{ }` default is a read of its SLOT. The default is
        // a standing rule that lands its value in the slot (kernel.md §10a), and a
        // direct write lands there too (the default-until-edited pattern, GitHub
        // #20), so the slot's cell is the one edge that answers both. Its formula's
        // own reads are not ours: inlined (as when a default was a formula with no
        // cell behind it), they woke every reader on every change to anything the
        // default read — a row's `fill = { lit ? … }` ran for all forty rows on a
        // click that changed `lit = { app.picked == :id }` for two (profile,
        // 2026-10-29). A read before the rule has landed is answered live and
        // untracked by the runtime (attributes.ts), keeping this one edge.
        reads.add(pathTextOf(s));
        pathEnd = base;
        break;
      }
      if (ts.isPropertyAccessExpression(s)) {
        // NOTE — reading the child ARRAY itself (`this.wins.children`) wires
        // nothing: `children` is a plain array with no cell behind it, so the
        // read is frozen at link time. `.map` over it IS refused above as
        // unbounded aggregation, but a plain walk is NOT refused here, and
        // deliberately so: the desktop's `windowItems(seq, front)` walks
        // `wins.children` imperatively while taking its re-derive hooks as
        // ARGUMENTS (desktop.declare §"the menus constraint … visibly reads
        // them"), which is the author bounding the reactivity by hand rather
        // than asking the compiler to guess. Refusing every `children` read
        // would reject that idiom. `childViews` is the reactive alternative
        // when the author wants the wake-up instead of supplying it.
        pathEnd = s;
      }
      else if (ts.isElementAccessExpression(s)) {
        const idx = s.argumentExpression;
        if (idx && (ts.isNumericLiteral(idx) || ts.isStringLiteral(idx))) { pathEnd = s; }
        else {
          if (isPureNodeNav(s.expression)) errors.push(new DepError(`computed attribute — this[<expr>] selects an attribute at runtime, so the compiler cannot name what it reads, whatever the key's type; read each attribute by name (a conditional over them), or keep the values as the fields of a record and read the one the key names with :@[(key)]`, s.getStart()));
          // A computed key into a reactive chain — `app.d.value[k]`, `:rows[i]`'s
          // compiled form aside — reads a field this extractor cannot name. The
          // path so far is still an edge, but the field under the key changes
          // without that edge changing (a write to `["a"]` leaves `value` the
          // same object), so the body takes the tracking path, which records
          // the key it actually read.
          else if (reactive) reads.add(DYNAMIC);
          break;
        }
      } else if (ts.isCallExpression(s)) {
        const callee = s.expression;
        recordRead(pathEnd, base);
        if (ts.isPropertyAccessExpression(callee)) {
          const m = callee.name.text;
          const recv = callee.expression;
          if (m === "read") {
            const a0 = s.arguments[0];
            const staticArr = a0 && ts.isArrayLiteralExpression(a0) && a0.elements.every((e) => ts.isStringLiteral(e) || ts.isNumericLiteral(e));
            // A literal RFC 6901 pointer string (B2's interop spelling) is as
            // static as the array form — the probe evaluates it identically.
            const staticPtr = a0 && ts.isStringLiteral(a0) && a0.text.startsWith("/");
            if (staticArr || staticPtr) reads.add(`${pathTextOf(recv)}.read(${a0.getText()})`);
            else errors.push(new DepError(`dynamic datapath — read([<expr>]) resolves the region at runtime; use a literal path`, s.getStart()));
          } else if (m === "$data" && recv.kind === ts.SyntaxKind.ThisKeyword) {
            // The compiled form of a datapath island (compile.ts resolveBody):
            // `this.$data(["a","b"])` ≡ `:a.b`, and a selector plan
            // (`this.$data(["rows",{"s":[2,8,null]}])` ≡ `:rows[2:8]`) —
            // recorded in the same `:path` read currency (bind.ts keeps
            // region reads on the tracking path, and rebase() already leaves
            // `:` paths alone: cursor-relative, not noun-relative). A
            // non-literal plan is refused exactly like read([<expr>]) — the
            // same dynamic-datapath rule.
            const a0 = s.arguments[0];
            let text = a0 && ts.isArrayLiteralExpression(a0) ? planLiteralText(a0)
              : a0 && ts.isStringLiteral(a0) ? splitPath(a0.text).join(".") : null;
            if (text === null && a0 && ts.isArrayLiteralExpression(a0)) {
              // A computed key (`:@[(k)]`, `:rows[(i)].name`): the literal part
              // before the first key is the region read, and each key's own
              // expression is walked for what IT reads.
              const lit = (e: ts.Expression): boolean => ts.isStringLiteral(e) || ts.isObjectLiteralExpression(e);
              const k = a0.elements.findIndex((e) => !lit(e));
              const prefix = ts.factory.createArrayLiteralExpression(a0.elements.slice(0, k));
              text = planLiteralText(prefix);
              if (text !== null) for (const e of a0.elements.slice(k)) if (!lit(e)) walk(e);
            }
            if (text !== null) reads.add(":" + text);
            else errors.push(new DepError(`dynamic datapath — $data(<expr>) resolves the region at runtime; use a literal path`, s.getStart()));
          } else if ((m === "$at" || m === "$above") && recv.kind === ts.SyntaxKind.ThisKeyword) {
            // `@name` compiled (compile.ts) to `this.$at("name")` (or `$above` in its own definition):
            // a read that resolves the nearest PROVIDING ANCESTOR at runtime.
            // Which ancestor provides depends on the tree, so the edge is dynamic
            // — wired by re-executing the call under tracking. Record the call
            // itself as the read-path; the probe
            // (bind.ts) then tracks whatever ancestor currently provides and
            // re-probes on structural change. The default argument, if any, was
            // already walked for its own reads during the chain descent above.
            const a0 = s.arguments[0];
            if (a0 !== undefined && ts.isStringLiteral(a0)) reads.add(`this.${m}(${JSON.stringify(a0.text)})`);
            else errors.push(new DepError(`a provided value's name must be a literal so its dependency can be wired: write @name`, s.getStart()));
          } else if (m === "hostProvided") {
            // `app.hostProvided("name", …)`: a read of a value the program's HOST
            // provides (islands.md). Recorded as the call on its receiver; the
            // probe re-executes it under tracking and wires the host value's
            // cell. The name must be a literal: it is what the host must list,
            // and what this program's reads are known by.
            const a0 = s.arguments[0];
            if (a0 !== undefined && ts.isStringLiteral(a0)) reads.add(`${pathTextOf(recv)}.hostProvided(${JSON.stringify(a0.text)})`);
            else errors.push(new DepError(`hostProvided(<expr>) — the name must be a literal string (it is what the host lists in its island's provides); write app.hostProvided("name", default)`, s.getStart()));
          } else if (m === "exposed") {
            // `island.exposed("name", …)` (islands.md): the host's read of a
            // value the hosted side exposes. Recorded as the call on its
            // receiver; the probe wires the island's exposed-value cell.
            const a0 = s.arguments[0];
            if (a0 !== undefined && ts.isStringLiteral(a0)) reads.add(`${pathTextOf(recv)}.exposed(${JSON.stringify(a0.text)})`);
            else errors.push(new DepError(`exposed(<expr>) — the name must be a literal string (it is what the hosted side exposes); write exposed("name", default)`, s.getStart()));
          } else if (m === "$adjusted" && recv.kind === ts.SyntaxKind.ThisKeyword) {
            // `this.$adjusted(theme, changes)` (Theme.adjusted): the copy reads what it carries over
            // as it is made, under the asking provision's tracking; its arguments carry their reads
            intoTree(s.arguments);
          } else if (m === "providedTextStyle" && recv.kind === ts.SyntaxKind.ThisKeyword) {
            // `providedTextStyle(…)`, the node's own (a bare call is `this.`'s):
            // it reads the FIVE provided face names, so it wires to exactly the
            // five edges the hand-written form would have. No new edge kind —
            // each is the same dynamic provided read as above, so a face change
            // anywhere up the chain re-derives a measurement taken with it.
            for (const name of PROVIDED_FACE_NAMES) reads.add(`this.$at(${JSON.stringify(name)})`);
          } else if (ts.isIdentifier(recv) && CONSTRUCTORS.has(recv.text)) {
            // a builder on its type (`Gradient.linear(…)`, `VisualFilter.blur(3)`):
            // pure, its arguments carry any deps
            intoTree(s.arguments);
          } else if (ITER.has(m) || PURE_METHODS.has(m)) {
            if (ts.isIdentifier(recv) && GLOBALS.has(recv.text)) intoTree(s.arguments);
            // A collection NAME is not a collection: `members` may be a data
            // field. Settled in follow1, against the element the receiver names.
            if (ITER.has(m) && ts.isPropertyAccessExpression(recv) && NODE_COLLECTIONS.has(recv.name.text)) {
              calls.push({ kind: "collection", receiver: pathTextOf(recv.expression), coll: recv.name.text, m, at: s.getStart() });
            }
            // A builtin's name can also be a program's method: `app.m.find(id)`
            // on a model is not Array.prototype.find. Record the call as a method
            // too; follow1 resolves the receiver and follows the body only when a
            // node carrying that method is what the call reaches — an array or a
            // string contributes nothing. (Gated on the name: without a body of
            // that name anywhere there is nothing to follow, and either way the
            // call is never refused.)
            if (USER_METHOD_NAMES.has(m) && recv.kind !== ts.SyntaxKind.SuperKeyword && pathTextOf(recv) !== "$base") {
              calls.push({ kind: "method", name: m, receiver: pathTextOf(recv), args: s.arguments.map(argPath), projected: isProjected(s), tail: projectionTail(s), body: bodyPos, builtinName: true });
            }
          }
          else {
            // Every other member call is settled by its RECEIVER in follow1 —
            // whether some class in the program declares a method of this name
            // decides nothing. A language-supplied method with a DECLARED
            // reactive effect (effects.ts) contributes its read-paths, rebased
            // to this receiver; a member call on a PARAMETER is the lenient
            // tier (close()'s frame.lenient). Either way a receiver that carries
            // no user body of this name is not refused; any other call whose
            // receiver is known and carries no such method is.
            const effects = LANGUAGE_METHOD_EFFECTS.get(m);
            if (effects !== undefined) for (const rp of effects) reads.add(rebase(effectPath(rp), pathTextOf(recv)));
            const onParam = roots.has(pathTextOf(recv).split(/[.[]/, 1)[0]);
            // a super call: spelled `super.` in an authored body, `$base.` once
            // resolution has rewritten it — the same call either way
            const viaBase = recv.kind === ts.SyntaxKind.SuperKeyword || pathTextOf(recv) === "$base";
            calls.push({ kind: "method", name: m, receiver: viaBase ? "this" : pathTextOf(recv), viaBase: viaBase || undefined, args: s.arguments.map(argPath), projected: isProjected(s), tail: projectionTail(s), body: bodyPos,
                         unbacked: (effects === undefined && !onParam) || undefined, at: s.getStart() });
          }
        } else if (ts.isIdentifier(callee)) {
          const nm = callee.text;
          if (CONSTRUCTORS.has(nm) || GLOBALS.has(nm) || locals.has(nm) || SCRIPT_FUNCTIONS.has(nm)) { if (!SCRIPT_FUNCTIONS.has(nm)) intoTree(s.arguments); /* pure, or already recorded by noteScriptCall */ }
          else if (roots.has(nm)) errors.push(new DepError(`unresolved call target ${nm}() — its reads can't be analyzed`, s.getStart()));
          else {
            // a bare call is a call on `this` — settled by its receiver, as above
            const effects = LANGUAGE_METHOD_EFFECTS.get(nm);
            if (effects !== undefined) for (const rp of effects) reads.add(rebase(effectPath(rp), "this"));
            calls.push({ kind: "method", name: nm, receiver: "this", args: s.arguments.map(argPath), projected: isProjected(s), tail: projectionTail(s), body: bodyPos,
                         unbacked: effects === undefined || undefined, at: s.getStart() });
          }
        }
        pathEnd = base;
        break;
      }
    }
    recordRead(pathEnd, base);
  };

  function walk(n: ts.Node): void {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && (n.expression.text === "$DP0" || n.expression.text === "$DPM")) {
      if (n.expression.text === "$DPM") errors.push(new DepError(`a many-path (:arr[]) replicates — it cannot be read in a { } body`, n.getStart()));
      else {
        reads.add(":" + (n.arguments[0] as ts.StringLiteral).text); // .text is the unquoted path
        for (const a of n.arguments.slice(1)) walk(a);                 // a computed key's own reads
      }
      return;
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && !locals.has(n.expression.text) && SCRIPT_CLASSES.has(n.expression.text)) {
      // `new` of a script class: OPAQUE, like a script call — the instance is a
      // value, and the arguments' reads are the dependency (walked here).
      if (n.arguments) for (const a of n.arguments) walk(a);
      return;
    }
    if ((ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n)) && !isChainInterior(n)) { classifyChain(n); return; }
    if (ts.isIdentifier(n) && !locals.has(n.text) && !isNamePosition(n)) {
      // A bare identifier that reaches here is a VALUE reference: not a callee
      // (classifyChain consumes a chain's callee without walking it), not a
      // property or declaration name (isNamePosition), not a local.
      if (SCRIPT_MUTABLE.has(n.text)) {
        errors.push(new DepError(`'${n.text}' is mutable state in a script { } block — nothing can notice a module variable change; hold the value in a reactive attribute (declare it on the app) and read that instead`, n.getStart()));
      } else if (SCRIPT_FUNCTIONS.has(n.text)) {
        calls.push({ kind: "scriptValue", name: n.text });
      }
      return;
    }
    ts.forEachChild(n, walk);
  }
  walk(sf);
  noteEffects(sf, locals, errors);
  { const u = bodyUsesOf(sf) & CROSSING; if (u !== 0) reads.add(USES_MARK + u); }
  return { reads, calls, errors };
}

// ── A FORMULA CHANGES NOTHING (declare.md §5) ────────────────────────────────
// A body's effects — an assignment to anything but its own locals, and the
// language's actions — are recorded as refusals in its summary. A summary's
// refusals surface only where a formula reaches the body (the formula itself, or
// a method it calls, followed through `close`), so a handler's body, which may do
// all of these, is never refused for them.

/** The language's actions, by what each does (a program's own method of the name is followed instead). */
const ACTIONS: ReadonlyMap<string, string> = new Map([
  ["createView", "builds a view"], ["discard", "takes a view down"],
  ["set", "writes data"], ["$setData", "writes data"], ["load", "loads data"], ["fetch", "loads data"],
  // (names that mean only this: a generic one — toggle, start, remove — on a plain object is anyone's)
  ["insert", "writes data"], ["removeAt", "writes data"],
  ["afterDelay", "starts a timer"], ["afterSettle", "schedules a step"],
  ["openURL", "navigates"], ["openWindow", "opens a window"], ["followLink", "navigates"], ["reveal", "scrolls"],
  ["scrollTo", "scrolls"], ["scrollToX", "scrolls"], ["scrollIntoView", "scrolls"],
  ["focus", "moves focus"], ["blur", "moves focus"],
  ["raise", "reorders views"], ["bringToFront", "reorders views"], ["sendToBack", "reorders views"],
  ["navClaim", "claims keys"], ["play", "plays media"], ["pause", "pauses media"],
]);
/** The runtime's services that act (Focus.focus, Accessibility.announce, Clipboard.write …), each
 *  with the calls that only read (runtime/src/focus.ts, clipboard.ts, commands.ts, …): any other is an action. */
const SERVICE_READS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Focus", new Set(["byKeyboard", "getFocus", "getRoot", "holds", "inRegion", "reaches", "sequenceFor", "keyboardProgram"])],
  ["Clipboard", new Set(["get"])], ["FilePicker", new Set<string>()],
  ["Commands", new Set(["state", "target"])], ["Accessibility", new Set(["announced"])],
]);

/** Called bare, these are not the view's actions: `blur(4)` is the visual filter. */
const BARE_NOT_ACTIONS = new Set(["blur"]);

/** Methods that change the object they are called on (an array's, a Map's or a Set's, a Date's setters). */
const MUTATORS = new Set(["sort", "reverse", "splice", "push", "pop", "shift", "unshift", "fill", "copyWithin", "add", "delete", "clear"]);
/** Calls that hand back something new: a formula may change what they return (its own scratch). */
const FRESH_METHODS = new Set(["map", "filter", "slice", "concat", "flat", "flatMap", "toSorted", "toReversed", "toSpliced", "with", "split", "match", "matchAll", "keys", "values", "entries"]);
const FRESH_STATICS = new Set(["Array.from", "Array.of", "Object.keys", "Object.values", "Object.entries", "Object.fromEntries", "JSON.parse", "structuredClone"]);

function noteEffects(sf: ts.Node, locals: Set<string>, errors: DepError[]): void {
  const say = (what: string, at: number, fix = "do it in a handler"): void => {
    errors.push(new DepError(`a formula computes its value and changes nothing, and this ${what} — ${fix}`, at));
  };
  const strip = (e: ts.Expression): ts.Expression => {
    while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = e.expression;
    return e;
  };
  // THE FORMULA'S OWN: a local bound to something it made — a literal, `new …`, a copy, what `map` or
  // `filter` hands back, `reduce`'s accumulator started from one of those. It may change those as it
  // likes; anything else it reaches (the program's data, a record a callback is handed, a local that
  // names either) is the program's, and changing it is an effect.
  const fresh = new Set<string>();
  const isFresh = (e0: ts.Expression): boolean => {
    const e = strip(e0);
    if (ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e) || ts.isNewExpression(e) || ts.isRegularExpressionLiteral(e)) return true;
    if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || ts.isTemplateExpression(e)) return true;
    if (e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return true;
    if (ts.isIdentifier(e)) return e.text === "undefined" || fresh.has(e.text);
    if (ts.isConditionalExpression(e)) return isFresh(e.whenTrue) && isFresh(e.whenFalse);
    if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || e.operatorToken.kind === ts.SyntaxKind.BarBarToken)) return isFresh(e.left) && isFresh(e.right);
    // (what a container the formula made holds is what the formula put there)
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return isFresh(e.expression);
    if (ts.isCallExpression(e)) {
      const c = strip(e.expression);
      if (ts.isPropertyAccessExpression(c)) {
        if (FRESH_METHODS.has(c.name.text)) return true;
        // (one that hands back its receiver, or reads out of it: as fresh as the receiver)
        if ((MUTATORS.has(c.name.text) || c.name.text === "get" || c.name.text === "at" || c.name.text === "find" || c.name.text === "findLast") && isFresh(c.expression)) return true;
        if (ts.isIdentifier(c.expression) && FRESH_STATICS.has(c.expression.text + "." + c.name.text)) return true;
      }
      if (ts.isIdentifier(c) && FRESH_STATICS.has(c.text)) return true;
    }
    return false;
  };
  const scan = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && (n.initializer === undefined || isFresh(n.initializer))) fresh.add(n.name.text);
    // (reduce's accumulator is its own when it starts from something it made)
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && (n.expression.name.text === "reduce" || n.expression.name.text === "reduceRight")
        && n.arguments.length >= 2 && isFresh(n.arguments[1])) {
      const f = n.arguments[0];
      if ((ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && f.parameters.length > 0 && ts.isIdentifier(f.parameters[0].name)) fresh.add(f.parameters[0].name.text);
    }
    ts.forEachChild(n, scan);
  };
  scan(sf);
  // (…and stays its own only while everything assigned to it is: `let head = null` … `head = { … }`
  // is; `head = app.rows[0]` is not — to a fixed point, as one local's freshness rests on another's)
  for (let changed = true; changed;) {
    changed = false;
    const check = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && fresh.has(n.left.text) && !isFresh(n.right)) { fresh.delete(n.left.text); changed = true; }
      ts.forEachChild(n, check);
    };
    check(sf);
  }
  /** Is changing what `e` names (a binding, or a property of an object) the formula's own business? */
  const ownTarget = (e0: ts.Expression): boolean => {
    const e = strip(e0);
    // a local binding itself (`i++`, `t = …`)
    if (ts.isIdentifier(e)) return locals.has(e.text);
    // a property of an object: the object must be one the formula made
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return isFresh(e.expression);
    return false;
  };
  const target = (e: ts.Expression): string => e.getText().replace(/\(this\.\$root\)|this\.\$root/g, "app").replace(/^this\./, "");
  /** A callee the analysis cannot follow: a bracket, a `.call` or `.apply`, a comma, a local naming a member. */
  const hidden = (callee: ts.Expression): string | null => {
    const c = strip(callee);
    if (ts.isElementAccessExpression(c)) return `${target(c)}(…)`;
    if (ts.isBinaryExpression(c) && c.operatorToken.kind === ts.SyntaxKind.CommaToken) return `${c.getText()}(…)`;
    if (ts.isPropertyAccessExpression(c) && (c.name.text === "call" || c.name.text === "apply") && !isFresh(c.expression)) {
      const f = strip(c.expression);
      if (ts.isPropertyAccessExpression(f) || ts.isElementAccessExpression(f) || ts.isIdentifier(f)) return `${target(f)}.${c.name.text}(…)`;
    }
    return null;
  };
  // locals bound to a member, not to something the formula made (`const add = app.addRow`)
  const aliases = new Set<string>();
  const scanAlias = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined) {
      const x = strip(n.initializer);
      if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) aliases.add(n.name.text);
    }
    ts.forEachChild(n, scanAlias);
  };
  scanAlias(sf);
  /** What to do about an assignment into a LOCAL's object: the local was given something a formula
   *  may not change — a call's result, which may be an object something else holds. If it is the
   *  formula's own to fill, a copy says so. */
  const localFix = (left: ts.Expression): string | undefined => {
    let e = strip(left);
    if (!ts.isPropertyAccessExpression(e) && !ts.isElementAccessExpression(e)) return undefined;
    while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = strip(e.expression);
    if (!ts.isIdentifier(e) || !locals.has(e.text) || aliases.has(e.text)) return undefined;
    return `do it in a handler; or, if '${e.text}' is this formula's own object to fill, copy what it was given first: const ${e.text} = { ...value } (what a call returns may be an object something else holds)`;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      // (a destructuring into locals — `[a, b] = [b, a]` — assigns nothing of the program's)
      if (!ts.isArrayLiteralExpression(n.left) && !ts.isObjectLiteralExpression(n.left) && !ownTarget(n.left)) say(`assigns ${target(n.left)}`, n.getStart(), localFix(n.left));
    } else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) {
      if (!ownTarget(n.operand)) say(`assigns ${target(n.operand)}`, n.getStart());
    } else if (ts.isDeleteExpression(n)) {
      if (!ownTarget(n.expression)) say(`deletes ${target(n.expression)}`, n.getStart());
    } else if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Function") {
      say(`makes a function from text (new Function), which the compiler cannot follow`, n.getStart(), "write the function itself");
    } else if (ts.isCallExpression(n)) {
      const callee = strip(n.expression);
      if (ts.isIdentifier(callee) && (callee.text === "eval" || callee.text === "Function")) say(`calls ${callee.text}(), which runs text the compiler cannot follow`, n.getStart(), "write the code itself");
      const h = hidden(n.expression);
      if (h !== null) say(`calls ${h}, which the compiler cannot follow to see what it changes`, n.getStart(), "call the method by name, or do this in a handler");
      else if (ts.isPropertyAccessExpression(callee)) {
        const m = callee.name.text, recv = callee.expression;
        const reads = ts.isIdentifier(recv) && !locals.has(recv.text) ? SERVICE_READS.get(recv.text) : undefined;
        if (reads !== undefined) { if (!reads.has(m)) say(`calls ${(recv as ts.Identifier).text}.${m}(), which acts`, n.getStart()); }
        // (Object.assign, defineProperty: they change their first argument)
        else if (ts.isIdentifier(recv) && recv.text === "Object" && (m === "assign" || m === "defineProperty" || m === "defineProperties" || m === "setPrototypeOf")) {
          if (n.arguments.length > 0 && !isFresh(n.arguments[0])) say(`calls Object.${m}(), which changes ${target(n.arguments[0])}`, n.getStart());
        }
        // (a constructor's or a global's — `VisualFilter.blur(3)`, `Math…` — is a value, not an action;
        // one on something the formula made is its own)
        else if (isFresh(recv) || (ts.isIdentifier(recv) && (CONSTRUCTORS.has(recv.text) || GLOBALS.has(recv.text)))) { /* its own, or a value */ }
        else if (ACTIONS.has(m) && !USER_METHOD_NAMES.has(m)) say(`calls ${m}(), which ${ACTIONS.get(m)}`, n.getStart());
        else if ((MUTATORS.has(m) || /^set[A-Z]/.test(m)) && !USER_METHOD_NAMES.has(m)) say(`calls ${target(recv)}.${m}(), which changes it in place`, n.getStart(), "work on a copy ([...x], x.slice()), or do this in a handler");
      } else if (ts.isIdentifier(callee)) {
        if (aliases.has(callee.text)) say(`calls ${callee.text}(), a method named through a local, which the compiler cannot follow`, n.getStart(), "call the method by name, or do this in a handler");
        else if (ACTIONS.has(callee.text) && !BARE_NOT_ACTIONS.has(callee.text) && !USER_METHOD_NAMES.has(callee.text) && !locals.has(callee.text)) say(`calls ${callee.text}(), which ${ACTIONS.get(callee.text)}`, n.getStart());
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

/** Every user method NAME in the program. Only the builtin-name arm above
 *  consults it — whether `.find(…)` might also be a program's method worth
 *  following; no verdict depends on it. */
let USER_METHOD_NAMES = new Set<string>();

// ── TYPED method residence (the `open` collision) ────────────────────────────
// A name-keyed method map cannot say WHOSE method a call reaches — the last
// same-named definition won, so declaring a node verb `open` re-aimed every
// `.open()` call in the compile (the combobox's own included) at the new body,
// surfacing as phantom residue errors positioned inside library source. The
// maps below carry the residence: methods per ELEMENT, classes by name with
// their base chain, so the summary walk (follow1) resolves a call by
// (receiver's class, name), and a receiver it cannot resolve goes to the
// checker's types or the tracking path.
type MethodEntry = { params: string[]; nodeParams: Set<string>; body: string; returns?: string; pos?: Pos };
let METHODS_OF = new Map<unknown, Map<string, MethodEntry>>();   // element → its declared methods
let METHOD_EL_ID = new Map<unknown, number>();                   // element → stable summary-key id
let CLASS_EL = new Map<string, unknown>();                       // class name → its body element
let CLASS_BASE = new Map<string, string>();                      // class name → base class name

// The program's `script { }` module scope, split by what the extractor can do
// with each name: FUNCTIONS are followed (phase 4 — the fourth analyzable callee
// kind), CLASSES and MUTABLE bindings are refused where a constraint reaches them.
let SCRIPT_FUNCTIONS = new Map<string, ScriptFn>();
let SCRIPT_MUTABLE = new Set<string>();
let SCRIPT_CLASSES = new Set<string>();
const EMPTY_ROOTS: ReadonlySet<string> = new Set<string>();

/** The L-21 oracle (typecheck.ts): the checker's receiver types, per compile. */
let ORACLE: TypeOracle | null = null;

/** Class-typed DECL names (L-20 pointer slots): a chain THROUGH one keeps
 *  the slot as its wired edge and sends the rest to the tracking path — a
 *  prewired edge would pin the PREVIOUS node's cells across a repoint.
 *  Name-keyed (a sound over-approximation, like every name-keyed gate here). */
let NODE_SLOTS = new Set<string>();
/** Schema-typed DECL names (`sel: Task?`, `picked: Task[]`): the slot holds a
 *  record of a dataset, whose fields are cells on the data value tree, so a
 *  chain THROUGH one goes as a chain through a node slot does — the slot read
 *  is the wired edge, the rest rides the tracking path. Name-keyed. */
let RECORD_SLOTS = new Set<string>();
/** The program's own class names, for paramMayBeNode. */
let DECLARED_CLASS_NAMES = new Set<string>();

/** Whether a method parameter of this declared type may hold a view. A read
 *  through such a parameter reaches a cell that no read at the call site covers,
 *  so it must be wired or tracked. A data parameter (a schema record, a number,
 *  an array of records, `object`) holds a value the call site already read, and
 *  a read through it adds nothing. Unannotated or `any` may be either. */
function paramMayBeNode(type: string | undefined): boolean {
  if (type === undefined) return true;
  const t = type.replace(/\?$/, "").replace(/(\[\])+$/, "").trim();
  return t === "any" || t === "unknown" || COMPONENT_TAGS.has(t) || DECLARED_CLASS_NAMES.has(t);
}
const COMPONENT_TAGS: ReadonlySet<string> = new Set(Object.keys(SCHEMAS));

// Computed `{ }` DECL DEFAULTS (`name: type = { … }`) by name. Unlike a `name =
// { … }` ATTRIBUTE (a standing constraint that owns a cell), a computed default has
// NO cell — it is evaluated inline on each read, its reads flowing to the reader.
// So reading one is not a subscribable edge; it must be INLINED like a zero-arg
// method call, unioning its (branch-union) deps. Keyed by name only to find the
// CANDIDATES: which one a read reaches is the receiver's to say (defaultHome).
let COMPUTED_DEFAULTS = new Map<string, { src: string; owner: unknown; classRoot: unknown; pos?: Pos }[]>();

// WHICH element owns each computed `{ }` default, so the inline decision can be
// made against the RECEIVER rather than the bare name. Without this, a name
// declared on an inner view shadows the same name on the app: a read of
// `app.colA` matches the inner `colA` and inlines that formula — into itself, in
// the constraint that defines it — and the real edge to the app's slot is lost.
// Silent and wrong: extraction "succeeds", the slot never re-fires
// (open-items.md L-17).
let DEFAULT_OWNERS = new Map<string, Set<unknown>>();   // attr name → elements declaring it as a computed default
let PARENT_OF = new Map<unknown, unknown>();            // element → its parent element (instance tree only)
let PROGRAM_ROOT: unknown = null;

/** The element a receiver path names, when that is statically knowable.
 *  `undefined` = not knowable (a `parent` inside a class body is the USE site,
 *  which varies per instantiation), and the caller must stay conservative. */
/** One member step in a receiver path: a NAMED child instance, or a declared
 *  slot whose TYPE names a program class (`frontWin: Window` — the instance
 *  lives elsewhere, but the type says whose methods apply). */
function memberElementOf(el: unknown, seg: string): unknown | undefined {
  if (el === null || typeof el !== "object") return undefined;
  const own = (x: unknown): unknown | undefined => {
    const e = x as { children?: { name?: string }[]; decls?: { name: string; type: string }[] };
    for (const c of e.children ?? []) if (c.name === seg) return c;
    for (const d of e.decls ?? []) if (d.name === seg && CLASS_EL.has(d.type)) return CLASS_EL.get(d.type);
    return undefined;
  };
  const hit = own(el);
  if (hit !== undefined) return hit;
  // an instance carries its class body's named children too (`market.decoded`
  // where `decoded` is declared in class Market)
  let tag = (el as { tag?: string }).tag;
  const seen = new Set<string>();
  while (tag !== undefined && !seen.has(tag)) {
    seen.add(tag);
    const ce = CLASS_EL.get(tag);
    if (ce === undefined) return undefined;
    const h = own(ce);
    if (h !== undefined) return h;
    tag = CLASS_BASE.get(tag);
  }
  return undefined;
}

/** Resolve a full receiver PATH (`this.$root.launcher`, `classroot.spring`) to
 *  the element it addresses, walking named members and class-typed decls.
 *  `undefined` = not statically knowable (an indexed step, a parameter, the
 *  `parent` of a class root — the use site) — the caller stays conservative. */
function receiverElementDeep(receiver: string, owner: unknown, classRoot: unknown): unknown | undefined {
  const p = receiver.replace(/(\.\$root)+/g, ".$root");
  if (/[[()]/.test(p)) return undefined;                   // indexed / call steps: not a static path
  const segs = p.split(".");
  let base: unknown | undefined;
  let i: number;
  if (segs[0] === "this") { base = owner; i = 1; }
  else if (segs[0] === "classroot") { base = classRoot ?? undefined; i = 1; }
  else if (segs[0] === "parent") { base = owner; i = 0; }
  else return undefined;
  for (; base !== undefined && i < segs.length; i++) {
    // `.root` from anywhere is the program root; `.parent` is knowable for every
    // element but a class root (whose parent is the use site) and the root itself
    if (segs[i] === "$root") base = PROGRAM_ROOT;
    else if (segs[i] === "parent") base = base === classRoot ? undefined : PARENT_OF.get(base);
    else base = memberElementOf(base, segs[i]);
  }
  return base;
}

/** Is a type name a NODE type — a component or a program class (`Window`,
 *  `View[]`)? Everything else a slot can hold is data. */
function isNodeType(t: string): boolean {
  const b = t.replace(/\?$/, "").replace(/(\[\])+$/, "").trim();
  return COMPONENT_TAGS.has(b) || CLASS_EL.has(b);
}

/** What `<el>.<name>` holds when `name` is one of the element's SLOTS: "node",
 *  "data", or undefined (no such slot is declared or schema-provided). */
function slotKind(el: unknown, name: string): "node" | "data" | undefined {
  const own = (e: unknown): "node" | "data" | undefined => {
    const d = ((e as { decls?: { name: string; type?: string }[] } | null)?.decls ?? []).find((x) => x.name === name);
    return d === undefined ? undefined : isNodeType(d.type ?? "") ? "node" : "data";
  };
  const k = own(el);
  if (k !== undefined) return k;
  let tag = (el as { tag?: string } | null)?.tag;
  const seen = new Set<string>();
  while (tag !== undefined && !seen.has(tag)) {
    seen.add(tag);
    const ce = CLASS_EL.get(tag);
    if (ce === undefined) break;
    const kk = own(ce);
    if (kk !== undefined) return kk;
    tag = CLASS_BASE.get(tag);
  }
  for (let s = tag !== undefined && Object.hasOwn(SCHEMAS, tag) ? SCHEMAS[tag] : null; s !== null; s = s.base) {
    const a = Object.hasOwn(s.attrs, name) ? s.attrs[name] : undefined;
    if (a === undefined) continue;
    const of = (a as { of?: string }).of;
    return a.kind === "view" || (a.kind === "array" && of !== undefined && isNodeType(of)) ? "node" : "data";
  }
  return undefined;
}

/** Does a receiver path provably hold DATA rather than an element — a datapath
 *  (`:` — records, never nodes), or a path that leaves the element tree through a
 *  slot declared (or schema-provided) with a value type (`app.feed.value`)?
 *  Nothing reached through data carries a `{ }` default. */
function receiverIsData(receiver: string, owner: unknown, classRoot: unknown): boolean {
  if (receiver.startsWith(":")) return true;
  const segs = receiver.replace(/(\.\$root)+/g, ".$root").split(/[.[]/);
  let base: unknown | undefined;
  if (segs[0] === "this" || segs[0] === "parent") base = owner;
  else if (segs[0] === "classroot") base = classRoot ?? undefined;
  for (let i = segs[0] === "parent" ? 0 : 1; base !== undefined && i < segs.length; i++) {
    const s = segs[i];
    if (s === "$root") { base = PROGRAM_ROOT; continue; }
    if (s === "parent") { base = base === classRoot ? undefined : PARENT_OF.get(base); continue; }
    const next = memberElementOf(base, s);
    if (next !== undefined) { base = next; continue; }
    return slotKind(base, s) === "data";
  }
  return false;
}

/** WHOSE method a resolved receiver's `.name()` reaches: the element's own
 *  declaration first (instance methods), then up its class chain (`tag` →
 *  class body → base …). `undefined` = the element is knowable but carries no
 *  such method anywhere — a name that collides with a different family
 *  (an Animator's `start`, a library class's verb) and is NOT this call. */
function methodHome(el: unknown, name: string): unknown | undefined {
  if (METHODS_OF.get(el)?.has(name)) return el;
  let tag = (el as { tag?: string } | null)?.tag;
  const seen = new Set<string>();
  while (tag !== undefined && !seen.has(tag)) {
    seen.add(tag);
    const ce = CLASS_EL.get(tag);
    if (ce !== undefined && METHODS_OF.get(ce)?.has(name)) return ce;
    tag = CLASS_BASE.get(tag);
  }
  return undefined;
}

/** WHOSE computed `{ }` default a resolved receiver's `.name` reads — methodHome's
 *  twin: the element's own declaration first, then up its class chain. `undefined`
 *  = no such default is reachable from this element. */
function defaultHome(el: unknown, name: string): unknown | undefined {
  const owners = DEFAULT_OWNERS.get(name);
  if (owners === undefined) return undefined;
  if (owners.has(el)) return el;
  let tag = (el as { tag?: string } | null)?.tag;
  const seen = new Set<string>();
  while (tag !== undefined && !seen.has(tag)) {
    seen.add(tag);
    const ce = CLASS_EL.get(tag);
    if (ce !== undefined && owners.has(ce)) return ce;
    tag = CLASS_BASE.get(tag);
  }
  return undefined;
}

/** The inline decision for a body owned by `owner` (extractBody's `inlinable`):
 *  a read of `<receiver>.<name>` inlines only the default the receiver's own
 *  element (or its class chain) declares. */
function inlineAt(owner: unknown, classRoot: unknown): (receiver: string, name: string) => Inline {
  return (receiver, name) => {
    const el = receiverElementDeep(receiver, owner, classRoot);
    if (el === undefined) return "defer";
    return defaultHome(el, name) !== undefined ? "inline" : "slot";
  };
}

/** Does this element carry `name` as one of its OWN members — a declared slot
 *  (its own, or its class chain's) or a named child? Then `<el>.<name>` is that
 *  member, not the node collection the runtime spells the same way. */
function hasOwnMember(el: unknown, name: string): boolean {
  const declares = (e: unknown): boolean => {
    const x = e as { decls?: { name: string }[]; children?: { name?: string }[] } | null;
    return (x?.decls ?? []).some((d) => d.name === name) || (x?.children ?? []).some((c) => c.name === name);
  };
  if (declares(el)) return true;
  let tag = (el as { tag?: string } | null)?.tag;
  const seen = new Set<string>();
  while (tag !== undefined && !seen.has(tag)) {
    seen.add(tag);
    const ce = CLASS_EL.get(tag);
    if (ce !== undefined && declares(ce)) return true;
    tag = CLASS_BASE.get(tag);
  }
  return false;
}

/** The frame a summary's paths are relative to, and how to get out of it.
 *
 *  A summary's reads are written in the callee's own vocabulary; the caller needs
 *  them in its own. Two doors reactive state can come in through, so two rebases:
 *  the RECEIVER (a method's `this`/`classroot`/`parent`), and the PARAMETERS (what
 *  the caller handed over). A method has both. A `script { }` function has only the
 *  second — a script block is module scope, so there is no receiver at all. */
interface Frame {
  who: string;                             // the callee's name, for diagnostics
  receiver: string | null;                 // null ⇒ a script function: no scope nouns
  map: Map<string, string | null>;         // parameter → the call site's argument path
  asValue: boolean;                        // named but not called, so no arguments exist
  /** METHOD frames degrade instead of refusing (the phase-4 half-close,
   *  2026-08-06): a param read whose argument is not a nameable path is not
   *  refused. Through a data parameter it is dropped: the call site already
   *  read the value it reaches. Through a parameter that may hold a view
   *  (nodeParams) it takes the tracking path, since no read at the call site
   *  covers that view's cells. Script frames keep their refusal (script
   *  authors wrote under the strict contract from day one). */
  lenient?: boolean;
  /** The parameters that may hold a view (paramMayBeNode). */
  nodeParams?: Set<string>;
}

type Rebased = { ok: true; path: string } | { ok: false; error: DepError };

/** Move one path out of a summary's frame into the caller's. */
function rebaseIn(path: string, frame: Frame): Rebased {
  if (path === DYNAMIC) return { ok: true, path };   // the sentinel crosses every frame unchanged
  if (path.startsWith(USES_MARK)) {
    // (identity is the receiver's: a method called on the app, or a script, answers alike for every row)
    let u = Number(path.slice(USES_MARK.length));
    if (frame.receiver === null || /^this\.\$root(\.|$)/.test(frame.receiver)) u &= ~BODY_USES.IDENTITY;
    return { ok: true, path: USES_MARK + u };
  }
  const root = path.split(/[.[]/, 1)[0];
  if (frame.map.has(root)) {
    const arg = frame.map.get(root)!;
    if (arg === null) {
      return { ok: false, error: new DepError(frame.asValue
        ? `${frame.who} is passed as a value, but its body reads through its '${root}' parameter — those reads can't be wired without a call site to name them; call ${frame.who}(…) here instead`
        : `${frame.who}(…) reads through its '${root}' parameter, but the argument passed for it is not a nameable path — pass the node or attribute by name (app.card, this.item) so the read can be wired`) };
    }
    return { ok: true, path: joinPath(arg, path.slice(root.length)) };
  }
  if (frame.receiver !== null) return { ok: true, path: rebase(path, frame.receiver) };
  return { ok: false, error: new DepError(`'${root}' inside script function ${frame.who}() — a script block is module scope, not a node: it has no this/parent/classroot; take the node as a parameter`) };
}

/** One callable's own (un-closed) deps, plus what a caller needs to know to
 *  rebase them: the parameter names, and which of those leave through the return. */
type Summary = BodyDeps & { params: string[] | null; nodeParams?: Set<string>; returned: Set<string>; ret: ReturnShape; returns?: string };

/** The STATIC paths a body hands back — `return this.box` → ["this.box"], and
 *  both arms of `return c ? this.a : this.b`.
 *
 *  This is what makes `pickBox().width` wirable. Following into the body records
 *  `this.box` — the node — and a node reference never changes; `.width` is a
 *  different cell entirely, so the constraint was subscribed to the folder while
 *  caring about a file inside it, and went silently stale. With the path in hand
 *  the call site can append its own tail and wire `<receiver>.box.width`.
 *
 *  Only nameable paths qualify. `return this.children.filter(…)[0]` picks a node
 *  at runtime and yields null here — which is correct, and leaves that shape to
 *  the refusal below rather than wiring something untrue. Collecting BOTH arms of
 *  a conditional over-approximates on purpose: an extra dependency costs a
 *  recomputation, a missing one costs correctness. */
function returnedPaths(sf: ts.Node, locals: ReadonlySet<string>, params: readonly string[] = []): ReturnShape {
  const out: string[] = [];
  const viaParam: string[] = [];
  let opaque = false;
  const take = (e: ts.Expression | undefined): void => {
    if (e === undefined) return;
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return take(e.expression);
    if (ts.isConditionalExpression(e)) { take(e.whenTrue); take(e.whenFalse); return; }
    const path = nameablePath(e);
    if (path === null) { opaque = true; return; }
    const head = path.split(/[.[]/)[0];
    // A PARAMETER is resolvable after all — not here, but at the call site, which
    // knows what it passed. Recorded by name so the join can map it onto the
    // argument. This is the case the old gate refused as "not knowable"; it is
    // knowable, as a finite candidate set, exactly like a conditional's arms.
    if (params.includes(head)) { viaParam.push(path); return; }
    // any other local is a name the call site never wrote — unrebasable
    if (locals.has(head)) { opaque = true; return; }
    out.push(path);
  };
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) return;   // a nested function's return is its own
    if (ts.isReturnStatement(n)) take(n.expression);
    if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) return;                // concise body belongs to that arrow
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return { paths: [...new Set(out)], viaParam: [...new Set(viaParam)], opaque };
}

/** What a body hands back, split by how the call site can resolve it: static
 *  scope paths, paths rooted at a PARAMETER (resolved against the argument), and
 *  whether any return is neither — a runtime selection with no static answer. */
interface ReturnShape { paths: string[]; viaParam: string[]; opaque: boolean }

/** Could a projection off this return type reach a CELL?
 *
 *  The rule is determinability — every cell a constraint can reach must be
 *  nameable at compile time — and this is the EVIDENCE for whether any cell is
 *  reachable at all. It is not a special case for nodes; it is the only static
 *  signal there is.
 *
 *  Measured before it was written this way. The stricter reading — refuse unless
 *  the return is provably a snapshot — refuses correct code at scale: the tracker
 *  and calendar do `issuesOf(rev).length`, `eventsOn(d).map`, `collapsedSet().includes`,
 *  and `.length`/`.map`/`.find` on an array reach no cell whatever the array holds.
 *  `array` and `object` are simply too coarse to separate data from a carrier, so
 *  treating them as suspicious costs four refusals of working code and buys
 *  nothing.
 *
 *  So: a capitalized type names a class, whose attributes are cells; the
 *  lowercase value types and `Color` are data. That is the language's own naming
 *  rule, not a list to maintain.
 *
 *  KNOWN LIMIT, and the honest cost of this being the only evidence available:
 *  `wrap(): object { return { box: this.box } }` with `wrap().box.width` reaches
 *  a cell through a value type and is NOT refused. Narrower than the hole this
 *  replaced, and it wants a real answer — the reachability of a cell through a
 *  composite — rather than a wider guess here. */
function mayCarryCells(returns: string | undefined): boolean {
  if (returns === undefined) return false;          // unannotated: no evidence, no refusal
  const t = returns.replace(/\?$/, "").trim();
  if (t === "Color") return false;                  // capitalized, but data
  return /^[A-Z]/.test(t);
}

/** The resolution context a follow runs under: the CONSTRAINT's owner element
 *  and class root, which is what lets a receiver path resolve to an element
 *  (typed method residence). Null = no context — nothing resolves, and every
 *  receiver is treated as unknowable. */
type FollowCtx = { owner: unknown; classRoot: unknown } | null;

interface Summaries {
  trans: (name: string, receiver: string, ctx?: FollowCtx) => { reads: Set<string>; errors: DepError[] };
  follow: (c: Call, ctx?: FollowCtx) => { reads: Set<string>; errors: DepError[] };
}

const NO_RET: ReturnShape = { paths: [], viaParam: [], opaque: false };
const NO_PARAMS = { params: [] as string[], returned: new Set<string>() };

function buildMethodSummaries(): Summaries {
  // A METHOD's parameters stay opaque locals, so its frame is the receiver alone.
  //
  // KNOWN HOLE, deliberately left — and it is the PARAMETER door only. The
  // RETURN door (a method hands back a node and the caller reads an attribute
  // off it) was silently open beside it until 2026-08-03; it is closed now, by
  // returnedPaths() above and the projection join in follow1. Naming both here
  // because this comment read as though the whole subject had been considered,
  // and a cold reader found the other half in under an hour.
  //
  // The remaining hole: pass a node to a method and the body's
  // `node.title` is a real edge the extractor drops — the same missed edge phase 4
  // closes for `script { }`, in the older door
  // (`{ app.vOf(app) + app.w }` with `vOf(n) { return n.v }` wires only `w`, and
  // goes stale). The machinery below already generalizes — a method summary need
  // only take its parameters as roots, exactly as the script summaries do — but
  // turning it on refuses live code in three shipped apps (desktop, inspector,
  // class-sampler), where helpers read attributes off nodes picked at runtime
  // out of `.children.filter(…)`. Those reads genuinely cannot be wired; closing
  // this door is a migration of its own, not a side effect of phase 4.
  //
  // PHASE-4 HOLE, HALF-CLOSED (2026-08-06; found 2026-07-27): parameters
  // are reactive ROOTS, as script summaries below — `vOf(n){ return n.v }`
  // now wires `n.v` through the frame instead of silently dropping it (the
  // constraint went permanently stale before). The script tier's ESCAPE
  // refusal is deliberately NOT applied to methods: six shipped files
  // (desktop, inspector, sampler, tracker, datagrid, table) pass params
  // through closures/builders in ways the tracer can't follow, and refusing
  // them is a migration of its own (measured 2026-08-06 — the full refusal
  // list is in that day's session notes). An escaped param's reads stay
  // exactly as untracked as before this change; the COMMON shape — plain
  // property reads off a parameter — is what now wires.
  //
  // The TYPED residences (the `open` collision): summaries keyed by
  // (declaring element, name), never by name alone, so follow1 hands a call
  // the body its receiver actually reaches.
  const ownEl = new Map<string, Summary>();
  const classNameOf = new Map<unknown, string>();
  for (const [name, el] of CLASS_EL) classNameOf.set(el, name);
  for (const [el, mm] of METHODS_OF) {
    for (const [name, { params, nodeParams, body, returns, pos }] of mm) {
      const key = METHOD_EL_ID.get(el) + ":" + name;
      const sf = parseBody(body, false);
      if (!sf) { ownEl.set(key, { reads: new Set(), calls: [], errors: [], ...NO_PARAMS, ret: NO_RET }); }
      else {
        const locals = collectLocals(sf, params);
        const roots = new Set<string>(params);
        for (const par of roots) locals.delete(par);
        const d = extractBody(sf, locals, undefined, roots, pos);
        // a `super` call: resolve the provider beneath THIS body now, while the
        // element is known — a class body starts at its base, a use site at its tag
        for (const c of d.calls) {
          if (c.kind !== "method" || c.viaBase !== true) continue;
          let tag: string | undefined = classNameOf.get(el) !== undefined ? CLASS_BASE.get(classNameOf.get(el)!) : (el as { tag?: string }).tag;
          const seen = new Set<string>();
          while (tag !== undefined && !seen.has(tag)) {
            seen.add(tag);
            const ce = CLASS_EL.get(tag);
            if (ce !== undefined && METHODS_OF.get(ce)?.has(c.name)) { c.baseKey = METHOD_EL_ID.get(ce) + ":" + c.name; break; }
            tag = CLASS_BASE.get(tag);
          }
        }
        ownEl.set(key, { ...d, params, nodeParams, returned: new Set<string>(), ret: returnedPaths(sf, locals, params), returns });
      }
    }
  }
  // The L-21 bridges (RULED 2026-09-01, TS semantics): instance-method
  // summaries indexed by their body's `{` position (how the oracle names an
  // instance method), and the class tree inverted for the OVERRIDE CLOSURE —
  // a receiver statically typed C may hold any descendant of C at runtime, so
  // C's family is the sound, bounded candidate set. Never a stranger's body.
  const byBrace = new Map<string, string>();
  for (const [el, mm] of METHODS_OF) {
    for (const [name, entry] of mm) {
      if (entry.pos !== undefined) byBrace.set(entry.pos.line + ":" + entry.pos.col + ":" + name, METHOD_EL_ID.get(el) + ":" + name);
    }
  }
  const subclasses = new Map<string, string[]>();
  for (const [cls, base] of CLASS_BASE) { const l = subclasses.get(base); if (l) l.push(cls); else subclasses.set(base, [cls]); }
  const overridesOf = (cls: string, name: string, into: Set<string>): void => {
    for (const d of subclasses.get(cls) ?? []) {
      const del = CLASS_EL.get(d);
      if (del !== undefined && METHODS_OF.get(del)?.has(name)) into.add(METHOD_EL_ID.get(del) + ":" + name);
      overridesOf(d, name, into);
    }
  };
  // A CLASS BODY's own constraint runs on every instance of the class and its
  // descendants, so a `this.name(…)` there reaches whichever body each instance
  // has: the class's, a subclass's, or one an instance declares itself
  // (`TextInput [ validate(v) { … } ]` under ValueControl's `problem`).
  const classOfEl = new Map<unknown, string>([...CLASS_EL].map(([c, el]) => [el, c]));
  const familyOf = (cls: string, into = new Set<string>([cls])): Set<string> => {
    for (const d of subclasses.get(cls) ?? []) if (!into.has(d)) { into.add(d); familyOf(d, into); }
    return into;
  };
  const readsThroughClassroot = (s: Summary): boolean => {
    const via = (p: string | null | undefined): boolean => p != null && (p === "classroot" || p.startsWith("classroot.") || p.startsWith("classroot["));
    for (const r of s.reads) if (via(r)) return true;
    for (const c of s.calls) if ((c.kind === "method" || c.kind === "collection") && via(c.receiver)) return true;
    return false;
  };
  const instanceOverridesOf = (cls: string, name: string, into: Set<string>): void => {
    const family = familyOf(cls);
    for (const [el, mm] of METHODS_OF) {
      if (classOfEl.has(el) || !mm.has(name)) continue;
      if (family.has((el as { tag?: string }).tag ?? "")) into.add(METHOD_EL_ID.get(el) + ":" + name);
    }
  };

  // Computed `{ }` defaults join the same callable graph — a default's body is an
  // EXPRESSION (parseBody expr-mode), summarized per DECLARING ELEMENT, so a read
  // follows the default its receiver reaches and no other (follow1 below).
  const ownDefault = new Map<unknown, Map<string, Summary>>();
  const defaultElId = new Map<unknown, number>();
  for (const [name, bodies] of COMPUTED_DEFAULTS) {
    for (const body of bodies) {
      const sf = parseBody(body.src, true);
      // Resolved against the element that DECLARES this default — otherwise a
      // default reading the app's same-named slot inlines itself, the recursion
      // guard returns nothing, and the edge vanishes (L-17).
      const d: BodyDeps = sf ? extractBody(sf, collectLocals(sf, []), inlineAt(body.owner, body.classRoot), undefined, body.pos) : { reads: new Set(), calls: [], errors: [] };
      let perOwner = ownDefault.get(body.owner);
      if (perOwner === undefined) { perOwner = new Map(); ownDefault.set(body.owner, perOwner); defaultElId.set(body.owner, defaultElId.size); }
      perOwner.set(name, { ...d, ...NO_PARAMS, ret: sf ? returnedPaths(sf, collectLocals(sf, [])) : NO_RET });
    }
  }
  // `script { }` functions are OPAQUE (the 2026-08-24 ruling: reactivity lives
  // only in Declare syntax; script is wholly outside the reactive system). A
  // script call from a constraint depends on the Declare VALUES the call site
  // passes — the argument expressions' own reads, which extractBody already
  // records — and the compiler never reads the function's body. That is what
  // lets a script block hold arbitrary TypeScript (state, imports, libraries):
  // nothing here needs to understand it. The one refusal this contract needs
  // lives in follow1 below: an argument that IS a node, whose reference never
  // changes.

  const memo = new Map<string, { reads: Set<string>; errors: DepError[] }>();

  /** Close over one summary in a caller's frame: rebase its reads, then follow
   *  its own callees with their receivers and arguments rebased too. */
  const close = (o: Summary, frame: Frame, stack: Set<string>, ctx: FollowCtx): { reads: Set<string>; errors: DepError[] } => {
    const reads = new Set<string>();
    const errors = [...o.errors];
    for (const r of o.reads) {
      const m = rebaseIn(r, frame);
      if (m.ok) reads.add(m.path);
      else if (frame.lenient !== true) errors.push(m.error);
      else if (frame.nodeParams?.has(r.split(/[.[]/, 1)[0])) reads.add(DYNAMIC);
    }
    // An argument path moved one frame out. Unnameable there is not yet an error —
    // it only becomes one if the callee actually reads through that parameter.
    const out = (a: string | null): string | null => {
      if (a === null) return null;
      const m = rebaseIn(a, frame);
      return m.ok ? m.path : null;
    };
    for (const c of o.calls) {
      let sub: { reads: Set<string>; errors: DepError[] };
      if (c.kind === "scriptValue") sub = follow1(c, stack, ctx);
      else if (c.kind === "method") {
        const m = rebaseIn(c.receiver, frame);
        // a member call on a parameter whose argument is no nameable path: the
        // lenient tier, as a read through it is — refused only in a strict
        // (script) frame, and never for a built-in's name (`iso.split(…)` is
        // String's split, whatever methods the program declares)
        if (!m.ok) {
          if (frame.lenient !== true && c.builtinName !== true) errors.push(m.error);
          else if (c.builtinName !== true && frame.nodeParams?.has(c.receiver.split(/[.[]/, 1)[0])) reads.add(DYNAMIC);
          continue;
        }
        sub = follow1({ ...c, receiver: m.path, args: c.args.map(out) }, stack, ctx);
      } else if (c.kind === "collection") {
        // an unnameable receiver names no node: nothing to refuse
        const m = rebaseIn(c.receiver, frame);
        if (!m.ok) continue;
        sub = follow1({ ...c, receiver: m.path }, stack, ctx);
      } else {
        sub = follow1({ ...c, args: c.args.map(out) }, stack, ctx);
      }
      for (const r of sub.reads) reads.add(r);
      for (const e of sub.errors) errors.push(e);
    }
    return { reads, errors };
  };

  /** A callee that hands one of its own parameters back as the result is only safe
   *  while the caller doesn't read *through* that result: `pick(a, b)` is fine,
   *  `pick(a, b).title` reads an attribute of whichever node came back, and the
   *  extractor cannot know which. */
  /** RETIRED 2026-08-03, kept as a note. This refused every projected call whose
   *  callee handed back a parameter — "which node's attribute that is isn't
   *  knowable here". It is knowable: the call site passed the arguments, so the
   *  candidates are finite, and wiring all of them is the same over-approximation
   *  a conditional's arms already get. The join below wires what resolves and
   *  refuses only an argument that is not a nameable path, which is the case this
   *  gate was actually protecting against. */
  const projectionGate = (_o: Summary, _c: Call): DepError[] => [];

  /** The refusal for a method call its receiver does not carry. */
  const unresolvedCall = (c: Call): DepError[] =>
    // (an action is refused as one where its body is summarized: noteEffects)
    c.kind === "method" && c.unbacked === true && !ACTIONS.has(c.name)
      ? [new DepError(`unresolved call target .${c.name}() — its reads can't be analyzed; call an in-program method or a pure builtin`, c.at ?? 0)]
      : [];

  const follow1 = (c: Call, stack: Set<string>, ctx: FollowCtx): { reads: Set<string>; errors: DepError[] } => {
    // SCRIPT calls: opaque. The arguments' reads were recorded at the call
    // site; the body contributes nothing. The one unsound shape is refused: an
    // argument that resolves to a NODE — its reference never changes, so any
    // field the function reads off it would go permanently stale, silently.
    if (c.kind === "script") {
      const errors: DepError[] = [];
      if (ctx !== null) {
        for (const a of c.args) {
          if (a === null) continue;
          if (receiverElementDeep(a, ctx.owner, ctx.classRoot) !== undefined) {
            errors.push(new DepError(
              `${c.name}(…) is passed the node '${a}' — a script call is opaque: this constraint depends on the VALUES it passes, and a node reference never changes, so the fields ${c.name}() reads would go permanently stale. Pass the attributes themselves (${c.name}(${a}.<attr>, …)), or make it a method — a method's parameter reads are analyzed at its call sites`));
          }
        }
      }
      return { reads: new Set(), errors };
    }
    // A script function handed around as a VALUE (`rows.map(fmt)`): opaque too —
    // the receiver chain's own reads are what the constraint is wired to.
    if (c.kind === "scriptValue") return { reads: new Set(), errors: [] };
    // An iterator over `<receiver>.children` (or another collection spelling):
    // an aggregation over a data-dependent number of NODES when the receiver is
    // a node and the name is not one of its own declared members. A receiver
    // that is pure node navigation (`parent`, `this.$root`) is a node even where
    // the element is not statically knowable; any other unresolved receiver (a
    // dataset's value, a record, a parameter's data) is an ordinary data read.
    if (c.kind === "collection") {
      const el = ctx === null ? undefined : receiverElementDeep(c.receiver, ctx.owner, ctx.classRoot);
      const isNode = el !== undefined ? !hasOwnMember(el, c.coll) : /^(this|parent|classroot)(\.(\$root|parent))*$/.test(c.receiver);
      return { reads: new Set(), errors: isNode
        ? [new DepError(`aggregation over a reactive node collection (.${c.coll}.${c.m}) — a data-dependent number of attributes; derive from data`, c.at)] : [] };
    }
    let o: Summary | undefined;
    let tag: string;
    if (c.kind === "method" && c.baseKey !== undefined) {
      // `super.name(…)`: the base's body, resolved when the calling body was
      // summarized — never the caller's own override (which the residence
      // lookup would find, and the recursion guard would then drop silently)
      const ob = ownEl.get(c.baseKey);
      return ob === undefined ? { reads: new Set(), errors: [] } : followSummary(ob, c.baseKey, c, stack, ctx);
    }
    if (c.kind === "method" && c.ofDefault === true) {
      // A computed-default read. When the receiver resolves, follow THAT element's
      // default (its own, or its class chain's) and nothing else — plus the slot
      // itself, whose cell a direct write fires (the decl default yields to it).
      // A receiver that resolves to an element declaring no such default is a
      // plain slot read, already recorded at the read site: nothing to inline.
      // A receiver that cannot be resolved names no default at all — a default
      // somewhere else spelled the same way is not evidence — so the constraint
      // takes the runtime tracking path, where the real read is observed. A
      // receiver that provably holds data reaches no default at all.
      const el = ctx === null ? undefined : receiverElementDeep(c.receiver, ctx.owner, ctx.classRoot);
      if (el === undefined) {
        const data = ctx !== null && receiverIsData(c.receiver, ctx.owner, ctx.classRoot);
        return { reads: new Set(data ? [] : [DYNAMIC]), errors: [] };
      }
      // …and a default it does declare is read through its SLOT alone, as at a
      // read site that resolves at once (extractBody: why its formula's reads are
      // not the reader's)
      const home = defaultHome(el, c.name);
      if (home === undefined) return { reads: new Set(), errors: [] };
      return { reads: new Set([`${c.receiver}.${c.name}`]), errors: [] };
    } else {
      // TYPED RESIDENCE (the `open` collision): resolve the receiver to an
      // element and ask WHOSE method this call reaches. Three outcomes:
      //   hit  — that summary alone (a combobox's `this.open()` never again
      //          follows an unrelated node verb of the same name);
      //   miss — the receiver is knowable and carries NO such method up its
      //          chain: a builtin's verb. Covered by a declared language effect
      //          (or on a parameter, the lenient tier): contribute nothing.
      //          Otherwise its reads are unanalyzable — refused, whatever other
      //          classes in the program happen to declare;
      //   unknown — TS SEMANTICS (L-21, RULED 2026-09-01): the CHECKER answers.
      //          The oracle types the receiver from the typecheck's own
      //          ts.Program; only that family's bodies (declared class +
      //          override closure, or the exact instance method) are followed.
      //          A receiver TS calls `any` sends the constraint to the runtime
      //          tracking path — the ~dynamic sentinel — where every real read
      //          is observed live. The old all-candidates union (sound for
      //          reads, but it exported OTHER classes' resolution errors into
      //          any program that merely reused a name) is gone.
      let homeKey: string | undefined;
      if (ctx !== null) {
        const el = receiverElementDeep(c.receiver, ctx.owner, ctx.classRoot);
        if (el !== undefined) {
          const home = methodHome(el, c.name);
          if (home === undefined) return { reads: new Set(), errors: unresolvedCall(c) };
          homeKey = METHOD_EL_ID.get(home) + ":" + c.name;
          const cls = classOfEl.get(el);
          if (cls !== undefined) {
            const keys = new Set<string>([homeKey]);
            overridesOf(cls, c.name, keys);
            const atUseSites = new Set<string>();
            instanceOverridesOf(cls, c.name, atUseSites);
            for (const k of atUseSites) keys.add(k);
            if (keys.size > 1) {
              const reads = new Set<string>();
              const errors: DepError[] = [];
              for (const k of keys) {
                const s2 = ownEl.get(k);
                if (s2 === undefined) continue;
                // an override written at a use site inside another class: its
                // `classroot` is THAT class's instance, which no path from this
                // receiver names — what it reads through it is found at run time
                if (atUseSites.has(k) && readsThroughClassroot(s2)) { reads.add(DYNAMIC); continue; }
                const sub = followSummary(s2, k, c, stack, ctx);
                for (const r of sub.reads) reads.add(r);
                errors.push(...sub.errors);
              }
              return { reads, errors };
            }
          }
        }
      }
      if (homeKey !== undefined) { o = ownEl.get(homeKey); tag = homeKey; }
      else {
        const bp = c.kind === "method" ? c.body : undefined;
        const t = ORACLE !== null && bp !== undefined ? ORACLE.methodTargets(bp.line, bp.col, c.name) : null;
        if (t === null || t === "any") return { reads: new Set([DYNAMIC]), errors: [] };
        const keys = new Set<string>();
        for (const b of t.braces) {
          const k = byBrace.get(b.line + ":" + b.col + ":" + c.name);
          if (k !== undefined) keys.add(k);
        }
        for (const cls of t.classes) {
          const el = CLASS_EL.get(cls);
          const home = el === undefined ? undefined : methodHome(el, c.name);
          if (home !== undefined) keys.add(METHOD_EL_ID.get(home) + ":" + c.name);
          overridesOf(cls, c.name, keys);
        }
        // typed, and no user body anywhere in the family: a builtin's verb —
        // nothing to follow. On a NODE class that is the miss answer above; on a
        // value type (a Date, a string) the call reaches no cell.
        if (keys.size === 0) {
          const onNode = t.classes.some((cls) => CLASS_EL.has(cls) || COMPONENT_TAGS.has(cls));
          return { reads: new Set(), errors: onNode ? unresolvedCall(c) : [] };
        }
        const reads = new Set<string>();
        const errors: DepError[] = [];
        for (const k of keys) {
          const s2 = ownEl.get(k);
          if (s2 === undefined) continue;
          const sub = followSummary(s2, k, c, stack, ctx);
          for (const r of sub.reads) reads.add(r);
          errors.push(...sub.errors);
        }
        return { reads, errors };
      }
    }
    if (o === undefined) return { reads: new Set(), errors: [] };
    return followSummary(o, tag, c, stack, ctx);
  };

  const followSummary = (o: Summary, tag: string, c: Exclude<Call, { kind: "collection" }>, stack: Set<string>, ctx: FollowCtx): { reads: Set<string>; errors: DepError[] } => {
    if (stack.has(tag)) return { reads: new Set(), errors: [] };
    if (o.params === null) {
      return { reads: new Set(), errors: [new DepError(`script function ${c.name}() destructures a parameter — a read through it roots at a name the call site never wrote, so it can't be wired; take the value as a plain parameter and read through it (${c.name}(item) … item.title)`)] };
    }
    const asValue = c.kind === "scriptValue";
    const args = asValue ? null : c.args;
    const receiver = c.kind === "method" ? c.receiver : null;
    const key = `${tag}@${receiver ?? ""}(${args === null ? "*" : args.join(",")})`;
    // THE PROJECTION JOIN. The callee says what it hands back (`this.box`); the
    // call site says what it reads off it (`width`). Neither half is a dependency
    // on its own — following the body records the NODE, whose reference never
    // changes — so the two are joined here into the cell that actually moves:
    // `<receiver>.box.width`. Rebased through the receiver like every other read,
    // so a helper on a class works from any instance.
    // THE PROJECTION JOIN. The callee says what it hands back; the call site says
    // what it reads off it. Neither is a dependency alone — following the body
    // records the object, whose reference never changes, while the projection
    // reaches a cell — so the two are joined into the path that actually moves.
    //
    // The test is DETERMINABILITY, not what kind of thing came back: a constraint
    // is legal when every cell it can reach is nameable at compile time. Three
    // ways that holds, and one way it doesn't:
    //
    //   • a static path   `return this.box`         → <receiver>.box.<tail>
    //   • a conditional   `return c ? this.a : b`   → BOTH arms; over-approximating
    //                                                 costs a recomputation, under-
    //                                                 approximating costs correctness
    //   • a parameter     `return x`                → the ARGUMENT this call passed,
    //                                                 which the call site knows
    //   • anything else   `return kids[app.i]`      → the cell's identity depends on
    //                                                 runtime state; no finite set of
    //                                                 paths exists, so it is refused
    const projected = new Set<string>();
    // TWO causes, and they answer differently. An unresolved PARAMETER is always
    // refused: the callee hands back one of its arguments, and if that argument
    // was not a nameable path there is no candidate set at all — the judgment the
    // old projectionGate made, kept. An OPAQUE return is refused only where a cell
    // could be reached, because `issuesOf(rev).length` is opaque and correct.
    let unresolvedParam = false;
    let opaqueReturn = false;
    if (c.kind !== "scriptValue" && c.tail !== null) {
      for (const rp of o.ret.paths) projected.add(`${rebase(rp, receiver)}.${c.tail}`);
      for (const rp of o.ret.viaParam) {
        // `x` or `x.inner` → the argument that was passed, plus the rest of the path
        const head = rp.split(/[.[]/)[0];
        const i = (o.params ?? []).indexOf(head);
        const arg = i >= 0 && args !== null ? args[i] ?? null : null;
        if (arg === null) { unresolvedParam = true; continue; }
        projected.add(`${rebase(arg + rp.slice(head.length), receiver)}.${c.tail}`);
      }
      if (o.ret.opaque) opaqueReturn = true;
    }
    // A body that returns a plain VALUE reaches no cell through the projection —
    // `listOf(k).length` is arithmetic on data the body already computed from its
    // reads, so those reads are the whole dependency and there is nothing to name.
    // Only a return that can carry reactive state can strand a cell.
    const carriesCells = c.kind !== "scriptValue" && mayCarryCells(o.returns);
    const tail = c.kind === "scriptValue" ? null : c.tail;
    // L-24 (RULED must-fix 2026-09-01): a projection whose subject cannot be
    // named at compile time — an opaque return, an unresolvable argument — is
    // no longer REFUSED. The constraint takes the ~dynamic sentinel to the
    // runtime tracking path, where the real read is observed each run:
    // `ap().hue1` (the accessor-farm shape) is legal and LIVE. Statically
    // nameable projections keep the wired path exactly as before.
    const dynamicProjection = tail !== null && (unresolvedParam || (opaqueReturn && carriesCells));
    const withProjection = (r: { reads: Set<string>; errors: DepError[] }): { reads: Set<string>; errors: DepError[] } => {
      if (projected.size === 0 && !dynamicProjection) return r;
      const reads = new Set([...r.reads, ...projected]);
      if (dynamicProjection) reads.add(DYNAMIC);
      return { reads, errors: r.errors };
    };

    const cached = memo.get(key);
    if (cached !== undefined) {
      const r = withProjection(cached);
      return { reads: r.reads, errors: [...cached.errors, ...projectionGate(o, c)] };
    }
    const map = new Map<string, string | null>();
    o.params.forEach((p, i) => map.set(p, args === null ? null : (args[i] ?? null)));
    stack.add(tag);
    const res = close(o, { who: c.name, receiver, map, asValue, lenient: c.kind === "method", nodeParams: o.nodeParams }, stack, ctx);
    stack.delete(tag);
    memo.set(key, res);   // memo holds the UNPROJECTED reads: the tail varies per call site
    const out = withProjection(res);
    return { reads: out.reads, errors: [...res.errors, ...projectionGate(o, c)] };
  };

  const trans = (name: string, receiver: string, ctx: FollowCtx = null): { reads: Set<string>; errors: DepError[] } =>
    follow1({ kind: "method", name, receiver, args: [], projected: false, tail: null }, new Set(), ctx);

  const follow = (c: Call, ctx: FollowCtx = null): { reads: Set<string>; errors: DepError[] } => follow1(c, new Set(), ctx);

  return { trans, follow };
}

export interface ExtractedConstraint {
  tag: string;
  name: string | null;
  attr: string;
  offset: number;
  node: CodeValue | null;
  reads: string[];
  /** What it uses through the methods it calls (BODY_USES IDENTITY / UNREPEATABLE bits). */
  crossed?: number;
  /** True when the body (transitively) reads cells through a local alias or
   *  an iterator closure — reads that are REAL but not nameable as static
   *  paths. Such a constraint must stay on the runtime-tracking path: wiring
   *  its nameable reads alone would silently miss the rest (the staleness
   *  class the DYNAMIC sentinel exists for). */
  dynamic?: boolean;
  errors: { message: string; offset: number }[];
}

/** Extract deps for every constraint in a RESOLVED program. */
export function extractProgram(program: Program, oracle: TypeOracle | null = null): ExtractedConstraint[] {
  ORACLE = oracle;
  USER_METHOD_NAMES = new Set();
  METHODS_OF = new Map();
  METHOD_EL_ID = new Map();
  CLASS_EL = new Map();
  CLASS_BASE = new Map();
  COMPUTED_DEFAULTS = new Map();
  DEFAULT_OWNERS = new Map();
  PARENT_OF = new Map();
  PROGRAM_ROOT = program.root;
  NODE_SLOTS = new Set();
  RECORD_SLOTS = new Set();
  const DECLARED_CLASSES = new Set(program.classes.map((c) => c.name));
  DECLARED_CLASS_NAMES = DECLARED_CLASSES;
  const SCHEMA_NAMES = new Set((program.shapes ?? []).map((s) => s.name));
  ({ fns: SCRIPT_FUNCTIONS, mutable: SCRIPT_MUTABLE, classes: SCRIPT_CLASSES } = scriptFunctions(program.scripts.map((s) => s.src)));
  type Owned = { tag: string; name: string | null; attr: string; src: string; offset: number; node: CodeValue; owner: unknown; classRoot: unknown; decl?: boolean };
  const constraints: Owned[] = [];
  // A State placed in a tree is transparent for its overrides: an override's value is the view's,
  // computed with the view as `this` (instantiate.ts; compile.ts resolves its names the same way),
  // so its constraint's owner is the view. The State's own members (`applied`, what it or its
  // class declares) stay the State's.
  const isStateTag = (tag: string): boolean => {
    for (let t: string | undefined = tag, n = 0; t !== undefined && n < 64; n++) {
      if (t === "State") return true;
      t = CLASS_BASE.get(t) ?? (Object.hasOwn(SCHEMAS, t) ? (SCHEMAS[t].base?.name ?? undefined) : undefined);
    }
    return false;
  };
  const stateOwnNames = (el: Element): Set<string> => {
    const own = new Set<string>(["applied"]);
    for (const d of el.decls as AttrDecl[]) own.add(d.name);
    for (let t: string | undefined = el.tag, n = 0; t !== undefined && n < 64; n++) {
      const body = CLASS_EL.get(t) as Element | undefined;
      if (body) for (const d of body.decls as AttrDecl[]) own.add(d.name);
      t = CLASS_BASE.get(t);
    }
    return own;
  };
  for (const c of program.classes) { CLASS_EL.set(c.name, c.body); CLASS_BASE.set(c.name, c.base); }
  const collect = (el: Element, classRoot: unknown): void => {
    const host = PARENT_OF.get(el) !== undefined && isStateTag(el.tag) ? PARENT_OF.get(el) : undefined;
    const own = host !== undefined ? stateOwnNames(el) : null;
    for (const d of el.decls as AttrDecl[]) {
      const t = (d.type ?? "").replace(/\?$/, "");
      if (t !== "" && (COMPONENT_TAGS.has(t) || DECLARED_CLASSES.has(t))) NODE_SLOTS.add(d.name);
      if (SCHEMA_NAMES.has(t.replace(/(\[\])+$/, ""))) RECORD_SLOTS.add(d.name);
    }
    for (const m of el.methods as Method[]) USER_METHOD_NAMES.add(m.name);
    if ((el.methods as Method[]).length > 0) {
      const mm = new Map<string, MethodEntry>();
      for (const m of el.methods as Method[]) mm.set(m.name, { params: m.params.map((p) => p.name), nodeParams: new Set(m.params.filter((p) => paramMayBeNode(p.type)).map((p) => p.name)), body: m.body ?? "", returns: m.returns, pos: m.bodyPos });
      METHODS_OF.set(el, mm);
      METHOD_EL_ID.set(el, METHOD_EL_ID.size);
    }
    for (const a of el.attrs as Attr[]) {
      const v = asCode(a.value);
      if (v) constraints.push({ tag: el.tag, name: el.name ?? null, attr: a.name, src: v.src, offset: v.pos?.offset ?? 0, node: v,
        owner: own !== null && !own.has(a.name) ? host : el, classRoot });
    }
    for (const d of el.decls as AttrDecl[]) {
      const v = asCode(d.def);
      if (v) {
        constraints.push({ tag: el.tag, name: el.name ?? null, attr: d.name, src: v.src, offset: v.pos?.offset ?? 0, node: v, owner: el, classRoot, decl: true });
        // a `{ }` DECL default is an inline formula, not a cell — register it so reads
        // of it are inlined (a `name = { }` attribute is a standing constraint, so it
        // stays a normal subscribable read-path and is NOT registered here).
        const entry = { src: v.src, owner: el as unknown, classRoot, pos: (v as { pos?: Pos }).pos };
        const prev = COMPUTED_DEFAULTS.get(d.name);
        if (prev) prev.push(entry); else COMPUTED_DEFAULTS.set(d.name, [entry]);
        const owners = DEFAULT_OWNERS.get(d.name);
        if (owners) owners.add(el); else DEFAULT_OWNERS.set(d.name, new Set([el]));
      }
    }
    for (const c of el.children) { PARENT_OF.set(c, el); collect(c, classRoot); }
  };
  collect(program.root, null);
  for (const c of program.classes) collect(c.body, c.body);
  for (const c of program.classes) { CLASS_EL.set(c.name, c.body); CLASS_BASE.set(c.name, c.base); }

  const { follow } = buildMethodSummaries();
  const out: ExtractedConstraint[] = [];
  for (const c of constraints) {
    const sf = parseBody(c.src, true);
    if (!sf) { out.push({ tag: c.tag, name: c.name, attr: c.attr, offset: c.offset, node: c.node, reads: [], errors: [{ message: "unparseable body", offset: c.offset }] }); continue; }
    // Inline a computed default only when the receiver actually OWNS one of that
    // name; a receiver that cannot be resolved here defers to follow1.
    const r = extractBody(sf, collectLocals(sf, []), inlineAt(c.owner, c.classRoot), undefined, (c.node as { pos?: Pos }).pos);
    const reads = new Set<string>(r.reads);
    const errors = [...r.errors];
    for (const call of r.calls) { const sub = follow(call, { owner: c.owner, classRoot: c.classRoot }); for (const rd of sub.reads) reads.add(rd); for (const e of sub.errors) errors.push(e); }
    let crossed = 0;
    for (const rd of [...reads]) if (rd.startsWith(USES_MARK)) { crossed |= Number(rd.slice(USES_MARK.length)); reads.delete(rd); }
    const canon = new Set<string>();
    for (let rd of reads) { rd = rd.replace(/(\.\$root)+/g, ".$root"); if (!/^(this|parent|classroot)(\.\$root)?$/.test(rd)) canon.add(rd); }
    const dynamic = canon.delete(DYNAMIC);
    // SELF-DEPENDENCE — a constraint that reads the slot it defines is a cycle
    // by construction: it invalidates itself on every run (the bare-`...theme`
    // trap in a theme provision → `this.theme`; on the App root the `app.`
    // spelling lands as `this.$root.<attr>`). The dep set makes the cycle
    // statically visible, so it is refused here with the rewrite named
    // (docs/system-design/classes-baseline.md Contract 2). Dotted attrs (state overrides
    // targeting descendants) are skipped — their `this.` frame is the override's
    // owner, not the target slot. (The rare explicit `classroot.<attr>` spelling
    // on a class root's own slot is not caught in v1.)
    // (a provided value that holds an object is no property of the view: `this.theme` in
    // `theme = { this.theme }` reads the member of that name, the theme written in place)
    if (!c.attr.includes(".")) {
      const selfPaths = [`this.${c.attr}`, ...(c.tag === "App" ? [`this.$root.${c.attr}`] : [])];
      // A computed DECL DEFAULT that (transitively) reads its own slot is the
      // runtime's defect to name (attributes.ts EVALING — the guard this shape
      // has always hit), not a compile refusal: the slot read recorded for the
      // GitHub-#20 cell edge would otherwise turn the pinned runtime error
      // into a new compile error. Drop the self path from a decl default's
      // deps instead — exactly the pre-#20 dep set for this one shape.
      if (c.decl === true) {
        for (const rd of [...canon]) {
          if (selfPaths.some((s) => rd === s || rd.startsWith(s + "."))) canon.delete(rd);
        }
      } else if ([...canon].some((rd) => selfPaths.some((s) => rd === s || rd.startsWith(s + ".")))) {
        errors.push({ message: `'${c.attr}' reads itself — a { } cannot depend on the attribute it defines; name the base it derives from instead (e.g. a parent's or the app's '${c.attr}', or a helper such as houseTheme(…))`, offset: 0 });
      }
    }
    out.push({ tag: c.tag, name: c.name, attr: c.attr, offset: c.offset, node: c.node, reads: [...canon], dynamic: dynamic || undefined, crossed: crossed || undefined, errors: errors.map((e) => ({ message: e.message, offset: e.offset })) });
  }
  refuseDeclLoops(constraints, out);
  return out;
}

/** A LOOP among one element's declared defaults — `a: number = { b + 1 }`,
 *  `b: number = { a + 1 }` — is a cycle the dep sets already show: each waits on
 *  the other, and the boot's cycle guard is the first to say so. It is refused
 *  here, at the line, with the loop named. Only the main tree's elements: a
 *  class body's default may be replaced where the class is used, so a loop
 *  there need not stand. (A constraint reading its own slot is the
 *  self-dependence case above.) */
function refuseDeclLoops(
  constraints: readonly { attr: string; owner: unknown; classRoot: unknown; decl?: boolean }[],
  out: ExtractedConstraint[],
): void {
  const groups = new Map<unknown, Map<string, number>>();
  constraints.forEach((c, i) => {
    if (c.decl !== true || c.classRoot !== null || c.attr.includes(".")) return;
    let g = groups.get(c.owner);
    if (g === undefined) groups.set(c.owner, g = new Map());
    g.set(c.attr, i);
  });
  for (const g of groups.values()) {
    if (g.size < 2) continue;
    const next = new Map<string, string[]>();
    for (const [attr, i] of g) {
      const to = new Set<string>();
      for (const rd of out[i].reads) {
        const m = /^this\.(?:\$root\.)?([A-Za-z_$][\w$]*)/.exec(rd);
        if (m !== null && m[1] !== attr && g.has(m[1])) to.add(m[1]);
      }
      next.set(attr, [...to]);
    }
    const state = new Map<string, 1 | 2>();   // 1 on the path, 2 done
    const path: string[] = [];
    const visit = (a: string): void => {
      state.set(a, 1); path.push(a);
      for (const b of next.get(a) ?? []) {
        if (state.get(b) === 1) {
          const loop = [...path.slice(path.indexOf(b)), b];
          const i = g.get(b)!;
          out[i].errors.push({ message: `'${loop[0]}' is part of a loop: ${loop.join(" → ")} — each waits on the next, so none has a value; give one of them a base (a literal, or a read of something outside the loop)`, offset: 0 });
        } else if (state.get(b) === undefined) visit(b);
      }
      path.pop(); state.set(a, 2);
    };
    for (const a of g.keys()) if (state.get(a) === undefined) visit(a);
  }
}

/** Extract deps and ATTACH them to the program AST (`attr.value.deps`), so the
 *  runtime can wire the static-constraint path. Returns residue errors (empty on
 *  the whole corpus). Mutates the program in place.
 *
 *  A RESIDUE constraint (one the extractor cannot fully analyze) is annotated
 *  with EMPTY deps, never the partial `reads` it managed to find: partial deps
 *  would be wired as if complete and silently MISS the unanalyzed read. Empty
 *  deps leave the constraint unwired, so the runtime re-discovers every read
 *  each run — the sound fallback (docs/system-design/constraints.md's "genuinely dynamic
 *  reads"). The returned `errors` name each such constraint for a caller that
 *  wants to surface or (in the design's end state) reject them. */
// ── WHAT A BODY USES (runtime/src/deps.ts BODY_USES): facts about a `{ }` the runtime would otherwise
// read off its compiled text — which a bundler renames — decided here from its syntax:
//   IDENTITY      `this`, `parent` or `classroot` used as a value, not only read through: the body's
//                 answer differs by view, so a list's rows may not share it (engine/plans.ts)
//   UNREPEATABLE  it calls for a random number or the clock: each run is its own answer
//   KEEPS_THIS    `this` handed on, or closed over by a function inside it: it needs its view's own
//                 object, never a stand-in lent while it runs (engine/objects.ts runBody)
//   KEEPS_ROOT    `classroot` handed on
//   PARENT, ROOT  it names `parent` / `classroot` at all
// and what layout asks of a size's formula before it runs (engine/lower.ts, engine/layout.ts):
//   PARENT_WIDTH, PARENT_HEIGHT  it reads its parent's size on that axis: the parent's size from its
//                 children leaves such a child out, or the two would chase each other
//   BRANCHES      it chooses between branches (`?:`, `&&`, `||`, `if`, `switch`): what it reads can
//                 differ from run to run
//   CONTENT_SIZE  it reads a content's size (`contentWidth`, `contentHeight`)
//   OWN_CONTENTS  it reads a child or member its own view holds (compile.ts markContents)
// and, of any body:
//   KEYBOARD      it names Keyboard: it runs as the keyboard's caller (runtime expr.ts askingKeys)
export const BODY_USES = { IDENTITY: 1, UNREPEATABLE: 2, KEEPS_THIS: 4, KEEPS_ROOT: 8, PARENT: 16, ROOT: 32,
  PARENT_WIDTH: 64, PARENT_HEIGHT: 128, BRANCHES: 256, CONTENT_SIZE: 512, OWN_CONTENTS: 1024, KEYBOARD: 2048 } as const;
/** A read path that is the parent's size, by axis. */
const PARENT_SIZE = { width: BODY_USES.PARENT_WIDTH, contentWidth: BODY_USES.PARENT_WIDTH, height: BODY_USES.PARENT_HEIGHT, contentHeight: BODY_USES.PARENT_HEIGHT } as const;
const parentSizeBit = (name: string): number => Object.hasOwn(PARENT_SIZE, name) ? PARENT_SIZE[name as keyof typeof PARENT_SIZE] : 0;
export function bodyUses(src: string, expression = true): number | null {
  const sf = parseBody(src, expression);
  return sf === null ? null : bodyUsesOf(sf);
}
/** What a parsed body uses (BODY_USES bits). */
function bodyUsesOf(sf: ts.Node): number {
  let bits = 0, closure = false, thisSeen = false;
  const readThrough = (n: ts.Node): boolean => {
    let x: ts.Node = n;
    while (x.parent !== undefined && (ts.isParenthesizedExpression(x.parent) || ts.isAsExpression(x.parent) || ts.isNonNullExpression(x.parent) || ts.isTypeAssertionExpression(x.parent))) x = x.parent;
    const p = x.parent;
    return p !== undefined && (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === x;
  };
  /** `parent` or `this.parent`, through parentheses and casts */
  const isParent = (e: ts.Expression): boolean => {
    let x = e;
    while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x) || ts.isTypeAssertionExpression(x)) x = x.expression;
    return ts.isIdentifier(x) ? x.text === "parent" : ts.isPropertyAccessExpression(x) && x.name.text === "parent" && x.expression.kind === ts.SyntaxKind.ThisKeyword;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) closure = true;
    if (ts.isPropertyAccessExpression(n) && isParent(n.expression)) bits |= parentSizeBit(n.name.text);
    if (ts.isIdentifier(n) && (n.text === "contentWidth" || n.text === "contentHeight")) bits |= BODY_USES.CONTENT_SIZE;
    if (ts.isIdentifier(n) && n.text === "Keyboard" && !isNamePosition(n)) bits |= BODY_USES.KEYBOARD;
    if (ts.isConditionalExpression(n) || ts.isIfStatement(n) || ts.isSwitchStatement(n)
      || (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken))) bits |= BODY_USES.BRANCHES;
    if (n.kind === ts.SyntaxKind.ThisKeyword) {
      thisSeen = true;
      if (!readThrough(n)) bits |= BODY_USES.IDENTITY | BODY_USES.KEEPS_THIS;
    } else if (ts.isIdentifier(n) && (n.text === "parent" || n.text === "classroot") && !isNamePosition(n)) {
      bits |= n.text === "parent" ? BODY_USES.PARENT : BODY_USES.ROOT;
      if (!readThrough(n)) bits |= BODY_USES.IDENTITY | (n.text === "classroot" ? BODY_USES.KEEPS_ROOT : 0);
    } else if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const c = n.expression;
      const name = ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) ? c.expression.text + "." + c.name.text : ts.isIdentifier(c) ? c.text : "";
      if (ts.isCallExpression(n) && /^(Math\.random|Date\.now|performance\.now|crypto\.randomUUID|crypto\.getRandomValues)$/.test(name)) bits |= BODY_USES.UNREPEATABLE;
      if (ts.isNewExpression(n) && name === "Date" && (n.arguments === undefined || n.arguments.length === 0)) bits |= BODY_USES.UNREPEATABLE;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (closure && thisSeen) bits |= BODY_USES.KEEPS_THIS;
  return bits;
}
/** THE FACTS THAT CROSS A CALL: a formula that calls a method whose answer is its view's own (it uses
 *  its view as a value) or a fresh draw each time (a random number, the clock) is so too. They ride
 *  the read-paths a body's callees hand back to it, as one marker (rebaseIn passes it on; a receiver
 *  that is not its row's — the app, a script — takes IDENTITY off), and come off them at the end. */
const USES_MARK = "\u0000uses:";
const CROSSING = BODY_USES.IDENTITY | BODY_USES.UNREPEATABLE;

export function annotateProgram(program: Program, oracle: TypeOracle | null = null): { errors: { message: string; offset: number; where: string }[] } {
  const out = extractProgram(program, oracle);
  const errors: { message: string; offset: number; where: string }[] = [];
  program.bodyFacts = true;
  // (each method's own facts too — what the runtime lends a method's body while it runs reads them)
  const methodFacts = (el: Element): void => {
    for (const m of el.methods ?? []) { const u = bodyUses(m.body, false); if (u !== null && u !== 0) (m as { uses?: number }).uses = u; }
    for (const ch of el.children ?? []) methodFacts(ch);
  };
  methodFacts(program.root);
  for (const c of program.classes) methodFacts(c.body);
  for (const c of out) {
    // A DYNAMIC constraint (alias/closure-carried reads) attaches EMPTY deps —
    // the same sound fallback a residue gets: unwired, so the runtime
    // re-discovers every read each run and none goes stale.
    if (c.node) (c.node as { deps?: readonly string[] }).deps = c.errors.length || c.dynamic ? [] : c.reads;
    // (what it uses, decided from its syntax: runtime/src/deps.ts)
    // (only where it uses something: the program says once that its bodies carry these, and a body
    // with none carries nothing — runtime lower.ts reads its absence as none)
    if (c.node) {
      const node = c.node as { src: string; deps?: readonly string[]; uses?: number };
      let u = (bodyUses(node.src) ?? 0) | (c.crossed ?? 0) | (node.uses ?? 0);
      // (the parent's size read through a method it calls: its read-paths say so)
      for (const d of node.deps ?? []) { const m = /^(?:this\.)?parent\.(\w+)$/.exec(d); if (m !== null) u |= parentSizeBit(m[1]); }
      if (u !== 0) node.uses = u;
    }
    // Position the residue at the CONSTRAINT (`c.offset` is program-global — the
    // `{`), not the body-local sub-expression offset `e.offset` carries.
    for (const e of c.errors) errors.push({ message: e.message, offset: c.offset, where: `${c.name ?? c.tag}.${c.attr}` });
  }
  return { errors };
}
