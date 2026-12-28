// browser/prewarm-manifest.js — WHICH programs ship precompiled. The curated set
// itself, as data, browser-safe and dependency-free.
//
// This is a DECLARATION, not a build product. It used to live inside
// tools/internal/prewarm.mjs as a private const, which meant only the writer knew
// the set and every reader had to GUESS — computing a key and fetching it to find
// out, so the common answer ("this program is not precompiled") arrived as a 404
// on every load of every app that isn't on the list.
//
// It cannot be generated into this directory either: derive's `bundles` rule
// bundles browser/ into declare-boot.js and runs BEFORE `prewarm`, so a file
// prewarm wrote here would never reach the bundle it is needed in, and would
// leave the tree permanently stale. Declaring it is also simply truer — the set
// is a curatorial choice, and the artifacts derive from it, not the reverse.
//
// THE ONE LIST, three readers:
//   • tools/internal/prewarm.mjs   — writes an artifact for each entry
//   • browser/boot-uniform.js      — asks "is there a build for this program?"
//                                    BEFORE requesting anything (bundled: free)
//   • service-worker.js            — the same question for the `?segments` route
//
// so the writer and the readers cannot disagree about what exists, the way they
// could when only the writer knew. (prewarm-cache.js remains the oracle for HOW a
// key is computed; this is the oracle for WHICH keys exist.)

/** The set: every program in apps/ and every platform app (library/platform-apps), so that none of
 *  them compiles in a visitor's browser. test/prewarm.test.mjs holds the list to the folders, and
 *  names what is left out: Motion's demos as pages of their own (within Motion they are part of its
 *  build). Anything else is ordinary browser-compile; this tier is additive, never required.
 *
 *  `main` is the DEPLOY-RELATIVE path (the same identity prewarmKey takes);
 *  `props` are the compiler properties the artifact was built with. */
export const PREWARMED = [
  { main: "apps/homepage/homepage.declare", props: { render: "dom" } },
  { main: "apps/calendar/calendar.declare", props: { render: "dom" } },
  { main: "apps/docs/docs.declare", props: { render: "dom" } },
  { main: "apps/desktop/desktop.declare", props: { render: "dom" } },
  // the Tracker is the capstone — the program people are pointed at to judge the
  // platform — and the heaviest in the corpus, so it has the most to gain from
  // skipping the compiler on the way to first paint
  { main: "apps/tracker/tracker.declare", props: { render: "dom" } },
  // every View Source / ?viewer= page boots the viewer — high-traffic on the
  // static deploy, so its first paint deserves the compiler-free path too
  { main: "library/platform-apps/viewer/viewer.declare", props: { render: "dom" } },
  // the page a program that cannot start shows
  { main: "library/platform-apps/error/error.declare", props: { render: "dom" } },
  // Every app on the homepage's Apps menu is a front-door destination, so each
  // gets the compiler-free first paint (test/prewarm.test.mjs reads the menu and
  // holds this list to it). Prewarm only; the crawler bake stays homepage-only:
  // it is for the INDEXED surfaces.
  { main: "apps/weather/weather.declare", props: { render: "dom" } },
  { main: "apps/motion/motion.declare", props: { render: "dom" } },
  { main: "apps/marketmap/marketmap.declare", props: { render: "dom" } },
  { main: "apps/cadence/cadence.declare", props: { render: "dom" } },
  { main: "apps/games/asteroids/asteroids.declare", props: { render: "canvas" } },
  { main: "apps/games/stargate/stargate.declare", props: { render: "canvas" } },
  // the other two games: off the menu, linked to directly
  { main: "apps/games/tempest/tempest.declare", props: { render: "canvas" } },
  { main: "apps/games/vortex/vortex.declare", props: { render: "canvas" } },
  // off the menu, but the Desktop opens it as a window (a tenant resolves through
  // this same tier), so its first paint keeps the compiler-free path
  { main: "apps/birds/birds.declare", props: { render: "dom" } },
  // Architecture is mounted as an AppIsland under the homepage's header — the
  // SAME ladder any tenant resolves on (host-client.js resolveCompiled:
  // precompiled → validated prewarm → compile) — and it was missing here, so
  // every visitor who opened it paid a full fetch-source + client compile
  // with nothing to fall back to (2026-09-21).
  { main: "apps/model-tour/model-tour.declare", props: { render: "dom" } },
  // the to-do app is the program a reader is sent to first; the Sampler and the Swatchbook show
  // everything, and are among the slowest to compile
  { main: "apps/todo/todo.declare", props: { render: "dom" } },
  { main: "apps/sampler/sampler.declare", props: { render: "dom" } },
  { main: "apps/swatchbook/swatchbook.declare", props: { render: "dom" } },
  { main: "apps/lzx-calendar/lzx-calendar.declare", props: { render: "dom" } },
  { main: "apps/lzx-dashboard/lzx-dashboard.declare", props: { render: "dom" } },
  { main: "apps/lzx-weather/lzx-weather.declare", props: { render: "dom" } },
  // one page of plain HTML that boots three programs
  { main: "apps/two-way/crossings.declare", props: { render: "dom" } },
  { main: "apps/two-way/dial.declare", props: { render: "dom" } },
  { main: "apps/two-way/pulse.declare", props: { render: "dom" } },
  // the homepage's live demo panels (its islands, in apps/homepage/demos/): prewarmed, the
  // previews mount the moment the page paints — no compiler download on the path
  // at all. Islands always render on the DOM backend, so render:dom is the one key.
  { main: "apps/homepage/demos/theme.declare", props: { render: "dom" } },
  { main: "apps/homepage/demos/from-data.declare", props: { render: "dom" } },
  { main: "apps/homepage/demos/reactivity.declare", props: { render: "dom" } },
  { main: "apps/homepage/demos/spring.declare", props: { render: "dom" } },
  { main: "apps/homepage/demos/states.declare", props: { render: "dom" } },
  { main: "apps/homepage/demos/derived.declare", props: { render: "dom" } },
];

const BY_MAIN = new Map(PREWARMED.map((p) => [p.main, p]));

/** Is there a committed build for this deploy-relative program? Answered from the
 *  list, with NO request — the whole point. `props` must match the artifact's,
 *  since a canvas-backend page and a dom-backend page are different builds;
 *  without `props` (a request that names no renderer) the entry is the build the
 *  list keeps for that program, made with the renderer the program prefers. */
export function prewarmedEntry(relMain, props) {
  const e = BY_MAIN.get(relMain);
  if (e === undefined) return null;
  if (props === undefined) return e;              // the request names no renderer: the program's own build
  props ??= {};
  const want = e.props ?? {};
  const keys = new Set([...Object.keys(want), ...Object.keys(props)]);
  for (const k of keys) if (want[k] !== props[k]) return null;
  return e;
}

/** Does this program ship its viewer artifacts — the reader's segments
 *  (`?segments`) and the Sizes tab's report (`?sizes`)? Every prewarmed program
 *  does: prewarm.mjs writes each kind for each entry. */
export function hasViewerArtifacts(relMain) {
  return BY_MAIN.has(relMain);
}
