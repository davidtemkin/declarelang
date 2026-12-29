// runtime-methods.ts — THE RUNTIME METHOD TABLE: for each built-in schema, the
// member names its runtime class implements as METHODS (functions on the
// class's prototype), as opposed to its attributes (accessors) and fields.
//
// Why a static table: the checker is runtime-free by design — it never
// constructs a View to ask what members it has — yet the language rule "a
// subclass's method replaces the base's, and `super.name(…)` reaches the
// replaced one" holds for a built-in's runtime methods too (`fetch`, `start`,
// `scrollTo`, …). So `super.fetch()` in `class Fetcher extends DataSource`
// must resolve at R1, from this table, exactly as `super.describe()` resolves
// from a class body. The runtime installs the override against the live
// prototype (instantiate.ts installMethods); this is the compile-time twin.
//
// OWN names per schema, keyed like schema.ts — a schema whose runtime class
// sits on an intermediate class with no schema of its own (Keys → KeysSource
// extends Source; Markdown extends RichText) lists that class's methods as its
// own, so the chain union below is exactly the prototype chain. The table is
// PINNED: test/override-runtime.test.mjs recomputes every list from the
// actual runtime classes (`Object.getOwnPropertyNames(C.prototype)`, functions
// only, minus `constructor` and `$`-names) and fails on any drift.
import { SCHEMAS, RichTextSchema, type ClassSchema } from "./schema.js";

export const RUNTIME_METHODS: Readonly<Record<string, readonly string[]>> = {
  Node: ["discard", "afterDelay", "afterSettle", "providedTextStyle"],
  View: ["contentBox", "bounds", "footprint", "tabDefault", "viewAt", "containsPoint", "rootBounds", "rootTransform", "transformTo", "rootOrigin", "counterpart", "matched", "scrollIntoView", "scrollRowIntoView", "scrollItemIntoView", "rowOfItem", "rowOfView", "scrollTo", "scrollToX", "scrollBy", "createView", "raise", "onKeyDown"],
  App: ["hostProvided", "postToHost", "openURL", "destinationOf", "followLink", "inspect", "openWindow", "reveal"],
  Text: [],
  Image: [],
  Media: ["play"],
  Video: [],
  Audio: [],
  // THE BOUNDARY lives on the base Island (islands.md): the provides list going
  // down, the exposed values coming up, and the verbs both ways.
  Island: ["exposed", "post"],
  DOMIsland: [],
  // a path of the host app's, as the program in the island must write it (island.ts)
  AppIsland: ["islandPath"],
  NativeText: ["select", "offsetAt"],
  RichText: [],
  Markdown: [],
  HTMLText: [],
  Layout: ["laid", "place", "contentExtent", "refuseBaseline", "viewExtent", "refuseStackBaseline", "sizedByContent", "sizedByChildren"],
  Dataset: ["read", "set", "insert", "removeAt", "move"],
  DeviceStorage: ["reset"],
  DataSource: ["fetch", "clear"],
  Animator: ["start", "stop"],
  AnimatorGroup: ["start", "stop"],
  Spring: ["arrive", "hold"],
  Momentum: ["hold", "glideTo"],
  Keep: [],
  Time: [],
  Font: [],
  FontFace: [],
  KeyListener: [],
  Stream: [],
  EventStream: [],
  Socket: ["send"],
  State: ["apply", "remove", "toggle"],
  History: ["back", "forward"],
};

/** THE RUNTIME FIELD TABLE — the other half of a runtime class's members: the
 *  names an instance carries that are neither methods (above) nor declared
 *  attributes — a node's place in the tree (`parent`, `children`, `classroot`)
 *  and the few values the engine keeps on an instance. A child or a declared
 *  attribute may not take one (`'view' is a member of the running Layout`): the
 *  checker, being runtime-free, refuses it in the source from this table. OWN
 *  names per schema, as above, so a name is refused only on its class and the
 *  classes under it; PINNED by test/override-runtime.test.mjs, which builds an
 *  instance of each class and asks it for every name. */
export const RUNTIME_FIELDS: Readonly<Record<string, readonly string[]>> = {
  // (and the island tenant's alias the page's tools read: engine/objects.ts)
  Node: ["children", "classroot", "parent", "__childApp"],
  View: ["exposes"],
  App: ["demoSources", "liveReport"],
  Layout: ["view"],
};

/** Every schema the table can be asked about: the SCHEMAS table plus RichText,
 *  the documented-but-uninstantiable base Markdown and HTMLText share (the
 *  schema chain passes through it, so its methods must sit somewhere). */
function schemaOf(name: string): ClassSchema | null {
  if (name === RichTextSchema.name) return RichTextSchema;
  return Object.hasOwn(SCHEMAS, name) ? SCHEMAS[name] : null;
}

const CHAIN = new Map<string, ReadonlySet<string>>();
const FIELD_CHAIN = new Map<string, ReadonlySet<string>>();

/** The runtime fields a schema's instances carry — its own and every base's up
 *  the schema chain (RUNTIME_FIELDS). By name for a built-in, or by schema
 *  object for any schema, a program class's included. */
export function runtimeFieldsOf(schema: string | ClassSchema): ReadonlySet<string> {
  if (typeof schema !== "string") {
    const names = new Set<string>();
    for (let s: ClassSchema | null = schema; s !== null; s = s.base) for (const n of RUNTIME_FIELDS[s.name] ?? []) names.add(n);
    return names;
  }
  let set = FIELD_CHAIN.get(schema);
  if (set === undefined) {
    const names = new Set<string>();
    for (let s = schemaOf(schema); s !== null; s = s.base) for (const n of RUNTIME_FIELDS[s.name] ?? []) names.add(n);
    set = names;
    FIELD_CHAIN.set(schema, set);
  }
  return set;
}

/** The runtime methods a schema's instances carry — its own and every base's
 *  up the schema chain, i.e. the whole prototype chain. By NAME for a built-in
 *  (cached; empty for a name that is no schema), or by SCHEMA for any schema
 *  object, a program class's included — it resolves through its bases to the
 *  built-in that implements them. */
export function runtimeMethodsOf(schema: string | ClassSchema): ReadonlySet<string> {
  if (typeof schema !== "string") {
    const names = new Set<string>();
    for (let s: ClassSchema | null = schema; s !== null; s = s.base) for (const n of RUNTIME_METHODS[s.name] ?? []) names.add(n);
    return names;
  }
  let set = CHAIN.get(schema);
  if (set === undefined) {
    const names = new Set<string>();
    for (let s = schemaOf(schema); s !== null; s = s.base) for (const n of RUNTIME_METHODS[s.name] ?? []) names.add(n);
    set = names;
    CHAIN.set(schema, set);
  }
  return set;
}
