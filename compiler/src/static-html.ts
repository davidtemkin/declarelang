// seo — the static extraction surface (docs/system-design/capabilities.md §5): a program's
// text content as semantic HTML, for search crawlers and AI chatbots that read
// the page before (or without) running it. NOT accessibility, NOT a language
// feature: no new syntax, nothing DOM-shaped in Declare source.
//
// Two phases with an ink-line between them: compile() is static; then the
// program EXECUTES to its t=0 snapshot (headless.ts) and the settled tree is
// serialized here. Serialization is CLASS SEMANTICS, never heuristics — a
// Markdown's block tree says what its text means, a Text is a paragraph, an
// Image is an image, a TextInput is draft UI state (emitted as nothing), an
// invisible subtree is skipped. No font-size-looks-like-a-heading inference,
// ever. The `openURL` link model (capabilities.md §6, links.ts) joins here:
// the compile-time link relation, riding compile() like deps, stamps each
// navigable instance `_navLink`, and the walk wraps its subtree in <a href>.
//
// Browser-safe (runtime graph + compile.ts only) and exported by BOTH
// compile-node and compile-browser — the browser compiler does everything the
// Node one can, as architecture and as principle.

import * as Runtime from "../../runtime/dist/engine/instantiate.js";
import type { ProgramObject } from "../../runtime/dist/engine/instantiate.js";
// (a program's objects, as the engine answers them; `x instanceof View` asks its class chain)
const { Image, Text, View } = Runtime;
type Image = ProgramObject;
type Text = ProgramObject;
type View = ProgramObject;
import { parse as parseMd, type Block, type Inline, type ListItem } from "../../runtime/dist/md.js";
import { parseHtml } from "../../runtime/dist/html.js";
import { compileExpr } from "../../runtime/dist/expr.js";
import { cssWeight } from "../../runtime/dist/measure.js";
import type { LinkTarget, Program } from "../../runtime/dist/parser.js";
import { compile, type CompileOptions, type Compiled } from "./compile.js";

/** A rich text — a Markdown or an HTMLText — by what either runtime's views of one answer (a
 *  reader of its source, `$parseSource`), and its source: an HTMLText's `html`, else a Markdown's
 *  `text`. Its own views (the runs a surface renderer lays it out as) are not content: its source is. */
const isDocument = (v: View): boolean => typeof (v as unknown as { $parseSource?: unknown }).$parseSource === "function";
const htmlOf = (v: View): string | null => { const h = (v as unknown as { html?: unknown }).html; return typeof h === "string" ? h : null; };
import { programFromCompiled } from "./program-build.js";
import { settleHeadless, type Environment } from "./headless.js";

// ── HTML text, escaped once, here ───────────────────────────────────────────

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string): string => esc(s).replace(/"/g, "&quot;");

// ── the block tree as HTML — one serializer for Markdown AND HTMLText, since
// both parse to the same Block model (md.ts / html.ts) ──────────────────────

function inlineHtml(runs: readonly Inline[]): string {
  let out = "";
  for (const r of runs) {
    switch (r.t) {
      case "text": out += esc(r.value); break;
      case "strong": out += `<strong>${inlineHtml(r.inline)}</strong>`; break;
      case "em": out += `<em>${inlineHtml(r.inline)}</em>`; break;
      case "strike": out += `<s>${inlineHtml(r.inline)}</s>`; break;
      case "code": out += `<code>${esc(r.value)}</code>`; break;
      case "link": out += `<a href="${escAttr(r.href)}">${inlineHtml(r.inline)}</a>`; break;
      case "br": out += "<br>"; break;
      case "styled": out += `<span>${inlineHtml(r.inline)}</span>`; break; // named style — content only
    }
  }
  return out;
}

function itemHtml(item: ListItem): string {
  const task = item.task === null ? "" : `<input type="checkbox"${item.task ? " checked" : ""} disabled> `;
  // A single-paragraph item renders tight (inline directly in the <li>) —
  // the reading every Markdown renderer gives a simple list.
  const body =
    item.blocks.length === 1 && item.blocks[0].t === "paragraph"
      ? inlineHtml(item.blocks[0].inline)
      : blocksHtml(item.blocks);
  return `<li>${task}${body}</li>`;
}

/** The shared Block tree (md.ts) as semantic HTML. Exported for tests and for
 *  any tool that already holds parsed blocks. */
export function blocksHtml(blocks: readonly Block[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    switch (b.t) {
      case "heading": out.push(`<h${Math.min(b.level, 6)}>${inlineHtml(b.inline)}</h${Math.min(b.level, 6)}>`); break;
      case "paragraph": out.push(`<p>${inlineHtml(b.inline)}</p>`); break;
      case "code": out.push(`<pre><code${b.lang !== "" ? ` class="language-${escAttr(b.lang)}"` : ""}>${esc(b.text)}</code></pre>`); break;
      case "pre": out.push(`<pre>${inlineHtml(b.inline)}</pre>`); break;
      case "blockquote": out.push(`<blockquote>${blocksHtml(b.blocks)}</blockquote>`); break;
      case "list":
        out.push(
          b.ordered
            ? `<ol${b.start !== 1 ? ` start="${b.start}"` : ""}>${b.items.map(itemHtml).join("")}</ol>`
            : `<ul>${b.items.map(itemHtml).join("")}</ul>`
        );
        break;
      case "table": {
        const th = b.header.map((c, i) => `<th${b.align[i] ? ` align="${b.align[i]}"` : ""}>${inlineHtml(c)}</th>`).join("");
        const rows = b.rows
          .map((r) => `<tr>${r.map((c, i) => `<td${b.align[i] ? ` align="${b.align[i]}"` : ""}>${inlineHtml(c)}</td>`).join("")}</tr>`)
          .join("");
        out.push(`<table><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table>`);
        break;
      }
      case "rule": out.push("<hr>"); break;
    }
  }
  return out.join("\n");
}

// ── the settled tree, walked — class semantics only ─────────────────────────

/** Serialize a settled tree's content as HTML. The walk is document order
 *  (child order is paint order); `visible = false` subtrees are skipped; the
 *  content classes emit what their text MEANS; every other view is transparent
 *  structure (its children walk, it emits no wrapper). */
export function staticHtml(root: View, tenants?: ReadonlyMap<unknown, string>): string {
  const out: string[] = [];
  walk(root, out, classifyHeadings(root), tenants);
  return out.join("\n");
}

/** Heading inference from the SETTLED typography (2026-07-14 ruling, revising §5).
 *  A `Text` has no declared heading level — the source styles it large and bold,
 *  it doesn't say `# `. So to give a crawler real document structure in the
 *  static HTML, infer the level from the rendered type: a `Text` set
 *  LARGER than the body copy AND at a heading weight (semibold+) is a heading,
 *  its LEVEL by the rank of its size among the page's heading sizes (largest =
 *  h1). This is a proxy, not a contract — deliberately not controllable from
 *  Declare source — so it stays inside the extractor, off the language surface.
 *
 *  The BODY size is the size carrying the most text (length-weighted mode): body
 *  copy dominates, so it anchors the comparison robustly — and a Markdown's or
 *  HTMLText's words count toward it, because on a page whose prose is a rich-text
 *  flow they ARE the body copy. Two typographic signals decide a candidate,
 *  no more — bigger and bolder; a large-but-light LEAD paragraph stays a `<p>`.
 *
 *  Still a proxy, and still imperfect: a display SENTENCE set large and bold
 *  reads as a heading, because nothing in the settled tree separates it from a
 *  section title. What the proxy no longer does is call a bare figure or a glyph
 *  a heading (isHeadingNode), or hand out a second h1 to a headline split across
 *  two views. Those were not imperfect readings of prose — they put non-prose
 *  into the outline, and because the size census shares this predicate, each one
 *  also pushed every real heading below it down a level.
 *
 *  Markdown/HTMLText carry their OWN `#` headings, untouched. Byte-identical on
 *  every host: size and weight are SET attributes, never measured geometry. */
function classifyHeadings(root: View): (t: Text) => number | null {
  const charsBySize = new Map<number, number>();
  const headingSizeSet = new Set<number>();
  const scan = (v: View): void => {
    if (v.visible === false) return;
    // PROSE COUNTS TOWARD THE BODY SIZE (R1). A rich-text flow carries its own
    // `#` headings and is not a heading candidate — but its words are still the
    // document's body copy, and the census is what decides which size "body"
    // means. Skipping it entirely made a page whose prose is a Markdown or an
    // HTMLText report a body size drawn from nav and footer chrome, so a 15px
    // wordmark became the largest thing in the document and took the h1. Count
    // the flow's text at the flow's own size, then stop: its children are not
    // Text views to rank.
    if (isDocument(v)) {
      const html = htmlOf(v), words = html !== null ? plainTextOfHtml(html) : String((v as unknown as { text?: unknown }).text ?? "");
      const size = Number((v as unknown as { fontSize?: unknown }).fontSize) || 0;
      if (words !== "") charsBySize.set(size, (charsBySize.get(size) ?? 0) + words.length);
      return;
    }
    if ((v as View & { $native?: unknown }).$native != null || v instanceof Image) return;
    if (v instanceof Text) {
      if (v.text !== "") {
        charsBySize.set(v.fontSize, (charsBySize.get(v.fontSize) ?? 0) + v.text.length);
        if (isHeadingNode(v)) headingSizeSet.add(v.fontSize);
      }
      return;
    }
    for (const c of v.children) if (c instanceof View) scan(c);
  };
  scan(root);
  // Body copy dominates the character count — its size anchors the comparison.
  let bodySize = 0, mostChars = -1;
  for (const [size, chars] of charsBySize) if (chars > mostChars) { mostChars = chars; bodySize = size; }
  const headingSizes = [...headingSizeSet].filter((s) => s > bodySize).sort((a, b) => b - a);
  const levelOf = new Map<number, number>();
  headingSizes.forEach((size, i) => levelOf.set(size, Math.min(6, i + 1)));
  // ONE h1 PER DOCUMENT (R4). Levels are keyed by SIZE, so a headline split
  // across two views to carry two treatments — the common case, a line with a
  // gradient over a line without — resolved to two h1s. The walk is strict
  // document order and asks exactly once per Text, so demoting every level-1
  // after the first is deterministic and host-independent. A demotion, never a
  // suppression: the text stays a heading and no level is skipped.
  let usedH1 = false;
  return (t: Text) => {
    if (!isHeadingNode(t)) return null;
    const level = levelOf.get(t.fontSize) ?? null;
    if (level !== 1) return level;
    if (usedH1) return 2;
    usedH1 = true;
    return 1;
  };
}

/** A heading carries a heading WEIGHT (semibold+) and SAYS SOMETHING: at least
 *  one letter (R2), and not a bare figure with an optional unit (R3).
 *
 *  The weight-and-size proxy stands — the level still comes from the rendered
 *  type, and nothing here is controllable from Declare source. What these two
 *  gates remove is the class of node that was never prose at all: a sequence
 *  badge's "1", a stat's "494" or "112 KB", a decorative "→". They belong in
 *  `isHeadingNode` rather than at the emit site because the census reads the
 *  same predicate — a suppressed node that still joined the size ranking would
 *  push every real heading below it down a level, which is how a section title
 *  ended up an h5. A display figure IS still typographically a heading; it is
 *  excluded because a document outline made of numbers tells a reader nothing.
 *
 *  Known and accepted: a heading that is genuinely just a year ("2026") or a
 *  section mark ("§5") reads as a paragraph. So does a display sentence set
 *  large and bold, which remains indistinguishable from a section title in the
 *  settled tree — the proxy is still a proxy. */
const isHeadingNode = (t: Text): boolean =>
  weightNum(t) >= 600 && HAS_LETTER.test(t.text) && !BARE_FIGURE.test(t.text.trim());

/** The words an HTMLText shows, for the body-size census ONLY — tags dropped,
 *  entities left as written. It feeds a length, never the output, so an exact
 *  decode would change no decision; what matters is that it is deterministic on
 *  every host, which a regex over a SET attribute is. */
function plainTextOfHtml(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/** Any letter in any script — CJK, Cyrillic and Greek count, so this is not a
 *  Latin-only gate. */
const HAS_LETTER = /\p{L}/u;
/** A number, optionally with a short unit: "494", "0", "112 KB", "99%", "3.2x",
 *  "1,000,000". Anchored at both ends and the unit capped at three letters, so
 *  a heading carrying real words never matches. */
const BARE_FIGURE = /^[\p{Nd}][\p{Nd}.,\s]*(?:[%×x]|\p{L}{1,3})?$/u;
const weightNum = (t: Text): number => parseInt(cssWeight(t.fontWeight), 10) || 400;

/** The navigable target of an instance, or null. The compiler's link relation
 *  (§6) stamped `_navLink`: a literal href, or a read-path evaluated against the
 *  settled instance at t=0. An empty value → null (the value carries the
 *  conditionality — `openURL(this.link)` with `link = ""` links nothing). */
function navHref(v: View): string | null {
  // The LIVE `link` attribute wins (location.md §0.3): an authored link — a
  // literal, or a constraint's SETTLED value (the data tier: `link = { :to }`
  // over nav records) — is the ground truth; `_navLink` (the literal stamp +
  // the old handler inference) covers the un-migrated corpus.
  const live = (v as { link?: unknown }).link;
  if (typeof live === "string" && live !== "") return live;
  const link = (v as { $navLink?: LinkTarget }).$navLink;
  if (link === undefined) return null;
  if ("href" in link) return link.href || null;
  const c = compileExpr(link.read);
  if (!("fn" in c)) return null;
  let val: unknown;
  try {
    val = c.fn.call(v, (v as unknown as { parent: unknown }).parent, v);
  } catch {
    return null; // a null-value projection at t=0 — no anchor, as if empty
  }
  return typeof val === "string" && val !== "" ? val : null;
}

/** Whether `v` is an overlay — an instance of the library's `Floating` (a menu,
 *  a sheet, a popover, a dialog): a Declare class, so it is known by the name
 *  the program stamped on it, found up the instance's class chain. */
function isOverlay(v: View): boolean {
  // (a runtime that answers the class chain by name — the engine's views — is asked so)
  const asked = (v as unknown as { $descends?: (name: string) => boolean }).$descends;
  if (typeof asked === "function") return asked.call(v, "Floating");
  for (let c: unknown = (v as { constructor?: unknown }).constructor; typeof c === "function"; c = Object.getPrototypeOf(c)) {
    const d = Object.getOwnPropertyDescriptor(c, "name");
    if (d?.configurable === false && d.value === "Floating") return true;
  }
  return false;
}

/** A CLOSED OVERLAY'S LINKS. A menu or a sheet is one press from the page, and
 *  the destinations in it are the page's navigation as much as a link on the page
 *  is — a site's nav menu IS how its pages are reached. So a closed overlay
 *  contributes its links, each with its own text, as a `<nav>`; nothing else in
 *  it does, because what it shows when open is not the page's content. Only what
 *  the settled tree holds: an overlay that builds its rows when it opens has none
 *  to give, but a `Menu`, whose rows are records it holds while it is closed (`items`):
 *  each that names a `link` gives it. */
function overlayLinks(v: View, out: string[], headingOf: (t: Text) => number | null): void {
  const links: string[] = [];
  const scan = (n: View): void => {
    const href = navHref(n);
    if (href !== null) {
      const inner: string[] = [];
      emit(n, inner, headingOf);
      if (inner.length > 0) links.push(`<a href="${escAttr(href)}">${inner.join("\n")}</a>`);
      return;
    }
    if (n.visible === false && n !== v) return;
    for (const c of n.children) if (c instanceof View) scan(c);
  };
  scan(v);
  const rows = (items: unknown): void => {
    if (!Array.isArray(items)) return;
    for (const r of items as { label?: unknown; link?: unknown; submenu?: unknown; enabled?: unknown }[]) {
      if (r === null || typeof r !== "object" || r.enabled === false) continue;
      if (typeof r.link === "string" && r.link !== "" && typeof r.label === "string") links.push(`<a href="${escAttr(r.link)}"><p>${esc(r.label)}</p></a>`);
      rows(r.submenu);
    }
  };
  if (links.length === 0) rows((v as { items?: unknown }).items);
  if (links.length > 0) out.push(`<nav>${links.join("\n")}</nav>`);
}

function walk(v: View, out: string[], headingOf: (t: Text) => number | null, tenants?: ReadonlyMap<unknown, string>): void {
  if (v.visible === false) { if (isOverlay(v)) overlayLinks(v, out, headingOf); return; }
  // an island whose tenant program the crawl extracted (crawl.ts tenantsOf):
  // the tenant's content stands where the island stands
  const tenant = tenants?.get(v);
  if (tenant !== undefined) { if (tenant !== "") out.push(tenant); return; }
  const href = navHref(v);
  if (href === null) { emit(v, out, headingOf, tenants); return; }
  // A navigable subtree: wrap its content in a real <a href>. Skip an empty
  // one — an anchor with no text is noise in the static extraction.
  const inner: string[] = [];
  emit(v, inner, headingOf, tenants);
  if (inner.length === 0) return;
  out.push(`<a href="${escAttr(href)}">${inner.join("\n")}</a>`);
}

/** The class-semantics emission for one node (its content, or its children
 *  walked) — separated from `walk` so the anchor wrapping composes over it. */
function emit(v: View, out: string[], headingOf: (t: Text) => number | null, tenants?: ReadonlyMap<unknown, string>): void {
  if (isDocument(v)) {
    const html = htmlOf(v), text = String((v as unknown as { text?: unknown }).text ?? "");
    if (html !== null) { if (html !== "") out.push(blocksHtml(parseHtml(html, (v as unknown as { unsupported: never }).unsupported))); }
    else if (text !== "") out.push(blocksHtml(parseMd(text)));
    return;
  }
  if ((v as View & { $native?: unknown }).$native != null) return; // a field: the person's edit, not content
  if (v instanceof Text) {
    if (v.text !== "") {
      const lvl = headingOf(v);   // inferred from the settled type (large + bold)
      out.push(lvl !== null ? `<h${lvl}>${esc(v.text)}</h${lvl}>` : `<p>${esc(v.text)}</p>`);
    }
    return;
  }
  if (v instanceof Image) { if (v.source !== "") out.push(`<img src="${escAttr(v.source)}">`); return; }
  for (const c of v.children) if (c instanceof View) walk(c, out, headingOf, tenants);
}

// ── the extraction API ──────────────────────────────────────────────────────

export interface ExtractOptions extends CompileOptions {
  env?: Environment;
}

/** Extract from a compiled program (built with its links —
 *  programFromCompiled `links`): execute it to its t=0 snapshot and serialize. */
export function extractFromProgram(program: Program, env?: Environment): string {
  const app = settleHeadless(program, { env });
  try {
    return staticHtml(app);
  } finally {
    app.discard();
  }
}

export interface Extracted {
  /** The extracted HTML fragment, or null when the compile failed. */
  html: string | null;
  diagnostics: readonly Compiled["diagnostics"][number][];
  report: string;
}

/** The one-call form: compile a source through THE compiler API (typecheck
 *  and all), then extract. The dual-form rule holds — structured diagnostics
 *  plus the rendered report ride the result. */
export async function extractStatic(source: string, opts: ExtractOptions = {}): Promise<Extracted> {
  const compiled = await compile(source, opts);
  const built = await programFromCompiled(compiled, { links: true });
  return { html: built.program === null ? null : extractFromProgram(built.program, opts.env), diagnostics: built.diagnostics, report: built.report };
}

/** The fragment as a complete crawler-facing document (`?extract`, and the
 *  committed-page artifact), in the program's `language`. One shape on every host. */
export function crawlerDocument(html: string, title: string, language: string): string {
  // A well-formed document for a crawler — `<html lang>`/`<head>`/`<body>` and an
  // `<article>` around the content, so the content region is unambiguous and the
  // page validates. The content itself is the class-semantics HTML, headings
  // included: from Markdown `#`, or inferred from the settled typography for a
  // `Text` styled as a heading (capabilities.md §5). This is a static artifact —
  // crawlers want exactly this (static structure + static links, no JS to run).
  return `<!doctype html>
<!-- generated by Declare static extraction (docs/system-design/capabilities.md §5) — the program's content at its t=0 snapshot -->
<html${language === "" ? "" : ` lang="${escAttr(language)}"`}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
</head>
<body>
<article>
${html}
</article>
</body>
</html>
`;
}
