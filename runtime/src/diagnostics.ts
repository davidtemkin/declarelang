// Diagnostics — the compiler-wide mechanism and template catalog for EVERY
// compile-time error, across every phase (syntax, structure, type, name
// resolution, module/include, and the tsc typecheck). Not a typecheck-only
// facility: it is the single home for how a Declare compile reports a problem.
//
// A `Diagnostic` is a structured error — a stable CODE (DECLARE####), a severity, a
// phase, the message, a source position, and an optional fix hint — rendered by
// the one formatter here. Codes are grouped by phase so a reader (and tooling)
// can classify at a glance:
//
//   DECLARE1xxx  syntax     — the parser (a token/shape the grammar rejects)
//   DECLARE2xxx  structure  — an element misused: unknown/duplicate name, a member
//                         placed where its node-kind forbids, a bad namespace
//   DECLARE3xxx  type       — a literal/value that doesn't fit its slot (coercion),
//                         a percent with no axis, a malformed datapath
//   DECLARE4xxx  name       — bare-name resolution (unresolved; shadowing = warning)
//   DECLARE5xxx  module     — include resolution (collision, missing, stray root)
//   DECLARE6xxx  typecheck  — a tsc diagnostic over a { } body, mapped to Declare
//   DECLARE7xxx  constraint — a { } constraint the dependency extractor cannot
//                         statically analyze (residue) — a hard error that
//                         names the rewrite that makes it analyzable
//
// Interop: the compiler collects `DeclareError[]` internally (throw + aggregate).
// A DeclareError carries the catalog `code`/`hint` as ADDITIVE metadata (errors.ts)
// — its `.message` is unchanged, so message-asserting tests keep passing. The
// catalog factories below build coded DeclareErrors, so a site migrates by swapping
// `new DeclareError(msg, pos)` → `Diag.<kind>(…)` with NO wording change. compile()
// turns each phase's DeclareError[] into Diagnostic[] at the boundary (toDiagnostic),
// assigning a phase code to any error a site has not yet given a specific one —
// so EVERY compile error flows through this mechanism and carries a code today,
// and the migration to specific codes is incremental.

import { DeclareError, describePos, type Pos } from "./errors.js";
import { notIncluded } from "./library-files.js";
import { foreignViewHint, memberHint } from "./teach.js";

/** `hint` is the third tier, below `warning`: the program is correct and the
 *  compiler has a shorter way to say it. A hint never blocks and never counts
 *  against a clean build — it is style, and the author may have a reason. */
export type Severity = "error" | "warning" | "hint";

/** The compile phase a diagnostic belongs to — derivable from its code's
 *  leading digit, so a Diagnostic is self-classifying. */
export type DiagPhase = "syntax" | "structure" | "type" | "name" | "module" | "typecheck" | "constraint";

/** A structured compile-time diagnostic — the public shape compile() reports.
 *
 *  Dual form, one record (the Rust model): the STRUCTURE is the truth, and
 *  `rendered` is its formatted form — computed ONCE by the producer
 *  (definitionally `formatDiagnostic(d)`), riding the record so every consumer
 *  prints the same bytes. A dumb consumer shows `rendered` verbatim; a rich one
 *  reads the fields (squiggle by `pos`, chip by `hint`) — and when the record
 *  grows (related positions, fix-its), dumb consumers inherit the improved
 *  rendering with no code change. No information may exist ONLY in the string. */
export interface Diagnostic {
  code: string; // DECLARE####
  severity: Severity;
  phase: DiagPhase;
  /** What kind of finding it is (categoryOf): an error, or one of the four
   *  kinds a warning or hint can be — the order a report reads them in. */
  category: Category;
  message: string; // without the "(line …, col …)" suffix — pos carries it
  pos?: Pos;
  hint?: string;
  /** The formatted form — deterministic plain text, no color, spec-voiced. */
  rendered: string;
}

// ── Codes ───────────────────────────────────────────────────────────────────
// The phase base (the "un-migrated" fallback) plus the specific codes the
// recurring families own. `DIAGNOSTIC_CATALOG` (bottom) enumerates them all —
// the browsable "set of templates".

/** The diagnostic-code prefix — ONE symbol, because the prefix is slated for a
 *  repo-wide rename: every code is BUILT (and parsed) through this constant,
 *  so the rename is a single-point change here (tests asserting rendered codes
 *  update with it). */
export const CODE_PREFIX = "DECLARE";
/** Build a full code from its 4-digit number: `code4(2001)` → "DECLARE2001". */
const code4 = (n: number): string => `${CODE_PREFIX}${n}`;

const BASE: Record<DiagPhase, string> = {
  syntax: code4(1000),
  structure: code4(2000),
  type: code4(3000),
  name: code4(4000),
  module: code4(5000),
  typecheck: code4(6000),
  constraint: code4(7000),
};

const PHASE_BY_DIGIT: Record<string, DiagPhase> = {
  "1": "syntax",
  "2": "structure",
  "3": "type",
  "4": "name",
  "5": "module",
  "6": "typecheck",
  "7": "constraint",
};

/** The phase a code belongs to (its thousands digit, just past the prefix). */
export function phaseOfCode(code: string): DiagPhase {
  return PHASE_BY_DIGIT[code[CODE_PREFIX.length]] ?? "structure";
}

/** The kinds of finding, in the order a report reads them: what blocks, what
 *  will misbehave as written, who it doesn't work for, which devices it doesn't
 *  work on, and advice. Each warning or hint code is one; an error is an error. */
export type Category = "error" | "bugs" | "accessibility" | "devices" | "lint";
export const CATEGORY_ORDER: readonly Category[] = ["error", "bugs", "accessibility", "devices", "lint"];
const WARNING_CATEGORY: Readonly<Record<string, Exclude<Category, "error">>> = {
  DECLARE1002: "lint", DECLARE2009: "lint", DECLARE4002: "lint", DECLARE4011: "lint", DECLARE4025: "lint",
  DECLARE3005: "devices",
  DECLARE4016: "accessibility", DECLARE4017: "accessibility", DECLARE4018: "accessibility", DECLARE4020: "accessibility",
  DECLARE4021: "accessibility", DECLARE4022: "accessibility", DECLARE4026: "accessibility", DECLARE4027: "accessibility",
  DECLARE4032: "accessibility", DECLARE4035: "accessibility",
};
/** The device a "devices" finding concerns. */
const DEVICE_OF: Readonly<Record<string, "mobile" | "desktop">> = { DECLARE3005: "mobile" };
/** A finding's category. A warning or hint not named above is a bug: the
 *  compiler warns because the program, as written, will misbehave — so a new
 *  code is never quietened until it is placed. */
export function categoryOf(code: string, severity: Severity): Category {
  return severity === "error" ? "error" : WARNING_CATEGORY[code] ?? "bugs";
}
/** Whether the program's flags quiet a finding: lint when `lint` is false, a
 *  device's findings when `devices` names only the other one. Errors and bugs
 *  never; accessibility findings go with the accessibility layer itself. */
export function quietedBy(d: { code: string; category: Category }, flags: { lint: boolean; devices: string }): string | null {
  if (d.category === "lint" && !flags.lint) return "lint = false";
  if (d.category === "devices") {
    const dev = DEVICE_OF[d.code];
    if (dev !== undefined && flags.devices !== "all" && flags.devices !== dev) return `devices = ${flags.devices}`;
  }
  return null;
}

// ── The template catalog ─────────────────────────────────────────────────────
// Each factory returns a coded DeclareError (message identical to the hand-written
// wording it replaces). Recurring families get a parameterized template; the
// long tail of one-off messages gets a per-phase FAMILY wrapper (`syntax` /
// `structure` / `type` / `module`) that attaches the family code to a message
// the call site still composes — a near-mechanical migration that still yields
// a code. `code()` is the escape hatch for a fully custom (code, message).

const err = (code: string, message: string, pos?: Pos, hint?: string): DeclareError =>
  new DeclareError(message, pos, { code, hint });

// ── Calibrated near-miss suggestion (diagnostics.md §4 / the LLM-design doc's
// calibration rule): a model applies a "did you mean" LITERALLY, so a wrong
// suggestion derails it far harder than a human — offer one only at high
// confidence, else state the rule and stop. High confidence = the best
// candidate is UNIQUE at its distance and within a length-scaled budget
// (1 edit; 2 for names ≥ 5 chars). Case-insensitive, so `text` finds `Text`
// (pure-casing misses are distance 0 and always suggested). ──

/** Bounded Damerau-Levenshtein (optimal string alignment) — a TRANSPOSITION
 *  counts as ONE edit (`Txet` → `Text`), since swapped letters are the classic
 *  typo. Early-out above the suggestion budget (2). */
function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
      }
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** Names that EXTEND what was written — `Segment` against `SegmentedItem`.
 *
 *  Edit distance cannot see these: `Segment` → `SegmentedItem` is eight edits, far
 *  outside any sane budget, while `Segment` → `Segmented` is two and wins
 *  confidently. That is the worst shape a suggestion can take, because the close
 *  name is the CONTAINER and the far one is the member — an author who follows it
 *  nests a Segmented inside a Segmented and lands somewhere stranger than they
 *  started. Prefixes are checked first, and all of them are offered rather than
 *  one being picked, because choosing between `Segmented` and `SegmentedItem`
 *  requires knowing what the author meant. */
export function extensionsOf(name: string, candidates: readonly string[]): readonly string[] {
  const lower = name.toLowerCase();
  return candidates.filter((c) => c.toLowerCase() !== lower && c.toLowerCase().startsWith(lower));
}

/** Is this a name a class keeps for itself — `_` (a library's or a program's
 *  private member) or `$` (the runtime's)? */
export function isInternalName(name: string): boolean { return name.startsWith("_") || name.startsWith("$"); }

/** The single high-confidence near-miss among `candidates`, or null (no match
 *  in budget, or an ambiguous tie — ambiguity is below suggestion confidence).
 *  An internal name (`_field`, `$root`) is never offered for a public one: it is
 *  a class's own machinery, not a fix (Ledger run 5 was told "did you mean
 *  '_field'?" for `field`). A name written with the mark may be corrected to
 *  another so marked — a program's own `_draft` for `_darft`. */
export function nearestName(name: string, candidates: readonly string[], budget?: number): string | null {
  const lower = name.toLowerCase();
  const mark = isInternalName(name) ? name[0] : null;
  let best: string | null = null;
  let bestD = budget === undefined ? 3 : budget + 1;
  let tie = false;
  for (const c of candidates) {
    if (isInternalName(c) && c[0] !== mark) continue;
    const d = editDistance(lower, c.toLowerCase());
    if (d < bestD) {
      best = c;
      bestD = d;
      tie = false;
    } else if (d === bestD) tie = true;
  }
  const cap = budget ?? (name.length >= 5 ? 2 : 1);
  return best !== null && !tie && bestD <= cap ? best : null;
}


/** Declare's names that are no class, as a tag would misuse them: what each is. */
const NOT_A_CLASS: Readonly<Record<string, string>> = {
  Focus: "Focus is a service, asked in a { } body (Focus.focus(this)); where focus is, is a state: app.focusedView, a view's containsFocus",
  Keyboard: "Keyboard is a service, asked in a { } body (Keyboard.isDown(\"ShiftLeft\")); a KeyListener [ … ] member hears the keys",
  Clipboard: "Clipboard is a service, asked in a { } body (Clipboard.copy(text))",
  Commands: "Commands is a service, asked in a { } body (Commands.run(name))",
  FilePicker: "FilePicker is a service, asked in a { } body (FilePicker.pick(), FilePicker.save(contents, { name }))",
  Accessibility: "Accessibility is a service, asked in a { } body (Accessibility.announce(text))",
  Stroke: "Stroke is a type, built in a value: stroke = Stroke(1, #DBE1E9)",
  Shadow: "Shadow is a type, built in a value: shadow = Shadow(0, 2, 8, #00000033)",
  Gradient: "Gradient is a type, built in a value: fill = Gradient.linear(#F8F8F8, #D8D8D8)",
  VisualFilter: "VisualFilter is a type, built in a value: visualFilter = VisualFilter.blur(4)",
  Easing: "Easing is a type: easing = quadOut, or a curve built in a value, Easing.steps(4)",
  Color: "Color is a type: a value like #336699, and its operations in a { } body (Color.mix(a, b, 0.5))",
};

export const Diag = {
  // 1xxx syntax — the parser throws one at a time; a single family code, the
  // grammar message carrying the specifics.
  syntax: (message: string, pos?: Pos): DeclareError => err(code4(1001), message, pos),
  // A value body wrapped ENTIRELY in parentheses — the constraint's own { }
  // already delimits the expression, so `{ (expr) }` and `{ ({ … }) }` add a
  // layer that does nothing. A hint naming the paren-free form (`{ expr }`,
  // `{ { … } }`), never an error: a body is TypeScript, which allows them.
  // (the body as the checker holds it carries `@x` as `$x`, the same length: shown as written)
  redundantParens: (inner: string, pos: Pos): DeclareError =>
    err(code4(1002), `redundant parentheses — the { } already delimits the expression, so the outer ( ) do nothing here; { ${inner.replace(/(?<![\w$.])\$(?=[A-Za-z_])/g, "@")} } says the same`, pos),

  // 2xxx structure. `unknownClass` takes the known-class names and
  // appends a calibrated near-miss ("did you mean 'Text'?") — the fix, named
  // (diagnostics.md §4); the rule rides the hint.
  unknownClass: (tag: string, pos: Pos, candidates: readonly string[] = [], file?: string): DeclareError => {
    // a library class the program has not included: say the line that includes it
    if (file !== undefined) return err(code4(2001), notIncluded(tag, file), pos);
    // one of Declare's names that is no class: say what it is, and how it is used
    const kind = Object.hasOwn(NOT_A_CLASS, tag) ? NOT_A_CLASS[tag] : undefined;
    if (kind !== undefined) return err(code4(2001), `'${tag} [ … ]' places nothing — ${kind}`, pos);
    // a view under the name another platform gives it, before any near spelling (`div` is not `Divider`)
    const foreign = foreignViewHint(tag);
    if (foreign !== "") return err(code4(2001), `unknown class '${tag}' — ${foreign}`, pos);
    // A name that other names EXTEND is offered whole — see extensionsOf. This
    // replaces a table of former spellings: the language ships one current
    // surface, so a diagnostic states what IS, never what a name used to be.
    // A ONE-EDIT miss is a typo, and a typo wants the correction, not a menu:
    // `Tex` extends both `Text` and `TextInput`, but it is a single keystroke
    // from `Text` and nobody meant the other. Only past that budget does the
    // extension rule take over, which is where `Segment` lives — two edits from
    // its own container, and not a typo at all.
    const typo = nearestName(tag, candidates, 1);
    const ext = typo === null ? extensionsOf(tag, candidates) : [];
    if (ext.length > 0) {
      const list = ext.length === 1 ? `'${ext[0]}'` : ext.map((e) => `'${e}'`).join(" or ");
      return err(code4(2001), `unknown class '${tag}' — did you mean ${list}?`, pos);
    }
    const near = nearestName(tag, candidates);
    return near === null
      ? err(code4(2001), `unknown class '${tag}'`, pos)
      : err(
          code4(2001),
          `unknown class '${tag}' — did you mean '${near}'?`,
          pos,
          `a tag names a library class or one declared in the program`
        );
  },
  duplicateName: (message: string, pos: Pos): DeclareError => err(code4(2002), message, pos),
  misplaced: (message: string, pos: Pos): DeclareError => err(code4(2003), message, pos),
  namespace: (message: string, pos: Pos): DeclareError => err(code4(2004), message, pos),
  structure: (message: string, pos?: Pos): DeclareError => err(code4(2000), message, pos),

  // 3xxx type / value
  typeMismatch: (message: string, pos: Pos): DeclareError => err(code4(3001), message, pos),
  badPercent: (message: string, pos: Pos): DeclareError => err(code4(3002), message, pos),
  badDatapath: (message: string, pos: Pos): DeclareError => err(code4(3003), message, pos),
  setTwice: (message: string, pos: Pos): DeclareError => err(code4(3004), message, pos),
  // A text field whose written size sits under iOS's 16px focus-zoom line
  // (a WARNING — compile.ts smallFieldWarnings; the composed message names
  // the behavior and the fix, diagnostics.md §4).
  smallField: (message: string, pos: Pos, hint?: string): DeclareError => err(code4(3005), message, pos, hint),
  type: (message: string, pos?: Pos): DeclareError => err(code4(3000), message, pos),

  // 4xxx name resolution
  unresolved: (name: string, scope: string, pos: Pos, sizing = false, hint = ""): DeclareError =>
    hint !== "" ? err(code4(4001), `cannot resolve '${name}' — ${hint}`, pos) :
    err(code4(4001), `cannot resolve '${name}' — not a member of ${scope}, a parameter, or one of the globals a body may use (Math, JSON, Date, URL, console, …)` +
      // In a size slot the missing name is often a child the USE SITE supplied,
      // which the class cannot name because it does not own it. It can measure
      // it: that is what the content intrinsics are for, and nothing else in the
      // message points at them.
      (sizing ? `. To size to children the use site handed this class, read 'contentWidth' / 'contentHeight'` : ``), pos),
  shadowing: (message: string, pos: Pos): DeclareError => err(code4(4002), message, pos),
  // A body assigns a `let`/`var` a script { } block declared. Each body gets
  // its own const copy of every script binding, so the write throws at runtime
  // and no reader could ever have seen it — state that changes lives on a node.
  // A body names a host global (document, window, process, …). Refused by name,
  // with the Declare way beside it (teach.ts HOST_GLOBAL_HINTS).
  hostGlobal: (name: string, hint: string, pos: Pos): DeclareError =>
    err(code4(4004), `'${name}' is the host's, and a program can't use it. ${hint.charAt(0).toUpperCase()}${hint.slice(1)}`, pos),
  // A bare enum token inside a { } body (`{ active ? semibold : regular }`):
  // the slot's own word, which is a string inside an expression.
  enumTokenInExpr: (token: string, slot: string, pos: Pos, quoted = false): DeclareError =>
    quoted
      // an AUTHORED literal union: the member is quoted EVERYWHERE — there is
      // no bare slot form to point at (DT's spelling ruling, 2026-09-05)
      ? err(code4(4005), `'${token}' is one of ${slot}'s values — a literal union's member is written in quotes, as a bare value as in { }: "${token}"`, pos)
      : err(code4(4005), `'${token}' is one of ${slot}'s values — bare only as the whole value (${slot} = ${token}); inside { } write it as a string: "${token}"`, pos),
  // A WARNING: a per-frame onTick that never reads its dt is not integrating —
  // it is polling, the one imperative habit the language exists to retire
  // (declare.md §1, "nothing waits").
  timePolls: (param: string, pos: Pos): DeclareError =>
    err(code4(4006), `this onTick never reads '${param}' — a per-frame Time that does not integrate is polling. Nothing waits in Declare: what is this handler waiting for? A fetch landing is 'data.loaded' (constrain on it, or onLoad); a view existing or settling is onInit / onReady / afterSettle / onArrive; a value changing is a constraint on it, and a value CROSSING into a state you must act on once is trackChanges + onChange; a value that is a function of the current time derives from the Time's facts (now, second, minute, …); one that should advance over time is an Animator, one that should reach a target a Spring; something to do when the minute turns is onTick on tick = minute. Keep the per-frame onTick only if the next value is computed from the last, each frame`, pos),
  // A WARNING: a { } that reads the host's clock has no cell behind the read —
  // it evaluates once and never again (the stopped clock, open-items L-25).
  ambientRead: (what: string, pos: Pos): DeclareError =>
    err(code4(4007), `this { } reads ${what} — the ambient world, not the tree: a constraint re-runs when something it READ changes, and nothing here can change, so this evaluates once and never again. The current time is a Time member's facts (time.now, time.minute, …), which a { } derives from like any attribute; Date.now() belongs in a handler`, pos),

  /** A `shows` name that no initial `location` can ever equal — the screen is
   *  born hidden and nothing says so (field report 2026-09-04: `location = ""`
   *  with `shows = "home"` rendered display:none, silently, forever). */
  showsUnreachable: (name: string, initial: string, names: readonly string[], pos: Pos): DeclareError =>
    err(code4(4008), `shows = ${JSON.stringify(name)}, but this program's starting address is ${initial === "" ? "empty" : JSON.stringify(initial)} — a 'shows' name IS the visibility gate (it lowers to app.destinationOf(app.location.address) == the name), so nothing here is visible on a cold load. Start the App at one of ${names.map((n) => JSON.stringify(n)).join(" | ")} ('location: Location [ address = ${JSON.stringify(names[0] ?? "")} ]'), or give this view its own 'visible'`, pos),
  // A WARNING: a program overrides a runtime method the reference documents
  // no contract for. A method is a method, so the override stands — but the
  // runtime calls this one on its own schedule, with its own arguments.
  // A datapath { } that is a literal: a cursor is a place IN declared data, and
  // a literal array or object is a fresh value no Dataset holds — the boot
  // refuses it ("belongs to no Dataset") every time.
  literalDatapath: (pos: Pos): DeclareError =>
    err(code4(3006), `a datapath is a place in declared data, and this value is in none: no Dataset holds a list or record the program makes for itself, so there is nowhere to write back to. Declare the records as data and point there: 'items: Dataset { { "rows": [ … ] } }' for fixed records, or 'items: Dataset [ contents = { … } ]' for records you compute, then 'datapath = { app.items.value }' and replicate with ':rows[]'`, pos),
  // A declared name that JavaScript's standard library already holds as a
  // value (Map, Date, Error, …): a { } body's bare name is that built-in when
  // it runs, and the bodies typecheck against the library too — so a use of
  // the program's reaches the wrong thing. (A name the library holds only as a
  // type — Pick, Record — is free: the program's shadows it.)
  shadowsTsGlobal: (kind: string, name: string, lib: string, rename: string, pos: Pos): DeclareError =>
    err(code4(4015), `${kind} ${name} takes a name TypeScript's standard library already declares (${lib}) — in a { } body '${name}' is that built-in, so a use of yours there reaches the wrong thing. Rename yours, as '${rename}'`, pos),
  // The same, for a name Declare's own types already hold — a value type
  // (Backdrop, Color, Filter, Stroke, …), a word list (Process, Tick, …) or a
  // preset theme (Cupertino, …): the bodies typecheck with Declare's type under
  // that name, so `this` inside a class of that name is the value type — the
  // errors would say "'root' is not a member of Backdrop" at every use, or
  // nothing at all where TypeScript merges the two.
  shadowsDeclareType: (kind: string, name: string, rename: string, pos: Pos, what = "one of Declare's own types"): DeclareError =>
    err(code4(4015), `${kind} ${name} takes the name of ${what} (npx declare-help ${name} says what it is) — the { } bodies know it under the name, so inside yours '${name}' would mean Declare's, not your ${kind}. Rename yours, as '${rename}'`, pos),
  // A Spring owns its slot for as long as it lives — it never finishes — so a
  // slot its view also binds ({ }, :path or a percent) has two owners, and the
  // boot refuses it. (An Animator may drive a bound slot: it takes the slot for
  // its run and the constraint takes it back — the LZX slide.) Always wrong for
  // a Spring, so an error, and the message gives the form that works.
  springsBoundSlot: (owner: string, slot: string, spring: string, pos: Pos): DeclareError =>
    err(code4(2005), `${owner}.${slot} is bound by a constraint, so this ${spring} cannot drive it — a spring owns the attribute it drives for as long as it lives, and a bound attribute belongs to its constraint. Put the target in the spring and leave ${slot} unbound: ${spring} [ attribute = ${slot}, to = { … } ]`, pos),
  // Two Springs on one slot: each owns it for as long as it lives, so they pull
  // against each other and the motion never settles. One spring, one target.
  springsSameSlot: (owner: string, slot: string, spring: string, pos: Pos): DeclareError =>
    err(code4(2005), `${owner}.${slot} is already driven by a ${spring} — a spring owns the attribute it drives for as long as it lives, so two springs on one attribute pull against each other and never settle. Drive it with one: ${spring} [ attribute = ${slot}, to = { … } ], its target saying every case`, pos),
  // A HINT: a constraint that centers a box by hand. `x = center` is the
  // position literal for exactly this, and it re-resolves when either width
  // changes. Style, not a defect — the author may want the arithmetic — so it
  // rides the third severity tier and never blocks.
  centersByHand: (axis: "x" | "y", pos: Pos): DeclareError =>
    err(code4(4011), `this is ${axis} = center — the position literal centers the box inside its parent, and re-resolves when either ${axis === "x" ? "width" : "height"} changes`, pos),
  // A HINT: adjusted() fixes a token one of the theme's modes changes: it stays as written in that mode.
  adjustedUnderMode: (token: string, mode: string, pos: Pos): DeclareError =>
    err(code4(4050), `adjusted() fixes '${token}', which the theme changes in its '${mode}' mode: here it stays as written, in that mode too, beside what does change. If it should follow, work it out from the theme's own value (@theme.${token})`, pos),
  // A WARNING: a theme class of the program's own sets a token plainly that a mode it inherits
  // (a State applied on a condition) also sets, and no State of its own sets it: while that mode
  // applies, the inherited value shows, not the class's (style.md V.2, the same rule as 4046).
  // A HINT: a theme class of the program's own declares a setting that means what a role already
  // means — by its name (`danger` beside colorError) or by holding the same color the class gives a
  // role (`chrome` = colorSurface's value). The library's controls and the modes read the role, so the
  // two drift apart (guide 11, Settings of your own).
  duplicatesRole: (cls: string, own: string, role: string, by: "name" | "value", pos: Pos): DeclareError =>
    err(code4(4053), `${cls}'s '${own}' ${by === "name" ? `is another name for the theme's '${role}'` : `holds the same color as its '${role}'`} — if it means the same, set ${role} and read @theme.${role}, so the library's controls and every mode use it too; keep '${own}' only for a value the theme has no setting for`, pos),
  // A HINT: a view writes a color that the program's own theme class gives a role, so the view keeps
  // that color when the theme changes (another mode, another preset).
  literalIsRole: (literal: string, cls: string, role: string, pos: Pos): DeclareError =>
    err(code4(4052), `${literal} is ${cls}'s ${role} — read @theme.${role} instead, so this view follows the theme in every mode`, pos),
  // A WARNING: a class sets its own `datapath` and lists its children over it; a `datapath` written where
  // the class is used replaces that one, and the list then reads another record — nothing, where the
  // record has no such field — with no error to say so.
  datapathReplacesOwnList: (cls: string, from: string, list: string, field: string, pos: Pos): DeclareError =>
    err(code4(4054), `the datapath written here replaces the one ${from === cls ? `${cls} sets itself` : `${cls} has from ${from}`}, which its list ':${list}[]' reads — the list now looks for '${field}' in this record, and shows nothing if there is none. To let ${cls} take a record and keep its own list, put the list in a view inside ${from} and set ${from}'s datapath on that view`, pos),
  // A WARNING: press() on a view that is no Control. A Control's press() is run by a click, Enter
  // and Space; a plain view has no such method, so one declared there is never run.
  pressOffControl: (owner: string, pos: Pos): DeclareError =>
    err(code4(4055), `press() on ${owner} is never called: it is a Control's, and ${owner} is not one — use 'onClick() { … }', or make this a Control, which the keyboard presses too`, pos),
  // A WARNING: a plain string that holds a name of the program's in braces, as a template would.
  bracesInString: (slot: string, written: string, template: string, pos: Pos): DeclareError =>
    err(code4(4056), `this shows ${written} as written: a string in quotes fills nothing in — write ${slot} = { \`${template}\` }`, pos),
  inheritedModeOverrides: (cls: string, token: string, mode: string, from: string, pos: Pos): DeclareError =>
    err(code4(4051), `${cls} sets '${token}', which ${from}'s '${mode}' mode also sets — while that mode applies, its '${token}' shows, not ${cls}'s. To set it in that mode too, give ${cls} a State of its own for that mode that sets it`, pos),
  // A WARNING: an Animator (or AnimatorGroup) the program never starts.
  // `started` is the request and start() is the verb; with neither, the element
  // declares a motion that never runs. A Spring is excluded — it follows a
  // reactive `to` and is never start()-triggered.
  animatorNeverStarts: (tag: string, name: string | null, pos: Pos): DeclareError =>
    err(code4(4012), `nothing starts this ${tag} — 'started' is never set on it${name === null ? `, and an anonymous member has no name to call start() on` : `, and no body calls ${name}.start()`}, so it declares a motion that never runs. 'started' is the request: started = true runs it once the tree stands, and started = { … } binds it to the fact that should drive it; a handler runs it moment to moment with ${name === null ? `a name and name.start()` : `${name}.start()`}. A Spring needs neither — it follows its 'to'`, pos),
  // A WARNING: a press() override on a Button. Every other control routes the
  // pointer through press(); Button inverts that, so an override here is the
  // keyboard's path only and the click lands in the untouched onClick.
  buttonPressOverride: (owner: string, pos: Pos): DeclareError =>
    err(code4(4013), `press() on ${owner} replaces Button's activation path — every other control routes the pointer through press(), and Button inverts that: its own press() delivers to onClick, which is the use site's action slot. An override here answers Space and Enter, and a click still runs the untouched onClick — so the action never fires from the pointer. Put the action in onClick()`, pos),
  // A WARNING: a method named like a handler that answers no event of its
  // class. The prefix is a convention, so the method works; a misspelt
  // handler (onPointerdown) never fires, which is what this catches. A name
  // the hint table knows is answered from it before any near spelling: the
  // table knows what the author meant, and a letter-string two edits away
  // (onInput → onInit) names an unrelated event.
  unknownHandler: (owner: string, name: string, known: readonly string[], pos: Pos, near = known.find((h) => h.toLowerCase() === name.toLowerCase() || editDistance(h, name) <= 2) ?? null): DeclareError =>
    err(code4(4019), memberHint(name) !== ""
      ? `${owner} has no '${name}' event, so '${name}' never runs as one — ${memberHint(name)}`
      : near !== null
        ? `${owner} has no '${name}' event — '${near}' is the handler, so '${name}' never fires; as written it is an ordinary method`
        : `${owner} has no '${name}' event, so '${name}' is an ordinary method; a method that answers no event reads best without the 'on' prefix`, pos),
  // Accessibility (docs/system-design/accessibility.md §3.7). A role is a
  // contract: the class that declares it must set what the role reads and have
  // the methods its actions call — an error, since a slider with no value is a
  // broken class. A role is a word, fixed for the view's life, never a formula.
  // The rest are warnings: what a person using a screen reader would miss.
  accessibilityContract: (message: string, pos: Pos): DeclareError =>
    err(code4(2006), message, pos),
  // `buildWhenShown` (View): a view whose contents are built the first time it is shown. Whether it
  // waits is read when it is made, so it is a word, not a formula; and nothing outside it may name
  // what it holds, which does not exist until then.
  buildWhenShownComputed: (pos: Pos): DeclareError =>
    err(code4(2010), `buildWhenShown is true or false, fixed for the view's life — write it as one (buildWhenShown = true), not as a { } value`, pos),
  readsIntoWaiting: (path: string, view: string, pos: Pos): DeclareError =>
    err(code4(2011), `'${path}' reaches inside '${view}', which is built the first time it is shown (buildWhenShown) — what it holds does not exist before then, so nothing outside it may name it. Keep what others read outside it (on the App, in a dataset) and let the inside read that; or drop buildWhenShown`, pos),
  accessibilityRoleComputed: (pos: Pos): DeclareError =>
    err(code4(2007), `accessibilityRole is a word, fixed for the view's life — write it as one (accessibilityRole = button), not as a { } value. A view whose role would change is two views, or two classes picked by classFor`, pos),
  // `declareVersion [ "…" ]` (migration.md §2.1): a program written for a release
  // newer than this compiler can't be read by it; one written for an older release
  // compiles, and is told where the list of what changed since lives.
  versionNewer: (wrote: string, have: string, pos: Pos): DeclareError =>
    err(code4(2008), `this program says it was written for Declare ${wrote}, and this is ${have} — use Declare ${wrote} or later`, pos),
  versionOlder: (wrote: string, have: string, file: string, pos: Pos): DeclareError =>
    err(code4(2009), `written for Declare ${wrote}; this is ${have} — npx declare-changes ${file} lists what changed since, and where it applies`, pos),
  // `labelled`: the class shows a `label` of its own, which is the first fix
  accessibilityNoName: (owner: string, role: string, pos: Pos, labelled = false): DeclareError =>
    err(code4(4017), `${owner} is ${/^[aeiou]/i.test(role) ? "an" : "a"} ${role} with no name: it sets no accessibilityLabel${["slider", "progress", "meter", "textField", "dialog", "alertDialog", "region"].includes(role) ? "" : ` and holds no text, tip or named mark to take one from${labelled ? " (its label is empty)" : ""}`}, so a screen reader announces only "${role}". ${labelled
      ? `Give it a label ("Mute"), or, where the words that name it are shown apart from it (a Text beside it in a row), set accessibilityLabel to them (accessibilityLabel = :title)`
      : `Set accessibilityLabel to what it is called ("Volume", "Close")`}`, pos),
  accessibilityControlInControl: (inner: string, innerRole: string, outer: string, outerRole: string, pos: Pos): DeclareError =>
    err(code4(4020), `${inner} (${/^[aeiou]/i.test(innerRole) ? "an" : "a"} ${innerRole}) is inside ${outer} (${/^[aeiou]/i.test(outerRole) ? "an" : "a"} ${outerRole}): the inner is read as part of the outer's name, and a screen reader that takes the outer as one element (VoiceOver does) never reaches it. Make them siblings in a plain View, or, if only ${inner} is meant to be pressed, make ${outer} a plain View`, pos),
  // A WARNING: a view written inside a Button, which lays out its own icon and
  // label and places nothing else — the child lands at its top-left.
  viewInsideButton: (owner: string, child: string, pos: Pos): DeclareError =>
    err(code4(4043), `${child} is inside ${owner}, a Button, which lays out its own icon and label and nothing else — ${child} is placed at its top-left, over them. An icon is the Button's iconLeft or iconRight (iconLeft = "PlusIcon"); for other content, make your own control: class … extends Control [ … ]`, pos),
  accessibilityCollapsedRead: (owner: string, axis: string, pos: Pos): DeclareError =>
    err(code4(4021), `${owner} hides what it holds by clipping it to a ${axis} of 0, but a screen reader still reads it and Tab still reaches it: absence is visible, not geometry. Add visible = { this.${axis} > 0 }, or the condition that collapses it`, pos),
  accessibilityUnreportedChoice: (owner: string, flag: string, pos: Pos): DeclareError =>
    err(code4(4022), `${owner} shows whether it is the one chosen ('${flag}'), but tells a screen reader nothing — a row of them reads as plain buttons, none of them picked. Keep it as you draw it and set accessibilityPressed = { ${flag} }: a pressed control is the one that is in. Where it is one of several, the row can instead be ChoiceItems (each with a \`choice\`), the direct children of a ChoiceControl, which says the choice as one of N and adds nothing to how they look`, pos),
  // A WARNING: toggles used as one of several — sibling controls of one class,
  // each "on" when the same value equals its own literal (Cadence run 17's
  // sport, day and range choices). Each reports pressed, so 4022 is quiet, but
  // a screen reader hears separate toggles, not one choice among them.
  accessibilityTogglesAsOneOf: (count: number, cls: string, flag: string, subject: string, pos: Pos): DeclareError =>
    err(code4(4026), `these ${count} ${cls}s are one choice among several — each is '${flag}' when ${subject} equals its own value — but a screen reader hears ${count} separate toggles, not one choice of ${count}, and the arrows do not move between them. Keep the ${cls}s as you draw them, and make them ChoiceItems (each with a \`choice\`), the direct children of a ChoiceControl: the control holds the choice, says it as one of ${count}, and moves the arrows between them, and adds nothing to how they look`, pos),
  // A WARNING: a control hidden from a screen reader. aria-hidden hides what a
  // view says, not where the keyboard goes: Tab still lands on it, and there it
  // says nothing.
  accessibilityHiddenControl: (owner: string, control: string, role: string, pos: Pos): DeclareError =>
    err(code4(4027), `${owner} is hidden from a screen reader (accessibilityHidden), but ${control === owner ? "it is" : `it holds ${control}, which is`} a ${role} — Tab still reaches it, and there it says nothing. accessibilityHidden is for what is seen and already said by the words around it (an icon beside a word that says the same thing). To take a control away, hide it (visible = false) or disable it`, pos),
  // A State's override value runs on the VIEW (its `this`), so the State's own
  // members are not in reach there: a bare one would resolve outward, to
  // whatever else carries that name.
  stateMemberInOverride: (name: string, slot: string, state: string, pos: Pos): DeclareError =>
    err(code4(4028), `'${name}' is ${state}'s own, but '${slot} = { … }' is an override: it is the enclosing view's value, computed on the view, where ${state}'s members are not in reach. Read what the view has, or give the view the attribute and constrain it there`, pos),
  // A method written in a State lands on the State, not on the view — a State
  // overrides attributes and adds children, and has no way to change a method.
  methodInState: (name: string, state: string, pos: Pos): DeclareError =>
    err(code4(4029), `${state} has no '${name}' — a method written in a State is the State's own, never the view's: a State overrides the view's attributes and adds children while it applies, but cannot change what a method does. Let the method read a condition instead (the same one 'applied' reads)`, pos),
  rowIndexUnreplicated: (owner: string, pos: Pos): DeclareError =>
    err(code4(4023), `${owner} reads rowIndex, but ${owner} is not replicated — that is its own rowIndex, never the row's, because a built-in never resolves outward. The index of the row it sits in is that view's: parent.rowIndex (one level up), or classroot.rowIndex inside a class whose instances are the rows`, pos),
  writeToComputedDataset: (name: string, verb: string, pos: Pos): DeclareError =>
    err(code4(4024), `${name} computes its value with contents, so it refuses writes — ${name}.${verb}(…) will be refused when it runs, and what it meant to keep is lost. A dataset that is written holds its records as data: ${name}: Dataset { { … } } (its first value), and a list derived from it is a second dataset with contents`, pos),
  // A WARNING: a constraint body whose decisions nest three `? :` deep, or one
  // `&&`/`||` condition with four or more parts. It works; it is hard to read,
  // to change and to inspect, because the facts it decides on have no names.
  // Two levels (`pressed ? a : hovered ? b : c`) and three-part conditions stay
  // quiet: the guide teaches both, and both read at a glance.
  tangledConstraint: (attr: string, depth: number, parts: number, pos: Pos): DeclareError =>
    err(code4(4025), `${attr} decides ${depth >= 3 ? "through " + depth + " nested ? : choices" : "on one condition of " + parts + " parts"} — give the facts it decides on names of their own (an attribute with a { } default: open: boolean = { … }), and the constraint reads them; a choice keyed by a value (an id, a kind, a mode) is a lookup in data or a theme list, and a look a view takes in some state is a State. A named value costs nothing: it is worked out once and kept`, pos),
  // A range bounds a size a layout gives; beside a size the view states itself
  // it bounds nothing, and the cap the author meant is ordinary arithmetic.
  rangeWithoutEffect: (owner: string, range: string, size: string, pos: Pos, bound: string | null = null): DeclareError =>
    err(code4(4030), `${owner}.${range} has no effect here — a range bounds the ${size} ${owner === "App" ? "the host gives an app" : "a layout gives a view (a share, a shrink, a stretch)"}, and ${owner} states its own ${size}. To cap a stated ${size}, write it: ${size} = { Math.${range.startsWith("max") ? "min" : "max"}(${bound ?? (range.startsWith("max") ? 900 : 200)}, parent.${size}) }`, pos),
  // A WARNING: an onKeyDown on a Control that never hands on to the control's
  // own. A handler replaces the base's, so the keys it does not take stop working.
  // A WARNING: a browser script that looks up elements in the page. The page is
  // what the runtime drew, not the program's: it differs by renderer and does not
  // exist on the Mac, and what a script reaches into it for is a Declare word.
  scriptSearchesPage: (lookup: string, pos: Pos): DeclareError =>
    err(code4(4033), `this script looks up elements in the page (${lookup}) — the views a program draws belong to the runtime: they differ between renderers and are not there on the Mac or under render=gpu, so a lookup finds nothing, or the wrong thing, as the program changes. What a script reaches into the page for — focus, a field's value or autofill, scrolling, a size, a form — is a Declare attribute or class: ask npx declare-help <what you need> first. A script that hosts something of its own takes the element it is given (DOMIsland), never one it looks up`, pos),
  // A WARNING: a label on a view that has no role. A name belongs to a role —
  // ARIA forbids naming a plain group of nothing — so the label reaches no
  // screen reader and no locator, and nothing said so.
  accessibilityLabelUnread: (owner: string, pos: Pos): DeclareError =>
    err(code4(4035), `${owner} has an accessibilityLabel but no role, so nothing reads it — a screen reader, the browser and a locator see a plain group with no name. Give it the role it is: accessibilityRole = image (a picture of something), group (a set of things), region (a part of the page), …; or, if it is decoration, accessibilityHidden = true and no label`, pos),
  // A WARNING: a radio whose parent is no RadioGroup — no group to be one of.
  accessibilityRadioAlone: (owner: string, pos: Pos): DeclareError =>
    err(code4(4032), `${owner} is a radio outside a RadioGroup — a screen reader hears no "one of N", and the arrows do not move between the choices. Make the radios the direct children of a RadioGroup; or, drawn as your own, make them ChoiceItems, the direct children of a ChoiceControl`, pos),
  choiceItemAlone: (owner: string, pos: Pos): DeclareError =>
    err(code4(4036), `${owner} is a ChoiceItem outside a ChoiceControl — it has no control to read what is chosen from, or to deliver its choice to. Make the items the direct children of a ChoiceControl`, pos),
  // WARNINGS about paths. A path is relative to the app's folder wherever it is
  // written, so one written in a file other apps include names a different file
  // in each of them.
  plainPathInSharedFile: (path: string, attr: string, file: string, pos: Pos): DeclareError =>
    err(code4(4046), `${JSON.stringify(path)} is relative to the folder of whichever app includes ${file} — a path means the app's folder wherever it is written. For a file that belongs with this source file, name it from this file's folder: ${attr} = ResourcePath("…", true); if the app's own file is meant, take the path as an attribute and let the app set it`, pos),
  // The compiler knows the folder a ResourcePath(…, true) call names, so it can see whether the file is there.
  pathNotFound: (written: string, where: string, folder: boolean, pos: Pos): DeclareError =>
    err(code4(4048), `ResourcePath(${JSON.stringify(written)}${folder ? " + …" : ""}, true) names no ${folder ? "folder" : "file"} — it is relative to the folder of the source file it is written in, so this is ${where}, and nothing is there`, pos),
  // A bare value is a literal: the call's arguments are, too.
  pathCallNotLiteral: (pos: Pos): DeclareError =>
    err(code4(2000), `as a bare value, ResourcePath takes a quoted path and, to name a file beside this source file, true: ResourcePath("icons/save.png", true). A computed path is a { } value: { ResourcePath("icons/" + name + ".png", true) }`, pos),
  bindingCommandMissing: (owner: string, key: string, command: string, pos: Pos): DeclareError =>
    err(code4(4037), `keyBindings on ${owner} binds ${key} to "${command}", which is no method of ${owner} — the key would do nothing. Declare ${command}() on it, or fix the name`, pos),
  bindingKeyUnmatchable: (owner: string, key: string, hint: string, pos: Pos): DeclareError =>
    err(code4(4038), `keyBindings on ${owner}: "${key}" is a key no press can match — ${hint}`, pos),
  bindingClipboardKey: (owner: string, key: string, command: string, pos: Pos): DeclareError =>
    err(code4(4039), `keyBindings on ${owner} binds ${key} to "${command}" — taking the clipboard's key stops the platform's copy event, so a text field and a page selection no longer copy. Answer the clipboard in onClipboardCopy, onClipboardCut or onClipboardPaste, and leave ${key} to them`, pos),
  bindingStandardKey: (owner: string, key: string, pos: Pos): DeclareError =>
    err(code4(4040), `keyBindings on ${owner} binds ${key}, a key of the standard table, without everywhere: true — inside an open sheet or dialog the App's binding stands down and ${key} goes back to the standard table, so it acts one way outside and another inside. Add everywhere: true, or bind it on a view nearer the focus`, pos),
  // A bare name in a body that a member and a top-level script binding both
  // answer to. The member wins the search, so the script one is unreachable from
  // the body and the read means something the program's own top level didn't
  // say: a name means one thing, so the meeting is refused where it is read.
  scriptNameTaken: (name: string, owner: string, pos: Pos): DeclareError =>
    err(code4(4045), `bare '${name}' names both ${owner}'s member and the script { } function or value '${name}' — a name means one thing, so rename one of them (the script one, most often: it is the one no body can reach while the member exists)`, pos),
  holdMovesWithoutDrag: (owner: string, pos: Pos): DeclareError =>
    err(code4(4044), `${owner} has onHold and onPointerMove but no drag event — on a touch screen a hold gives the finger to a view that drags (onDragStart, onDrag, onDragEnd), so what the hold picks up and onPointerMove carries stays put while the page scrolls. Carry it in onDrag (e.deltaX, e.deltaY are the travel since the press) and let it go in onDragEnd`, pos),
  changeTracksNothing: (owner: string, pos: Pos): DeclareError =>
    err(code4(4041), `onChange on ${owner} never runs: it fires for the values named in trackChanges, and ${owner} tracks none. Name what it watches — trackChanges = ["value"] — or, for a field's edits as they happen, a constraint reading value`, pos),
  keyDownWithoutSuper: (owner: string, pos: Pos, control = true): DeclareError =>
    err(code4(4031), control
      ? `onKeyDown on ${owner} replaces Control's own — Space and Enter no longer press it, the arrows no longer move in its group, and Tab no longer moves on. Hand on the keys you do not take: else super.onKeyDown(e)`
      : `onKeyDown on ${owner} keeps every key — Tab no longer moves on from it, and its key bindings and its containers' never see one. Hand on the keys you do not take: else super.onKeyDown(e); a view that means every key says takesAllKeys = true`, pos),
  accessibilityDrawnFocusable: (owner: string, pos: Pos): DeclareError =>
    err(code4(4018), `${owner} draws itself and takes the focus, but has no accessibilityRole — what it draws is pixels, not anything a screen reader can read. Give it the role it plays and the facts that role reads, or make it a Control`, pos),
  afterInValue: (pos: Pos): DeclareError =>
    err(code4(4014), `afterDelay() waits, and a { } value computes — it runs whenever what it reads changes, so a wait here would be scheduled again on every change. Call afterDelay(ms, fn) from a handler or a method; a value that should change over time derives from a Time's facts or moves with a Spring or an Animator`, pos),
  scriptWrite: (name: string, pos: Pos): DeclareError =>
    err(code4(4003), `'${name}' is a script { } variable — a { } body holds a copy of it, so a write lands nowhere (and throws at runtime). State that changes is an attribute: declare it on the app or the class (${name}: <type> = …) and write that; a script { } holds constants and functions`, pos),
  // `classroot` reaches the root of the class (class) you are defining, so it
  // is meaningful ONLY inside a class body. `where` names the non-class body the
  // code is actually in ("the App", "a style bundle").
  classrootOutsideClass: (where: string, pos: Pos): DeclareError =>
    err(code4(4003), `'classroot' is the root of a class you define — valid only inside a class body. This code is in ${where}, not a class. Reach values here by a bare name, 'this', or 'app'.`, pos),
  // A CSS color NAME written as a bare identifier inside { } — a bare word is a
  // bare-slot literal; inside { } the same name is a string.
  namedColorInExpr: (name: string, hex: string, pos: Pos): DeclareError =>
    err(code4(4004), `'${name}' is a named color — inside { } a color is a string or a number: write "${name}" (or ${hex}).`, pos),

  // 5xxx module / include
  includeCollision: (message: string, pos?: Pos): DeclareError => err(code4(5001), message, pos),
  missingInclude: (path: string, pos?: Pos): DeclareError => err(code4(5002), `cannot find include "${path}"`, pos),
  strayRoot: (message: string, pos: Pos): DeclareError => err(code4(5003), message, pos),
  module: (message: string, pos?: Pos): DeclareError => err(code4(5000), message, pos),

  // 6xxx typecheck (tsc over a { } body). `tsCode` (e.g. 2322) rides in the
  // hint so the Declare message stays clean but the TS origin is recoverable.
  typeError: (message: string, pos: Pos, tsCode: number): DeclareError =>
    err(code4(6001), message, pos, `TypeScript ${tsCode}`),

  // 7xxx constraint — the dependency extractor met a { } constraint it cannot
  // statically analyze (a dynamic target/cardinality, or an unresolved call).
  // The message is composed at the call site and NAMES the rewrite that makes it
  // analyzable (diagnostics.md §4), so it rides the family code with the
  // specifics in `message`.
  residue: (message: string, pos: Pos): DeclareError => err(code4(7001), message, pos),
  constraint: (message: string, pos?: Pos): DeclareError => err(code4(7000), message, pos),

  /** Escape hatch: a fully custom (code, message) for a site that fits no
   *  family yet. Prefer a named factory. */
  code: (code: string, message: string, pos?: Pos, hint?: string): DeclareError => err(code, message, pos, hint),
};

// ── Conversion + formatting ──────────────────────────────────────────────────

/** Turn a collected DeclareError into a Diagnostic. `severity` says which list it
 *  came from (errors vs warnings); the code is the error's own if a catalog
 *  factory set one, else the phase fallback — so an un-migrated `new DeclareError`
 *  still lands with a valid code and phase. */
export function toDiagnostic(e: DeclareError, severity: Severity, fallbackPhase: DiagPhase): Diagnostic {
  const code = e.code ?? BASE[fallbackPhase];
  const d = {
    code,
    severity,
    phase: phaseOfCode(code),
    category: categoryOf(code, severity),
    message: e.rawMessage,
    pos: e.pos,
    hint: e.hint,
  };
  return { ...d, rendered: formatDiagnostic(d) };
}

/** The one renderer: "message [CODE] (line L, col C)", with an indented hint
 *  line when present; a warning carries a `warning: ` prefix and a hint a
 *  `hint: ` one (an unmarked diagnostic reads as an error, the compiler
 *  convention). Deterministic plain text — ANSI color is a caller-side
 *  decoration, never a second format. */
export function formatDiagnostic(d: Omit<Diagnostic, "rendered">): string {
  const sev = d.severity === "error" ? "" : `${d.severity}: `;
  const at = d.pos ? ` ${describePos(d.pos)}` : "";
  const hint = d.hint ? `\n  hint: ${d.hint}` : "";
  return `${sev}${d.message} [${d.code}]${at}${hint}`;
}

/** The whole compile's rendered form — what a CLI prints verbatim. A one-line
 *  count summary, then each diagnostic's `rendered`. Empty string when there is
 *  nothing to say (deterministic: same diagnostics → same bytes). */
export function renderReport(diagnostics: readonly Diagnostic[]): string {
  if (diagnostics.length === 0) return "";
  const errs = diagnostics.filter((d) => d.severity === "error").length;
  const warns = diagnostics.filter((d) => d.severity === "warning").length;
  const hints = diagnostics.filter((d) => d.severity === "hint").length;
  const counts = [
    errs > 0 ? `${errs} error${errs === 1 ? "" : "s"}` : "",
    warns > 0 ? `${warns} warning${warns === 1 ? "" : "s"}` : "",
    hints > 0 ? `${hints} hint${hints === 1 ? "" : "s"}` : "",
  ].filter((s) => s.length > 0).join(", ");
  // ADVICE ONCE. A warning is mostly "<what, here> — <what to do about it>", and
  // one code's advice is the same sentence at every site (a program with six
  // tangled conditions read the same paragraph six times, and missed the line
  // that mattered). After its first full telling, a warning whose advice repeats
  // keeps what is particular to it and points back. The diagnostics themselves
  // are untouched: this is how the text reads, not what a tool receives.
  const told = new Set<string>();
  const lines = diagnostics.map((d) => {
    const cut = d.severity === "error" ? -1 : d.message.indexOf(" — ");
    if (cut < 0) return d.rendered;
    // a collapsed entry's site count rides after the advice: kept with the point
    const rest = d.message.slice(cut + 3), sites = / — (\d+ sites.*)$/.exec(rest);
    const advice = sites === null ? rest : rest.slice(0, sites.index);
    const key = `${d.code}\u0000${advice}`;
    if (!told.has(key)) { told.add(key); return d.rendered; }
    return formatDiagnostic({ ...d, message: `${d.message.slice(0, cut)} — the same advice as above${sites === null ? "" : ` — ${sites[1]}`}`, hint: undefined });
  });
  return [counts, ...lines].join("\n");
}

/** The browsable catalog — every code, its phase, and a one-line summary. The
 *  data form of the "set of message templates" (docs / tooling / a future
 *  `Declare explain DECLARE3001`). */
export const DIAGNOSTIC_CATALOG: ReadonlyArray<{ code: string; phase: DiagPhase; summary: string }> = [
  { code: code4(1001), phase: "syntax", summary: "the parser rejected a token or shape" },
  { code: code4(1002), phase: "syntax", summary: "a value body wrapped whole in parentheses — { expr } says it (hint)" },
  { code: code4(2000), phase: "structure", summary: "structural error (unclassified)" },
  { code: code4(2001), phase: "structure", summary: "unknown class tag" },
  { code: code4(2002), phase: "structure", summary: "a name is declared more than once" },
  { code: code4(2003), phase: "structure", summary: "a member is placed where its node-kind forbids it" },
  { code: code4(2004), phase: "structure", summary: "a name violates the member namespace" },
  { code: code4(2005), phase: "structure", summary: "a Spring drives an attribute its view also binds — the target belongs in the Spring's to" },
  { code: code4(2006), phase: "structure", summary: "a class declares an accessibilityRole whose contract it does not meet" },
  { code: code4(2007), phase: "structure", summary: "accessibilityRole written as a { } value — a role is a word, fixed for the view's life" },
  { code: code4(2008), phase: "structure", summary: "declareVersion names a release newer than this compiler" },
  { code: code4(2009), phase: "structure", summary: "declareVersion names an earlier release — declare-changes lists what changed since (warning)" },
  { code: code4(2010), phase: "structure", summary: "buildWhenShown written as a { } value — it is true or false, fixed for the view's life" },
  { code: code4(2011), phase: "structure", summary: "a body outside a buildWhenShown view names something inside it, which does not exist until it is first shown" },
  { code: code4(3000), phase: "type", summary: "type/value error (unclassified)" },
  { code: code4(3001), phase: "type", summary: "a value does not fit its attribute's type" },
  { code: code4(3002), phase: "type", summary: "a percent with no axis to resolve against" },
  { code: code4(3003), phase: "type", summary: "a malformed datapath" },
  { code: code4(3004), phase: "type", summary: "an attribute is set twice" },
  { code: code4(3005), phase: "type", summary: "a text field's size sits under the iOS focus-zoom line (warning)" },
  { code: code4(3006), phase: "type", summary: "a datapath { } is a list or record the program makes for itself — no Dataset holds it" },
  { code: code4(4000), phase: "name", summary: "name-resolution error (unclassified)" },
  { code: code4(4001), phase: "name", summary: "a bare name resolves to nothing in scope" },
  { code: code4(4002), phase: "name", summary: "a bare name shadows an outer member (warning)" },
  { code: code4(4003), phase: "name", summary: "a body writes a script { } variable (a body holds a copy — state lives on a node)" },
  { code: code4(4004), phase: "name", summary: "a body names a host global (document, window, process, …) — the Declare way is named" },
  { code: code4(4005), phase: "name", summary: "a bare enum token inside { } — the quoted form is named" },
  { code: code4(4006), phase: "name", summary: "a per-frame Time's onTick ignores dt — polling, not integration (warning)" },
  { code: code4(4007), phase: "name", summary: "a { } reads the ambient clock (Date.now(), new Date()) — a stopped clock (warning)" },
  { code: code4(4008), phase: "name", summary: "no 'shows' name matches the initial location — every screen starts hidden (warning)" },
  { code: code4(4010), phase: "name", summary: "a class is named like a rich-text tag — that tag builds this class inside content (warning)" },
  { code: code4(4011), phase: "name", summary: "a constraint centers a box by hand — x = center says it (hint)" },
  { code: code4(4012), phase: "name", summary: "an Animator nothing ever starts — no 'started', no start() call (warning)" },
  { code: code4(4013), phase: "name", summary: "a press() override on a Button — the click runs onClick, not this (warning)" },
  { code: code4(4019), phase: "name", summary: "a method named on… that answers no event of its class — an ordinary method (warning)" },
  { code: code4(4016), phase: "name", summary: "a Control with no accessibilityRole (warning)" },
  { code: code4(4017), phase: "name", summary: "a view whose role needs a name has none (warning)" },
  { code: code4(4018), phase: "name", summary: "a drawn, focusable view with no accessibilityRole (warning)" },
  { code: code4(4020), phase: "name", summary: "a control inside a control — interactive inside interactive (warning)" },
  { code: code4(4021), phase: "name", summary: "a view clipped to zero size to hide what a screen reader still reads (warning)" },
  { code: code4(4022), phase: "name", summary: "a control that shows it is chosen and reports no state (warning)" },
  { code: code4(4023), phase: "name", summary: "rowIndex read on a view that is not replicated — its own, never the row's (warning)" },
  { code: code4(4024), phase: "name", summary: "a write to a dataset that computes its value with contents (warning)" },
  { code: code4(4026), phase: "name", summary: "sibling toggles that each turn on for one value of the same thing — one of several, said as separate toggles (warning)" },
  { code: code4(4028), phase: "name", summary: "a State's own member read bare in an override value, which runs on the view" },
  { code: code4(4029), phase: "name", summary: "a method in a State that the State does not have — a State cannot change the view's methods" },
  { code: code4(4030), phase: "name", summary: "a size range beside a size the view states itself, where it bounds nothing (warning)" },
  { code: code4(4032), phase: "name", summary: "a radio whose parent is no RadioGroup — no group to be one of (warning)" },
  { code: code4(4033), phase: "name", summary: "a browser script that looks up elements in the page — the views belong to the runtime (warning)" },
  { code: code4(4035), phase: "name", summary: "an accessibilityLabel on a view with no role — nothing reads it (warning)" },
  { code: code4(4031), phase: "name", summary: "an onKeyDown on a Control that never calls super.onKeyDown — Space, Enter and the arrows stop (warning)" },
  { code: code4(4041), phase: "name", summary: "an onChange on a node that tracks nothing — it never runs (warning)" },
  { code: code4(4043), phase: "name", summary: "a view written inside a Button, which places only its own icon and label (warning)" },
  { code: code4(4045), phase: "name", summary: "a bare name that both a member and a top-level script binding answer to" },
  { code: code4(4044), phase: "name", summary: "onHold beside onPointerMove with no drag event — on touch, the carry goes to the page's scroll (warning)" },
  { code: code4(4027), phase: "name", summary: "a control hidden from a screen reader that the keyboard still reaches (warning)" },
  { code: code4(4025), phase: "name", summary: "a constraint whose decisions are nested three deep, or one condition with four or more parts (warning)" },
  { code: code4(4046), phase: "name", summary: "a path in a source file outside the app's folder — it means each including app's folder; ResourcePath(path, true) names a file beside the source file (warning)" },
  { code: code4(4048), phase: "name", summary: "a ResourcePath(…, true) call that names no file (warning)" },
  { code: code4(4050), phase: "name", summary: "adjusted() fixes a token one of the theme's modes changes: it stays as written in that mode too (hint)" },
  { code: code4(4051), phase: "name", summary: "a theme class sets a token one of its base's modes also sets: while that mode applies, the mode's value shows (hint)" },
  { code: code4(4052), phase: "name", summary: "a color a view writes that the program's own theme class gives a role: read the role instead (hint)" },
  { code: code4(4055), phase: "name", summary: "press() on a view that is not a Control — nothing calls it (warning)" },
  { code: code4(4056), phase: "name", summary: "a plain string holds a program's name in braces — shown as written, not filled in (warning)" },
  { code: code4(4053), phase: "name", summary: "a theme class's own setting that duplicates a role, by its name or by a color the class gives the role (hint)" },
  { code: code4(4014), phase: "name", summary: "afterDelay() in a { } value — a value computes and never waits" },
  { code: code4(4015), phase: "name", summary: "a class, schema, theme or style takes a name TypeScript's standard library or Declare's own types declare" },
  { code: code4(5000), phase: "module", summary: "include/module error (unclassified)" },
  { code: code4(5001), phase: "module", summary: "two included files declare the same class" },
  { code: code4(5002), phase: "module", summary: "an include path cannot be found" },
  { code: code4(5003), phase: "module", summary: "an included library has a tree root" },
  { code: code4(6000), phase: "typecheck", summary: "typecheck error (unclassified)" },
  { code: code4(6001), phase: "typecheck", summary: "a { } body fails the TypeScript typecheck" },
  { code: code4(7000), phase: "constraint", summary: "constraint dependency error (unclassified)" },
  { code: code4(7001), phase: "constraint", summary: "a { } constraint cannot be statically analyzed (residue)" },
];
