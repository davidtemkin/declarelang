// A source position and the error types Declare raises for bad source.
// Every syntax / unknown-class / unknown-attribute / bad-value failure
// carries a position so messages point at the offending text; DeclareErrors
// aggregates a whole check pass into one throw.

/** A source position: 1-based line & column, 0-based byte offset — in the
 *  file named by `file` when present, else in the author's own (main) file.
 *  A multi-file program is merged into one text before checking; every
 *  position is rebased onto the file the author wrote, and for an included
 *  file that means naming it. Absent for the main file, so single-file
 *  messages read exactly as they always did. */
export interface Pos {
  line: number;
  col: number;
  offset: number;
  file?: string;
}

/** The position's rendered form: `(line 3, col 7)` in the main file,
 *  `(rooms/pulse.declare:118:23)` in an included one — the editor-clickable
 *  shape, because an author with five files edited by five hands asks "is
 *  this mine?" before anything else. */
export function describePos(pos: Where): string {
  return pos.file !== undefined ? `(${pos.file}:${pos.line}:${pos.col})` : `(line ${pos.line}, col ${pos.col})`;
}

/** Just the part of a Pos a message renders — line, column, and the file when
 *  it is not the author's own. A RUNTIME diagnostic (a layout conflict) knows
 *  where the author wrote the offending value but not its byte offset, so it
 *  carries this and not the full `Pos`. `Pos` satisfies it. */
export interface Where {
  line: number;
  col: number;
  file?: string;
}

/** ` (line 5, col 22)`, or nothing when the position is unknown — a compiled
 *  artifact carries no positions (declarec strips them), so every message that
 *  offers one must read exactly as it did without one. */
export function at(where: Where | null | undefined): string {
  return where == null ? "" : " " + describePos(where);
}

/** Extra metadata a diagnostic carries beyond message + position: a stable
 *  catalog `code` (DECLARE####, diagnostics.ts) and an optional `hint` (a
 *  how-to-fix line). Both are ADDITIVE — they never change `.message`, so the
 *  many tests that assert on message text keep passing; the code/hint surface
 *  only through the Diagnostic view (diagnostics.ts). */
export interface DiagMeta {
  code?: string;
  hint?: string;
  /** Other places the message names — "first at …" — as data, so whatever
   *  maps a position back to its file maps these too. The message refers to
   *  them as `{at0}`, `{at1}`, …, rendered here. */
  related?: readonly Pos[];
}

/** `{atN}` in a message, as "at line L, col C" — or "at file:L:C" when the
 *  related place is in another file than the error's own. */
function renderRelated(message: string, related: readonly Pos[] | undefined, own: Pos | undefined): string {
  if (related === undefined || related.length === 0) return message;
  return message.replace(/\{at(\d+)\}/g, (m, i: string) => {
    const r = related[Number(i)];
    if (r === undefined) return m;
    return r.file !== undefined && r.file !== own?.file ? `at ${r.file}:${r.line}:${r.col}` : `at line ${r.line}, col ${r.col}`;
  });
}

/** An error in Declare source. `pos`, when present, is folded into the message
 *  so callers get a legible "… (line 2, col 12)" without extra plumbing.
 *  `rawMessage` keeps the message WITHOUT that suffix (the Diagnostic carries
 *  position separately and re-renders it), and `code`/`hint` are the catalog
 *  metadata (unset on a bare `new DeclareError` — compile() assigns a phase code). */
export class DeclareError extends Error {
  readonly pos?: Pos;
  readonly rawMessage: string;
  /** The message as written, `{atN}` and all: rebuilt with moved positions
   *  (a position mapped back to its file), it renders again. */
  readonly template: string;
  readonly related?: readonly Pos[];
  readonly code?: string;
  readonly hint?: string;
  constructor(message: string, pos?: Pos, meta?: DiagMeta) {
    const said = renderRelated(message, meta?.related, pos);
    super(pos ? `${said} ${describePos(pos)}` : said);
    this.name = "DeclareError";
    this.rawMessage = said;
    this.template = message;
    if (pos) this.pos = pos;
    if (meta?.related !== undefined) this.related = meta.related;
    if (meta?.code !== undefined) this.code = meta.code;
    if (meta?.hint !== undefined) this.hint = meta.hint;
  }
}

/** Everything a check pass found, raised as one throw — build() reports every
 *  problem in the tree, not just the first. It extends DeclareError so existing
 *  `instanceof DeclareError` handling keeps working; `errors` carries the list
 *  (each with its own position), and the message shows one per line. */
export class DeclareErrors extends DeclareError {
  readonly errors: readonly DeclareError[];
  constructor(errors: readonly DeclareError[]) {
    super(
      errors.length === 1
        ? errors[0].message
        : `${errors.length} errors:\n` + errors.map((e) => `  ${e.message}`).join("\n")
    );
    this.name = "DeclareErrors";
    this.errors = errors;
  }
}

/** The ONE wording for a layout↔author conflict, wherever it surfaces — the
 *  checker (a child declaring what its layout places, check.ts), the layout's
 *  own install (layout.ts), the one-owner guard (an author binding installing
 *  over a layout's), and a direct write to an attribute a layout places
 *  (attributes.ts). Named here so every module shares it without a cycle. It
 *  speaks the language's rule (docs/system-design/layout-ownership.md §1–§2):
 *  a layout places its children, and what it places a child does not declare.
 *  A DECLARATION — a literal, a percent, `center`, a `{ }` — is told it does
 *  not belong there; a WRITE from a handler (`write = true`) is told the
 *  attribute is the layout's while it arranges the child. Either way the
 *  message names the layout, the child and attribute, the author's line, and
 *  the two ways out. `by` names who else set it when that helps. */
export function layoutConflictMessage(
  childClass: string,
  slot: string,
  arranger: string,
  by: string | null,
  where?: Where | null,
  write = false,
  child?: unknown
): string {
  const who = by !== null ? ` (set by ${by})` : "";
  const clause = write ? diag`cannot set its ${slot} while the layout arranges it` : diag`does not declare its ${slot}`;
  return diag`${childClass}.${slot}${who}${at(where)}${authorSite(child, where)} — ${arranger} ${arranges(slot)} its children, so this child ${clause}; ${layoutEscape(slot)}.`;
}

/** A view whose arrangement is CHOSEN BY THE WIDTH IT IS GIVEN (a
 *  ResponsiveLayout's plans, a WrappingLayout's columns) has no content width,
 *  and something measured it from what it holds: it would measure what it
 *  arranges, and keep whatever arrangement it first had. `how` says where the
 *  measure was read. One wording for the runtime refusal and the checker. */
export function givenWidthMessage(view: string, layout: string, how: string, where?: Where | null, size: "width" | "height" = "width"): string {
  return diag`${view}${at(where)} is arranged by ${layout}, which chooses its arrangement by the ${size} the view is given, so it has no content ${size}, and ${how}. Give it a ${size} that comes from outside it: flexes = true takes the room its run has left, or ${size} = 100%, or a share in its parent's plan.`;
}

/** When a refusal's line is inside a library class, the place in the author's
 *  own code that built it: " — in the Slider at line 3, col 20". A library's
 *  line says where the conflict landed; this says what the author wrote to
 *  cause it. Nothing when the line is the author's own, or unknown. */
export function authorSite(view: unknown, where: Where | null | undefined): string {
  if (where == null || !inLibraryWhere(where)) return "";
  return writtenAt(view);
}

/** Whether a source place is inside the library. */
export function inLibraryWhere(w: { file?: string } | null | undefined): boolean {
  return w?.file !== undefined && /(^|\/)library\//.test(w.file);
}

/** The place the author wrote the view a piece of library code was working on:
 *  " — in the Slider at line 3, col 20", up through the instances whose bodies
 *  wrote each view (`classroot`, set as it is built, so a binding can be placed
 *  before the view is attached to a parent) to the first the author's own code
 *  made. Nothing when there is none. */
export function writtenAt(view: unknown): string {
  type Built = { $createdAt?: Where & { tag: string }; classroot?: unknown; parent?: unknown };
  for (let v = view as Built | null | undefined, n = 0; v != null && n < 64; v = (v.classroot ?? v.parent) as Built | null | undefined, n++) {
    const c = v.$createdAt;
    if (c !== undefined && !inLibraryWhere(c)) return ` — in the ${c.tag} at ${c.file !== undefined ? `${c.file}:${c.line}:${c.col}` : `line ${c.line}, col ${c.col}`}`;
  }
  return "";
}

/** What a layout DOES to the attribute — "sizes" or "places", decided once. */
function arranges(slot: string): string {
  return slot === "width" || slot === "height" ? "sizes" : slot === "visible" ? "shows and hides" : "places";
}

/** The two ways out, in the one wording: leave it to the layout, or take the
 *  whole child out of the arrangement. Every layout↔author message ends here. */
function layoutEscape(slot: string): string {
  const verb = slot === "width" || slot === "height" ? "size" : slot === "visible" ? "show" : "place";
  // a size is the layout's along its flow (flexes, shrinks) or across it
  // (align = stretch) — the way to ask for each, said where it is refused
  const how = verb === "size" ? diag` (to fill: 'flexes' along its flow, bounded by 'minWidth'/'maxWidth' or their heights where it needs a limit; 'align = stretch' on the layout across it)` : "";
  return diag`remove it and let the layout ${verb} the child${how}, or set 'ignoreLayout = true' on the child to ${verb} it yourself`;
}

/** A LITERAL on an attribute a layout places — the same sentence as every other
 *  spelling, with the value shown, because the answer never depends on how the
 *  value was written: `y = 99` and `y = { 99 }` are one declaration. */
export function discardedValueMessage(
  childClass: string,
  slot: string,
  value: string | null,
  arranger: string,
  where?: Where | null
): string {
  const wrote = value === null ? "" : ` = ${value}`;
  return diag`${childClass}.${slot}${wrote}${at(where)} — ${arranger} ${arranges(slot)} its children, so this child does not declare its ${slot}; ${layoutEscape(slot)}.`;
}

/** A CHILD SIZED FROM A PARENT THAT HAS NO SIZE TO GIVE (docs/system-design/
 *  layout-ownership.md §4): the parent takes its size from its content, the
 *  child does not count toward that content, so on this axis the child's
 *  arithmetic runs from nothing — and lands below zero in every state, not
 *  only a collapsed one. Names both views and how to give the parent a size. */
export function negativeSizeMessage(
  childClass: string,
  size: "width" | "height",
  value: number,
  parentClass: string,
  onlyContent: boolean,
  where?: Where | null
): string {
  const shown = Number.isInteger(value) ? String(value) : value.toFixed(1);
  const only = onlyContent ? diag`, and this child is the only content it has` : "";
  return diag`${childClass}.${size} is ${shown}${at(where)} — it is sized from its parent (${parentClass}), which takes its ${size} from its content${only}; a child sized from its parent does not count toward that content, so on this axis the parent has no size to give. Give ${parentClass} a ${size}, or use its padding instead of arithmetic.`;
}

/** A view that takes its size from its children, every one of which takes its
 *  size from the view: each waits for the other, and nothing decides it. */
export function emptyContainerMessage(parentClass: string, size: "width" | "height", childClass: string, path = "", inCell = false): string {
  const most = size === "height" ? "as tall as the tallest" : "as wide as the widest";
  const head = diag`${parentClass}.${size}${path === "" ? "" : ` (${path})`} is 0 — it takes its ${size} from its children, and every one of them (${childClass}) takes its ${size} from it, so nothing decides it.`;
  // a cell of a `columns` grid: the cell's width is what it was meant to have
  if (inCell) return head + diag` In its parent's \`columns\` layout it takes its cell's width only with \`flexes = true\`; or give ${parentClass} a ${size}.`;
  return head + diag` To make them ${most}, remove their own ${size} and use align = stretch on ${parentClass}'s layout; or give ${parentClass} a ${size}.`;
}


/** The checker's form: what the layout places is known from the source, so the
 *  message can also say HOW the author gets what they meant. `kind` is why the
 *  layout places this attribute — along its flow, across it by `align` (a
 *  ResponsiveLayout's cross axis also takes a tier `offset`), because its
 *  configuration is computed and may place either axis, a plan's `share`, a
 *  plan's drop (`share: 0`), or an arrangement that places everything. */
export function placedAttributeMessage(
  childClass: string,
  slot: string,
  arranger: string,
  kind: "flow" | "cross" | "cross-offset" | "computed" | "share" | "drop" | "all" | "flex" | "flex-class" | "flex-computed" | "flex-state" | "flex-state-on" | "shrink" | "flex-either" | "shrink-either",
  where?: Where | null
): string {
  const head = diag`${childClass}.${slot}${at(where)} — ${arranger} ${arranges(slot)} its children, so this child does not declare its ${slot}`;
  const yourself = diag`set 'ignoreLayout = true' on the child to ${slot === "width" || slot === "height" ? "size" : "place"} it yourself`;
  switch (kind) {
    case "cross":
      return diag`${head}. Across the flow, where a child sits is the layout's 'align'; or ${yourself}.`;
    case "cross-offset":
      return diag`${head}. Across the flow, where a child sits is the layout's 'align', and a plan entry's 'offset' shifts one child from there; or ${yourself}.`;
    case "computed":
      return diag`${head} — its configuration is computed, so it may place either axis. Remove it, or ${yourself}.`;
    case "share":
      return diag`${head} — a plan gives it a share of the width. Remove it and let the plan size the child, or leave the child out of the share (or name it "auto") to keep its own width.`;
    case "flex":
      return diag`${head} — it flexes, so the run gives it its ${slot}: the room left, shared among the children that flex. Remove the ${slot} to let it flex (bounded by '${slot === "width" ? "minWidth" : "minHeight"}' and '${slot === "width" ? "maxWidth" : "maxHeight"}' where it needs a limit), or remove 'flexes' to keep its own ${slot}.`;
    case "flex-computed":
      return diag`${head} — its 'flexes' is computed, and wherever it is true the run gives it its ${slot}, so the two would meet. To fill in some states and stay small in others, let it always flex and bound it: flexes = true, '${slot === "width" ? "maxWidth" : "maxHeight"}' a constraint that is small where it should be (and '${slot === "width" ? "minWidth" : "minHeight"}' for a floor); or remove 'flexes' to keep its own ${slot}.`;
    case "flex-state":
      return diag`${head} — it flexes, so the run gives it its ${slot}, and a State that sets the ${slot} would meet the run wherever it applies. To change its ${slot} in a state, have the State bound the flex ('${slot === "width" ? "maxWidth" : "maxHeight"}', '${slot === "width" ? "minWidth" : "minHeight"}'), or stop it there (flexes = false) beside the ${slot} it sets.`;
    case "flex-state-on":
      return diag`${head} — a State makes it flex, and wherever that State applies the run gives it its ${slot}, so the two would meet. Let the State set its ${slot} only where it does not flex, or let it always flex and bound it: flexes = true, '${slot === "width" ? "maxWidth" : "maxHeight"}' a constraint that is small where it should be; or remove 'flexes' from the State to keep its own ${slot}.`;
    case "flex-class":
      return diag`${head} — a ${childClass} flexes (its class says so), so the run gives it its ${slot}: the room left, shared among the children that flex. For a fixed ${slot}, use a view that does not flex (a View with a ${slot}), or set flexes = false on this one.`;
    case "shrink":
      return diag`${head} — it shrinks, so the run gives it its ${slot}: its content's, less what it gives up when the room is short. Remove the ${slot} (bound it with '${slot === "width" ? "maxWidth" : "maxHeight"}' instead), or remove 'shrinks' to keep your own ${slot}.`;
    case "flex-either":
    case "shrink-either":
      return diag`${head} — it ${kind === "flex-either" ? "flexes" : "shrinks"}, and the layout's axis is computed, so its ${slot} is the run's in one arrangement. Remove the ${slot}, and bound it with '${slot === "width" ? "minWidth" : "minHeight"}' or '${slot === "width" ? "maxWidth" : "maxHeight"}' if it needs a limit; or give the size only in the arrangement where the run goes the other way, with a State.`;
    case "drop":
      return diag`${head} — a plan drops it (share: 0). Remove it and let the plan show and hide the child, or take the child out of that share.`;
    default:
      return diag`${head}. Remove it and let the layout ${slot === "width" || slot === "height" ? "size" : "place"} the child, or ${yourself}.`;
  }
}

/** The diagnostic tag — an identity join, and the third constructor the
 *  production error-prose strip (tools/internal/error-codes.mjs) recognizes.
 *  A sentence that reaches its reader through a helper — a builder's return,
 *  an `err(…)`/`fail(…)` argument, a stub's refusal — is `diag\`…\`` so the
 *  strip can code it: dev builds keep the words, a shipped app carries
 *  `[Declare E42] values`, and `declare-help E42` gives the sentence back.
 *  The tag is the author saying "this is the platform's text": a production
 *  app shows a person no words the platform wrote, not even a DataSource's
 *  `error`, which an app reads for its kind and puts in its own words. The
 *  strip never has to guess that from a string's shape. */
export function diag(strings: TemplateStringsArray, ...values: unknown[]): string {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += String(values[i]) + strings[i + 1];
  return out;
}

/** A Dataset's literal body that JSON.parse refused, as a diagnostic AT the
 *  offending character rather than at the body's opening brace: the engine's
 *  own phrase (its "at position N" tail dropped — the position becomes the
 *  diagnostic's) and the rules a hand-typed body usually breaks. `raw` is the
 *  body as the parser kept it, `src` starting at `pos`. One wording for the
 *  checker and the build. */
export function jsonBodyError(owner: string, raw: { src: string; pos: Pos }, e: unknown): DeclareError {
  // The engine says where in one of two ways: "… at position N", or a quoted
  // stretch of the body around the bad token (Unexpected token ']', ..."},
  //   ] }" is not valid JSON), which is found in the body to recover N.
  const said = (e as Error).message;
  const at = /position (\d+)/.exec(said);
  const near = /^(Unexpected token '(.)'), (?:\.\.\.)?"([\s\S]*?)"(?:\.\.\.)? is not valid JSON/.exec(said);
  let n = at !== null ? Number(at[1]) : -1;
  if (near !== null) {
    const i = raw.src.indexOf(near[3]);
    if (i >= 0) n = i + near[3].indexOf(near[2]);
  }
  let pos = raw.pos;
  if (n >= 0) {
    n = Math.min(n, raw.src.length);
    let line = raw.pos.line, col = raw.pos.col;
    for (let i = 0; i < n; i++) {
      if (raw.src[i] === "\n") { line++; col = 1; } else col++;
    }
    pos = { ...raw.pos, line, col, offset: raw.pos.offset + n };
  }
  const what = near !== null ? near[1]
    : said.replace(/\s*in JSON at position \d+.*$/s, "").replace(/\s*\(line \d+ column \d+\)$/, "");
  return new DeclareError(
    diag`${owner}: the Dataset body is not valid JSON — ${what}. A body is strict JSON: every name in double quotes, no comma after the last item, no comments`,
    pos
  );
}

/** A production stand-in's refusal: the module `which` was slimmed out of
 *  this build (tools/declarec.mjs), `member` was called anyway, and the door
 *  back is named. Every stub declarec emits throws one of these, so the
 *  sentences live HERE — coded like every other diagnostic — instead of as
 *  prose baked into each stub's source. */
/** (The bridge's is a plain string, never coded: it is what a page's console is told in words.) */
export function notAboard(member: string, which: "checker" | "inspector" | "bridge" | "selectors" | "unused"): Error {
  const why = which === "checker" ? diag`${member}: the checker is not aboard this production build — the program was checked at compile time (declarec --debug keeps the checker)`
    : which === "inspector" ? diag`${member}: the inspector is not aboard this production build (declarec --debug keeps it)`
    : which === "bridge" ? `${member}: not in this production build. ship [ inspector = true ] or declarec --debug keeps it`
    : which === "unused" ? diag`${member}: not aboard this production build — the program's source names it nowhere, so the build left it out (a name assembled at runtime is not seen — write it in the source)`
    : diag`${member}: path selectors are not aboard this build (the program declared none at compile time — rebuild)`;
  return new Error(why);
}

/** A laid child under `align = baseline` that declares no baseline. A baseline
 *  is CLAIMED, never discovered: a `Text` reports its own, and a composite says
 *  which part carries it (`baseline: number = { cap.y + cap.baseline }`) — the
 *  layout never reaches into a child's composition to guess. The layout keeps
 *  arranging (this child sits at the line's start) and says so once. */
export function noBaselineMessage(childClass: string, arranger: string): string {
  return diag`${childClass} declares no baseline — ${arranger} [ align = baseline ] aligns children by the baseline each declares; declare 'baseline: number = { <label>.y + <label>.baseline }' on ${childClass}, or align by start | center | end.`;
}

/** `align = baseline` on a STACK (a y-axis SimpleLayout): a stack has no line
 *  to sit on — its cross axis is x, where a baseline means nothing. */
export function stackBaselineMessage(arranger: string): string {
  return diag`${arranger} [ axis = y, align = baseline ] — baseline aligns a ROW; a stack has no line, so its cross axis (x) takes start | center | end.`;
}

/** A malformed four-list on an Inset or Radius slot, named for the attribute it
 *  was written on: `padding` counts clockwise from the top, `cornerRadius` from
 *  the top-left corner, and both take one number for all four. The two share a
 *  kind, so the message keys off the NAME — a padding mistake told in corner
 *  words sends the author looking in the wrong place. */
export function insetOrRadiusMessage(owner: string, attr: string): string {
  return `${owner}.${attr}: ${insetOrRadiusShape(attr)}`;
}

/** The shape alone, unowned — for the typecheck's report of the SAME mistake
 *  made inside a `{ }` (`cornerRadius = { [8, 8, 0] }`), where the sentence
 *  already names the slot and tsc would otherwise offer only its type name.
 *  Split out so the literal and the computed form say one thing. */
export function insetOrRadiusShape(attr: string): string {
  return attr === "padding"
    ? `an inset is four numbers — [top, right, bottom, left], clockwise from the top; one number insets all four sides`
    : `a per-corner radius is four numbers — [topLeft, topRight, bottomRight, bottomLeft], clockwise from the top-left; one number rounds all four corners`;
}

/** The `stroke` slot's shape — the sibling of `insetOrRadiusMessage` for the
 *  third one-or-four slot, and the one whose sides hold VALUES rather than
 *  numbers. Said in ONE place because TWO paths reach the same mistake and
 *  must say the same sentence: a literal list of the wrong shape, refused at
 *  coercion (value.ts's `STROKE`, via stroke-sides.ts), and a `{ }` body that
 *  computes one, refused by the typecheck at the slot seam (the compiler's
 *  typecheck.ts, which would otherwise report the scaffold's `BoxStroke` type
 *  name and nothing an author can act on). */
export function strokeShapeMessage(): string {
  return diag`a Stroke on all four sides (Stroke(width, color), drawn inside the box), four of them — [top, right, bottom, left] clockwise from the top, null for a bare side — or null for no border at all`;
}
