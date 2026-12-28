import type { Element, Program } from "../parser.js";
import "./all-classes.js";
import "./inspect-scope.js";
import type { RenderBackend } from "../backend.js";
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
export { engineBridge as bridgeFor } from "./bridge.js";
export { explain } from "./bridge.js";
/** The methods a program can call on an instance of the built-in class `name`, up its bases (its
 *  `$`-names are the runtime's own), or null: no such class — what the compiler's method table
 *  (runtime-methods.ts) is pinned against. */
export declare function runtimeMethodNames(name: string): Set<string> | null;
export declare function stats(root: object): unknown;
export declare function slotsOf(node: object): unknown;
/** A built program's object, as a tool walks it: its attributes by name (`text`, `visible`, an App's
 *  `location`), its `children`, and its methods (`discard()`, `$attach(backend, host)`). */
export type ProgramObject = {
    readonly $h: number;
    readonly children: ProgramObject[];
    [name: string]: any;
};
/** A built-in class as a value: what `x instanceof View` asks of a program's object. */
export type ClassValue = {
    readonly name: string;
    [Symbol.hasInstance](x: unknown): boolean;
};
/** A program built, not yet shown anywhere; `provides`: what its host provides it from its first
 *  evaluation (an island tenant's values). */
export declare function buildProgram(program: Program, opts?: {
    provides?: Readonly<Record<string, unknown>>;
}): ProgramObject;
/** A program built and mounted in `host` on `backend` (main's renderProgram), on the engine. */
export declare function renderProgram(program: Program, host: HTMLElement, backend: RenderBackend): ProgramObject;
export declare const Node: ClassValue, View: ClassValue, App: ClassValue, Text: ClassValue, Image: ClassValue, Dataset: ClassValue, DataSource: ClassValue, Island: ClassValue, DOMIsland: ClassValue, Animator: ClassValue, AnimatorGroup: ClassValue, Layout: ClassValue, Location: ClassValue, History: ClassValue;
export declare function instantiate(input: Element | Program): unknown;
