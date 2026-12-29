// boot-check-core — what a booted program can be asked before anyone looks at it:
// rung 4 of declare-verify. One implementation, reached through the page
// bridge (`__declare.bootCheck`), so a boot in a browser and a boot headless
// (tools/internal/verify-boot.mjs) say the same things in the same words.
//
// The runtime decides every box, so a boot has the real layout. In a browser it
// also has the real text; headless, text is measured by a stand-in, and the
// checks that rest on text are left out (`realText`).

import type { Node } from "./view-types.js";
import type { View } from "./view-types.js";
import { rootFrameBox, pressAt, pointerOff, type InteractionView } from "./interaction.js";
import { findPath as find, pathOf } from "./node-path.js";
import { at, type Where } from "./errors.js";
import { semanticTree, formatSemantics } from "./semantics.js";
import { settle } from "./reactive.js";
import { declareName } from "./declare-name.js";
import { Focus } from "./focus.js";

export interface BootCheckOptions {
  /** The window is a touch device: targets too small for a finger are said. */
  touch?: boolean;
  /** Text is measured for real (a browser): the checks that rest on it run. */
  realText?: boolean;
  /** The program's own classes (not the library's), to say which were never built. */
  classes?: readonly string[];
  /** Hand each unloaded DataSource with a schema a sample of it, as a fetch would. */
  feed?: boolean;
  queries?: { reads?: readonly string[]; outline?: string | true | null; semantics?: string | true | null } | null;
  /** Every string the program and the library write as a literal (data in a
   *  Dataset's literal records left out): a control's label cut short is a
   *  finding only when it is one of these, the author's own words, and never
   *  when it shows data, whose length nobody chose. */
  authorText?: readonly string[];
  /** Controls already reported, by `flagged` key: a check asked again (a state a
   *  script reached) names only what it finds new. */
  skip?: readonly string[];
}

export interface BootCheckRecord {
  nodes: number;
  notes: string[];
  layout: string[];
  /** Faults, not judgements — a view whose size nothing decides, or only its
   *  padding with its children hanging outside: they fail the rung that finds them. */
  faults: string[];
  /** The program's classes with no instance standing now… */
  unbuilt: string[];
  /** …and of those, the ones never constructed at all in this page. */
  neverBuilt: string[];
  answers: string[];
  samples: { source: string; value: unknown }[];
  /** The controls this check reported, as keys a later check `skip`s. */
  flagged: string[];
}

/** What the checks read of a runtime (the object model's in boot-check.ts; the engine's in
 *  engine/bridge.ts). */
export interface CheckRuntime {
  isView(v: unknown): v is View;
  /** Is it of the class named (its own, or one it extends)? */
  isA(v: object, name: string): boolean;
  /** Was the attribute written (declared, or by script), not computed? */
  isSet(v: Node, attr: string): boolean;
  /** Is it a share of the parent's size (`50%`)? */
  percentOwned(v: Node, attr: string): boolean;
  /** What computes the attribute, or null: its source, where, what arranged it. */
  ownerOf(v: Node, attr: string): { isAutoExtent?: boolean; source?: string | null; sourcePos?: Where | null; arrangedBy?: string | null } | null;
  setBound(v: Node, attr: string, value: unknown): void;
  inColumns(v: View): boolean;
  judgeEmpty(app: View, fresh: (key: string) => boolean): string[];
  constructedClassNames(): Iterable<string>;
  isDataSource(n: Node): boolean;
  pinsToFrame(v: View): boolean;
  endAnchored(v: View, axis: "x" | "y"): boolean;
}
let RT: CheckRuntime = null as unknown as CheckRuntime;

export function bootCheckWith(rt: CheckRuntime, app: Node, opts: BootCheckOptions = {}): BootCheckRecord {
  RT = rt;
  const record: BootCheckRecord = { nodes: 0, notes: [], layout: [], faults: [], unbuilt: [], neverBuilt: [], answers: [], samples: [], flagged: [] };
  if (opts.feed) {
    const fed = feedSchemaSamples(app, record.samples);
    if (fed > 0) {
      settle();
      const which = record.samples.map((x) => x.source).filter((v, i, a) => a.indexOf(v) === i);
      record.notes.push(`${fed} data source(s) fed a sample of their schema at boot, so their rows were built — ${which.join(", ")} — not the service's data (--samples prints them)`);
    }
  }
  const walk = (n: Node): void => { record.nodes++; for (const c of n.children) walk(c); };
  walk(app);
  record.notes.push(...outOfReach(app));
  record.layout.push(...tabAgainstSight(app));
  record.layout.push(...layoutChecks(app, opts, record.flagged, record.faults));
  if (opts.classes !== undefined) {
    record.unbuilt = unbuiltClasses(app, opts.classes);
    const ever = new Set<string>();
    for (const n of RT.constructedClassNames()) ever.add(n);
    record.neverBuilt = record.unbuilt.filter((n) => !ever.has(n));
  }
  if (opts.queries) record.answers = answer(app, opts.queries);
  return record;
}

const isA = (v: object, name: string): boolean => RT.isA(v, name);

/** CONTROLS NOBODY CAN REACH. A control that lies outside an ancestor which
 *  clips and does not scroll — with no scroller between them to bring it in —
 *  can never be seen or pressed; nor can one placed above or left of a
 *  scroller's origin, where no scroll reaches. A drag brings content in as a
 *  scroll does: a clip that takes a drag, or holds the view that does (a
 *  carousel, a pan surface), reaches what lies outside it. Reported as a note,
 *  not a failure: content kept outside a clip on purpose looks the same. The
 *  App's own frame is not a clip here: apps park closed panels off-stage by
 *  design. */
function outOfReach(app: Node): string[] {
  const clips = (v: View): boolean => v.clip !== null && v.clip !== false && v.clip !== "";
  const out: string[] = [];
  const say = (v: View, why: string): void => { out.push(`a control may be out of reach — ${pathOf(app, v)} (${declareName(v)}) ${why}`); };
  const round = (b: { x: number; y: number; width: number; height: number }): string =>
    `x ${Math.round(b.x)}–${Math.round(b.x + b.width)}, y ${Math.round(b.y)}–${Math.round(b.y + b.height)}`;
  const box = (v: View, stop: View | null = null) => rootFrameBox(v as unknown as InteractionView, undefined, stop as unknown as InteractionView | null);
  const drags = (v: View): boolean => {
    const h = v as unknown as { onDragStart?: unknown; onDrag?: unknown; onDragEnd?: unknown };
    return typeof h.onDragStart === "function" || typeof h.onDrag === "function" || typeof h.onDragEnd === "function";
  };
  const visit = (v: View): void => {
    if (!v.visible) return;   // a hidden view is reached when it is shown, not now
    if (isA(v, "Control") && v.width > 0 && v.height > 0) {
      const b = box(v);
      for (let a: unknown = v.parent, child: View = v; RT.isView(a) && a.parent !== null; child = a, a = a.parent) {
        if (drags(a)) break;   // a drag moves it into view
        if (a.scrolls !== "none") {
          const c = box(v, a);
          if (c.y + c.height <= 0 || c.x + c.width <= 0) say(v, `lies above or left of ${pathOf(app, a)}, a scroller, where no scroll reaches (${round(c)} in its content)`);
          break;
        }
        if (clips(a) && !child.ignoreClip) {
          const k = box(a);
          if (k.width <= 0 || k.height <= 0) break;   // a closed panel hides its content by design
          const outside = b.x >= k.x + k.width || b.x + b.width <= k.x || b.y >= k.y + k.height || b.y + b.height <= k.y;
          const partly = !outside && (b.x < k.x - 0.5 || b.y < k.y - 0.5 || b.x + b.width > k.x + k.width + 0.5 || b.y + b.height > k.y + k.height + 0.5);
          if (outside || partly) {
            say(v, `${outside ? "lies outside" : "is cut off by"} ${pathOf(app, a)}, which clips and does not scroll (the control ${round(b)}; the clip ${round(k)})`);
            break;
          }
        }
      }
    }
    for (const c of v.children) if (RT.isView(c)) visit(c);
  };
  if (RT.isView(app)) visit(app);
  return out;
}

/** TAB AGAINST WHAT THE EYE READS. Tab follows the order views are declared in
 *  — on purpose: the order is the program's to say, and it does not move as a
 *  layout wraps. Where a step of it goes back against reading order — to a
 *  stop on a row above, not off in a column to the right, or to one left of it
 *  on the same row — the declaration order and the screen disagree, which is
 *  almost always a view placed apart from where it is declared. Said, a few at
 *  most; an overlay's own stops are its business, and so is a bar held still
 *  over the page (ignoreScroll): it is declared after what it covers so that
 *  it paints over it, and comes after it in Tab and reading order by that. */
function tabAgainstSight(app: Node): string[] {
  if (!(RT.isView(app)) || Focus.getRoot() !== app) return [];
  const seq = Focus.sequenceFor(null);
  const out: string[] = [];
  const box = (v: View) => rootFrameBox(v as unknown as InteractionView);
  const name = (v: View): string => {
    const l = (v as unknown as { accessibilityLabel?: string; label?: string; placeholder?: string });
    const t = l.accessibilityLabel || l.label || l.placeholder || "";
    return t !== "" ? `“${String(t).slice(0, 40)}”` : declareName(v);
  };
  const floating = (v: View): boolean => { for (let a: unknown = v; RT.isView(a); a = a.parent) if (isA(a, "Floating") || a.ignoreScroll) return true; return false; };
  // shown: itself and every view above it visible (Focus leaves the rest out of
  // the walk; a stop it names is checked the same way)
  const shown = (v: View): boolean => { for (let a: unknown = v; RT.isView(a); a = a.parent) if (!a.visible) return false; return true; };
  const holds = (a: View, v: View): boolean => { for (let n: unknown = v; RT.isView(n); n = n.parent) if (n === a) return true; return false; };
  // where the eye sees a stop, against one outside its scroller: the scroller's
  // own place on the page (the outermost one the other is not in). A field below
  // the fold is read inside its pane, so the bar below the pane — fixed chrome,
  // a sibling of the scroller (View.scrolls) — comes after it, not above it.
  const seen = (v: View, other: View) => {
    let s: View | null = null;
    for (let a: unknown = v.parent; RT.isView(a) && a.parent !== null; a = a.parent) if (a.scrolls !== "none" && !holds(a, other)) s = a;
    return box(s ?? v);
  };
  for (let i = 0; i + 1 < seq.length && out.length < 3; i++) {
    const a = seq[i], b = seq[i + 1];
    if (!shown(a) || !shown(b) || floating(a) || floating(b)) continue;
    // a step into or out of a program running inside this one, or onto a
    // program's own root, is a boundary, not a place on the page
    if (a.$root !== b.$root || b === b.$root || a === a.$root) continue;
    const A = seen(a, b), B = seen(b, a);
    if (A.width <= 0 || A.height <= 0 || B.width <= 0 || B.height <= 0) continue;
    const sameRow = Math.min(A.y + A.height, B.y + B.height) - Math.max(A.y, B.y) >= Math.min(A.height, B.height) / 2;
    const above = B.y + B.height <= A.y + 1 && !(B.x >= A.x + A.width - 1);
    // back along the row: to the left, or, where the two read from the right, to the right
    const rtl = a.direction === "rightToLeft" && b.direction === "rightToLeft";
    const back = sameRow && (rtl ? B.x >= A.x + A.width - 1 : B.x + B.width <= A.x + 1);
    if (!above && !back) continue;
    out.push(`Tab goes from ${name(a)} (${pathOf(app, a)}) to ${name(b)} (${pathOf(app, b)}), which sits ${above ? "above it" : rtl ? "right of it" : "left of it"} — Tab follows the order views are declared in: declare ${name(b)} first, or say the order in their container's tabOrder()`);
  }
  return out;
}

/** What the layout shows wrong, each naming the view. */
/** A size for a message: whole when it is whole, else to a tenth, so 43.6 is not
 *  said as 44 under a rule that it be at least 44. */
const size1 = (n: number): string => (Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1));

function layoutChecks(app: Node, { touch = false, realText = false, skip = [], authorText }: BootCheckOptions, flagged: string[], faults: string[]): string[] {
  const authored = authorText !== undefined ? new Set(authorText) : null;
  const cutLabels = new Map<string, { labels: string[]; need: number; has: number }>();
  const skipped = new Set(skip);
  // a control reported once is not reported again: kept by kind and path
  const fresh = (kind: string, path: string): boolean => {
    const key = `${kind}:${path}`;
    if (skipped.has(key)) return false;
    flagged.push(key);
    return true;
  };
  const out: string[] = [];
  // an App held wider than the window (a minWidth) is panned by the browser:
  // its edge is the frame's, which a person can reach
  const hostW = Math.max((app as unknown as { hostWidth: number }).hostWidth, RT.isView(app) ? app.width : 0);
  // …or takes its size from a parent that is: the content sizing reaches it
  // (a popover sized by its body's content, the body as wide as the popover)
  const sizedByContent = (v: View, size: "width" | "height"): boolean => {
    if (RT.isSet(v, size)) return false;
    if (RT.percentOwned(v, size)) return RT.isView(v.parent) && sizedByContent(v.parent, size);
    const o = RT.ownerOf(v, size) as { isAutoExtent?: boolean; source?: string | null } | null;
    // a size that follows its content UP TO A LIMIT (`Math.min(contentHeight + 10, app.height - 8)`,
    // a menu's panel) is room given: past the limit, what it holds scrolls
    const src = o?.source ?? "";
    return o === null || o.isAutoExtent === true || (/content(Height|Width)/.test(src) && !/\bMath\.min\(/.test(src));
  };
  const touchSmall: string[] = [];
  type Target = { v: View; box: { x: number; y: number; width: number; height: number }; k: number };
  const targets: Target[] = [];
  const holdsView = (a: View, v: View): boolean => { for (let n: unknown = v.parent; RT.isView(n); n = (n as View).parent) if (n === a) return true; return false; };
  // how much larger a view can become than it is now: each view above it (and it) whose
  // scale the person can raise to a `maxScale` — a control is a finger's target if it
  // reaches 44 points within reach, since a person enlarges before tapping something small
  const reach = (v: View): number => {
    let k = 1;
    for (let a: View | null = v; a !== null; a = RT.isView(a.parent) ? a.parent : null) {
      const m = (a as { maxScale?: number | null }).maxScale;
      if (m != null && a.scale > 0 && m > a.scale) k *= m / a.scale;
    }
    return k;
  };
  const covered: string[] = [];
  const hostH = Math.max((app as unknown as { hostHeight?: number }).hostHeight ?? 0, RT.isView(app) ? app.height : 0);
  const offEdge = new Set<View>();
  const visit = (v: View, scrollsAcross: boolean): void => {
    if (!v.visible) return;
    // GEOMETRY THAT IS NOT A NUMBER: a box at NaN draws nothing, and nothing in it
    // draws either, while every other check passes (Murmur run 13: rows NaN×NaN,
    // their titles invisible, R4 clean). Said once, where it starts, with what the
    // attribute is constrained to; the subtree under it is not looked at further.
    const bad = (["width", "height", "x", "y"] as const).find((k) => !Number.isFinite(v[k]));
    if (bad !== undefined) {
      if (fresh("nan", pathOf(app, v))) {
        const owner = RT.ownerOf(v, bad) as { sourcePos?: Where | null; arrangedBy?: string | null } | null;
        const where = owner?.sourcePos ?? null;
        const cause = `Something it reads is undefined or not a number: a layout's parameter left unset, a field read before it arrives, a division by zero.`;
        out.push(`${pathOf(app, v)} (${declareName(v)}) has ${bad} ${v[bad]}${at(where)} — it is not a number, so it and everything in it draw nothing. ${cause}`);
      }
      return;
    }
    // A CHILD THE CONTENT SIZE SKIPS: its size is taken from the parent's, so
    // the parent's content size does not count it — and a parent sized by its
    // content is then smaller than the child it holds.
    for (const size of ["height", "width"] as const) {
      if (!sizedByContent(v, size)) continue;
      // the view whose content decides the size — the one to give a size
      let from: View = v;
      while (RT.percentOwned(from, size) && RT.isView(from.parent)) from = from.parent;
      for (const c of v.children) {
        if (!(RT.isView(c)) || !c.visible || !RT.percentOwned(c, size)) continue;
        // a share a layout gave (a flexing child) is the flex finding's below
        if ((RT.ownerOf(c, size) as { arrangedBy?: string | null } | null)?.arrangedBy != null) continue;
        const end = (size === "height" ? c.y : c.x) + c[size];
        if (c[size] < 1) {
          // nothing else gave the parent room: the child is a share of nothing
          out.push(`${pathOf(app, c)} takes its ${size} from ${pathOf(app, from)}, which is sized by its content — and a child that takes its ${size} from it is not counted, so it collapses to nothing (${size} ${Math.round(c[size])}). Give ${pathOf(app, from)} a ${size}, or size the child from something else.`);
        } else if (end > v[size] + 1) {
          out.push(`${pathOf(app, from)} is ${Math.round(from[size])} ${size === "height" ? "tall" : "wide"}, sized by its content — but ${pathOf(app, c)} (${Math.round(c[size])}) takes its ${size} from it, so it is not counted, and spills out. Give ${pathOf(app, from)} a ${size}, or size the child from something else.`);
        }
      }
    }
    // A PANE WITH NOTHING TO SCROLL: a view that scrolls an axis whose size on
    // it comes from what it holds is as long as its content — it grows, and the
    // page scrolls instead. Judged by what decides the size, not whether one is
    // written: a share or a stretch is room given. The App's room is its window.
    if (RT.isView(v.parent)) {
      for (const [ax, size] of [["y", "height"], ["x", "width"]] as const) {
        if ((v.scrolls === ax || v.scrolls === "both") && sizedByContent(v, size) && fresh("pane", pathOf(app, v) + ax)) {
          out.push(`${pathOf(app, v)} scrolls on ${ax}, but its ${size} comes from what it holds, so it has nothing to scroll: it grows, and the page scrolls instead. Give it room — a ${size}, flexes in its parent's layout, or a stretch.`);
        }
      }
    }
    // A CELL WITH NOTHING IN IT: under `columns` a child keeps its own width and
    // takes its cell's only when it flexes — one whose own width is 0 (sized by
    // what it holds, which is sized from it) draws nothing in its cell
    // (one whose children all take their width from it is said below, as a
    // size nothing decides, in the same words)
    {
      const cycle = (c: View): boolean => c.children.some((k) => RT.isView(k)) && c.children.every((k) => !(RT.isView(k)) || !k.visible || k.ignoreLayout || RT.percentOwned(k, "width"));
      const empty = v.children.filter((c) => RT.isView(c) && RT.inColumns(c) && c.visible && !c.ignoreLayout && c.width < 0.5 && (c.flexes === false || c.flexes === 0) && !cycle(c)) as View[];
      if (empty.length > 0 && fresh("cell", pathOf(app, v))) {
        out.push(`${pathOf(app, empty[0])}${empty.length > 1 ? ` (and ${empty.length - 1} more)` : ""} is 0 wide: in a \`columns\` layout a child takes its cell's width only with \`flexes = true\`.`);
      }
    }
    // A FLEX WITH NOTHING TO SHARE: the room a flexing child shares is what is
    // left along the flow, and a view as long as its children has none
    const axis = (v.layout as { axis?: unknown } | null)?.axis;
    if (axis === "x" || axis === "y") {
      const size = axis === "x" ? "width" : "height";
      const flexer = sizedByContent(v, size) ? v.children.find((c) => RT.isView(c) && c.visible && !c.ignoreLayout && c.flexes !== false && c.flexes !== 0) : undefined;
      if (flexer !== undefined && fresh("flex", pathOf(app, v))) {
        out.push(`${pathOf(app, flexer as View)} flexes, but ${pathOf(app, v)} is as ${size === "width" ? "wide" : "tall"} as its children, so there is no room left over to share and it gets none. Give ${pathOf(app, v)} a ${size} (${size} = 100% is the room its parent gives it).`);
      }
      // A RUN PAST ITS VIEW'S END: a view with a size of its own whose laid
      // children need more than it has, neither clipped nor scrolled — the run
      // simply goes on past the end
      const pos = axis === "x" ? "x" : "y";
      // a size worked out from contentWidth (a cap over what it holds) is checked
      // too: its children keep their own sizes, and a run longer than the cap
      // goes on past it — the child is the one to cap
      const own = !RT.isSet(v, size) ? RT.ownerOf(v, size) as { isAutoExtent?: boolean; source?: string | null } | null : null;
      const capped = own !== null && own.isAutoExtent !== true && /content(Height|Width)/.test(own.source ?? "");
      if (flexer === undefined && (capped || !sizedByContent(v, size)) && v.scrolls !== axis && v.scrolls !== "both" && (v.clip === null || v.clip === false || v.clip === "")) {
        const room = v.contentBox(size);
        let end = 0, last: View | null = null;
        for (const c of v.children) {
          if (!(RT.isView(c)) || !c.visible || c.ignoreLayout) continue;
          if (c[pos] + c[size] > end) { end = c[pos] + c[size]; last = c; }
        }
        if (last !== null && end > room + 1 && fresh("run", pathOf(app, v))) {
          out.push(capped
            ? `${pathOf(app, v)}'s children need ${Math.round(end)} ${size === "width" ? "across" : "down"} and it has ${Math.round(room)}: its ${size} is worked out from what it holds, so they keep their own sizes, and ${pathOf(app, last)} runs past its end. Cap the child instead: ${size} = { Math.min(${size === "width" ? "contentWidth" : "contentHeight"}, … ) } on it.`
            : `${pathOf(app, v)}'s children need ${Math.round(end)} ${size === "width" ? "across" : "down"} and it has ${Math.round(room)}, so ${pathOf(app, last)} runs past its end. Let a child give room up (shrinks = true), take what is left rather than the whole (flexes instead of ${size} = 100%), or let ${pathOf(app, v)} scroll or clip.`);
        }
      }
    }
    if (realText) {
      // TEXT PAST ITS BOX: a run that does not wrap and is wider than its box
      const t = v as unknown as { wrap?: boolean; maxLines?: number; $widestLine?: () => number };
      if (isA(v, "Text") && t.wrap === false && v.width > 0 && typeof t.$widestLine === "function" && t.maxLines === 0) {
        const need = t.$widestLine();
        if (need > v.width + 1) out.push(`${pathOf(app, v)}'s text needs ${Math.round(need)} wide and has ${Math.round(v.width)} — it runs past its box (wrap is off).`);
      }
      // A CONTROL'S OWN WORDS CUT SHORT: a label the program wrote, on a control
      // (a segment, a tab, a button, a menu item), ending in an ellipsis. The
      // label is the choice it names, so cut short it can't be read, and two
      // cut alike can't be told apart. A label that shows data (a record's
      // title, a name someone typed) may be cut: its length is nobody's choice,
      // and the control gives its whole text on demand.
      // (a Text allowed several lines — a preview held to two — is a passage, cut where its limit says;
      // a label is held to one, as the library's buttons and segments hold theirs)
      if (authored !== null && isA(v, "Text") && (v as unknown as { truncated?: boolean }).truncated === true && !((v as unknown as { maxLines?: number }).maxLines! > 1)) {
        let ctl: unknown = v.parent;
        for (let n = 0; n < 4 && RT.isView(ctl) && !isA(ctl, "Control"); n++) ctl = ctl.parent;
        const text = String((v as unknown as { text?: unknown }).text ?? "");
        const t = v as unknown as { $widestLine?: () => number };
        if (RT.isView(ctl) && isA(ctl, "Control") && (authored.has(text) || authored.has(text.trim()))) {
          // said once per control: a row of choices cut short is one finding,
          // under the control that holds them (a Segmented's segments, a TabBar's tabs), directly or
          // in a view of its own that its list stands in
          const holder = (g: View): View | null => {
            const p = g.parent, q = RT.isView(p) ? p.parent : null;
            return RT.isView(p) && isA(p, "Control") ? p : RT.isView(q) && isA(q, "Control") ? q : null;
          };
          let group = ctl as View;
          for (let up = holder(group); up !== null; up = holder(group)) group = up;
          const at = pathOf(app, group);
          let c = cutLabels.get(at);
          if (c === undefined) cutLabels.set(at, (c = { labels: [], need: 0, has: 0 }));
          if (!c.labels.includes(text)) c.labels.push(text);
          c.need += typeof t.$widestLine === "function" ? t.$widestLine() : 0;
          c.has += v.contentBox("width");
        }
      }
      // TEXT PAST ITS PARENT'S SHAPE: a run drawn past the left or right edge of
      // the view it sits in, which neither clips nor scrolls across, where that
      // shows: the view has a ground of its own (a fill or a stroke: a button, a
      // chip, a card), or the spill lands on a neighbor beside it (the next
      // segment of a control, the next button in a row). Whatever sized the text
      // (its own words, most often), the words leave the place they belong to.
      // One finding per parent.
      if (isA(v, "Text") && v.width > 0 && RT.isView(v.parent) && v.parent.parent !== null) {
        const p = v.parent;
        const ground = (p.fill !== null && p.fill !== undefined) || (p.stroke !== null && p.stroke !== undefined);
        const clips = p.clip !== null && p.clip !== false && p.clip !== "";
        const scrolls = p.scrolls === "x" || p.scrolls === "both";
        const over = Math.max(-v.x, v.x + v.width - p.width);   // the larger spill, either side
        // …a run that sits IN the shape: its middle within the shape's height. A
        // caption placed above or below a shape (a disc's name under it) is beside
        // it by design, wider or not.
        const mid = v.y + v.height / 2;
        const inside = mid > 0 && mid < p.height;
        // the spill, in the grandparent's frame, over a visible sibling of the parent's
        const g = p.parent;
        const left = p.x + v.x, right = left + v.width, top = p.y + v.y, bottom = top + v.height;
        const onNeighbor = RT.isView(g) && g.children.some((n) => n !== p && RT.isView(n) && n.visible && n.width > 0
          && ((left < -1 && n.x < p.x && n.x + n.width > left) || (v.x + v.width > p.width + 1 && n.x + n.width > p.x + p.width && n.x < right))
          && n.y < bottom && n.y + n.height > top);
        if ((ground || onNeighbor) && inside && !clips && !scrolls && p.width > 0 && over > 1 && fresh("spill", pathOf(app, p))) {
          out.push(`${pathOf(app, v)}'s text is ${Math.round(v.width)} wide and ${pathOf(app, p)}, the view it sits in, is ${Math.round(p.width)}, so it runs past ${v.x < -1 && v.x + v.width > p.width + 1 ? "both" : v.x < -1 ? "the left" : "the right"} of ${pathOf(app, p)}'s edges. Give it the room (a wider ${pathOf(app, p)}, or one sized from what it holds), or cut it short: a width and maxLines = 1 end it in an ellipsis.`);
        }
      }
      // PAST THE WINDOW'S EDGE: text or a control running off the window across,
      // outside any pane that scrolls that way — by the part of it that shows:
      // a view an ancestor clips ends where the clip does. Named is the outermost
      // view that runs off with it — the panel placed past the edge, once, not
      // each line it holds.
      if ((isA(v, "Text") || isA(v, "Control")) && !scrollsAcross && v.width > 0) {
        const b = rootFrameBox(v as unknown as InteractionView);
        let left = b.x, right = b.x + b.width;
        for (let a: unknown = v.parent; RT.isView(a) && a.parent !== null; a = a.parent) {
          if (a.clip !== null && a.clip !== false && a.clip !== "") {
            const k = rootFrameBox(a as unknown as InteractionView);
            left = Math.max(left, k.x);
            right = Math.min(right, k.x + k.width);
          }
        }
        const side = right > hostW + 1 && left < hostW ? "right" : left < -1 && right > 0 ? "left" : null;
        if (side !== null) {
          const past = (q: { x: number; width: number }): boolean => side === "right" ? q.x + q.width > hostW + 1 : q.x < -1;
          let at: View = v;
          for (let a: unknown = v.parent; RT.isView(a) && a.parent !== null && past(rootFrameBox(a as unknown as InteractionView)); a = a.parent) at = a;
          if (!offEdge.has(at)) {
            offEdge.add(at);
            const k = at === v ? { x: left, width: right - left } : rootFrameBox(at as unknown as InteractionView);
            const where = side === "right" ? `right edge at ${Math.round(hostW)} wide (it ends at ${Math.round(k.x + k.width)})` : `left edge (it starts at ${Math.round(k.x)})`;
            out.push(`${pathOf(app, at)} runs past the window's ${where}${at === v ? "" : `, and ${pathOf(app, v)} with it`}.`);
          }
        }
      }
    }
    // PINNED, BUT NOTHING TO PIN AGAINST: ignoreScroll opts a view out of its
    // OWN parent's scroll, and this parent does not scroll — so it scrolls with
    // the page, as its parent does, however it looks at the top of the page
    if (v.ignoreScroll && !RT.pinsToFrame(v) && RT.isView(v.parent)) {
      out.push(`${pathOf(app, v)} has ignoreScroll, but its parent ${pathOf(app, v.parent)} does not scroll, so it moves with ${pathOf(app, v.parent)}: a view stands still against its own parent's scroll. To stand still against the window, make it a child of the App; inside a pane, a child of the view that scrolls.`);
    }
    // A BAR AT THE WINDOW'S FOOT WRITTEN IN SCRIPT: pinned to the page with its
    // y computed from the window's height follows the browser's bars and the
    // overscroll bounce a frame late, and visibly jumps on a phone
    if (RT.pinsToFrame(v) && !(RT.isView(v.parent?.parent)) && !RT.endAnchored(v, "y")) {
      const o = RT.ownerOf(v, "y") as { source?: string | null } | null;
      if (o !== null && /hostHeight/.test(o.source ?? "")) {
        out.push(`${pathOf(app, v)} is pinned to the window and placed from its height (y = { ${(o.source ?? "").trim()} }), so on a phone it follows the browser's bars a frame late and jumps. Write y = end: the browser holds it against the window's foot itself, and runs it through the home indicator's band.`);
      }
      // …and the same through a layer pinned at the top as tall as the window:
      // what sits at its foot is placed from the window's height too (a
      // floating add button in a window-sized dock, 2026-10-25)
      const h = RT.ownerOf(v, "height") as { source?: string | null } | null;
      if (v.y === 0 && h !== null && /hostHeight|(app|\$root)\.height\b/.test(h.source ?? "")) {
        const p = v.padding as unknown;
        const foot = v.height - (typeof p === "number" ? p : Array.isArray(p) ? Number(p[2] ?? 0) : 0);
        const low = v.children.find((c) => RT.isView(c) && c.visible && c.height > 0 && c.y > v.height / 2 && c.y + c.height >= foot - 0.5) as View | undefined;
        if (low !== undefined) out.push(`${pathOf(app, low)} sits at the foot of ${pathOf(app, v)}, which is pinned to the window and as tall as it (height = { ${(h.source ?? "").trim()} }), so on a phone it follows the browser's bars a frame late and jumps. Pin a strip as tall as what it holds at the window's foot with y = end, and put it there: the browser holds it against the window's foot itself.`);
      }
    }
    // A CONTROL ANOTHER VIEW TAKES THE PRESSES OF: at its centre, where a
    // pointer and a screen reader's activation land, a press reaches some
    // other view (an overlay laid over a map of seats to zoom it) — the
    // control can be seen and named but not pressed there
    // (a control that lets presses through — pointerEvents = none, a seat a
    // tap must first bring close — is no one's target there, so neither
    // question is asked of it)
    const passes = pointerOff(v as unknown as InteractionView);
    const shown = isA(v, "Control") || isA(v, "TextInput") ? rootFrameBox(v as unknown as InteractionView) : null;
    // a control scrolled partly out of a scroller it sits in is brought clear
    // by scrolling, which a person does, and one a clipping view cuts off is
    // not on screen at all: only one whose centre the views around it show is
    // asked about
    let inView = true;
    if (shown !== null) {
      const cx = shown.x + shown.width / 2, cy = shown.y + shown.height / 2;
      for (let a: View | null = RT.isView(v.parent) ? v.parent : null; a !== null && inView; a = RT.isView(a.parent) ? a.parent : null) {
        if (a.scrolls === "none" && (a.clip === null || a.clip === false || a.clip === "")) continue;
        const sb = rootFrameBox(a as unknown as InteractionView);
        if (cx < sb.x || cy < sb.y || cx > sb.x + sb.width || cy > sb.y + sb.height) inView = false;
      }
    }
    if (shown !== null && !passes && v.visible && v.width > 0 && v.height > 0
        && (v as unknown as { focusable?: boolean }).focusable !== false) {
      const b = shown;
      const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
      if (inView && cx >= 0 && cy >= 0 && cx <= hostW && cy <= hostH) {
        const at = pressAt(app, cx, cy) as unknown as View | null;
        let mine = at === null;
        for (let a: View | null = at; a !== null && !mine; a = RT.isView(a.parent) ? a.parent : null) if (a === v) mine = true;
        for (let a: View | null = RT.isView(v.parent) ? v.parent : null; a !== null && !mine; a = RT.isView(a.parent) ? a.parent : null) if (a === at) mine = true;
        // an open overlay (a view painting in an overlay's layer: a popover, a
        // sheet) is over the page by design — what it covers is behind it
        // — and pinned chrome (`ignoreScroll`) is over the content scrolling
        // under it by design: what passes beneath it scrolls clear
        let overlay = false;
        for (let a: View | null = at; a !== null && !overlay; a = RT.isView(a.parent) ? a.parent : null) if (a.paintsIn !== null || a.ignoreScroll === true) overlay = true;
        if (!mine && at !== null && !overlay && fresh("covered", pathOf(app, v))) covered.push(`${pathOf(app, v)} (by ${pathOf(app, at)})`);
      }
    }
    // every finger's target on a touch screen, kept to judge the small ones once all
    // are known — at the size it is on screen, through any scale it sits under; a
    // disabled control is no target (nothing presses it)
    if (touch && isA(v, "Control") && (v as unknown as { disabled?: unknown }).disabled !== true
        && shown !== null && !passes && inView && v.width > 0 && v.height > 0) targets.push({ v, box: shown, k: reach(v) });
    const across = scrollsAcross || v.scrolls === "x" || v.scrolls === "both";
    for (const c of v.children) if (RT.isView(c)) visit(c, across);
  };
  if (RT.isView(app)) visit(app, false);
  // A TARGET TOO SMALL AND TOO CLOSE FOR A FINGER (WCAG 2.2, 2.5.8): a target under
  // 24 × 24 is fine where a 24-point circle on its centre meets no other target, nor
  // another small target's circle — a finger can't tell it from a neighbour only when
  // it is both small and crowded. A target inside another (a segment in its control)
  // is part of it, not its neighbour. (A twentieth of a point short is a scale's
  // rounding, not a smaller target: the finding says sizes to that precision.)
  const small = (t: Target): boolean => t.box.width * t.k < 23.95 || t.box.height * t.k < 23.95;
  const nested = (a: View, b: View): boolean => holdsView(a, b) || holdsView(b, a);
  for (const t of targets) {
    if (!small(t)) continue;
    const cx = t.box.x + t.box.width / 2, cy = t.box.y + t.box.height / 2, r = 12 / t.k;
    const near = targets.find((o) => {
      if (o === t || nested(o.v, t.v)) return false;
      const ox = o.box.x + o.box.width / 2, oy = o.box.y + o.box.height / 2;
      if (small(o)) return Math.hypot(ox - cx, oy - cy) < 2 * r;
      const dx = Math.max(o.box.x - cx, 0, cx - (o.box.x + o.box.width));
      const dy = Math.max(o.box.y - cy, 0, cy - (o.box.y + o.box.height));
      return Math.hypot(dx, dy) < r;
    });
    if (near !== undefined && fresh("small", pathOf(app, t.v))) touchSmall.push(`${pathOf(app, t.v)} ${size1(t.box.width)}×${size1(t.box.height)} (next to ${pathOf(app, near.v)})`);
  }
  for (const [at, c] of cutLabels) {
    if (!fresh("cut", at)) continue;
    const named = c.labels.slice(0, 4).map((l) => `“${l}”`).join(", ") + (c.labels.length > 4 ? ` and ${c.labels.length - 4} more` : "");
    const plural = c.labels.length > 1;
    out.push(`${at}'s ${plural ? "labels" : "label"} ${named} ${plural ? "are" : "is"} cut short (${plural ? "they need" : "it needs"} ${Math.round(c.need)} and ${plural ? "have" : "has"} ${Math.round(c.has)}): a label the program wrote names a choice, and cut short it can't be read. Give ${plural ? "them" : "it"} the room, shorten ${plural ? "them" : "it"}, or offer the choices another way (a pop-up of them, when there are many).`);
  }
  // A VIEW WHOSE SIZE NOTHING DECIDES — or only its padding, its children hanging
  // outside (size-report.ts) — asked here, where a view shown only later is too
  if (RT.isView(app)) faults.push(...RT.judgeEmpty(app, (key) => fresh("empty", key)));
  if (covered.length > 0) out.push(`${covered.length} control(s) another view takes the presses of: at the control's centre a press — and a screen reader's activation — reaches the other view instead: ${covered.slice(0, 4).join(", ")}${covered.length > 4 ? ", …" : "."} If the cover is meant only for a pointer, keep it off while a control is focused or a screen reader is on; otherwise let the press through (pointerEvents = none) or place the control above it.`);
  if (touchSmall.length > 0) out.push(`${touchSmall.length} control(s) smaller than 24 × 24 and too close to another for a finger to tell apart: ${touchSmall.slice(0, 6).join(", ")}${touchSmall.length > 6 ? ", …" : "."} Make it 24 points or larger, or give it room: a 24-point circle on its centre should reach no other control.`);
  return out;
}

/** The program's own classes the boot never built — they appear later, after
 *  data arrives or the state changes, so nothing here checked them. */
function unbuiltClasses(app: Node, classes: readonly string[]): string[] {
  const built = new Set<string>();
  // a view's layout is its attribute, not a child, and is built with it
  // a class is built when any instance of it is — a subclass's included
  const walk = (n: Node): void => {
    for (let c = (n as { constructor: Function }).constructor; c && c !== Object; c = Object.getPrototypeOf(c)) built.add(c.name);
    const l = (n as { layout?: unknown }).layout;
    if (l !== null && typeof l === "object") built.add(declareName(l));
    for (const c of n.children) walk(c);
  };
  walk(app);
  return classes.filter((n) => !built.has(n));
}

/** The answers to a run's questions — reads, an outline, the semantic tree. */
function answer(app: Node, { reads = [], outline = null, semantics = null }: NonNullable<BootCheckOptions["queries"]>): string[] {
  const out: string[] = [];
  for (const r of reads) {
    const k = r.lastIndexOf(".");
    const n = k > 0 ? find(app, r.slice(0, k)) : null;
    const v = n === null ? `(no view at ${r.slice(0, k)})` : (n as unknown as Record<string, unknown>)[r.slice(k + 1)];
    out.push(`${r} = ${typeof v === "object" && v !== null && "children" in v ? `(a ${declareName(v as object)})` : JSON.stringify(v ?? null)}`);
  }
  if (outline !== null && outline !== undefined) {
    const root = outline === true ? app : find(app, outline);
    if (root === null) out.push(`(no view at ${outline})`);
    else {
      const lines: string[] = [];
      const w = (v: Node, d: number): void => {
        if (!(RT.isView(v)) || !v.visible || lines.length > 400) return;
        const name = pathOf(app, v).split(".").pop();
        const text = (v as unknown as { text?: unknown }).text;
        lines.push(`${"  ".repeat(d)}${name} ${declareName(v)}  ${Math.round(v.x)},${Math.round(v.y)}  ${Math.round(v.width)}×${Math.round(v.height)}${v.scrolls !== "none" ? "  scrolls " + v.scrolls : ""}${typeof text === "string" && text !== "" ? `  "${text.slice(0, 40)}${text.length > 40 ? "…" : ""}"` : ""}`);
        for (const c of v.children) w(c, d + 1);
      };
      w(root, 0);
      out.push(lines.join("\n"));
    }
  }
  if (semantics !== null && semantics !== undefined) {
    const root = semantics === true ? app : find(app, semantics);
    out.push(RT.isView(root) ? formatSemantics(semanticTree(root)) : `(no view at ${semantics})`);
  }
  return out;
}

// ── data from the network, at a boot nothing serves ──────────────────────────
// A boot has no service behind it, so the rows data would replicate are never
// built and their faults never surface. Each DataSource that declares a schema
// and has not loaded is handed a small sample of that shape, landed as a fetch
// lands one (value, then onLoad).

interface ShapeField { name: string; type?: string | null; array?: boolean; optional?: boolean; tokens?: readonly string[]; fields?: readonly ShapeField[] }

function feedSchemaSamples(app: Node, samples: { source: string; value: unknown }[]): number {
  const sources: Node[] = [];
  const walk = (n: Node): void => { if (RT.isDataSource(n)) sources.push(n); for (const c of n.children) walk(c); };
  walk(app);
  let fed = 0;
  for (const ds of sources) {
    const d = ds as unknown as { value: unknown; format: string; schema: unknown; method?: string | null; onLoad?: () => void; name?: string };
    if (d.value != null || d.format === "text") continue;
    // a source that writes (POST, PUT, …) holds only the reply to what the
    // program sends: nothing arrives at boot, so nothing is fed
    if (d.method != null && d.method !== "" && d.method !== "GET") continue;
    const shape = d.schema as unknown;
    const value = Array.isArray(shape) ? sampleOf(shape as ShapeField[], 0)
      : shape !== null && typeof shape === "object" && (shape as { arrayRoot?: boolean }).arrayRoot === true && Array.isArray((shape as { fields?: unknown }).fields)
        ? [sampleOf((shape as { fields: ShapeField[] }).fields, 1, 0), sampleOf((shape as { fields: ShapeField[] }).fields, 1, 1)]
        : undefined;
    if (value === undefined) continue;
    samples.push({ source: pathOf(app, ds as unknown as Node), value });
    RT.setBound(ds, "value", value);
    RT.setBound(ds, "loading", false);
    if (typeof d.onLoad === "function") {
      try { d.onLoad.call(ds); } catch (e) { console.error(`[Declare] onLoad on ${declareName(ds)} threw: ${(e as Error)?.message ?? e}`); }
    }
    fed++;
  }
  return fed;
}

/** A small document of a schema's shape: every field present, two records per
 *  list, a literal union's first member, distinct ids so rows keep identity. A
 *  string field whose name says what it holds gets a value of that kind. */
function sampleOf(fields: readonly ShapeField[], depth: number, index = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    // where a recursive schema is cut off, end it the way its data ends: an
    // optional record left out, a list of records empty
    if (f.fields !== undefined && depth >= 3 && (f.optional || f.array)) {
      if (!f.optional) out[f.name] = [];
      continue;
    }
    const one = (i: number): unknown => {
      // a required record is always filled (only a schema no data could meet
      // recurses through required records alone: it stops at 8)
      if (f.fields !== undefined) return depth < 8 ? sampleOf(f.fields, depth + 1, i) : {};
      if (f.tokens !== undefined && f.tokens.length > 0) return f.tokens[0];
      if (f.type === "number") return f.name === "id" ? i + 1 : 1;
      if (f.type === "boolean") return false;
      // a color as data carries it, which a color slot reads
      if (f.type === "Color") return "#808080";
      if (f.name === "id") return `id${i + 1}`;
      return stringFor(f.name, i);
    };
    out[f.name] = f.array ? [one(0), one(1)] : one(index);
  }
  return out;
}

function stringFor(name: string, i: number): string {
  const n = name.toLowerCase();
  const day = `2026-01-${String(15 + i).padStart(2, "0")}`;
  if (/(^|_)(date|day|today|birthday)$|date$|day$/.test(n)) return day;
  if (/^(at|time|timestamp|when)$|_(at|time)$|(created|updated|started|ended|sent|seen|modified)(_?at)?$/.test(n) || /[a-z]At$/.test(name)) return `${day}T09:30:00Z`;
  if (/url$|href$|link$|src$|image$|avatar$/.test(n)) return `https://example.com/${name}/${i + 1}`;
  if (/email$/.test(n)) return `person${i + 1}@example.com`;
  return "sample";
}
