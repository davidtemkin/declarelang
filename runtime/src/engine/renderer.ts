// engine/renderer — THE RENDERER, BY HANDLE: what the host (engine/host.ts) draws through. The calls are the
// Surface interface's (backend.ts), each addressed by the view's handle instead of made on a
// surface object, so a renderer need hold no object per view: the DOM renderer keeps an element
// per handle and nothing else (engine/dom-renderer.ts). A renderer whose own machinery is built on
// surface objects (canvas, the native op stream) is reached through objectRenderer below, which
// keeps those objects by handle and forwards each call to its view's.
//
// A handle below zero is a surface of the host's own (a rich text's run laid out by the host), not
// a view's.
import type { RenderBackend, Surface } from "../backend.js";

export type Handle = number;

/** Surface's methods, each taking the handle first; optional where Surface's are (a renderer
 *  without one has none, and the host asks before calling). */
type ByHandle<T> = { [K in keyof T]: NonNullable<T[K]> extends (...a: infer A) => infer R ? (h: Handle, ...a: A) => R : never };
type SurfaceMethods = Omit<Surface, "insertChild" | "destroy" | "richBlocks" | "tellsSelectable" | "richInlineSlots" | "deferredRichMeasure" | "travelWith">;

export interface Renderer extends ByHandle<SurfaceMethods> {
  /** a surface for `h` (a view's, or one of the host's own) */
  make(h: Handle): void;
  /** whether `h` has one */
  has(h: Handle): boolean;
  /** it draws nothing (a headless run, static extraction): a view never waits to be shown on it */
  readonly headless?: boolean;
  /** is a point in `h`'s own coordinates inside its clip — its path where it has one, else its box
   *  (the hit walk's question: interaction.ts) */
  insideClip?(h: Handle, lx: number, ly: number): boolean;
  /** `h` under `parent`, before `before` (null: last); a move when it is already somewhere */
  insert(parent: Handle, h: Handle, before: Handle | null): void;
  /** `h`'s surface gone (each view's: its subtree's are dropped one by one) */
  drop(h: Handle): void;
  /** `h` paints in `host`'s frame, or at home again (-1) (View.paintsIn) */
  travelWith?(h: Handle, host: Handle): void;
  /** a surface for `h` that the host's own machinery serves whole (a scroller), from the start */
  makeSurface?(h: Handle): void;
  /** a mask's stencil, unseen, recorded a new drawing (engine/drawing.ts) */
  stencilDrawn?(h: Handle): void;
  /** `h` as the root, in the page's `host` element */
  attachRoot(host: HTMLElement, h: Handle): void;
  /** it lays a whole document out itself (setRichContent) */
  readonly richBlocks: boolean;
  /** a run's style says whether it is selectable (backend.ts) */
  readonly tellsSelectable?: boolean;
  /** a document's numbers, laid out where nothing is shown (a rich text not shown yet has no
   *  element): its height, first baseline and widest line at `width` */
  measureRich?(nodes: readonly import("../backend.js").RichNode[], selectable: boolean, width: number): { height: number; firstBaseline: number | null; widest: number };
  /** `h` takes the pointer: its sink and wants, asked for when an event first reaches it (a
   *  renderer that routes input itself; without this the host gives them at once, setInput) */
  setInputLater?(h: Handle): void;
  /** what setInputLater's views are asked for by (the host sets it) */
  resolveInput?: (h: Handle) => { sink: import("../backend.js").InputSink; wants: import("../backend.js").InputWants } | null;
  /** RECIPES: `h`'s surface as it stands now kept as the recipe for `key` (a template), and a
   *  surface for a later `h` made from it (false: none yet). The host writes into the copy only
   *  what differs from what the recipe's view was given. makeFrom may instead make `h` a surface
   *  of its own kind (returning false, `has(h)` true): the host then writes it whole. */
  keepRecipe?(h: Handle, key: object): boolean;
  makeFrom?(h: Handle, key: object): boolean;
  /** A renderer that annotates views for assistive technology by the runtime's own rule (the
   *  DOM's): which templates' views can be read at all, which it annotates itself (their `§aria`
   *  value, a spec of the template, goes to setSemantics), and that rule. The rest are annotated
   *  by facade (the semantics service). */
  readonly annotates?: { may(t: object): boolean; own(t: object): boolean; aria(h: Handle): Readonly<Record<string, string>> | null };
  /** the host's: the platform moved focus to `h` (true: taken); pressed `h` with no pointer behind
   *  it (true: pressed, false: refused, null: not one this renderer annotates — ask its parent) */
  platformFocus?: (h: Handle) => boolean;
  platformPress?: (h: Handle) => boolean | null;
  /** an island's box holds a tenant program now (`key`, `app`; null: none): marked where the
   *  renderer marks one (the DOM's: the page's tools find a program's islands by it) */
  setTenant?(h: Handle, key: string, app: object | null): void;
  /** `p`'s children put in the order `kids` gives, moving as few as it can (without this the
   *  host inserts each in turn) */
  order?(p: Handle, kids: readonly Handle[]): void;
  /** `h`'s element, where the renderer is the DOM's (what the accessibility layer writes on) */
  elementOf?(h: Handle): HTMLElement | null;
  /** the <a> a linked view is read through, where it has one */
  linkElementOf?(h: Handle): HTMLElement | null;
  /** the host's: write `h`'s surface again whole (set where the renderer made a new kind of
   *  surface for it; the renderer declares the property to ask for it) */
  rewrite?: (h: Handle) => void;
  /** the renderer's own object for `h`, where it has one (a class's code reads its state) */
  objectOf?(h: Handle): object | null;
}

/** The renderer's own optional calls and properties, which the host asks for by presence. */
const RENDERER_OWN = new Set(["makeSurface", "stencilDrawn", "setInputLater", "resolveInput", "keepRecipe", "makeFrom", "order", "annotates", "platformFocus", "platformPress", "rewrite", "setTenant", "elementOf", "linkElementOf", "then"]);

/** A RenderBackend of surface objects, by handle: one object per handle, every Surface call
 *  forwarded to it. The methods are made once, from the backend's own surface. */
export function objectRenderer(b: RenderBackend): Renderer {
  const S: (Surface | undefined)[] = [];
  const NEG = new Map<number, Surface>();
  const get = (h: Handle): Surface | undefined => (h >= 0 ? S[h] : NEG.get(h));
  // the views painting in another's frame (travelWith), and whose: put in its parent — first shown, or
  // raised — a view that is away goes there again, and has the place to come home to
  const AWAY = new Map<Handle, Handle>();
  // the surface asked what calls it answers is the first view's: none is made and thrown away
  let spare: Surface | null = null;
  const r: Record<string, unknown> = {
    headless: (b as { headless?: boolean }).headless === true,
    make(h: Handle): void { const s = spare ?? b.createSurface(); spare = null; if (h >= 0) S[h] = s; else NEG.set(h, s); },
    has: (h: Handle): boolean => get(h) !== undefined,
    insert(p: Handle, h: Handle, before: Handle | null): void {
      const ps = get(p), s = get(h);
      if (ps === undefined || s === undefined) return;
      ps.insertChild(s, before === null ? null : get(before) ?? null);
      const away = AWAY.get(h);
      if (away !== undefined) s.travelWith?.(get(away) ?? null);
    },
    drop(h: Handle): void {
      const s = get(h);
      if (s === undefined) return;
      s.destroy();
      AWAY.delete(h);
      // (and whoever was painting in it: its handle is given to a view made later)
      if (AWAY.size > 0) for (const [g, host] of AWAY) if (host === h) AWAY.delete(g);
      if (h >= 0) S[h] = undefined; else NEG.delete(h);
    },
    attachRoot(host: HTMLElement, h: Handle): void { const s = get(h); if (s !== undefined) b.attachRoot(host, s); },
    objectOf: (h: Handle): object | null => get(h) ?? null,
    elementOf: (h: Handle): HTMLElement | null => (get(h) as unknown as { element?: HTMLElement } | undefined)?.element ?? null,
    /** `h` paints in `host`'s frame (-1: at home): the surface is handed the host's surface */
    travelWith(h: Handle, host: Handle): void {
      const s = get(h) as unknown as { travelWith?: (to: Surface | null) => void } | undefined;
      if (host < 0) AWAY.delete(h); else AWAY.set(h, host);
      s?.travelWith?.(host < 0 ? null : get(host) ?? null);
    },
  };
  // the calls this backend's surfaces answer, from one of its own
  const probe = b.createSurface() as unknown as Record<string, unknown>;
  const names = new Set<string>();
  for (let p: object | null = probe; p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p))
    for (const n of Object.getOwnPropertyNames(p)) if (n !== "constructor" && typeof probe[n] === "function") names.add(n);
  for (const n of names) {
    if (n in r || n === "insertChild" || n === "destroy") continue;
    // (exactly the arguments given: a surface counts them, as a backend's own caller passes them)
    r[n] = (h: Handle, ...args: unknown[]): unknown => {
      const s = get(h) as unknown as Record<string, (...x: unknown[]) => unknown> | undefined;
      return s === undefined ? undefined : s[n](...args);
    };
  }
  r.richBlocks = probe.richBlocks === true;
  r.tellsSelectable = probe.tellsSelectable === true;
  // a document's numbers where nothing is shown: laid out on a surface made for the read, let go
  if (r.richBlocks) r.measureRich = (nodes: unknown, selectable: unknown, width: unknown) => {
    const s = b.createSurface() as unknown as { setRichContent?: (...x: unknown[]) => unknown; richMetrics?: () => { firstBaseline: number | null; widest: number }; destroy(): void };
    try {
      const got = s.setRichContent?.(nodes, selectable, width, () => {}, () => {});
      const m = s.richMetrics?.() ?? { firstBaseline: null, widest: 0 };
      return { height: typeof got === "number" && got >= 0 ? got : 0, firstBaseline: m.firstBaseline, widest: m.widest };
    } finally { s.destroy(); }
  };
  // a backend whose surfaces answer any call (a test's stand-in): any surface call is forwarded,
  // and none of the renderer's own optional ones is claimed (the host asks for those by presence)
  const anyCall = typeof probe["$" + "any-call"] === "function";
  spare = probe as unknown as Surface;
  if (anyCall) return new Proxy(r, { get: (o, n) => {
    if (typeof n !== "string" || n in o || RENDERER_OWN.has(n)) return o[n as string];
    return (h: Handle, ...args: unknown[]): unknown => {
      const s = get(h) as unknown as Record<string, ((...x: unknown[]) => unknown) | undefined> | undefined;
      return s?.[n]?.(...args);
    };
  } }) as unknown as Renderer;
  return r as unknown as Renderer;
}
