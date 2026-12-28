// classes/app — App: the root of a program. A View whose box is the page (or its host's frame),
// which the page's environment feeds: its size, the pointer, the device, the safe areas, the
// keyboard, the system's appearance, where the program is (`location`, `waypoint`).
//
// The environment's facts are written by the runtime (the page-environment service), never by the
// program: they are read only. An App scrolls by default — the page itself is its scroller.
//
// ITS HOST — the page, an island, the native host — gives it values (`hostProvided(name, …)`, a
// set of named values crossing the boundary: boundary.ts), takes its messages (`postToHost`), and
// does what a program asks of the world outside it: open an address (`openURL`), a new window
// (`openWindow`), the Inspector (`inspect`). `provideHost` is the host's door; with none, an address
// is opened by the page itself.
//
// LINKS. `followLink(ref)` is every arrival: the program's `onFollowLink(ref)` may rewrite or veto
// it; an external reference leaves through `openURL`; `#…` writes `location` (a bare name that is a
// view's `anchor` becomes its destination's `…@name`). An arrival with no anchor lands at the
// destination's top, or is the program's own `onArrive(view)` when it declares one.

import type { Template } from "../engine/template.js";
import { cssDirection } from "../text-direction.js";
import { focusedViewOf, focusGeometryOf, tooltipRequestOf } from "../engine/facts.js";
import { defineClass } from "../engine/describe.js";
import { addClassRule, addInternalRule } from "../engine/rules.js";
import { tmplOf, kids, parentOf, alive, onForget, forgetIn, type Handle } from "../engine/store.js";
import { read, value, write } from "../engine/values.js";
import { callHandler, objectOf } from "../engine/objects.js";
import { buildWaiting, waitingToBuild, build, discard, memberFilling } from "../engine/build.js";
import { resolvePath } from "../asset-base.js";
import { afterSettle, untracked } from "../reactive.js";
import { refusedRef } from "../backend.js";
import { hostValuesFor, type BoundaryValues } from "../boundary.js";
import { View, putScrolls, scrollsOn, contentOf, templateNamed } from "./view.js";
import "./location.js";
import { whenShown, shown, RD } from "../engine/host.js";
import { descends } from "../engine/describe.js";
import { observe } from "../reactive.js";
import { bindLayout } from "../engine/layout.js";
import { bindDraw } from "../engine/drawing.js";
import { replaceNextEntry } from "../engine/page-location.js";
import { resolveReveal, scheduleReveal, rearmReveal, cancelReveal, revealTarget } from "../reveal.js";

// ── its host ─────────────────────────────────────────────────────────────────────────────────

/** What a host does for its program (each optional: a page without one opens addresses itself). */
export interface HostServices {
  navigate?(to: string): void;
  openWindow?(to: string): void;
  inspect?(slot: string): void;
  /** A message the program posts (`postToHost`). */
  post?(topic: string, payload: unknown): void;
}
interface Host { values: BoundaryValues; services: HostServices }
const HOSTS = new Map<Handle, Host>();
forgetIn(HOSTS);
const hostOf = (app: Handle): Host => {
  let x = HOSTS.get(app);
  if (x === undefined) HOSTS.set(app, (x = { values: hostValuesFor(null), services: {} }));
  return x;
};
/** The host's door: its services, and the values it provides (each later change through
 *  `provideHostValue`). */
export function provideHost(app: Handle, services: HostServices, values: Readonly<Record<string, unknown>> = {}): void {
  const x = hostOf(app);
  x.services = services;
  for (const [k, v] of Object.entries(values)) provideHostValue(app, k, v);
}
/** The host makes `v` available as `name` (undefined: withdrawn). */
export function provideHostValue(app: Handle, name: string, v: unknown): void {
  if (v === undefined) hostOf(app).values.clear(name); else hostOf(app).values.write(name, v);
}

// With no host to hand it to, a relative address leaves from the app's folder, as a `link`'s
// does (asset-base.ts), not from the page that happens to run it
const besideProgram = (h: Handle, to: string): string => resolvePath(to, objectOf(h));
function openURL(h: Handle, to: string): void {
  const nav = hostOf(h).services.navigate;
  if (nav !== undefined) { nav(to); return; }
  if (typeof window !== "undefined") window.location.assign(besideProgram(h, to));
}
function openWindow(h: Handle, to: string): void {
  const open = hostOf(h).services.openWindow;
  if (open !== undefined) { open(to); return; }
  if (typeof window !== "undefined") window.open(besideProgram(h, to), "_blank", "noopener");
}

// ── links ────────────────────────────────────────────────────────────────────────────────────

const destinationOf = (loc: string): string => { const at = loc.indexOf("@"); return at >= 0 ? loc.slice(0, at) : loc; };

/** Every view under `h`, depth first (for the rare walk a link makes: anchors, destinations). */
function* views(h: Handle): Generator<Handle> {
  yield h;
  for (const k of kids[h]) if (k >= 0) yield* views(k);
}
/** Could a view of this template, or one in it, have the anchor: written so, or worked out by a formula? */
function mayAnchor(t: Template, name: string): boolean {
  return t.values.anchor === name || t.consts.anchor === name || t.rules.some((r) => r.attr === "anchor")
    || t.children.some((c) => mayAnchor(c.t, name)) || t.members.some((c) => mayAnchor(c.t, name));
}
/** The destination an anchored view sits in: null, no such anchor; "", none around it. A page still
 *  waiting to be built (`buildWhenShown`) has no views to look among yet: one that may hold the anchor
 *  is built first, as a call of one of its methods builds it. */
function destinationOfAnchor(app: Handle, name: string): string | null {
  const found = destinationAmong(app, name);
  if (found !== null) return found;
  for (const v of views(app)) if (waitingToBuild(v) && mayAnchor(tmplOf[v]!, name) && buildWaiting(v)) return destinationOfAnchor(app, name);
  return null;
}
function destinationAmong(app: Handle, name: string): string | null {
  for (const v of views(app)) {
    if (value(v, "anchor") !== name) continue;
    for (let x = v; x >= 0; x = parentOf[x]) { const s = String(value(x, "shows") ?? ""); if (s !== "") return s; }
    return "";
  }
  return null;
}
/** The view an anchorless location lands on: the one that `shows` it, else the App. */
function destinationView(app: Handle): Handle {
  const dest = destinationOf(addressOf(app));
  if (dest !== "") for (const v of views(app)) if (value(v, "shows") === dest) return v;
  return app;
}

/** The App's Location member, and the address it holds. */
export function locationOf(app: Handle): Handle { return whereMember(app, "location"); }
export function addressOf(app: Handle): string { const l = locationOf(app); return l < 0 ? "" : String(value(l, "address") ?? ""); }

/** The App's `location` or `history`: the program's own member of that name where it declares one,
 *  else one the runtime makes the first time it is asked for — not among the program's children or
 *  members, and taken down with the App. */
function whereMember(h: Handle, name: "location" | "history"): Handle {
  const own = memberFilling(h, name);
  if (own >= 0 && alive(own)) return own;
  const ks = (KEPT[h] ??= []);
  let k = ks.find((x) => alive(x) && tmplOf[x]!.cls.name === (name === "location" ? "Location" : "History"));
  if (k === undefined) { k = untracked(() => build(templateNamed(name === "location" ? "Location" : "History", h), h, h)); ks.push(k); }
  return k;
}
const KEPT: (Handle[] | undefined)[] = [];
onForget((h) => { const ks = KEPT[h]; if (ks !== undefined) { KEPT[h] = undefined; for (const k of ks) discard(k, false); } });

function followLink(h: Handle, ref: string, replace = false): void {
  if (refusedRef(ref)) return;
  const t = tmplOf[h]!;
  const hook = t.methods.get("onFollowLink") ?? t.handlers.get("onFollowLink");
  if (hook !== undefined) {
    const out = callHandler(hook, h, [ref]);
    if (typeof out !== "string" || out === "" || refusedRef(out)) return;
    ref = out;
  }
  if (!ref.startsWith("#")) { openURL(h, ref); return; }
  let loc = ref.slice(1);
  // a bare name that is a view's anchor: the anchored view's destination, revealing it
  if (loc !== "" && !loc.includes("@") && !loc.includes("/")) {
    const dest = destinationOfAnchor(h, loc);
    if (dest !== null) loc = (dest === "" ? destinationOf(addressOf(h)) : dest) + "@" + loc;
  }
  // (the page's history replaces its entry rather than adding one: page-location.ts)
  if (replace) replaceNextEntry();
  const same = addressOf(h) === loc;
  const where = locationOf(h);
  if (where >= 0) write(where, "address", loc);
  // anchorless: the destination starts at its top — or `onArrive` is handed it, at the close of
  // this follow's settle; anchored: the reveal's intent re-arms on the change (reveal.ts), and a
  // re-follow of the same reference re-arms it here (no dead clicks)
  if (!loc.includes("@")) {
    const arrive = t.handlers.get("onArrive");
    if (arrive !== undefined) afterSettle(() => { if (alive(h)) callHandler(arrive, h, [objectOf(destinationView(h))]); });
    else (objectOf(h) as unknown as { scrollIntoView(a: string): void }).scrollIntoView("start");
  } else if (same) rearmReveal(objectOf(h) as never);
}

/** An App the program gives no size fills its host: its width and height follow the host's (at
 *  least its minimum), a default the program's own size replaces. */
function fillHost(h: Handle): void {
  const t = tmplOf[h]!;
  if (!t.written.has("width")) addClassRule(h, "width", () => Math.max(read(h, "hostWidth") as number, read(h, "minWidth") as number));
  if (!t.written.has("height")) addClassRule(h, "height", () => Math.max(read(h, "hostHeight") as number, read(h, "minHeight") as number));
}

/** The theme's background, on an App that sets no fill of its own: a default (fill's derive) is not
 *  written, so no put carries it to the screen; this follows it there, and again when it changes. */
function paintDefaultFill(h: Handle): void {
  if (tmplOf[h]!.written.has("fill")) return;
  addInternalRule(h, () => { const v = read(h, "fill"); if (shown(h)) RD.setFill(h, (v ?? null) as never); }, true, "App's default fill");
}
whenShown((h) => { if (parentOf[h] < 0 && tmplOf[h]?.cls.family === "view" && descends(tmplOf[h]!.cls, "App") && !tmplOf[h]!.written.has("fill")) RD.setFill(h, (read(h, "fill") ?? null) as never); });

// ── the page's scroll ───────────────────────────────────────────────────────────────────────
//
// An App's size is its host's; what it draws may be more. Along an axis it scrolls, the host's
// root is as large as what is drawn (setPageExtent): the page — or an island's box — scrolls
// through it. Its axes, from `scrolls`, and the extent, kept as the content changes.
const PAGE_EXTENT: ((() => void) | undefined)[] = [];
onForget((h) => { const u = PAGE_EXTENT[h]; if (u !== undefined) { PAGE_EXTENT[h] = undefined; u(); } });
// (a program shown with `@name` in its location — a cold deep link — reveals it once it is there)
whenShown((h) => { if (parentOf[h] < 0 && descends(tmplOf[h]!.cls, "App")) scheduleReveal(objectOf(h) as never); });
whenShown((h) => {
  if (parentOf[h] >= 0 || PAGE_EXTENT[h] !== undefined || !descends(tmplOf[h]!.cls, "App")) return;
  putScrolls(h);
  const put = ([w, hh]: number[]): void => RD.setPageExtent?.(h, w, hh);
  PAGE_EXTENT[h] = observe(() => [contentOf(h, "width"), contentOf(h, "height")], put, "App.pageExtent", true);
  put([contentOf(h, "width"), contentOf(h, "height")]);
});

export const App = defineClass("App", View, {
  attrs: {
    // ── the page it runs in ───────────────────────────────────────────────────────────────────
    hostWidth: { def: 0, kind: "number", readOnly: true },
    hostHeight: { def: 0, kind: "number", readOnly: true },
    pageVisible: { def: true, kind: "boolean", readOnly: true },
    // the person's preferred languages, most preferred first (the browser's, or the system's)
    systemLanguages: { def: Object.freeze(["en"]), kind: "value", readOnly: true },
    // whether the window has the person's attention: frontmost and focused
    windowActive: { def: true, kind: "boolean", readOnly: true },
    // (asked of the host as it changes: page-environment.ts wireFullScreen)
    fullScreen: { def: false, kind: "boolean", put: (h) => { (objectOf(h) as unknown as { $fullScreenHost?: ((on: boolean) => void) | null }).$fullScreenHost?.(value(h, "fullScreen") === true); } },
    // (the window's edited mark, where a host keeps one: the Mac's — closing it then asks)
    unsavedChanges: { def: false, kind: "boolean", put: (h) => { (objectOf(h) as unknown as { $unsavedHost?: ((on: boolean) => void) | null }).$unsavedHost?.(value(h, "unsavedChanges") === true); } },
    systemDark: { def: false, kind: "boolean", readOnly: true },
    accessibilitySettings: { def: Object.freeze({ reduceMotion: false, increaseContrast: false, reduceTransparency: false, textScale: 1 }), kind: "value", readOnly: true },
    // the page's language (an embedded program's: its own box's), for a screen reader's voice
    language: { def: "en", kind: "value", put: putLanguage },
    appName: { def: "", kind: "value" },
    // INTERIM host-fed live-demo channels (main's view.ts): the name→source map the host seeds
    // every editor from, and the last live recompile's report
    demoSources: { def: Object.freeze({}), kind: "value" },
    liveReport: { def: "", kind: "value" },

    // ── the pointer and the device ────────────────────────────────────────────────────────────
    pointerX: { def: 0, kind: "number", readOnly: true },
    pointerY: { def: 0, kind: "number", readOnly: true },
    pointerDown: { def: false, kind: "boolean", readOnly: true },
    pointerHovering: { def: false, kind: "boolean", readOnly: true },
    pointerOverText: { def: false, kind: "boolean", readOnly: true },
    touchFirst: { def: false, kind: "boolean", readOnly: true },
    hasTouch: { def: false, kind: "boolean", readOnly: true },
    hasMouse: { def: true, kind: "boolean", readOnly: true },
    lastPointerType: { def: "mouse", kind: "value", readOnly: true },

    // ── focus and tooltips, for the program to read ───────────────────────────────────────────
    focusedView: { def: null, kind: "value", readOnly: true, get: focusedViewOf },
    focusGeometry: { def: null, kind: "value", readOnly: true, get: focusGeometryOf },
    tooltipRequest: { def: null, kind: "value", readOnly: true, get: tooltipRequestOf },

    // ── the screen's edges ────────────────────────────────────────────────────────────────────
    edges: { def: "safe", kind: "value" },
    safeTop: { def: 0, kind: "number", readOnly: true },
    safeBottom: { def: 0, kind: "number", readOnly: true },
    safeLeft: { def: 0, kind: "number", readOnly: true },
    safeRight: { def: 0, kind: "number", readOnly: true },
    underlapBottom: { def: 0, kind: "number", readOnly: true },
    keyboardHeight: { def: 0, kind: "number", readOnly: true },

    // ── where the program is, and what it exposes ─────────────────────────────────────────────
    // where the user is (address, waypoint, how they got there) and where they have been: members
    // the runtime keeps (classes/location.ts), there from the build — the program's own
    // `location: Location [ address = "home" ]` where it declares one
    location: { def: null, kind: "value", readOnly: true, get: (h: Handle) => objectOf(whereMember(h, "location")) },
    history: { def: null, kind: "value", readOnly: true, get: (h: Handle) => objectOf(whereMember(h, "history")) },
    revealInset: { def: 0, kind: "number" },
    crawlSeeds: { def: Object.freeze([]), kind: "value" },

    // an App scrolls by default: the page is its scroller (pageScroll, below)
    scrolls: { def: "y", kind: "value", alsoSets: scrollsOn, put: putScrolls },
    // an App paints its theme's background unless it sets a fill; a program hosted in an island
    // paints nothing of its own, so the page around it shows through
    fill: { ...View.attrs.fill!, derive: (h) => ((objectOf(h) as { $hostIsland?: unknown }).$hostIsland != null ? null
        : ((read(h, "theme") as { colorBackground?: unknown } | null | undefined)?.colorBackground ?? null)) },
  },
  // its size is its host's, not its children's (View's auto-extent is replaced)
  ruleAttrs: ["width", "height"],
  rules: [fillHost, paintDefaultFill, bindLayout, bindDraw],
  replacesRules: true,
  methods: {
    hostProvided: ((h: Handle, name: string, ...fallback: unknown[]) => hostOf(h).values.read(name, fallback.length > 0, fallback[0])) as never,
    postToHost: ((h: Handle, topic: string, payload?: unknown) => {
      const post = hostOf(h).services.post;
      if (post === undefined) { console.warn(`[Declare] app.postToHost("${topic}"): no host is listening (an island, or a page that passed boot({ onPost })) — message dropped`); return; }
      post(topic, payload);
    }) as never,
    openURL: openURL as never,
    openWindow: openWindow as never,
    // (no host service: the request waits on the App for a host that polls it — the Mac host's
    // `$pendingInspect`, as main's)
    inspect: ((h: Handle, slot = "") => { const i = hostOf(h).services.inspect; if (i !== undefined) i(slot); else (objectOf(h) as unknown as { $pendingInspect: string | null }).$pendingInspect = slot; }) as never,
    destinationOf: ((_h: Handle, loc: string) => destinationOf(loc)) as never,
    followLink: followLink as never,
    // the default landing, and the reveal's seams for the host and the tools (reveal.ts)
    reveal: ((h: Handle, target: unknown) => revealTarget(objectOf(h) as never, target as never)) as never,
    $resolveReveal: ((h: Handle) => resolveReveal(objectOf(h) as never)) as never,
    $scheduleReveal: ((h: Handle) => scheduleReveal(objectOf(h) as never)) as never,
    $cancelReveal: ((h: Handle) => cancelReveal(objectOf(h) as never)) as never,
    // what this program exposes under `name` — one of its `exposes` names — else undefined: the page's
    // read of it (a tenant handle's `exposed`; tracked, so an observe follows), as main's App.$exposed
    // the host's write of a value it provides (a page's tenant handle `provide`, the native host's launch values)
    $provideHostValue: ((h: Handle, name: string, v: unknown) => provideHostValue(h, name, v)) as never,
    $exposed: ((h: Handle, name: string) => { const list = read(h, "exposes"); return Array.isArray(list) && list.includes(name) ? read(h, name) : undefined; }) as never,
  },
});

/** The program's language, where its host says it: the page's <html>, or an embedded box's own. */
function putLanguage(h: Handle): void {
  if (parentOf[h] >= 0 || !shown(h)) return;
  const lang = String(value(h, "language") ?? "");
  if (lang !== "") RD.setLanguage?.(h, lang);
  // its direction: its own, else its language's (View's `direction` derives it) — a left-to-right
  // one it does not set itself marks nothing, as a page left to itself reads left to right
  const d = cssDirection(value(h, "direction"));
  RD.setDirection?.(h, d === "ltr" && !tmplOf[h]!.written.has("direction") ? "inherit" : d);
}
whenShown((h) => { if (parentOf[h] < 0 && tmplOf[h]?.cls.family === "view" && descends(tmplOf[h]!.cls, "App")) putLanguage(h); });
