// registry — the name → built-in-class tables (the runtime half of the twin
// registry; schema.ts holds the checker half). Split OUT of instantiate.ts for
// one reason: a PRODUCTION build can substitute a SLIM copy of this module —
// one that imports only the classes an app actually uses — and esbuild
// then drops the rest (the rich-text engine, etc.) from the bundle. instantiate.ts
// consumes these tables unchanged; the dev / source-compiling path imports this
// full module, while `declarec` (and the server's prod cache) swap it for a
// generated subset at bundle time (tools/declarec.mjs, the `slim-registry` plugin).
//
// It is ALSO the name-keyed registry instantiation.md §8 calls for: the single
// place an imperative `new Markdown()` in a body — or a future create-by-string —
// resolves its class. Keep the table names in sync with schema.ts's SCHEMAS.

import { View, App } from "./view.js";
import { nameClassesFrom } from "./declare-name.js";
import { DOMIsland, AppIsland } from "./island.js";
import { Node } from "./node.js";
import { Text } from "./text.js";
import { Image } from "./image.js";
import { Video } from "./video.js";
import { Audio } from "./audio.js";
import { NativeText } from "./native-text.js";
import { Markdown } from "./markdown.js";
import { HTMLText } from "./html-text.js";
import { Layout } from "./layout.js";
import { TweenLayout } from "./tween-layout.js";
import { Dataset, DataSource } from "./data.js";
import { Animator } from "./animator.js";
import { AnimatorGroup } from "./animator-group.js";
import { Spring } from "./spring.js";
import { Time } from "./time.js";
import { RuntimeMetrics } from "./runtime-metrics.js";
import { Font, FontFace } from "./font.js";
import { KeysSource } from "./sources.js";
import { EventStream, Socket } from "./streams.js";
import { State } from "./state.js";

type ViewCtor = new () => View;

/** Tag → runtime View class (the tree tags). `Node` is registered so a user can
 *  subclass it for a non-visual node (`class Store extends Node [ … ]`); `Time` (time.ts) is
 *  a Node class on the same generic path — carrying declarations and
 *  subclassable — rather than a SOURCE, which the source path would seal. */
export const TAGS: Readonly<Record<string, ViewCtor>> = {
  App, View, Text, Image, Video, Audio, DOMIsland, AppIsland, Markdown, HTMLText,
  Node: Node as unknown as ViewCtor,
  // the native text element a field is made of (native-text.ts): a node on the generic path
  NativeText: NativeText as unknown as ViewCtor,
  Time: Time as unknown as ViewCtor,
  // How a running program is doing, asked (runtime-metrics.ts): generic path, like Time.
  RuntimeMetrics: RuntimeMetrics as unknown as ViewCtor,
  // A typeface as an object in the tree (font.ts): generic path, like Time.
  Font: Font as unknown as ViewCtor,
  FontFace: FontFace as unknown as ViewCtor,
};

/** Tag → buildable layout-strategy class (R7) — built only as a class-typed
 *  attribute value, never a tree tag. */
// The built-in strategy table is EMPTY: SimpleLayout, WrappingLayout, and
// ResponsiveLayout are library classes (library/*.declare) pulled by
// auto-include — strategies are place() over the Layout kernel, authorable in
// Declare like any class. Only the kernel bases below are native.
export const LAYOUTS: Readonly<Record<string, new () => Layout>> = {};

/** Layout classes by name for BASE resolution + user-layout synthesis: the
 *  buildable strategies plus the abstract bases a user layout extends. */
export const LAYOUT_BASES: Readonly<Record<string, abstract new () => Layout>> = { Layout, TweenLayout };

/** Tag → data-node class (R8). A data node is tree structure but not a View. */
export const DATA: Readonly<Record<string, new () => Dataset>> = { Dataset, DataSource };

/** Tag → animator class (animation.md §1) — tree structure, neither View nor data. */
export const ANIMATORS: Readonly<Record<string, new () => Animator>> = { Animator, Spring };
/** SOURCES — non-visual members whose handlers are called by something OUTSIDE
 *  the tree: the frame clock, the keyboard, the focus service, the tip service.
 *  Their own table because none of the animator paths' `attribute`/`to`
 *  checking applies, and because being ordinary classes is what lets an app
 *  that never listens drop the service code entirely (slim-registry). */
export const SOURCES: Readonly<Record<string, new () => Node>> = {
  KeyListener: KeysSource,
  // the stream family (streams.ts) — `Stream` itself is schema-only
  // (abstract, uninstantiable), so only the concrete transports register
  EventStream,
  Socket,
};

/** Tag → animator-group class (animation.md §1, §4). */
export const ANIMATOR_GROUPS: Readonly<Record<string, new () => AnimatorGroup>> = { AnimatorGroup };

/** Tag → state class (docs/system-design/states.md) — captures its body's overrides
 *  for the enclosing view. */
export const STATES: Readonly<Record<string, new () => State>> = { State };
// a message names a runtime class by these names, never its minified one (declare-name.ts)
nameClassesFrom(() => [TAGS, LAYOUT_BASES, DATA, ANIMATORS, SOURCES, ANIMATOR_GROUPS, STATES]);

/** Every built-in class NAME the tables register — the vocabulary the used-
 *  set intersects to decide which classes a production bundle keeps. (Includes
 *  each name maps to its export.) Consumed by the compiler side (declarec), never by the
 *  slimmed runtime, so it stays out of instantiate.ts's import surface. */
/** The built-in classes only the engine constructs (engine/classes.ts): no class of this module's —
 *  SimpleLayout, the library's until the runtime took it over. Built-in all the same: a program
 *  names and constructs them. */
export const ENGINE_ONLY_CLASSES: readonly string[] = ["SimpleLayout"];

export const REGISTRY_NAMES: readonly string[] = [
  ...Object.keys(TAGS), ...Object.keys(LAYOUTS), ...Object.keys(LAYOUT_BASES),
  ...Object.keys(DATA), ...Object.keys(ANIMATORS), ...Object.keys(ANIMATOR_GROUPS), ...Object.keys(SOURCES), ...Object.keys(STATES),
  ...ENGINE_ONLY_CLASSES,
];

/** One table entry as DATA — its markup name, its table, and the module + export
 *  it comes from. The production slim-registry generator (tools/declarec.mjs)
 *  reads this to emit imports for ONLY the used classes; a test asserts the
 *  manifest's names match the tables above, so the two can never drift. */
export interface RegistryEntry {
  name: string;                    // the class name as written in markup
  table: "TAGS" | "LAYOUTS" | "LAYOUT_BASES" | "DATA" | "ANIMATORS" | "ANIMATOR_GROUPS" | "SOURCES" | "STATES";
  module: string;                  // the runtime dist module the class lives in ("markdown.js")
  export: string;                  // the exported binding name there
}
export const REGISTRY_MANIFEST: readonly RegistryEntry[] = [
  { name: "App", table: "TAGS", module: "view.js", export: "App" },
  { name: "View", table: "TAGS", module: "view.js", export: "View" },
  { name: "Text", table: "TAGS", module: "text.js", export: "Text" },
  { name: "Image", table: "TAGS", module: "image.js", export: "Image" },
  { name: "Video", table: "TAGS", module: "video.js", export: "Video" },
  { name: "Audio", table: "TAGS", module: "audio.js", export: "Audio" },
  { name: "DOMIsland", table: "TAGS", module: "island.js", export: "DOMIsland" },
  { name: "AppIsland", table: "TAGS", module: "island.js", export: "AppIsland" },
  { name: "NativeText", table: "TAGS", module: "native-text.js", export: "NativeText" },
  { name: "Markdown", table: "TAGS", module: "markdown.js", export: "Markdown" },
  { name: "HTMLText", table: "TAGS", module: "html-text.js", export: "HTMLText" },
  { name: "Node", table: "TAGS", module: "node.js", export: "Node" },
  { name: "Time", table: "TAGS", module: "time.js", export: "Time" },
  { name: "RuntimeMetrics", table: "TAGS", module: "runtime-metrics.js", export: "RuntimeMetrics" },
  { name: "Font", table: "TAGS", module: "font.js", export: "Font" },
  { name: "FontFace", table: "TAGS", module: "font.js", export: "FontFace" },
  { name: "Layout", table: "LAYOUT_BASES", module: "layout.js", export: "Layout" },
  { name: "TweenLayout", table: "LAYOUT_BASES", module: "tween-layout.js", export: "TweenLayout" },
  { name: "Dataset", table: "DATA", module: "data.js", export: "Dataset" },
  { name: "DataSource", table: "DATA", module: "data.js", export: "DataSource" },
  { name: "Animator", table: "ANIMATORS", module: "animator.js", export: "Animator" },
  { name: "Spring", table: "ANIMATORS", module: "spring.js", export: "Spring" },
  { name: "KeyListener", table: "SOURCES", module: "sources.js", export: "KeysSource" },
  { name: "EventStream", table: "SOURCES", module: "streams.js", export: "EventStream" },
  { name: "Socket", table: "SOURCES", module: "streams.js", export: "Socket" },
  { name: "AnimatorGroup", table: "ANIMATOR_GROUPS", module: "animator-group.js", export: "AnimatorGroup" },
  { name: "State", table: "STATES", module: "state.js", export: "State" },
];
