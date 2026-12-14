// engine/inspect-service — the `Inspect` service the Inspector's program reads (main's
// inspect-service.ts: the same calls, the same answers), over the engine: the subject's page bridge
// (engine/bridge.ts) for what a tool asks of a program, and the facades for its tree and its
// geometry. The Inspector itself is a program on the same engine, beside the subject (browser/
// inspector-boot.js); its bodies find `Inspect` in their scope.
//
// The subject is named before the Inspector's first settle (setEngineInspectionTarget): its rules
// read the subject on their very first run. `origin` is where the subject's root sits in the
// Inspector's frame (zero for a page's program; an island's box, read live, for a tenant).

import type { Node } from "../view-types.js";
import { isView as isViewFact, authoredNameOf } from "../view-facts.js";
import { pathOf, indexStep } from "../node-path.js";
import { rootFrameBox, type InteractionView } from "../interaction.js";
import { declareName } from "../declare-name.js";
import { compileExpr } from "../expr.js";
import { afterSettle, untracked } from "../reactive.js";
import { show, type EvalResult } from "../evaluate-core.js";
import { DeclareError } from "../errors.js";
import { engineBridge } from "./bridge.js";
import { handleOf } from "./objects.js";
import { ruleComputing } from "./rules.js";
import { recordOf } from "./data.js";
import { tmplOf } from "./store.js";

type Origin = () => { x: number; y: number };
const ZERO: Origin = () => ({ x: 0, y: 0 });
let TARGET: Node | null = null;
let ORIGIN: Origin = ZERO;
let B: ReturnType<typeof engineBridge> | null = null;

/** Name the subject (an engine program's root object), and where it sits in the Inspector's frame. */
export function setEngineInspectionTarget(app: object | null, origin: Origin = ZERO): void {
  TARGET = app as Node | null;
  ORIGIN = origin;
  B = app === null ? null : engineBridge(app);
}

const need = (): Node => { if (TARGET === null) throw new DeclareError("Inspect: no subject app is attached"); return TARGET; };
const bridge = (): ReturnType<typeof engineBridge> => { need(); return B!; };
const find = (path: string): Node | null => (bridge().find as (p: string) => Node | null)(path);
const kindName = (n: Node): string => declareName(n);
const pathOfNode = (n: Node): string => pathOf(need() as never, n as never);

export interface TreeRow {
  path: string; name: string; kind: string; depth: number;
  hasKids: boolean; visible: boolean; constrained: boolean; motion: boolean;
}

/** The subject's view tree as rows, descending only into `open` paths (the Tree pane). The two
 *  badges are asked cheaply: any rule of its own; a motion child. */
function rows(n: Node, open: Record<string, boolean>, depth: number, path: string, out: TreeRow[]): void {
  const h = handleOf(n), t = h >= 0 ? tmplOf[h] : undefined;
  const constrained = t !== undefined && (t.rules.length > 0 || Object.keys(t.cls.attrs).some((a) => ruleComputing(h, a) >= 0 && !a.startsWith("$")));
  let motion = false, kidCount = 0;
  for (const c of n.children as unknown as Node[]) {
    if (isViewFact(c)) kidCount++;
    const cn = declareName(c);
    if (!motion && (cn === "Spring" || cn === "Animator" || cn === "AnimatorGroup")) motion = true;
  }
  out.push({ path, name: authoredNameOf(n) ?? "", kind: kindName(n), depth, hasKids: kidCount > 0,
    visible: isViewFact(n) ? (n as unknown as { visible: boolean }).visible !== false : true, constrained, motion });
  if (open[path] !== true) return;
  for (const c of n.children as unknown as Node[]) {
    if (!isViewFact(c)) continue;
    rows(c, open, depth + 1, `${path}.${authoredNameOf(c) ?? indexStep(n as never, c as never)}`, out);
  }
}
let lastRows: TreeRow[] = [];
let lastRowsSig = "";

/** The record a view's `:field` reads land in (its own datapath's, or an ancestor's). */
const recordAt = (n: Node): unknown => { const h = handleOf(n); return h < 0 ? undefined : untracked(() => recordOf(h)) ?? undefined; };

/** A value one level open (main's expandValue): a record's fields, a list's members, a view by name. */
type Slice = { kind: string; text: string; rows?: { key: string; text: string; kind: string; open: boolean }[] };
function sliceOf(v: unknown): Slice {
  if (v === null || typeof v !== "object") return { kind: "primitive", text: show(v) };
  if (isViewFact(v)) return { kind: "view", text: kindName(v as Node) };
  const entries: [string, unknown][] = Array.isArray(v) ? v.slice(0, 200).map((x, i) => [String(i), x]) : Object.entries(v as Record<string, unknown>).slice(0, 200);
  return {
    kind: Array.isArray(v) ? "array" : "record",
    text: Array.isArray(v) ? `array[${v.length}]` : "{ }",
    rows: entries.map(([k, x]) => {
      const kind = x === null || typeof x !== "object" ? "primitive" : isViewFact(x) ? "view" : Array.isArray(x) ? "array" : "record";
      return { key: k, kind, open: kind === "array" || kind === "record",
        text: kind === "array" ? `array[${(x as unknown[]).length}]` : kind === "record" ? "{ }" : kind === "view" ? kindName(x as Node) : show(x) };
    }),
  };
}

export const EngineInspect = {
  ready: (): boolean => TARGET !== null,
  /** Flattened tree rows honouring the caller's open set — memoised on their content: the same
   *  rows answer the identical array, so the list over them does not rebuild. */
  rows: (open: Record<string, boolean>): TreeRow[] => {
    const out: TreeRow[] = [];
    rows(need(), open ?? {}, 0, "app", out);
    const sig = JSON.stringify(out);
    if (sig === lastRowsSig) return lastRows;
    lastRowsSig = sig; lastRows = out;
    return out;
  },
  node: (path: string) => (bridge().inspect as (p: string) => unknown)(path),
  kindOf: (path: string): string => { const n = find(path); return n === null ? "" : kindName(n); },
  slots: (path: string) => (bridge().slots as (p: string) => unknown)(path),
  explain: (path: string, attr: string) => (bridge().explain as (p: string, a: string) => unknown)(path, attr),
  /** The current value of one of a rule's read paths, resolved against the node. */
  depValue: (path: string, readPath: string): string => {
    const n = find(path);
    if (n === null) return "";
    const c = compileExpr(readPath);
    if ("error" in c) return "";
    try { return show(c.fn.call(n, (n as unknown as { parent: unknown }).parent, (n as unknown as { classroot?: unknown }).classroot ?? null)); } catch { return "—"; }
  },
  /** Does a read path name a view? Then the Why pane can offer to outline it. */
  depTargetPath: (path: string, readPath: string): string => {
    const n = find(path);
    if (n === null) return "";
    const c = compileExpr(readPath.replace(/\.[A-Za-z0-9_$]+$/, ""));
    if ("error" in c) return "";
    try { const v = c.fn.call(n, (n as unknown as { parent: unknown }).parent, (n as unknown as { classroot?: unknown }).classroot ?? null); return isViewFact(v) ? pathOfNode(v as Node) : ""; } catch { return ""; }
  },
  expand: (path: string, attr: string, trail: readonly string[]): Slice => {
    const n = find(path);
    if (n === null) return { kind: "primitive", text: "" };
    let v: unknown = (n as unknown as Record<string, unknown>)[attr];
    for (const k of trail) v = v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
    return sliceOf(v);
  },
  dependents: (_attr: string): unknown[] => [],
  rect: (path: string) => {
    const n = find(path);
    if (n === null || !isViewFact(n)) return null;
    const b = rootFrameBox(n as unknown as InteractionView), o = ORIGIN();
    return { x: b.x + o.x, y: b.y + o.y, width: b.width, height: b.height };
  },
  at: (x: number, y: number): string => {
    const o = ORIGIN();
    const v = (bridge().at as (x: number, y: number, p: boolean) => { path: string } | null)(x - o.x, y - o.y, true);
    return v === null ? "" : v.path;
  },
  explainHit: (x: number, y: number, pierce = false) => { const o = ORIGIN(); return (bridge().explainHit as (x: number, y: number, p: boolean) => unknown)(x - o.x, y - o.y, pierce); },
  stats: () => (bridge().stats as () => unknown)(),
  /** The wake trace, read against the subject. */
  trace: {
    start: (cap = 64): void => (bridge().trace as { start(c: number): void }).start(cap),
    stop: (): void => (bridge().trace as { stop(): void }).stop(),
    clear: (): void => (bridge().trace as { clear(): void }).clear(),
    active: (): boolean => (B?.trace as { active?: () => boolean } | undefined)?.active?.() ?? false,
    read: (): unknown => (bridge().trace as { read(): unknown }).read(),
    text: (): string => (bridge().trace as { text(): string }).text(),
  },
  /** The profiler, recording the subject's turns (after the settle the press opens, so the
   *  Inspector's own answer to it is not recorded); `stop` answers the report as text. */
  profile: {
    start: (why = true): void => { const p = bridge().profile as { start(o: object): void }; afterSettle(() => p.start({ why, only: need() })); },
    stop: (): string => { const p = bridge().profile as { stop(): void; measureDrawings(): void; text(): string }; p.stop(); p.measureDrawings(); return p.text(); },
    active: (): boolean => (B?.profile as { active?: () => boolean } | undefined)?.active?.() ?? false,
  },
  hasData: (path: string): boolean => { const n = find(path); return n !== null && recordAt(n) !== undefined; },
  dataKeys: (path: string): string[] => {
    const n = find(path), r = n === null ? undefined : recordAt(n);
    if (r === null || r === undefined || typeof r !== "object") return [];
    return Array.isArray(r) ? r.map((_, i) => String(i)) : Object.keys(r as Record<string, unknown>);
  },
  dataRows: (path: string): { key: string; text: string; kind: string; open: boolean }[] => {
    const n = find(path), r = n === null ? undefined : recordAt(n);
    if (r === null || r === undefined || typeof r !== "object") return [];
    return sliceOf(r).rows ?? [];
  },
  dataPreview: (path: string): string => { const n = find(path), r = n === null ? undefined : recordAt(n); try { return r === undefined ? "" : JSON.stringify(r) ?? ""; } catch { return ""; } },
  evaluate: (path: string, src: string): EvalResult => (bridge().evaluate as (p: string, s: string) => EvalResult)(path, src),
  get clock(): unknown { return bridge().clock; },
};
