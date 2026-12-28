// classes/island — Island, and its two kinds: a box in the program's layout that something else
// fills. A DOMIsland holds a web page's own content (`slot`: an element the page mounts there; or
// `source`: a module beside the program that mounts itself, island-source.ts). An AppIsland runs
// another Declare program (`program`), its tenant (engine/islands.ts hosts it).
//
// THE BOUNDARY (docs/system-design/islands.md). Down: the values the island names in `provides` —
// as they stand where it sits (its own, or provided from above) — are its tenant's
// `app.hostProvided(name)`. Up: the attributes the tenant lists in its App's `exposes` are the
// island's `exposed(name)`. Across, once: `post(topic, payload)` to the tenant (its onHostMessage),
// and the tenant's postToHost to the island (`onPost({ topic, payload })`).
//
// The island's box is a full surface (build.ts fullSurface) marked with its slot (`setEmbed`): the
// page's tools find it there, and its interior takes its own pointer.
//
//   BOUND[h]   an island's link: the values its tenant exposes, and the line to its tenant

import { defineClass, descends } from "../engine/describe.js";
import { tmplOf, rootOf, forgetAt, type Handle } from "../engine/store.js";
import { read, value } from "../engine/values.js";
import { RD, shown, whenShown } from "../engine/host.js";
import { providedAt } from "../engine/provide.js";
import { objectOf, fireHandler } from "../engine/objects.js";
import { labelOf } from "../engine/facts.js";
import { BoundaryValues } from "../boundary.js";
import { resolvePath, rebaseAsset, assetBaseFor, pathBetween } from "../asset-base.js";
import { observe } from "../reactive.js";
import { View } from "./view.js";

interface Bound {
  exposed: BoundaryValues;
  /** the tenant's door: a message posted down to it */
  toTenant: ((topic: string, payload: unknown) => void) | null;
  /** what a page's own tenant (a DOMIsland's) holds: the handle it reaches the island by */
  handle: Record<string, unknown> | null;
}
const BOUND: (Bound | undefined)[] = [];
forgetAt(BOUND);
export const boundOf = (h: Handle): Bound => (BOUND[h] ??= { exposed: new BoundaryValues("exposed"), toTenant: null, handle: null });

const OVERLAYS = "overlays";
/** The names an island provides its tenant (`provides`; `overlays` too, where its tenant's overlays
 *  are not kept inside it). */
export function providesOf(h: Handle): string[] {
  const p = read(h, "provides");
  const out = Array.isArray(p) ? p.filter((n): n is string => typeof n === "string") : [];
  if (descends(tmplOf[h]!.cls, "AppIsland") && read(h, "containOverlays") === false && !out.includes(OVERLAYS)) out.push(OVERLAYS);
  return out;
}
/** `name` as the island provides it (tracked): an attribute of its own by that name, else the
 *  value provided where it sits. */
export function islandProvision(h: Handle, name: string): unknown {
  if (tmplOf[h]!.cls.attrs[name] !== undefined && name !== "provides") return read(h, name);
  return providedAt(h, name, undefined);
}
/** Everything the island provides now (tracked). */
export function islandProvisions(h: Handle): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const n of providesOf(h)) { const v = islandProvision(h, n); if (v !== undefined) out[n] = v; }
  return out;
}

/** A message the tenant posted up: the island's onPost. */
export function postedUp(h: Handle, topic: string, payload: unknown): void { fireHandler(h, "onPost", [{ topic, payload }]); }

/** The key the page's tools know the island's slot by ("" while it holds nothing). */
function embedKey(h: Handle): string {
  const t = tmplOf[h]!;
  if (descends(t.cls, "AppIsland")) { const p = String(value(h, "program") ?? ""); return p === "" ? "" : "run:" + p; }
  if (descends(t.cls, "DOMIsland")) { const s = String(value(h, "slot") ?? ""); return s !== "" ? s : String(value(h, "source") ?? "") !== "" ? "source" : ""; }
  return "";
}
const embed = (h: Handle): void => { if (shown(h)) RD.setEmbed?.(h, embedKey(h), objectOf(h)); };
whenShown((h) => { if (descends(tmplOf[h]?.cls ?? null, "Island")) embed(h); });

/** A page's own tenant (a DOMIsland's content) reaches the island through this handle: the values
 *  it provides, what it exposes, and messages each way. */
function foreignHandle(h: Handle): Record<string, unknown> {
  const b = boundOf(h);
  if (b.handle !== null) return b.handle;
  const listeners: ((m: { topic: string; payload: unknown }) => void)[] = [];
  b.toTenant ??= (topic, payload) => { for (const cb of listeners) cb({ topic, payload }); };
  const provided = (name: string): unknown => {
    if (!providesOf(h).includes(name)) { console.warn(`[Declare] app.hostProvided("${name}"): ${labelOf(h)} does not list '${name}' in its provides (${providesOf(h).join(", ") || "none"})`); return undefined; }
    return islandProvision(h, name);
  };
  b.handle = {
    hostProvided: provided,
    watchProvided: (name: string, cb: (v: unknown) => void) => { cb(provided(name)); return observe(() => (providesOf(h).includes(name) ? islandProvision(h, name) : undefined), (v) => cb(v), `island:${name}`); },
    expose: (name: string, v: unknown) => { if (v === undefined) b.exposed.clear(name); else b.exposed.write(name, v); },
    post: (topic: string, payload?: unknown) => postedUp(h, topic, payload),
    onPost: (cb: (m: { topic: string; payload: unknown }) => void) => { listeners.push(cb); return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },
    provides: () => providesOf(h),
  };
  return b.handle;
}

export const Island = defineClass("Island", View, {
  // (its views are a full surface of the renderer's, not a bare element)
  fullSurface: true,
  attrs: {
    provides: { def: Object.freeze([]), kind: "value" },
  },
  methods: {
    // the key the page's tools know its slot by (the crawler finds an AppIsland's program by it)
    $embedKey: ((h: Handle) => embedKey(h)) as never,
    // what the tenant exposes, by name (tracked; `dflt` while it exposes nothing by that name)
    exposed: ((h: Handle, name: string, ...dflt: unknown[]) => boundOf(h).exposed.read(name, dflt.length > 0, dflt[0])) as never,
    // a message down to the tenant (its onHostMessage)
    post: ((h: Handle, topic: string, payload?: unknown) => {
      const to = boundOf(h).toTenant;
      if (to === null) { console.warn(`[Declare] ${labelOf(h)}.post("${topic}"): no tenant linked — message dropped`); return; }
      to(topic, payload);
    }) as never,
    $foreignHandle: foreignHandle as never,
  },
});

export const DOMIsland = defineClass("DOMIsland", Island, {
  attrs: {
    slot: { def: "", kind: "value", put: embed },
    source: { def: "", kind: "value", put: embed },
  },
  methods: {
    // the module it mounts, resolved where the program lives
    $sourceUrl: ((h: Handle) => { const s = String(value(h, "source") ?? ""); return s === "" ? "" : resolvePath(s, objectOf(rootOf(h))); }) as never,
  },
});

/** The folder of the app `h` belongs to, as an address: what its host stated, else the page's own. */
function hostBaseOf(h: Handle): string | null {
  return assetBaseFor(objectOf(rootOf(h))) ?? (typeof document !== "undefined" && document.baseURI ? document.baseURI : null);
}

/** THE TENANT FOLDER RULE, for every host: the program an AppIsland names is a path in the folder
 *  of the app that names it, and that program's own folder is its app folder — the address of its
 *  `.declare` file, which every path it writes resolves against. Null: the island names no program,
 *  a live-edit channel with no file of its own (`__raw__`: its page states the folder), or no
 *  folder is known here. */
export function tenantBaseOf(h: Handle, name: string = String(value(h, "program") ?? "")): string | null {
  if (name === "" || name.startsWith("__")) return null;
  const at = rebaseAsset(name + ".declare", hostBaseOf(h));
  return /^[a-z][a-z0-9+.-]*:/i.test(at) ? at : null;
}

export const AppIsland = defineClass("AppIsland", Island, {
  methods: {
    // a path as this app writes it → the same file's path as the program in the island must write
    // it (tracked on `program`: the tenant's folder follows the program named)
    islandPath: ((h: Handle, path: string) => {
      const name = String(read(h, "program") ?? "");
      const from = hostBaseOf(h);
      if (from === null) return String(path ?? "");
      return pathBetween(String(path ?? ""), from, tenantBaseOf(h, name));
    }) as never,
  },
  attrs: {
    program: { def: "", kind: "value", put: embed },
    containOverlays: { def: false, kind: "boolean" },
    // where the tenant is: its location's address, carried both ways
    address: { def: "", kind: "value" },
    place: { def: "", kind: "value" },
    departedPlace: { def: "", kind: "value" },
    // the tenant's appName, mirrored (the island's title, in a window that hosts it)
    childName: { def: "", kind: "value" },
  },
});

// (the page side: what fills an island's box)
import "../engine/islands.js";
