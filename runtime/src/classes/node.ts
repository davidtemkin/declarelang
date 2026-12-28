// classes/node — Node, the base of every class: what any instance has, view or not.
//
// A Node is a member of the tree with no box: a data source, an animator, a service. Its two
// attributes are about data: `datapath` (the records it and its children show — the template's
// datapath, template.ts, not a slot) and `trackChanges` (the attributes whose changes it reports
// to `onChange`).
//
// Its methods are what every instance answers to script code: waiting (`afterDelay`, `afterSettle`
// — each belongs to the instance that asked, and is dropped if it is discarded first), going
// (`discard`), and reading what its region provides (`$provided`, the compiler's form of
// `provided(…)`).
//
//   PENDING[h]   the waits `h` asked for, each cancelled if `h` is discarded first

import { formulaRefuses, aboveOrDefault } from "../engine/values.js";
import { defineClass } from "../engine/describe.js";
import { afterSettle as atSettleClose, noteOrigin } from "../reactive.js";
import { alive, onForget, type Handle } from "../engine/store.js";
import { providedAt, providedHere, FACE } from "../engine/provide.js";
import { inMethod, ownRecord, rowCursor } from "../engine/data.js";
import { rowIndexOf } from "../engine/replicate.js";
import { toCursor } from "../data.js";
import { adjusted } from "../engine/adjust.js";
import { faceOf } from "../engine/theme-face.js";
const NOT_PROVIDED: unique symbol = Symbol("not provided");
import { discard as discardInstance } from "../engine/build.js";
import { timeHost } from "../wallclock.js";

const PENDING: (Set<() => void> | undefined)[] = [];
const pendingOf = (h: Handle): Set<() => void> => (PENDING[h] ??= new Set());
/** How many waits `h` has outstanding (the profiler: what keeps a program from settling). */
export const waitsOfHandle = (h: Handle): number => PENDING[h]?.size ?? 0;
onForget((h) => { const p = PENDING[h]; if (p !== undefined) { PENDING[h] = undefined; for (const c of [...p]) c(); } });

/** Run `fn` after `ms`, as `h`'s: dropped if `h` is discarded first. Waits for the next frame
 *  before it starts counting (main's node.ts: a delay asked during a build counts from the frame
 *  that shows it). */
function afterDelay(h: Handle, ms: number, fn: () => void): { cancel(): void } {
  if (!alive(h)) return { cancel: () => {} };
  const host = timeHost();
  const due = host.now() + Math.max(0, Number(ms) || 0);
  let frame: unknown = null, timer: unknown = null, done = false;
  const cancel = (): void => {
    if (done) return;
    done = true;
    PENDING[h]?.delete(cancel);
    if (frame !== null) (host.cancelFrame ?? host.clearTimeout)(frame);
    if (timer !== null) host.clearTimeout(timer);
  };
  const fire = (): void => {
    if (done) return;
    done = true;
    PENDING[h]?.delete(cancel);
    noteOrigin("afterDelay", null);
    fn();
  };
  pendingOf(h).add(cancel);
  const afterFrame = (): void => { frame = null; if (!done) timer = host.setTimeout(fire, Math.max(0, due - host.now())); };
  frame = host.frame !== undefined ? host.frame(afterFrame) : host.setTimeout(afterFrame, 0);
  return { cancel };
}

/** Run `fn` at the close of the current settle, as `h`'s: dropped if `h` is discarded first. */
function afterSettle(h: Handle, fn: () => void): void {
  if (!alive(h)) return;
  let done = false;
  const cancel = (): void => { if (!done) { done = true; PENDING[h]?.delete(cancel); } };
  pendingOf(h).add(cancel);
  atSettleClose(() => { if (done) return; done = true; PENDING[h]?.delete(cancel); inMethod(fn); });   // (the program's code, as a handler is)
}


/** `@name` (style.md Part V.3): the value in force at `h` — its own provision or declared
 *  attribute, else the nearest above it; undefined where nothing provides it (the theme always has
 *  a value: the App's). */
function $at(h: Handle, name: string): unknown {
  return providedHere(h, name);
}
/** `@name` in the definition of `name` itself: the value from above `h`. */
function $above(h: Handle, name: string): unknown {
  return aboveOrDefault(h, name);
}

/** `providedTextStyle(overrides)`: the face its region provides here (tracked), with `overrides`
 *  laid over it — what a program measures text it draws in (`measureText("Hg", providedTextStyle())`). */
function providedTextStyle(h: Handle, overrides?: Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const theme = providedHere(h, "theme"), system = providedAt(h, "systemText", false) === true;
  for (const [name, def] of FACE) {
    const v = providedAt(h, name, NOT_PROVIDED);
    out[name] = v !== NOT_PROVIDED ? v : faceOf(theme, name, "body", system) ?? def;
  }
  if (overrides != null) for (const k of Object.keys(overrides)) out[k] = overrides[k];
  return out;
}

/** The cursor to the record `h` stands on itself, or null (a record in no dataset — one computed
 *  in place — has no place to name: null too). */
function cursorHere(h: Handle): unknown {
  const r = ownRecord(h);
  if (r === null || typeof r !== "object") return null;
  // (a row: its list's array and its index — engine/data.ts rowCursor; else its record found)
  const row = rowCursor(h, r, rowIndexOf(h));
  if (row !== undefined) return row;
  try { return toCursor(r, "datapath"); } catch { return null; }
}

export const Node = defineClass("Node", null, {
  family: "node",
  attrs: {
    // the values it reports: each change, at its settle's close, to its onChange (engine/facts.ts goLive)
    trackChanges: { def: Object.freeze([]), kind: "value" },
    // where it stands itself (a row's record, its datapath's), as main's: a cursor — the dataset and
    // the path in it — or null: it shows its ancestor's
    datapath: { def: null, kind: "value", readOnly: true, get: cursorHere },
  },
  methods: {
    afterDelay: afterDelay as never,
    afterSettle: afterSettle as never,
    discard: ((h: Handle) => { if (!formulaRefuses("discard")) discardInstance(h); }) as never,
    $at: $at as never,
    $adjusted: ((_h: Handle, theme: unknown, changes: Record<string, unknown> | null) => adjusted(theme, changes)) as never,
    $above: $above as never,
    providedTextStyle: providedTextStyle as never,
  },
});
