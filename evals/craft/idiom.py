#!/usr/bin/env python3
"""Idiom counts for a run's app, beside other runs': one markdown table for the report.
Counts, not verdicts — read the trend across runs and models, and the code behind a
number that moves. Each argument is a folder of the app's own source (no node_modules).

usage: idiom.py <label>=<app-dir> [<label>=<app-dir> ...]
  e.g. idiom.py "Venue 19"=evals/reports/2026-10-31-venue-run19 "Codex 1"=evals/reports/2026-10-31-venue-codex-run1/app"""
import os, re, sys

SKIP = {"node_modules", "dist", "build", ".vite", "drive", "tests", "logs"}
CODE = {".declare": "Declare", ".ts": "TS", ".tsx": "TS", ".js": "JS", ".jsx": "JS", ".mjs": None, ".swift": "Swift", ".css": "CSS"}

def files(root):
    for d, subs, fs in os.walk(root):
        subs[:] = [s for s in subs if s not in SKIP and not s.startswith(".")]
        for f in fs:
            lang = CODE.get(os.path.splitext(f)[1])
            if lang: yield os.path.join(d, f), lang

def code_lines(text):
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return [l for l in text.splitlines() if l.strip() and not l.strip().startswith("//")]

PRESETS = ["Theme", "SanFrancisco", "Cupertino", "Redmond", "MountainView", "Cupertino1984", "Cupertino2000", "Redmond2001"]

def theme_classes(text):
    """Every theme class: the presets, and any class extending one, down the chain (a brand's
    `class Fahrplan extends Brand`, where `Brand extends SanFrancisco`)."""
    found = set(PRESETS)
    while True:
        more = {m.group(1) for m in re.finditer(r"\bclass\s+(\w+)\s+extends\s+(\w+)\s*\[", text) if m.group(2) in found} - found
        if not more: return found
        found |= more

def theme_class_pattern(text):
    names = "|".join(sorted(theme_classes(text), key=len, reverse=True))
    return r"\bclass\s+\w+\s+extends\s+(?:" + names + r")\s*\["

def outside_themes(text):
    """The text with every theme declaration removed — the retired `theme Name [ … ]`, and a theme
    class (`class Brand extends SanFrancisco [ … ]`, any preset or Theme itself): literals there
    are the palette."""
    out, i = [], 0
    THEME = r"\btheme\s+\w+\s*\[|" + theme_class_pattern(text)
    for m in re.finditer(THEME, text):
        if m.start() < i: continue
        out.append(text[i:m.start()])
        depth, j = 0, m.end() - 1
        while j < len(text):
            depth += {"[": 1, "]": -1}.get(text[j], 0)
            j += 1
            if depth == 0: break
        i = j
    return "".join(out) + text[i:]

# a theme class's own setting by one of these names is a role under another name (the compiler's
# DECLARE4048 uses the same list)
ROLE_ALIASES = {"danger", "error", "destructive", "success", "positive", "warning", "caution", "hover", "hovered",
    "pressed", "selection", "selected", "muted", "textMuted", "faint", "textFaint", "fg", "foreground", "textColor",
    "bg", "background", "backgroundColor", "surface", "card", "cardColor", "border", "borderColor", "divider",
    "hairline", "link", "linkColor", "scrim", "primary"}

def theme_settings(text):
    """(own settings, duplicated roles) over every theme class: a setting of its own the class
    declares (`name: Type = …`), and those that duplicate a role by name or by holding the color
    the same class gives a role (`colorX = #hex`)."""
    own = dup = 0
    for m in re.finditer(theme_class_pattern(text), text):
        depth, j = 0, m.end() - 1
        while j < len(text):
            depth += {"[": 1, "]": -1}.get(text[j], 0)
            j += 1
            if depth == 0: break
        body = text[m.end():j]
        # the class's own level, not its modes: each State's brackets removed
        while (s := re.search(r"\w+\s*:\s*State\s*\[", body)) is not None:
            d, k = 0, s.end() - 1
            while k < len(body):
                d += {"[": 1, "]": -1}.get(body[k], 0); k += 1
                if d == 0: break
            body = body[:s.start()] + body[k:]
        roles = {h.upper() for h in re.findall(r"\bcolor[A-Z]\w*\s*=\s*(#[0-9A-Fa-f]{6})\b", body)}
        for name, value in re.findall(r"(?:^|[\s,\[])([a-z]\w*)\s*:\s*[A-Z][\w\[\]?]*\s*=\s*([^,\n\]]*)", body):
            own += 1
            hexes = re.findall(r"#[0-9A-Fa-f]{6}\b", value)
            if name in ROLE_ALIASES or (hexes and hexes[0].upper() in roles): dup += 1
    return own, dup

def count(root):
    by_lang, src = {}, {"Declare": "", "script": ""}
    for path, lang in files(root):
        lines = code_lines(open(path, errors="replace").read())
        n, b, long = by_lang.get(lang, (0, 0, 0))
        by_lang[lang] = (n + len(lines), b + sum(len(l) + 1 for l in lines), long + sum(len(l) > 150 for l in lines))
        src["Declare" if lang == "Declare" else "script"] += "\n".join(lines) + "\n"
    d, s = src["Declare"], src["script"]
    every = d + s
    return {
        "code": ", ".join(f"{n:,} lines {lang}" for lang, (n, _, _) in sorted(by_lang.items())) or "—",
        "bytes": f"{sum(b for _, b, _ in by_lang.values()) / 1024:.0f} KB",
        "lines over 150 characters": sum(l for _, _, l in by_lang.values()),
        "colour literals outside theme declarations": len(re.findall(r"#[0-9A-Fa-f]{6}\b|0x[0-9A-Fa-f]{6}\b", outside_themes(every))),
        "theme reads": len(re.findall(r'@theme\.\w|provided\("theme"\)', d)),
        "theme settings of its own": theme_settings(every)[0],
        "of those, roles under another name": theme_settings(every)[1],
        "States": len(re.findall(r"\bState\s*\[", d)),
        "visible switches (visible = { x == '…' })": len(re.findall(r"visible\s*=\s*\{\s*[\w.]+\s*===?\s*['\"]", d)),
        "branches on width or phone": len(re.findall(r"\b(?:app|parent)\.width\s*[<>]|\bapp\.(?:phone|narrow|wide|compact|mobile|small)\b\s*\?", d)),
        "flexes": len(re.findall(r"\bflexes\b", d)),
        "browser scripts (host = browser)": len(re.findall(r"host\s*=\s*\[?\s*browser", d)),
        "page lookups (document.querySelector…)": len(re.findall(r"document\.(?:body\.)?(?:querySelector(?:All)?|getElement(?:s?By\w+|ById)|elementsFromPoint|elementFromPoint|forms)\b", every)),
    }

runs = [a.split("=", 1) for a in sys.argv[1:] if "=" in a]
if not runs: sys.exit(__doc__)
cols = [(label, count(path)) for label, path in runs]
print("| | " + " | ".join(l for l, _ in cols) + " |")
print("|---|" + "---|" * len(cols))
for key in cols[0][1]:
    print(f"| {key} | " + " | ".join(str(c[key]) for _, c in cols) + " |")
