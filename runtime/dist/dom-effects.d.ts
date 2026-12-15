import { type DisplayList } from "./draw.js";
import type { MaskSpec } from "./backend.js";
export declare function tintFilterRef(doc: Document, color: number | null): string;
export declare function provideStencilDrawing(f: (stencil: number) => DisplayList | null): void;
/** A view's mask (null: none). */
export declare function setMask(el: HTMLElement, spec: MaskSpec | null): void;
export declare function stencilRepainted(stencil: number): void;
/** A view gone: it masks nothing, and is no stencil. */
export declare function forgetStencil(h: number, el: HTMLElement | undefined): void;
