// The runtime services usable INSIDE `{ }` bodies — `Focus.focus(this)` in a
// click handler, `Keyboard.isDown("Shift")` in a constraint, `SanFrancisco`
// in a style. Injecting them is a SIDE EFFECT, and this module exists to be
// the smallest thing that carries it.
//
// It was inline at the bottom of index.ts, which made index.ts the only way to
// get it — so the production entry imported the whole barrel for these nine
// lines. A barrel re-export can only be dropped when the module behind it is
// side-effect-free, and most of this runtime is not (a `defineAttributes` call
// at module top level is a side effect), so importing index.js pinned modules
// the program could not reach: `image.js` and `text-input.js` shipped in a
// hello-world even though slim-registry had correctly excluded Image and
// TextInput from the tag tables. The registry did its job and a second door
// undid it.
//
// Split out, the production entry imports THIS and the four modules it really
// needs; index.ts imports it too, so the dev path and every embedder behave
// exactly as before. Nothing here is exported on purpose: the module IS the
// effect, and `import "./services.js"` is the whole interface.
//
// Ordering note: this sits above expr.ts and the four services in the module
// graph — which is why the wiring lived in index.ts originally, and why it can
// live here now without a cycle.

import { unwrapValue, trackedView } from "./data.js";
import { isTracking } from "./reactive.js";
import { setBodyServices } from "./expr.js";
import { setKeysFocusProbe, setKeysPrograms, Keys } from "./keys.js";
import { isView, onDiscard } from "./view-facts.js";
import type { View } from "./view-types.js";
import { THEME_PRESETS } from "./themes.js";
import { Focus } from "./focus.js";
import { setOutsidePressHook } from "./input.js";
import { pressOutside, scrollOutside, contextOf, inside as insideAcross, leafAcross } from "./outside.js";
import type { InteractionView } from "./interaction.js";
import { FilePicker } from "./files.js";
import { Clipboard } from "./clipboard.js";
import { Commands } from "./commands.js";
import { Accessibility } from "./accessibility-service.js";
import { measureText } from "./text-measure.js";
import { ResourcePath } from "./asset-base.js";
import { RuntimeMetricsService } from "./runtime-metrics-core.js";

// escapeHtml — the one string chore rich text needs and no host global covers.
// Content assembled by concatenation (`html = { "<Person name='" + app.me +
// "'/>" }`) must not let a value's own `<` or `'` become markup, and a tag in
// rich-text content can name a program class, so an injected `<` is a view, not
// just wrong text.
const HTML_ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

// The theme presets are in scope inside every `{ }` body by name (a bare
// `SanFrancisco` / `CupertinoDark` is the record). `measureText` and `escapeHtml`
// are plain functions of what they are given.
// The open overlays answer presses aimed past them (outside.ts), at the router
// of the top-level program.
// A press that goes on to the program also settles focus: on content that takes
// no focus it clears it, as the web does (focus.ts pressAt).
setOutsidePressHook(
  (x, y, rx, ry) => {
    const root = Focus.getRoot();
    if (root === null) return false;
    if (pressOutside(root, x, y, rx, ry)) return true;
    Focus.pressAt(leafAcross(root, x, y, rx, ry) as unknown as View | null);
    return false;
  },
  (x, y, rx, ry) => { const root = Focus.getRoot(); return root !== null && scrollOutside(root, x, y, rx, ry); });
// (`RuntimeMetrics`: the page's report and a checkpoint, over whichever runtime the page runs —
// runtime-metrics-core.ts. Inspect, the Inspector's service, joins when the engine carries it: engine.md)
// `structuredClone` of a dataset's data: a formula sees a record through its tracked view (data.ts),
// which the platform's clone cannot copy — so in a body it is read whole (a formula depends on all of
// it, as it would copying it field by field) and the plain record copied.
const unwrapDeep = (v: unknown, seen = new Map<object, unknown>()): unknown => {
  const raw = unwrapValue(v);
  if (raw !== v || raw === null || typeof raw !== "object") return raw;
  if (seen.has(raw)) return seen.get(raw);
  if (Array.isArray(raw)) { const out: unknown[] = []; seen.set(raw, out); for (const x of raw) out.push(unwrapDeep(x, seen)); return out; }
  if (Object.getPrototypeOf(raw) !== Object.prototype) return raw;
  const out: Record<string, unknown> = {}; seen.set(raw, out);
  for (const [k, x] of Object.entries(raw)) out[k] = unwrapDeep(x, seen);
  return out;
};
const cloneInBody = <T>(v: T, options?: StructuredSerializeOptions): T => {
  if (isTracking() && v !== null && typeof v === "object") JSON.stringify(trackedView(v));
  return globalThis.structuredClone(unwrapDeep(v), options) as T;
};
setBodyServices({ Focus, Keyboard: Keys, FilePicker, Clipboard, Commands, Accessibility, RuntimeMetrics: RuntimeMetricsService, measureText, escapeHtml, ResourcePath, structuredClone: cloneInBody, ...THEME_PRESETS });
// A focused island is not a control: what its program claims, it claims itself.
setKeysFocusProbe(() => { const f = Focus.getFocus(); return f !== null && !("$tenant" in f); });

// The keyboard's view of the program tree (keys.ts KeysPrograms): which
// program a node is in, which one has the keyboard, which view polls a key,
// and when that view is shown. Focus moving may move the keyboard.
// (a node as script holds it: `parent` is its parent node, null at the App)
type Held = { parent: Held | null; visible?: boolean };
setKeysPrograms({
  programOf: (node) => {
    let n = node as Held;
    while (n.parent !== null) n = n.parent;
    return n;
  },
  keyboardProgram: () => Focus.keyboardProgram(),
  viewOf: (node) => {
    for (let n: Held | null = node as Held; n !== null; n = n.parent) if (isView(n)) return n;
    return null;
  },
  shown: (view) => {
    for (let v: Held | null = view as Held; v !== null && isView(v); v = v.parent) if (!v.visible) return false;
    return true;
  },
  onGone: (node, fn) => onDiscard(node as object, fn),
  inside: (node, ancestor) => {
    for (let n: Held | null = node as Held; n !== null; n = n.parent) if (n === ancestor) return true;
    return false;
  },
  claimHolds: (owner) => {
    if (!isView(owner)) return true;
    const c = contextOf(owner), f = Focus.getFocus();
    return c === null || f === null || insideAcross(f as unknown as InteractionView, c);
  },
  focusChain: () => {
    const out: object[] = [];
    let n: Held | null = (Focus.getFocus() as Held | null) ?? (Focus.keyboardProgram() as Held | null);
    while (n !== null) {
      out.push(n);
      n = n.parent ?? ((n as unknown as { $hostIsland?: Held | null }).$hostIsland ?? null);
    }
    return out;
  },
  typing: () => {
    const f = Focus.getFocus() as unknown as { placeholder?: unknown; multiline?: unknown } | null;
    return f !== null && typeof f.placeholder === "string" && typeof f.multiline === "boolean";
  },
});
Focus.onFocusChange(() => Keys.keyboardMoved());
