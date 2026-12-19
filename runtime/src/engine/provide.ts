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
// above, the read's default answers (for `theme`, SanFrancisco). There is no memo: the walk is the answer,
// each time (a memo of provided reads was ruled out).
//
//   LITERAL       per template, its literal provisions by name
//   DYNAMIC       per name, the providers whose `{ }` gives it, each with its value and cell
//   HAS_DYNAMIC   the handles in DYNAMIC (for their discard)

import { kernel, trackCell, touchCell, isTracking, runEngineRule } from "../reactive.js";
import { THEME_PRESETS, withThemeDefaults } from "../themes.js";
import { tmplOf, parentOf, ownCell, disownCell, type Handle } from "./store.js";
import { addInternalRule } from "./rules.js";
import { callBody } from "./objects.js";
import { read } from "./values.js";
import type { Template } from "./template.js";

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
    return;
  }
  if (had.value === v) return;
  had.value = v;
  touchCell(had.cell);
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
  if (lit !== NONE && lit.has(name)) return themed(name, lit.get(name));
  const p = DYNAMIC.get(name)?.get(x);
  if (p === undefined) return ABSENT;
  if (isTracking()) trackCell(p.cell);
  return themed(name, p.value);
}
/** A theme, however it was given — a preset by name, the program's own, a record a compile resolved, one
 *  a rule computes — with the theme fields it leaves out filled (main's attributes.ts: every theme
 *  written passes withThemeDefaults), so a control reading `provided("theme").buttonHeight` has one.
 *  (The same record always fills to the same one: a reader stays quiet.) */
const themed = (name: string, v: unknown): unknown => (name === "theme" && v !== null && typeof v === "object" ? withThemeDefaults(v as never) : v);

/** The value of `name` the nearest provider above `h` gives (tracked), or `dflt` when none does. */
export function providedAbove(h: Handle, name: string, dflt: unknown): unknown {
  for (let x = parentOf[h]; x >= 0; x = parentOf[x]) {
    const v = providedBy(x, name);
    if (v !== ABSENT) return v;
    // an ancestor whose class declares the name answers with its value, as main's does (the App's
    // `accessibilitySettings`; a declared slot whose own default is a provided read forwards on up)
    if (tmplOf[x]!.cls.attrs[name] !== undefined) return read(x, name);
  }
  return dflt === undefined && name === "theme" ? THEME_PRESETS.SanFrancisco : dflt;
}

/** The value of `name` at `h`: its own provision, else the nearest above it. */
export function providedAt(h: Handle, name: string, dflt: unknown): unknown {
  if (COMPUTING !== null && COMPUTING.h === h && COMPUTING.name === name) return providedAbove(h, name, dflt);
  const own = providedBy(h, name);
  return own !== ABSENT ? own : providedAbove(h, name, dflt);
}

/** THE FACE: the provided values every run of text reads, with their defaults (a Text, a field). */
export const FACE: readonly (readonly [string, unknown])[] = [
  ["textColor", 0x000000], ["fontSize", 16], ["fontFamily", "sans-serif"], ["fontWeight", "normal"], ["letterSpacing", 0],
];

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
