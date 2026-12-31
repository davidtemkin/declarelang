// mac-backend — the NATIVE realization of the Surface protocol: a retained
// CALayer tree on the far side of a command buffer.
//
// THE SPLIT (docs/system-design/native-host.md §4). The runtime is unchanged
// and unaware: it drives this backend exactly as it drives the DOM one. What
// crosses to Swift is *final geometry* — one flat op buffer per settle, posted
// once, applied inside one CATransaction. Nothing is read back on the hot
// path; the host answers only two questions (text metrics, image size), both
// on the cold path.
//
// WHAT STAYS IN JS. Everything the canvas backend already proved the runtime
// can own: the scene model (geometry, order, clip, scroll offsets), the HIT
// WALK (reverse child order, isPointInPath clip subtraction, ignoreclip
// exemption, scroll-frame correction), and scroll routing. Keeping the model
// here means the native host never needs a second copy of the hit rules —
// the two renderers cannot disagree because there is one implementation of
// the decision and two of the drawing.
//
// WHAT CROSSES. Ops are [opcode, id, …args] arrays, batched into one array
// and JSON-posted at flush. Opcodes are ints so the wire stays small; strings
// (colors, text, path data) ride verbatim. A surface is an integer id — the
// Swift side keeps id → CALayer.

import { rasterPad } from "./draw.js";
import { IDENTITY as IDENTITY_AFFINE, apply as applyAffine, fromParts as affineFromParts, invert as invertAffine, isIdentity as affineIsIdentity, rotationOf as affineRotationOf, scaleOf as affineScaleOf, type Affine } from "./affine.js";
import { applyH, frontFacing, homography, inFront, invertH } from "./projective.js";
import type { MaskSpec,
  Surface, RenderBackend, InputSink, EditableSpec, RichNode, SlotBox, Stretch, InputWants,
} from "./backend.js";
import type { DisplayList, DrawOp } from "./draw.js";
import { effectiveFamily, type TextStyle } from "./measure.js";
import { colorToCss, insetSides, isGradient, radiusFit, strokeUniform, type BoxStroke, type Fill, type Filter, type Gradient, type Inset, type Radius, type Shadow } from "./value.js";
import { routeInput, type HitTarget } from "./input.js";
import { hitWalk, wheelWalk, traceWalk, contentExtentOf, insideRoundedBox, cursorAt, type SceneSurface } from "./scene-walk.js";
import { strokeSides } from "./stroke-sides.js";
import { hintsOf } from "./purpose.js";


/** The root-space point of the wheel being walked (set at the wheel entry,
 *  read where a claimant hears it): every pointer event carries both frames. */
let WHEEL_ROOT = { x: 0, y: 0 };

// ── the wire ────────────────────────────────────────────────────────────────

/** A filter function as the Swift side reads it: `fn` plus its one argument
 *  (`v`), colours as CSS text — the SHADOW op's own convention. */
function wireFilter(f: Filter): Record<string, unknown> {
  switch (f.fn) {
    case "blur": return { fn: "blur", v: f.radius };
    case "hueRotate": return { fn: "hueRotate", v: f.degrees };
    case "colorize": return { fn: "tint", color: colorToCss(f.color) };   // the host's wire name
    case "shadow": return { fn: "shadow", dx: f.dx, dy: f.dy, blur: f.blur, color: colorToCss(f.color) };
    default: return { fn: f.fn, v: f.amount };
  }
}

export const OP = {
  CREATE: 1, DESTROY: 2, INSERT: 3, ROOT: 4,
  GEOM: 5, FILL: 6, GRADIENT: 7, RADIUS: 8, STROKE: 9, SHADOW: 10,
  VISIBLE: 11, OPACITY: 12, SCALE: 13, CLIP: 14, BOXCLIP: 15,
  TEXT: 16, TEXTSTYLE: 17, DRAW: 18, IMAGE: 19, STRETCH: 20,
  SCROLL: 21, SCROLLPOS: 22, CURSOR: 23, EDIT: 24, EDITFOCUS: 25,
  RICH: 26, RICHSCROLL: 27, EMBED: 28, IGNORECLIP: 29,
  SCROLLX: 30, SCROLLXPOS: 31, PAGEFILL: 32,
  IGNORESCROLL: 33, RICHWIDTH: 34, BLEND: 35, BACKDROP: 36, TINT: 37,
  ROTATE: 38, MEDIA: 39,
  EDITSEL: 41,
  /** The host's scroll process (scrolling.md "The scroll process"): a view
   *  that claims the wheel (`onWheel`) so the host's walk hands it the stream
   *  instead of scrolling; and a glide request — (axis, to, duration, bezier). */
  WHEELCLAIM: 42, SCROLLGLIDE: 43,
  /** The filter tier (graphics-pass.md §1): the node's own painted subtree
   *  through `layer.filters` (+ the layer's own shadow for a shadow-of-alpha). */
  FILTER: 44,
  /** The soft mask (graphics-pass.md §2): a gradient's alpha, or a stencil node's painted alpha. */
  MASK: 45,
  /** The whole paint transform as one affine (graphics-pass.md §5): a b c d e f, y-down local space. */
  TRANSFORM: 46,
  /** Where a contain/cover fit sits in the box: alignX alignY tokens. */
  IMAGEALIGN: 47,
  /** The third dimension: rotateX rotateY translateZ backfaceHidden — or null (LayerTree case 48). */
  TRANSFORM3D: 48,
  /** This node is the eye for its children: perspective px (0 = none) (case 49). */
  PERSPECTIVE: 49,
  /** How the node's subtree resamples its images and drawings: "smooth" or "pixelated" (case 50). */
  SCALING: 50,
  /** A change judged after it landed, corrected: (from, text) — applied as one
   *  undoable edit while the field still holds `from` (case 51). */
  EDITAPPLY: 51,
  /** Whether a scroller shows its bars: 1 or 0 (case 52). */
  SCROLLBAR: 52,
  /** Paint above the siblings that are not: 1 or 0 (case 53). */
  ONTOP: 53,
  /** Hold at an edge as a pane scrolls (`Scroll.stays`): (pane id, 1 = y / 0 = x, from, to, shift0,
   *  shift1), or null (case 54). */
  STAY: 54,
  /** Where a scroll may rest: (xs | null, ys | null), content offsets (case 55). */
  SNAP: 55,
  /** The cuts of a nine-slice image, in from its top, right, bottom and left, or null (case 56). */
  SLICE: 56,
} as const;

/** A Declare easing token as the cubic bezier the host animates with — the
 *  platform's motion honoring the program's curve (scrolling.md: "where a
 *  provider can honor a Declare motion curve it does"). Penner's families as
 *  their standard CSS approximations; unknown → cubicOut, the scroll default. */
const GLIDE_BEZIERS: Record<string, [number, number, number, number]> = {
  linear: [0, 0, 1, 1], ease: [0.25, 0.1, 0.25, 1],
  easeIn: [0.11, 0, 0.5, 0], easeOut: [0.5, 1, 0.89, 1], easeBoth: [0.45, 0, 0.55, 1],
  sineIn: [0.12, 0, 0.39, 0], sineOut: [0.61, 1, 0.88, 1], sineBoth: [0.37, 0, 0.63, 1],
  quadIn: [0.11, 0, 0.5, 0], quadOut: [0.5, 1, 0.89, 1], quadBoth: [0.45, 0, 0.55, 1],
  cubicIn: [0.32, 0, 0.67, 0], cubicOut: [0.33, 1, 0.68, 1], cubicBoth: [0.65, 0, 0.35, 1],
  quartIn: [0.5, 0, 0.75, 0], quartOut: [0.25, 1, 0.5, 1], quartBoth: [0.76, 0, 0.24, 1],
  quintIn: [0.64, 0, 0.78, 0], quintOut: [0.22, 1, 0.36, 1], quintBoth: [0.83, 0, 0.17, 1],
  expoIn: [0.7, 0, 0.84, 0], expoOut: [0.16, 1, 0.3, 1], expoBoth: [0.87, 0, 0.13, 1],
  circIn: [0.55, 0, 1, 0.45], circOut: [0, 0.55, 0.45, 1], circBoth: [0.85, 0, 0.15, 1],
  backIn: [0.36, 0, 0.66, -0.56], backOut: [0.34, 1.56, 0.64, 1], backBoth: [0.68, -0.6, 0.32, 1.6],
};
function glideBezier(easing: string | undefined): [number, number, number, number] {
  return GLIDE_BEZIERS[easing ?? "cubicOut"] ?? GLIDE_BEZIERS.cubicOut;
}
type Glide = { duration?: number; easing?: string };

/** The host side of the bridge — provided by the Swift shell before boot. */
export interface MacHost {
  /** Apply one settle's ops (a JSON array of arrays) inside one CATransaction. */
  /** The same, with the GEOMETRY ops as binary records (flushOps): `geoms`
   *  holds `n` records of [seq, id, x, y, width, height], `seq` being the JSON
   *  op index the record precedes — the host applies both in that one order. */
  commitGeom?(json: string, geoms: Float64Array, n: number): void;
  commit(json: string): void;
  /** Measure text: returns [width, ascent, descent, capAscent]. Cold path. */
  measure(text: string, font: string, letterSpacing: number): number[];
  /** Natural size of a loaded image handle: [w, h]. */
  imageSize(handle: number): number[];
  /** Finish a drawing, handed over in its binary form (encodeRecording) with its
   *  bounds, at `density` device px per view unit. Answers a handle for the
   *  DRAW op to carry: > 0 = a bitmap made now, < 0 = the host describes the
   *  recording as layers, 0 = nothing could be made. Runs on the calling
   *  (runtime) thread; the recording crosses once. */
  drawRaster?(id: number, nums: Float64Array, at: Uint32Array, strs: readonly string[],
              bx: number, by: number, bw: number, bh: number, density: number, pixelated: number): number;
  /** Read back a native editable's current value (focus/blur sync). */
  editValue?(id: number): string;
  /** Lay a rich-text flow out natively and answer its height (cold path). */
  /** Each answers what the flow says of itself: [its height, its first line's baseline (-1: none), its
   *  widest line's right edge, its inline views' boxes as JSON ("": none)]. */
  /** False on a host with no text engine that lays a whole document out (gpu/remote-host.ts): it is
   *  given the document as views, and none of the `rich…` calls below. */
  readonly laysRichText?: boolean;
  richLayout(id: number, blocksJson: string, selectable: boolean, width: number): RichFacts;
  richWidth(id: number, width: number): RichFacts;
  richFacts(id: number): RichFacts;
  /** How far down its flow a heading is, by slug (-1: none). */
  richAnchor(id: number, slug: string): number;
  /** Clamp a laid-out flow to `lines` (0 lifts it); answers the new height, or
   *  -1 when that node has no flow. */
  richClamp(id: number, lines: number): RichFacts;
}

function host(): MacHost {
  const h = (globalThis as unknown as { __declareMacHost?: MacHost }).__declareMacHost;
  if (h === undefined) throw new Error("mac backend: no host bridge installed");
  return h;
}

/** The op buffer. Batched per settle and flushed by the frame pump — one
 *  crossing per frame no matter how many attributes changed. */
const ops: unknown[][] = [];
let flushScheduled = false;

function emit(op: number, id: number, ...args: unknown[]): void {
  ops.push([op, id, ...args]);
  scheduleFlush();
}

/** The host ends its frames (`__declareFrameEnd`, the Mac host's own runtime tick): then every
 *  change — made in a frame, or between frames by an event or a timer — goes as a frame ends,
 *  one flush a frame, and the frame callback only asks for the frame. */
let frameEnds = false;
function flushFromFrame(): void { if (!frameEnds) flushOps(); }

/** One flush per displayed frame, however many ops it carries. */
function scheduleFlush(): void {
  if (!flushScheduled) {
    flushScheduled = true;
    // The frame pump: rAF is the display link on the native side, so a flush
    // lands exactly once per displayed frame (never per attribute write).
    const raf = (globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => void }).requestAnimationFrame;
    if (typeof raf === "function") raf(flushFromFrame);
    else queueMicrotask(flushOps);
  }
}

/** The host's frame is done — its callbacks run and settled (`__declareFrameEnd`, called by the
 *  Mac host once a frame's callbacks and their microtasks have run): what changed is sent now,
 *  to be shown at the next refresh, rather than by the next frame's callbacks a refresh later. */
export function macFrameEnd(): void {
  frameEnds = true;
  if (flushScheduled) flushOps();
}

/** How many ops the current (unflushed) settle produced — benchmarks only. */
export function countOps(): number { return ops.length + geomN; }
/** The serialized size of the pending buffer, for measuring the crossing. */
export function peekOps(): number { return JSON.stringify(ops).length; }

/** Heard at every flush, whether it sends anything or not: the program may have changed (engine/mac-semantics.ts). */
let flushed: (() => void) | null = null;
export function onMacFlush(f: (() => void) | null): void { flushed = f; }

export function flushOps(): void {
  flushed?.();
  payOwedDrawings();        // before the flag drops: its DRAW ops ride this flush
  flushScheduled = false;
  // LAYOUT HAS SETTLED — re-clamp every scroller before the ops cross. Nothing
  // to send — no ops, and no geometry records (geometry rides its own buffer,
  // emitGeom, so a frame that only moves things has records and no ops) — means
  // nothing moved, so there is nothing to re-clamp — and a request held for a
  // box changing in the same update (scrollToY's wantY) has no such change to
  // wait for: it is spent, or a LATER change of the box (a pane shrinking long
  // after a scroll to the end) would land it, dragging the offset to an end the
  // program asked for frames ago.
  if (ops.length === 0 && geomN === 0) { for (const sc of scrollers) sc.wantY = null; return; }
  reclampScrollers();
  const json = JSON.stringify(ops);
  ops.length = 0;
  geomAt.clear();
  commitOps(json);
}

// ── GEOMETRY, BINARY ─────────────────────────────────────────────────────────
// GEOM is 97% of the op stream under motion (calendar mode: 147K of 151K ops,
// 8.4 MB of JSON for one window — serialized here, parsed back into NSNumbers
// on the host). It rides a Float64Array instead: six numbers per op, copied
// out whole by the host (Bridge.swift commitGeom). `seq` keeps the one order —
// the record applies right before the JSON op at that index. A host without
// commitGeom, or `__declareJsonGeom`, keeps everything in JSON.
const GEOM_REC = 6;
let geomBuf = new Float64Array(GEOM_REC * 4096);
let geomN = 0;
let binaryGeom: boolean | null = null;
/** Each surface's geometry record in the pending flush: its index in `ops` (JSON) or its
 *  record number (binary). A surface gets ONE record a flush — setX, setY and a size change
 *  in the same frame each used to add a whole one, and the host applies every one in full,
 *  its children re-placed each time (the market map's scrub: 54% of its records). A second
 *  change overwrites the first record's numbers where it stands: the final box arrives at
 *  the first record's place, which ends in the same state — INSERT places a view with the
 *  box it has, and a parent's own GEOM re-places its children. */
const geomAt = new Map<number, number>();
function emitGeom(id: number, x: number, y: number, w: number, h: number): void {
  if (binaryGeom === null) binaryGeom = typeof host().commitGeom === "function" && (globalThis as { __declareJsonGeom?: boolean }).__declareJsonGeom !== true;
  const at = geomAt.get(id);
  if (!binaryGeom) {
    if (at !== undefined) { const op = ops[at]; op[2] = x; op[3] = y; op[4] = w; op[5] = h; return; }
    geomAt.set(id, ops.length);
    emit(OP.GEOM, id, x, y, w, h);
    return;
  }
  if (at !== undefined) { const o = at * GEOM_REC; geomBuf[o + 2] = x; geomBuf[o + 3] = y; geomBuf[o + 4] = w; geomBuf[o + 5] = h; return; }
  geomAt.set(id, geomN);
  if ((geomN + 1) * GEOM_REC > geomBuf.length) { const b = new Float64Array(geomBuf.length * 2); b.set(geomBuf); geomBuf = b; }
  const o = geomN * GEOM_REC;
  geomBuf[o] = ops.length; geomBuf[o + 1] = id; geomBuf[o + 2] = x; geomBuf[o + 3] = y; geomBuf[o + 4] = w; geomBuf[o + 5] = h;
  geomN++;
  scheduleFlush();
}

function commitOps(json: string): void {
  const n = geomN;
  geomN = 0;
  if (n > 0) host().commitGeom!(json, geomBuf, n);
  else host().commit(json);
}

/** Every live scrolling surface, so the post-settle sweep can find them
 *  without walking the tree. Membership follows setScroll/setScrollX. */
const scrollers = new Set<MacSurface>();

/** Surfaces whose drawing waits to be seen (MacSurface.setDrawing). */
const owedDrawings = new Set<MacSurface>();
/** Make every owed drawing that is now shown — once per flush, which catches
 *  every way back into view: its own flag, an ancestor's, a move into a shown
 *  subtree. A parent walk per owed surface, against a raster of milliseconds. */
function payOwedDrawings(): void {
  if (owedDrawings.size === 0) return;
  for (const s of [...owedDrawings]) if (s.shownAnywhere()) s.finishDrawing();
}

/** The browser's half of the scroll contract, which this backend has to do by
 *  hand: WHEN THE CONTENT OR THE BOX CHANGES, THE OFFSET IS RE-CLAMPED AND THE
 *  RANGE RE-PUBLISHED.
 *
 *  A DOM scroller gets this free — shrink the content under a scrolled element
 *  and the browser pulls `scrollTop` back to the new maximum, fires `scroll`,
 *  and resizes the bar. Here both halves were missing, and a resize is exactly
 *  when both bite:
 *
 *    • THE STRANDED OFFSET. Scroll weather's pane to the bottom at 900x568
 *      (offset 1144), then widen to 1280x900: the content re-flows shorter and
 *      the viewport grows, so the real maximum collapses — but the offset
 *      stayed at 1144 and the pane rendered past the end of its own content,
 *      two-thirds of the window empty. That is the "grey areas".
 *    • THE STALE RANGE. The host learns a scroller's extent ONLY from
 *      SCROLLPOS, i.e. only when someone scrolls. Until then its scrollbar is
 *      sized from the pre-resize content, so the thumb is the wrong length and
 *      a drag maps to the wrong place — "won't scroll far enough". The wheel
 *      looked fine because that path recomputes the extent on every event; it
 *      is everything driven by the PUBLISHED extent that was wrong.
 *
 *  Runs at flush, not in the geometry setters: extent is a property of the
 *  whole subtree, so it is only knowable once the settle that moved things has
 *  finished. Publishing on an extent change (not just an offset change) is what
 *  fixes the scrollbar; `setScrollOffset` notifies the view so `scrollY` agrees,
 *  exactly as the DOM's scroll event does. */
function reclampScrollers(): void {
  for (const sc of scrollers) {
    if (sc.scrolls) {
      const ext = sc.pageExtentY();
      const max = Math.max(0, ext - sc.viewportH);
      // a request scrollToY held short lands now, and always reports
      const want = sc.wantY;
      sc.wantY = null;
      const next = want !== null ? Math.min(max, want) : Math.min(max, Math.max(0, sc.scrollOffset));
      if (want !== null) { sc.publishedExtent = ext; sc.setScrollOffset(next); emit(OP.SCROLLPOS, sc.id, next, ext); }
      else if (next !== sc.scrollOffset || ext !== sc.publishedExtent) {
        sc.publishedExtent = ext;
        // An extent-only change publishes the RANGE and leaves the offset to
        // the host (null): the host owns the offset between fact reports, and
        // re-stating a frame-old number would drag a live scroll back.
        if (next !== sc.scrollOffset) { sc.setScrollOffset(next); emit(OP.SCROLLPOS, sc.id, next, ext); }
        else emit(OP.SCROLLPOS, sc.id, null, ext);
      }
    }
    if (sc.scrollsX) {
      const extX = sc.pageExtentX();
      const nextX = Math.min(Math.max(0, extX - sc.viewportW), Math.max(0, sc.scrollXOffset));
      if (nextX !== sc.scrollXOffset || extX !== sc.publishedExtentX) {
        sc.publishedExtentX = extX;
        if (nextX !== sc.scrollXOffset) { sc.scrollXOffset = nextX; sc.notifyScrollX(nextX); emit(OP.SCROLLXPOS, sc.id, nextX, extX); }
        else emit(OP.SCROLLXPOS, sc.id, null, extX);
      }
    }
  }
}

let nextId = 1;

// ── the surface ─────────────────────────────────────────────────────────────

/** One view's retained state. The fields are the SCENE MODEL (the same one the
 *  canvas backend keeps) — every setter both records the value and emits the
 *  op that mirrors it into the layer tree. */
// ── A RECORDING, AS THE HOST READS IT ───────────────────────────────────────
//
// A recording crosses to the host once per drawing (MacHost.drawRaster), and
// the host reads NUMBERS: each op its opcode and arguments in one Float64Array,
// `at` saying where each op starts, strings (colours, text, fonts) in a table
// beside it. Swift reads that in place (Recording.swift) — no JSON on either
// side and nothing boxed per op. The web renderers replay the recording's own
// objects and never see this form.
//
//   fillStyle / strokeStyle      [code, s]                    s = index into strs
//   fillGrad / strokeGrad        [code, kind, nc, …coords, ns, …(offset, s)]
//                                  kind 0 linear · 1 radial · 2 conic
//   set                          [code, key, tag, v]          key = SET_KEYS index;
//                                  tag 0 number · 1 string (v = s) · 2 boolean (v = 0/1)
//   setLineDash                  [code, n, …segments]
//   fillRect / strokeRect / clearRect / rect   [code, x, y, w, h]
//   moveTo / lineTo / translate / scale        [code, x, y]
//   arc                          [code, x, y, r, a0, a1, ccw]
//   arcTo                        [code, x1, y1, x2, y2, r]
//   ellipse                      [code, x, y, rx, ry, rot, a0, a1, ccw]
//   roundRect                    [code, x, y, w, h, list, n, …radii]   list 0 = one number
//   quadraticCurveTo             [code, cpx, cpy, x, y]
//   bezierCurveTo                [code, cp1x, cp1y, cp2x, cp2y, x, y]
//   fill / clip                  [code, rule]                 0 none · 1 nonzero · 2 evenodd
//   fillText / strokeText        [code, s, x, y, maxWidth]    maxWidth NaN = none
//   drawImage                    [code, h, sx, sy, sw, sh, dx, dy, dw, dh]
//   rotate                       [code, angle]
//   transform / setTransform     [code, a, b, c, d, e, f]
//   beginPath closePath stroke save restore resetTransform   [code]
//
// The opcodes and the key order are part of the host contract: Recording.swift
// names the same numbers.
const OPCODE: Readonly<Record<string, number>> = {
  fillStyle: 1, strokeStyle: 3, set: 5, setLineDash: 6,
  fillRect: 7, strokeRect: 8, clearRect: 9,
  beginPath: 10, moveTo: 11, lineTo: 12, arc: 13, arcTo: 14, ellipse: 15, rect: 16, roundRect: 17,
  quadraticCurveTo: 18, bezierCurveTo: 19, closePath: 20,
  fill: 21, stroke: 22, clip: 23, fillText: 24, strokeText: 25, drawImage: 26,
  save: 27, restore: 28, translate: 29, rotate: 30, scale: 31, transform: 32, setTransform: 33, resetTransform: 34,
};
const GRAD_OF: Readonly<Record<string, number>> = { fillStyle: 2, strokeStyle: 4 };
const SET_KEYS = [
  "lineWidth", "lineCap", "lineJoin", "miterLimit", "lineDashOffset",
  "globalAlpha", "globalCompositeOperation",
  "shadowBlur", "shadowColor", "shadowOffsetX", "shadowOffsetY",
  "filter", "font", "textAlign", "textBaseline", "direction",
  "letterSpacing", "wordSpacing", "fontKerning",
  "imageSmoothingEnabled", "imageSmoothingQuality",
];
const SET_INDEX = new Map(SET_KEYS.map((k, i) => [k, i]));
const GRAD_KIND: Readonly<Record<string, number>> = { linear: 0, radial: 1, conic: 2 };

/** A recording in the form the host reads. */
export function encodeRecording(list: DisplayList): { nums: Float64Array; at: Uint32Array; strs: string[] } {
  const nums: number[] = [];
  const at = new Uint32Array(list.ops.length);
  const strs: string[] = [];
  const index = new Map<string, number>();
  const s = (v: string): number => {
    let i = index.get(v);
    if (i === undefined) { i = strs.length; strs.push(v); index.set(v, i); }
    return i;
  };
  const rule = (r: CanvasFillRule | undefined): number => (r === "evenodd" ? 2 : r === "nonzero" ? 1 : 0);
  list.ops.forEach((o: DrawOp, i) => {
    at[i] = nums.length;
    switch (o.op) {
      case "fillStyle": case "strokeStyle":
        if (o.grad) {
          const g = o.grad;
          nums.push(GRAD_OF[o.op], GRAD_KIND[g.kind] ?? 0, g.coords.length, ...g.coords, g.stops.length);
          for (const [off, col] of g.stops) nums.push(off, s(col));
        } else nums.push(OPCODE[o.op], s(o.v ?? "#000"));
        break;
      case "set": {
        const v = o.v;
        nums.push(OPCODE.set, SET_INDEX.get(o.k) ?? -1,
          typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 0,
          typeof v === "string" ? s(v) : typeof v === "boolean" ? (v ? 1 : 0) : v);
        break;
      }
      case "setLineDash": nums.push(OPCODE.setLineDash, o.segments.length, ...o.segments); break;
      case "fillRect": case "strokeRect": case "clearRect": case "rect": nums.push(OPCODE[o.op], o.x, o.y, o.w, o.h); break;
      case "moveTo": case "lineTo": case "translate": case "scale": nums.push(OPCODE[o.op], o.x, o.y); break;
      case "arc": nums.push(OPCODE.arc, o.x, o.y, o.r, o.a0, o.a1, o.ccw ? 1 : 0); break;
      case "arcTo": nums.push(OPCODE.arcTo, o.x1, o.y1, o.x2, o.y2, o.r); break;
      case "ellipse": nums.push(OPCODE.ellipse, o.x, o.y, o.rx, o.ry, o.rot, o.a0, o.a1, o.ccw ? 1 : 0); break;
      case "roundRect": {
        const r = o.radii;
        if (typeof r === "number") nums.push(OPCODE.roundRect, o.x, o.y, o.w, o.h, 0, 1, r);
        else nums.push(OPCODE.roundRect, o.x, o.y, o.w, o.h, 1, r.length, ...r);
        break;
      }
      case "quadraticCurveTo": nums.push(OPCODE.quadraticCurveTo, o.cpx, o.cpy, o.x, o.y); break;
      case "bezierCurveTo": nums.push(OPCODE.bezierCurveTo, o.cp1x, o.cp1y, o.cp2x, o.cp2y, o.x, o.y); break;
      case "fill": case "clip": nums.push(OPCODE[o.op], rule(o.rule)); break;
      case "fillText": case "strokeText": nums.push(OPCODE[o.op], s(o.text), o.x, o.y, o.maxWidth ?? NaN); break;
      case "drawImage": nums.push(OPCODE.drawImage, o.h, o.sx, o.sy, o.sw, o.sh, o.dx, o.dy, o.dw, o.dh); break;
      case "rotate": nums.push(OPCODE.rotate, o.angle); break;
      case "transform": case "setTransform": nums.push(OPCODE[o.op], ...o.m); break;
      default: nums.push(OPCODE[o.op]); break;   // beginPath, closePath, stroke, save, restore, resetTransform
    }
  });
  return { nums: Float64Array.from(nums), at, strs };
}

class MacSurface implements Surface, SceneSurface {
  readonly id = nextId++;
  x = 0;
  y = 0;
  width = 0;
  height = 0;
  visible = true;
  opacity = 1;
  cursorStyle = "";
  scaleK = 1;
  pivotX = 0;
  pivotY = 0;
  rotationDeg = 0;
  scrolls = false;
  scrollOffset = 0;
  private onScrollCb: ((y: number) => void) | null = null;
  private onScrollXCb: ((x: number) => void) | null = null;
  private onScrollingCb: ((active: boolean) => void) | null = null;
  /** The host's `userScrolling` fact as last reported, and whether a GESTURE
   *  (a trackpad stream, its momentum, a bar drag) owns the offset right now —
   *  a request during it is dropped (arbitration rule 1). Both arrive per
   *  frame through macScrollFacts; the model never infers them. */
  scrollingLive = false;
  /** The host's scrollbar thumb is held (scrollbarHeld). */
  private barLive = false;
  scrollbarHeld(): boolean { return this.barLive; }
  gestureLive = false;
  /** A program request past the end this surface knew when it came: settled at the flush. */
  wantY: number | null = null;
  /** Where this surface lived before travelWith moved it (null = at home). */
  private travelHome: MacSurface | null = null;
  parent: MacSurface | null = null;
  readonly children: MacSurface[] = [];
  ignoresClip = false;
  sink: InputSink | null = null;
  /** What the view declared it wants (dbl / hold / touch) — see setInput. */
  wants: InputWants | undefined = undefined;
  /** path clip (path data) and box clip — kept for the HIT walk, which must
   *  subtract exactly what the paint does. */
  private clipData: string | null = null;
  private boxClip = false;
  /** The corner radius, for a box clip's hit shape. */
  private radius: Radius = 0;
  scrollsX = false;
  scrollXOffset = 0;
  /** The extent last PUBLISHED to the host, per axis — what its scrollbar is
   *  currently sized from. `-1` is "never published", so the first sweep after
   *  a scroller appears always states its range. */
  publishedExtent = -1;
  publishedExtentX = -1;
  /** Set when this surface hosts native rich content: its height is answered
   *  by the host's text layout, and its hit region is the box (the overlay
   *  owns interior selection). */
  private richHeight = 0;

  constructor() {
    emit(OP.CREATE, this.id);
  }

  setX(v: number): void { this.x = v; this.geom(); }
  setY(v: number): void { this.y = v; this.geom(); }
  setWidth(v: number): void { this.frameW = v; this.realizeSize(); }
  setHeight(v: number): void { this.frameH = v; this.realizeSize(); }
  private geom(): void { emitGeom(this.id, this.x, this.y, this.width, this.height); }

  /** The MODEL frame, kept apart from the realized box: an EMBEDDED app root
   *  realizes LARGER than its frame along a declared scroll axis — the DOM's
   *  applyRootSize, where the root element grows to the page extent and the
   *  island's scroll box pans over it. A virtual range alone is not enough:
   *  it gave the island somewhere to scroll TO, but the root still clipped at
   *  its frame, so the revealed region was bare host ("scrolling birds in a
   *  desktop window goes black"). The model's width/height are untouched —
   *  realization only. Top level (no parent surface) nothing grows; the page
   *  itself is the scroller there. */
  private frameW = 0;
  private frameH = 0;
  realizeSize(): void {
    const grow = this.appRoot && this.parent !== null;
    const w = grow && this.wantsScrollX ? Math.max(this.frameW, this.pageExtentW) : this.frameW;
    const h = grow && this.wantsScrollY ? Math.max(this.frameH, this.pageExtentH) : this.frameH;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.geom();
  }

  /** The last realized SOLID fill, as css — attachRoot reads it to paint the
   *  page behind a top-level app (the DOM/canvas attachRoot rule, mirrored).
   *  Solid fills only, exactly like the canvas mirror: a gradient app ground
   *  gets no page echo there either. */
  fillCss: string | null = null;
  setFill(fill: Fill): void {
    if (isGradient(fill)) {
      const g = fill as Gradient;
      this.fillCss = null;
      emit(OP.GRADIENT, this.id, { kind: g.kind ?? "linear", angle: g.angle, cx: g.cx ?? 0.5, cy: g.cy ?? 0.5, r: g.r ?? 1,
        stops: g.stops.map((st) => [st.offset, colorToCss(st.color)]) });
    } else {
      this.fillCss = fill === null ? null : colorToCss(fill);
      emit(OP.FILL, this.id, this.fillCss);
    }
  }
  // one number, or the four corners as four args (LayerTree reads a(3) to tell)
  setCornerRadius(r: Radius): void {
    this.radius = r;                   // a box clip's hit shape follows it, as it does on the web
    if (typeof r === "number") emit(OP.RADIUS, this.id, r);
    else emit(OP.RADIUS, this.id, r[0], r[1], r[2], r[3]);
  }
  /** The border: one ring as (width, color), the layer's own border; four
   *  sides that differ as eight args, top first, which the host paints as
   *  bands the way stroke-sides.ts does for the other two renderers. */
  setStroke(s: BoxStroke): void {
    const uni = strokeUniform(s);
    if (uni === undefined) {
      emit(OP.STROKE, this.id, ...strokeSides(s).flatMap((x) => x === null ? [null, null] : [x.width, colorToCss(x.color)]));
      return;
    }
    emit(OP.STROKE, this.id, uni === null ? null : uni.width, uni === null ? null : colorToCss(uni.color));
  }
  setShadow(sh: Shadow | null): void {
    if (sh === null) emit(OP.SHADOW, this.id, null);
    else emit(OP.SHADOW, this.id, sh.dx, sh.dy, sh.blur, colorToCss(sh.color));
  }
  setVisible(v: boolean): void {
    this.visible = v;
    emit(OP.VISIBLE, this.id, v ? 1 : 0);   // its flush pays any drawing below that is seen now
  }
  setOpacity(o: number): void { this.opacity = o; emit(OP.OPACITY, this.id, o); }
  /** The schema token rides the wire verbatim; the Swift side maps it to a
   *  CIFilter for `layer.compositingFilter` (public on macOS — LayerTree
   *  case 35). A compositing filter rides the layer, not the order, so the
   *  restack/clipHost machinery is untouched. */
  setBlend(mode: string): void { emit(OP.BLEND, this.id, mode); }
  /** The frost, natively (LayerTree case 36): the Swift side samples the
   *  layers beneath the node's padded region (CALayer.render(in:)), filters
   *  in encoded sRGB (the DrawReplay color-space precedent) and lands the
   *  result as a masked layer under the node's own fill. [blur, saturate]
   *  ride the wire; null clears. */
  setBackdrop(spec: readonly Filter[] | null): void {
    // the list rides the wire as plain records (Frost.swift reads the chain)
    emit(OP.BACKDROP, this.id, spec === null ? null : spec.map(wireFilter));
  }
  /** The view's own painted subtree, filtered as a group — LayerTree case 44:
   *  Core Image on the node's own layer (`layer.filters`), which macOS 26 still
   *  honours (frostprobe2), plus the layer's own shadow for `shadow(…)`. */
  setFilter(list: readonly Filter[] | null): void {
    emit(OP.FILTER, this.id, list === null ? null : list.map(wireFilter));
  }
  /** The mask — LayerTree case 45: a CAGradientLayer as `layer.mask`, or the
   *  stencil node's subtree rendered to a bitmap at its box (re-rendered per
   *  commit, the frost's epoch rule). A stencil not yet attached sends
   *  nothing; its own attach re-pushes through the model (View.flush). */
  setMask(spec: MaskSpec | null): void {
    if (spec === null) { emit(OP.MASK, this.id, null); return; }
    if (spec.kind === "gradient") {
      const g = spec.gradient;
      emit(OP.MASK, this.id, "gradient", { kind: g.kind ?? "linear", angle: g.angle, cx: g.cx ?? 0.5, cy: g.cy ?? 0.5, r: g.r ?? 1,
        stops: g.stops.map((st) => [st.offset, colorToCss(st.color)]) });
      return;
    }
    const st = spec.stencil.$surface as MacSurface | null;
    if (st === null) return;
    // a mask renders its stencil's layers whether or not the stencil is shown,
    // so the stencil's drawing is never owed
    if (!st.isStencil) { st.isStencil = true; if (owedDrawings.has(st)) st.finishDrawing(); }
    emit(OP.MASK, this.id, "view", st.id, spec.stencil.x + spec.stencil.$positionLead("x"),
      spec.stencil.y + spec.stencil.$positionLead("y"), spec.stencil.width, spec.stencil.height);
  }
  // The host shows one cursor, the one under the pointer (showCursor below):
  // a change here is asked again there once its settle is done.
  setCursor(c: string): void { if (c === this.cursorStyle) return; this.cursorStyle = c; cursorChanged(); }
  /** No CSS pointer-events natively: the hit walk is ours, so an inert
   *  surface simply drops its sink (setInput(null)) — this is a no-op kept
   *  for protocol completeness. The carved-sink rule needs nothing here
   *  because nothing but our own walk ever hit-tests. */
  /** Consulted by hit() below — the walk decides, so the walk must know. */
  pe = "";
  setPointerEvents(mode: string): void { this.pe = mode; }

  /** Rotation rides its own op; the pivot arrives via SCALE (the runtime
   *  always pushes both — view.ts pushTransform), and the Swift side folds
   *  both into one CATransform3D (applyScale). */
  setRotation(deg: number, _px: number, _py: number): void {
    this.rotationDeg = deg;
    this.xform = affineFromParts({ scale: this.scaleK, scaleX: 1, scaleY: 1, rotation: deg, skewX: 0, skewY: 0, pivotX: this.pivotX, pivotY: this.pivotY });
    emit(OP.ROTATE, this.id, deg);
  }

  /** Invert the paint transform (scale, then rotation, about the shared
   *  pivot) — the hit/cursor/wheel walks' transform term, the same inverse
   *  interaction.ts toChildLocal applies (the ONE-WALK rule). */
  invertTransform(lx: number, ly: number): [number, number] {
    if (this.spec3D !== null) {
      const d = this.spec3D;
      const H = homography(this.xform, this.x, this.y, this.pivotX, this.pivotY, d, d.perspective, d.originX, d.originY);
      if (d.backfaceHidden && !frontFacing(H, this.width, this.height)) return [-1e9, -1e9];   // a hidden back is not there to hit
      const inv = invertH(H);
      return inFront(inv, lx + this.x, ly + this.y) ? applyH(inv, lx + this.x, ly + this.y) : [-1e9, -1e9];
    }
    if (affineIsIdentity(this.xform)) return [lx, ly];
    return applyAffine(invertAffine(this.xform), lx, ly);
  }
  /** The whole paint transform about the pivot (affine.ts). The similarity
   *  setters rebuild it; setTransform hands it over whole and the Swift side
   *  folds it into one CATransform3D (case 46). */
  xform: Affine = IDENTITY_AFFINE;
  spec3D: { rotateX: number; rotateY: number; translateZ: number; backfaceHidden: boolean; perspective: number; originX: number; originY: number } | null = null;
  setTransform3D(spec: typeof this.spec3D): void {
    this.spec3D = spec;
    if (spec === null) emit(OP.TRANSFORM3D, this.id, null);
    // the pivot rides along: the affine folds it in, so no SCALE op carries it
    else emit(OP.TRANSFORM3D, this.id, spec.rotateX, spec.rotateY, spec.translateZ, spec.backfaceHidden ? 1 : 0, this.pivotX, this.pivotY);
  }
  setPerspective(px: number): void { emit(OP.PERSPECTIVE, this.id, px); }
  setTransform(m: Affine, px: number, py: number): void {
    this.xform = m; this.pivotX = px; this.pivotY = py;
    this.scaleK = affineScaleOf(m); this.rotationDeg = (affineRotationOf(m) * 180) / Math.PI;
    emit(OP.TRANSFORM, this.id, m[0], m[1], m[2], m[3], m[4], m[5]);
  }

  setScale(scale: number, px: number, py: number): void {
    this.scaleK = scale; this.pivotX = px; this.pivotY = py;
    this.xform = affineFromParts({ scale, scaleX: 1, scaleY: 1, rotation: this.rotationDeg, skewX: 0, skewY: 0, pivotX: px, pivotY: py });
    emit(OP.SCALE, this.id, scale, px, py);
  }

  /** The composed scale a drawing is seen at, at rest (backend.ts). The host
   *  DESCRIBES most recordings as layers, which the render server rasterizes
   *  under any transform; the remainder — text, focal radials, filters — it
   *  rasters into a bitmap at the backing scale, and that bitmap was stretched
   *  under a view scale. This hands the host the density to raster that
   *  remainder at, the same fix the DOM backend makes for the same softness. */
  /** `scaling` (backend.ts). The host shows a pixelated subtree's image and
   *  drawing layers through the nearest-pixel filter (LayerTree case 50); the
   *  drawings below are remade, at one pixel per unit or back at the scale. */
  private scalingMode = "";
  setScaling(mode: string): void {
    this.scalingMode = mode === "pixelated" ? "pixelated" : "";
    emit(OP.SCALING, this.id, this.scalingMode === "" ? "smooth" : "pixelated");
    const remake = (s: MacSurface): void => {
      if (s.drawing !== null) { if (s.shownAnywhere()) s.finishDrawing(); else owedDrawings.add(s); }
      for (const c of s.children) remake(c);
    };
    remake(this);
  }
  /** Under a `pixelated` view: this one or an ancestor. */
  pixelated(): boolean {
    for (let s: MacSurface | null = this; s !== null; s = s.parent) if (s.scalingMode !== "") return true;
    return false;
  }

  setRasterScale(k: number): void {
    this.rasterScale = k;
    if (this.pixelated()) return;              // (a pixelated drawing's density does not follow the scale)
    // a described drawing is exact at any scale; only a bitmap is remade
    if (this.drawing === null || this.bitmapK === 0 || Math.abs(this.bitmapK - k) <= 1e-3 * Math.max(1, k)) return;
    if (this.shownAnywhere()) this.finishDrawing(); else owedDrawings.add(this);
  }

  setClip(pathData: string | null): void {
    this.clipData = pathData;
    emit(OP.CLIP, this.id, pathData);
  }
  setBoxClip(on: boolean): void {
    this.boxClip = on;
    emit(OP.BOXCLIP, this.id, on ? 1 : 0);
  }
  /** The content inset (`View.padding`). Nothing crosses to the host: the
   *  leading half already rode over in the children's own POS ops (view.ts
   *  shifts the position on its way to the seam), and the trailing half is
   *  consumed HERE, in the extent this side computes and sends with every
   *  SCROLLPOS — a padded scroller stops the full bottom inset past its last
   *  child. */
  private padBottom = 0;
  private padRight = 0;
  setPadding(inset: Inset): void {
    const [, right, bottom] = insetSides(inset);
    this.padRight = right;
    this.padBottom = bottom;
  }
  setIgnoreClip(on: boolean): void {
    this.ignoresClip = on;
    // The host needs this too, not just the hit walk: a CALayer's
    // masksToBounds is all-or-nothing, so an exempt child has to be lifted out
    // of the clipping layer the way the DOM backend lifts one out of its inner
    // clip box. Without it the dock's label pill — which sits well above its
    // own parent's box — was clipped away entirely.
    emit(OP.IGNORECLIP, this.id, on ? 1 : 0);
  }

  /** Fixed chrome: this surface does not ride its scroller's content. The host
   *  realizes it by hosting the layer on the scroller's OWN layer rather than
   *  the content layer that translates — the same escape shape `setIgnoreClip`
   *  uses, one property over.
   *
   *  Was absent entirely until 2026-08-05, which the seam table (test/seam.test.mjs)
   *  had recorded as a GAP and gate-baseline.json had sized: `ignorescroll`'s
   *  1.17% structural figure WAS this hole, since no pixel test can see an
   *  absence unless something is actually scrolled under the pinned thing. */
  /** Retained for the wheel walk (wheelTo): pinned chrome reads FRAME
   *  coordinates, not the scrolled content's. The Swift side owns the
   *  visual realization; this is the model's copy of the same fact. */
  ignoresScroll = false;
  setIgnoreScroll(on: boolean): void {
    this.ignoresScroll = on;
    emit(OP.IGNORESCROLL, this.id, on ? 1 : 0);
  }

  /** Above its siblings (a view that ignores the scroll or stays, or was raised over one): painted,
   *  and hit, after them. */
  onTop = false;
  setOnTop(on: boolean): void {
    if (on === this.onTop) return;
    this.onTop = on;
    emit(OP.ONTOP, this.id, on ? 1 : 0);
  }

  /** `scrollBehavior` (scroll-behavior.ts). A view that STAYS at an edge is held there by the host, in
   *  the frame that scrolls its pane; its shift is worked out here too, for the hit walk. A change
   *  needs nothing: its attributes follow the scroll as the program's values do. */
  private stay: { pane: MacSurface; axis: "x" | "y"; from: number; to: number; shift0: number; shift1: number } | null = null;
  setScrollPlan(plan: import("./scroll-behavior.js").ScrollPlan | null): boolean {
    const pane = plan !== null && plan.kind === "stay" ? plan.pane.$surface as MacSurface | null : null;
    if (plan === null || plan.kind !== "stay" || !(pane instanceof MacSurface)) {
      if (this.stay !== null) { this.stay = null; emit(OP.STAY, this.id, null); }
      return plan === null;
    }
    this.stay = { pane, axis: plan.axis, from: plan.from, to: plan.to, shift0: plan.shift0, shift1: plan.shift1 };
    emit(OP.STAY, this.id, pane.id, plan.axis === "y" ? 1 : 0, plan.from, plan.to, plan.shift0, plan.shift1);
    return true;
  }
  drawnShift(): readonly [number, number] {
    const st = this.stay;
    if (st === null) return NO_SHIFT;
    const at = st.axis === "y" ? st.pane.scrollOffset : st.pane.scrollXOffset;
    const t = Math.min(1, Math.max(0, (at - st.from) / Math.max(st.to - st.from, 1e-3)));
    const d = st.shift0 + (st.shift1 - st.shift0) * t;
    return st.axis === "y" ? [0, d] : [d, 0];
  }

  /** `scrollSnap`: the host lands a scroll on one of these (LayerTree.snapTarget). */
  setScrollSnap(x: readonly number[] | null, y: readonly number[] | null): void {
    emit(OP.SNAP, this.id, x === null ? null : [...x], y === null ? null : [...y]);
  }
  /** `hideScrollbars`: the pane scrolls as ever, with no bar drawn or grabbed. */
  setScrollbar(on: boolean): void { emit(OP.SCROLLBAR, this.id, on ? 1 : 0); }

  /** An app ROOT (top-level or an island tenant) — roots keep to their frame
   *  and never self-scroll (the DOM's applyScrollStyle root branch). Stamped by
   *  attachRoot / mountEmbed, which run AFTER attach's scrolls push — so the
   *  push guards on it for any later re-push. */
  appRoot = false;
  /** The DECLARED axes, recorded before the root guard: a tenant root never
   *  self-scrolls, but its declared axis still decides whether its page
   *  extent grows the ISLAND's scroll range (contentExtent) — the DOM's
   *  scrollYOn/scrollXOn, which applyScrollStyle records even on the root
   *  branch. attach's scrolls push runs before mountEmbed retires the root,
   *  and a later re-push updates these through the guard. */
  wantsScrollY = false;
  wantsScrollX = false;
  setScroll(on: boolean, onScroll: (y: number) => void, onScrolling?: (active: boolean) => void): void {
    this.wantsScrollY = on;
    if (this.appRoot && on) return;                 // a root never self-scrolls
    this.scrolls = on;
    this.onScrollCb = on ? onScroll : null;
    this.onScrollingCb = on ? (onScrolling ?? null) : null;
    if (!on) this.scrollOffset = 0;
    if (on || this.scrollsX) scrollers.add(this); else scrollers.delete(this);
    emit(OP.SCROLL, this.id, on ? 1 : 0);
  }
  /** The horizontal regime — the host translates the content layer on x
   *  exactly as on y, and its facts (`scrollX`) arrive through the same
   *  per-frame report. (The Files browser's column strip is the corpus case:
   *  its reveal needs the axis, and `scrollIntoView` reveals on both.) */
  setScrollX(on: boolean, onScroll?: (x: number) => void, onScrolling?: (active: boolean) => void): void {
    this.wantsScrollX = on;
    if (this.appRoot && on) return;                 // a root never self-scrolls
    this.scrollsX = on;
    this.onScrollXCb = on ? (onScroll ?? null) : null;
    if (on && onScrolling !== undefined) this.onScrollingCb = onScrolling;
    if (on || this.scrolls) scrollers.add(this); else scrollers.delete(this);
    emit(OP.SCROLLX, this.id, on ? 1 : 0);
  }
  notifyScrollX(x: number): void { this.onScrollXCb?.(x); }
  /** The host's per-frame report lands here (macScrollFacts): the offsets it
   *  moved, and the `userScrolling`/gesture state of its process. */
  hostFacts(y: number | null, x: number | null, scrolling: boolean, gesture: boolean, bar = false): void {
    this.gestureLive = gesture;
    this.barLive = bar;
    if (y !== null && this.scrolls && y !== this.scrollOffset) { this.wantY = null; this.setScrollOffset(y); }
    if (x !== null && this.scrollsX && x !== this.scrollXOffset) { this.scrollXOffset = x; this.onScrollXCb?.(x); }
    if (scrolling !== this.scrollingLive) { this.scrollingLive = scrolling; this.onScrollingCb?.(scrolling); }
  }

  /** Travel with a scroller (the FocusRing's ride): re-home in the model
   *  tree — the INSERT op re-parents the layer onto the scroller's content
   *  layer, so the host's own translate carries it, last = above the rows. */
  travelWith(host: Surface | null): void {
    if (host === null) {
      if (this.travelHome !== null) { const h = this.travelHome; this.travelHome = null; h.insertChild(this, null); }
      return;
    }
    const h = host as MacSurface;
    if (this.parent === h) return;
    if (this.travelHome === null) this.travelHome = this.parent;
    h.insertChild(this, null);
  }
  isTraveling(): boolean { return this.travelHome !== null; }

  /** The widest a child reaches — the horizontal twin of contentExtent().
   *
   *  RECURSES, because this stands in for the DOM's `scrollWidth`, which
   *  measures where the content actually ends rather than what the immediate
   *  child declares. The Files strip is exactly that case: its row's declared
   *  width lags the columns inside it, so a shallow sum said the content fit
   *  and no column ever slid into view. A child that clips (or scrolls on this
   *  axis) contains its own overflow, so the walk stops there — again as the
   *  DOM does. */
  contentExtentXPublic(): number { return this.contentExtentX(); }

  /** Set the vertical offset and notify, for the smooth-reveal animation. */
  setScrollOffset(v: number): void { this.scrollOffset = v; this.onScrollCb?.(v); }

  /** The scroll VIEWPORT — this box, except for the PAGE ROOT, whose box is
   *  the App's own size while the WINDOW is what it scrolls in (the DOM's
   *  document scroll). The window size is what `__declareResize` last handed
   *  the shim (innerWidth/innerHeight). Weather's phone dialect declares its
   *  App 2652 tall: clamped against its own box the page had a 40px range. */
  get viewportH(): number {
    if (this !== macRoot) return this.height;
    const h = (globalThis as { innerHeight?: number }).innerHeight;
    return typeof h === "number" && h > 0 ? h : this.height;
  }
  get viewportW(): number {
    if (this !== macRoot) return this.width;
    const w = (globalThis as { innerWidth?: number }).innerWidth;
    return typeof w === "number" && w > 0 ? w : this.width;
  }
  /** The page's scrollable extent: the larger of the box and its content. */
  pageExtentY(): number { const e = this.contentExtent(); return this === macRoot ? Math.max(e, this.height) : e; }
  pageExtentX(): number { const e = this.contentExtentX(); return this === macRoot ? Math.max(e, this.width) : e; }

  private contentExtentX(): number { return contentExtentOf(this, "x"); }

  /** Reveal this surface within its nearest HORIZONTALLY scrolling ancestor. */
  private revealX(align: "start" | "nearest", smooth = false): void {
    let sc: MacSurface | null = this.parent;
    let left = this.x;
    while (sc !== null && !sc.scrollsX) { left += sc.x; sc = sc.parent; }
    if (sc === null) return;
    const right = left + this.width;
    const viewLeft = sc.scrollXOffset;
    const viewRight = viewLeft + sc.viewportW;
    let next = sc.scrollXOffset;
    // `nearest` is CSSOM's minimal-scroll rule, which Chrome realizes: nothing
    // when the target is visible; nothing when it already COVERS the viewport;
    // and for a target WIDER than the viewport, align the near edge — the
    // minimal move — never the far one.
    if (align === "start") next = left;
    else if (left < viewLeft && right > viewRight) { /* covers the viewport */ }
    else if (left < viewLeft) next = this.width > sc.viewportW ? right - sc.viewportW : left;
    else if (right > viewRight) next = this.width > sc.viewportW ? left : right - sc.viewportW;
    const max = Math.max(0, sc.pageExtentX() - sc.viewportW);
    next = Math.min(max, Math.max(0, next));
    if (next !== sc.scrollXOffset) {
      if (smooth) glideX(sc, next);
      else {
        sc.scrollXOffset = next;
        emit(OP.SCROLLXPOS, sc.id, next, sc.contentExtentX());
      }
    }
  }

  setText(text: string): void { emit(OP.TEXT, this.id, text); }
  setTextStyle(style: TextStyle): void {
    emit(OP.TEXTSTYLE, this.id, {
      // The EFFECTIVE family: OpenType figures ride the family name, and the
      // host reads the suffix off it (TextEngine.swift) — so what the shared
      // measurer measured and what Core Text paints are one string.
      family: effectiveFamily(style), size: style.fontSize, weight: style.fontWeight,
      italic: style.italic === true,
      // a SOLID textFill overrides textColor before the payload is built, so the
      // host needs no second colour slot (schema.ts: "like the box fill, but for
      // the letters")
      color: (() => {
        const solid = typeof style.textFill === "number" ? style.textFill : style.color;
        return solid === null ? null : colorToCss(solid);
      })(),
      // A gradient text-fill: the DOM clips a background to the glyphs and the
      // canvas realizes the same ramp over the box, so the host is handed the
      // ramp itself and clips it to the glyph outlines.
      fillGradient: style.textFill != null && isGradient(style.textFill)
        ? { angle: (style.textFill as Gradient).angle,
            stops: (style.textFill as Gradient).stops.map((st) => [st.offset, colorToCss(st.color)]) }
        : null,
      align: style.align ?? "left", rtl: style.direction === "rtl", wrap: style.wrap === true,
      maxLines: style.maxLines ?? 0,
      letterSpacing: style.letterSpacing ?? 0,
      // Leading as a fontSize multiplier (0 = natural); TextLayer spaces the
      // lines by it and splits the difference from the face's box above and below.
      lineHeight: style.lineHeight ?? 0,
      selectable: style.selectable === true,
      shadow: style.shadow == null ? null
        : [style.shadow.dx, style.shadow.dy, style.shadow.blur, colorToCss(style.shadow.color)],
      // Typographical treatments — the paint vocabulary the web backends carry.
      // Colors ride as CSS strings here (the standalone TEXTSTYLE convention),
      // unlike the rich-run bridge which sends color numbers.
      outline: style.textStroke == null ? null : { width: style.textStroke.width, color: colorToCss(style.textStroke.color) },
      textTransform: style.textTransform == null || style.textTransform === "none" ? null : style.textTransform,
      smallCaps: style.smallCaps === true,
      underline: style.underline === true,
      strike: style.strike === true,
      // the Text's padding, [top, right, bottom, left]: the host fits the text
      // layer to the box less these (LayerTree textBox)
      pad: [style.padTop ?? 0, style.padRight ?? 0, style.padBottom ?? 0, style.padLeft ?? 0],
    });
  }

  // ── THE DRAWING IS FINISHED HERE, on the runtime thread ─────────────────
  // As the DOM surface draws its canvas on the page's thread, this surface has
  // the host finish the drawing now (MacHost.drawRaster): the host either takes
  // it as layers or makes the bitmap, and the DRAW op carries the result — so
  // main only shows it, and a slow drawing slows the settle, never the app.
  //
  // A drawing nobody can see is OWED, not made: hidden itself or under a
  // hidden ancestor (`visible` hides the subtree on every renderer). A parked
  // weather CityView keeps a drawn sky that a resize re-records every step;
  // making it would be most of the resize's raster time. `payOwedDrawings`
  // makes it once the surface is shown, in the flush that shows it.
  /** The recording last handed down. */
  private drawing: DisplayList | null = null;
  /** The density the visibility feed last reported (ancestor scales × dpr); 0 = dpr. */
  private rasterScale = 0;
  /** The density of the bitmap on screen; 0 = described, or none. */
  private bitmapK = 0;
  /** A mask renders this surface: its drawing is made even while hidden. */
  isStencil = false;

  setDrawing(list: DisplayList | null): void {
    this.drawing = list;
    if (list === null || list.bounds === null) {
      owedDrawings.delete(this);
      this.bitmapK = 0;
      emit(OP.DRAW, this.id, null);
      return;
    }
    if (this.shownAnywhere()) this.finishDrawing(); else owedDrawings.add(this);
  }

  /** Shown on screen as far as the tree says: itself and every ancestor visible. */
  shownAnywhere(): boolean {
    if (this.isStencil) return true;
    for (let s: MacSurface | null = this; s !== null; s = s.parent) if (!s.visible) return false;
    return true;
  }

  finishDrawing(): void {
    owedDrawings.delete(this);
    const list = this.drawing;
    if (list === null || list.bounds === null) return;
    const h = host();
    // pixelated (setScaling): a bitmap at one pixel per unit, never described
    const pixelated = this.pixelated();
    const density = pixelated ? 1 : this.rasterScale > 0 ? this.rasterScale : (typeof devicePixelRatio === "number" ? devicePixelRatio : 2);
    // A bound the recording could not compute (NaN from arithmetic on an unset
    // value) takes the host's defaults — the origin, the view's own size — as it
    // always has: a non-finite number reaches Core Animation as a thrown exception.
    const b = list.bounds, fin = (v: number, d: number): number => (Number.isFinite(v) ? v : d);
    let made = 0;
    if (h.drawRaster) {
      const r = encodeRecording(list);
      const pad = rasterPad(list);      // room for its shadows and blurs, as every renderer leaves
      made = h.drawRaster(this.id, r.nums, r.at, r.strs, fin(b.x, 0) - pad, fin(b.y, 0) - pad, fin(b.w, this.width) + 2 * pad, fin(b.h, this.height) + 2 * pad, density, pixelated ? 1 : 0);
    }
    this.bitmapK = made > 0 ? density : 0;
    emit(OP.DRAW, this.id, made === 0 ? null : { h: made });
  }

  setImage(image: unknown | null): void {
    // A media element (the env's <video> shim) is not a bitmap: it binds the
    // node to a native player layer instead, and the host draws the frames.
    const media = image === null ? undefined : (image as { __mediaHandle?: number }).__mediaHandle;
    if (media !== undefined) { emit(OP.MEDIA, this.id, media); return; }
    const handle = image === null ? null : (image as { __handle?: number }).__handle ?? null;
    emit(OP.IMAGE, this.id, handle);
  }
  setImageStretch(stretch: Stretch): void { emit(OP.STRETCH, this.id, stretch); }
  /** Nine-slice (nine-slice.ts): the host lays out the nine parts (LayerTree.placeSlices). */
  setImageSlice(slices: readonly [number, number, number, number] | null): void {
    emit(OP.SLICE, this.id, slices === null ? null : [...slices]);
  }
  setImageAlign(ax: string, ay: string): void { emit(OP.IMAGEALIGN, this.id, ax, ay); }
  /** Tint (compositing.md §3.4): the color rides as CSS text; the Swift side
   *  re-derives the bitmap as an alpha-mask fill (LayerTree case 37). */
  setImageTint(color: number | null): void {
    emit(OP.TINT, this.id, color === null ? null : colorToCss(color));
  }

  /** Rich text: TextKit lays the WHOLE document out — its lists, quotes, code and tables too — as one
   *  flow (Overlays.swift), as the browser does on the web. Synchronous, like the DOM's: the flow's
   *  height is a fact this settle needs, or a flow would stand at height 0 for a frame and its siblings
   *  on top of it. An image or a face landing later sends the new height through onResize. */
  get richBlocks(): boolean { return host().laysRichText !== false; }
  readonly tellsSelectable = true;
  readonly richInlineSlots = true;
  private richFacts: RichFacts | null = null;
  setRichContent(blocks: RichNode[], selectable: boolean, width: number, onResize: (height: number) => void,
                 onLink: (href: string) => void, onSlots?: (boxes: Record<string, SlotBox>) => void): number {
    richCallbacks.set(this.id, { onResize, onLink, onSlots });
    // (a document in a right-to-left part of the page: said first, for all of its paragraphs)
    const said = this.readsRight() ? [{ tag: "direction", rtl: true }, ...blocks] : blocks;
    return this.tookFacts(host().richLayout(this.id, JSON.stringify(said), selectable, width));
  }
  /** The flow re-wrapped at a new width: its new height. */
  setRichWidth(width: number): number { return this.tookFacts(host().richWidth(this.id, width)); }
  /** `direction` as set on this view ("" : inherited). A Text and a field are given theirs worked out. */
  private direction = "";
  setDirection(d: string): void { this.direction = d === "inherit" ? "" : d; }
  private readsRight(): boolean {
    for (let s: MacSurface | null = this; s !== null; s = s.parent) if (s.direction !== "") return s.direction === "rtl";
    return false;
  }
  private tookFacts(f: RichFacts): number {
    this.richFacts = f;
    this.richHeight = f[0];
    if (f[3] !== "") richCallbacks.get(this.id)?.onSlots?.(JSON.parse(f[3]) as Record<string, SlotBox>);
    return this.richHeight;
  }
  richMetrics(): { firstBaseline: number | null; widest: number } | null {
    if (!this.richBlocks) return null;
    const f = this.richFacts ??= host().richFacts(this.id);
    return { firstBaseline: f[1] < 0 ? null : f[1], widest: f[2] };
  }

  /** The flow's LINE CLAMP (`RichText.maxLines`). Synchronous like `richLayout`
   *  and for the same reason: the clamped height is a fact this settle needs,
   *  since everything stacked below the flow is placed from it. The model says
   *  HOW MANY lines (it owns the budget across the whole document); TextKit
   *  decides where the last one ends, being the thing that wrapped it. */
  setRichClamp(maxLines: number): number {
    const whole = this.richFacts, f = host().richClamp(this.id, maxLines);
    if (f[0] < 0) return -1;
    // (its inline views are the cut flow's; its widest line is the whole text's, as a browser measures it)
    return this.tookFacts(maxLines > 0 && whole !== null ? [f[0], f[1], whole[2], f[3]] : f);
  }

  /** Called from the host when a rich flow's laid-out height is known. */
  applyRichHeight(h: number): void {
    this.tookFacts(host().richFacts(this.id));       // (its inline views may have moved with it)
    richCallbacks.get(this.id)?.onResize(h);
  }

  /** A REQUEST on y/x (scrollTo/scrollToX) — clamped like every other write.
   *  Plain: the offset lands in the model and crosses as SCROLLPOS, the host
   *  moving the layer this frame. With a glide: the HOST animates it
   *  (SCROLLGLIDE — its own display-link tween on the program's curve) and the
   *  facts arrive per frame as it moves. A gesture in flight owns the offset:
   *  the request is dropped (arbitration rule 1). Equal = inert — the fact's
   *  own echo through the attribute push must never cancel a live glide. */
  scrollToY(v: number, glide?: Glide): void {
    if (!this.scrolls || this.gestureLive) return;
    const ext = this.pageExtentY();
    const next = Math.min(Math.max(0, ext - this.viewportH), Math.max(0, v));
    if (glide !== undefined) { emit(OP.SCROLLGLIDE, this.id, 1, next, glide.duration ?? 260, ...glideBezier(glide.easing)); return; }
    // a request past the end as this surface knows it: the box may change in
    // the same update (a pane shrinking takes its offset with it), so the flush
    // (reclampScrollers), which sees the box as it lands, settles what was
    // asked for — and an interim offset is not reported, or it would come back
    // as a new request and cancel it
    this.wantY = v > next ? v : null;
    // already there: a request past the end still leaves the model at the offset held,
    // and the frame's flush either lands it (the box changed) or spends it
    if (next === this.scrollOffset) {
      if (this.wantY !== null) scheduleFlush();
      else if (v !== next) this.onScrollCb?.(next);
      return;
    }
    this.scrollOffset = next;
    if (this.wantY === null) this.onScrollCb?.(next);
    emit(OP.SCROLLPOS, this.id, next, ext);
  }
  scrollToX(v: number, glide?: Glide): void {
    if (!this.scrollsX || this.gestureLive) return;
    const ext = this.pageExtentX();
    const next = Math.min(Math.max(0, ext - this.viewportW), Math.max(0, v));
    if (glide !== undefined) { emit(OP.SCROLLGLIDE, this.id, 0, next, glide.duration ?? 260, ...glideBezier(glide.easing)); return; }
    if (next === this.scrollXOffset) { if (v !== next) this.onScrollXCb?.(next); return; }
    this.scrollXOffset = next;
    this.onScrollXCb?.(next);
    emit(OP.SCROLLXPOS, this.id, next, ext);
  }

  scrollIntoView(align: "start" | "nearest" = "nearest", smooth = false, inset = 0): void {
    this.revealX(align, smooth);
    // Walk to the nearest scrolling ancestor, accumulating this surface's
    // offset within it — the canvas backend's math, verbatim.
    let sc: MacSurface | null = this.parent;
    let top = this.y;
    while (sc !== null && !sc.scrolls) { top += sc.y; sc = sc.parent; }
    if (sc === null) return;
    const bottom = top + this.height;
    // `inset`: the top `inset` px are covered (fixed chrome) — DOM's
    // scroll-margin-top: the view lands that far below the top, a view under
    // the band is not yet shown, and the bottom edge is unchanged
    const viewTop = sc.scrollOffset + inset;
    const viewBottom = sc.scrollOffset + sc.viewportH;
    const room = sc.viewportH - inset;
    let next = sc.scrollOffset;
    // Same `nearest` rule as revealX — measured against Chrome on the embedded
    // desktop's Files-column reveal: a column TALLER than the island viewport,
    // below the fold, top-aligns there (minimal); the far-edge alignment this
    // used to do scrolled ~100px further than the reference.
    if (align === "start") next = top - inset;
    else if (top < viewTop && bottom > viewBottom) { /* covers the viewport */ }
    else if (top < viewTop) next = this.height > room ? bottom - sc.viewportH : top - inset;
    else if (bottom > viewBottom) next = this.height > room ? top - inset : bottom - sc.viewportH;
    const max = Math.max(0, sc.pageExtentY() - sc.viewportH);
    next = Math.min(max, Math.max(0, next));
    if (next !== sc.scrollOffset) {
      if (smooth) glideY(sc, next);
      else {
        sc.scrollOffset = next;
        sc.onScrollCb?.(next);
        emit(OP.SCROLLPOS, sc.id, next, sc.contentExtent());
      }
    }
  }

  /** A heading of the flow brought to the top of its scroller (location.md §0.5); false until the flow
   *  has it. (`within`: where it is, when the document is views of the runtime's own.) */
  revealRichAnchor(slug: string, within: number, inset = 0): boolean {
    const down = this.richBlocks ? host().richAnchor(this.id, slug) : within;
    if (down < 0) return false;
    this.scrollIntoView("start", false, inset - down);
    return true;
  }
  /** An embed marker (DOMIsland's `slot`, and so AppIsland's `run:…` key).
   *  Natively nothing mounts into an element — the host reads the pending
   *  markers and inserts a child app's ROOT SURFACE here, so the tenant
   *  lands in this very layer tree (mountEmbed below). */
  setEmbed(id: string, view?: unknown): void {
    if (id === "") { embeds.delete(this.id); islandViews.delete(this.id); }
    else {
      embeds.set(this.id, id);
      // Keep the island VIEW, not just its slot: the name channel runs the other
      // way (child `appName` → the island's `childName`), and a hosting window
      // titles itself by it. The DOM backend keeps the same back-reference on
      // the box element; here the surface holds it directly.
      if (view !== undefined) islandViews.set(this.id, view as IslandView);
    }
    emit(OP.EMBED, this.id, id);
  }

  /** The sink, plus WHAT THIS VIEW ASKED FOR.
   *
   *  `wants` is not decoration: the shared router reads `wantsDoubleClick` off the hit
   *  target to decide whether to HOLD a click for the double-click window, and
   *  `wantsHold` to arm the hold timer. A backend that drops it silently loses
   *  onDoubleClick and onHold — the DOM backend keeps the same fact in a WANTS map
   *  and spreads it onto every hit target, so this mirrors it exactly.
   *  `wantsTouch` is recorded for symmetry; a Mac mouse never reports fingers. */
  setInput(sink: InputSink | null, wants?: InputWants): void {
    const claimedWheel = this.wants?.wantsWheel === true;
    this.sink = sink;
    this.wants = sink !== null ? wants : undefined;
    // the host's wheel walk needs to know a claimant when it sees one
    const claimsWheel = this.wants?.wantsWheel === true;
    if (claimsWheel !== claimedWheel) emit(OP.WHEELCLAIM, this.id, claimsWheel ? 1 : 0);
  }

  setEditable(spec: EditableSpec | null): void {
    if (spec === null) { editCallbacks.delete(this.id); emit(OP.EDIT, this.id, null); return; }
    editCallbacks.set(this.id, spec);
    emit(OP.EDIT, this.id, {
      multiline: spec.multiline === true, spellcheck: spec.spellcheck !== false && hintsOf(spec.purpose).prose,
      purpose: spec.purpose ?? "text", concealed: spec.concealed === true,
      enterSubmits: spec.enterSubmits === true, disabled: spec.disabled === true,   // the host applies it after the refactor; the runtime refuses edits meanwhile
      wrap: spec.wrap !== false, padding: insetSides(spec.padding ?? 0),
      value: spec.value ?? "", placeholder: spec.placeholder ?? "", placeholderColor: spec.placeholderColor == null ? "" : colorToCss(spec.placeholderColor),
      // whether a change is put to the field before it lands (the host waits, bounded)
      admits: spec.admit !== undefined,
      // TextInput.showsCaret: a field that holds the keyboard showing no caret
      // and no selection highlight (a DataGrid's selected cell)
      caret: spec.caret !== false,
      // An editable carries its OWN style — the DOM backend styles the element
      // from `spec.style`, not from the surface's text style. Leaving it out made
      // every field fall back to the default face, which is why the Viewer's
      // code editor was proportional where the DOM's was monospace.
      style: {
        family: spec.style.fontFamily, size: spec.style.fontSize, rtl: spec.style.direction === "rtl",
        weight: spec.style.fontWeight, italic: spec.style.italic === true,
        color: spec.style.color === null ? null : colorToCss(spec.style.color),
        align: spec.style.align ?? "left",
        letterSpacing: spec.style.letterSpacing ?? 0,
      },
    });
  }
  activateEditable(active: boolean): void { emit(OP.EDITFOCUS, this.id, active ? 1 : 0); }
  /** TextInput.select's write half (#22) — the overlay clamps and applies. */
  setSelection(start: number, end: number): void { emit(OP.EDITSEL, this.id, start, end); }
  /** A change the field judged once it had landed, corrected in the native field. */
  applyEditableText(text: string, from?: string): void { emit(OP.EDITAPPLY, this.id, from ?? null, text); }

  insertChild(child: Surface, before: Surface | null): void {
    const c = child as MacSurface;
    const b = before as MacSurface | null;
    if (c.parent !== null) {
      const i = c.parent.children.indexOf(c);
      if (i >= 0) c.parent.children.splice(i, 1);
    }
    const at = b === null ? this.children.length : Math.max(0, this.children.indexOf(b));
    this.children.splice(at, 0, c);
    c.parent = this;
    emit(OP.INSERT, this.id, c.id, b === null ? -1 : b.id);
  }

  destroy(): void {
    if (this.parent !== null) {
      const i = this.parent.children.indexOf(this);
      if (i >= 0) this.parent.children.splice(i, 1);
      this.parent = null;
    }
    scrollers.delete(this);       // a destroyed scroller must not be swept
    owedDrawings.delete(this);
    richCallbacks.delete(this.id);
    editCallbacks.delete(this.id);
    surfaces.delete(this.id);
    emit(OP.DESTROY, this.id);
  }

  // ── the scene model: extent, hit, scroll (the canvas walk, natively) ──────

  /** Content extent for scrolling: the furthest child bottom. */
  /** The DOM's `scrollHeight`: where the content ends, descendants included
   *  (see contentExtentX for why the walk has to go deeper than the children). */
  /** A windowed block's LOGICAL extent — the DOM backend's strut, as a floor.
   *
   *  A virtualized collection materializes ~a viewport of rows, so the walk
   *  below measures the WINDOW and the scroller's range would cover only the
   *  rows currently realized: dragging the thumb to the end lands mid-collection.
   *  The DOM realizes the floor as an inert zero-width strut child whose height
   *  IS the range; there is no reason to fake a child here, because the extent
   *  is computed rather than measured — a floor says the same thing directly.
   *  `null` clears it (the block stopped virtualizing). */
  /** ROOT only (backend.ts): the App's reactive content extent. The DOM
   *  realizes this by GROWING the root element along each declared scroll
   *  axis — an enclosing island's `overflow: auto` then scrolls it. The
   *  native mirror is realizeSize: an embedded root's box grows the same
   *  way, so the island's extent walk sees the range AND the content below
   *  the fold is actually there to reveal. Top level it is moot — the root
   *  has no parent surface and nothing grows. */
  private pageExtentW = 0;
  private pageExtentH = 0;
  setPageExtent(w: number, h: number): void {
    if (w === this.pageExtentW && h === this.pageExtentH) return;
    this.pageExtentW = w;
    this.pageExtentH = h;
    this.realizeSize();
    // Same republish rule as setVirtualExtent: the range only crosses the
    // bridge on a SCROLLPOS, so push it at the scroller that owns this root.
    for (let sc: MacSurface | null = this.parent; sc !== null; sc = sc.parent) {
      if (!sc.scrolls) continue;
      emit(OP.SCROLLPOS, sc.id, sc.scrollOffset, sc.contentExtent());
      break;
    }
  }

  private virtualExtent: number | null = null;
  setVirtualExtent(h: number | null): void {
    if (h === this.virtualExtent) return;
    this.virtualExtent = h;
    // Push the fresh range at the scroller that owns it, so the scrollbar
    // re-sizes now rather than at the next scroll — the extent only crosses the
    // bridge on a SCROLLPOS, and a windowed list may never be scrolled at all
    // before the user grabs the bar.
    for (let sc: MacSurface | null = this.parent; sc !== null; sc = sc.parent) {
      if (!sc.scrolls) continue;
      emit(OP.SCROLLPOS, sc.id, sc.scrollOffset, sc.contentExtent());
      break;
    }
  }

  /** Content extent along y (scene-walk.ts contentExtentOf). */
  contentExtent(): number { return contentExtentOf(this, "y"); }

  /** The press target under a point in this surface's parent coordinates —
   *  the shared scene walk (scene-walk.ts). Its cursor is the one shown. */
  hit(px: number, py: number): HitTarget | null {
    return hitWalk(this, px, py);
  }

  /** The hit walk again, narrating each step. */
  trace(px: number, py: number): void {
    traceWalk(this, px, py, (line) => console.log(line));
  }

  // ── the scene walk's view of this surface (scene-walk.ts SceneSurface) ──
  clips(): boolean { return this.clipData !== null || this.boxClip; }
  insideClip(lx: number, ly: number): boolean {
    if (this.clipData !== null) return pointInPath(this.clipData, lx, ly);
    return insideRoundedBox(lx, ly, this.width, this.height, radiusFit(this.radius, this.width, this.height));
  }
  extentFloor(): number { return this.virtualExtent ?? 0; }
  trailingInset(axis: "x" | "y"): number { return axis === "y" ? this.padBottom : this.padRight; }

  /** The wheel CLAIM walk (scene-walk.ts wheelWalk): the nearest `onWheel`
   *  claimant hears the stream unless a nearer scroller owns it. */
  wheelTo(px: number, py: number, deltaX: number, deltaY: number, pinch: boolean): "claimed" | "scroller" | null {
    return wheelWalk(this, px, py, deltaX, deltaY, pinch, WHEEL_ROOT);
  }

  // Moving a scroller is the host's job (LayerTree.wheelWalk, in Swift); the
  // offsets it moves arrive back as facts. wheelTo is the CLAIMANT delivery
  // the host asks for.
}

// ── registries the host talks back through ──────────────────────────────────

const surfaces = new Map<number, MacSurface>();
const NO_SHIFT: readonly [number, number] = [0, 0];
const richCallbacks = new Map<number, { onResize: (h: number) => void; onLink: (href: string) => void; onSlots?: (boxes: Record<string, SlotBox>) => void }>();
/** A flow's own numbers (MacHost.richLayout). */
type RichFacts = readonly [height: number, baseline: number, widest: number, slots: string];
const editCallbacks = new Map<number, EditableSpec>();
/** Surfaces carrying an embed marker (`slot`), for the host's island wiring. */
const embeds = new Map<number, string>();
/** The island View behind each of those surfaces — the target of the NAME
 *  channel back up from a mounted child (see setEmbed). */
interface IslandView { childName?: string }
const islandViews = new Map<number, IslandView>();

/** A surface's absolute origin in the ROOT app's coordinate space.
 *
 *  An embedded child needs this to convert the host's pointer into its own
 *  space — the web reads `host.getBoundingClientRect()` for exactly this, and
 *  natively there is no element to ask, so the surface tree answers instead.
 *  A scrolling ancestor shifts everything inside it, so its offset comes off
 *  the sum (the same arithmetic LayerTree.absY does). */
export function surfaceOrigin(id: number): [number, number] {
  const s = surfaces.get(id);
  if (s === undefined) return [0, 0];
  let [x, y] = s.drawnShift();
  x += s.x; y += s.y;
  for (let c = s, p = s.parent; p !== null; c = p, p = p.parent) {
    if (!c.ignoresScroll) {
      if (p.scrolls) y -= p.scrollOffset;
      if (p.scrollsX) x -= p.scrollXOffset;
    }
    const d = p.drawnShift();
    x += p.x + d[0]; y += p.y + d[1];
  }
  return [x, y];
}

/** Publish a mounted child app's `appName` onto its island's `childName`.
 *
 *  The reverse of the `env` channel: the desktop's AppWindow titles itself by
 *  the child, so the Viewer's window is named for the file it is showing and
 *  follows in-app navigation. The DOM backend does this from one self-retiring
 *  rAF loop over the slot boxes; natively the island runner already has a
 *  per-tenant follow loop, so it calls this. */
export function publishChildName(islandId: number, name: string): void {
  const v = islandViews.get(islandId);
  if (v !== undefined && v.childName !== name) v.childName = name;
}

/** The island markers currently declared — the host mounts a child program
 *  into each (AppIsland), and re-reads because a slot is a constraint. */
export function embedsPending(): { id: number; slot: string }[] {
  const out: { id: number; slot: string }[] = [];
  for (const [id, slot] of embeds) out.push({ id, slot });
  return out;
}

/** The island VIEW behind a surface id — what the bridge links against
 *  (mac-boot's mountCompiled calls linkIslandTenant on it, so the native
 *  runner speaks the same `external` facts and post/onPost verbs as every
 *  other host; islands design, 2026-08-20). */
export function islandViewById(id: number): unknown {
  return islandViews.get(id);
}

/** Insert a child app's root surface into an island's surface. No coordinate
 *  sync and no second input router: the tenant is an ordinary subtree, so the
 *  paint and hit walks reach it exactly as they reach anything else. */
export function mountEmbed(islandId: number, childRoot: Surface): void {
  surfaces.get(islandId)?.insertChild(childRoot, null);
  // AN EMBEDDED APP'S ROOT KEEPS TO ITS FRAME AND NEVER SELF-SCROLLS — the
  // DOM's applyScrollStyle root branch, which fires for EVERY element stamped
  // data-declare-app, tenants included: the root wears `overflow: clip`, and
  // what scrolls is the ISLAND element (or an interior pane), never the root.
  // The native tenant root still carried its App-default `scrolls = y`, so a
  // stray offset on it (a location seek, a wheel that resolved to the root)
  // TRANSLATED THE WHOLE APP inside its island — measured: the Viewer's edit
  // pane sat 235px high, its editor overlay over the window title bar.
  const r = childRoot as MacSurface;
  r.scrolls = false;
  r.scrollsX = false;
  r.scrollOffset = 0;
  r.scrollXOffset = 0;
  emit(OP.SCROLLPOS, r.id, 0, 0);
  emit(OP.SCROLLXPOS, r.id, 0, 0);
  emit(OP.SCROLL, r.id, 0);
  emit(OP.SCROLLX, r.id, 0);
  r.appRoot = true;                  // keeps a later scrolls push from re-arming
  // …and KEEPS TO ITS FRAME: the other half of the root rule (the DOM's
  // `overflow: clip` on every data-declare-app element). Without it the island's
  // contentExtent recursion descends into the tenant and finds content that
  // deliberately overflows the app box — the desktop's wallpaper is drawn in a
  // 1920x1200 reference box, bottom at y=900 inside a 600-tall tenant — so the
  // island's scroll range ran 300px past the app into bare host ("scroll off
  // the bottom into white space"). A clipping child contains its own overflow,
  // which is exactly what an app root is supposed to do.
  r.setBoxClip(true);
  // The root attached — and pushed its frame and page extent — BEFORE this
  // stamp, so its realization was computed as a top-level root's (frame-tight).
  // Recompute now that it is embedded: a declared scroll axis grows the box to
  // the page extent (realizeSize), which is what the island scrolls over.
  r.realizeSize();
}

/** Tear down whatever tenant an island is already hosting.
 *
 *  `mountEmbed` INSERTS, so a remount used to stack a second copy of the app on
 *  top of the first — the Viewer changes its env when you switch Reader/Source,
 *  which is a remount, so its document ended up drawn two and three times over
 *  itself at different sizes. An island hosts one tenant; evicting the old one
 *  is part of mounting the new. */
export function clearEmbed(islandId: number): void {
  const s = surfaces.get(islandId);
  if (s === undefined) return;
  for (const c of [...s.children]) c.destroy();
}

/** The scene model for a surface id (the host reads box geometry to size a
 *  mounted tenant). */
export function surfaceById(id: number): { width: number; height: number } | null {
  return surfaces.get(id) ?? null;
}

/** A CHROME surface: host-owned, inserted as the root's last child so it paints
 *  and hit-tests above everything the running program has.
 *
 *  The native answer to the DOM's overlay host (`inspector-boot` appends a
 *  viewport-covering div beside the app). Nothing in the program declares this
 *  — it belongs to the host, which is what lets the Inspector be chrome ABOUT a
 *  program rather than something inside it. An app mounted into it reaches
 *  input by the ordinary walk, in the ordinary order: topmost first, falling
 *  through wherever the chrome states `pointerEvents = "none"`.
 *
 *  Returns null before a root is attached. `sizeOverlay` keeps it on the
 *  window; `dropOverlay` removes it. */
export function createOverlaySurface(): Surface | null {
  if (macRoot === null) return null;
  const s = new MacSurface();
  surfaces.set(s.id, s);
  s.setX(0); s.setY(0);
  s.setWidth(macRoot.width); s.setHeight(macRoot.height);
  // over the window, not on the page: it neither scrolls with it nor goes under what stays put on it
  s.setIgnoreScroll(true);
  s.setOnTop(true);
  macRoot.insertChild(s, null);
  return s;
}

/** The root's live box — an overlay tracks the window through it. */
export function rootBox(): { width: number; height: number } | null {
  return macRoot === null ? null : { width: macRoot.width, height: macRoot.height };
}

/** path-clip point testing. The host owns Core Graphics paths, so it answers
 *  — memoized per (path, point) round to keep the hover walk cheap. */
let pointInPathImpl: ((d: string, x: number, y: number) => boolean) | null = null;
export function provideHitPath(fn: (d: string, x: number, y: number) => boolean): void {
  pointInPathImpl = fn;
}
function pointInPath(d: string, x: number, y: number): boolean {
  return pointInPathImpl === null ? true : pointInPathImpl(d, x, y);
}

// ── the backend ─────────────────────────────────────────────────────────────

export class MacBackend implements RenderBackend {
  root: MacSurface | null = null;

  createSurface(): Surface {
    const s = new MacSurface();
    surfaces.set(s.id, s);
    return s;
  }

  /** No HTMLElement here: the "host" is the native window's root layer. The
   *  root surface is named to the Swift side, and input routing starts. */
  attachRoot(_host: unknown, root: Surface): void {
    const r = root as MacSurface;
    this.root = r;
    macRoot = r;
    emit(OP.ROOT, r.id);
    // THE APP-ROOT RULES, the native mirror of what both web attachRoots do
    // (dom-backend attachRoot / canvas Compositor.attach):
    //   • the page behind the app wears the app's own background, so the
    //     window's ground past a content-sized app matches the app instead of
    //     flashing the platform default — this alone was the ~90pt on every
    //     small-program fidelity score;
    //   • definitional containment — "every scroller, the App included, keeps
    //     to its frame" (docs/guide/07-scrolling.md; the DOM realizes it as
    //     `overflow: clip` on the root element) — is applied by the host's
    //     ROOT handler, keyed on root-ness itself so no later clip push can
    //     clear it.
    // Root-grows-with-content (the page scrolling a too-tall app) is NOT yet
    // mirrored: the native window is the frame today.
    emit(OP.PAGEFILL, r.id, r.fillCss);
    routeInput(
      () => macRoot === r,
      (e) => {
        const ee = e as unknown as { clientX: number; clientY: number; type: string };
        const t = r.hit(ee.clientX, ee.clientY);
        if (ee.type === "pointermove") { pointerAt = { x: ee.clientX, y: ee.clientY }; showCursor(); }
        if ((globalThis as unknown as { __declareHitDebug?: boolean }).__declareHitDebug === true
            && ee.type !== "pointermove") {
          console.log("[hit] " + ee.type + " @" + ee.clientX.toFixed(0) + "," + ee.clientY.toFixed(0)
            + " -> " + (t === null ? "null" : "id " + (t.key as unknown as { id: number }).id));
        }
        return t;
      },
      (e) => ({ x: (e as unknown as { clientX: number }).clientX, y: (e as unknown as { clientY: number }).clientY }),
      (t) => {
        // The cursor is set on every move (see above), and when a cursor
        // changes under a still pointer (cursorChanged).
        void t;
        if ((globalThis as unknown as { __declareHitDebug?: boolean }).__declareHitDebug === true) {
          console.log("[hit] hover -> " + (t === null ? "null"
            : "id " + (t.key as unknown as { id: number }).id + " cursor=" + (t.cursor ?? "-")));
        }
      }
    );
  }
}

let macRoot: MacSurface | null = null;
let lastCursor = "";
/** Where the pointer last moved, in root coordinates (null before it has). */
let pointerAt: { x: number; y: number } | null = null;
let cursorQueued = false;

/** Show the cursor under the pointer (scene-walk cursorAt): the host applies
 *  only a change. */
function showCursor(): void {
  const cur = pointerAt !== null && macRoot !== null ? cursorAt(macRoot, pointerAt.x, pointerAt.y) : "";
  if (cur !== lastCursor) { lastCursor = cur; emit(OP.CURSOR, 0, cur); }
}
/** A surface's cursor changed: once its settle is done, show the cursor now
 *  under the pointer — a key that hides it, a pause that shows it, with the
 *  pointer still. */
function cursorChanged(): void {
  if (cursorQueued || pointerAt === null) return;
  cursorQueued = true;
  queueMicrotask(() => { cursorQueued = false; showCursor(); });
}

// ── smooth reveal ───────────────────────────────────────────────────────────
//
// `scrollIntoView(..., true)` asks for the DOM's `behavior: "smooth"`. The HOST
// animates it (SCROLLGLIDE — its display-link tween), the same ease-in-out
// over ~320ms the platform uses for a short programmatic scroll.

const GLIDE_MS = 320;

function glideX(sc: MacSurface, to: number): void {
  if (sc.gestureLive) return;
  emit(OP.SCROLLGLIDE, sc.id, 0, to, GLIDE_MS, ...glideBezier("cubicBoth"));
}

function glideY(sc: MacSurface, to: number): void {
  if (sc.gestureLive) return;
  emit(OP.SCROLLGLIDE, sc.id, 1, to, GLIDE_MS, ...glideBezier("cubicBoth"));
}

// ── the host→JS entry points (called from Swift) ────────────────────────────

/** Set a NAMED surface's scroll offset — the scrollbar drag.
 *
 *  Dragging a thumb is not a wheel gesture: it addresses one specific scroller,
 *  the one the thumb belongs to. Routing it as a delta at a point would re-run
 *  the geometric wheel walk and could land on a nested scroller that happens to
 *  sit under the bar. The clamp is the same one every other write uses, so the
 *  offset stays inside the content however far the pointer is dragged. */
export function macScrollTo(id: number, y: number, x: number | null = null): void {
  const s = surfaces.get(id);
  if (s === undefined) return;
  let moved = false;
  if (s.scrolls) {
    const max = Math.max(0, s.pageExtentY() - s.viewportH);
    const next = Math.min(max, Math.max(0, y));
    if (next !== s.scrollOffset) {
      s.setScrollOffset(next);                    // sets the field AND notifies
      emit(OP.SCROLLPOS, s.id, next, s.contentExtent());
      moved = true;
    }
  }
  if (x !== null && s.scrollsX) {
    const maxX = Math.max(0, s.pageExtentX() - s.viewportW);
    const nextX = Math.min(maxX, Math.max(0, x));
    if (nextX !== s.scrollXOffset) {
      s.scrollXOffset = nextX;
      emit(OP.SCROLLXPOS, s.id, nextX, s.contentExtentXPublic());
      moved = true;
    }
  }
  if (moved) flushOps();
}

/** Narrate the hit walk at a point — a diagnostic for "nothing is hittable here". */
export function macTraceHit(x: number, y: number): void {
  const t = macRoot?.hit(x, y) ?? null;
  console.log(`[trace] === hit walk at ${x},${y} -> `
    + (t === null ? "NOTHING" : `id ${(t.key as unknown as { id: number }).id} cursor=${t.cursor ?? "-"}`) + " ===");
  macRoot?.trace(x, y);
}

/** The wheel CLAIMANT delivery (App.swift → LayerTree.wheel → `__declareWheel`):
 *  the host's own walk found an `onWheel` view nearest under the point and
 *  hands it the stream here — `pinch` true for a trackpad magnify or a
 *  ctrl+wheel (the web's spelling of desktop pinch, so `e.pinch` zoom math
 *  written for Chrome runs unchanged). Scrolling never comes through here any
 *  more: a wheel over a scroller is the HOST's process, and what it moved
 *  arrives as facts (macScrollFacts). */
export function macWheel(x: number, y: number, dx: number, dy: number, pinch: boolean): void {
  WHEEL_ROOT = { x, y };   // the root point this wheel's claimant hears beside its own
  macRoot?.wheelTo(x, y, dx, dy, pinch);
  flushOps();
}

/** The host's per-frame scroll report (`__declareScrollFacts`): rows of
 *  [id, y|null, x|null, scrolling, gesture, bar held] for every surface its process
 *  moved or whose state changed this frame — written AFTER the frame that
 *  showed them (scrolling.md: the settle never delays the motion). */
export function macScrollFacts(batch: unknown): void {
  if (!Array.isArray(batch)) return;
  for (const row of batch as unknown[][]) {
    const s = surfaces.get(row[0] as number);
    if (s === undefined) continue;
    const y = typeof row[1] === "number" ? row[1] : null;
    const x = typeof row[2] === "number" ? row[2] : null;
    s.hostFacts(y, x, Boolean(row[3]), Boolean(row[4]), Boolean(row[5]));
  }
}
export function macRichHeight(id: number, h: number): void {
  surfaces.get(id)?.applyRichHeight(h);
}
export function macRichLink(id: number, href: string): void {
  richCallbacks.get(id)?.onLink(href);
}
/** A change has landed in the native field: `checked` when the host asked
 *  `admit` about it before it did (macEditAdmit), else the field judges it now. */
export function macEditInput(id: number, value: string, checked = false): void {
  editCallbacks.get(id)?.onInput?.(value, checked);
}
/** The host asks, before a change lands, what the field makes of the text it
 *  would produce: that text, a rewrite, or null to refuse it. */
export function macEditAdmit(id: number, text: string): string | null {
  const admit = editCallbacks.get(id)?.admit;
  return admit === undefined ? text : admit(text);
}
export function macEditFocus(id: number, focused: boolean): void {
  const spec = editCallbacks.get(id);
  if (focused) spec?.onFocus?.(); else spec?.onBlur?.();
}
export function macEditEnter(id: number): void {
  editCallbacks.get(id)?.onEnter?.();
}
export function macEditSelect(id: number, start: number, end: number): void {
  editCallbacks.get(id)?.onSelect?.(start, end);
}
