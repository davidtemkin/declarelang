// package-mac — one Declare program as a Mac application (declarec <app> --platform=mac).
//
//   Calendar.app/Contents/
//     MacOS/Calendar            the Mac host, the same native program for every app (mac-host/), universal
//     Resources/mac-env.js      its environment
//     Resources/declare-mac.js  the runtime, the program and its bodies as functions (declarec buildProduction)
//     Resources/app/            what the program reads: its folder, its islands' programs, the files it ships
//     Resources/AppIcon.icns
//     Info.plist                from platforms/app.json, then platforms/mac/Info.plist over it
//
// No project and no compile per app: the host is built once per Declare tree and copied. The host knows it
// is such an app by its Info.plist's DeclareProgram (Packaged.swift), and then runs that and nothing else.
//
// WHAT THE DEVELOPER WRITES, all of it optional, beside the program:
//     platforms/app.json                what is true of the app everywhere, and "mac": { … } for what is not
//     platforms/icon.png                one large square picture (1024 × 1024)
//     platforms/mac/Info.plist          any key of Apple's, over what is written here
//     platforms/mac/entitlements.plist  more entitlements
//     platforms/mac/icon.icns           in place of icon.png

import { buildProduction, copyAssets } from "../declarec.mjs";
import { DECLARE_DIR, runDir } from "./scratch.mjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const MAC = path.join(DECLARE_DIR, "mac-host");
const CATEGORIES = ["business", "developer-tools", "education", "entertainment", "finance", "games", "graphics-design", "healthcare-fitness", "lifestyle", "medical", "music", "news", "photography", "productivity", "reference", "social-networking", "sports", "travel", "utilities", "video", "weather"];
const KNOWN = { name: "string", identifier: "string", version: "string", build: "number", copyright: "string", category: "string", window: "object", minimumSystemVersion: "string" };
const PLATFORMS = ["mac", "web", "ios", "android", "windows", "linux"];
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...o });
class Refused extends Error {}
const refuse = (m) => { throw new Refused(m); };

/** The app's facts for one platform: platforms/app.json with that platform's own over it. Each is checked:
 *  a name it does not know is said, not passed over. */
export function appFacts(srcDir, platform) {
  const file = path.join(srcDir, "platforms/app.json");
  if (!existsSync(file)) return {};
  let all; try { all = JSON.parse(readFileSync(file, "utf8")); } catch (e) { refuse(`platforms/app.json is not JSON: ${e.message}`); }
  const check = (o, where) => { for (const [k, v] of Object.entries(o)) {
    if (where === "" && PLATFORMS.includes(k)) { if (typeof v !== "object" || v === null) refuse(`platforms/app.json: "${k}" takes { … }, what differs on that platform`); check(v, k + "."); continue; }
    if (!(k in KNOWN)) refuse(`platforms/app.json: no "${where}${k}" — it takes ${Object.keys(KNOWN).join(", ")}, and ${PLATFORMS.join(", ")} for what differs there` + (platform === "mac" ? " (another of Apple's keys goes in platforms/mac/Info.plist)" : ""));
    if (typeof v !== KNOWN[k]) refuse(`platforms/app.json: "${where}${k}" is a ${KNOWN[k]}`); } };
  check(all, "");
  const { [platform]: own = {}, ...rest } = all; for (const p of PLATFORMS) delete rest[p];
  return { ...rest, ...own };
}

/** The Mac host for both kinds of Mac, built when its sources have changed since. */
function host(say) {
  const sources = []; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith(".")) continue; const p = path.join(d, e.name); e.isDirectory() ? walk(p) : sources.push(p); } };
  // the reactive kernel, the C source the browsers run, linked in (mac-host/build.sh does the same)
  const K = path.join(MAC, "Sources/DeclareKernel"); mkdirSync(path.join(K, "include"), { recursive: true });
  for (const [from, to] of [["src/kernel.c", "kernel.c"], ["src/kernel_jsc.c", "kernel_jsc.c"], ["include/declare_kernel.h", "include/declare_kernel.h"], ["include/declare_kernel_jsc.h", "include/declare_kernel_jsc.h"]]) {
    const a = readFileSync(path.join(DECLARE_DIR, "kernel", from)), at = path.join(K, to); if (!existsSync(at) || !readFileSync(at).equals(a)) writeFileSync(at, a); }
  walk(path.join(MAC, "Sources")); sources.push(path.join(MAC, "Package.swift"));
  const h = createHash("sha256"); for (const f of sources.sort()) h.update(path.relative(MAC, f)).update(readFileSync(f));
  const key = h.digest("hex").slice(0, 16), dir = path.join(MAC, ".build/apps"), out = path.join(dir, "host-" + key);
  if (existsSync(out)) return out;
  say("  building the Mac host, once for this version of Declare (a minute or two)");
  mkdirSync(dir, { recursive: true });
  const made = ["arm64", "x86_64"].map((a) => { const args = ["build", "-c", "release", "--triple", `${a}-apple-macosx14.0`, "--scratch-path", path.join(MAC, ".build/apps", a)];
    try { run("swift", args, { cwd: MAC, maxBuffer: 1 << 28 }); } catch (e) { refuse(`the Mac host did not build for ${a}:\n${String(e.stdout ?? "").split("\n").filter((l) => /error/.test(l)).slice(0, 6).join("\n") || e.message}`); }
    return path.join(run("swift", [...args, "--show-bin-path"], { cwd: MAC }).trim(), "DeclareMac"); });
  run("lipo", ["-create", ...made, "-output", out + ".part"]); run("strip", ["-x", out + ".part"]); renameSync(out + ".part", out);
  return out;
}

/** icon.png at every size the system asks for, as one .icns. */
function icon(png, to) {
  const info = run("sips", ["-g", "pixelWidth", "-g", "pixelHeight", png]), [w, h] = [/pixelWidth: (\d+)/, /pixelHeight: (\d+)/].map((r) => Number(r.exec(info)?.[1]));
  if (w !== h) refuse(`platforms/icon.png is ${w} × ${h}: an icon is square, 1024 × 1024`);
  if (w < 512) refuse(`platforms/icon.png is ${w} × ${h}: too small to be shown large, make it 1024 × 1024`);
  const set = path.join(runDir("declare-icon-"), "AppIcon.iconset"); mkdirSync(set);
  for (const s of [16, 32, 128, 256, 512]) for (const k of [1, 2]) run("sips", ["-z", String(s * k), String(s * k), png, "--out", path.join(set, `icon_${s}x${s}${k === 2 ? "@2x" : ""}.png`)]);
  run("iconutil", ["-c", "icns", set, "-o", to]);
}

const plistJSON = (file) => { try { return JSON.parse(run("plutil", ["-convert", "json", "-o", "-", file])); } catch (e) { refuse(`${path.basename(path.dirname(file))}/${path.basename(file)} is not a property list: ${String(e.stderr ?? e.message).trim()}`); } };
const writePlist = (o, file) => { writeFileSync(file, JSON.stringify(o)); run("plutil", ["-convert", "xml1", file]); };
/** A size or minimum the program's App states as a plain number. */
const literal = (program, attr) => { const v = program.root?.attrs?.find?.((a) => a.name === attr)?.value; const n = typeof v === "number" ? v : v?.kind === "number" || v?.kind === "value" ? v.value : undefined; return typeof n === "number" && n > 0 ? n : undefined; };
const words = (s) => s.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Build `<outDir>/<Name>.app`. Answers { ok, app, … }, or { ok: false, report }. */
export async function packageMac({ source, name, srcDir, outDir, sign = "-", testable = false, say = () => {} }) {
  if (process.platform !== "darwin") return { ok: false, report: "declarec: a Mac app is built on a Mac (it needs Apple's command line tools)" };
  try {
    const facts = appFacts(srcDir, "mac"), out = await buildProduction(source, { name, originDir: srcDir, platform: "mac" });
    if (!out.ok) return { ok: false, report: out.report || out.errors.map((e) => e.message).join("\n") };
    const title = facts.name ?? words(name);
    if (/[/:\n]/.test(title)) refuse(`platforms/app.json: "name" is a file's name on the Mac, and cannot hold / or :`);
    const id = facts.identifier ?? "declare.app." + name.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(id)) refuse(`platforms/app.json: "identifier" is a name in reverse, as com.example.calendar: letters, digits, - and .`);
    if (facts.version !== undefined && !/^\d+(\.\d+){0,2}$/.test(facts.version)) refuse(`platforms/app.json: "version" is up to three numbers, as 1.2.0`);
    const category = facts.category === undefined ? undefined : facts.category.startsWith("public.") ? facts.category : CATEGORIES.includes(facts.category) ? "public.app-category." + facts.category : refuse(`platforms/app.json: no category "${facts.category}" — one of ${CATEGORIES.join(", ")}`);

    mkdirSync(outDir, { recursive: true });
    const app = path.join(outDir, title + ".app"), staging = path.join(outDir, "." + title + ".building"), C = path.join(staging, "Contents"), R = path.join(C, "Resources");
    if (existsSync(app) && !existsSync(path.join(app, "Contents/Resources/app"))) refuse(`${app} is there already and is no app declarec made`);
    rmSync(staging, { recursive: true, force: true }); mkdirSync(path.join(C, "MacOS"), { recursive: true }); mkdirSync(path.join(R, "app"), { recursive: true });
    copyFileSync(host(say), path.join(C, "MacOS", title)); chmodSync(path.join(C, "MacOS", title), 0o755);
    copyFileSync(path.join(DECLARE_DIR, "browser/mac-env.js"), path.join(R, "mac-env.js"));
    writeFileSync(path.join(R, "declare-mac.js"), out.script);
    copyFileSync(path.join(DECLARE_DIR, "LICENSE"), path.join(R, "Declare-LICENSE.txt"));
    await copyAssets(srcDir, path.join(R, "app"));
    for (const f of out.files) { const to = path.join(R, "app", f.name); mkdirSync(path.dirname(to), { recursive: true }); writeFileSync(to, f.contents); }

    const own = path.join(srcDir, "platforms/mac/icon.icns"), png = path.join(srcDir, "platforms/icon.png"), icns = path.join(R, "AppIcon.icns");
    if (existsSync(own)) copyFileSync(own, icns); else if (existsSync(png)) icon(png, icns); else copyFileSync(path.join(MAC, "Declare.icns"), icns);

    const size = (w, h) => (w !== undefined && h !== undefined ? `${w}x${h}` : undefined), win = facts.window ?? {}, pick = (k) => win[k] ?? literal(out.program, k);
    for (const k of Object.keys(win)) if (!["width", "height", "minWidth", "minHeight"].includes(k) || typeof win[k] !== "number") refuse(`platforms/app.json: "window" takes width, height, minWidth and minHeight, in points`);
    const info = { CFBundleName: title, CFBundleDisplayName: title, CFBundleExecutable: title, CFBundleIdentifier: id, CFBundlePackageType: "APPL", CFBundleInfoDictionaryVersion: "6.0",
      CFBundleShortVersionString: facts.version ?? "1.0", CFBundleVersion: String(facts.build ?? 1), CFBundleIconFile: "AppIcon", CFBundleDevelopmentRegion: "en",
      LSMinimumSystemVersion: facts.minimumSystemVersion ?? "14.0", NSHighResolutionCapable: true, NSPrincipalClass: "NSApplication",
      ...(facts.copyright === undefined ? {} : { NSHumanReadableCopyright: facts.copyright }), ...(category === undefined ? {} : { LSApplicationCategoryType: category }),
      ...(existsSync(path.join(srcDir, "platforms/mac/Info.plist")) ? plistJSON(path.join(srcDir, "platforms/mac/Info.plist")) : {}),
      // (the host's own: which program it is, and its window)
      DeclareProgram: name + ".declare", ...(size(pick("width"), pick("height")) ? { DeclareWindow: size(pick("width"), pick("height")) } : {}),
      ...(size(pick("minWidth"), pick("minHeight")) ? { DeclareSmallestWindow: size(pick("minWidth"), pick("minHeight")) } : {}), ...(testable ? { DeclareTestChannel: "yes" } : {}) };
    writePlist(info, path.join(C, "Info.plist")); writeFileSync(path.join(C, "PkgInfo"), "APPL????");

    // the hardened runtime, which notarizing asks for, and what JavaScriptCore needs under it to compile
    const more = path.join(srcDir, "platforms/mac/entitlements.plist"), ents = path.join(runDir("declare-sign-"), "entitlements.plist");
    writePlist({ "com.apple.security.cs.allow-jit": true, ...(existsSync(more) ? plistJSON(more) : {}) }, ents);
    try { run("codesign", ["--force", "--sign", sign, "--options", "runtime", ...(sign === "-" ? [] : ["--timestamp"]), "--entitlements", ents, staging]); run("codesign", ["--verify", "--strict", "--deep", staging]); }
    catch (e) { refuse(`the app could not be signed${sign === "-" ? "" : ` as "${sign}"`}: ${String(e.stderr ?? e.message).trim()}`); }
    rmSync(app, { recursive: true, force: true }); renameSync(staging, app);
    return { ok: true, app, id, title, version: info.CFBundleShortVersionString, signed: sign !== "-", defaultId: facts.identifier === undefined, warnings: out.warnings };
  } catch (e) { if (e instanceof Refused) return { ok: false, report: "declarec: " + e.message }; throw e; }
}
