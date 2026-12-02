// tools/internal/runtime-blocks.mjs — the runtime's modules, grouped into the
// blocks a reader can name: what the reactive core is, what input costs, what the
// renderer is. One table for everything that shows the runtime by part: the size
// report's core (declarec.mjs sizesReport, the Viewer's Sizes tab) and How it
// works's drawing of the calendar's build (site-figures.mjs). A module named
// nowhere here is the reactive core's.

export const BLOCKS = {
  view:    ["view", "visibility"],
  input:   ["focus", "keys", "input", "interaction", "scroll-physics", "drag-autoscroll", "hit-walk", "scroll-anchor",
            "scroll-places", "select", "edit-selection", "text-input", "editor", "pointer-dispatch", "viewport-lock",
            "outside", "tooltips"],
  draw:    ["draw", "boxpaint", "filter-wasm", "canvas-filter", "filter-css", "shape-resolve", "stroke-sides", "draw-text",
            "draw-image", "scene-walk", "projective", "affine", "raster-client", "path-plan", "dom-effects", "dpr",
            "deferred-surface"],
  anim:    ["spring", "animate", "animator", "easing", "time", "wallclock", "animator-group", "tween"],
  text:    ["text", "measure", "text-clamp", "font-value", "font-features", "font-derive", "text-measure", "face-table"],
  boot:    ["boot", "browser/host-client", "browser/boot-page", "backend", "boot-deferrals", "host-api", "hydrate",
            "browser/inspector-boot", "browser/host-islands", "browser/compiler-client", "browser/live-edit", "stand-in"],
  layout:  ["layout"],
  themes:  ["themes-data", "themes"],
  a11y:    ["semantics-dom", "semantics", "accessibility-service", "a11y-roles"],
  ker:     ["kernel-loader", "kernel-js"],
  backend: ["dom-backend", "dom-visibility", "canvas-backend", "mac-backend"],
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
