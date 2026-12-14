// tools/internal/runtime-blocks.mjs — the runtime's modules, grouped into the
// blocks a reader can name: what the reactive core is, what input costs, what the
// renderer is. One table for everything that shows the runtime by part: the size
// report's core (declarec.mjs sizesReport, the Viewer's Sizes tab) and How it
// works's drawing of the calendar's build (site-figures.mjs). A module named
// nowhere here is the reactive core's.

export const BLOCKS = {
  view:    ["classes/view", "view-facts", "engine/visibility", "engine/extent", "engine/negative-size"],
  input:   ["focus", "keys", "input", "interaction", "scroll-physics", "drag-autoscroll", "hit-walk", "engine/input",
            "engine/pointer-in", "engine/scroll-anchor", "engine/scroll-places", "select", "edit-selection", "text-input",
            "editor", "pointer-dispatch", "viewport-lock", "outside", "tooltips", "editable-dom", "page-scroll"],
  draw:    ["draw", "boxpaint", "filter-wasm", "canvas-filter", "filter-css", "shape-resolve", "stroke-sides", "draw-text",
            "draw-image", "scene-walk", "projective", "affine", "raster-client", "path-plan", "dom-effects", "dpr",
            "deferred-surface", "engine/drawing"],
  anim:    ["classes/animator", "classes/spring", "classes/time", "classes/tween-layout", "engine/tween-pass", "animate",
            "easing", "wallclock"],
  text:    ["classes/text", "classes/font", "classes/rich-text", "classes/markdown", "classes/html-text", "classes/native-text",
            "engine/rich-views", "measure", "text-clamp", "font-value", "font-loading", "font-features", "font-derive",
            "text-measure", "face-table"],
  boot:    ["engine/boot", "engine/page", "engine/page-location", "engine/host", "browser/host-client", "browser/boot-page",
            "browser/boot-uniform", "backend", "hydrate", "browser/inspector-boot", "browser/compiler-client",
            "browser/live-edit", "stand-in", "page-environment"],
  layout:  ["classes/layout", "classes/simple-layout", "engine/layout", "engine/stack-pass", "engine/place-pass"],
  themes:  ["themes-data", "themes"],
  a11y:    ["semantics-dom", "semantics", "engine/semantics", "accessibility-service", "a11y-roles"],
  ker:     ["kernel-loader", "kernel-js"],
  backend: ["dom-backend", "dom-visibility", "canvas-backend", "mac-backend", "engine/dom-renderer", "engine/renderer"],
};

/** What each block is called where a reader sees it. */
export const BLOCK_LABELS = {
  core: "Reactive core, instantiation and data",
  view: "Views",
  backend: "The renderer",
  input: "Input, focus, gestures and scrolling",
  draw: "Drawing and compositing",
  anim: "Motion",
  text: "Text and fonts",
  boot: "Boot and the host page",
  layout: "Layout",
  themes: "Themes",
  a11y: "Accessibility",
  ker: "The kernel's loader",
};

export const blockOf = (module) => module.startsWith("gpu/") ? "backend" : Object.keys(BLOCKS).find((b) => BLOCKS[b].includes(module)) ?? "core";
