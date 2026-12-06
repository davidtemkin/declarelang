// Image — the bitmap leaf. `source` loads asynchronously; the loaded image
// invalidates the scene when it arrives (nothing blocks on the network), and
// a view whose width/height the author never set adopts the bitmap's natural
// size — through the reactive write path, so a constraint reading
// `icon.width` re-fires when the size arrives. Since R4 `source` is live:
// assigning it after attach reloads (a stale in-flight load is discarded by
// sequence, never raced).
//
// The *view* owns loading (one loader for both backends) and hands the
// loaded element across the seam; each backend then shows it natively — an
// <img> there, drawImage on the shared canvas here. Decoding is a platform
// primitive, not a render-substrate choice, so using the browser's loader
// here does not breach substrate independence — and it runs only while
// attached, keeping the model importable in Node.

import { View } from "./view.js";
import type { RenderBackend, Stretch, Surface } from "./backend.js";
import { defineAttributes, isSet, ownerOf, setBound } from "./attributes.js";
import { resolveAsset } from "./asset-base.js";
import type { Node } from "./node.js";
import { pathOf } from "./node-path.js";
import { declareName } from "./declare-name.js";
import { noteOrigin, originWanted, profileAnswered, profileRequest } from "./reactive.js";
import type { Color } from "./value.js";

// The asset base lives in its own leaf module (asset-base.ts) — the render glue
// needs the same rule for a font face, and importing it from here would pin the
// Image class into every bundle.
export class Image extends View {
  declare source: string;
  declare fit: Stretch;
  /** A color multiplied over the bitmap's ALPHA (the one-mask-asset idiom —
   *  compositing.md §3.4): shape from the bitmap, color from here, exactly
   *  template-image rendering. null = the untouched bitmap. */
  declare tint: Color;
  /** Where a `contain`/`cover` fit sits in the box — `start`, `center`
   *  (default), `end` per axis (graphics-pass.md §4). */
  declare alignX: "start" | "center" | "end";
  declare alignY: "start" | "center" | "end";
  /** True once a bitmap has arrived (and any natural-sizing applied) —
   *  reactive, read-only surface (schema'd 2026-07-30), so constraints can
   *  derive from it: `visible = { !pic.loaded }` is the placeholder idiom.
   *  Latches: re-pointing `source` keeps the previous bitmap (and this flag)
   *  until the replacement lands. Load/error *events* wait for the rung that
   *  consumes them (the doc defines no Image load event yet). */
  declare loaded: boolean;
  declare naturalWidth: number;
  declare naturalHeight: number;

  /** True when the CURRENT source's load failed — the broken-avatar fact
   *  (`fallback: View [ visible = { pic.failed } ]`). Read-only, reset when
   *  a new load starts, so it always speaks about the present `source`;
   *  a failure keeps whatever bitmap was already showing. */
  declare failed: boolean;

  /** The loaded element — what `d.drawImage(pic, …)` paints from (draw.ts's
   *  DrawImageSource). null until a bitmap lands; kept across a re-pointed
   *  `source` until the replacement lands, like `loaded`. */
  bitmap: HTMLImageElement | null = null;

  /** Discards a superseded load: only the latest request may land. */
  private loadSeq = 0;

  /** The source turning back to an address whose load just failed — what a
   *  source that reads its own `failed` does (`source = { failed ? other :
   *  url }`): the failure moves it away, the next load clears `failed`, and it
   *  turns back, without end. `failed` speaks about the current source, so no
   *  reading of it can hold such a source still; the turn is caught instead.
   *  `$lastFailed` is the address that failed, `$wentTo` the one the source
   *  moved to next, `$returns` how often it came straight back (each within
   *  RETURN_MS of the failure). At RETURN_LIMIT it is said once, and the Image
   *  holds the other address: the failed one is not asked for again, and
   *  `failed` stays true, until the source names a third address. */
  private $lastFailed = "";
  private $failedAt = 0;
  private $wentTo = "";
  private $returns = 0;
  private $held = false;

  /** The arrived bitmap's natural size — what contentExtent folds into a
   *  parent-style auto-extent when this Image has children of its own (LZX's
   *  max(resource, subviews)). Zero until loaded. */
  private natural = { width: 0, height: 0 };

  /** Auto-extent's content hook: the bitmap's natural extent. Reads `loaded`
   *  (tracked), so an owning extent derive re-runs when the bitmap arrives. */
  protected override $contentExtent(size: "width" | "height"): number {
    return this.loaded ? this.natural[size] : 0;
  }

  override $attach(backend: RenderBackend, parentSurface: Surface | null, before: Surface | null = null): void {
    super.$attach(backend, parentSurface, before);
    this.$load();
  }

  protected override $flush(s: Surface): void {
    super.$flush(s);
    // Pushers fire on *change*; attach's flush carries the pre-attach state
    // across (the image element itself arrives via load's async landing).
    if (this.bitmap !== null) s.setImage(this.bitmap);   // a surface after the load (first shown later) takes what arrived
    s.setImageStretch(this.fit);
    if (this.alignX !== "center" || this.alignY !== "center") s.setImageAlign?.(this.alignX, this.alignY);
    if (this.tint !== null) s.setImageTint?.(this.tint);
  }

  /** (Re)load `source` — called at attach and by the `source` pusher. */
  $load(): void {
    const seq = ++this.loadSeq;
    const s = this.$surface;
    if (s === null) return;
    if (this.$turnsBack()) return;
    // a new attempt speaks for the new source: `failed` clears here (and only
    // here), so it is always a fact about the CURRENT address
    if (!this.$held) setBound(this, "failed", false);
    if (this.source === "") {
      s.setImage(null);
      return;
    }
    // A DOM-less host (HeadlessBackend — static extraction, verify rung 4)
    // has no image loader: the network is honestly absent (capabilities.md
    // §3), `loaded` stays false, the box keeps its declared size.
    if (typeof document === "undefined") return;
    // document.createElement, not `new Image()` — this class shadows that
    // global inside its own module.
    const img = document.createElement("img");
    const addr = this.source;
    const resolved = resolveAsset(this.source, this.$root);
    const asked = profileRequest("image", this, resolved);
    img.onload = () => {
      profileAnswered(asked, true);
      if (seq !== this.loadSeq || this.$surface === null) return; // superseded or detached
      // the turn it opens is named by the view and the file that arrived
      if (originWanted()) noteOrigin(`Image loaded on ${this.$root != null ? pathOf(this.$root as Node, this) : declareName(this)} (${addr.slice(addr.lastIndexOf("/") + 1, addr.lastIndexOf("/") + 61)})`, this);
      if (addr === this.$lastFailed) { this.$lastFailed = this.$wentTo = ""; this.$returns = 0; }
      // Natural size lands through the reactive write path (setBound: the
      // runtime is the writer, so was-set stays false) and only into slots
      // the author left alone — explicit sizes and constraints win (an
      // auto-extent derive owning the slot folds the natural size in through
      // contentExtent instead, woken by the `loaded` write below).
      this.natural = { width: img.naturalWidth, height: img.naturalHeight };
      setBound(this, "naturalWidth", img.naturalWidth);
      setBound(this, "naturalHeight", img.naturalHeight);
      if (!isSet(this, "width") && ownerOf(this, "width") === null) {
        setBound(this, "width", img.naturalWidth);
      }
      if (!isSet(this, "height") && ownerOf(this, "height") === null) {
        setBound(this, "height", img.naturalHeight);
      }
      this.bitmap = img;
      setBound(this, "loaded", true);
      this.$surface.setImage(img);
    };
    img.onerror = () => {
      profileAnswered(asked, false);
      if (seq !== this.loadSeq || this.$surface === null) return; // superseded or detached
      if (addr !== this.$lastFailed) { this.$lastFailed = addr; this.$wentTo = ""; this.$returns = 0; }
      this.$failedAt = Date.now();
      setBound(this, "failed", true);
    };
    img.src = resolved;
  }

  /** Whether this load is the source turning back to the address that just
   *  failed, once too often (above) — said once, and then not asked for. */
  private $turnsBack(): boolean {
    const addr = this.source;
    if (this.$lastFailed === "") return false;
    if (addr !== this.$lastFailed) {
      if (this.$wentTo === "") this.$wentTo = addr;
      else if (addr !== this.$wentTo) { this.$lastFailed = this.$wentTo = ""; this.$returns = 0; this.$held = false; }
      return false;
    }
    if (this.$held) { setBound(this, "failed", true); return true; }
    if (this.$wentTo === "" || Date.now() - this.$failedAt > RETURN_MS) { this.$wentTo = ""; this.$returns = 0; return false; }
    if (++this.$returns < RETURN_LIMIT) return false;
    this.$held = true;
    setBound(this, "failed", true);
    const at = this.$root != null ? pathOf(this.$root as Node, this) : declareName(this);
    console.error(`[Declare] ${at}: its source keeps turning back to "${addr.slice(0, 80)}", whose load failed — a source that reads the Image's own \`failed\` (\`source = { failed ? other : url }\`) clears it by moving away, so it turns back again. It now holds "${this.$wentTo.slice(0, 80)}". \`failed\` speaks about the current source: put the other picture under this one instead (\`Image [ source = other ]\`, then this Image with \`source = { url }\` and \`visible = { !this.failed }\`)`);
    return true;
  }
}

/** A turn back to the failed address counts when it comes this soon after the
 *  failure — the time a fallback takes to load, not a person trying again. */
const RETURN_MS = 2000;
/** Turns back before the loop is said and stopped. */
const RETURN_LIMIT = 3;

defineAttributes(Image, {
  source: { def: "", push: (i) => i.$load() },
  fit: { def: "none", push: (i, v) => i.$surface?.setImageStretch(v) },
  alignX: { def: "center", push: (i) => i.$surface?.setImageAlign?.(i.alignX, i.alignY) },
  alignY: { def: "center", push: (i) => i.$surface?.setImageAlign?.(i.alignX, i.alignY) },
  tint: { def: null, push: (i, v) => i.$surface?.setImageTint?.(v) },
  loaded: { def: false },
  failed: { def: false },
  naturalWidth: { def: 0 },
  naturalHeight: { def: 0 },
});

// what a Image is to assistive technology (View.$leafRole), in a build with the layer
if (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) Image.prototype.$leafRole = () => "image";
