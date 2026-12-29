// browser/boot-source.js — the SOURCE VIEWER for a plain static host. The browser
// counterpart of the dev server's sourcePage() (server/index.mjs): given a target
// `.declare`, run the compiler's highlight() over it IN-BROWSER and show it in the
// Viewer (view-source.js, in the boot bundle).
//
// The Service Worker routes a top-level navigation to `…/<name>.declare?viewer=reader|source|edit`
// here (service-worker.js), passing the tab as ?mode=. Like the other boot modules, relative
// imports resolve against THIS module's URL (…/browser/), NOT the source page's location, so
// the runtime + the compiler always load from the distro tree regardless of which program is viewed.
//
// NOTHING HERE WAITS FOR ANYTHING ELSE. This module is small and imports only the segmenter, so
// the file, what it includes and the platform bundle are all asked for at once: each round trip
// saved is a tenth of a second or more on a phone.
//
// readerAnswer (highlight + programIndex) is DEPENDENCY-FREE (no TS, no compiler bundle): the
// segmenter the server runs is the same module, imported directly — so a source
// page never needs the compiler download just to render segments.
import { readerAnswer } from "../compiler/dist/highlight.js";

const ROOT = new URL("../", import.meta.url);
const here = new URL(import.meta.url).searchParams;
// The file to display — an absolute URL the SW passed on this module's own URL — and
// the tab to open on ("reader" | "source" | "edit"; empty → the viewer's default,
// reader). Passed as the code viewer's initial location (docs/system-design/location.md §4).
const target = here.get("src"), mode = here.get("mode") ?? "", v = here.get("v");

// (a request the network refused is asked again: a small server drops some of many at once, and a
// file taken for absent would leave the program's count and links short of it. An answer — a 404 — stands.)
const textOf = async (u, tries = 4) => {
  let r;
  try { r = await fetch(u, { cache: "no-cache" }); }
  catch (e) { if (tries <= 1) throw e; await new Promise((s) => setTimeout(s, 150 * (5 - tries))); return textOf(u, tries - 1); }
  if (!r.ok) throw new Error(r.status + " fetching " + u);
  return r.text();
};
const raw = target ? textOf(target) : Promise.reject(new Error("no source URL — the Service Worker did not pass ?src=…"));
// its includes are read beside it, the library's left out — and kept, for an edit to compile with
const held = {};
const index = raw.then((src) => readerAnswer("", src, new URL(target).href,
  async (u) => { const t = await textOf(u).catch(() => null); if (t !== null) held[u] = t; return t; }, (u) => u.startsWith(new URL("library/", ROOT).href)));
raw.catch(() => {}); index.catch(() => {});         // (said by viewSource, which awaits them)

// (the same address the site's other pages load it by, so a visitor who came from one holds it)
const { $viewSource } = await import(new URL("bundles/declare-boot.js", ROOT).href + (v ? "?v=" + v : ""));
$viewSource({ target, mode, raw, index, held });
