// engine/bridge — `__declare`, the program's answers to a tool or a test: the same verbs, the same
// JSON, as main's (inspect.ts bridgeFor), over the engine's views. What answers alike on every
// runtime is bridge-core.ts's (finding a view, a path that names two, the hit walk's and the key
// walk's reasons, a value made safe to cross); what reads the engine's own state is here.
//
//   find(path), inspect(path?), ambiguity(path), pathOf(view), rootPoint(path, x, y)
//   at(x, y, pierce?), pressAt(x, y), explainHit(x, y, pierce?), explainKey(key), scrollHeld(path)
//   semantics(path?, asData?), announced(), reveal(el), freshClick()
//   moving(findable?), clock, stats(), help(), build, evaluate(path, src)
//
//   explain(path, attr), slots(path), bootCheck(opts)
//
//   trace (the wake trace: start, read, text, stop, clear)
//
//   profile (the profiler: start, stop, report, text, viewOf), metrics() (RuntimeMetrics' page report)
//
// NOT YET (engine.md, the tooling tier): expand, dependents, stale — each answers so when asked, naming itself, rather than
// being absent.

import type { Node } from "../view-types.js";
import type { View } from "../view-types.js";
import { pathOf, indexStep } from "../node-path.js";
import { authoredNameOf, drawn, isView as isViewFact, isNode as isNodeFact } from "../view-facts.js";
import { hitAt, pressAt, rootTransform, rootFrameOrigin, rootFrameBox, type InteractionView } from "../interaction.js";
import { apply as applyAffine } from "../affine.js";
import { freshClick } from "../input.js";
import { reveal } from "../focus.js";
import { semanticTree, formatSemantics } from "../semantics.js";
import { Accessibility } from "../accessibility-service.js";
import { scrollHeldFor } from "../outside.js";
import { sharedClock } from "../animate.js";
import { declareName } from "../declare-name.js";
import { clock } from "../driven-clock.js";
import { find, ambiguity, lookupBlind, pathArgIs, safeAttr, intersectBox, explainHit, explainKey, BRIDGE_HELP } from "../bridge-core.js";
import { tmplOf, kids, alive, type Handle } from "./store.js";
import { handleOf, objectOf } from "./objects.js";
import { ruleComputing } from "./rules.js";
import { fromParent, programSet } from "./setter.js";
import { RD, shown } from "./host.js";
import { evaluateWith, type EvalRuntime } from "../evaluate-core.js";
import { compileTyped } from "../expr.js";
import { untracked } from "../reactive.js";
import { recordOf, isRecordCell } from "./data.js";
import { factOfCell } from "./visibility.js";
import { paintsOf } from "../paints-of.js";
import { retireRule, bindOverride, ruleInfo, markLive } from "./rules.js";
import { build, realize, membersOf } from "./build.js";
import { addChild } from "./replicate.js";
import { templateOfElement } from "./boot.js";
import { rootOf, croot, parentOf, MADE_CLASSES, cellHandle, cellAttr, heldCellsOf } from "./store.js";
import { startTrace, stopTrace, clearTrace, tracing, traceText, readTraceWith, nameCellsWith, type TraceNaming, type RuleName } from "../wake-trace-core.js";
import { startProfileWith, stopProfile, profiling, clearProfile, profileReport, profileText, measureDrawings, type ProfileRuntime, type ProfRule, type ProfileReport } from "../profile-core.js";
import { setEngineRuleDescriber, kernel, type EngineRuleDesc } from "../reactive.js";
import { waitsOfHandle } from "../classes/node.js";
import { cellOf, constCellOf } from "./values.js";
import { bootCheckWith, type CheckRuntime, type BootCheckOptions } from "../boot-check-core.js";
import { descends } from "./describe.js";
import { write, ownerOfCell, attrOfCell, setWriteNoter } from "./values.js";
import { noteWrite } from "../reactive.js";
import { pageReport } from "../runtime-metrics-core.js";
import { contentBox } from "../classes/view.js";
import { emptyContainerMessage } from "../errors.js";
import type { Element as DeclareElement } from "../parser.js";
import type { Template } from "./template.js";
import { sizedByRun } from "./stack-pass.js";
import { nameDataCells, type Dataset } from "../data.js";
import { slotTaken } from "./place-pass.js";

const kindName = (n: Node): string => declareName(n);

/** What a node holds of its own — written where it is declared, computed by a rule, or written by
 *  script (main's ownValues): the overlay over its class's defaults. */
function ownValues(h: Handle): Record<string, unknown> {
  const t = tmplOf[h]!, o = objectOf(h) as unknown as Record<string, unknown>, out: Record<string, unknown> = {};
  for (const name of Object.keys(t.cls.attrs)) {
    if (name.startsWith("$")) continue;
    if (t.written.has(name) || ruleComputing(h, name) >= 0 || programSet(h, name)) out[name] = o[name];
  }
  return out;
}

/** The subtree as data (main's inspect: the same fields). */
function inspectNode(node: Node, path: string): Record<string, unknown> {
  const h = handleOf(node);
  const v = isViewFact(node) ? (node as unknown as InteractionView & { x: number; y: number; width: number; height: number; visible: boolean }) : null;
  let rootX = 0, rootY = 0, rootWidth = 0, rootHeight = 0;
  if (v !== null) {
    const o = rootFrameOrigin(v); rootX = o.x; rootY = o.y;
    const b = rootFrameBox(v); rootWidth = b.width; rootHeight = b.height;
  }
  let shown = true;
  for (let n: Node | null = node; n !== null; n = n.parent) if (isViewFact(n) && !drawn(n as unknown as { visible: boolean })) { shown = false; break; }
  let inView = shown && v !== null;
  if (inView) {
    let box = rootFrameBox(v!) as { x: number; y: number; width: number; height: number };
    let child = v as InteractionView;
    for (let p = child.parent; isViewFact(p) && box.width > 0 && box.height > 0; child = p as unknown as InteractionView, p = child.parent) {
      const pv = p as unknown as InteractionView;
      const clipsChild = pv.scrolls !== "none" || pv.parent === null || (pv.clip !== null && pv.clip !== false && pv.clip !== "" && !child.ignoreClip);
      if (clipsChild) box = intersectBox(box, rootFrameBox(pv));
    }
    inView = box.width > 0 && box.height > 0;
  }
  const out: Record<string, unknown> = {
    kind: kindName(node), name: authoredNameOf(node), path,
    x: v?.x ?? 0, y: v?.y ?? 0, width: v?.width ?? 0, height: v?.height ?? 0,
    rootX, rootY, rootWidth, rootHeight,
    visible: v?.visible ?? true, shown, inView,
    attrs: safeAttr(h >= 0 ? ownValues(h) : {}) as Record<string, unknown>,
    children: (node.children as unknown as Node[]).map((c) => inspectNode(c, `${path}.${authoredNameOf(c) ?? indexStep(node, c)}`)),
  };
  const text = (node as unknown as { text?: unknown }).text;
  if (typeof text === "string" && text !== "") out.text = text;
  return out;
}

/** The view an element of the page is drawn for: its own, or the nearest one holding it. */
function viewOfElement(root: Handle, el: Element | null): Handle {
  if (el === null || RD?.elementOf === undefined) return -1;
  const byEl = new Map<Element, Handle>();
  const walk = (h: Handle): void => {
    const e = RD.elementOf!(h);
    if (e !== null) byEl.set(e, h);
    for (const k of kids[h] ?? []) if (k >= 0 && alive(k) && tmplOf[k]!.cls.family === "view") walk(k);
  };
  walk(root);
  for (let cur: Element | null = el; cur !== null; cur = cur.parentElement) { const h = byEl.get(cur); if (h !== undefined) return h; }
  return -1;
}

/** The finite motion in flight now, named by what it moves and where (main's motionInFlight). */
function moving(root: Node, findable: boolean): string[] {
  const out: string[] = [];
  for (const t of sharedClock.tickersNow()) {
    if ((t as { perpetual?: boolean }).perpetual === true) continue;
    const hs = (t as { $moving?: () => Handle[] }).$moving?.() ?? [];
    if (hs.length === 0) { out.push("motion"); continue; }
    for (const h of hs) {
      if (!alive(h)) continue;
      const m = objectOf(h) as unknown as { parent: Node | null; attribute?: unknown };
      const owner = m.parent;
      if (findable && owner !== null && lookupBlind(owner)) continue;
      const attr = typeof m.attribute === "string" && m.attribute !== "" ? ` (${m.attribute})` : "";
      let where = "";
      if (owner !== null) {
        // (an owner with no name of its own is said by its place and its class: "app.1, a FocusRing")
        try { const at = pathOf(root as never, owner as never); where = ` on ${at}${/\.\d+$/.test(at) ? `, a ${kindName(owner)}` : ""}`; } catch { where = ` on a ${kindName(owner)}`; }
      }
      out.push(`${kindName(m as unknown as Node)}${attr}${where}`);
    }
  }
  return out;
}

/** The engine's side of evaluate (evaluate-core.ts). */
const ENGINE_EVAL: EvalRuntime = {
  find: (root, path) => find(root, path),
  isView: (v) => isViewFact(v),
  hasCursor: (node) => untracked(() => recordOf(handleOf(node))) != null,
  cursorRecord: (node) => untracked(() => recordOf(handleOf(node))) ?? undefined,
  held: (node, attr) => ruleComputing(handleOf(node), attr) >= 0,
  bind: (node, attr, src, _classroot) => {
    const h = handleOf(node);
    const c = compileTyped(src);
    if ("error" in c) throw new Error(c.error);
    // (what computed it is replaced: the point of typing one)
    const was = ruleComputing(h, attr);
    if (was >= 0) retireRule(was);
    markLive(bindOverride(h, { attr, kind: "body", fn: c.fn as never, outer: false, yielding: false, pos: { line: 0, col: 0 } as never }, croot[h] >= 0 ? croot[h]! : h));
  },
  addView: (_app, el, into) => {
    const h = handleOf(into);
    const k = build(templateOfElement(el as DeclareElement, rootOf(h)), h, rootOf(h));
    addChild(h, k);
    if (shown(h)) realize(k, null);
    return objectOf(k) as unknown as Node;
  },
};

/** Why a slot holds what it does (main's explain: the same fields). */
export function explain(node: Node, attr: string): Record<string, unknown> {
  const h = handleOf(node), t = tmplOf[h]!;
  if (!(attr in (node as object)) && t.cls.attrs[attr] === undefined) {
    const q = attr.toLowerCase();
    const prefix = (a: string, b: string): number => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
    const near = Object.keys(t.cls.attrs).filter((k) => { const c = k.toLowerCase(); return !k.startsWith("$") && (c.includes(q) || q.includes(c) || prefix(c, q) >= 3); });
    return { attr, value: undefined, set: false, constraint: null, spring: null,
      error: `no attribute '${attr}' on ${kindName(node)}${near.length > 0 ? ` — did you mean ${near.slice(0, 3).map((n) => `'${n}'`).join(", ")}?` : ""}` };
  }
  const value = (node as unknown as Record<string, unknown>)[attr];
  const id = ruleComputing(h, attr);
  let constraint: Record<string, unknown> | null = null;
  // a place or a size its parent's layout gives it (not one it states): the layout's
  if (id < 0 && (attr === "x" || attr === "y" || attr === "width" || attr === "height") && !t.atSite.has(attr) && !programSet(h, attr)) {
    const layout = (node as unknown as { parent: { layout?: unknown } | null }).parent?.layout;
    if (layout != null && layout !== undefined) constraint = { label: `${kindName(node)}.${attr}`, static: false, live: false, deps: null, writer: declareName(layout as object), source: null, pos: null };
  }
  if (id >= 0) {
    const r = ruleInfo(id), spec = r.spec;
    const src = spec !== null && (spec.kind === "body" || spec.kind === "default") ? spec.src ?? null
      : spec?.kind === "path" ? ":" + spec.path : spec?.kind === "percent" ? `${spec.percent}%` : spec?.kind === "align" ? spec.align : null;
    const pos = spec !== null && spec.pos !== undefined && spec.pos !== null ? { line: (spec.pos as { line: number }).line, col: (spec.pos as { col: number }).col, ...((spec.pos as { file?: string }).file ? { file: (spec.pos as { file?: string }).file } : {}) } : null;
    // what it reads: the compiler's read-paths it was wired by, or — a rule that finds its reads as
    // it runs — the slots and data regions its last run read (main's explain)
    const wired = spec !== null && (spec.kind === "body" || spec.kind === "default") ? spec.deps ?? null : null;
    constraint = { label: `${kindName(node)}.${attr}`, static: wired !== null, live: r.live, deps: wired ?? lastReads(node, id),
      writer: r.classRule !== null ? `${kindName(node)}'s own ${attr}` : null, source: src, pos };
  }
  // a size its parent's layout holds (a flex, a shrink, a stretch): the layout's, said in the child's
  // own facts — what it was given, and why (main's explain)
  if ((attr === "width" || attr === "height") && slotTaken(h, attr)) {
    const lay = (node as unknown as { parent: { layout?: unknown } | null }).parent?.layout as { axis?: unknown } | null | undefined;
    if (lay != null) {
      const v = node as unknown as Record<string, unknown>;
      const given = Math.round(Number(v[attr]));
      const natural = Math.round(Number(attr === "width" ? v.contentWidth : v.contentHeight));
      const [minName, maxName] = attr === "width" ? ["minWidth", "maxWidth"] : ["minHeight", "maxHeight"];
      const lo = Number(v[minName]) || 0, hi = Number(v[maxName]) || 0;
      const held = hi > 0 && given >= hi ? `, held at its ${maxName}` : lo > 0 && given <= lo ? `, held at its ${minName}` : "";
      const run = lay.axis === "x" ? "row" : lay.axis === "y" ? "column" : "run";
      const by = declareName(lay as object);
      const across = (lay.axis === "x" && attr === "height") || (lay.axis === "y" && attr === "width");
      const f = v.flexes, weight = f === true ? 1 : typeof f === "number" ? f : 0;
      const why = across ? `${by} stretched it to ${given}: as large as the largest child across the ${run}; its content is ${natural}${held}`
        : weight > 0 ? `${by} gave it ${given}: a share of the room left along the ${run}${weight !== 1 ? ` (weight ${weight})` : ""}${held}`
        : v.shrinks === true ? (natural > given
          ? `${by} gave it ${given}: its content is ${natural}, and it gave up ${natural - given} because the ${run} was short${held}`
          : `${by} gave it ${given}: its content's size — the ${run} had room`)
        : `${by} gave it ${given}${held}`;
      constraint = { label: `${kindName(node)}.${attr}`, static: false, live: false, deps: null, writer: by, source: null, pos: null, why };
    }
  }
  const motion = nodeKids(node).find((c) => { const n = declareName(c); return n === "Spring" && (c as unknown as { attribute?: unknown }).attribute === attr; }) as unknown as { to?: unknown; duration?: unknown; bounce?: unknown } | undefined;
  return {
    attr, value: safeAttr(value), set: t.written.has(attr) || id >= 0 || programSet(h, attr),
    ...(id >= 0 && ruleInfo(id).spec?.kind === "default" ? { declaration: true } : {}),
    constraint, spring: motion === undefined ? null : { target: motion.to, duration: motion.duration, bounce: motion.bounce },
  };
}

/** A node's views and its members (a Spring, a Dataset, a layout): every node under it, as main's
 *  `children` has them. */
function nodeKids(n: Node): Node[] {
  const h = handleOf(n);
  // (its children hold its members already, all but its layout: each once)
  const out = [...(n.children as unknown as Node[])];
  for (const m of membersOf(h)) { if (!alive(m)) continue; const o = objectOf(m) as unknown as Node; if (!out.includes(o)) out.push(o); }
  return out;
}

/** A rule's last run's reads: slots as `path.attr`, data regions as `<dataset> /pointer`. */
function lastReads(node: Node, id: number): string[] {
  const root = objectOf(rootOf(handleOf(node))) as unknown as Node;
  const where = (n: Node): string => { try { return pathOf(root as never, n as never); } catch { return declareName(n); } };
  const cells = kernel().deps(id);
  const datasets: { data: Dataset; name: string }[] = [];
  const walk = (n: Node): void => { if (descends(tmplOf[handleOf(n)]?.cls ?? null, "Dataset")) datasets.push({ data: n as unknown as Dataset, name: where(n) }); for (const c of nodeKids(n)) walk(c); };
  walk(root);
  return [...nameCellsWith(ENGINE_NAMING, root, where, cells), ...nameDataCells(datasets, cells)];
}

/** Every slot the node holds of its own, or a rule computes (main's slotsOf). */
function slots(node: Node): Record<string, unknown>[] {
  const h = handleOf(node), t = tmplOf[h]!, o = node as unknown as Record<string, unknown>;
  const names = new Set<string>(Object.keys(ownValues(h)));
  for (const r of t.rules) names.add(r.attr);
  // every attribute the program declares, at its default too: a declared class's own (its base has
  // none of that name), and the use site's
  for (let c: typeof t.cls | null = t.cls; c !== null; c = c.base) {
    if (!c.declared) continue;
    for (const a of Object.keys(c.attrs)) if (c.base === null || c.base.attrs[a] === undefined) names.add(a);
  }
  for (const d of (t.el as { decls?: readonly { name: string }[] } | undefined)?.decls ?? []) names.add(d.name);
  const out: Record<string, unknown>[] = [];
  for (const attr of [...names].sort()) {
    if (attr.startsWith("$")) continue;
    const v = o[attr];
    const kind = isNodeFact(v) ? "view" : Array.isArray(v) ? "array" : v !== null && typeof v === "object" ? "record" : "leaf";
    const motion = nodeKids(node).some((c) => { const n = declareName(c); return (n === "Spring" || n === "Animator" || n === "AnimatorGroup") && (c as unknown as { attribute?: unknown }).attribute === attr; });
    out.push({
      attr, kind, open: kind === "record" || kind === "array",
      text: kind === "view" ? kindName(v as Node) : kind === "array" ? `array[${(v as unknown[]).length}]` : kind === "record" ? "{ }" : typeof v === "string" ? JSON.stringify(v) : String(v),
      viewKind: kind === "view" ? kindName(v as Node) : undefined,
      origin: ruleComputing(h, attr) >= 0 ? "constraint" : t.written.has(attr) || programSet(h, attr) ? "set" : "default",
      motion,
    });
  }
  return out;
}

/** The engine's side of the boot check (boot-check-core.ts). */
const specOf = (v: Node, attr: string) => { const id = ruleComputing(handleOf(v), attr); return id < 0 ? null : ruleInfo(id); };
// (set: written, by a script, or — a flexing child's size — by its parent's run, as main's layout
// writes it; a root's size is its host's, as main's host writes it)
const isSetOn = (v: Node, attr: string): boolean => {
  const h = handleOf(v);
  // (set: a literal its sources write, or a script's write — not a rule, which `written` also holds)
  const t = tmplOf[h]!;
  if ((t.written.has(attr) && !t.rules.some((r) => r.attr === attr)) || programSet(h, attr)) return true;
  return (attr === "width" || attr === "height") && (parentOf[h] < 0 || sizedByRun(h, attr));
};
// (taken from the parent's size: a percentage, an alignment, or a `{ }` that reads the parent's size —
// setter.ts; main's PERCENTS)
const percentOn = (v: Node, attr: string): boolean => { const h = handleOf(v); return h >= 0 && alive(h) && fromParent(h, attr); };
const inColumnsOf = (v: View): boolean => {
  const l = (v.parent as unknown as { layout?: unknown } | null)?.layout as { columns?: unknown } | null | undefined;
  return l != null && typeof l.columns === "number" && l.columns >= 1 && descends(tmplOf[handleOf(l)]?.cls ?? null, "WrappingLayout");
};
const ENGINE_CHECK: CheckRuntime = {
  isView: (v): v is View => isViewFact(v),
  isA: (v, name) => { const h = handleOf(v); return h >= 0 && descends(tmplOf[h]?.cls ?? null, name); },
  isSet: isSetOn,
  percentOwned: percentOn,
  ownerOf: (v, attr) => {
    const r = specOf(v, attr);
    if (r !== null) {
      const spec = r.spec;
      return { isAutoExtent: r.classRule !== null && (attr === "width" || attr === "height"),
        source: spec !== null && (spec.kind === "body" || spec.kind === "default") ? spec.src ?? null : null,
        sourcePos: (spec?.pos ?? null) as never, arrangedBy: null };
    }
    // a place or a size its parent's layout gives it
    const p = (v as unknown as { parent: { layout?: unknown } | null }).parent;
    const layout = p?.layout;
    if (layout != null && (attr === "x" || attr === "y" || attr === "width" || attr === "height") && !isSetOn(v, attr)) return { arrangedBy: declareName(layout as object), source: null };
    return null;
  },
  setBound: (v, attr, value) => write(handleOf(v), attr, value),
  inColumns: inColumnsOf,
  judgeEmpty: (app, fresh) => {
    const out: string[] = [], said = new Set<string>();
    const walk = (v: View): void => {
      if (!drawn(v)) return;
      const kidsOf = (v.children as unknown as View[]).filter((c) => isViewFact(c) && drawn(c) && !(c as unknown as { ignoreLayout?: boolean }).ignoreLayout);
      for (const axis of ["width", "height"] as const) {
        if (kidsOf.length === 0 || contentBox(handleOf(v), axis) > 0.5) continue;
        const r = specOf(v as unknown as Node, axis);
        // (its size from its content: none of its own, a class's measure, or a rule whose last run read
        // its children — `{ … ? this.contentHeight : … }` in that branch)
        const readsKids = (): boolean => {
          const id = ruleComputing(handleOf(v), axis);
          if (id < 0) return false;
          const ks = new Set(kidsOf.map((c) => handleOf(c)));
          return kernel().deps(id).some((cell) => { const at = slotAt(cell); return at !== null && ks.has(at.h); });
        };
        if (!(r === null ? !isSetOn(v as unknown as Node, axis) : r.classRule !== null || readsKids())) continue;
        if (!kidsOf.every((c) => percentOn(c as unknown as Node, axis))) continue;
        const key = `${declareName(v)}.${axis}`;
        if (said.has(key)) continue;
        said.add(key);
        if (!fresh(key)) continue;
        out.push(emptyContainerMessage(declareName(v), axis, declareName(kidsOf[0]!), pathOf(app as never, v as never), axis === "width" && inColumnsOf(v)));
      }
      for (const c of kidsOf) walk(c);
    };
    walk(app);
    return out;
  },
  constructedClassNames: () => MADE_CLASSES.values(),
  isDataSource: (n) => { const h = handleOf(n); return h >= 0 && descends(tmplOf[h]?.cls ?? null, "DataSource"); },
  pinsToFrame: (v) => {
    const p = v.parent as unknown as { parent: unknown; scrolls?: unknown } | null;
    return (v as unknown as { ignoreScroll?: boolean }).ignoreScroll === true && isViewFact(p) && (!isViewFact(p!.parent) || p!.scrolls !== "none");
  },
  endAnchored: (v, axis) => { const s = specOf(v as unknown as Node, axis)?.spec; return s?.kind === "align" && s.align === "end" && parentOf[handleOf(v)]! >= 0; },
};

/** The boot check over the engine's program (verify's headless rung 4: engine/boot-check-module.ts). */
export function engineBootCheck(app: object, opts: BootCheckOptions = {}): ReturnType<typeof bootCheckWith> { return bootCheckWith(ENGINE_CHECK, app as Node, opts); }

/** What the engine names a trace's cells and writes by (wake-trace-core.ts): a cell's view and
 *  attribute, and the rule that computes it. */
function ruleNameOf(h: Handle, attr: string): RuleName | null {
  const id = h >= 0 && alive(h) ? ruleComputing(h, attr) : -1;
  if (id < 0) return null;
  const spec = ruleInfo(id).spec;
  const pos = spec?.pos as { line: number; file?: string } | null | undefined;
  return { label: `${declareName(objectOf(h) as never)}.${attr}`, source: spec !== null && (spec.kind === "body" || spec.kind === "default") ? spec.src ?? null : null, sourcePos: pos != null ? { line: pos.line, ...(pos.file !== undefined ? { file: pos.file } : {}) } : null };
}
/** A kernel cell's view and attribute: a block's (values.ts ownerOfCell), else a side cell's. */
function slotAt(cell: number): { h: Handle; attr: string } | null {
  let h = ownerOfCell(cell), attr = h >= 0 && alive(h) ? attrOfCell(h, cell) : undefined;
  if (attr === undefined) { h = cellHandle(cell); attr = h >= 0 && alive(h) ? cellAttr(cell) ?? (isRecordCell(cell) ? "datapath" : factOfCell(cell)) : undefined; }
  // a template's constant (an attribute every instance holds the same): named by an instance of it
  if (attr === undefined) {
    const k = constCellOf(cell);
    if (k !== undefined) { const at = tmplOf.findIndex((t, x) => t === k[0] && alive(x)); if (at >= 0) { h = at; attr = k[1]; } }
  }
  return attr === undefined || attr.startsWith("$") ? null : { h, attr };
}
const ENGINE_NAMING: TraceNaming = {
  slotOfCell: (cell) => {
    const at = slotAt(cell);
    if (at === null) return null;
    const { h, attr } = at;
    return { view: objectOf(h), name: attr, kind: tmplOf[h]!.cls.attrs[attr]?.kind === "boolean" ? "b" : "n" };
  },
  ownerOf: (obj, attr) => ruleNameOf(handleOf(obj), attr),
  ownerOfCell: (cell) => { const at = slotAt(cell); return at === null ? null : ruleNameOf(at.h, at.attr); },
  // (the cells that hold no number and are no attribute's: a Dataset's `value`, held in its store)
  refCells: (root) => {
    const out = new Map<number, { node: Node; attr: string }>();
    const walk = (n: Node): void => {
      const held = heldCellsOf(handleOf(n));
      if (held !== undefined) for (const [attr, c] of held) out.set(c, { node: n, attr });
      for (const c of nodeKids(n)) walk(c);
    };
    walk(root);
    return out;
  },
};

/** What an engine rule is to the profiler: its view's name and attribute, its source, the cell it
 *  lands in, and its last reads (cached per rule id; a reused id is described afresh). */
const DESC = new Map<number, { h: Handle; spec: unknown; d: EngineRuleDesc }>();
function describeRule(id: number): EngineRuleDesc | null {
  const r = ruleInfo(id);
  if (r.h === undefined || r.h < 0 || !alive(r.h)) return null;
  const hit = DESC.get(id);
  if (hit !== undefined && hit.h === r.h && hit.spec === (r.spec ?? r.classRule)) return hit.d;
  const owner = objectOf(r.h) as unknown as Node;
  const attr = r.spec?.attr ?? r.classRule;
  const what = attr ?? (r.internal ? r.what ?? "(runtime)" : "rule");
  const spec = r.spec;
  const pos = spec?.pos as { line: number; col?: number; file?: string } | null | undefined;
  const rule: ProfRule = {
    label: r.label !== null ? r.label : `${declareName(owner)}.${what}${r.classRule !== null && (attr === "width" || attr === "height") ? " (measured)" : ""}`,
    owner, pushes: false,
    source: spec !== null && (spec.kind === "body" || spec.kind === "default") ? spec.src ?? null : null,
    sourcePos: pos != null ? { line: pos.line, ...(pos.col !== undefined ? { col: pos.col } : {}), ...(pos.file !== undefined ? { file: pos.file } : {}) } : null,
    get deps() { return kernel().deps(id); },
  };
  const d: EngineRuleDesc = { rule, cell: attr !== null ? cellOf(r.h, attr) : -1 };
  DESC.set(id, { h: r.h, spec: r.spec ?? r.classRule, d });
  return d;
}
const ENGINE_PROFILE: ProfileRuntime = {
  ownerOf: (node, attr) => { const h = handleOf(node); const id = h >= 0 && alive(h) ? ruleComputing(h, attr) : -1; return id < 0 ? null : describeRule(id)?.rule ?? null; },
  slotOfCell: (cell) => { const at = slotAt(cell); return at === null ? null : { view: objectOf(at.h), name: at.attr }; },
  waitsOf: (n) => { const h = handleOf(n); return h >= 0 ? waitsOfHandle(h) : 0; },
  naming: ENGINE_NAMING,
  // (every rule body runs in JavaScript: the kernel's own runs are its built-in layouts)
  nativeRules: false,
};
/** Begin profiling the engine's program (the profiler's rules are described as they run). */
export function startEngineProfile(opts: Parameters<typeof startProfileWith>[1] = {}): void {
  setEngineRuleDescriber(describeRule);
  startProfileWith(ENGINE_PROFILE, opts);
  // (a profile that asks why records the wake trace: the values held outside the table are told to it)
  if (tracing()) setWriteNoter(NOTE_WRITE);
}
export function stopEngineProfile(): void {
  stopProfile(); setEngineRuleDescriber(null);
  if (!tracing()) setWriteNoter(null);
}
/** Values held outside the table, told to the wake trace as they change while it records (the table's
 *  own are read from it). */
const NOTE_WRITE = (h: Handle, name: string, from: unknown, to: unknown): void => { if (!name.startsWith("$")) noteWrite(objectOf(h), name, from, to); };

const notYet = (verb: string) => (): never => { throw new Error(`__declare.${verb}: not carried on the engine yet (docs/system-design/engine.md, the tooling tier)`); };

export function engineBridge(app: object): Record<string, unknown> {
  const root = app as unknown as Node, rootH = handleOf(app);
  const at = (path?: string | object): Node | null => (path === undefined ? root : typeof path === "string" ? find(root, path) : (path as Node));
  return {
    find: (path: string) => find(root, path),
    // every node below `path` whose class is `className` or extends it, in tree order
    findAll: (className: string, path?: string) => {
      const start = path === undefined ? root : find(root, path);
      const h0 = start === null ? -1 : handleOf(start as object);
      const out: unknown[] = [];
      const walk = (h: Handle): void => {
        for (const k of kids[h] ?? []) {
          if (k < 0 || !alive(k)) continue;
          if (descends(tmplOf[k]!.cls, className)) out.push(objectOf(k));
          walk(k);
        }
      };
      if (h0 >= 0) walk(h0);
      return out;
    },
    inspect: (path?: string) => {
      const n = at(path);
      return n === null || handleOf(n) < 0 ? null : inspectNode(n, path ?? "app");
    },
    freshClick,
    reveal: (el: Element | null): boolean => {
      const h = viewOfElement(rootH, el);
      if (h < 0) return false;
      reveal(objectOf(h) as unknown as View);
      return true;
    },
    ambiguity: (path: string) => ambiguity(root, path),
    moving: (findable = false): string[] => moving(root, findable),
    rootPoint: (path: string | object, x: number, y: number) => {
      const n = at(path);
      if (n === null || !isViewFact(n)) return null;
      const [rx, ry] = applyAffine(rootTransform(n as unknown as InteractionView).matrix, x, y);
      return { x: rx, y: ry };
    },
    semantics: (path?: string, asData = false) => {
      const n = at(path);
      if (n === null || !isViewFact(n)) return null;
      const t = semanticTree(n as unknown as View);
      return asData ? t : formatSemantics(t);
    },
    announced: () => Accessibility.announced().map((a) => ({ text: a.text, politeness: a.politeness })),
    pressAt: (x: number, y: number) => {
      const v = pressAt(root, x, y);
      return v === null ? null : { path: pathOf(root as never, v as never), kind: kindName(v as unknown as Node) };
    },
    pathOf: (n: unknown) => {
      if (isNodeFact(n)) return pathOf(root as never, n as never);
      if (n === null || n === undefined) return null;
      throw new TypeError(`pathOf(view) takes a live view (find(path) gives one); this got ${pathArgIs(n)}`);
    },
    /** Is `name` a child declared under the view at `path` that is not built now (its `exists` is
     *  false, or the State that holds it is not applied)? What a path naming nothing is answered with. */
    declaredUnbuilt: (path: string, name: string): boolean => {
      const n = find(root, path), h = n === null ? -1 : handleOf(n);
      if (h < 0 || !alive(h) || find(root, `${path}.${name}`) !== null) return false;
      const seen = new Set<Template>();
      // (anywhere in its tree — a class places a use site's children deep in its own — held by a
      // State: an `exists`, or one written; the path already names nothing, so it is not built now)
      const declared = (t: Template, depth: number, held: boolean): boolean => {
        if (depth > 12 || seen.has(t)) return false;
        seen.add(t);
        const state = t.cls.name === "State";
        for (const c of [...t.children, ...t.members]) {
          if ((held || state) && (c.name === name || c.t.name === name)) return true;
          if (c.stateSlot !== undefined && declared(c.stateSlot, depth + 1, true)) return true;
          if (declared(c.t, depth + 1, held || state)) return true;
        }
        return false;
      };
      return tmplOf[h] !== undefined && declared(tmplOf[h]!, 0, false);
    },
    scrollHeld: (path: string) => {
      const n = find(root, path);
      const o = n !== null && isViewFact(n) ? scrollHeldFor(n as unknown as View) : null;
      return o === null ? null : { path: pathOf(root as never, o as never), kind: kindName(o as unknown as Node) };
    },
    at: (x: number, y: number, pierce = false) => {
      const v = hitAt(root, x, y, pierce);
      return v === null ? null : { path: pathOf(root as never, v as never), kind: kindName(v as unknown as Node) };
    },
    explainHit: (x: number, y: number, pierce = false) => explainHit(root, x, y, pierce),
    explainKey: (key: string) => explainKey(key),
    stats: () => {
      // (every node, its members too; a slot a rule computes is owned)
      let nodes = 0, owned = 0;
      const walk = (n: Node): void => { nodes++; owned += tmplOf[handleOf(n)]?.rules.length ?? 0; for (const c of nodeKids(n)) walk(c); };
      walk(root);
      return { nodes, ownedSlots: owned, motionBusy: sharedClock.busy };
    },
    help: () => BRIDGE_HELP,
    clock,
    build: null,
    evaluate: (path: string, src?: string) => {
      // (one argument is the expression, evaluated at the App)
      if (src === undefined) { src = path; path = "app"; }
      return evaluateWith(ENGINE_EVAL, root, path, src);
    },
    explain: (path: string, attr: string) => { const n = find(root, path); return n === null ? null : explain(n, attr); },
    slots: (path: string) => { const n = find(root, path); return n === null ? [] : slots(n); },
    expand: notYet("expand"),
    dependents: notYet("dependents"), stale: notYet("stale"), bootCheck: (opts: BootCheckOptions) => bootCheckWith(ENGINE_CHECK, root, opts), metrics: () => pageReport(),
    profile: (() => {
      const name = (n: object): string => { try { return pathOf(root as never, n as never); } catch { return declareName(n as never); } };
      const report = (opts?: { browserByTurn?: Record<number, { ms: number; style: number; layout: number; paint: number; raster: number }>; timeline?: { at: number; text: string }[] }): ProfileReport =>
        profileReport(name, root, opts?.browserByTurn ?? {}, opts?.timeline ?? []);
      return {
        start: (opts?: Parameters<typeof startProfileWith>[1]) => startEngineProfile(opts),
        stop: stopEngineProfile,
        active: profiling, clear: clearProfile, report,
        text: (r?: ProfileReport): string => profileText(r ?? report()),
        measureDrawings: (opts?: { max?: number; reps?: number }): number => measureDrawings(opts),
        viewOf: (el: Element | null) => { const h = viewOfElement(rootH, el); return h < 0 ? null : { view: `${name(objectOf(h))} (${declareName(objectOf(h) as never)})`, paints: paintsOf(objectOf(h)) }; },
      };
    })(),
    trace: {
      // (values held outside the table are told to the trace as they change, while it records)
      start: (cap = 64) => { setWriteNoter(NOTE_WRITE); startTrace(cap); },
      stop: () => { stopTrace(); setWriteNoter(null); },
      clear: () => { clearTrace(); setWriteNoter(null); },
      active: tracing,
      read: () => readTraceWith(ENGINE_NAMING, root, (n) => pathOf(root as never, n as never)),
      text: () => traceText(readTraceWith(ENGINE_NAMING, root, (n) => pathOf(root as never, n as never))),
    },
  };
}
