import type { RenderBackend, Surface } from "../backend.js";
export type Handle = number;
/** Surface's methods, each taking the handle first; optional where Surface's are (a renderer
 *  without one has none, and the host asks before calling). */
type ByHandle<T> = {
    [K in keyof T]: NonNullable<T[K]> extends (...a: infer A) => infer R ? (h: Handle, ...a: A) => R : never;
};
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
    measureRich?(nodes: readonly import("../backend.js").RichNode[], selectable: boolean, width: number): {
        height: number;
        firstBaseline: number | null;
        widest: number;
    };
    /** `h` takes the pointer: its sink and wants, asked for when an event first reaches it (a
     *  renderer that routes input itself; without this the host gives them at once, setInput) */
    setInputLater?(h: Handle): void;
    /** what setInputLater's views are asked for by (the host sets it) */
    resolveInput?: (h: Handle) => {
        sink: import("../backend.js").InputSink;
        wants: import("../backend.js").InputWants;
    } | null;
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
    readonly annotates?: {
        may(t: object): boolean;
        own(t: object): boolean;
        aria(h: Handle): Readonly<Record<string, string>> | null;
    };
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
/** A RenderBackend of surface objects, by handle: one object per handle, every Surface call
 *  forwarded to it. The methods are made once, from the backend's own surface. */
export declare function objectRenderer(b: RenderBackend): Renderer;
export {};
