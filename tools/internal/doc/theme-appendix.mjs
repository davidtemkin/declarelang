#!/usr/bin/env node
// tools/internal/doc/theme-appendix.mjs — the guide's Theme settings page: every setting the
// base Theme declares, grouped as theme.declare groups them, with its type, its default and the
// note written beside it. Written between the page's markers, so the page and the theme never
// disagree:
//
//   node tools/internal/doc/theme-appendix.mjs           rewrite the appendix
//   node tools/internal/doc/theme-appendix.mjs --check   exit 1 if it is stale
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const THEME = path.join(ROOT, "library/themes/theme.declare");
const CHAPTER = path.join(ROOT, "docs/guide/32-theme-settings.md");
const BEGIN = "<!-- theme-settings:begin -->", END = "<!-- theme-settings:end -->";

const src = readFileSync(THEME, "utf8");
const body = src.slice(src.indexOf("class Theme extends Node ["));
const lines = body.split("\n");

// the groups: a `// ── name ───` line opens one; the theme's modes (its States) end the list
const groups = [];
let group = null;
for (const line of lines) {
  const head = line.match(/^ {4}\/\/ ── (.+?) ─+\s*$/);
  if (head) { group = { name: head[1].trim(), rows: [] }; groups.push(group); continue; }
  if (/^ {4}[a-zA-Z]+: State \[/.test(line)) break;
  const m = line.match(/^ {4}([a-zA-Z][A-Za-z0-9]*)\s*:\s*(.+?)\s*=\s*(.*?),?\s*(?:\/\/\s*(.*))?$/);
  if (!m || group === null) continue;
  const [, name, type, def, note] = m;
  if (/\bState\b/.test(type)) continue;
  group.rows.push({ name, type: type.trim(), def: def.replace(/,\s*$/, "").trim(), note: (note ?? "").trim() });
}

const cell = (s) => s.replace(/\|/g, "\\|");
const shortDefault = (d) => {
  const t = d.replace(/^\{\s*|\s*\}$/g, (x) => x).trim();
  return t.length > 32 ? t.slice(0, 30).trimEnd() + "…" : t;
};
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const out = [BEGIN, "",
  "Generated from `library/themes/theme.declare` by `tools/internal/doc/theme-appendix.mjs`. A default",
  "in braces is derived from other settings, so it follows them in every mode. Each preset sets its own",
  "values for many of these; `npx declare-help <Preset>` lists a preset's, and `npx declare-help Theme`",
  "gives each setting's type.",
  ""];
for (const g of groups) {
  if (g.rows.length === 0) continue;
  out.push(`### ${capital(g.name)}`, "", "| Setting | What it is | Default |", "|---|---|---|");
  for (const r of g.rows) out.push(`| \`${r.name}\` | ${cell(capital(r.note))} | ${cell("`" + shortDefault(r.def) + "`")} |`);
  out.push("");
}
out.push(END);
const appendix = out.join("\n");

const chapter = readFileSync(CHAPTER, "utf8");
const i = chapter.indexOf(BEGIN), j = chapter.indexOf(END);
if (i < 0 || j < 0) { console.error(`theme-appendix: ${path.relative(ROOT, CHAPTER)} has no ${BEGIN} … ${END} markers`); process.exit(1); }
const next = chapter.slice(0, i) + appendix + chapter.slice(j + END.length);
if (process.argv.includes("--check")) {
  if (next !== chapter) { console.error("theme-appendix: the appendix is stale — run node tools/internal/doc/theme-appendix.mjs"); process.exit(1); }
  process.exit(0);
}
writeFileSync(CHAPTER, next);
const count = groups.reduce((n, g) => n + g.rows.length, 0);
console.log(`theme-appendix: ${count} settings in ${groups.filter((g) => g.rows.length).length} groups`);
