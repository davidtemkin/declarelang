// Compile a `{ }` body — the in-runtime evaluation path. The compiler
// front-end DOES hand bodies to tsc (typecheck.ts), consume their type syntax
// (strip-types.ts removes `as`/`satisfies`/`!`/`<T>` before the source gets
// here), and emit prewired dependencies (dep-extract.ts) — so what this module
// receives is plain-JS text, compiled with `new Function`: zero dependencies,
// and a real syntax check the checker can report at check time with a source
// position. On an unannotated tree (direct instantiate) it remains the whole
// evaluation story, tracking included.
//
// Scope inside a body: the three injected reserved words of language §3 — `this`
// (the node the code is on), `parent` (its view-tree parent), and `classroot`
// (the enclosing class instance, R6). (The `app` noun needs no runtime binding
// — compile.ts rewrites it to `this.$root`.) Bare reads of enclosing-scope
// attributes (`count`, `label`) are COMPILE-TIME scope resolution (compile.ts
// rewrites them to explicit reads through these nouns — never runtime
// `with`-style scoping, per the R4 ruling); a body that skipped the compile step and kept
// a bare name fails loudly here as a ReferenceError on first evaluation.
//
// Runtime-free on purpose (this module may import the lexical layers only):
// check.ts uses it for syntax validation, so it must not drag the runtime in.
//
// R8: a body may contain datapath islands (`:location.city` — language §9's
// value mode). They rewrite to their explicit form `this.$data("…")` before
// compilation — the same discipline as R6's bare-name rewrites, done here
// because `:` is not TypeScript (the compile layer neutralizes islands for
// its own TS parse and ships them through; the runtime is where they become
// calls). `$` is outside the language's identifier grammar, so `$data` can
// never collide with a member.

import { phasesOn, phased } from "./phase-timer.js";   // dependency-free: the measurement timer, dev builds only
import { noteScriptLead } from "./script-map.js";       // dependency-free: where the program's script lines came from
import { rewriteDatapaths } from "./datapath.js";
import { diag } from "./errors.js";
import { keysCaller } from "./keys.js";
import { gradient, shadow, colorStop, stroke } from "./value.js";
import { ColorOps } from "./color.js";
import { sample, motionToken, MOTION_TOKENS } from "./easing.js";
import { ScrollBuilders } from "./scroll-value.js";
import type { Motion } from "./animate.js";
import { blur, brightness, conicGradient, contrast, frost, grayscale, hueRotate, invert, radialGradient, saturate, sepia, colorize } from "./effects.js";

// The platform's builders, in scope inside every `{ }` body, each reached
// through the type it builds (global-names.md): `Stroke(1, 0xB0B0B0)`,
// `Shadow(…)`, `Gradient.linear(…)`, `VisualFilter.blur(3)`, `Easing.steps(4)`.
// The same spellings are the literal grammar's (`stroke = Stroke(1, #B0B0B0)`),
// so a value reads the same in `[ ]` and in `{ }`. They enter through a leading
// hidden argument (never globals).
const Gradient = Object.freeze({ linear: gradient, radial: radialGradient, conic: conicGradient, stop: colorStop });
const VisualFilter = Object.freeze({ frost, blur, brightness, contrast, saturate, grayscale, invert, sepia, hueRotate, colorize });
// a curve given to an operation: a built one, or a token's name
const curveOf = (c: unknown): Motion => (typeof c === "string" ? motionToken(c) : (c as Motion | null)) ?? { k: "poly", fam: "linear", dir: "in" };
const clamp01 = (t: number): number => (t <= 0 || !Number.isFinite(t) ? 0 : t >= 1 ? 1 : t);
const Easing = Object.freeze({
  // every token is also a member: `Easing.quadOut`, `Easing.linear`
  ...Object.fromEntries(MOTION_TOKENS.map((n) => [n, Object.freeze(motionToken(n))])),
  /** The curve's value at `t`, clamped to 0–1. */
  at: (t: number, curve?: unknown): number => sample(curveOf(curve), clamp01(t)),
  /** Item `index` of `count`'s progress as `t` runs 0 → 1: the windows spread so the
   *  last finishes with `t`, each overlapping the next by `overlap` (0–1). */
  stagger: (t: number, index: number, count: number, overlap = 0, curve?: unknown): number => {
    const n = Math.max(1, Math.floor(count)), o = Math.min(Math.max(overlap, 0), 1);
    const w = 1 / ((n - 1) * (1 - o) + 1);
    const start = Math.min(Math.max(index, 0), n - 1) * w * (1 - o);
    return sample(curveOf(curve), clamp01((t - start) / w));
  },
  /** The value at `t` along `[at, value, curve?]` keys (sorted by `at`): before the
   *  first, its value; after the last, its value; between two, the second's curve
   *  carries it (linear when it names none). */
  keyframes: (t: number, keys: readonly (readonly unknown[])[]): number => {
    if (!Array.isArray(keys) || keys.length === 0) return 0;
    const ks = keys.map((k) => [Number(k[0]), Number(k[1]), k[2]] as const).sort((a, b) => a[0] - b[0]);
    if (t <= ks[0][0]) return ks[0][1];
    for (let i = 1; i < ks.length; i++) {
      const [a0, v0] = ks[i - 1], [a1, v1, c] = ks[i];
      if (t <= a1) { const u = a1 > a0 ? (t - a0) / (a1 - a0) : 1; return v0 + (v1 - v0) * sample(curveOf(c), clamp01(u)); }
    }
    return ks[ks.length - 1][1];
  },
  cubicBezier: (x1: number, y1: number, x2: number, y2: number) => Object.freeze({ k: "bezier", x1, y1, x2, y2 }),
  back: (overshoot: number) => Object.freeze({ k: "back", dir: "both", overshoot }),
  steps: (n: number, jump?: "jumpStart" | "jumpEnd") => Object.freeze({ k: "steps", n, jump: jump === "jumpStart" ? "start" : "end" }),
  laszlo: (beginPole: number, endPole: number) => Object.freeze({ k: "laszlo", beginPole, endPole }),
});
// …and the operations on a Color (color.ts): `Color.withAlpha(c, 0.25)`, `Color.mix(…)`
const DECOR = { Stroke: stroke, Shadow: shadow, Gradient, VisualFilter, Easing, Color: ColorOps, Scroll: ScrollBuilders };

// Runtime SERVICES in body scope — `Focus.focus(this)` in a click handler is
// the canonical use. Injected by index.ts at load through this registry (not
// an import: expr.ts sits below focus.ts in the module graph). The scope
// object and prelude are rebuilt on injection, never per body evaluation.
let SCOPE: Record<string, unknown> = { ...DECOR };
let PRELUDE = `const { ${Object.keys(SCOPE).join(", ")} } = $d;`;
let ADDED: Record<string, unknown> = {};
export function setBodyServices(services: Record<string, unknown>): void {
  // (services a runtime added before this ran keep their place)
  SCOPE = { ...DECOR, ...services, ...ADDED };
  PRELUDE = `const { ${Object.keys(SCOPE).join(", ")} } = $d;`;
}
/** More services, beside the ones in scope (a tool's: the Inspector's `Inspect`, provided as its
 *  program boots — bodies compiled from then on have it). */
export function addBodyServices(services: Record<string, unknown>): void {
  ADDED = { ...ADDED, ...services };
  SCOPE = { ...SCOPE, ...services };
  PRELUDE = `const { ${Object.keys(SCOPE).join(", ")} } = $d;`;
}
/** The names every body has in scope from the runtime (the prelude's list) —
 *  what a build that precompiles bodies (declarec) must put in scope too. */
export function bodyScopeNames(): string[] { return Object.keys(SCOPE); }

// ── PRECOMPILED BODIES ──────────────────────────────────────────────────────
// A production build (declarec) ships every `{ }` body, method body and script
// block as a FUNCTION in the bundle instead of text compiled here at startup:
// `new Function` per body cost 12–29 ms of boot on V8 (2026-09-19), and a page
// that forbids eval (a strict Content-Security-Policy) or an engine that cannot
// eval (Hermes' precompiled mode) could not run a Declare program at all. The
// program's text is replaced by a TOKEN naming the function's slot — "\u0000"
// then the index (a script block's token also carries the bindings marker, so
// instantiate still evaluates it alone). Every path that compiles a body runs
// through compileExpr / compileBody / evalScript, so the token is all that
// needs recognizing; a string body (the dev server, live edits, a child program
// loaded at runtime) compiles exactly as before.
//
// The factory takes the runtime's helper scope and the PROGRAM's script scope —
// the two things a string body's prelude unpacks per call — and unpacks each
// once, returning the bodies in slot order. It is called once per script scope
// (one per program), on the first token asked for.
type PreMake = ($d: Record<string, unknown>, $s: Record<string, unknown>) => readonly unknown[];
let PRE_MAKE: PreMake | null = null;
let PRE_SCRIPTS: readonly (($d: Record<string, unknown>) => unknown)[] = [];
const PRE_BUILT = new WeakMap<object, readonly unknown[]>();
export function providePrecompiled(make: PreMake, scripts: readonly (($d: Record<string, unknown>) => unknown)[]): void {
  PRE_MAKE = make;
  PRE_SCRIPTS = scripts;
}

/** A body that names `Keyboard` runs as the keyboard's CALLER: while it runs,
 *  `Keyboard.isDown` knows which node is asking — the program it answers for, and
 *  the view that claims the key (keys.ts). Only these bodies pay for it. */
export function askingKeys<F extends (this: unknown, ...args: never[]) => unknown>(fn: F): F {
  const asking = function (this: unknown, ...args: never[]): unknown {
    const prev = keysCaller(this !== null && typeof this === "object" ? this : null);
    try { return fn.apply(this, args); } finally { keysCaller(prev); }
  } as F;
  // (the wrapper's own parameters are `...args`: usesOf reads the body's from `$inner`)
  Object.defineProperty(asking, "$inner", { value: fn });
  return asking;
}
/** The function a token names, or null when `src` is ordinary text. */
function precompiled(src: string): unknown {
  if (PRE_MAKE === null || src.charCodeAt(0) !== 0) return null;
  let fns = PRE_BUILT.get(SCRIPT_SCOPE);
  if (fns === undefined) {
    fns = PRE_MAKE(SCOPE, SCRIPT_SCOPE);
    PRE_BUILT.set(SCRIPT_SCOPE, fns);
  }
  return fns[parseInt(src.slice(1), 10)] ?? null;
}

// A program's `script { … }` helpers, in body scope as `$s`. Unlike SCOPE —
// which is process-wide, because services are — script bindings belong to ONE
// program: an AppIsland tenant has its own, and must not see its host's. Body
// compilation is eager (bindConstraint compiles at link time, during
// instantiate), so a stack set around the build is enough to bind each body to
// the right program; the stack — rather than a single slot — is what makes the
// nested case correct. The live-edit path recompiles later, so a program also
// keeps its scope and re-enters it there.
let SCRIPT_SCOPE: Record<string, unknown> = {};
const SCRIPT_STACK: Record<string, unknown>[] = [];

/** Run `build` with `scope` as the active script scope. */
/** The script scope bodies compile against now (a lowering that runs later re-enters it). */
export function currentScriptScope(): Record<string, unknown> { return SCRIPT_SCOPE; }
export function withScriptScope<T>(scope: Record<string, unknown>, build: () => T): T {
  SCRIPT_STACK.push(SCRIPT_SCOPE);
  SCRIPT_SCOPE = scope;
  try { return build(); }
  finally { SCRIPT_SCOPE = SCRIPT_STACK.pop() ?? {}; }
}

/** Evaluate one compiled `script { … }` body, returning the bindings it
 *  declares. The compiler appended the `return { … }` that makes this possible
 *  (there is no way to enumerate a function's scope from outside it). A script
 *  shares the bodies' runtime scope (`$d`: the value constructors,
 *  `colorWithAlpha`, `measureText`, the services), as the checker's prelude
 *  says it does; the block runs one function in, so its own declarations
 *  shadow those names rather than collide with them. */
export function evalScript(js: string): Record<string, unknown> {
  const pre = PRE_MAKE !== null && js.charCodeAt(0) === 0 ? PRE_SCRIPTS[parseInt(js.slice(1), 10)] : undefined;
  // named for a profiler: the program's own script code (a bundle of its imports
  // names itself `declare-scripts/bundle`, compile.ts), with how many lines come
  // before the code (script-map.ts)
  const head = `"use strict"; ${PRELUDE} return (function () { `;
  if (pre === undefined) noteScriptLead("declare-scripts", head.split("\n").length - 1);
  const fn = pre ?? (new Function("$d", `${head}${js}\n })();\n//# sourceURL=declare-scripts`) as ($d: Record<string, unknown>) => unknown);
  const out = fn(SCOPE);
  return out !== null && typeof out === "object" ? out as Record<string, unknown> : {};
}

/** The lines that put in scope what `src` names of the builders and services and of the program's helpers —
 *  those only: every one of them, unpacked for each body, is a large part of a program's memory where its
 *  scripts declare many (a theme's drawing data: 150 names in each of a thousand functions). A body that
 *  could name one unseen (`eval`, an escaped name) has them all. */
function preludeFor(src: string, scripts: Record<string, unknown>): string {
  if (/\beval\b|\\u/.test(src)) return `${PRELUDE} ${scriptPrelude(scripts)}`;
  let d = "", h = "";
  for (const n of new Set(src.match(/[A-Za-z_$][A-Za-z0-9_$]*/g))) {
    if (Object.hasOwn(SCOPE, n)) d += (d && ", ") + n;
    if (Object.hasOwn(scripts, n)) h += (h && ", ") + n;
  }
  return (d && `const { ${d} } = $d; `) + (h && `const { ${h} } = $s;`);
}

/** The destructuring line that puts the current program's helpers in scope.
 *  Built per body at COMPILE time from the keys present then — which is why
 *  the scope must be set before the tree is built, not after. */
function scriptPrelude(scope: Record<string, unknown>): string {
  const names = Object.keys(scope).filter((n) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n));
  return names.length > 0 ? `const { ${names.join(", ")} } = $s;` : "";
}

/** The builders' names in body scope (`Stroke`, `Gradient`, …): known to the
 *  compile layer as globals a body may name. */
export const CONSTRUCTOR_NAMES: readonly string[] = Object.keys(DECOR);

/** A compiled body. Called with `this` bound to the owning node and its
 *  parent and classroot as arguments, so all three scope nouns resolve
 *  naturally. */
export type ExprFn = (this: unknown, parent: unknown, classroot: unknown) => unknown;

/** Compile a body's source to a function, or say why it can't be. The
 *  error text is a fragment ("is not a valid expression — …") for callers
 *  to prefix with the slot's name; one wording, used by check() at check
 *  time and bindConstraint() at instantiate time.
 *
 *  Strict mode, and the body is parenthesized into a `return`, so only an
 *  expression parses. (A determined string can still smuggle statements
 *  through balanced parens — expression-*enforcement*, like typechecking,
 *  is the tsc path's job; this is a syntax gate, not a sandbox.) */
// ── the compiled-body memo ─────────────────────────────────────────────────
// Replicated instances re-bind the SAME body text once per row: without a
// memo every fresh row re-runs the datapath rewrite and a `new Function` per
// body — priced in SECONDS when a 10k list's filter mints a hundred rows
// (measured 2026-08-01: 1.1–1.4s per filter pick on the Tracker). Keyed by
// the script scope's IDENTITY (a program's scope object is stable for its
// lifetime; two programs never share one), then the exact source text —
// sound because the compiled function's only compile-time inputs are the
// source and the scope's KEY SET, while the values ride in at call time.
const EXPR_MEMO = new WeakMap<object, Map<string, { fn: ExprFn } | { error: string }>>();
const BODY_MEMO = new WeakMap<object, Map<string, { fn: BodyFn } | { error: string }>>();

/** THE RUNTIME'S OWN PATHS, WALKED — not compiled. Beyond the author's bodies,
 *  the runtime compiles small expressions of its own: the receivers a kernel
 *  rule reads through (`this.$root.dock`), dependency probes (`classroot`,
 *  `this.$provided("theme")`). With the bodies precompiled these were the last
 *  text-to-code calls at boot (9–33 per app, 2026-09-19) — the ones a strict
 *  Content-Security-Policy would still refuse. A root (`this` / `parent` /
 *  `classroot`), then names, then at most one call per step whose arguments
 *  are JSON literals: walked exactly as the expression would evaluate (a call
 *  runs as a method of what it hangs from). Anything else returns null and
 *  compiles as before. */
const PATH_ROOT = /^\s*([A-Za-z_$][\w$]*)/;
const PATH_STEP = /^\.([A-Za-z_$][\w$]*)(\(([^()]*)\))?/;
// words that are never a free name — a literal, or an operator that makes the
// text something other than a path (it compiles as before)
const NOT_A_NAME = new Set(["true", "false", "null", "new", "typeof", "void", "delete", "in", "instanceof", "await", "yield", "function", "class", "super", "import", "let", "const", "var", "if", "else", "return", "throw", "try", "catch", "finally", "switch", "case", "default", "for", "while", "do", "break", "continue", "with", "debugger", "export", "extends", "enum", "static", "arguments", "eval"]);
function pathFn(src: string): ExprFn | null {
  // a lone JSON literal (true / false / null / a number / a quoted string)
  const t = src.trim();
  if (t === "true" || t === "false" || t === "null" || /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(t) || /^"(?:[^"\\]|\\.)*"$/.test(t)) {
    let v: unknown;
    try { v = JSON.parse(t); } catch { return null; }
    return () => v;
  }
  const r = PATH_ROOT.exec(src);
  if (r === null) return null;
  const root = r[1];
  if (NOT_A_NAME.has(root)) return null;
  // any other root name resolves as a compiled body's free name would: the
  // runtime's helpers, then the program's script names (the prelude's two
  // lists, captured now as compileExpr captures the script scope), then the
  // global scope — or the ReferenceError that code would throw
  const scripts = SCRIPT_SCOPE;
  const lookup = root === "this" || root === "parent" || root === "classroot" ? null : (): unknown => {
    if (Object.hasOwn(SCOPE, root)) return SCOPE[root];
    if (Object.hasOwn(scripts, root)) return scripts[root];
    if (root in globalThis) return (globalThis as Record<string, unknown>)[root];
    throw new ReferenceError(`${root} is not defined`);
  };
  const steps: Array<{ name: string; args: unknown[] | null }> = [];
  let rest = src.slice(r[0].length).trimEnd();
  while (rest.length > 0) {
    const m = PATH_STEP.exec(rest);
    if (m === null) return null;
    let args: unknown[] | null = null;
    if (m[2] !== undefined) {
      try { args = JSON.parse("[" + m[3] + "]") as unknown[]; } catch { return null; }
    }
    steps.push({ name: m[1], args });
    rest = rest.slice(m[0].length);
  }
  const f = function (this: unknown, parent: unknown, classroot: unknown): unknown {
    let cur: unknown = lookup !== null ? lookup() : root === "this" ? this : root === "parent" ? parent : classroot;
    for (const st of steps) {
      const v = (cur as Record<string, unknown>)[st.name];
      cur = st.args === null ? v : (v as (...a: unknown[]) => unknown).apply(cur, st.args);
    }
    return cur;
  };
  // (`this` here is only walked from, never kept: a runtime that lends a body a stand-in for its
  // receiver may lend this one — engine/objects.ts runBody)
  (f as { $thisSafe?: boolean }).$thisSafe = true;
  // (a bare `this`, `parent` or `classroot` answers the object itself)
  if (steps.length === 0 && lookup === null) (f as { $identity?: boolean }).$identity = true;
  return f;
}

/** A compiled body's NAME for a stack: `//# sourceURL=` on its function, so a
 *  frame reads `declare/Form.showProblems@library/form.declare:295` instead of
 *  an anonymous `eval (:6:16)` — what a page error names a program by. Bodies
 *  are memoized by their text, so identical text shares the first site's name. */
export function bodyLabel(owner: string, member: string, pos?: { line: number; file?: string } | null): string {
  const at = pos ? `@${pos.file ?? "main"}:${pos.line}` : "";
  return `declare/${owner}.${member}${at}`.replace(/[\s()]/g, "_");
}
const sourceURL = (label?: string): string => (label ? `\n//# sourceURL=${label}` : "");

/** A formula typed while the program runs (the Inspector's), which carries no facts: what it names is
 *  read from its text. */
export function compileTyped(src: string): { fn: ExprFn } | { error: string } {
  const c = compileExpr(src);
  return "fn" in c && /\bKeyboard\b/.test(src) ? { fn: askingKeys(c.fn) } : c;
}
export function compileExpr(src: string, label?: string): { fn: ExprFn } | { error: string } {
  const pre = precompiled(src);
  if (pre !== null) return { fn: pre as ExprFn };
  // The script scope is captured HERE, at compile time — the body is bound to
  // the program being built, not to whatever is current when it later runs.
  // A path body too is memoized: every row of a list binds the same texts.
  const scripts = SCRIPT_SCOPE;
  let memo = EXPR_MEMO.get(scripts);
  if (memo === undefined) EXPR_MEMO.set(scripts, (memo = new Map()));
  const hit = memo.get(src);
  if (hit !== undefined) return hit;
  const out = ((): { fn: ExprFn } | { error: string } => {
    const path = pathFn(src);
    if (path !== null) return { fn: path };
    const r = rewriteDatapaths(src);
    if ("error" in r) return r;
    try {
      // The shape a precompiled body has (declarec precompileBodies): the scope
      // unpacked once by a factory, the body a function of its own parameters
      // only — so `arguments` is the body's, never the scope, in every mode.
      const build = (): Function => new Function("$d", "$s", `"use strict"; ${preludeFor(r.src, scripts)} return function(parent, classroot) { return (${r.src}\n); };${sourceURL(label)}`);
      const factory = (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && phasesOn ? phased("compile bodies", build) : build());
      const fn = factory(SCOPE, scripts) as ExprFn;
      return { fn };
    } catch (e) {
      return { error: `is not a valid expression — ${(e as Error).message}` };
    }
  })();
  memo.set(src, out);
  return out;
}

/** Check-time body-SYNTAX validation, injectable (2026-07-13): bodies are
 *  authored as TypeScript — the compile front-end type-checks them and strips
 *  the type-level syntax before emission (compiler strip-types.ts) — so at
 *  check time the gate must accept TS. The compiler installs a ts-parser
 *  validator here (both hosts carry `typescript`); the runtime-only path
 *  (build() with no compiler) keeps the JS `Function` gate below — its
 *  callers hand it plain-JS bodies by contract. The validator receives the
 *  DATAPATH-REWRITTEN text (islands are neither JS nor TS). */
export type BodySyntaxValidator = (src: string, expression: boolean) => string | null;
let syntaxValidator: BodySyntaxValidator | null = null;
export function setBodySyntaxValidator(v: BodySyntaxValidator): void { syntaxValidator = v; }

/** `#RGB`/`#RRGGBB`/`#RRGGBBAA` → the `0x…` form the { } world uses. Shorthand
 *  (3/4 nibbles) is expanded, so the suggestion is exact. */
function hashToOx(hex: string): string {
  const full = hex.length === 3 || hex.length === 4 ? hex.split("").map((c) => c + c).join("") : hex;
  return "0x" + full.toLowerCase();
}

/** Does a failing attribute body look like statements rather than one expression?
 *  Signals: TS flagged a reserved word (`const`/`let`/…), a statement keyword leads
 *  a segment, or a `;` separates two non-empty parts. Consulted ONLY on an
 *  already-failing body, so a miss just falls through to the raw parser message. */
function looksLikeStatements(src: string, raw: string): boolean {
  if (/reserved word/i.test(raw)) return true;
  if (/(^|[;{])\s*(let|const|var|if|for|while|switch|return|throw)\b/.test(src)) return true;
  const semi = src.indexOf(";");
  return semi >= 0 && src.slice(semi + 1).trim().length > 0;
}

/** Turn the two most common bare-slot mistakes inside { } into a targeted
 *  fragment. Runs ONLY on an already-failing body — it can never relabel a body
 *  that compiles — and keeps the raw fragment's "expression"/"method body" head. */
function refineBodyError(src: string, raw: string, expression: boolean, slot = ""): string {
  const dash = raw.indexOf(" — ");
  const head = dash >= 0 ? raw.slice(0, dash) : raw;
  // `#` + a digit-first hex is TS's "Invalid character"; `#` + a letter-first hex
  // (#f00, #ff0000) lexes as a private identifier — both are the same color mistake.
  const hash = src.match(/#([0-9a-fA-F]{3,8})(?![0-9a-fA-F])/);
  if (hash && /invalid character|private identifier/i.test(raw)) {
    return diag`${head} — inside { } a color is a string or a number: write "${hash[0]}" (or ${hashToOx(hash[1])}), not a bare ${hash[0]}`;
  }
  // A CSS percentage. `width = { 100% }` is the mistake the language map itself
  // highlights, and TS answers it with "Expression expected" — true, and useless.
  // A fraction of the parent is arithmetic here, because a constraint can read
  // the parent directly; there is no percentage unit to reach for.
  const pct = src.match(/(?:^|[^\w.])(\d+(?:\.\d+)?)\s*%(?!\s*[\w(])/);
  if (pct && /expression expected|unexpected|invalid/i.test(raw)) {
    // trimmed, or 33.3 arrives as 0.33299999999999996 and the fix reads worse
    // than the error.
    const frac = Number((Number(pct[1]) / 100).toFixed(6));
    // the attribute's own axis, when the caller names it: a height reads the
    // parent's height
    const dim = /height|^y$/i.test(slot) ? "height" : "width";
    return diag`${head} — there are no percentages: read the parent and scale, so ${pct[1]}% is { parent.${dim} * ${frac} }`;
  }
  // A BARE OBJECT LITERAL (issue #24): `cfg: object = { a: 1, b: 2 }` hands this
  // body ` a: 1, b: 2 `, and TS guesses an arrow-function head ("'=>' expected")
  // or a label. The outer { } is Declare's constraint delimiter, so the object
  // needs its own — and the PROBE is authoritative, never a heuristic: the same
  // body must parse clean once wrapped as an object literal.
  if (expression) {
    const wrapped = `({${src}
})`;
    const clean = syntaxValidator !== null ? syntaxValidator(wrapped, true) === null : !("error" in compileExpr(wrapped));
    if (clean) {
      // the person's own body, corrected, so the fix reads as their line
      const body = src.trim().replace(/\s+/g, " ");
      const shown = body === "" ? "{}" : `{ ${body.length > 48 ? body.slice(0, 44).replace(/,?[^,]*$/, ", …") : body} }`;
      return diag`${head} — a value in braces is a constraint, so an object's own braces would be the constraint's: write = { ${shown} }, the outer pair the constraint and the inner the object (a number, a string or an array can stand bare; an object can't)`;
    }
  }
  // `x as T?` ending a line: TypeScript reads that `?` as the start of a ? : the
  // next line continues, when the next line begins with a name. The probe is
  // authoritative: the same body must parse once each such line ends with `;`.
  if (!expression && /':' expected/.test(raw) && syntaxValidator !== null) {
    const castEnds = /(\bas\s+[A-Za-z_$][\w$.]*(?:<[^<>\n]*>)?(?:\[\])*\?)([ \t]*)(?=\r?\n)/g;
    if (castEnds.test(src)) {
      const r = rewriteDatapaths(src.replace(castEnds, "$1;$2"), true);
      if (!("error" in r) && syntaxValidator(r.src, false) === null) {
        return diag`${head} — 'as T?' at the end of a line reads as the start of a ? : that the next line continues; end that line with ; or put the cast in parentheses: (v as Choice?)`;
      }
    }
  }
  if (expression && looksLikeStatements(src, raw)) {
    return diag`${head} — an attribute value is one expression, not statements; move the logic into a method and call it (e.g. { classroot.compute() })`;
  }
  return raw;
}

/** Check `src` as an expression body — the injected TS validator when the
 *  compiler is present, else the JS gate. Returns the error fragment or null. */
export function validateExpr(src: string, slot = ""): string | null {
  let e: string | null;
  if (syntaxValidator !== null) {
    const r = rewriteDatapaths(src);
    if ("error" in r) return r.error;
    e = syntaxValidator(r.src, true);
  } else {
    const c = compileExpr(src);
    e = "error" in c ? c.error : null;
  }
  return e === null ? null : refineBodyError(src, e, true, slot);
}

/** Check `src` as a statement body — same seam, statement-shaped. */
const VALIDATED = new Map<string, string | null>();
export function validateBody(params: readonly string[], src: string): string | null {
  const key = params.join(",") + "\0" + src;
  const memo = VALIDATED.get(key);
  if (memo !== undefined) return memo;
  const out = validateBodyUncached(params, src);
  if (VALIDATED.size > 20000) VALIDATED.clear();
  VALIDATED.set(key, out);
  return out;
}
function validateBodyUncached(params: readonly string[], src: string): string | null {
  let e: string | null;
  if (syntaxValidator !== null) {
    const r = rewriteDatapaths(src, true);
    if ("error" in r) return r.error;
    e = syntaxValidator(r.src, false);
  } else {
    const c = compileBody(params, src);
    e = "error" in c ? c.error : null;
  }
  return e === null ? null : refineBodyError(src, e, false);
}

/** A compiled method body: `this` = the owning node, `parent` its view-tree
 *  parent, `classroot` its enclosing class instance, then the declared
 *  parameters. */
/** `base` is the `$base` object — what `super` reaches from this body: the
 *  nearest providers of every method name BELOW it in the class chain
 *  (instantiate.ts installs one snapshot per body). The compiler rewrites
 *  `super.name(…)` to `$base.name(…)` (compile.ts, the super rule). */
export type BodyFn = (this: unknown, parent: unknown, classroot: unknown, base: object, ...args: unknown[]) => unknown;

/** Compile a method member's *statement* body (R5) — the same seam as
 *  compileExpr, statement-shaped: no `return (…)` wrapping, so bodies hold
 *  ordinary TS statements and may `return` a value themselves. Parameter
 *  names precede the body in the Function signature, so they are in scope
 *  exactly as language §4 promises ("their names are in scope in the body").
 *  Scope rules and the replacement plan are compileExpr's, unchanged. The
 *  error fragment matches the compileExpr pattern for callers to prefix. */
export function compileBody(params: readonly string[], src: string, label?: string): { fn: BodyFn } | { error: string } {
  const pre = precompiled(src);
  if (pre !== null) return { fn: pre as BodyFn };
  const scripts = SCRIPT_SCOPE;
  let memo = BODY_MEMO.get(scripts);
  if (memo === undefined) BODY_MEMO.set(scripts, (memo = new Map()));
  const key = params.join("\u001f") + "\u0000" + src;   // params shape the signature — part of the identity
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const out = ((): { fn: BodyFn } | { error: string } => {
    const r = rewriteDatapaths(src, true);
    if ("error" in r) return r;
    try {
      // The body runs inside its own block so a statement may shadow a
      // constructor name (`const stop = …`) without a redeclaration error;
      // `var` still hoists to the function and `return` works unchanged.
      // the precompiled shape, as for an expression above
      const factory = new Function("$d", "$s", `"use strict"; ${preludeFor(r.src, scripts)} return function(parent, classroot, $base${params.map((q) => ", " + q).join("")}) { { ${r.src}\n } };${sourceURL(label)}`);
      const fn = factory(SCOPE, scripts) as BodyFn;
      return { fn };
    } catch (e) {
      return { error: diag`is not a valid method body — ${(e as Error).message}` };
    }
  })();
  memo.set(key, out);
  return out;
}
