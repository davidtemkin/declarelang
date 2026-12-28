// engine/adjust — a theme adjusted for part of the app (style.md Part V.1):
// `theme = { @theme.adjusted({ controlSize: "small" }) }`.
//
// `adjusted(changes)` is pure: it makes nothing and writes nothing. It returns an adjustment — the
// theme it starts from and the changes — which any formula may compute, any number of times. The
// copy is made where that value lands: a view's `theme` provision (provide.ts), or an attribute whose
// declared type is a Theme class (`reader: Theme = { app.look.adjusted(…) }`: its setter, lower.ts).
// Both know their owner and name there, so the copy is made once for (owner, name), kept while the
// owner exists and discarded with it. What the app set on the theme it starts from carries over,
// read at the landing, inside the rule that lands it, so a change there runs it again and lands in
// the copy; the changes named are set over it, and what is set is no longer derived, as in a class
// that sets it; everything else the class derives (its constraints, its modes) is worked out again in
// the copy. What a change names, no mode sets: it is what that part of the app gets, whatever the
// theme does; what only carried over, the modes stand over, as they do on the theme it came from. When the theme it starts from becomes another class, or a
// name is no longer set, the copy is remade. The compiler refuses adjusted() anywhere its value cannot land so (typecheck.ts).
//
//   OWNED      per owner, by the name it lands in: the copy
//   SET_ON     per copy: the names set on it (carried and changed), which is what a copy of it carries

import { DeclareError } from "../errors.js";
import { toColor } from "../value.js";
import { tmplOf, alive, forgetIn, rootOf, type Handle } from "./store.js";
import { build, adoptMember, discard } from "./build.js";
import { objectOf, handleOf } from "./objects.js";
import { write, value, landOwn, ownsSide } from "./values.js";
import { ruleComputing, retireRule } from "./rules.js";
import { seatUnder, PINNED } from "./setter.js";
import type { Template } from "./template.js";

let templateFor: ((tag: string, root: Handle) => Template) | null = null;
/** The boot's template-by-name (boot.ts), as createView has it. */
export function provideAdjustTemplates(f: (tag: string, root: Handle) => Template): void { templateFor = f; }

const OWNED = new Map<Handle, Map<string, Handle>>();
const SET_ON = new Map<Handle, ReadonlySet<string>>();
forgetIn(SET_ON, OWNED);

/** The names an instance's own site set: its use site's attributes, or, for a copy, what was set on it. */
function setOn(h: Handle): ReadonlySet<string> {
  const had = SET_ON.get(h);
  if (had !== undefined) return had;
  const el = tmplOf[h]!.el;
  return new Set(el === undefined ? [] : el.attrs.map((a) => a.name));
}

const ADJUSTMENT: unique symbol = Symbol("adjustment");
/** What `theme.adjusted(changes)` computes: the theme it starts from and the changes, nothing made. */
export interface Adjustment { readonly [ADJUSTMENT]: true; readonly base: Handle; readonly changes: Readonly<Record<string, unknown>> | null }
export const isAdjustment = (v: unknown): v is Adjustment =>
  typeof v === "object" && v !== null && (v as { [ADJUSTMENT]?: true })[ADJUSTMENT] === true;

/** `theme.adjusted(changes)`: the adjustment, a plain value. */
export function adjusted(theme: unknown, changes: Record<string, unknown> | null | undefined): Adjustment {
  const base = handleOf(theme);
  if (base < 0) throw new DeclareError("adjusted(): there is no theme here to adjust");
  return Object.freeze({ [ADJUSTMENT]: true as const, base, changes: changes == null ? null : Object.freeze({ ...changes }) });
}

/** The copy an adjustment lands as, in `owner`'s `name`: made the first time, kept and refilled after. */
export function materialize(owner: Handle, name: string, a: Adjustment): unknown {
  const tag = tmplOf[a.base]!.tag;
  let mine = OWNED.get(owner);
  if (mine === undefined) OWNED.set(owner, (mine = new Map()));
  const set = new Set(setOn(a.base));
  // (…and, of them, what an adjusted() named, here or in the theme it starts from: no mode sets it)
  const pins = new Set(PINNED.get(a.base));
  if (a.changes !== null) for (const n of Object.keys(a.changes)) { set.add(n); pins.add(n); }
  const gone = (was: ReadonlySet<string> | undefined, now: ReadonlySet<string>): boolean => [...was ?? []].some((n) => !now.has(n));
  let copy = mine.get(name);
  if (copy !== undefined && (!alive(copy) || tmplOf[copy]!.tag !== tag || gone(SET_ON.get(copy), set) || gone(PINNED.get(copy), pins))) {
    if (alive(copy)) discard(copy);
    copy = undefined;
  }
  if (copy === undefined) {
    const root = rootOf(owner);
    copy = build(templateFor!(tag, root), owner, root);
    adoptMember(owner, copy, name);
    mine.set(name, copy);
  }
  PINNED.set(copy, pins);
  const from = objectOf(a.base) as unknown as Record<string, unknown>;
  for (const n of set) give(copy, n, a.changes !== null && Object.hasOwn(a.changes, n) ? a.changes[n] : from[n]);
  SET_ON.set(copy, set);
  return objectOf(copy);
}

/** `copy`'s `n` is `v`: what the class derives it by ends; a mode that sets it stands over it, unless adjusted() named it. */
function give(copy: Handle, n: string, v: unknown): void {
  if (typeof v === "string" && tmplOf[copy]!.cls.attrs[n]?.color === true) v = toColor(v);
  if (seatUnder(copy, n, v)) return;
  const own = ruleComputing(copy, n);
  if (own >= 0) retireRule(own);
  write(copy, n, v);
}

/** The setter of an attribute declared with a Theme type: an adjustment lands as its copy, anything
 *  else as itself (held as the attribute's own value, its readers woken when it changes). */
export function themeSetter(name: string): (h: Handle, v: unknown) => void {
  const key = "." + name;
  return (h, v) => {
    const o = isAdjustment(v) ? materialize(h, key, v) : v;
    if (ownsSide(h, name) && value(h, name, false) === o) return;
    landOwn(h, name, o);
  };
}
