// engine/instantiate — main's `instantiate(program)` on the engine: the program built and settled at
// once (the kernel loaded now, as main's is), its App answered as the script sees it. What the
// headless suites call (test/engine-hooks.mjs serves this module in place of
// runtime/dist/index.js).

import { HEADLESS_AS_PAGE } from "./slow.js";
import { HeadlessBackend } from "../headless-backend.js";
import type { Element, Program } from "../parser.js";
import { bootProgramNow } from "./boot.js";
import { objectOf, handleOf, provideAttach, classValue } from "./objects.js";
import { engineBridge } from "./bridge.js";
import { rootOf } from "./store.js";
import { pathOf } from "../node-path.js";
import { useRenderer, RD } from "./host.js";
import { objectRenderer } from "./renderer.js";
import { realize } from "./build.js";
import { settleContaining } from "../reactive.js";
import "./all-classes.js";
import "./inspect-scope.js";
import { currentStartingHost, currentHostProvides, withHostProvides } from "../starting-host.js";
import { provideHostValue } from "../classes/app.js";
import { DomBackend } from "../dom-backend.js";
import { domRenderer } from "./dom-renderer.js";
import { wireSemantics } from "./semantics.js";
import { View as ViewClass } from "../classes/view.js";
import { mountEnginePage } from "./page.js";
import type { RenderBackend } from "../backend.js";

// what a host, a tool or a test imports of the runtime (runtime/dist/index.js is this module)
export { parse, parseProgram, parseLibrary } from "../parser.js";
export { resolveIncludes, NO_INCLUDES } from "../include.js";
export type { IncludeHost } from "../include.js";
export { check, checkAttr, checkMethod, checkClassValue } from "../check.js";
export { checkDecl, programSchemas } from "../program-schema.js";
export { hydrateProgram } from "../hydrate.js";
export { forEachCodeValue, serializeDeps, applyDeps } from "../deps.js";
export { forEachElement, serializeLinks, applyLinks, type SerializedLink } from "../links.js";
export type { IslandNavigation } from "../navigation.js";
export { arriveAs, asReachedBy, type ReachedBy, type HistoryHost } from "../location.js";
export { toCursor, provideTransport, setAppDataBase } from "../data.js";
export type { Cursor } from "../data.js";
export { provideAssetBase, setAppAssetBase, setAppBase, provideLibraryBase } from "../asset-base.js";
export { withHostProvides } from "../starting-host.js";
export { provideStreams } from "../stream-seam.js";
export type { StreamMessage, StreamFactories, StreamHandle, StreamCallbacks } from "../stream-seam.js";
export { Tooltips } from "../tooltips.js";
export { settle, takeContained, afterSettle, observe, kernelReady, kernelReadySync, kernelLoaded, kernelStats } from "../reactive.js";
export { pathOf } from "../node-path.js";
export { DrawContext, record, replay } from "../draw.js";
export type { DrawOp, DisplayList, Bounds } from "../draw.js";
export { fontString, textWidth, fontMetrics, provideMeasurer } from "../measure.js";
export type { FontWeight, TextStyle } from "../measure.js";
export { measureText } from "../text-measure.js";
export type { TextMeasure } from "../text-measure.js";
export { validatePathData } from "../shape.js";
export { DomBackend } from "../dom-backend.js";
export { onIslandSlot } from "../backend.js";
export type { IslandSlotEvent, RenderBackend, Surface, Stretch, PointerType, InputSink, EditableSpec } from "../backend.js";
export { CanvasBackend } from "../canvas-backend.js";
export { HeadlessBackend } from "../headless-backend.js";
export { SCHEMAS, attrType, descendsFrom } from "../schema.js";
export type { ClassSchema } from "../schema.js";
export type { ClassInfo } from "../program-schema.js";
export { coerce, enumType, isPercent, colorToCss, colorWithAlpha, isGradient, gradient, stroke, shadow, colorStop } from "../value.js";
export type { Color, Length, Percent, AttrType, AttrValue, Coerced, Fill, Gradient, GradientStop, Stroke, Shadow } from "../value.js";
export { CSS_COLORS } from "../css-colors.js";
export { DeclareError, DeclareErrors } from "../errors.js";
export type { Pos } from "../errors.js";
export type { Element, Attr, Method, Literal, AttrDecl, ClassDecl, Program, Library, IncludeRef } from "../parser.js";
export { headingSlug } from "../slug.js";
export { Keys, KeysService, normalize } from "../keys.js";
export type { KeyEvent } from "../keys.js";
export { Focus, FocusService, deliverKeys } from "../focus.js";
export { Commands } from "../commands.js";
export { Clipboard, ClipboardEvent, provideClipboardHost, deliverCopy, deliverPaste, takesClipboard, type ClipboardHost } from "../clipboard.js";
export { FilePicker, provideFilesHost, deliverFiles, type FileRecord, type PickOptions, type SaveOptions, type FilesHost } from "../files.js";
import "../services.js";
export { deferralProblems, deferralStats } from "./deferral.js";
export { linkIslandTenant, islandProvisionsOf as islandProvisions } from "./islands.js";
// the runtime's own entries, answered by the engine: a program built (main's buildProgram — not yet
// shown anywhere), and the bridge a tool asks of it
export { engineBridge as bridgeFor } from "./bridge.js";
// the introspection entries, answered over the engine's views (main's inspect.ts names)
export { explain } from "./bridge.js";
import { builtIn } from "./describe.js";
/** The methods a program can call on an instance of the built-in class `name`, up its bases (its
 *  `$`-names are the runtime's own), or null: no such class — what the compiler's method table
 *  (runtime-methods.ts) is pinned against. */
export function runtimeMethodNames(name: string): Set<string> | null {
  const c = builtIn(name);
  if (c === undefined) return null;
  const out = new Set<string>();
  for (let x: typeof c | null = c; x !== null; x = x.base) for (const n of Object.keys(x.methods)) if (!n.startsWith("$")) out.add(n);
  return out;
}
export function stats(root: object): unknown { return (engineBridge(root).stats as () => unknown)(); }
export function slotsOf(node: object): unknown {
  const root = objectOf(rootOf(handleOf(node)));
  return (engineBridge(root).slots as (p: string) => unknown)(pathOf(root as never, node as never));
}
/** A built program's object, as a tool walks it: its attributes by name (`text`, `visible`, an App's
 *  `location`), its `children`, and its methods (`discard()`, `$attach(backend, host)`). */
export type ProgramObject = { readonly $h: number; readonly children: ProgramObject[]; [name: string]: any };
/** A built-in class as a value: what `x instanceof View` asks of a program's object. */
export type ClassValue = { readonly name: string; [Symbol.hasInstance](x: unknown): boolean };

/** A program built, not yet shown anywhere; `provides`: what its host provides it from its first
 *  evaluation (an island tenant's values). */
export function buildProgram(program: Program, opts: { provides?: Readonly<Record<string, unknown>> } = {}): ProgramObject {
  return (opts.provides === undefined ? instantiate(program) : withHostProvides(opts.provides, () => instantiate(program))) as ProgramObject;
}
/** A program built and mounted in `host` on `backend` (main's renderProgram), on the engine. */
export function renderProgram(program: Program, host: HTMLElement, backend: RenderBackend): ProgramObject {
  return objectOf(mountEnginePage(program, host, backend)) as ProgramObject;
}
// the built-in classes as values, as the runtime's index names them: what `x instanceof View`
// asks of an engine object (objects.ts classValue: the engine's class chain)
const cv = (n: string): ClassValue => classValue(n) as ClassValue;
export const Node = cv("Node"), View = cv("View"), App = cv("App"), Text = cv("Text"), Image = cv("Image"),
  Dataset = cv("Dataset"), DataSource = cv("DataSource"), Island = cv("Island"), DOMIsland = cv("DOMIsland"),
  Animator = cv("Animator"), AnimatorGroup = cv("AnimatorGroup"), Layout = cv("Layout"),
  Location = cv("Location"), History = cv("History");

// `app.$attach(backend, host)`: the program shown on a backend — the page's DOM renderer for a DOM
// backend (one DOM path, engine/dom-renderer.ts), the object renderer for any other (a canvas's, a
// HeadlessBackend's in a headless run)
provideAttach((h, backend, host) => {
  useRenderer(backend instanceof DomBackend ? domRenderer() : objectRenderer(backend as Parameters<typeof objectRenderer>[0]));
  // (a backend of the page's elements: assistive technology reads them as it does the page's own —
  // engine/semantics.ts)
  if ((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) && backend instanceof DomBackend && typeof document !== "undefined") wireSemantics(document, ViewClass.methods.$leafRole);
  realize(h, (host ?? null) as HTMLElement | null);
  settleContaining();
});

export function instantiate(input: Element | Program): unknown {
  const program: Program = "root" in input ? input
    : ({ classes: [], includes: [], includeSpans: [], uses: [], scripts: [], root: input } as unknown as Program);
  // (a headless run as a page runs — DECLARE_HEADLESS=page, a test's: a renderer that draws nothing is
  // in place as the program is built, as the page's is, so a view that waits to be shown waits;
  // `$attach` then shows the program on its own)
  if (HEADLESS_AS_PAGE && RD === null) useRenderer(objectRenderer(new HeadlessBackend()));
  // (the host's size the build starts from, where one is set: starting-host.ts)
  const host = currentStartingHost(), provides = currentHostProvides();
  return objectOf(bootProgramNow(program, host !== null && host.width > 0 ? host : undefined,
    provides === null ? undefined : (r) => { for (const [n, v] of Object.entries(provides)) provideHostValue(r, n, v); }));
}
