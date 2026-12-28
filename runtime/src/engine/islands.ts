// engine/islands — the islands a page's programs hold, filled: a DOMIsland's module mounted in its
// box, and an AppIsland's program — its tenant — run there, on this engine, beside the page's own.
//
// A TENANT is another program in the same store: its own root, its own lowering context
// (boot.ts PROGRAMS), its box its page. It is built with what its island provides, so its first
// values already see them, and linked before its first settle:
//
//   down    the island's provided values → the tenant's hostProvided (each change)
//   up      the tenant App's `exposes` attributes → the island's exposed(name)
//   across  island.post → the tenant's onHostMessage; the tenant's postToHost → the island's onPost
//   links   the tenant's openURL/openWindow → the island's onNavigate, else the page's
//   name    the tenant's appName → the island's childName
//   place   the island's `location` ↔ the tenant's
//   size    the box's size → the tenant's hostWidth/hostHeight
//
// The island discarded (its window closed) ends the program it holds. Programs are found by name
// through what the page provides (provideIslandPrograms): a production build ships them beside
// the page (declarec), a development page compiles them.

import { arriveAs } from "../location.js";
import { onIslandSlot } from "../backend.js";
import { mountSource } from "../island-source.js";
import { tmplOf, alive, onForget, rootOf, type Handle } from "./store.js";
import { rootToLocal } from "../interaction.js";
import { read, write, value } from "./values.js";
import { watchScrolling } from "../page-scroll.js";
import { userScrolled } from "../classes/view.js";
import { descends } from "./describe.js";
import { objectOf, handleOf, fireHandler, provideHostIsland, provideTenant } from "./objects.js";
import { RD } from "./host.js";
import { realize, discard } from "./build.js";
import { bootProgramNow, islandPermitted } from "./boot.js";
import { settle, observe, settleIfIdle, kernelReady } from "../reactive.js";
import { setAppBase, provideBuildingBase, assetBaseFor } from "../asset-base.js";
import { navigationOf } from "../navigation.js";
import { provideHost, provideHostValue, type HostServices } from "../classes/app.js";
import { boundOf, islandProvisions, postedUp, tenantBaseOf } from "../classes/island.js";
import { wireColorScheme, wireAccessibilitySettings, wireBoxInsets, wireInputFacts, wireLanguages, wireWindowActive, type EnvApp } from "../page-environment.js";
import type { Program } from "../parser.js";
import { onDepart } from "./page-location.js";
import { wirePointerIn } from "./pointer-in.js";
import { scrollPlaces, holdScrollPlaces, type Place } from "./scroll-places.js";

/** How a page finds an island's program by the name it gives (`program = "spring"`). `assetBase`
 *  is the tenant's folder only where the page must say it (a live-edit channel, which has no file
 *  of its own); null leaves it to the one rule, `tenantBaseOf`. */
export type IslandPrograms = (name: string, island: Handle) => Promise<{ program: Program; assetBase?: string | null } | null>;
let PROGRAMS: IslandPrograms | null = null;
export function provideIslandPrograms(fn: IslandPrograms | null): void { PROGRAMS = fn; }

/** The programs' finder, for island `h` to run `name`: null, and why said, where there is none or `h`'s program
 *  may not mount it. The same on a development page, which could compile it, as in a build, which has not. */
function finderFor(h: Handle, name: string): IslandPrograms | null {
  if (PROGRAMS === null) console.error(`[Declare] island '${name}': this page has no way to find an island's program`);
  else if (!islandPermitted(rootOf(h), name)) console.error(`[Declare] island '${name}' names a program this program does not declare — a build compiles the programs its islands name as literals; a computed name is declared at the top of the program: ship [ islands = ["${name}"] ]`);
  else return PROGRAMS;
  return null;
}

/** The page's own navigation, for a tenant whose island does not decide what its links mean. */
let PAGE_NAV: Required<Pick<HostServices, "navigate" | "openWindow">> = {
  navigate: (u) => { window.location.assign(u); },
  openWindow: (u) => { window.open(u, "_blank", "noopener"); },
};
/** A host with no page of its own (the GPU worker) says what leaving means there. */
export function providePageNavigation(nav: typeof PAGE_NAV): void { PAGE_NAV = nav; }

interface Mounted { name: string; root: Handle; undo: (() => void)[] }
const HELD = new WeakMap<HTMLElement, Mounted>();
const SOURCE = new WeakMap<HTMLElement, { url: string; stop: () => void }>();
/** Each island's box, so its discard ends what it holds. */
const BOX_OF = new Map<Handle, HTMLElement>();
onForget((h) => { const box = BOX_OF.get(h); if (box !== undefined) { BOX_OF.delete(h); unmount(box); } });

/** What follows a change an island makes (its tenant mounted, a message crossed): a settle — and, for a
 *  host that sends its renderer's work on itself (the GPU worker), that too (provideIslandSettle). */
let after: () => void = settleIfIdle;
export function provideIslandSettle(f: () => void): void { after = f; }

onIslandSlot((ev) => {
  const el = ev.el as HTMLElement | null;
  const h = handleOf(ev.view);
  if (h < 0 || !alive(h)) return;
  const t = tmplOf[h]!;
  // a DOMIsland's module, mounted once per address
  if (descends(t.cls, "DOMIsland")) {
    if (el === null) return;
    const url = ev.slot !== "" ? (objectOf(h) as unknown as { $sourceUrl(): string }).$sourceUrl() : "";
    const had = SOURCE.get(el);
    if (had !== undefined && had.url === url) return;
    had?.stop(); SOURCE.delete(el);
    if (url === "") return;
    SOURCE.set(el, { url, stop: mountSource(el, new URL(url, el.ownerDocument.baseURI).href, (el as HTMLElement & { __declareIsland?: unknown }).__declareIsland) });
    return;
  }
  if (!descends(t.cls, "AppIsland")) return;
  const slot = ev.slot;
  // (a renderer with no element for it — the canvas — composes the tenant into the island's surface)
  if (el === null) { composeIsland(h, slot); return; }
  if (!slot.startsWith("run:")) { if (slot === "") unmount(el); return; }
  const name = slot.slice(4);
  if (HELD.get(el)?.name === name) return;
  unmount(el);
  BOX_OF.set(h, el);
  void mount(h, el, name);
});

/** COMPOSED: a tenant on a renderer that gives the island no element (the canvas) — built as its own
 *  program, its root's surface put in the island's, so the paint and hit walks reach it like anything
 *  else (main's mountEmbeddedApp). Sized by the island, its pointer the host's in the island's frame. */
const COMPOSED = new Map<Handle, Mounted>();
onForget((h) => endComposed(h));
function endComposed(h: Handle): void {
  const m = COMPOSED.get(h);
  if (m === undefined) return;
  COMPOSED.delete(h);
  for (const fn of m.undo.splice(0)) { try { fn(); } catch { /* already gone */ } }
  if (m.root >= 0 && alive(m.root)) discard(m.root);
}
export function composeIsland(h: Handle, slot: string): void {
  if (!slot.startsWith("run:")) { endComposed(h); return; }
  const name = slot.slice(4);
  if (COMPOSED.get(h)?.name === name) return;
  endComposed(h);
  const m: Mounted = { name, root: -1, undo: [] };
  COMPOSED.set(h, m);
  const find = finderFor(h, name);
  if (find === null) return;
  void find(name, h).then(async (found) => {
    if (found === null || COMPOSED.get(h) !== m || !alive(h)) return;
    const size = { width: Number(read(h, "width")) || 0, height: Number(read(h, "height")) || 0 };
    const base = found.assetBase ?? tenantBaseOf(h, name);
    const root = await buildTenant(found.program, size, base, (r) => provideHost(r, servicesOf(h, () => base), islandProvisions(h)));
    if (COMPOSED.get(h) !== m || !alive(h)) { discard(root); return; }
    m.root = root;
    link(h, root, m.undo);
    realize(root, null);
    RD.insert(h, root, null);
    // the island's size is its tenant's host size
    m.undo.push(observe(() => [read(h, "width"), read(h, "height")], ([w, hh]) => { write(root, "hostWidth", Number(w) || 0); write(root, "hostHeight", Number(hh) || 0); }, "compose:size"));
    m.undo.push(feedPointer(h, root));
    after();
  }).catch((e: unknown) => console.error(`[Declare] island '${name}' failed to render`, e));
}

/** The host's pointer, in island `h`'s frame, as its tenant `root`'s: with no element, nothing else
 *  hands it over (main's feedPointer). Returns the stop. */
export function feedPointer(h: Handle, root: Handle): () => void {
  const host = objectOf(rootOf(h)) as unknown as Record<string, unknown>, app = objectOf(root) as unknown as Record<string, unknown>;
  return observe(() => [read(rootOf(h), "pointerX"), read(rootOf(h), "pointerY"), read(rootOf(h), "pointerDown"), read(rootOf(h), "pointerHovering")], () => {
    if (!alive(h) || !alive(root)) return;
    const [x, y] = rootToLocal(objectOf(h) as never, Number(host.pointerX) || 0, Number(host.pointerY) || 0);
    app.pointerX = x; app.pointerY = y; app.pointerDown = host.pointerDown === true; app.pointerHovering = host.pointerHovering === true;
  }, "island:pointer");
}

/** A tenant built: a program written as if it ran alone, so every relative path it writes — a
 *  picture, a face, its data — resolves in its own folder `base`, whichever program hosts it. The
 *  folder is stated for its root, and for the build itself (a source that fetches as it is made). */
async function buildTenant(program: Program, size: { width: number; height: number }, base: string | null, prepare: (root: Handle) => void): Promise<Handle> {
  await kernelReady();
  const was = provideBuildingBase(base);
  try {
    return bootProgramNow(program, size, (r) => {
      prepare(r);
      setAppBase(objectOf(r), base);
    });
  } finally { provideBuildingBase(was); }
}

/** Run program `name` in island `h`'s box. */
async function mount(h: Handle, box: HTMLElement, name: string): Promise<void> {
  const find = finderFor(h, name);
  if (find === null) return;
  const found = await find(name, h).catch((e: unknown) => { console.error(`[Declare] island '${name}' failed to load`, e); return null; });
  if (found === null || !alive(h) || BOX_OF.get(h) !== box || HELD.has(box)) return;
  await mountFound(h, box, name, found);
}

/** Put `program` in the island whose box is `box`, in place of what it holds — a live edit's
 *  recompile (browser/live-edit.js renderChild). False: the box is no island's. */
export async function remountIsland(box: HTMLElement, program: Program, name: string, assetBase: string | null = null): Promise<boolean> {
  let h = -1;
  for (const [k, b] of BOX_OF) if (b === box) { h = k; break; }
  if (h < 0 || !alive(h)) return false;
  unmount(box);
  BOX_OF.set(h, box);
  await mountFound(h, box, name, { program, assetBase });
  return true;
}

/** What a page does as an island takes a program (live editing watches its edits). */
let ON_MOUNT: ((app: object, box: HTMLElement, undo: (() => void)[]) => void) | null = null;
export function onTenantMounted(f: typeof ON_MOUNT): void { ON_MOUNT = f; }

async function mountFound(h: Handle, box: HTMLElement, name: string, found: { program: Program; assetBase?: string | null }): Promise<void> {
  const m: Mounted = { name, root: -1, undo: [] };
  HELD.set(box, m);
  box.textContent = "";
  // the island is a viewport: a tenant that will not fit pans inside its box
  box.style.overflow = "auto";
  const base = found.assetBase ?? tenantBaseOf(h, name);
  const services = servicesOf(h, () => base);
  try {
    const root = await buildTenant(found.program, { width: box.clientWidth, height: box.clientHeight }, base, (r) => provideHost(r, services, islandProvisions(h)));
    // (the island closed, or was given another program, while this one was being made)
    if (HELD.get(box) !== m || !alive(h)) { discard(root); return; }
    m.root = root;
    link(h, root, m.undo, box);
    const app = objectOf(root) as unknown as EnvApp;
    // the box is the program's window: what it pans is the program's own scroll, as a page's
    // window is a top-level program's (page.ts wirePageScroll)
    wireBoxScroll(root, box, m.undo);
    m.undo.push(wireColorScheme(app), wireAccessibilitySettings(app));
    // (the person, and whether they are in this window: its page's, as its colors are)
    m.undo.push(wireLanguages(app), wireWindowActive(app));
    // what the device points with (touchFirst, hasTouch, hasMouse): the page's, as a top-level program reads it
    m.undo.push(wireInputFacts(app));
    // the window's safe areas and keyboard, as they reach the box (a tenant under the status bar
    // keeps its content below it; a field low in a tenant comes out from behind the keyboard)
    m.undo.push(wireBoxInsets(app, box));
    realize(root, box);
    // (where the pointer is, in the box's own units: the tenant's pointerX/Y, through the box's scale)
    m.undo.push(wirePointerIn(objectOf(root) as unknown as Record<string, unknown>, box));
    // (its box keeps the key the page's tools know an AppIsland by: `run:` and its program — embedKey)
    RD.setTenant?.(h, "run:" + name, objectOf(root));
    ON_MOUNT?.(objectOf(root), box, m.undo);
    // the box's size is its page's
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        if (!alive(root)) return;
        write(root, "hostWidth", box.clientWidth); write(root, "hostHeight", box.clientHeight);
        after();
      });
      ro.observe(box);
      m.undo.push(() => ro.disconnect());
    }
    settle();
  } catch (e) {
    console.error(`[Declare] island '${name}' failed to render`, e);
  }
}

/** What island `h` does for the program it holds: its messages up, its links. A link the tenant
 *  opens is relative to the tenant's program (App.openURL), so it is made whole against the
 *  tenant's folder (`base`) before the island or the page sees it. */
function servicesOf(h: Handle, base: () => string | null): HostServices {
  const whole = (u: string): string => { const b = base(); if (b === null) return u; try { return new URL(u, b).href; } catch { return u; } };
  return {
    post: (topic, payload) => { postedUp(h, topic, payload); after(); },
    navigate: (u) => { const to = whole(u); return route(h, to, false) || PAGE_NAV.navigate(to); },
    openWindow: (u) => { const to = whole(u); return route(h, to, true) || PAGE_NAV.openWindow(to); },
  };
}

/** Link island `island` to a program `tenant` already built (main's linkIslandTenant, a host's own
 *  wiring: the canvas's island service, a test): the island's services and values given to it, and
 *  the two kept in step. Returns the unlink. */
export function linkIslandTenant(island: object, tenant: object): () => void {
  const h = handleOf(island), root = handleOf(tenant);
  if (h < 0 || root < 0) throw new Error("linkIslandTenant: an island and a program of this runtime's");
  provideHost(root, servicesOf(h, () => assetBaseFor(tenant)), islandProvisions(h));
  const undo: (() => void)[] = [];
  link(h, root, undo);
  return () => { for (const fn of undo.splice(0)) { try { fn(); } catch { /* already gone */ } } };
}

/** What island `island` provides (main's islandProvisions, by object). */
export function islandProvisionsOf(island: object): Record<string, unknown> { return islandProvisions(handleOf(island)); }

/** The island each hosted program's root is in, and the root each island holds. */
const HOSTED_IN: Handle[] = [];
const HOLDS: Handle[] = [];
provideHostIsland((r) => HOSTED_IN[r] ?? -1);
provideTenant((i) => { const r = HOLDS[i] ?? -1; return r >= 0 && alive(r) && HOSTED_IN[r] === i ? r : -1; });
// (a handle the store hands out again is no hosted root, nor an island holding one: the entries go
// with them, linked or not)
onForget((h) => { if (HOSTED_IN[h] !== undefined) HOSTED_IN[h] = -1; if (HOLDS[h] !== undefined) HOLDS[h] = -1; });

/** The island and its tenant, kept in step (each an observation of one side, written to the other). */
export function link(h: Handle, root: Handle, undo: (() => void)[], box: HTMLElement | null = null): void {
  HOSTED_IN[root] = h; HOLDS[h] = root;
  undo.push(() => { if (HOSTED_IN[root] === h) HOSTED_IN[root] = -1; if (HOLDS[h] === root) HOLDS[h] = -1; });
  const b = boundOf(h);
  // (messages down: the tenant's onHostMessage)
  b.toTenant = (topic, payload) => {
    fireHandler(root, "onHostMessage", [{ topic, payload }]);
    after();
  };
  undo.push(() => { b.toTenant = null; });
  // down: what the island provides
  undo.push(syncNamed(() => islandProvisions(h), (n, v) => provideHostValue(root, n, v), (n) => provideHostValue(root, n, undefined), "link:provides"));
  // up: what the tenant exposes
  undo.push(syncNamed(() => {
    const out: Record<string, unknown> = {};
    const list = read(root, "exposes");
    if (Array.isArray(list)) for (const n of list) { if (typeof n !== "string") continue; const v = read(root, n); if (v !== undefined) out[n] = v; }
    return out;
  }, (n, v) => b.exposed.write(n, v), (n) => b.exposed.clear(n), "link:exposes"));
  // its name, mirrored
  undo.push(observe(() => read(root, "appName"), (n) => { const s = typeof n === "string" ? n : ""; if (read(h, "childName") !== s) write(h, "childName", s); }, "link:childName"));
  // where it is: the island's address and the tenant's, each following the other (the host's
  // value seeds the tenant as an address it was opened at)
  const where = handleOf(read(root, "location"));
  const addr = (): unknown => where < 0 ? "" : read(where, "address");
  const at = String(read(h, "address") ?? "");
  if (at !== "" && addr() !== at && where >= 0) arriveAs("address", () => write(where, "address", at));
  undo.push(observe(addr, (v) => { if (read(h, "address") !== v) write(h, "address", v); }, "link:address-up"));
  undo.push(observe(() => read(h, "address"), (v) => {
    if (addr() === v) return;
    const follow = (objectOf(root) as unknown as { followLink?: (r: string) => void }).followLink;
    if (typeof follow === "function") follow.call(objectOf(root), "#" + String(v)); else if (where >= 0) write(where, "address", v);
  }, "link:address-down"));
  // WHERE IN IT the tenant was (main's linkIslandTenant): its panes' scroll by path and its box's
  // own, published as `departedPlace` the moment it leaves a location, and landed when the host
  // sets `place`. Opaque to the host, which keeps it with its own record and hands it back.
  const cls = tmplOf[h]!.cls;
  if (cls.attrs.departedPlace !== undefined && cls.attrs.place !== undefined) {
    undo.push(onDepart(root, () => { write(h, "departedPlace", JSON.stringify({ ...(box !== null ? { s: box.scrollTop } : {}), v: scrollPlaces(root) })); }));
    undo.push(observe(() => read(h, "place"), (v) => {
      if (v === "" || v == null) return;
      try { holdScrollPlaces(root, JSON.parse(String(v)) as Place, box !== null ? (y) => { box.scrollTop = y; return box.scrollTop; } : null); } catch { /* not a place */ }
      write(h, "place", "");
    }, "link:place"));
  }
}

/** What a link is resolved against where there is no page (a worker: its program's folder). */
let NAV_BASE: string | null = null;
export function setNavigationBase(base: string): void { NAV_BASE = base; }

/** A tenant's link, offered to its island first: an island that declares onNavigate decides what a
 *  link inside it means (a desktop opens a window). True: it did. */
export function route(h: Handle, u: string, newWindow: boolean): boolean {
  // (the address made absolute as the page's own navigation makes it: engine/page.ts — off the page, a
  // worker's, against its program's folder: setNavigationBase)
  // (a worker's stand-in document has no base of its own)
  const base = (typeof document !== "undefined" ? document.baseURI : undefined) || NAV_BASE;
  const to = base ? (() => { try { return new URL(u, base).href; } catch { return u; } })() : u;
  if (!fireHandler(h, "onNavigate", [navigationOf(to, newWindow)])) return false;
  after();
  return true;
}

/** End what `box` holds: the link, then the program. */
function unmount(box: HTMLElement): void {
  const m = HELD.get(box);
  if (m === undefined) return;
  HELD.delete(box);
  for (const fn of m.undo.splice(0)) { try { fn(); } catch { /* already gone */ } }
  if (m.root >= 0 && alive(m.root)) discard(m.root);
  box.textContent = "";
}

/** A named set kept in step: `put` each name whose value changed, `drop` each gone. */
function syncNamed(get: () => Record<string, unknown>, put: (n: string, v: unknown) => void, drop: (n: string) => void, label: string): () => void {
  let last: Record<string, unknown> = {};
  const apply = (next: Record<string, unknown>): void => {
    for (const n of Object.keys(next)) if (!(n in last) || !Object.is(last[n], next[n])) put(n, next[n]);
    for (const n of Object.keys(last)) if (!(n in next)) drop(n);
    last = next;
  };
  apply(get());
  return observe(() => { const r = get(); return Object.keys(r).sort().flatMap((k) => [k, r[k]]); }, () => apply(get()), label);
}

/** The folder of the program island `island` names (the tenant folder rule, classes/island.ts), for
 *  a host that finds or fetches that program: by the island's object. */
export function tenantBase(island: object, name?: string): string | null {
  const h = handleOf(island);
  return h < 0 ? null : name === undefined ? tenantBaseOf(h) : tenantBaseOf(h, name);
}
export { tenantBaseOf };

/** An island's box pans the program it holds (mountFound): its offset is the program's `scrollY`
 *  and `scrollX`, and its scroll, start to finish, the program's `userScrolling`. */
function wireBoxScroll(root: Handle, box: HTMLElement, undo: (() => void)[]): void {
  const mirror = (): void => {
    if (!alive(root)) return;
    const none = value(root, "scrolls") === "none";
    const y = none ? 0 : box.scrollTop, x = none ? 0 : box.scrollLeft;
    if (value(root, "scrollY") !== y) write(root, "scrollY", y);
    if (value(root, "scrollX") !== x) write(root, "scrollX", x);
  };
  mirror();
  const watch = watchScrolling(box, (a) => { if (alive(root)) userScrolled(root, a); });
  box.addEventListener("scroll", mirror, { passive: true });
  undo.push(() => { box.removeEventListener("scroll", mirror); watch.stop(); });
}
