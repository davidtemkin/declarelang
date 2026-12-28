// classes/font — Font and FontFace: a typeface as an object in the tree (docs/system-design/fonts.md).
//
//   App [ fontFamily = { [brand, "Helvetica", "sans-serif"] },
//       brand: Font [ wait = 800,
//           FontFace [ source = "brand-400.woff2" ],
//           FontFace [ source = "brand-700.woff2", weight = bold ] ],
//       ui: Font [ family = "Helvetica Neue" ] ]              // a system font
//
// A Font owns its faces (its FontFace members); one with none is a SYSTEM font naming a family the
// machine has. LIFETIME IS PLACEMENT: a Font lives as long as what it is written in, and its faces
// are withdrawn when it goes.
//
// REGISTRATION. A web font's faces register under a name of its own (`declare-font-<id>-<gen>`),
// never an author's string, so two fonts never collide and a source change loads beside the faces
// it replaces. What text reads is `$css` — that name, or a system font's family — through the
// symbols font-value.ts asks a font by (FONT_CSS, FONT_PENDING, FONT_DEMAND).
//
// DEMAND. A font no text reaches loads nothing: its faces are prepared, and fetched the first time
// text resolves a family that reaches it (font-loading.ts: a family list's first available entry).
//
// WHILE FACES LOAD: `wait` (ms) is how long whatever changes to this font keeps its current look;
// an arrival after it either changes to it (`late = swap`) or leaves the fallback (`keep`).
// `loaded` and `failed` are read-only facts, both false while loading.
//
//   FONT[h]   a Font's loading state: its generations of faces, demand, the watch on its faces

import { defineClass } from "../engine/describe.js";
import { tmplOf, rootOf, alive, onForget, type Handle } from "../engine/store.js";
import { read, value, write } from "../engine/values.js";
import { addInternalRule } from "../engine/rules.js";
import { membersOf } from "../engine/build.js";
import { objectOf } from "../engine/objects.js";
import { FACES, FONT_CSS, FONT_DEMAND, FONT_PENDING } from "../font-value.js";
import { hostNow, provideFontsSettled } from "../font-loading.js";
import { noteLoadedFaces, noteUnloadedFamily, type LoadedFace } from "../face-table.js";
import { resolvePath } from "../asset-base.js";
import { faceSourceCss, faceWeightDescriptor } from "../face-literal.js";
import { Node } from "./node.js";
import { settleIfIdle } from "../reactive.js";

interface Generation { name: string; handles: unknown[]; timer: unknown; expired: boolean; settled: boolean }
interface Spec { src: string; weight: string; style: string }
interface State {
  id: number;
  gen: number;
  signature: string;
  current: Generation | null;
  incoming: Generation | null;
  demanded: boolean;
  queued: boolean;
  deferred: { gen: Generation; specs: Spec[] } | null;
}
const FONT: (State | undefined)[] = [];
let SEQ = 0;
onForget((h) => {
  const s = FONT[h];
  if (s === undefined) return;
  FONT[h] = undefined;
  retire(s.incoming); retire(s.current); retire(s.deferred?.gen ?? null);
});

/** Its faces (its FontFace members), as the watch reads them. */
function signatureOf(h: Handle): string {
  const faces = membersOf(h).filter((m) => tmplOf[m]?.cls === FontFace).map((f) => [read(f, "source"), read(f, "weight"), read(f, "italic")]);
  return JSON.stringify([read(h, "family"), faces]);
}

/** The faces changed (or first read): a system font's family at once; a web font's faces prepared,
 *  fetched now if text has reached it. */
function reload(h: Handle, s: State, sig: string): void {
  if (sig === s.signature) return;
  s.signature = sig;
  const faces = membersOf(h).filter((m) => tmplOf[m]?.cls === FontFace);
  retire(s.incoming);
  s.incoming = null;
  if (faces.length === 0) {
    retire(s.current);
    s.current = null;
    write(h, "$css", String(value(h, "family") ?? ""));
    settleFont(h, true, false);
    return;
  }
  const fh = hostNow();
  const root = objectOf(rootOf(h));
  const rebase = (url: string): string => resolvePath(url, root);
  const gen: Generation = { name: `declare-font-${s.id}-${++s.gen}`, handles: [], timer: null, expired: false, settled: false };
  const specs = faces
    .map((f) => ({ src: faceSourceCss(value(f, "source") as string, rebase), weight: faceWeightDescriptor(value(f, "weight") as string), style: value(f, "italic") === true ? "italic" : "normal" }))
    .filter((x) => x.src !== "");
  if (fh === null) {   // no face loader here (headless): the name stands for the faces
    retire(s.current);
    s.current = gen;
    write(h, "$css", gen.name);
    settleFont(h, true, false);
    return;
  }
  if (!s.demanded || s.queued) { retire(s.deferred?.gen ?? null); s.deferred = { gen, specs }; return; }
  load(h, s, gen, specs);
}

/** The start-up gate's answer (font-loading.ts fontsSettled): resolved once no font is inside its wait. */
const WAITERS: (() => void)[] = [];
function waiting(): boolean { for (const s of FONT) if (s !== undefined && (s.queued || (s.incoming !== null && !s.incoming.expired && !s.incoming.settled))) return true; return false; }
function wakeWaiters(): void { if (WAITERS.length > 0 && !waiting()) for (const r of WAITERS.splice(0)) r(); }
provideFontsSettled(() => (waiting() ? new Promise<void>((r) => { WAITERS.push(r); }) : Promise.resolve()));

/** Fetch a generation's faces: the load, its wait, what follows. */
function load(h: Handle, s: State, gen: Generation, specs: Spec[]): void {
  const fh = hostNow();
  if (fh === null) return;
  s.incoming = gen;
  write(h, "loaded", false); write(h, "failed", false); write(h, "$pending", true);
  if (s.current === null) write(h, "$css", gen.name);
  gen.timer = fh.setTimeout(() => expire(h, s, gen), Math.max(0, Number(value(h, "wait")) || 0));
  FACES.coming++;
  void Promise.allSettled(specs.map((x) => fh.load(gen.name, x.src, { weight: x.weight, style: x.style })))
    .then((results) => { FACES.coming--; arrived(h, s, gen, specs, results); });
}
/** The wait ran out before the faces arrived: text changes to the name now (the fallback shows). */
function expire(h: Handle, s: State, gen: Generation): void {
  gen.timer = null;
  if (!alive(h) || gen !== s.incoming || gen.settled) return;
  gen.expired = true;
  adopt(h, s, gen);
  write(h, "$pending", false);
  settleIfIdle();   // (an arrival outside any turn: the text that waited re-measures now, as an image's does)
  wakeWaiters();
}
function arrived(h: Handle, s: State, gen: Generation, specs: Spec[], results: PromiseSettledResult<unknown>[]): void {
  const fh = hostNow();
  const withdraw = (): void => { if (fh !== null) for (const r of results) if (r.status === "fulfilled") fh.remove(r.value); };
  if (!alive(h) || (gen !== s.incoming && gen !== s.current)) { withdraw(); return; }
  if (gen.timer !== null && fh !== null) { fh.clearTimeout(gen.timer); gen.timer = null; }
  gen.settled = true;
  const failed = results.some((r) => r.status === "rejected");
  if (gen.expired && value(h, "late") === "keep") { withdraw(); write(h, "failed", failed); return; }
  const landed: LoadedFace[] = [];
  results.forEach((r, i) => {
    if (r.status !== "fulfilled" || fh === null) return;
    fh.add(r.value);
    gen.handles.push(r.value);
    landed.push({ family: gen.name, ...specs[i] });
  });
  adopt(h, s, gen);
  if (landed.length > 0) noteLoadedFaces(landed);
  settleFont(h, !failed && landed.length === specs.length, failed);
  settleIfIdle();
  wakeWaiters();
}
/** `gen` is the faces text uses now, the ones it replaces retired. */
function adopt(h: Handle, s: State, gen: Generation): void {
  if (s.current !== gen) { retire(s.current); s.current = gen; }
  if (s.incoming === gen) s.incoming = null;
  write(h, "$css", gen.name);
}
function settleFont(h: Handle, loaded: boolean, failed: boolean): void {
  write(h, "loaded", loaded); write(h, "failed", failed); write(h, "$pending", false);
}
function retire(gen: Generation | null): void {
  if (gen === null) return;
  const fh = hostNow();
  if (gen.timer !== null && fh !== null) fh.clearTimeout(gen.timer);
  gen.timer = null;
  gen.settled = true;
  if (gen.handles.length === 0) return;
  if (fh !== null) for (const x of gen.handles) fh.remove(x);
  gen.handles = [];
  noteUnloadedFamily(gen.name);
}

/** `h`'s load state (made by the first to need it: its rule, or a demand that came first). */
function stateOf(h: Handle): State {
  return FONT[h] ??= { id: ++SEQ, gen: 0, signature: "", current: null, incoming: null, demanded: false, queued: false, deferred: null };
}

/** Text reached this font: its faces are fetched, once. */
function demand(h: Handle): void {
  // (text may reach a font before its own rule has run — a sibling's rule measuring in it as the
  // program builds: the demand is kept, and the faces are fetched as they are prepared)
  const s = stateOf(h);
  if (s.demanded) return;
  s.demanded = true;
  if (s.deferred === null) return;
  s.queued = true;
  queueMicrotask(() => {
    s.queued = false;
    const d = s.deferred;
    s.deferred = null;
    if (d !== null && alive(h)) load(h, s, d.gen, d.specs);
  });
}

export const FontFace = defineClass("FontFace", Node, {
  attrs: {
    source: { def: "", kind: "value" },
    weight: { def: "regular", kind: "value" },
    italic: { def: false, kind: "boolean" },
  },
});

export const Font = defineClass("Font", Node, {
  attrs: {
    family: { def: "", kind: "value" },
    wait: { def: 500, kind: "number" },
    late: { def: "swap", kind: "value" },
    loaded: { def: false, kind: "boolean", readOnly: true },
    failed: { def: false, kind: "boolean", readOnly: true },
    // the CSS family text uses for it now, and whether it is inside its wait (the runtime's)
    $css: { def: "", kind: "value" },
    $pending: { def: false, kind: "boolean" },
  },
  // the text machinery's questions (font-value.ts): its family now (tracked), whether it waits, demand
  symbols: [
    [FONT_CSS, (h) => read(h, "$css")],
    [FONT_PENDING, (h) => read(h, "$pending") === true || FONT[h]?.queued === true],
    [FONT_DEMAND, (h) => () => demand(h)],
  ],
  rules: [
    (h) => {
      const s = stateOf(h);
      // its faces watched: a change of source loads beside the faces text has, then changes once
      addInternalRule(h, () => { const sig = signatureOf(h); reload(h, s, sig); });
    },
  ],
});
