// HeadlessBackend — the no-pixels RenderBackend for executing a program
// WITHOUT a page: static extraction (docs/system-design/capabilities.md §4–5), verify's
// rung-4 deterministic instantiation, and any tool that needs the settled
// tree but no rendering. Attaching to it runs everything attach always runs —
// auto-extent derives, layout install, text measurement (through the one
// measure.ts seam, injectable via provideMeasurer) — while every Surface push
// lands in a no-op, so the reactive model computes real geometry and the
// backend inks nothing.
//
// The surface implements the FULL Surface interface as typed no-ops — tsc
// keeps it complete, so a new Surface capability cannot silently miss the
// headless path (the lesson of the unit suite's hand-listed mock).

import type { InputSink, RenderBackend, RichBlock, Stretch, Surface, EditableSpec } from "./backend.js";
import type { BoxStroke, Fill, Radius, Shadow } from "./value.js";
import type { TextStyle } from "./measure.js";
import type { DisplayList } from "./draw.js";

class HeadlessSurface implements Surface {
  setX(_v: number): void {}
  setY(_v: number): void {}
  setWidth(_v: number): void {}
  setHeight(_v: number): void {}
  setFill(_fill: Fill): void {}
  setCornerRadius(_r: Radius): void {}
  setStroke(_stroke: BoxStroke): void {}
  setShadow(_shadow: Shadow | null): void {}
  setVisible(_visible: boolean): void {}
  setOpacity(_opacity: number): void {}
  setPointerEvents(): void { /* no-op headless */ }
  setCursor(_cursor: string): void {}
  setScale(_scale: number, _pivotX: number, _pivotY: number): void {}
  setClip(_pathData: string | null): void {}
  setBoxClip(_on: boolean): void {}
  /** what the platform reports a scroll through (kept: a test plays a person's scroll, userScrollTo) */
  private onScroll: ((y: number) => void) | null = null;
  private onScrolling: ((active: boolean) => void) | null = null;
  setScroll(on: boolean, onScroll: (y: number) => void, scrolling?: (active: boolean) => void): void {
    this.onScroll = on ? onScroll : null;
    this.onScrolling = on ? scrolling ?? null : null;
  }
  /** A person's scroll to `y`, as a platform reports one: it starts, the offset moves, it ends. */
  userScrollTo(y: number): void {
    this.onScrolling?.(true);
    this.onScroll?.(y);
    this.onScrolling?.(false);
  }
  setScrollX(_on: boolean, _onScroll?: (x: number) => void): void {}
  /** -1 = "this backend cannot flow native rich content" — RichText then lays
   *  its runs out as child views through the shared measurer, exactly the
   *  Canvas fallback, so a headless settle still produces real flow geometry. */
  setRichContent(_blocks: RichBlock[], _selectable: boolean, _width: number, _onResize: (height: number) => void, _onLink: (href: string) => void): number {
    return -1;
  }
  scrollIntoView(): void {}
  // Headless lays a flow out the CANVAS way (setRichContent → -1), so a heading's
  // offset is known: `within >= 0` means "located it" — there is no viewport to
  // scroll, but the anchor resolved. This is what lets extraction/tests observe the
  // reveal without a live surface.
  revealRichAnchor(_slug: string, within: number): boolean { return within >= 0; }
  setEmbed(_id: string): void {}
  setDrawing(_list: DisplayList | null): void {}
  setText(_text: string): void {}
  /** The last pushed face — recorded so a test can see what a Text pushed
   *  at attach (the pipeline's ordering is only observable here). */
  textStyle: TextStyle | null = null;
  setTextStyle(style: TextStyle): void { this.textStyle = style; }
  setImage(_image: HTMLImageElement | null): void {}
  setImageStretch(_stretch: Stretch): void {}
  setImageSlice(_slices: readonly [number, number, number, number] | null): void {}
  setInput(_sink: InputSink | null): void {}
  setEditable(_spec: EditableSpec | null): void {}
  activateEditable(_active: boolean): void {}
  insertChild(_child: Surface, _before: Surface | null): void {}
  destroy(): void {}
}

export class HeadlessBackend implements RenderBackend {
  /** It draws nothing: nothing waits to be shown on it (engine/build.ts buildWhenShown). */
  readonly headless = true;
  createSurface(): Surface {
    return new HeadlessSurface();
  }
  /** No page to root into — the tree lives (and settles) unrooted. */
  attachRoot(_host: HTMLElement, _root: Surface): void {}
}
