// engine/provide — values an instance gives everything below it (`textColor = white`,
// `theme = SanFrancisco`, a program's own `provided` declarations), and how a descendant reads one.
//
// A LITERAL PROVISION (`selectable = false`) is the template's: every instance made there provides
// the same value, and nothing changes it, so it is read from the template and costs an instance
// nothing. A `{ }` one is a rule of the provider's (rules.ts addInternalRule), re-computed as what it
// reads changes; its value is held per provider with a cell (its readers subscribe to that cell, so
// a changed provision re-runs exactly them).
//
// A READ walks up from the reader's parent to the nearest provider of the name — or the nearest
// ancestor whose class declares an attribute of that name, which answers with its value; with none
// above, the read's default answers. (An App that sets no theme is given one by the compiler, a
// `defaultTheme: SanFrancisco` and `theme = { this.defaultTheme }`: style.md Part V.2.) There is no memo: the walk is the
// answer, each time (a memo of provided reads was ruled out).
//
//   LITERAL       per template, its literal provisions by name
//   DYNAMIC       per name, the providers whose `{ }` gives it, each with its value and cell
//   HAS_DYNAMIC   the handles in DYNAMIC (for their discard)

import { kernel, trackCell, touchCell, isTracking, runEngineRule } from "../reactive.js";
import { tmplOf, parentOf, ownCell, disownCell, type Handle } from "./store.js";
import { addInternalRule } from "./rules.js";
import { callBody } from "./objects.js";
import { read, answersItself, trackOwnValue, aboveOrDefault, passesBy, trackGiven } from "./values.js";
import type { Body } from "./template.js";
import { faceOf } from "./theme-face.js";
import type { Template } from "./template.js";

/** What `h` itself says of the text in it: its `selectable` provision, or undefined. For its surface:
 *  a page's text inherits it (classes/view.ts), so no run looks it up. */
export function selectableHere(h: Handle): boolean | undefined {
  const t = tmplOf[h]!;
  if (t.provisions.length === 0 && HAS_DYNAMIC[h] !== true) return undefined;
  const p = HAS_DYNAMIC[h] === true ? DYNAMIC.get("selectable")?.get(h) : undefined;
  if (p !== undefined) return p.value === true;
  const lit = literalsOf(t);
  return lit.has("selectable") ? lit.get("selectable") === true : undefined;
}
/** `h`'s `selectable` provision was made or changed (classes/view.ts tells its surface). */
// (hoisted, as FRESHEN is)
// eslint-disable-next-line no-var
var SELECTS: ((h: Handle) => void) | undefined;
export function provideSelects(f: (h: Handle) => void): void { SELECTS = f; }

interface Provided { value: unknown; cell: number }
const LITERAL = new WeakMap<Template, Map<string, unknown>>();
const DYNAMIC = new Map<string, Map<Handle, Provided>>();
const HAS_DYNAMIC: (true | undefined)[] = [];
const NONE = new Map<string, unknown>();

function literalsOf(t: Template): Map<string, unknown> {
  let m = LITERAL.get(t);
  if (m === undefined) {
    m = NONE;
    for (const p of t.provisions) if (p.fn === undefined) { if (m === NONE) m = new Map(); m.set(p.name, p.value); }
    LITERAL.set(t, m);
  }
  return m;
}

/** `h` provides `name` = `v` (a `{ }` provision's latest value, or one its maker hands it: an inline
 *  view wears the face of the run it sits in) to everything below it, and itself. */
export function provide(h: Handle, name: string, v: unknown): void {
  let m = DYNAMIC.get(name);
  if (m === undefined) DYNAMIC.set(name, (m = new Map()));
  const had = m.get(h);
  if (had === undefined) {
    const cell = ownCell(kernel().addCell(0, false), h);
    m.set(h, { value: v, cell }); HAS_DYNAMIC[h] = true;
    // (written by its provision's rule, when one computes it: the kernel's pull runs that rule before a
    // reader, and a handler's read finds the reader behind when the rule is — rules.ts writerOf)
    const rule = RULE_OF.get(h)?.get(name);
    if (rule !== undefined) kernel().setWriter(cell, rule);
    if (name === "selectable") SELECTS?.(h);
    return;
  }
  if (had.value === v) return;
  had.value = v;
  touchCell(had.cell);
  if (name === "selectable") SELECTS?.(h);
}

/** `h`'s template's `{ }` provisions, as rules of its own (its literal ones need nothing), bound
 *  (runProvisions runs them, each in order — unless a read ran it first: a provision reading another of the same view's
 *  (`textColor = { provided("theme").text }`, its theme declared after it) has no answer until
 *  that one has run, so the read runs it (DUE). */
export function bindProvisions(h: Handle): void {
  const ps = tmplOf[h]!.provisions;
  let due: Map<string, number> | null = null;
  for (const p of ps) {
    if (p.fn === undefined) continue;
    const fn = p.fn;
    const id = addInternalRule(h, () => {
      // (its body's own `provided(name)` is the value from above: what it builds on)
      const was = COMPUTING;
      COMPUTING = { h, name: p.name };
      let v: unknown;
      try { v = callBody(fn, h, p.outer); } finally { COMPUTING = was; }
      provide(h, p.name, v);
    }, false);
    (due ??= new Map()).set(p.name, id);
  }
  if (due !== null) { DUE.set(h, due); RULE_OF.set(h, new Map(due)); }
}
/** Each provider's `{ }` provisions' rules, by name (a handler's read works one out: FRESHEN). */
const RULE_OF = new Map<Handle, Map<string, number>>();
/** A provision's rule brought up to date for a handler's read (rules.ts: when it is behind). */
// (hoisted: provided while this module may still be loading)
// eslint-disable-next-line no-var
var FRESHEN: ((id: number) => void) | null | undefined;
export function provideFreshen(f: (id: number) => void): void { FRESHEN = f; }

/** Run the provisions bound on these instances, in order (build.ts, once their rules are bound too:
 *  a provision reading a rule-computed attribute pulls that rule's first run). */
export function runProvisions(made: readonly Handle[]): void {
  for (const h of made) {
    const due = DUE.get(h);
    if (due === undefined) continue;
    for (const [name, id] of [...due]) if (due.get(name) === id) { due.delete(name); runEngineRule(id); }
    DUE.delete(h);
  }
}
/** The `{ }` provisions of the view binding its own, not yet run, by name. */
const DUE = new Map<Handle, Map<string, number>>();
/** The provision being computed: in its body, the name reads from above. */
let COMPUTING: { h: Handle; name: string } | null = null;

/** What `x` provides as `name`, tracked (ABSENT: it does not provide it). */
const ABSENT: unique symbol = Symbol("absent");
function providedBy(x: Handle, name: string): unknown {
  // (a view whose template writes no provision and that was handed none provides nothing: most of
  // the views a read walks past)
  if (tmplOf[x]!.provisions.length === 0 && HAS_DYNAMIC[x] !== true) return ABSENT;
  const due = DUE.get(x)?.get(name);
  if (due !== undefined) { DUE.get(x)!.delete(name); runEngineRule(due); }
  // (in a handler, after its writes: the provision as they make it — declare.md §5, the read rule)
  else if (FRESHEN != null) { const id = RULE_OF.get(x)?.get(name); if (id !== undefined) FRESHEN(id); }
  const lit = literalsOf(tmplOf[x]!);
  if (lit !== NONE && lit.has(name)) return lit.get(name);
  const p = DYNAMIC.get(name)?.get(x);
  if (p === undefined) return ABSENT;
  if (isTracking()) trackCell(p.cell);
  return p.value;
}

/** The value of `name` the nearest provider above `h` gives (tracked), or `dflt` when none does. */
export function providedAbove(h: Handle, name: string, dflt: unknown): unknown {
  let passed = false;
  for (let x = parentOf[h]; x >= 0; x = parentOf[x]) {
    const v = providedBy(x, name);
    if (v !== ABSENT) { if (passed) trackGiven(name); return v; }
    // an ancestor whose class declares the name answers with its value, as main's does (the App's
    // `accessibilitySettings`; a declared slot whose own default is a provided read forwards on up).
    // One holding no value of its own is passed (its own value appearing later wakes this reader);
    // with nothing above, the reader's own default answers, as for any attribute it does not set.
    // (Until some view is given one, that is one question for the whole walk: values.ts passesBy.)
    const t = tmplOf[x]!;
    if (t.cls.attrs[name] !== undefined) {
      if (passesBy(t, name)) { passed = true; continue; }
      if (answersItself(x, name)) { if (passed) trackGiven(name); return read(x, name); }
      trackOwnValue(x, name);
    }
  }
  if (passed) trackGiven(name);
  return dflt;
}

/** The value of `name` at `h`: its own provision, else the nearest above it. */
export function providedAt(h: Handle, name: string, dflt: unknown): unknown {
  if (computingHere(h, name)) return aboveOrDefault(h, name);
  const own = providedBy(h, name);
  return own !== ABSENT ? own : providedAbove(h, name, dflt);
}

/** `@name` at `h` (style.md Part V.3): its own provision, else its own attribute of that name (a
 *  declared value of its own, or one its class has), else the nearest above. The definition of
 *  `name` itself reads from above (the compiler emits `$above` there; a provision being computed
 *  does the same). */
export function providedHere(h: Handle, name: string): unknown {
  if (computingHere(h, name)) return aboveOrDefault(h, name);
  return findHere(h, name);
}
/** `name` at `h` is what is being worked out (its provision, or its formula, running): a read of it
 *  there is the value from above. */
function computingHere(h: Handle, name: string): boolean {
  return COMPUTING !== null && COMPUTING.h === h && COMPUTING.name === name;
}
/** The formula of a provided attribute, run as that attribute being worked out (COMPUTING, as a
 *  provision is): `@name` read inside it, also through a method it calls, is the value from above.
 *  Made once, when the template is lowered (lower.ts), for those formulas only; every other
 *  formula runs as it is. */
export function computingBody(fn: Body, name: string): Body {
  const marked: Body = function (this: unknown, ...a: unknown[]): unknown {
    const was = COMPUTING;
    COMPUTING = { h: (this as { $h: Handle }).$h, name };
    try { return (fn as (...x: unknown[]) => unknown).apply(this, a); } finally { COMPUTING = was; }
  } as Body;
  const uses = (fn as unknown as { $uses?: number }).$uses;
  if (uses !== undefined) (marked as unknown as { $uses?: number }).$uses = uses;
  return marked;
}
/** A value worked out once at `h` and read by many (a theme's text face): held as a provision of
 *  `h`'s own is, by a rule made at its first read, and gone with `h`. `name` is no program's (`$…`). */
export function sharedAt(h: Handle, name: string, work: () => unknown): unknown {
  const v = providedBy(h, name);
  if (v !== ABSENT) return v;
  const id = addInternalRule(h, () => provide(h, name, work()), false, name);
  let rules = RULE_OF.get(h);
  if (rules === undefined) RULE_OF.set(h, (rules = new Map()));
  rules.set(name, id);
  runEngineRule(id);
  return providedBy(h, name);
}
/** Is text at `h` the system's own: does a view above it (a Control, a Menu) say `systemText`? */
export const systemText = (h: Handle): boolean => providedAbove(h, "systemText", false) === true;
/** The theme in force above `h` (the text face's fallback, theme-face.ts). */
export function themeAbove(h: Handle): unknown {
  return providedAbove(h, "theme", undefined);
}
function findHere(h: Handle, name: string): unknown {
  const own = providedBy(h, name);
  if (own !== ABSENT) return own;
  if (tmplOf[h]!.cls.attrs[name] !== undefined) return read(h, name);
  return aboveOrDefault(h, name);
}

/** THE FACE: the provided values every run of text reads, with their defaults (a Text, a field). */
export const FACE: readonly (readonly [string, unknown])[] = [
  ["textColor", 0x000000], ["fontSize", 16], ["fontFamily", "sans-serif"], ["fontWeight", "regular"], ["letterSpacing", 0],
];

/** A face name's default at `h`, for a view whose class does not declare it: what a run of text
 *  there would take — the theme's body role, else the face's own default (FACE). Undefined for
 *  any other name. */
export function faceDefault(h: Handle, name: string): unknown {
  const at = FACE.find((f) => f[0] === name);
  if (at === undefined) return undefined;
  return faceOf(providedHere(h, "theme"), name, "body", providedAt(h, "systemText", false) === true) ?? at[1];
}

/** Forget what `h` provides (its discard). */
export function forgetProvisions(h: Handle): void {
  // (its provisions not run yet — a build that threw before running them: not the next view's)
  if (DUE.size > 0) DUE.delete(h);
  RULE_OF.delete(h);
  if (HAS_DYNAMIC[h] !== true) return;
  HAS_DYNAMIC[h] = undefined;
  for (const m of DYNAMIC.values()) {
    const p = m.get(h);
    if (p === undefined) continue;
    disownCell(p.cell); kernel().freeCell(p.cell);
    m.delete(h);
  }
}
