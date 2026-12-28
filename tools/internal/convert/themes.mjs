// convert/themes — rewrite a program written for 0.8 to the theme classes, styles as classes and
// the named values of this release (migration.md §2.3; a release note's change names it with
// `Convert: themes`). Pure: text in, text and what it left for a person out.
//
//   theme Brand [ accent = #C33, surface = #FFF7F5, muted = #9A7F7B ]
//     → class Brand extends SanFrancisco [ accent = #C33, colorSurface = #FFF7F5, muted: Color = #9A7F7B ]
//   theme = { app.dark ? SanFranciscoDark : SanFrancisco }
//     → theme = { look }, look: SanFrancisco [ appearance = { app.dark ? "dark" : "light" } ]
//   theme = { { ...(app.dark ? SanFranciscoDark : SanFrancisco), ...Tracker } }
//     → theme = { look }, look: Tracker [ appearance = { app.dark ? "dark" : "light" } ]   (Tracker extends SanFrancisco)
//   theme = { { ...provided("theme"), dialogWidth: 640 } }  → theme = { @theme.adjusted({ dialogWidth: 640 }) }
//   style Keyword [ fontWeight = bold ]  → class Keyword extends Style [ fontWeight = bold ], and keyword: Keyword [ ] on the App
//   provided("theme").textMuted → @theme.colorTextMuted ·  provided("x", d) → (@x ?? d)
//   cursor = "not-allowed" → cursor = notAllowed · pointerEvents = "none" → none · fontWeight = normal → regular
//
// What it cannot decide it leaves as written and reports with its line.

/** 0.8 token → its name now. A name not here kept its name. */
export const RENAMED = Object.freeze({
  background: "colorBackground", surface: "colorSurface", line: "colorLine",
  text: "colorText", textMuted: "colorTextMuted", textFaint: "colorTextFaint", linkColor: "colorLink",
  accentHovered: "colorAccentHovered", accentPressed: "colorAccentPressed", accentTextColor: "colorAccentText",
  control: "colorControl", controlHovered: "colorControlHovered", controlPressed: "colorControlPressed",
  controlSelected: "colorControlSelected", controlCornerRadius: "radiusM", error: "colorError",
  scrimFill: "colorScrim", scrimOpacity: "opacityScrim", disabledOpacity: "opacityDisabled",
  dragShadow: "shadowDrag", trackFill: "colorTrack",
  fieldCornerRadius: "textInputCornerRadius", fieldPadding: "textInputPadding",
  gridCellCornerRadius: "tableCellCornerRadius", gridFontSize: "tableFontSize", gridHeaderFontSize: "tableHeaderFontSize",
  gridHeaderHeight: "tableHeaderHeight", gridRowHeight: "tableRowHeight",
  menuTitleHighlightFill: "menuBarTitleHighlightFill", segmentDividerColor: "segmentedDividerColor",
  sliderHandleStyle: "sliderThumbStyle",
});
/** Read as a token, `accent` is the accent role now (`accent` itself is the theme's input, set, not read). */
const READ_AS = Object.freeze({ ...RENAMED, accent: "colorAccent" });
/** 0.8 tokens with no one-for-one successor: what to do instead. */
const BY_HAND = Object.freeze({
  focusAnimate: "focusRingStyle = \"rest\" where focusAnimate was false",
  focusSights: "focusRingStrokeStyle = \"sights\" where focusSights was true",
  searchFieldCornerRadius: "no setting: a search field is round; searchFieldFill and searchFieldStroke style it",
});
const PRESETS = ["SanFrancisco", "Cupertino", "Redmond", "MountainView"];
const DARK_TWIN = new RegExp(`^(${PRESETS.join("|")})Dark$`);
const RESERVED = new Set(["this", "parent", "classroot", "app"]);
const CURSOR_KEBAB = /^[a-z]+(-[a-z]+)+$/;
const camel = (k) => k.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const lowerFirst = (s) => s[0].toLowerCase() + s.slice(1);

// ── scanning ───────────────────────────────────────────────────────────────────────────────

function stringEnd(text, i) {
  const q = text[i];
  for (let j = i + 1; j < text.length; j++) { if (text[j] === "\\") { j++; continue; } if (text[j] === q) return j; }
  return text.length;
}
/** Just past the bracket closing the one at `open`, strings and comments skipped. */
function closeOf(text, open) {
  const pair = { "[": "]", "{": "}", "(": ")" };
  const stack = [pair[text[open]]];
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") { i = stringEnd(text, i); continue; }
    if (c === "/" && text[i + 1] === "/") { i = text.indexOf("\n", i); if (i < 0) return text.length; continue; }
    if (c === "/" && text[i + 1] === "*") { i = text.indexOf("*/", i + 2) + 1; if (i <= 0) return text.length; continue; }
    if (pair[c] !== undefined) stack.push(pair[c]);
    else if (c === stack[stack.length - 1]) { stack.pop(); if (stack.length === 0) return i + 1; }
  }
  return text.length;
}
/** A bracket body's top-level comma-separated items. */
function topLevelItems(body) {
  const items = []; let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"' || c === "'" || c === "`") { i = stringEnd(body, i); continue; }
    if (c === "/" && body[i + 1] === "/") { const e = body.indexOf("\n", i); i = e < 0 ? body.length : e; continue; }
    if (c === "/" && body[i + 1] === "*") { i = body.indexOf("*/", i + 2) + 1; continue; }
    if (c === "[" || c === "{" || c === "(") { i = closeOf(body, i) - 1; continue; }
    if (c === ",") { items.push(body.slice(start, i)); start = i + 1; }
  }
  items.push(body.slice(start));
  return items.filter((s) => s.trim() !== "");
}
/** The text with its comments blanked (same length), for finding declarations that are not in a comment. */
export function codeOnly(text) {
  let o = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") { const e = stringEnd(text, i); o += text.slice(i, e + 1); i = e; continue; }
    if (c === "/" && text[i + 1] === "/") { const e = text.indexOf("\n", i); const j = e < 0 ? text.length : e; o += " ".repeat(j - i); i = j - 1; continue; }
    if (c === "/" && text[i + 1] === "*") { const e = text.indexOf("*/", i + 2); const j = e < 0 ? text.length : e + 2; o += text.slice(i, j).replace(/[^\n]/g, " "); i = j - 1; continue; }
    o += c;
  }
  return o;
}
/** `rel` resolved against the folder of `from` ("a/b/c.declare", "../d.declare" → "a/d.declare"). */
function joinPath(from, rel) {
  const parts = from.split("/").slice(0, -1);
  for (const seg of rel.split("/")) { if (seg === "..") parts.pop(); else if (seg !== ".") parts.push(seg); }
  return parts.join("/");
}
const lineAt = (text, at) => text.slice(0, Math.max(0, at)).split("\n").length;

// ── values ─────────────────────────────────────────────────────────────────────────────────

function typeOf(v) {
  const s = v.replace(/\/\/[^\n]*/g, "").trim();
  if (/^(#|0x)[0-9A-Fa-f]{3,8}$/.test(s) || /^Color\./.test(s) || (/^[a-z]+$/.test(s) && !/^(true|false|null)$/.test(s))) return "Color";
  if (/^Gradient\./.test(s)) return "Fill";
  if (/^-?\d+(\.\d+)?$/.test(s)) return "number";
  if (/^"[^"]*"$/.test(s)) return "string";
  if (/^(true|false)$/.test(s)) return "boolean";
  if (s === "null") return "Color?";
  if (/^Shadow\(/.test(s)) return "Shadow";
  if (/^Stroke\(/.test(s)) return "Stroke";
  if (/^\[/.test(s)) {
    if (/^\[\s*((#|0x)[0-9A-Fa-f]{3,8}|[a-z]+)\s*(,\s*((#|0x)[0-9A-Fa-f]{3,8}|[a-z]+)\s*)*,?\s*\]$/.test(s)) return "Color[]";
    if (/^\[\s*-?\d/.test(s)) return "number[]";
    if (/^\[\s*"/.test(s)) return "string[]";
  }
  return "any";
}
function luminance(v) {
  const m = /^(?:#|0x)([0-9A-Fa-f]{6})/.exec((v ?? "").trim());
  if (m === null) return null;
  const n = parseInt(m[1], 16), ch = [n >> 16, (n >> 8) & 255, n & 255].map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

// ── theme records ──────────────────────────────────────────────────────────────────────────

/** Every `theme Name [ … ]`: its entries, each a setting the Theme has (`role`) or the record's own. */
function readRecords(text, known, note) {
  const out = new Map();
  for (const m of text.matchAll(/^theme\s+([A-Z]\w*)\s*\[/gm)) {
    const open = m.index + m[0].length - 1, end = closeOf(text, open);
    const entries = [];
    for (const raw of topLevelItems(text.slice(open + 1, end - 1))) {
      const lead = /^\s*((?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*)/.exec(raw)[1].trim();
      const kv = /^\s*(?:(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*)([a-zA-Z]\w*)\s*=\s*([\s\S]*?)\s*(\/\/[^\n]*)?\s*$/.exec(raw);
      if (kv === null) { note(open, `theme ${m[1]}: an entry not of the form name = value: ${raw.trim().slice(0, 50)}`); continue; }
      const [, key, value, trail = ""] = kv;
      if (BY_HAND[key] !== undefined) { entries.push({ byHand: true, key, value, lead, trail }); note(open, `theme ${m[1]}: ${key} — ${BY_HAND[key]}`); continue; }
      let name = RENAMED[key] ?? key;
      const role = known.has(name);
      if (!role && RESERVED.has(name)) name = name + "Value";
      entries.push({ key, name, role, value, lead, trail });
    }
    out.set(m[1], { start: m.index, end, entries });
  }
  return out;
}
const entryLine = (e, indent) => {
  const pre = e.lead ? `${indent}${e.lead.replace(/\n\s*/g, "\n" + indent)}\n` : "";
  const trail = e.trail ? `   ${e.trail}` : "";
  if (e.byHand) return `${pre}${indent}// ${e.key} = ${e.value}   — by hand: ${BY_HAND[e.key]}`;
  return `${pre}${indent}${e.role ? `${e.name} = ${e.value}` : `${e.name}: ${typeOf(e.value)} = ${e.value}`}${trail}`;
};
/** Comma-join member lines, the comma before any trailing comment, none after a comment-only line. */
function joinMembers(lines) {
  const real = lines.map((l, i) => (/^\s*\/\//.test(l.split("\n").pop()) ? -1 : i)).filter((i) => i >= 0);
  const last = real[real.length - 1];
  return lines.map((l, i) => (i === last || !real.includes(i) ? l : l.replace(/(\s*\/\/[^\n]*)?$/, (c) => "," + c))).join("\n");
}
/** A class from a record — with its dark twin's values (a light/dark pair) in a State, or, for a record
 *  0.8 layered over a preset in either mode (`both`), its roles repeated there, since they held in dark too. */
function recordClass(name, rec, base, { dark = null, both = false, darkOnly = false } = {}) {
  const members = [];
  const own = rec.entries.filter((e) => !e.role || e.byHand), roles = rec.entries.filter((e) => e.role && !e.byHand);
  const state = (entries, values) => `    ${lowerFirst(name)}Dark: State [ applied = { appearance == "dark" },\n${joinMembers(entries.map((e) => `        ${e.name} = ${values ? values(e) : e.value}`))}\n        ]`;
  if (darkOnly) {
    members.push(`    appearance = "dark"`, ...own.map((e) => entryLine(e, "    ")));
    if (roles.length) members.push(state(roles));
  } else {
    members.push(...rec.entries.map((e) => entryLine(e, "    ")));
    if (dark !== null) {
      const d = dark.entries.filter((e) => !e.byHand);
      const fresh = d.filter((e) => !e.role && !rec.entries.some((x) => x.name === e.name));
      members.push(...fresh.map((e) => entryLine(e, "    ")));
      if (d.length) members.push(state(d));
    } else if (both && roles.length) members.push(state(roles));
  }
  return `class ${name} extends ${base} [\n${joinMembers(members)}\n    ]`;
}

// ── which theme ───────────────────────────────────────────────────────────────────────────

/** Read a `theme =` value: its preset (with a dark-twin condition), its record or light/dark pair of
 *  records, a choice between two records, and fields laid over them; null when it is none of these. */
function readThemeValue(expr, records) {
  let e = expr.trim();
  if (/^\{[\s\S]*\}$/.test(e) && !/^\{\s*\.\.\./.test(e)) e = e.slice(1, -1).trim();
  // c ? ({ ...PresetDark, ...RecDark }) : ({ ...Preset, ...RecLight }) — a light/dark pair, each side layered
  const pair = /^([^?]+?)\?\s*\(?\s*(\{[\s\S]*?\})\s*\)?\s*:\s*\(?\s*(\{[\s\S]*\})\s*\)?$/.exec(e);
  if (pair !== null && /\.\.\./.test(pair[2]) && /\.\.\./.test(pair[3])) {
    const d = readThemeValue(pair[2], records), l = readThemeValue(pair[3], records);
    if (d && l && d.records.length <= 1 && l.records.length <= 1 && !d.fields.length && !l.fields.length && !d.exprs.length && !l.exprs.length && (d.preset ?? "SanFrancisco") === (l.preset ?? "SanFrancisco"))
      return { preset: l.preset, cond: pair[1].trim(), records: l.records, darkRecord: d.records[0] ?? null, fields: [], exprs: [], pick: null, adjust: false };
    return null;
  }
  const isPreset = (n) => PRESETS.includes(n) || DARK_TWIN.test(n);
  const tern = (s) => /^\(?\s*([^?()]+?)\s*\?\s*([A-Z]\w*)\s*:\s*([A-Z]\w*)\s*\)?$/.exec(s.trim());
  const parts = /^\{\s*\.\.\./.test(e) ? topLevelItems(e.slice(1, -1)) : [e];
  const v = { preset: null, cond: null, records: [], darkRecord: null, fields: [], exprs: [], pick: null, adjust: false };
  for (const p of parts) {
    const raw = p.trim(), s = raw.replace(/^\.\.\./, "");
    if (!raw.startsWith("...") && /^[a-zA-Z]\w*\s*:/.test(raw)) { v.fields.push(raw); continue; }
    const t = tern(s), one = /^([A-Z]\w*)$/.exec(s);
    if (one !== null && isPreset(one[1])) { const tw = DARK_TWIN.exec(one[1]); v.preset = tw ? tw[1] : one[1]; if (tw) v.cond = "true"; continue; }
    if (one !== null && records.has(one[1])) { v.records.push(one[1]); continue; }
    if (raw.startsWith("...") && /^[a-z][\w.]*(\([^()]*\))?$/.test(s) && !/^provided/.test(s)) { v.exprs.push(s); continue; }   // ...app.fingerSizes
    if (t !== null && isPreset(t[2]) && isPreset(t[3]) && DARK_TWIN.exec(t[2])?.[1] === t[3]) { v.preset = t[3]; v.cond = t[1]; continue; }
    if (t !== null && records.has(t[2]) && records.has(t[3])) {
      if (v.cond !== null && v.cond.trim() === t[1].trim()) { v.darkRecord = t[2]; v.records.push(t[3]); continue; }
      v.pick = { cond: t[1], a: t[2], b: t[3] }; continue;
    }
    if (/^provided\("theme"\)$/.test(s)) { v.adjust = true; continue; }
    return null;
  }
  return v;
}

// ── the rewrite ───────────────────────────────────────────────────────────────────────────

/** The `theme =` sites of one file, each with its value read. */
function themeSites(text, records) {
  const sites = [];
  for (const m of text.matchAll(/(?<![\w.])theme\s*=\s*/g)) {
    const at = m.index + m[0].length;
    let end;
    if (text[at] === "{") end = closeOf(text, at);
    else { const id = /^[A-Z]\w*/.exec(text.slice(at)); if (id === null) continue; end = at + id[0].length; }
    const expr = text.slice(at, end);
    sites.push({ start: m.index, at, end, expr, v: readThemeValue(text[at] === "{" ? expr.slice(1, -1) : expr, records) });
  }
  return sites;
}

/** Convert a whole program: `files` maps each of its own files to its text. Records, styles and
 *  the names they read under are gathered across every file first, since one file often declares
 *  what another reads. Returns { files: Map(path → text), notes: [{ file, line, what }] }. */
export function convertProgram(files, known, nullable = new Set()) {
  const notes = [];
  const noteIn = (file, text) => (at, what) => notes.push({ file, line: lineAt(text, at), what });
  // gather
  const records = new Map(), styles = new Map(), typeNames = new Set();
  for (const [f, text] of files) {
    for (const [n, r] of readRecords(text, known, noteIn(f, text))) records.set(n, { ...r, file: f });
    for (const m of text.matchAll(/^style\s+([A-Za-z]\w*)\s*\[/gm)) styles.set(m[1], { file: f, at: m.index });
    for (const m of text.matchAll(/^(?:class|schema)\s+([A-Z]\w*)/gm)) typeNames.add(m[1]);
  }
  const recName = new Map([...records.keys()].map((n) => [n, typeNames.has(n) ? `${n}Theme` : n]));
  const ownRenamed = new Map();
  for (const r of records.values()) for (const e of r.entries) if (!e.role && !e.byHand && e.name !== (RENAMED[e.key] ?? e.key)) ownRenamed.set(e.key, e.name);
  const sitesOf = new Map([...files].map(([f, text]) => [f, themeSites(text, records)]));
  // how each record is worn: its base (the preset or the record layered under it), its mode, its dark twin
  const use = new Map();
  for (const sites of sitesOf.values()) for (const s of sites) {
    const v = s.v; if (v === null) continue;
    v.records.forEach((r, k) => use.set(r, { alwaysDark: v.cond === "true", base: k === 0 ? v.preset ?? "SanFrancisco" : recName.get(v.records[k - 1]), both: v.cond !== null && v.cond !== "true" && v.darkRecord === null, dark: k === v.records.length - 1 ? v.darkRecord : null, worn: true }));
    if (v.pick) for (const r of [v.pick.a, v.pick.b]) if (!use.has(r)) use.set(r, { base: v.preset ?? "SanFrancisco", worn: true });
  }
  const twinOf = new Map([...use].filter(([, u]) => u.dark).map(([n, u]) => [u.dark, n]));
  // a record never worn as a theme but read by name (`Faces.helvetica`) is a plain object: a Node class with an instance on the App
  const constants = [...records.keys()].filter((n) => !use.has(n) && !twinOf.has(n) && [...files.values()].some((t) => new RegExp(`(?<![\\w.])${n}(?![\\w\\[])(?!\\s*\\[)`).test(codeOnly(t).replace(new RegExp(`^theme\\s+${n}\\b`, "m"), ""))));
  const instanceOf = (n) => lowerFirst(n) === n ? n + "Style" : lowerFirst(n);
  const appFiles = new Set([...files].filter(([, t]) => /^App\s*\[/m.test(codeOnly(t))).map(([f]) => f));

  // the files an App's program reaches through its includes (paths as the map's keys spell them)
  const reach = (root) => {
    const seen = new Set(); const visit = (f) => {
      if (seen.has(f) || !files.has(f)) return; seen.add(f);
      for (const m of codeOnly(files.get(f)).matchAll(/include\s*\[([^\]]*)\]/g)) for (const x of m[1].matchAll(/"([^"]+)"/g)) visit(joinPath(f, x[1]));
    };
    visit(root); return seen;
  };
  const out = new Map();
  for (const [f, text] of files) {
    const note = noteIn(f, text);
    const edits = [];
    for (const [n, r] of records) {
      if (r.file !== f) continue;
      if (twinOf.has(n)) { edits.push({ from: r.start, to: r.end, with: `// (theme ${n}: now the dark State of ${recName.get(twinOf.get(n))})` }); continue; }
      if (constants.includes(n)) {
        edits.push({ from: r.start, to: r.end, with: `class ${recName.get(n)} extends Node [\n${joinMembers(r.entries.map((e) => entryLine({ ...e, name: RESERVED.has(e.key) ? e.key + "Value" : e.key, role: false }, "    ")))}\n    ]` });
        note(r.start, `theme ${n} is read as data, not worn as a theme: now a Node class with an instance on the App (app.${lowerFirst(recName.get(n))}), its keys unchanged; a place typed Theme that holds it needs its own type`);
        continue;
      }
      const u = use.get(n) ?? { base: "SanFrancisco" };
      if (!use.has(n)) note(r.start, `theme ${n}: not worn anywhere this program says; made a class of SanFrancisco`);
      const ground = r.entries.find((e) => e.name === "colorBackground") ?? r.entries.find((e) => e.name === "colorSurface");
      const darkOnly = u.alwaysDark === true || (!u.both && !u.dark && ground !== undefined && (luminance(ground.value) ?? 1) < 0.2);
      edits.push({ from: r.start, to: r.end, with: recordClass(recName.get(n), r, u.base, { dark: u.dark ? records.get(u.dark) : null, both: u.both, darkOnly }) });
    }
    for (const s of sitesOf.get(f)) {
      const v = s.v;
      if (v === null) {
        if (!/provided\("theme"\)/.test(s.expr)) note(s.at, `theme = ${s.expr.slice(0, 70).replace(/\s+/g, " ")} — provide an instance of a theme class by hand`);
        continue;
      }
      if (v.adjust) continue;
      const mode = v.cond === null ? "" : v.cond === "true" ? `appearance = "dark" ` : `appearance = { ${v.cond.trim()} ? "dark" : "light" } `;
      const adj = [...(v.fields.length ? [`{ ${v.fields.map((x) => x.replace(/^([a-zA-Z]\w*)/, (k) => RENAMED[k] ?? k)).join(", ")} }`] : []), ...v.exprs];
      const fields = adj.map((a) => `.adjusted(${a})`).join("");
      let rep;
      if (v.pick) {
        const ia = lowerFirst(recName.get(v.pick.a)) + "Theme", ib = lowerFirst(recName.get(v.pick.b)) + "Theme";
        rep = `theme = { (${v.pick.cond.trim()} ? ${ia} : ${ib})${fields} }, ${ia}: ${recName.get(v.pick.a)} [ ${mode}], ${ib}: ${recName.get(v.pick.b)} [ ${mode}]`;
      } else {
        const top = v.records.length ? recName.get(v.records[v.records.length - 1]) : v.preset ?? "SanFrancisco";
        rep = `theme = { look${fields} }, look: ${top} [ ${mode}]`;
      }
      edits.push({ from: s.start, to: s.end, with: rep });
    }
    for (const [n, st] of styles) if (st.file === f) edits.push({ from: st.at, to: st.at + /^style\s+\w+\s*\[/.exec(text.slice(st.at))[0].length, with: `class ${n} extends Style [` });
    let o = text;
    for (const e of edits.sort((a, b) => b.from - a.from)) o = o.slice(0, e.from) + e.with + o.slice(e.to);
    // the App holds the instances: each style's, and each constant record's
    const mine = appFiles.has(f) ? reach(f) : null;
    const myStyles = mine ? [...styles].filter(([, st]) => mine.has(st.file)).map(([s]) => s) : [];
    const myConsts = mine ? constants.filter((c) => mine.has(records.get(c).file)) : [];
    if (appFiles.has(f) && (myStyles.length || myConsts.length)) {
      const decl = [...myStyles.map((s) => `${instanceOf(s)}: ${s} [ ]`), ...myConsts.map((c) => `${lowerFirst(recName.get(c))}: ${recName.get(c)} [ ]`)].join(", ");
      const app = /^App\s*\[/m.exec(codeOnly(o));
      o = o.slice(0, app.index + app[0].length) + ` ${decl},` + o.slice(app.index + app[0].length);
    } else if (appFiles.size === 0 && (styles.size || constants.length) && f === [...files.keys()][0]) note(0, `give the App an instance of each style and record it reads: ${[...styles.keys(), ...constants].join(", ")}`);
    // reads of a constant record and of a style as a value: through the App's instance
    for (const c of constants) o = o.replace(new RegExp(`(?<![\\w"'])(?<!(?:^|[^.])\\.)${c}(?![\\w"'])(?!\\s*(?:\\[|extends))`, "g"), (m, at, whole) => (/(class|extends)\s*$/.test(whole.slice(Math.max(0, at - 10), at)) ? m : `app.${lowerFirst(recName.get(c))}`));
    for (const s of styles.keys()) {
      o = o.replace(/\btextStyles\s*=\s*\{\s*\{\s*([A-Za-z_][\w\s,]*)\}\s*\}\s*,?[ \t]*\n?/g, (all, list) => (list.split(",").every((x) => styles.has(x.trim()) || x.trim() === "") ? "" : all));
      o = o.replace(new RegExp(`(?<![\\w.'"<\\-])${s}(?![\\w'"\\-])(?!\\s*(?:\\[|extends))`, "g"), (m, at, whole) => (/^\s*(class|extends)\s*$/.test(whole.slice(Math.max(0, at - 10), at)) ? m : `app.${instanceOf(s)}`));
    }
    out.set(f, rewriteBodies(o, known, nullable, ownRenamed, note, text));
  }
  return { files: out, notes };
}

/** One file: what a single file can say on its own (no other file to consult). */
export function convertThemes(text, known, nullable = new Set()) {
  const r = convertProgram(new Map([["file", text]]), known, nullable);
  return { text: r.files.get("file"), notes: r.notes };
}

/** The expression-level rewrites: adjustments, named values, reads, fallbacks. */
function rewriteBodies(o, known, nullable, ownRenamed, note, text) {
  // a part of the app adjusted: { ...provided("theme"), k: v } → @theme.adjusted({ k: v })
  for (let m; (m = /\{\s*\.\.\.provided\("theme"\)\s*,/.exec(o)) !== null;) {
    const end = closeOf(o, m.index);
    const fields = o.slice(m.index + m[0].length, end - 1).trim().replace(/,\s*$/, "").replace(/(^|,\s*)([a-zA-Z]\w*)(\s*:)/g, (s, pre, k, c) => pre + (RENAMED[k] ?? k) + c);
    o = o.slice(0, m.index) + `@theme.adjusted({ ${fields} })` + o.slice(end);
  }
  o = o.replace(/\{\s*(@theme\.adjusted\(\{[^{}]*\}\))\s*\}/g, "$1");   // { @theme.adjusted(…) } inside a brace: one brace is enough
  // named values
  o = o.replace(/\bpointerEvents(\s*)=(\s*)"(none|auto)"/g, "pointerEvents$1=$2$3");
  o = o.replace(/\bcursor(\s*)=(\s*)"([a-z-]+)"/g, (s, a, b, k) => `cursor${a}=${b}${camel(k)}`);
  o = o.replace(/^.*\bcursor\b.*$/gm, (line) => line.replace(/"([a-z]+(?:-[a-z]+)+)"/g, (s, k) => (CURSOR_KEBAB.test(k) ? `"${camel(k)}"` : s)).replace(/(\?\s*|:\s*)""(?=\s*[:}),])/g, '$1"inherit"'));
  for (let m, from = 0; (m = /\bcursor\s*=\s*\{/.exec(o.slice(from))) !== null;) {
    const open = from + m.index + m[0].length - 1, end = closeOf(o, open);
    o = o.slice(0, open) + o.slice(open, end).replace(/""/g, '"inherit"') + o.slice(end); from = end;
  }
  o = o.replace(/\bfontWeight(\s*)=(\s*)normal\b/g, "fontWeight$1=$2regular");
  o = o.replace(/^.*\bfontWeight\b.*$/gm, (line) => line.replace(/"normal"/g, '"regular"'));
  o = o.replace(/\bpurpose(\s*)=(\s*)"?tel"?(?=[\s,\]])/g, "purpose$1=$2phone");
  o = o.replace(/\bdirection(\s*)=(\s*)"?rtl"?(?=[\s,\]])/g, "direction$1=$2rightToLeft").replace(/\bdirection(\s*)=(\s*)"?ltr"?(?=[\s,\]])/g, "direction$1=$2leftToRight");
  o = o.replace(/\btextTransform(\s*)=(\s*)"?capitalize"?(?=[\s,\]])/g, "textTransform$1=$2capitalizeWords");
  // reads
  const readName = (k) => ownRenamed.get(k) ?? READ_AS[k] ?? k;
  o = o.replace(/(?<![\w$.])provided\(\s*"theme"\s*\)\s*\??\.([a-zA-Z]\w*)/g, (s, k) => {
    if (BY_HAND[k] !== undefined) note(text.indexOf(s), `provided("theme").${k} — ${BY_HAND[k]}`);
    return `@theme.${readName(k)}`;
  });
  o = o.replace(/(?<![\w$.])provided\(\s*"theme"\s*\)\s*\[\s*"(\w+)"\s*\]/g, (s, k) => `@theme.${readName(k)}`);
  o = o.replace(/(?<![\w$.])provided\(\s*"(\w+)"\s*,\s*([^()]*?(?:\([^()]*\))?[^()]*?)\)/g, (s, n, d) => `(@${n} ?? ${d.trim()})`);
  o = o.replace(/(?<![\w$.])provided\(\s*"(\w+)"\s*\)/g, "@$1");
  for (const [k, n] of ownRenamed) o = o.replace(new RegExp(`@theme\\.${k}\\b`, "g"), `@theme.${n}`);
  o = o.replace(/\b(const|let)\s+(\w+)\s*=\s*@theme\b(?![.\w])([^\n]*\n(?:(?![ \t]{0,8}\}\s*,?\s*$)[^\n]*\n)*)/gm, (s, kw, v, rest) =>
    `${kw} ${v} = @theme` + rest.replace(new RegExp(`\\b${v}\\.([a-zA-Z]\\w*)`, "g"), (x, k) => `${v}.${readName(k)}`));
  o = o.replace(/(^|[^.\w@$"'])theme\.([a-z]\w*)/g, (s, pre, k) => `${pre}@theme.${readName(k)}`);
  o = o.replace(/@theme\.(\w+)\s*\?\?\s*(\([^()]*\)|@theme\.\w+|-?0x[0-9A-Fa-f]+|#[0-9A-Fa-f]{3,8}|-?\d+(?:\.\d+)?|"[^"\n]*"|true|false|null|[A-Za-z_][\w.]*)/g,
    (s, k) => (known.has(k) && !nullable.has(k) ? `@theme.${k}` : s));
  o = o.replace(/(=\s*)\((@\w+ \?\? [^()\n]*?)\)(\s*[,\]\n])/g, "$1{ $2 }$3").replace(/\{\s*\((@\w+ \?\? [^()\n]*?)\)\s*\}/g, "{ $1 }");
  // what only a person can decide
  for (const m of codeOnly(o).matchAll(new RegExp(`(?<![\\w.])(${PRESETS.join("|")})(Dark)?\\.([a-zA-Z]\\w*)`, "g"))) note(0, `${m[0]}: a preset is a class now; read the value from the theme in force (@theme.${READ_AS[m[3]] ?? m[3]}) or from an instance of ${m[1]}`);
  for (const m of o.matchAll(/(?<![\w$.`"])provided\(/g)) note(0, `provided(…) left: ${o.slice(m.index, m.index + 50).split("\n")[0]}`);
  const windowish = new Set(["Window"]);
  for (let grew = true; grew;) { grew = false; for (const m of o.matchAll(/^class\s+(\w+)\s+extends\s+(\w+)/gm)) if (windowish.has(m[2]) && !windowish.has(m[1])) { windowish.add(m[1]); grew = true; } }
  for (const m of o.matchAll(/^class\s+(\w+)\s+extends\s+(\w+)\s*\[/gm)) {
    if (!windowish.has(m[1])) continue;
    const body = o.slice(m.index, closeOf(o, m.index + m[0].length - 1));
    for (const a of ["active", "zoomed", "minimizable", "zoomable", "escapeCloses"]) if (new RegExp(`^\\s+${a}\\s*:`, "m").test(body))
      note(Math.max(0, text.indexOf(`class ${m[1]} `)), `${m[1]} declares '${a}', which Window has now: set it (${a} = …) to drive the window's own, or rename yours`);
  }
  return o;
}

/** The current Theme's settings, and those typed nullable, from theme.declare's text. */
export function themeSettings(themeSource) {
  const known = new Set(), nullable = new Set();
  for (const m of themeSource.matchAll(/^ {4}([a-zA-Z]\w*)\s*:\s*([^=,\n]+?)\s*=/gm)) { known.add(m[1]); if (/\?\s*$/.test(m[2])) nullable.add(m[1]); }
  return { known, nullable };
}
