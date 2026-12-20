// PATH → ADDRESS — the one place a path a program writes becomes the address a
// host loads: a picture's or clip's `source`, a DataSource's `url`, a FontFace's
// `source`, an island's `source`, a `link`, an address `openURL` is given.
//
// A leaf module ON PURPOSE. The render glue needs this rule to resolve a face's
// source, and keeping it out of image.ts is what keeps the Image class out of a
// bundle that renders no bitmaps (the registry-exclusion rule, slim.test.mjs).
// It imports nothing.
//
//  THE RULE. A relative path is relative to the APP FOLDER: the folder of the
//  file that declares the App. `Image [ source = "shots/cal.webp" ]` and
//  `DataSource [ url = "stats.json" ]` name files in the same place, wherever in
//  the app's source they are written. An <img src> or a fetch resolves against
//  the DOCUMENT, which is the app folder only when a program is browsed at its
//  own path, so each host states the folder and every load resolves through it.
//
//  Each app has its own folder. A program in an AppIsland is written as if it
//  ran alone: its paths, data included, resolve in its own folder, whichever
//  program hosts it (engine/islands.ts states it as the tenant is built).
//
//  A file beside a SOURCE FILE — a shared component's picture, a library
//  class's icon — is named with `ResourcePath(path, true)` (below), which the
//  compiler completes with the folder of the file the call is written in. In a
//  LIBRARY file that folder is written `declare-library:` and the path within
//  the class library. Where the
//  library is differs by host (the dev server serves it, the Mac app contains
//  it, a package carries the parts it uses), so each host states that too.
//
//  A full address, a protocol-relative or root-relative one and a `data:` URL
//  are used as written. With no folder stated a path is returned as written,
//  which is what a program browsed at its own path already had.

/** The PAGE's base — the one program a plain host boots. */
let assetBase: string | null = null;

/** Set the base that relative paths resolve against; returns the previous
 *  one, so a scoped caller can restore it — the provideTransport contract. */
export function provideAssetBase(base: string | null): string | null {
  const prev = assetBase;
  assetBase = base;
  return prev;
}

/** PER-APP folders, keyed by tree root. One page can run apps from different
 *  folders at once: a program in an island has its own, and its relative paths
 *  mean its folder, not its host's. The page base above stays the default; a
 *  root registered here overrides it for that app alone. Keyed, not scoped
 *  around the render, because `source` is live: a bitmap re-pointed an hour
 *  after mount must resolve the way the one mounted with it did. */
const APP_BASES = new WeakMap<object, string | null>();

/** State ONE app's folder. Its host calls it as the app is built — a program
 *  never states its own folder, as it never states its own transport. `null`:
 *  the app has none of its own and takes the page's — still stated, so the app
 *  is known and is never taken for one whose build is under way (below). */
export function setAppBase(root: object, base: string | null): void {
  APP_BASES.set(root, base);
}
/** (the name this had while only pictures, clips and faces resolved through it) */
export const setAppAssetBase = setAppBase;

/** The folder of the program being BUILT: its root is not registered until its
 *  build has begun, and a path resolved for a node the build has not yet tied
 *  to that root (a DataSource that fetches as it is made) resolves here. */
let buildingBase: string | null = null;
export function provideBuildingBase(base: string | null): string | null {
  const prev = buildingBase;
  buildingBase = base;
  return prev;
}

/** The folder in force for `root` — its own if it has one, else the page's. The
 *  folder of the build under way answers only for a root no host has stated: a
 *  known app's path resolved while another app is being built (a host's rule run
 *  by the settle of its tenant's build) is still that app's own. */
export function assetBaseFor(root?: object | null): string | null {
  if (root != null && APP_BASES.has(root)) return APP_BASES.get(root) ?? assetBase;
  return buildingBase ?? assetBase;
}

/** What a library path starts with: the rest is a path within the class library. */
export const LIBRARY_PATH = "declare-library:";

/** Where this host has the class library (a folder's address, ending in `/`). */
let libraryBase: string | null = null;
export function provideLibraryBase(base: string | null): string | null {
  const prev = libraryBase;
  libraryBase = base;
  return prev;
}
export function libraryBaseNow(): string | null { return libraryBase; }

const WHOLE = /^[a-z][a-z0-9+.-]*:/i;

/** A path as an address, against a stated folder — the rule above, before the
 *  URL map. Callers that hold a folder and no app (a rich text's links while it
 *  renders) use this; everything else asks `resolvePath`. */
export function rebaseAsset(source: string, base: string | null): string {
  if (source === "") return source;
  if (source.startsWith(LIBRARY_PATH)) {
    const rest = source.slice(LIBRARY_PATH.length);
    if (libraryBase === null) return rest;
    try { return new URL(rest, libraryBase).href; } catch { return rest; }
  }
  if (base === null) return source;
  if (WHOLE.test(source) || source.startsWith("//") || source.startsWith("/")) return source;
  try { return new URL(source, base).href; } catch { return source; }
}

/** `ResourcePath(path, relativeToFile)` — what a program calls to name a file
 *  beside the source file the call is written in. A path is a string, and a
 *  plain one means the app's folder; nothing about how a string starts says
 *  otherwise. With `relativeToFile` true the path is relative to the folder of
 *  the source file the call is in, and the answer is the ordinary path that
 *  names the same file from the app's folder (or a library path). Only the
 *  compiler knows which file a call is in, so it hands the folder over as a
 *  third argument the program never writes (compiler/src/paths.ts). A full
 *  address, a root-relative or protocol-relative one, a `data:` URL and "" are
 *  returned as written.
 *
 *  A call the compiler did not complete has no file to be relative to: one
 *  reached by another name (`const f = ResourcePath`), or one made from a
 *  script file (`script [ "x.js" ]`: another project's code, which the compiler
 *  does not read for this). That is an error naming the fix, not a guess. */
export function ResourcePath(path: string, relativeToFile: boolean = false, folder?: string): string {
  const p = String(path ?? "");
  if (relativeToFile !== true || p === "" || WHOLE.test(p) || p.startsWith("/")) return p;
  if (folder === undefined) {
    throw new Error(`ResourcePath(${JSON.stringify(p)}, true) has no source file to be relative to — ResourcePath(path, true) works where it is written in a .declare file (an attribute's value, a method, a script { } block), by its own name. Script from a file (script [ "x.js" ]) is handed the path instead: call ResourcePath in the .declare code that uses it, and pass what it returns`);
  }
  return folder + p;
}

/** THE ONE FUNCTION: a path the app `root` belongs to wrote, as the address
 *  this host loads it from. */
export function resolvePath(path: string, root?: object | null): string {
  return mapUrl(rebaseAsset(path, assetBaseFor(root)));
}
/** (the name this had while only pictures, clips and faces resolved through it) */
export const resolveAsset = resolvePath;

/** The same, against a folder in hand. */
export function resolveAgainst(path: string, base: string | null): string {
  return mapUrl(rebaseAsset(path, base));
}

/** A path as the app in `toBase`'s folder must write it, given as the app in
 *  `fromBase`'s folder writes it (`AppIsland.islandPath`): the relative path
 *  from the one folder to the file, or the file's full address when no folder
 *  holds both (another site; on the Mac, a program inside the application
 *  showing a file in the user's folder). */
export function pathBetween(path: string, fromBase: string | null, toBase: string | null): string {
  if (path === "") return "";
  const whole = rebaseAsset(path, fromBase);
  if (fromBase === null || toBase === null) return whole;
  let a: URL, b: URL;
  try { a = new URL(whole, toBase); b = new URL(".", toBase); } catch { return whole; }
  // (a path that was a full address stays one only when nothing connects it to the folder)
  if (a.protocol !== b.protocol || a.host !== b.host) return a.href;
  const to = a.pathname.split("/"), from = b.pathname.split("/");
  from.pop();                                   // the folder's trailing ""
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
  // (index 0 is the "" before the leading slash: `same < 2` is no folder in common. A site's root
  // is a folder the two share; a file system's root connects nothing — the application and the
  // user's folder — so there the file's whole address is the answer)
  if (a.protocol === "file:" && same < 2 && from.length > 1) return a.href;
  const rel = [...from.slice(same).map(() => ".."), ...to.slice(same)].join("/");
  return rel + a.search + a.hash;
}

// THE URL MAP — the last word on where a resolved URL is actually served
// from. Identity by default. A self-contained package (tools/declarec.mjs)
// carries the files its program declares in `ship [ files = […] ]` inside
// its own folder, under `files/`, while the program keeps naming them as it
// always did — `../../docs/model.json` from an app two levels down. The
// package's entry installs a map from each declared URL to its packaged copy,
// and every load — a DataSource's url, an Image's source, a face's src —
// passes its resolved URL through here last. The map answers a URL with its
// query when it holds that entry (a shipped source's `?segments`), else without.
let urlMap: ((url: string) => string) | null = null;

/** Install the map (returns the previous one, the provideTransport contract). */
export function provideUrlMap(fn: ((url: string) => string) | null): ((url: string) => string) | null {
  const prev = urlMap;
  urlMap = fn;
  return prev;
}

/** A resolved URL, mapped. */
export function mapUrl(url: string): string {
  return urlMap === null ? url : urlMap(url);
}
