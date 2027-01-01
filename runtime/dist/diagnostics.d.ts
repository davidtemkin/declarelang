import { DeclareError, type Pos } from "./errors.js";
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
    code: string;
    severity: Severity;
    phase: DiagPhase;
    /** What kind of finding it is (categoryOf): an error, or one of the four
     *  kinds a warning or hint can be — the order a report reads them in. */
    category: Category;
    message: string;
    pos?: Pos;
    hint?: string;
    /** The formatted form — deterministic plain text, no color, spec-voiced. */
    rendered: string;
}
/** The diagnostic-code prefix — ONE symbol, because the prefix is slated for a
 *  repo-wide rename: every code is BUILT (and parsed) through this constant,
 *  so the rename is a single-point change here (tests asserting rendered codes
 *  update with it). */
export declare const CODE_PREFIX = "DECLARE";
/** The phase a code belongs to (its thousands digit, just past the prefix). */
export declare function phaseOfCode(code: string): DiagPhase;
/** The kinds of finding, in the order a report reads them: what blocks, what
 *  will misbehave as written, who it doesn't work for, which devices it doesn't
 *  work on, and advice. Each warning or hint code is one; an error is an error. */
export type Category = "error" | "bugs" | "accessibility" | "devices" | "lint";
export declare const CATEGORY_ORDER: readonly Category[];
/** A finding's category. A warning or hint not named above is a bug: the
 *  compiler warns because the program, as written, will misbehave — so a new
 *  code is never quietened until it is placed. */
export declare function categoryOf(code: string, severity: Severity): Category;
/** Whether the program's flags quiet a finding: lint when `lint` is false, a
 *  device's findings when `devices` names only the other one. Errors and bugs
 *  never; accessibility findings go with the accessibility layer itself. */
export declare function quietedBy(d: {
    code: string;
    category: Category;
}, flags: {
    lint: boolean;
    devices: string;
}): string | null;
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
export declare function extensionsOf(name: string, candidates: readonly string[]): readonly string[];
/** Is this a name a class keeps for itself — `_` (a library's or a program's
 *  private member) or `$` (the runtime's)? */
export declare function isInternalName(name: string): boolean;
/** The single high-confidence near-miss among `candidates`, or null (no match
 *  in budget, or an ambiguous tie — ambiguity is below suggestion confidence).
 *  An internal name (`_field`, `$root`) is never offered for a public one: it is
 *  a class's own machinery, not a fix (Ledger run 5 was told "did you mean
 *  '_field'?" for `field`). A name written with the mark may be corrected to
 *  another so marked — a program's own `_draft` for `_darft`. */
export declare function nearestName(name: string, candidates: readonly string[], budget?: number): string | null;
export declare const Diag: {
    syntax: (message: string, pos?: Pos) => DeclareError;
    redundantParens: (inner: string, pos: Pos) => DeclareError;
    unknownClass: (tag: string, pos: Pos, candidates?: readonly string[], file?: string) => DeclareError;
    duplicateName: (message: string, pos: Pos) => DeclareError;
    misplaced: (message: string, pos: Pos) => DeclareError;
    namespace: (message: string, pos: Pos) => DeclareError;
    structure: (message: string, pos?: Pos) => DeclareError;
    typeMismatch: (message: string, pos: Pos) => DeclareError;
    badPercent: (message: string, pos: Pos) => DeclareError;
    badDatapath: (message: string, pos: Pos) => DeclareError;
    setTwice: (message: string, pos: Pos) => DeclareError;
    smallField: (message: string, pos: Pos, hint?: string) => DeclareError;
    type: (message: string, pos?: Pos) => DeclareError;
    unresolved: (name: string, scope: string, pos: Pos, sizing?: boolean, hint?: string) => DeclareError;
    shadowing: (message: string, pos: Pos) => DeclareError;
    hostGlobal: (name: string, hint: string, pos: Pos) => DeclareError;
    enumTokenInExpr: (token: string, slot: string, pos: Pos, quoted?: boolean) => DeclareError;
    timePolls: (param: string, pos: Pos) => DeclareError;
    ambientRead: (what: string, pos: Pos) => DeclareError;
    /** A `shows` name that no initial `location` can ever equal — the screen is
     *  born hidden and nothing says so (field report 2026-09-04: `location = ""`
     *  with `shows = "home"` rendered display:none, silently, forever). */
    showsUnreachable: (name: string, initial: string, names: readonly string[], pos: Pos) => DeclareError;
    literalDatapath: (pos: Pos) => DeclareError;
    shadowsTsGlobal: (kind: string, name: string, lib: string, rename: string, pos: Pos) => DeclareError;
    shadowsDeclareType: (kind: string, name: string, rename: string, pos: Pos, what?: string) => DeclareError;
    springsBoundSlot: (owner: string, slot: string, spring: string, pos: Pos) => DeclareError;
    springsSameSlot: (owner: string, slot: string, spring: string, pos: Pos) => DeclareError;
    centersByHand: (axis: "x" | "y", pos: Pos) => DeclareError;
    adjustedUnderMode: (token: string, mode: string, pos: Pos) => DeclareError;
    duplicatesRole: (cls: string, own: string, role: string, by: "name" | "value", pos: Pos) => DeclareError;
    literalIsRole: (literal: string, cls: string, role: string, pos: Pos) => DeclareError;
    datapathReplacesOwnList: (cls: string, from: string, list: string, field: string, pos: Pos) => DeclareError;
    pressOffControl: (owner: string, pos: Pos) => DeclareError;
    bracesInString: (slot: string, written: string, template: string, pos: Pos) => DeclareError;
    inheritedModeOverrides: (cls: string, token: string, mode: string, from: string, pos: Pos) => DeclareError;
    animatorNeverStarts: (tag: string, name: string | null, pos: Pos) => DeclareError;
    buttonPressOverride: (owner: string, pos: Pos) => DeclareError;
    unknownHandler: (owner: string, name: string, known: readonly string[], pos: Pos, near?: string | null) => DeclareError;
    accessibilityContract: (message: string, pos: Pos) => DeclareError;
    buildWhenShownComputed: (pos: Pos) => DeclareError;
    readsIntoWaiting: (path: string, view: string, pos: Pos) => DeclareError;
    accessibilityRoleComputed: (pos: Pos) => DeclareError;
    versionNewer: (wrote: string, have: string, pos: Pos) => DeclareError;
    versionOlder: (wrote: string, have: string, file: string, pos: Pos) => DeclareError;
    accessibilityNoName: (owner: string, role: string, pos: Pos, labelled?: boolean) => DeclareError;
    accessibilityControlInControl: (inner: string, innerRole: string, outer: string, outerRole: string, pos: Pos) => DeclareError;
    viewInsideButton: (owner: string, child: string, pos: Pos) => DeclareError;
    accessibilityCollapsedRead: (owner: string, axis: string, pos: Pos) => DeclareError;
    accessibilityUnreportedChoice: (owner: string, flag: string, pos: Pos) => DeclareError;
    accessibilityTogglesAsOneOf: (count: number, cls: string, flag: string, subject: string, pos: Pos) => DeclareError;
    accessibilityHiddenControl: (owner: string, control: string, role: string, pos: Pos) => DeclareError;
    stateMemberInOverride: (name: string, slot: string, state: string, pos: Pos) => DeclareError;
    methodInState: (name: string, state: string, pos: Pos) => DeclareError;
    rowIndexUnreplicated: (owner: string, pos: Pos) => DeclareError;
    writeToComputedDataset: (name: string, verb: string, pos: Pos) => DeclareError;
    tangledConstraint: (attr: string, depth: number, parts: number, pos: Pos) => DeclareError;
    rangeWithoutEffect: (owner: string, range: string, size: string, pos: Pos, bound?: string | null) => DeclareError;
    scriptSearchesPage: (lookup: string, pos: Pos) => DeclareError;
    accessibilityLabelUnread: (owner: string, pos: Pos) => DeclareError;
    accessibilityRadioAlone: (owner: string, pos: Pos) => DeclareError;
    choiceItemAlone: (owner: string, pos: Pos) => DeclareError;
    plainPathInSharedFile: (path: string, attr: string, file: string, pos: Pos) => DeclareError;
    pathNotFound: (written: string, where: string, folder: boolean, pos: Pos) => DeclareError;
    pathCallNotLiteral: (pos: Pos) => DeclareError;
    bindingCommandMissing: (owner: string, key: string, command: string, pos: Pos) => DeclareError;
    bindingKeyUnmatchable: (owner: string, key: string, hint: string, pos: Pos) => DeclareError;
    bindingClipboardKey: (owner: string, key: string, command: string, pos: Pos) => DeclareError;
    bindingStandardKey: (owner: string, key: string, pos: Pos) => DeclareError;
    scriptNameTaken: (name: string, owner: string, pos: Pos) => DeclareError;
    holdMovesWithoutDrag: (owner: string, pos: Pos) => DeclareError;
    changeTracksNothing: (owner: string, pos: Pos) => DeclareError;
    keyDownWithoutSuper: (owner: string, pos: Pos, control?: boolean) => DeclareError;
    accessibilityDrawnFocusable: (owner: string, pos: Pos) => DeclareError;
    afterInValue: (pos: Pos) => DeclareError;
    scriptWrite: (name: string, pos: Pos) => DeclareError;
    classrootOutsideClass: (where: string, pos: Pos) => DeclareError;
    namedColorInExpr: (name: string, hex: string, pos: Pos) => DeclareError;
    includeCollision: (message: string, pos?: Pos) => DeclareError;
    missingInclude: (path: string, pos?: Pos) => DeclareError;
    strayRoot: (message: string, pos: Pos) => DeclareError;
    module: (message: string, pos?: Pos) => DeclareError;
    typeError: (message: string, pos: Pos, tsCode: number) => DeclareError;
    residue: (message: string, pos: Pos) => DeclareError;
    constraint: (message: string, pos?: Pos) => DeclareError;
    /** Escape hatch: a fully custom (code, message) for a site that fits no
     *  family yet. Prefer a named factory. */
    code: (code: string, message: string, pos?: Pos, hint?: string) => DeclareError;
};
/** Turn a collected DeclareError into a Diagnostic. `severity` says which list it
 *  came from (errors vs warnings); the code is the error's own if a catalog
 *  factory set one, else the phase fallback — so an un-migrated `new DeclareError`
 *  still lands with a valid code and phase. */
export declare function toDiagnostic(e: DeclareError, severity: Severity, fallbackPhase: DiagPhase): Diagnostic;
/** The one renderer: "message [CODE] (line L, col C)", with an indented hint
 *  line when present; a warning carries a `warning: ` prefix and a hint a
 *  `hint: ` one (an unmarked diagnostic reads as an error, the compiler
 *  convention). Deterministic plain text — ANSI color is a caller-side
 *  decoration, never a second format. */
export declare function formatDiagnostic(d: Omit<Diagnostic, "rendered">): string;
/** The whole compile's rendered form — what a CLI prints verbatim. A one-line
 *  count summary, then each diagnostic's `rendered`. Empty string when there is
 *  nothing to say (deterministic: same diagnostics → same bytes). */
export declare function renderReport(diagnostics: readonly Diagnostic[]): string;
/** The browsable catalog — every code, its phase, and a one-line summary. The
 *  data form of the "set of message templates" (docs / tooling / a future
 *  `Declare explain DECLARE3001`). */
export declare const DIAGNOSTIC_CATALOG: ReadonlyArray<{
    code: string;
    phase: DiagPhase;
    summary: string;
}>;
