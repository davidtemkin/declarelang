// The `Scroll` value: what a view's `scrollBehavior` holds (scroll-behavior.ts
// installs it). Dependency-free, so expr.ts can put the builders in every
// `{ }` body: `Scroll.follows`, `Scroll.ignores()`, `Scroll.stays("top")`,
// `Scroll.changes([...])`, `Scroll.passage(v)`.

import { motionToken } from "./easing.js";
import { FOLLOWS, IGNORES } from "./scroll-token.js";
import type { Motion } from "./animate.js";

/** A view, as these values hold one (checked by shape: this module sits below view.ts). */
type View = { readonly $surface: unknown };
const isView = (o: unknown): o is View => typeof o === "object" && o !== null && "$surface" in o;

export type Edge = "top" | "bottom" | "left" | "right";
export type Axis = "x" | "y";

/** What `Scroll.passage(v)` describes: v's trip through its pane. */
export interface Passage { readonly kind: "passage"; readonly view: View; readonly axis: Axis | null }

export interface Entry {
  readonly key: number | "end";
  readonly values: Readonly<Record<string, number>>;
  readonly easing: Motion | null;
}

export type ScrollValue =
  | { readonly kind: "follows" }
  | { readonly kind: "ignores"; readonly onTop: boolean }
  | { readonly kind: "stays"; readonly edge: Edge; readonly within: View | null; readonly inset: number; readonly onTop: boolean }
  | { readonly kind: "changes"; readonly keyed: "scrollY" | "scrollX" | "progress"; readonly entries: readonly Entry[];
      readonly of: View | null; readonly over: Passage | readonly [number, number] | null };

/** The attributes a change may set: where a view is drawn, and how strongly. */
const CHANGE_ATTRS = ["x", "y", "scale", "scaleX", "scaleY", "rotation", "opacity"] as const;
const ATTR_SET = new Set<string>(CHANGE_ATTRS);

function fail(msg: string): never { throw new Error(`Scroll: ${msg}`); }

function optRecord(o: unknown, allowed: readonly string[], what: string): Record<string, unknown> {
  if (o === undefined || o === null) return {};
  if (typeof o !== "object" || Array.isArray(o)) fail(`${what} takes its options as a record, { ${allowed.join(", ")} }`);
  for (const k of Object.keys(o as object)) if (!allowed.includes(k)) fail(`${what} has no option '${k}' — it takes ${allowed.map((a) => `'${a}'`).join(", ")}`);
  return o as Record<string, unknown>;
}

function curveOf(c: unknown): Motion | null {
  if (c === undefined || c === null) return null;
  if (typeof c === "string") return motionToken(c) ?? fail(`'${c}' is not an easing`);
  return c as Motion;
}

/** The `Scroll` builders, in scope in every `{ }` body (expr.ts). */
export const ScrollBuilders = Object.freeze({
  follows: FOLLOWS,
  ignores(options?: unknown): ScrollValue {
    const o = optRecord(options, ["onTop"], "Scroll.ignores");
    return o.onTop === false ? Object.freeze({ kind: "ignores", onTop: false }) : IGNORES;
  },
  stays(edge: unknown, options?: unknown): ScrollValue {
    if (edge !== "top" && edge !== "bottom" && edge !== "left" && edge !== "right") fail(`Scroll.stays takes the edge it stays at: "top", "bottom", "left" or "right"`);
    const o = optRecord(options, ["within", "inset", "onTop"], "Scroll.stays");
    if (o.within !== undefined && o.within !== null && !isView(o.within)) fail(`'within' is the view it stays within, an ancestor`);
    const inset = o.inset === undefined ? 0 : Number(o.inset);
    if (!Number.isFinite(inset)) fail(`'inset' is a number of pixels`);
    return Object.freeze({ kind: "stays", edge, within: (o.within as View | undefined) ?? null, inset, onTop: o.onTop !== false });
  },
  changes(entries: unknown, options?: unknown): ScrollValue {
    const o = optRecord(options, ["of", "over"], "Scroll.changes");
    if (!Array.isArray(entries) || entries.length === 0) fail(`Scroll.changes takes a list of entries, each pairing a scroll position with values: [{ scrollY: 0, y: 40 }, { scrollY: 120, y: 6 }]`);
    const over = o.over === undefined || o.over === null ? null : o.over as Passage | readonly [number, number];
    if (over !== null && !((over as Passage).kind === "passage" || (Array.isArray(over) && over.length === 2 && over.every((n) => typeof n === "number"))))
      fail(`'over' is a passage, Scroll.passage(v), or two scroll positions, [0, 400]`);
    if (o.of !== undefined && o.of !== null && !isView(o.of)) fail(`'of' is the pane whose scroll it follows`);
    let keyed: "scrollY" | "scrollX" | "progress" | null = null;
    const out: Entry[] = [];
    let last = -Infinity;
    for (const e of entries as unknown[]) {
      if (typeof e !== "object" || e === null) fail(`each entry is a record: { scrollY: 120, y: 6 }`);
      const r = e as Record<string, unknown>;
      const keys = ["scrollY", "scrollX", "progress"].filter((k) => k in r);
      if (keys.length !== 1) fail(`each entry names one position: scrollY, scrollX, or progress (with 'over')`);
      const k = keys[0] as "scrollY" | "scrollX" | "progress";
      if (keyed !== null && k !== keyed) fail(`a change uses one kind of key: these entries mix ${keyed} and ${k}`);
      keyed = k;
      const raw = r[k];
      const key = raw === "end" && k !== "progress" ? "end" as const : Number(raw);
      if (key !== "end" && !Number.isFinite(key)) fail(`${k} is a number${k === "progress" ? " from 0 to 1" : ` of pixels, or "end"`}`);
      if (key !== "end") { if (key < last) fail(`entries are listed in increasing order: ${key} comes after ${last}`); last = key; }
      else last = Infinity;
      const values: Record<string, number> = {};
      for (const [name, v] of Object.entries(r)) {
        if (name === k || name === "easing") continue;
        if (!ATTR_SET.has(name)) fail(`an entry sets ${CHANGE_ATTRS.join(", ")}; '${name}' is not one of them (other looks are constraints reading scrollY)`);
        const n = Number(v);
        if (!Number.isFinite(n)) fail(`'${name}' is a number`);
        values[name] = n;
      }
      out.push(Object.freeze({ key, values: Object.freeze(values), easing: curveOf(r.easing) }));
    }
    if (keyed === "progress" && over === null) fail(`progress entries need 'over': a passage, Scroll.passage(v), or two scroll positions`);
    if (keyed !== "progress" && over !== null) fail(`'over' goes with progress entries; these are keyed by ${keyed}`);
    return Object.freeze({ kind: "changes", keyed: keyed!, entries: Object.freeze(out), of: (o.of as View | undefined) ?? null, over });
  },
  passage(v: unknown, axis?: unknown): Passage {
    if (!isView(v)) fail(`Scroll.passage takes the view whose trip through its pane it describes`);
    if (axis !== undefined && axis !== "x" && axis !== "y") fail(`the axis is "x" or "y"`);
    return Object.freeze({ kind: "passage", view: v, axis: (axis as Axis | undefined) ?? null });
  },
});
