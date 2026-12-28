// engine/rich-views — a rich text's document as views, for a renderer that lays out no whole
// document (the canvas, the GPU, the Mac host; a headless run): main's view path (rich-views.ts),
// over the same document the DOM lays out natively (rich-doc.ts docNodes, backend.ts RichNode).
//
// LAYOUT. Running text — a run of blocks sharing one box — is laid out by the shared flow
// (rich-flow.ts), into pieces. The structure around it is placed by the numbers each node carries,
// as the DOM places it (dom-rich.ts renderNode): a list's markers right-aligned in their column and
// its items' blocks indented past them, items `itemGap` apart and never shorter than a marker's
// line; a quote's blocks indented past a rule as tall as they are; a rule one pixel; a table's
// columns even, `(width − gaps) / n`, its rows `rowGap` apart with a rule under the header; a code
// block a rounded, clipped box whose lines scroll sideways in a scroller that carries the bottom
// padding (an overlay bar sits on the padding, never on a line), a long line never changing its
// height.
//
// VIEWS. What the layout gives is a tree of plain descriptions; the rich text makes them its own
// children, made at run time as `createView` makes them, and replaces them whole on each render.
// A linked run is a link whose follow is its rich text's (`onLink`, else the App's): input.ts
// asks the follow hook a view was given.

import type { RichNode, RichBlock, RichBox, SlotBox } from "../backend.js";
import { isStructural } from "../backend.js";
import { flowRichCanvas, type FlowPiece } from "../rich-flow.js";
import { ellipsize, fontString, textWidth } from "../measure.js";

/** A view to make: its class, its values, its children. */
export interface ViewDesc { tag: "View" | "Text"; props: Record<string, unknown>; kids?: ViewDesc[]; href?: string }

/** The document laid out at `width`: its views, its height, its first baseline (null: it opens
 *  with structure), the right edge of its widest line, the lines it holds, its headings' tops, and
 *  whether `keep` left anything out. */
export interface LaidDoc { views: ViewDesc[]; height: number; firstBaseline: number | null; widest: number; lines: number; anchors: Map<string, number>; cut: boolean; tail?: { view: ViewDesc; room: number }; flowed?: boolean; slots: Record<string, SlotBox> }

/** The inline views' boxes the layout in progress gathers (layoutDoc). */
let SLOTS: Record<string, SlotBox> | null = null;

/** Is the document being laid out one that reads right to left: a list's markers, a quote's bar and a
 *  table's first column at its right? */
let RTL = false;
/** Lay `nodes` out at `width`; `keep` lines at most (0: all). */
export function layoutDoc(nodes: readonly RichNode[], width: number, keep = 0, rtl = false): LaidDoc {
  RTL = rtl;
  const st: LaidDoc = { views: [], height: 0, firstBaseline: null, widest: 0, lines: 0, anchors: new Map(), cut: false, slots: {} };
  const budget = { left: keep > 0 ? keep : Infinity };
  SLOTS = st.slots;
  try { st.height = layoutNodes(nodes, Math.max(0, width), 0, 0, st.views, st, budget); } finally { SLOTS = null; }
  if (st.cut) endCut(st);
  return st;
}

/** A node's track within `width` from `x`: its insets, a capped box, its alignment. */
function track(box: RichBox | undefined, x: number, width: number): [number, number] {
  if (box === undefined) return [x, width];
  const inner = Math.max(0, width - box.ml - box.mr);
  const w = box.maxWidth > 0 ? Math.min(inner, box.maxWidth) : inner;
  const free = inner - w;
  return [x + box.ml + (box.align === "center" ? free / 2 : box.align === "right" ? free : 0), w];
}
const sameBox = (a: RichBox | undefined, b: RichBox | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.ml === b.ml && a.mr === b.mr && a.maxWidth === b.maxWidth && a.align === b.align);

/** Lay `nodes` out from (`x`, `y`) at `width` into `out`; the y after them. */
function layoutNodes(nodes: readonly RichNode[], width: number, x0: number, y0: number, out: ViewDesc[], st: LaidDoc, budget: { left: number }): number {
  let y = y0;
  for (let i = 0; i < nodes.length;) {
    const n = nodes[i];
    if (!isStructural(n)) {
      // running text: the blocks that follow it in the same box flow as one
      const group: RichBlock[] = [n];
      let j = i + 1;
      while (j < nodes.length && !isStructural(nodes[j]) && sameBox((nodes[j] as { box?: RichBox }).box, n.box)) group.push(nodes[j++] as RichBlock);
      const [x, w] = track(n.box, x0, width);
      y = flow(group, w, x, y, out, st, budget);
      i = j;
      continue;
    }
    i++;
    if (budget.left <= 0) { st.cut = true; break; }
    y += n.gapBefore;
    const [x, w] = track(n.box, x0, width);
    switch (n.tag) {
      case "rule":
        out.push(rect(x, y, w, 1, n.color));
        y += 1;
        break;
      case "quote": {
        const top = y;
        y = layoutNodes(n.blocks, Math.max(0, w - n.indent), RTL ? x : x + n.indent, y, out, st, budget);
        out.push(rect(RTL ? x + w - n.ruleWidth : x, top, n.ruleWidth, Math.max(1, y - top), n.ruleColor));
        break;
      }
      case "list":
        n.items.forEach((it, k) => {
          // (an item the line budget has no room for is not laid out — nor its marker: a bullet
          // spends no line of its own)
          if (budget.left <= 0) { st.cut = true; return; }
          if (k > 0) y += n.itemGap;
          const top = y;
          const marker: ViewDesc[] = [];
          flow([RTL && it.marker.align === "right" ? { ...it.marker, align: "left" } : it.marker], n.markerBox, RTL ? x + w - n.markerBox : x, top, marker, null, { left: Infinity });
          out.push(...marker);
          const end = layoutNodes(it.blocks, Math.max(0, w - n.indent), RTL ? x : x + n.indent, top, out, st, budget);
          y = top + Math.max(end - top, Math.round(it.marker.fontSize * it.marker.lineHeight));
        });
        break;
      case "code": {
        // the box (clipped, rounded) and its bar; the scroller carries the lines and the bottom padding
        const lines: ViewDesc[] = [];
        // (code reads left to right anywhere)
        const right = RTL;
        RTL = false;
        const inner = flow([n.block], Infinity, 0, 0, lines, null, budget);
        if (right) for (const l of lines) l.props.direction = "leftToRight";
        RTL = right;
        const height = n.pad + inner + n.pad;
        const kids: ViewDesc[] = [];
        if (n.bar !== null) kids.push(rect(0, 0, n.bar.width, height, n.bar.color));
        kids.push({ tag: "View", props: { x: n.padLeft, y: n.pad, width: Math.max(0, w - n.padLeft - n.pad), height: inner + n.pad, scrolls: "x" }, kids: lines });
        out.push({ tag: "View", props: { x, y, width: w, height, fill: n.fill, cornerRadius: n.radius, clip: true }, kids });
        y += height;
        break;
      }
      case "table": {
        const cols = Math.max(1, n.header.length);
        const cw = Math.max(0, (w - (cols - 1) * n.gap) / cols);
        const row = (cells: readonly RichBlock[]): void => {
          let tallest = 0;
          cells.forEach((c, k) => { tallest = Math.max(tallest, flow([{ ...c, gapBefore: 0, ...(RTL && c.align === undefined ? { align: "right" as const } : {}) }], cw, x + (RTL ? cols - 1 - k : k) * (cw + n.gap), y, out, null, { left: Infinity }) - y); });
          y += tallest;
        };
        row(n.header);
        y += n.rowGap;
        out.push(rect(x, y, w, 1, n.ruleColor));
        y += 1;
        for (const cells of n.rows) { y += n.rowGap; row(cells); }
        break;
      }
    }
  }
  return y;
}

/** Running text: `blocks` flowed at `width` from (`x`, `y`) into `out`; the y after them. `st`
 *  (null for a marker or a cell's own flow) gathers the document's lines, baseline and anchors. */
function flow(blocks: RichBlock[], width: number, x: number, y: number, out: ViewDesc[], st: LaidDoc | null, budget: { left: number }): number {
  const unbounded = !Number.isFinite(width);
  const f = flowRichCanvas(blocks, unbounded ? 1e7 : width, undefined, undefined, { ...(Number.isFinite(budget.left) ? { keep: budget.left } : {}), rtl: RTL });
  if (Number.isFinite(budget.left)) {
    if (st !== null && f.lines > budget.left) st.cut = true;
    budget.left -= f.lines;
  }
  for (const p of f.views) {
    const v = viewOf(p, x, y);
    out.push(v);
    if (st !== null && v.tag === "Text") st.tail = { view: v, room: x + width - (v.props.x as number) };
  }
  // (its inline views' boxes, in the document's coordinates — wherever this flow sits)
  if (SLOTS !== null) for (const [k, b] of Object.entries(f.slots)) SLOTS[k] = { x: x + b.x, y: y + b.y, width: b.width, height: b.height };
  if (st !== null) {
    st.lines += f.lines;
    // (the document's first line: its first flow's — classes/rich-text.ts claims it only when the
    // document opens with running text)
    if (st.flowed !== true) { st.flowed = true; if (f.firstBaseline !== null) st.firstBaseline = y + f.firstBaseline; }
    st.widest = Math.max(st.widest, x + f.widest);
    for (const [slug, at] of f.anchors) if (!st.anchors.has(slug)) st.anchors.set(slug, y + at);
  }
  return y + f.height;
}

/** The last line kept of a document that goes on ends with an ellipsis, though its own block ended there
 *  (one cut inside a block has it already: rich-flow.ts). */
function endCut(st: LaidDoc): void {
  if (st.tail === undefined || !Number.isFinite(st.tail.room)) return;
  const p = st.tail.view.props as { text: string; width: number; fontFamily: string; fontSize: number; fontWeight: never; italic: boolean; letterSpacing: number };
  if (p.text.endsWith("\u2026")) return;
  const f = fontString({ fontFamily: p.fontFamily, fontSize: p.fontSize, fontWeight: p.fontWeight, italic: p.italic });
  p.text = ellipsize(p.text, f, st.tail.room, p.letterSpacing);
  p.width = Math.ceil(textWidth(p.text, f, p.letterSpacing)) + 2;
}

/** A piece as the view that shows it, offset to (`x`, `y`). */
function viewOf(p: FlowPiece, x: number, y: number): ViewDesc {
  if (p.kind === "rect") return rect(x + p.x, y + p.y, p.width, p.height, p.fill);
  const { kind: _k, onClick: _c, href, x: px, y: py, ...props } = p;
  // (placed already, at its left: only the order inside it is the paragraph's)
  return { tag: "Text", props: { ...props, x: x + px, y: y + py, ...(RTL ? { direction: "rightToLeft", textAlign: "left" } : {}) }, ...(href !== undefined ? { href } : {}) };
}

function rect(x: number, y: number, width: number, height: number, fill: number | null): ViewDesc {
  return { tag: "View", props: { x, y, width, height, fill } };
}
