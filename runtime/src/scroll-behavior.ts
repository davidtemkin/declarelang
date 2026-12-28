// scroll-behavior — a view's scroll behavior: what it does while its pane scrolls.
//
// `scrollBehavior` holds a `Scroll` value: `follows` (the default — the scroll carries it), `ignores`
// (it stands still in its pane), `Scroll.stays(edge)` (it moves with the content until it reaches an
// edge of the pane, stays there while its section passes, and leaves with the section's end) or
// `Scroll.changes([...])` (the scroll changes its place, size, turn or opacity, through a list of
// entries).
//
// Scrolling is the platform's: it moves a pane on its own time, and reports where the pane is from
// time to time. So whatever must move WITH the scroll is described here and handed to the surface,
// which has the platform run it as it scrolls (the DOM: scroll-driven animations, run on the
// browser's scrolling thread). Nothing the program writes runs to draw it. The program's own values
// are kept true too: a change takes the attributes it names, with values worked out from the last
// reported scroll position, so `title.y` reads where the title is. A surface that can't run a plan
// (canvas; a browser without scroll-driven animations) draws from those values.
//
//   INSTALLED[h]   what undoes a view's behavior

import { afterSettle, untracked } from "./reactive.js";
import { sample } from "./easing.js";
import { FOLLOWS } from "./scroll-token.js";
import type { Axis, Passage, ScrollValue } from "./scroll-value.js";
import type { Motion } from "./animate.js";
import { tmplOf, parentOf, forgetIn, alive, ON_TOP, type Handle } from "./engine/store.js";
import { frontMoved } from "./engine/replicate.js";
import { read, write } from "./engine/values.js";
import { addInternalRule, retireRule, ruleComputing } from "./engine/rules.js";
import { holdRule, releaseRule } from "./engine/holds.js";
import { handleOf } from "./engine/objects.js";
import { membersOf } from "./engine/build.js";
import { layoutMember } from "./engine/layout.js";
import { sizedByContent } from "./engine/place-pass.js";
import { RD, shown } from "./engine/host.js";
import { insetSides, type Inset } from "./value.js";
import { descends } from "./engine/describe.js";
import { DeclareError } from "./errors.js";

// ── geometry ────────────────────────────────────────────────────────────────────────────────────

const num = (h: Handle, a: string): number => Number(read(h, a)) || 0;
const scrollsOn = (h: Handle, axis: Axis): boolean => {
  const s = read(h, "scrolls");
  if (parentOf[h] < 0) return axis === "y" ? s !== "none" && s !== "x" : s === "x" || s === "both";   // the App: its page
  return s === "both" || s === axis;
};

/** The nearest pane above `h` scrolling along `axis` (the App's page included). */
export function paneOf(h: Handle, axis: Axis): Handle {
  for (let a = parentOf[h]; a >= 0; a = parentOf[a]) if (scrollsOn(a, axis)) return a;
  return -1;
}

/** A parent's padding on the leading side of `axis`: a child's x and y are measured inside it. */
function padLead(p: Handle, axis: Axis): number {
  const pad = read(p, "padding") as Inset | null | undefined;
  if (pad == null || pad === 0) return 0;
  const s = insetSides(pad);
  return axis === "y" ? s[0] : s[3];
}
/** Where `h` starts in `pane`'s content along `axis`: its place, through the views between, from
 *  layout alone (never the scroll), each step inside its parent's padding (the pane's own included):
 *  a heading that stays in a padded pane reaches the pane's edge where it is drawn. */
function contentStart(h: Handle, pane: Handle, axis: Axis): number {
  let at = 0;
  for (let a = h; a >= 0 && a !== pane; a = parentOf[a]) at += num(a, axis) + (parentOf[a] >= 0 ? padLead(parentOf[a], axis) : 0);
  return at;
}
const size = (h: Handle, axis: Axis): number => num(h, axis === "y" ? "height" : "width");
/** What a pane shows of its content: its own box; for the App, the window. */
const visible = (pane: Handle, axis: Axis): number => {
  if (parentOf[pane] < 0) { const n = num(pane, axis === "y" ? "hostHeight" : "hostWidth"); if (n > 0) return n; }
  return size(pane, axis);
};
const scrollOf = (pane: Handle, axis: Axis): number => num(pane, axis === "y" ? "scrollY" : "scrollX");
const scrollMax = (pane: Handle, axis: Axis): number => Math.max(0, num(pane, axis === "y" ? "contentHeight" : "contentWidth") - visible(pane, axis));

// ── what the surface is handed ──────────────────────────────────────────────────────────────────

/** A pane or a passage, as a surface reads it: whether it is the App (it has a parent), and its
 *  surface (the renderer's object, or the DOM element it is). */
export interface PlanPane { readonly parent: object | null; readonly $surface: unknown }
// (its surface, or for a view drawn as a bare element that element, read when the plan is put to
// use: a row's element may not exist yet when its plan is worked out)
const planPane = (h: Handle): PlanPane => ({
  parent: parentOf[h] >= 0 ? { $surface: null } : null,
  get $surface() { return RD.objectOf?.(h) ?? { element: RD.elementOf?.(h) ?? undefined }; },
});

/** A plan the surface runs as its pane scrolls. Positions are the pane's scroll offsets along
 *  `axis`; between `from` and `to` the sampled values blend in a straight line; outside, the end
 *  values hold. */
export type ScrollPlan =
  | { readonly kind: "stay"; readonly pane: PlanPane; readonly axis: Axis; readonly from: number; readonly to: number; readonly shift0: number; readonly shift1: number }
  | { readonly kind: "change"; readonly pane: PlanPane; readonly axis: Axis; readonly passage: PlanPane | null;
      /** whether the passage is this view or one of its ancestors: its trip through the pane is then
       *  the platform's own view timeline (the view tree says so; the DOM may not hold it yet) */
      readonly passageEncloses: boolean;
      /** the passage's own stretch of the scroll (its "cover" range), when keyed to one */
      readonly passFrom: number; readonly passTo: number;
      readonly from: number; readonly to: number; readonly samples: readonly { at: number; values: Readonly<Record<string, number>> }[];
      readonly owned: readonly string[] };

type Entry = { key: number; values: Readonly<Record<string, number>>; easing: Motion | null };
/** The value each attribute takes along a change, at scroll position `at`. */
function valueAt(entries: readonly Entry[], attr: string, at: number): number | undefined {
  const ks = entries.filter((e) => attr in e.values);
  if (ks.length === 0) return undefined;
  if (at <= ks[0].key) return ks[0].values[attr];
  for (let i = 1; i < ks.length; i++) {
    const a = ks[i - 1], b = ks[i];
    if (at <= b.key) {
      const u = b.key > a.key ? (at - a.key) / (b.key - a.key) : 1;
      const t = b.easing === null ? u : sample(b.easing, Math.min(1, Math.max(0, u)));
      return a.values[attr] + (b.values[attr] - a.values[attr]) * t;
    }
  }
  return ks[ks.length - 1].values[attr];
}

interface Resolved { pane: Handle; axis: Axis; passage: Handle; from: number; to: number; entries: Entry[] }

/** A change's keys as scroll positions, from layout (never the scroll). */
function resolveChange(h: Handle, sv: Extract<ScrollValue, { kind: "changes" }>): Resolved | null {
  const over = sv.over;
  const passage = over !== null && !Array.isArray(over) ? handleOf((over as Passage).view) : -1;
  const axis: Axis = sv.keyed === "scrollX" ? "x" : sv.keyed === "scrollY" ? "y"
    : (over !== null && !Array.isArray(over) && (over as Passage).axis !== null) ? (over as Passage).axis!
    : nearestAxis(passage >= 0 ? passage : h);
  const of = sv.of == null ? -1 : handleOf(sv.of);
  const pane = of >= 0 ? of : paneOf(passage >= 0 ? passage : h, axis);
  if (pane < 0) return null;
  const max = scrollMax(pane, axis);
  if (sv.keyed !== "progress") {
    const entries = sv.entries.map((e) => ({ key: e.key === "end" ? max : e.key as number, values: e.values, easing: e.easing }));
    return { pane, axis, passage: -1, from: entries[0].key, to: entries[entries.length - 1].key, entries };
  }
  let from: number, to: number;
  if (passage >= 0) {
    const start = contentStart(passage, pane, axis);
    from = start - visible(pane, axis);
    to = start + size(passage, axis);
  } else { [from, to] = over as readonly [number, number]; }
  const entries = sv.entries.map((e) => ({ key: from + (to - from) * (e.key as number), values: e.values, easing: e.easing }));
  return { pane, axis, passage, from, to, entries };
}

/** The axis of the nearest pane above `h` that scrolls at all (the App's page included). */
function nearestAxis(h: Handle): Axis {
  for (let a = parentOf[h]; a >= 0; a = parentOf[a]) {
    if (scrollsOn(a, "y")) return "y";
    if (scrollsOn(a, "x")) return "x";
  }
  return "y";
}

/** The section a view that stays stays within: `within`, else the nearest ancestor that lays out
 *  its children. */
function sectionOf(h: Handle, within: unknown): Handle {
  const w = within == null ? -1 : handleOf(within);
  if (w >= 0) return w;
  for (let a = parentOf[h]; a >= 0; a = parentOf[a]) if (layoutMember(a) >= 0) return a;
  return parentOf[h];
}

/** Does an `ignores` stand against its own parent's scroll (a child of the App, or of a pane)? */
function againstOwnPane(h: Handle): boolean {
  const p = parentOf[h];
  return p < 0 || parentOf[p] < 0 || read(p, "scrolls") !== "none";
}

/** A view nested in a pane that ignores the scroll: held over the pane's whole range. */
function holdAllPlan(h: Handle): ScrollPlan | null {
  const axis: Axis = paneOf(h, "y") >= 0 ? "y" : "x";
  const pane = paneOf(h, axis);
  if (pane < 0) return null;
  const max = scrollMax(pane, axis);
  if (max <= 0) return null;
  return { kind: "stay", pane: planPane(pane), axis, from: 0, to: max, shift0: 0, shift1: max };
}

function stayPlan(h: Handle, sv: Extract<ScrollValue, { kind: "stays" }>): ScrollPlan | null {
  const axis: Axis = sv.edge === "top" || sv.edge === "bottom" ? "y" : "x";
  const pane = paneOf(h, axis), sec = sectionOf(h, sv.within);
  if (pane < 0 || sec < 0) return null;
  const start = contentStart(h, pane, axis), len = size(h, axis);
  // (a view held straight in the pane: its section is all the pane scrolls, not the window it shows)
  const secStart = contentStart(sec, pane, axis), secEnd = sec === pane ? scrollMax(pane, axis) + visible(pane, axis) : secStart + size(sec, axis);
  if (sv.edge === "top" || sv.edge === "left") {
    // held at the leading edge from when it reaches it until the section's end arrives
    const from = start - sv.inset, to = secEnd - len - sv.inset;
    if (to <= from) return null;
    return { kind: "stay", pane: planPane(pane), axis, from, to, shift0: 0, shift1: to - from };
  }
  // held at the trailing edge while the section's start has not yet come up to it
  const paneLen = visible(pane, axis);
  const to = start + len - paneLen + sv.inset, from = to - (start - secStart);
  if (to <= from) return null;
  return { kind: "stay", pane: planPane(pane), axis, from, to, shift0: -(start - secStart), shift1: 0 };
}

/** Sample a resolved change into straight-line pieces the surface can run: each stretch between
 *  keys, with its easing, becomes a few straight steps. */
function changePlan(h: Handle, r: Resolved, owned: readonly string[]): ScrollPlan {
  const keys = [...new Set(r.entries.map((e) => e.key))].sort((a, b) => a - b);
  const pts: number[] = [];
  const eased = r.entries.some((e) => e.easing !== null);
  for (let i = 0; i < keys.length; i++) {
    if (i > 0 && eased) for (let s = 1; s < 12; s++) pts.push(keys[i - 1] + (keys[i] - keys[i - 1]) * s / 12);
    pts.push(keys[i]);
  }
  const samples = pts.map((at) => {
    const values: Record<string, number> = {};
    for (const a of owned) { const val = valueAt(r.entries, a, at); if (val !== undefined) values[a] = val; }
    return { at, values };
  });
  let encloses = false
  if (r.passage >= 0) for (let x = h; x >= 0; x = parentOf[x]) if (x === r.passage) { encloses = true; break; }
  return { kind: "change", pane: planPane(r.pane), axis: r.axis, passage: r.passage >= 0 ? planPane(r.passage) : null, passageEncloses: encloses,
    passFrom: r.from, passTo: r.to, from: keys[0], to: keys[keys.length - 1], samples, owned };
}

// ── what a behavior may do where (Declare's own rules, applied) ─────────────────────────────────

const GEOMETRY = ["x", "y", "scale", "scaleX", "scaleY", "rotation"];
const nameOf = (h: Handle): string => tmplOf[h]?.name ?? tmplOf[h]?.cls.name ?? "view";

/** Refuse what would break Declare's rules, with the fix. */
function check(h: Handle, sv: ScrollValue): void {
  if (sv.kind === "changes") {
    const owned = new Set(sv.entries.flatMap((e) => Object.keys(e.values)));
    // a Spring or an Animator moving one of these too would be a second decider
    for (const m of membersOf(h)) {
      const t = tmplOf[m];
      if (t === undefined || !descends(t.cls, "Animator")) continue;
      const a = String(read(m, "attribute") ?? ""), target = read(m, "target");
      if (owned.has(a) && (target == null || handleOf(target) === h))
        throw new DeclareError(`scrollBehavior: ${nameOf(h)}'s ${a} is moved by ${nameOf(m)} and by the scroll: one decides an attribute. Move one of them to a view inside ${nameOf(h)}`);
    }
    const geo = GEOMETRY.filter((a) => owned.has(a));
    if (geo.length === 0) return;
    const p = parentOf[h];
    if (p >= 0 && layoutMember(p) >= 0 && read(h, "ignoreLayout") !== true)
      throw new DeclareError(`scrollBehavior: ${nameOf(h)} is placed by its parent's layout, so the scroll can't ${geo.includes("x") || geo.includes("y") ? "move" : "scale or turn"} it (${geo.join(", ")}): `
        + `give it a view inside it, filling it (width = 100%, height = 100%), and give that view the scroll behavior`);
    // a parent's own sizes land as its install finishes: judged when the settle closes
    afterSettle(() => {
      if (p >= 0 && parentOf[p] >= 0 && alive(h) && (sizedByContent(p, "width") || sizedByContent(p, "height")))
        throw new DeclareError(`scrollBehavior: ${nameOf(h)}'s parent takes its size from its content, so moving ${nameOf(h)} with the scroll would resize it as the page scrolls: give the parent a size of its own`);
    });
  } else if (sv.kind === "stays") {
    const axis: Axis = sv.edge === "top" || sv.edge === "bottom" ? "y" : "x";
    if (paneOf(h, axis) < 0)
      throw new DeclareError(`scrollBehavior: Scroll.stays("${sv.edge}") holds a view at an edge of a pane that scrolls ${axis === "y" ? "down" : "sideways"}, and nothing above ${nameOf(h)} does`);
  }
}

// ── installing a behavior on a view ─────────────────────────────────────────────────────────────

const INSTALLED = new Map<Handle, () => void>();
forgetIn(INSTALLED);

/** A rule that hands `plan()` to `h`'s surface whenever what it reads moves (layout, never the
 *  scroll), and takes it back when undone. */
function handPlan(h: Handle, plan: () => ScrollPlan | null, undo: (() => void)[]): void {
  const id = addInternalRule(h, () => { const p = plan(); untracked(() => { if (shown(h)) RD.setScrollPlan?.(h, p); }); });
  undo.push(() => { retireRule(id); if (shown(h)) RD.setScrollPlan?.(h, null); });
}

/** `scrollBehavior`'s put (classes/view.ts): the behavior installed, the last one undone. It is put
 *  again as the view is shown, so a surface made after the first put is handed it too. */
export function applyScrollBehavior(h: Handle): void {
  INSTALLED.get(h)?.();
  INSTALLED.delete(h);
  const sv = (read(h, "scrollBehavior") ?? FOLLOWS) as ScrollValue;
  if (sv.kind === "follows") return;
  check(h, sv);
  const undo: (() => void)[] = [];
  const onTop = (sv.kind === "ignores" || sv.kind === "stays") && sv.onTop;
  if (onTop) {
    ON_TOP.add(h);
    frontMoved(parentOf[h]);
    undo.push(() => { ON_TOP.delete(h); if (shown(h)) RD.setOnTop?.(h, false); frontMoved(parentOf[h]); });
  }
  if (sv.kind === "ignores" && againstOwnPane(h)) {
    // a child of the App or of a pane: held by the frame, and no part of the scroll range
    write(h, "ignoreScroll", true);
    undo.push(() => { if (alive(h)) write(h, "ignoreScroll", false); });
  } else if (sv.kind === "ignores") {
    // nested deeper: it stands where it is at scroll 0 — the pane's whole scroll cancelled
    handPlan(h, () => holdAllPlan(h), undo);
  } else if (sv.kind === "stays") {
    handPlan(h, () => stayPlan(h, sv), undo);
  } else if (sv.kind === "changes") {
    const owned = [...new Set(sv.entries.flatMap((e) => Object.keys(e.values)))];
    // the program's values: each attribute it names, from the last reported scroll; what set the
    // attribute before waits while the behavior stands
    for (const attr of owned) {
      const base = ruleComputing(h, attr);
      const had = base < 0 ? read(h, attr) : undefined;
      if (base >= 0) holdRule(base);
      const id = addInternalRule(h, () => {
        const r = resolveChange(h, sv);
        const n = r === null ? undefined : valueAt(r.entries, attr, scrollOf(r.pane, r.axis));
        if (n !== undefined) untracked(() => write(h, attr, n));
      });
      undo.push(() => { retireRule(id); if (base >= 0) releaseRule(base, true); else if (alive(h)) write(h, attr, had); });
    }
    // what the surface runs: from layout alone, so rebuilt only when layout moves
    handPlan(h, () => { const r = resolveChange(h, sv); return r === null ? null : changePlan(h, r, owned); }, undo);
  }
  if (undo.length > 0) INSTALLED.set(h, () => { for (const u of undo.reverse()) u(); });
}
