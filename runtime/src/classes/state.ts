// classes/state — State: a named bundle of OVERRIDES on its view, and a SUBTREE built into it, both
// switched by one boolean, `applied`.
//
//     wide: State [ applied = { app.width > 900 }, width = 400, Text [ text = "more" ] ],
//
// A State is a member of the view it changes. Its attributes other than its own (`applied`, and
// any its class declares) are overrides of that view's (lowered as the template's `overrides`); its
// children are built into the view while it is applied, at its place among the view's children (a
// slot of the view's, lower.ts `stateSlot`), and taken down when it is removed.
//
// `applied` has one provider: a gate (`applied = { … }`) or the verbs `apply()`, `remove()`,
// `toggle()` — never both.
//
// PRECEDENCE. Each (view, attribute) a State overrides keeps a STACK. The first override displaces
// what drove the attribute — the rule that computes it, suspended and its cell released, or else its
// value — and the last one gone restores it. Among States applied together, the one declared later
// wins: only the top of a stack drives the attribute (a literal written, a body, percentage or
// alignment bound as a rule of the view's); a lower one waits, unbuilt, until it is the top.
//
//   STATE[h]       a State's place among its view's members, whether it is applied, what it built
//   STACKS[view]   the view's override stacks, by attribute

import { defineClass } from "../engine/describe.js";
import { DeclareError } from "../errors.js";
import { holdRule, releaseRule, ruleHeld } from "../engine/holds.js";
import { tmplOf, parentOf, croot, named, ownNamed, alive, forgetIn, forgetAt, type Handle } from "../engine/store.js";
import { value, write, ownsSide, dropOwn } from "../engine/values.js";
import { providedAbove } from "../engine/provide.js";
import { extentRule, bindAxis } from "../engine/extent.js";
import { kernel } from "../reactive.js";
import { bindOverride, ruleComputing, retireRule, provideOverrides, addInternalRule, firstRun } from "../engine/rules.js";
import { build, discard, membersOf, adoptMember, releaseMember, PLACED_IN } from "../engine/build.js";
import { fillStateSlot, oneTemplate } from "../engine/replicate.js";
import { fireHandler, nameMoved } from "../engine/objects.js";
import { touched } from "../engine/wrote.js";
import { stateSets, setterMoved, provideUnder, provideRestate, provideSeated, pinned } from "../engine/setter.js";
import { overridesOn, type OverrideSpec, type ChildSpec, type Template } from "../engine/template.js";
import { Node } from "./node.js";
import { shouldHold, beginExit, cancelExit, isExiting, watchGoing, namesExit } from "../engine/exit.js";

interface Applied {
  priority: number; installed: boolean; built: Handle[]; members: Handle[];
  /** built children going, held by their motions (engine/exit.ts) */
  leaving: Handle[];
}
const STATE: (Applied | undefined)[] = [];
// (a row going its own way walks its views — what a State built into one is reached through the State)

interface Entry { priority: number; o: OverrideSpec; scope: Handle }
interface Stack {
  /** What drove the attribute before the first override: its rule (suspended), or -1 and its value. */
  base: number;
  baseValue: unknown;
  /** A provided attribute the view had not been given when the first override came: lifting the
   *  last gives it back (it follows what is above it again), where any other is written back. */
  inherited: boolean;
  /** The overrides applied, ascending priority: the last is the top. */
  entries: Entry[];
  /** The top's rule (a body, percentage or alignment), or -1 (a literal). */
  top: number;
}
const STACKS = new Map<Handle, Map<string, Stack>>();

forgetIn(STACKS); forgetAt(STATE);

// ── the stack ────────────────────────────────────────────────────────────────────────────────

function push(view: Handle, e: Entry): void {
  if (pinned(view, e.o.attr)) return;       // (what a theme's adjusted() names is no mode's to set)
  let m = STACKS.get(view);
  if (m === undefined) STACKS.set(view, (m = new Map()));
  const attr = e.o.attr;
  let s = m.get(attr);
  if (s === undefined) {
    // (a row a State has changed holds state its record cannot rebuild: engine/wrote.ts)
    touched(view);
    // what computes it: a rule of the view's, or its size from its children (the kernel's extent)
    const own = ruleComputing(view, attr);
    const base = own >= 0 ? own : extentRule(view, attr);
    if (base >= 0) holdRule(base);
    const inherited = base < 0 && tmplOf[view]!.cls.attrs[attr]?.provided === true && !ownsSide(view, attr);
    stateSets(view, attr, true);
    s = { base, baseValue: base < 0 ? value(view, attr) : undefined, inherited, entries: [], top: -1 };
    m.set(attr, s);
  }
  let i = s.entries.length;
  while (i > 0 && s.entries[i - 1].priority > e.priority) i--;
  s.entries.splice(i, 0, e);
  if (i === s.entries.length - 1) drive(view, s);
}

function pop(view: Handle, attr: string, priority: number): void {
  const m = STACKS.get(view), s = m?.get(attr);
  if (m === undefined || s === undefined) return;
  const i = s.entries.findIndex((e) => e.priority === priority);
  if (i < 0) return;
  const wasTop = i === s.entries.length - 1;
  s.entries.splice(i, 1);
  if (!wasTop) return;
  if (s.entries.length > 0) { drive(view, s); return; }
  // the last one gone: what drove it before drives it again
  if (s.top >= 0) { retireRule(s.top); s.top = -1; }
  m.delete(attr);
  stateSets(view, attr, false);
  // (run again now, as a layout's release does: what it computes may have moved while the State
  // held the slot — and if nothing it read did, the slot still holds the State's value)
  if (s.base >= 0) releaseRule(s.base, true);
  else if (s.inherited) dropOwn(view, attr);
  // (…or its children, where it had none when the State took it: measured from them now)
  else if (!((attr === "width" || attr === "height") && !tmplOf[view]!.written.has(attr) && bindAxis(view, attr))) write(view, attr, s.baseValue);
  setterMoved(view, attr);
}

/** The State that sets `view`'s `attr` says it again: something else had moved it (an Animator, finished). */
provideRestate((view, attr) => {
  const s = STACKS.get(view)?.get(attr);
  if (s === undefined || s.entries.length === 0) return;
  const o = s.entries[s.entries.length - 1].o;
  // (one something else holds says it when that lets go)
  if (s.top >= 0) { if (!ruleHeld(s.top)) kernel().run(s.top); } else if (o.kind === "value") write(view, attr, o.value);
});

/** The top entry drives the attribute (the one before it retired). */
function drive(view: Handle, s: Stack): void {
  if (s.top >= 0) { retireRule(s.top); s.top = -1; }
  const e = s.entries[s.entries.length - 1];
  if (e.o.kind === "value") write(view, e.o.attr, e.o.value);
  else s.top = bindOverride(view, e.o, e.scope);
  setterMoved(view, e.o.attr);
}

// ── a handler's read after its writes ────────────────────────────────────────────────────────

/** What drives `view`'s `attr` once the handler's writes land, as far as its States decide it (a
 *  handler that turns a State on reads the State's value: rules.ts pull, declare.md §5):
 *  undefined when no State has a say, or the one driving it now still will; else the override
 *  that will (the applied State latest declared), or — none applied — what drove it before them. */
function overrideNow(view: Handle, attr: string, applied: (s: Handle) => boolean):
  { kind: "override"; o: OverrideSpec; scope: Handle } | { kind: "base"; rule: number; value: unknown } | undefined {
  if (pinned(view, attr)) return undefined;
  let top: Entry | undefined;
  for (const m of membersOf(view)) {
    const S = STATE[m];
    if (S === undefined || (top !== undefined && S.priority < top.priority)) continue;
    const o = overridesOn(tmplOf[view]!, tmplOf[m]!).find((x) => x.attr === attr);
    if (o === undefined || !applied(m)) continue;
    top = { priority: S.priority, o, scope: o.kind === "body" && o.outer ? croot[m] : m };
  }
  const s = STACKS.get(view)?.get(attr);
  const now = s?.entries[s.entries.length - 1];
  if (top === undefined) return s === undefined ? undefined : { kind: "base", rule: s.base, value: s.inherited ? providedAbove(view, attr, tmplOf[view]!.cls.attrs[attr]?.def) : s.baseValue };
  if (now !== undefined && now.priority === top.priority) return undefined;
  return { kind: "override", o: top.o, scope: top.scope };
}
provideOverrides(overrideNow);
provideUnder((view, attr, v) => { const s = STACKS.get(view)?.get(attr); if (s !== undefined && s.base < 0) s.baseValue = v; });
provideSeated((view, attr, v) => {
  const s = STACKS.get(view)?.get(attr);
  if (s === undefined) return false;
  if (s.base >= 0) { retireRule(s.base); s.base = -1; }
  if (pinned(view, attr)) {                  // (none stands over it, and none will)
    if (s.top >= 0) retireRule(s.top);
    STACKS.get(view)!.delete(attr);
    stateSets(view, attr, false);
    return false;
  }
  s.baseValue = v; s.inherited = false;
  return true;
});

// ── applying ─────────────────────────────────────────────────────────────────────────────────

/** Install or remove `h`'s effects to match its `applied`. */
function sync(h: Handle): void {
  const S = STATE[h], view = parentOf[h];
  if (S === undefined || view < 0 || !alive(view) || !alive(h)) return;
  const on = value(h, "applied") === true;
  if (on === S.installed) return;
  S.installed = on;
  const t = tmplOf[h]!;
  if (on) {
    for (const o of overridesOn(tmplOf[view]!, t)) push(view, { priority: S.priority, o, scope: o.kind === "body" && o.outer ? croot[h] : h });
    buildChildren(h, view, S);
    fire(h, "onApply");
  } else {
    fire(h, "onRemove");
    takeChildren(h, view, S);
    for (const o of overridesOn(tmplOf[view]!, t)) pop(view, o.attr, S.priority);
  }
}

const slotOf = (h: Handle, view: Handle): number => tmplOf[view]!.children.findIndex((c) => c.stateSlot === tmplOf[h]);

/** A State's `classFor` children's rules, by child, made once per State: each rebuilds its child, while
 *  the State is applied, when its value names another class. One that runs while the State is not applied
 *  reads nothing, so it runs again each time the State is. */
const ONE_RULES = new Map<Handle, Map<number, number>>();
forgetIn(ONE_RULES);

/** `name` in `owner`'s table (a scope's names, or a view's own) names `k` from now; and no longer,
 *  when it still names `k` (another State's view that took the name since keeps it). */
function nameTo(table: Record<string, Handle>, owner: Handle, name: string, k: Handle): void { table[name] = k; nameMoved(owner, name); }
function unname(table: Record<string, Handle> | null | undefined, owner: Handle, name: string, k: Handle): void {
  if (table != null && table[name] === k) { delete table[name]; nameMoved(owner, name); }
}

/** A State's child `k`, built (or rebuilt by its `classFor` rule), takes its name. */
function nameBuiltChild(h: Handle, view: Handle, scope: Handle, c: ChildSpec, k: Handle): void {
  if (c.name === null) return;
  // (its name is the scope's and the view's both: a reader of either — `app.b`, `app.col.b` — hears it come)
  nameTo((named[scope] ??= {}), scope, c.name, k);
  nameTo((ownNamed[view] ??= {}), view, c.name, k);
  // (placed into another instance's child: that instance reaches it too, as any child placed in it)
  const into = PLACED_IN[h];
  if (into !== undefined && into !== view && into !== scope) nameTo((ownNamed[into] ??= {}), into, c.name, k);
}

function buildChildren(h: Handle, view: Handle, S: Applied): void {
  const t = tmplOf[h]!;
  // applied again while its children are still going: they turn round, the same views, rather than
  // new ones being built beside them (each still of the class its place asks for)
  const scopeOf = (c: ChildSpec): Handle => (c.outer ? croot[h] : h);
  const wanted = (c: ChildSpec): Template => (c.oneOf !== undefined ? oneTemplate(c, view, scopeOf(c)) : c.t);
  if (S.leaving.length > 0 && S.leaving.length === t.children.length && t.children.every((c, i) => tmplOf[S.leaving[i]] === wanted(c))) {
    S.built = S.leaving;
    S.leaving = [];
    t.children.forEach((c, i) => { cancelExit(S.built[i]); nameBuiltChild(h, view, scopeOf(c), c, S.built[i]); });
    fillStateSlot(view, slotOf(h, view), S.built);
    for (const id of ONE_RULES.get(h)?.values() ?? []) firstRun(id);
    buildMembers(h, view, S);
    return;
  }
  t.children.forEach((c, ci) => {
    if (c.rows !== undefined) throw new DeclareError(`a State's child is one view, not a list ('${c.t.tag}' replicates)`, c.t.pos);
    const scope = c.outer ? croot[h] : h;
    const k = build(c.oneOf !== undefined ? oneTemplate(c, view, scope) : c.t, view, scope);
    S.built.push(k);
    nameBuiltChild(h, view, scope, c, k);
    let ruled = ONE_RULES.get(h);
    const made = ruled?.get(ci);
    if (made !== undefined) firstRun(made);
    else if (c.oneOf !== undefined) {
      if (ruled === undefined) ONE_RULES.set(h, (ruled = new Map()));
      const id = addInternalRule(h, () => {
        const T = STATE[h];
        if (T === undefined || !T.installed || !alive(view)) return;
        const want = oneTemplate(c, view, scope);
        const was = T.built[ci];
        if (was !== undefined && tmplOf[was] === want) return;
        const held = was !== undefined && holds(was);
        if (was !== undefined && !held) discard(was, false);
        // (one of that class still leaving this place turns round, rather than a second being built beside it)
        const back = T.leaving.find((k) => tmplOf[k] === want);
        if (back !== undefined) { T.leaving = T.leaving.filter((k) => k !== back); cancelExit(back); }
        const k2 = back ?? build(want, view, scope);
        T.built[ci] = k2;
        nameBuiltChild(h, view, scope, c, k2);
        if (held) T.leaving.push(was);
        fillStateSlot(view, slotOf(h, view), [...T.leaving, ...T.built]);
        if (held) letGo(h, view, T, was);
      }, false);
      ruled.set(ci, id);
      firstRun(id);
    }
  });
  if (t.children.length > 0) fillStateSlot(view, slotOf(h, view), [...S.leaving, ...S.built]);
  buildMembers(h, view, S);
}

/** Its members (a Node, a Spring): the view's members while it is applied. */
function buildMembers(h: Handle, view: Handle, S: Applied): void {
  const t = tmplOf[h]!;
  for (const m of t.members) {
    const scope = m.outer ? croot[h] : h;
    const k = build(m.t, view, scope);
    adoptMember(view, k);
    S.members.push(k);
    if (m.name !== null) { (named[scope] ??= {})[m.name] = k; (ownNamed[view] ??= {})[m.name] = k; nameMoved(scope, m.name); if (view !== scope) nameMoved(view, m.name); }
  }
}

function takeChildren(h: Handle, view: Handle, S: Applied): void {
  const t = tmplOf[h]!;
  if (S.members.length > 0) {
    for (const m of t.members) {
      if (m.name === null) continue;
      const scope = m.outer ? croot[h] : h;
      if (named[scope]?.[m.name] !== undefined) { delete named[scope]![m.name]; nameMoved(scope, m.name); }
      if (ownNamed[view]?.[m.name] !== undefined) { delete ownNamed[view]![m.name]; if (view !== scope) nameMoved(view, m.name); }
    }
    const ms = S.members;
    S.members = [];
    for (const k of ms) { releaseMember(view, k); discard(k, false); }
  }
  if (S.built.length === 0) return;
  // (each name its view took is given up where it still names that view: another State's view of
  // the same name, built since, keeps it)
  t.children.forEach((c, i) => {
    const k = S.built[i];
    if (c.name === null || k === undefined) return;
    const scope = c.outer ? croot[h] : h, into = PLACED_IN[h];
    unname(named[scope], scope, c.name, k);
    unname(ownNamed[view], view, c.name, k);
    if (into !== undefined && into !== view && into !== scope) unname(ownNamed[into], into, c.name, k);
  });
  const was = S.built;
  S.built = [];
  // a child whose going a motion carries stays, in its place, until it has gone (engine/exit.ts)
  const held = was.filter(holds);
  S.leaving.push(...held);
  fillStateSlot(view, slotOf(h, view), S.leaving);
  for (const k of was) if (!held.includes(k)) discard(k, false);
  for (const k of held) letGo(h, view, S, k);
}

/** Does a motion carry `k`'s going: does it stay until that ends? */
const holds = (k: Handle): boolean => tmplOf[k]?.cls.family === "view" && (isExiting(k) || shouldHold(k));

/** `k`, among those leaving, goes by its motion, and from its place when that ends. */
function letGo(h: Handle, view: Handle, S: Applied, k: Handle): void {
  beginExit(k, () => {
    S.leaving = S.leaving.filter((x) => x !== k);
    if (alive(view)) fillStateSlot(view, slotOf(h, view), [...S.leaving, ...S.built]);
    discard(k, false);
  });
}

const fire = (h: Handle, name: "onApply" | "onRemove"): void => { fireHandler(h, name); };

/** The verbs' write: refused while a gate decides it. */
function drivenTo(h: Handle, on: boolean): void {
  if (tmplOf[h]!.rules.some((r) => r.attr === "applied")) {
    throw new DeclareError(`${tmplOf[h]!.cls.name}.applied is bound by a constraint — a state is gated by { } OR driven by the verbs, not both; change what the gate reads instead of calling ${on ? "apply" : "remove"}()`);
  }
  write(h, "applied", on);
}

export const State = defineClass("State", Node, {
  family: "state",
  attrs: {
    applied: { def: false, kind: "boolean", put: sync },
  },
  methods: {
    apply: (h) => drivenTo(h, true),
    remove: (h) => drivenTo(h, false),
    toggle: (h) => drivenTo(h, value(h, "applied") !== true),
  },
  rules: [
    (h) => {
      // its precedence: its place among its view's members (a later-declared State wins)
      STATE[h] = { priority: membersOf(parentOf[h]).indexOf(h), installed: false, built: [], members: [], leaving: [] };
      // a gate about to lift is seen as a settle opens: a child that goes keeps what it showed
      const S = STATE[h]!;
      if (tmplOf[h]!.children.some((c) => namesExit(c.t)) && tmplOf[h]!.rules.some((r) => r.attr === "applied")) watchGoing(h, "applied", () => S.installed ? S.built : []);
      sync(h);
    },
  ],
});
