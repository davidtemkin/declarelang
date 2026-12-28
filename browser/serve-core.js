// browser/serve-core.js — the host-agnostic serving core.
//
// A `.declare` navigation is answered the same way by BOTH hosts — the dev server
// (server/index.mjs) and the static-host service worker (service-worker.js): read
// the request TYPE from the query, and for a RUN produce a thin shell that boots
// the ONE platform bundle (boot-uniform) with `main` = the program's own URL.
// boot-uniform then owns the two boot requests — load a build, else resolve the
// source (closure-checked) — IN THE BROWSER, for
// both hosts — so the run shell is the last thing the two needed to agree on.
//
// Extracting the classifier + the run wrapper HERE makes the two hosts thin
// ADAPTERS over one core: they can no longer generate divergent run pages, which is
// the drift the dual-mode design set out to make structurally impossible. The
// source/crawler views stay host-specific ON PURPOSE — the server has a compiler and
// answers them in Node; the compiler-free SW defers to boot-source.js / boot-extract.js
// in-browser — but they produce the SAME artifact (docs/system-design/capabilities.md), so the
// invariant there is an output oracle, not one implementation.
//
// Pure + host-agnostic: it imports only reqtypes.js (itself dependency-free — a
// type-only import of FlagParams, erased at compile), templates strings, and touches
// no window / document / fs. So the Node server imports it directly, and the service
// worker imports it as a MODULE worker — one source of truth, tested by
// test/serve-parity.test.mjs.

import { requestType, REQ, viewerTab } from "../compiler/dist/reqtypes.js";
export { requestType, REQ, viewerTab };

/** HTML-escape text and attribute values (the SW's escaping, adopted verbatim). */
export function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

/** The program's display name from its URL path — the run page's title. */
/** The DIRECTORY-PROGRAM rule (docs/system-design/requests.md): a URL naming a
 *  directory is a program URL for that directory's NAME-MATCHED program —
 *  `…/name/` (or `…/name`) means `…/name/name.declare`, with every request type
 *  and modifier composing exactly as on the explicit URL. This derives the
 *  candidate only; the caller probes existence, so the rule can never shadow a
 *  real asset. A dotted final segment is file-like and never a program directory. */
export function directoryProgram(pathname) {
  const trimmed = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  if (name === "" || name.includes(".")) return null;
  return trimmed + "/" + name + ".declare";
}

/** Is this an ENTRY PAGE — `/`, or any `…/index.html`? The one address in the
 *  system that is about the HOST rather than about a program, which is why the
 *  host-wide `?clear` verb is honored only here (browser/boot-uniform.js). A
 *  program URL names one program and cannot honestly mean "and everything else". */
export function isEntryPage(pathname) {
  return /^\/(index\.html)?$|\/index\.html$/.test(pathname);
}

/** The LAUNCH TARGET a bare-path query names, as a URL — else null.
 *
 *  The grammar: the whole search string is the target when it reads as a relative
 *  path, i.e. it contains "/" with no "=" before it — `?apps/calendar`,
 *  `?apps/docs/docs.declare?render=canvas`. An ordinary flag query (`?crawler=true`,
 *  `?render=canvas`) can never match, which is what lets one page carry both.
 *
 *  `href` is the entry page's own full location. Same-origin and confined to that
 *  page's directory: absolute URLs, protocol-relative hosts and `..` escapes are all
 *  refused (URL normalizes the escapes first, so the prefix test sees through them).
 *  A fragment on the entry page carries through to the target when the target has
 *  none of its own.
 *
 *  Pure and here rather than in boot so it is testable without a browser — the same
 *  reason requestType and directoryProgram live in this module. */
export function launchTarget(href) {
  let loc;
  try { loc = new URL(href); } catch { return null; }
  const raw = loc.search.slice(1);
  if (raw === "") return null;
  const slash = raw.indexOf("/"), eq = raw.indexOf("=");
  if (slash < 0 || (eq >= 0 && eq < slash)) return null;
  let url;
  try { url = new URL(decodeURIComponent(raw), loc.href); } catch { return null; }
  const base = new URL("./", loc.href);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return null;
  if (url.hash === "" && loc.hash !== "") url.hash = loc.hash;
  return url;
}

export function programName(urlPath) {
  return urlPath.replace(/.*\//, "").replace(/\.declare$/, "");
}

/**
 * The RUN wrapper — the shell both hosts serve for a `.declare` navigation. It boots
 * the platform bundle with `main = location.pathname` (the page IS served at the
 * .declare URL, so this resolves to the program on both hosts), letting boot-uniform
 * take the same boot path (load a build, else resolve the source). The only host-specific inputs are
 * PARAMETERS, never branches inside the template:
 *
 * @param cfg {{
 *   name: string,             // page title
 *   bootUrl: string,          // the declare-boot.js module URL (the SW busts it with ?v=BUILD_ID;
 *                             //   the dev server uses the root-relative path it rebuilds on demand)
 *   staticBlock?: string,     // baked #declare-static for a crawler (the server's ?crawler=true flag);
 *                             //   the SW never bakes at request time (crawlers don't install workers)
 *   iconBase?: string|null,   // if set, emit favicon links resolved against it (…/ ending in a slash)
 *   pageColor?: string|null,  // the App's literal fill as "#rrggbb", painted before the program runs
 *                             //   (pageBackground); null paints the browser's own page color
 * }}
 */
export function runWrapper({ name, bootUrl, staticBlock = "", iconBase = null, main = null, title = "", language = "", preloads = [], pageColor = null, cover = false }) {
  const script = `<script type="module">
  import boot from ${JSON.stringify(bootUrl)};
  const q = new URLSearchParams(location.search);
  boot({ main: ${JSON.stringify(main)} ?? location.pathname, backend: { dom: "DomBackend", canvas: "CanvasBackend", gpu: "GpuBackend" }[q.get("render")] });
</script>`;
  return shell({ name, staticBlock, iconBase, title, language, script, preloads, pageColor, cover });
}

/**
 * The COLD-STUB page — a committed `index.html` for a program DIRECTORY, serving the
 * one request neither host machinery can answer: a first-ever navigation to
 * `…/name/` on a dumb static host, before the service worker exists (the dev server
 * answers directory URLs itself, and shadows this file entirely — server/create.mjs's
 * directory-program rule runs before any static serving; once the SW is installed it
 * intercepts the same URL and this file is never fetched again). Generated by
 * tools/internal/bake-app-stubs.mjs; never written by hand.
 *
 * Differences from runWrapper, both required by the cold context:
 *  - `main` is computed AT RUNTIME with the shared directoryProgram rule, because the
 *    baked file cannot know its deploy prefix and must survive both the slash and
 *    no-slash directory forms.
 *  - a request MODIFIER (?viewer, ?extract, …) cannot be answered without the SW, so
 *    the stub boots the RUN view and reloads once the worker is ready — the reloaded
 *    navigation is SW-served in the requested mode, and the stub is out of the loop.
 *
 * @param cfg {{ name: string, bootUrl: string, serveCoreUrl: string, iconBase?: string|null,
 *              preloads?: string[],      // what boot will fetch before it can render (preloadLinks)
 *              pageColor?: string|null,  // as runWrapper's
 *              card?: object|null }}     // the link card (cardTags), when the producer knows the page's address
 */
export function stubPage({ name, bootUrl, serveCoreUrl, iconBase = null, preloads = [], pageColor = null, card = null, cover = false }) {
  const script = `<script type="module">
  import boot from ${JSON.stringify(bootUrl)};
  import { requestType, REQ, directoryProgram } from ${JSON.stringify(serveCoreUrl)};
  const q = new URLSearchParams(location.search);
  if (requestType(q) !== REQ.RUN && "serviceWorker" in navigator)
    navigator.serviceWorker.ready.then(() => location.reload());
  boot({ main: directoryProgram(location.pathname) ?? location.pathname, backend: { dom: "DomBackend", canvas: "CanvasBackend", gpu: "GpuBackend" }[q.get("render")] });
</script>`;
  return shell({ name, staticBlock: "", iconBase, title: "", script, preloads, pageColor, card, cover });
}

/** The link card a page carries for previews (Slack, iMessage, LinkedIn, X): the
 *  Open Graph and Twitter tags a crawler reads from the served HTML without running
 *  it. Only a page whose producer knows where it is published passes one (the stub
 *  baker, from the root page's og:url); every URL in it is absolute, as crawlers
 *  require.
 *  @param card {{ url: string, title: string, description: string, image: string,
 *                 imageWidth: number, imageHeight: number } | null} */
function cardTags(card) {
  if (card === null) return "";
  const e = escapeHtml;
  return `<meta property="og:type" content="website">\n` +
    `<meta property="og:site_name" content="Declare">\n` +
    `<meta property="og:title" content="${e(card.title)}">\n` +
    `<meta property="og:description" content="${e(card.description)}">\n` +
    `<meta property="og:url" content="${e(card.url)}">\n` +
    `<meta property="og:image" content="${e(card.image)}">\n` +
    `<meta property="og:image:width" content="${card.imageWidth}">\n` +
    `<meta property="og:image:height" content="${card.imageHeight}">\n` +
    `<meta name="twitter:card" content="summary_large_image">\n` +
    `<meta name="twitter:title" content="${e(card.title)}">\n` +
    `<meta name="twitter:description" content="${e(card.description)}">\n` +
    `<meta name="twitter:image" content="${e(card.image)}">\n`;
}

/** The `<link rel="preload">` lines for what boot fetches BEFORE it can render — the
 *  prewarm artifact — so that request leave with the page instead
 *  of after the boot bundle has arrived and run: on a static host that is one round
 *  trip off the cold first frame. `as="fetch"` with `crossorigin` is what makes the
 *  browser hand the response to boot's own same-origin `fetch()` — the mode and
 *  credentials must match, or the preload is a second download, not a first. Only a
 *  page whose producer KNOWS the program (the stub baker, the root page) carries
 *  these; the answer is computed once, by tools/internal/bake-app-stubs.mjs
 *  preloadsFor, from the same manifest and key rule boot reads. */
export function preloadLinks(hrefs) {
  return hrefs.map((h) => `<link rel="preload" href="${escapeHtml(h)}" as="fetch" crossorigin>\n`).join("");
}

/** The page's color before the program paints: the App's literal fill when its
 *  producer knows one (compiler programPageColor), else the browser's own page
 *  color, which follows the system's light or dark (as an app on the system
 *  theme does). The runtime repaints the page with the App's live fill at mount. */
export const PAGE_COLOR_RE = /^#[0-9a-f]{3,8}$/i;
function pageBackground(pageColor) {
  return typeof pageColor === "string" && PAGE_COLOR_RE.test(pageColor) ? pageColor : "Canvas";
}

/** The head an App that declares `edges = cover` needs from the first byte: the viewport
 *  reaching under the device's chrome, and the Home Screen metas (page-environment.ts
 *  wireSafeArea adds the same at mount, for pages that do not carry them). */
export function coverTags(cover) {
  return cover
    ? `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n` +
      `<meta name="mobile-web-app-capable" content="yes">\n` +
      `<meta name="apple-mobile-web-app-capable" content="yes">\n` +
      `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n`
    : `<meta name="viewport" content="width=device-width, initial-scale=1">\n`;
}

/** THE PAGE: the one HTML shell every page kind has — the run page, the cold stub, and a production
 *  build's index.html — parameterized ONLY by what its producer knows (its icons, what to fetch
 *  early, the App's color) and the script block, so none of them can drift in shape. What a page is
 *  before the program runs — its color scheme, its margins, its color — is said here and nowhere else. */
export function shell({ name, staticBlock = "", iconBase = null, title = "", language = "", script, preloads = [], fonts = [], pageColor = null, card = null, cover = false }) {
  const icons = iconBase
    ? `<link rel="icon" type="image/svg+xml" href="${escapeHtml(iconBase + "favicon.svg")}">\n` +
      `<link rel="icon" type="image/png" sizes="256x256" href="${escapeHtml(iconBase + "favicon.png")}">\n`
    : "";
  const preload = preloadLinks(preloads) + fonts.map((u) => `<link rel="preload" as="font" crossorigin href="${escapeHtml(u)}">\n`).join("");
  // When a crawler block is baked in (the ?crawler=true flag), a SYNCHRONOUS classic script
  // immediately after the host removes it BEFORE the first paint — so a human never
  // flashes the bare extraction text while the async app module loads. This is NOT
  // hiding: nothing is ever CSS-hidden (display:none / off-screen / opacity:0 — the
  // signatures a crawler reads as cloaking). A non-JS crawler never runs this script,
  // so it reads the block in the served HTML; a JS crawler runs the app and settles on
  // the SAME mounted DOM a user sees. Same content for every agent — only the
  // presentation swaps, exactly like SSR hydration replacing server markup. And it
  // fails SAFE: if it somehow ran after paint, the worst case is the old flash, never a
  // hidden-text signal. (host-client.js repeats the removal at mount as a fallback.)
  const clearStatic = staticBlock
    ? `\n<script>document.getElementById("declare-static")?.remove()</script>`
    : "";
  // `title` — the app's settled `appName` when the caller extracted one (the
  // crawler-baked page, where the <title> is what SEO reads); used VERBATIM, no
  // "· Declare" suffix — the app named itself. "" = the filename template; the
  // host swaps in the live appName at first settle either way (host-client.js).
  // `language` — the program's, said by a page that carries its content (the running program says it
  // itself, on any page).
  return `<!doctype html>${language === "" ? "" : `<html lang="${escapeHtml(language)}">`}<meta charset="utf-8">
<title>${escapeHtml(title || name + " · Declare")}</title>
${coverTags(cover)}<meta name="color-scheme" content="dark light">
${icons}${cardTags(card)}${preload}<style>html,body{margin:0;padding:0;background:${pageBackground(pageColor)}}</style>
<div id="host">${staticBlock}</div>${clearStatic}
${script}`;
}
