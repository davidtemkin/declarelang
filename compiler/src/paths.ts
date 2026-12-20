// paths — `ResourcePath(path, true)`: A FILE BESIDE THE SOURCE FILE THAT NAMES IT.
//
// A path a program writes is a string, and it is relative to the APP FOLDER, the
// folder of the file that declares the App, wherever in the app's source it is
// written. That is right for an app's own files and wrong for a source file more
// than one app includes: a shared component's picture, a library class's icon.
// Such a file names its own files with a call, `ResourcePath("badge/star.png",
// true)`, which means the folder of the SOURCE FILE THE CALL IS WRITTEN IN.
//
// Only the compiler knows which file a call is written in (the merged program
// has one text), so the compiler completes the call: it finds each one, wherever
// it is written — an attribute's bare value, a `{ }`, a method or handler body, a
// `script { }` block — and supplies the folder as a third argument the program
// never writes. The folder is the path that names the source file's folder from
// where paths are resolved at run time:
//
//   the app's own file      nothing: its folder is the app folder
//   another file            the path from the app folder to that file's folder
//   a class-library file    `declare-library:` and the path within the library,
//                           which each host joins to where it has the library
//
// A script FILE (`script [ "x.js" ]`) is not read for this: it is normally another
// project's JavaScript, used as it is. The Declare code that uses it hands it the
// path: `{ charts.load(ResourcePath("data/shapes.json", true)) }`.
//
// So the call's answer is an ordinary path, a string like any other. No string
// means anything because of how it starts: `./x` is `x`, a relative path.
//
// This module is the arithmetic: which file a position is in, the folder to
// supply for a call written there, and where the calls of a body are.
// compile.ts walks the tree with it.

import ts from "typescript";
import { fillDatapaths } from "../../runtime/dist/datapath.js";
import { LIBRARY_PATH } from "../../runtime/dist/asset-base.js";

/** One file or folder a `ResourcePath(…, true)` call names, for the build that must carry it. */
export interface PathReference {
  /** The path as the compiled program writes it: from the app folder, or a
   *  library path (`declare-library:…`). A prefix when `folder` is true. */
  path: string;
  /** The file or folder it names, as the compile's host names files. */
  target: string;
  /** The call names a folder: its path is computed at run time
   *  (`ResourcePath("plates/" + :file, true)`), so a build carries the folder its
   *  leading literal names. This reading decides what a build carries, never
   *  what the program means. */
  folder: boolean;
  /** It is in the class library. */
  library: boolean;
  /** For a folder: how the computed file names begin (`"icon-" + kind` → `icon-`), `` for any. */
  stem: string;
  /** It may name something that is no file — a `url` (an endpoint: `api/items?limit=5`) or a
   *  `link` (a page a server routes: `about`): nothing is reported when no file is there. */
  address: boolean;
}

/** One source file's span in the merged program text. */
export interface FileSpan { start: number; end: number; id: string }

/** Where a host serves a folder, when that differs from where it is on disk. */
export interface Served { dir: string; prefix: string }

const slashes = (p: string): string => p.replace(/\\/g, "/");
const WHOLE = /^[a-z][a-z0-9+.-]*:/i;
const isAbsolute = (p: string): boolean => p.startsWith("/") || /^[A-Za-z]:\//.test(p) || WHOLE.test(p);

/** The folder of a file key (`a/b/c.declare` → `a/b`; a bare name → ``). */
export function folderOf(id: string): string {
  const s = slashes(id);
  const i = s.lastIndexOf("/");
  return i < 0 ? "" : s.slice(0, i);
}

/** Is `id` in `dir` or below it? */
function within(id: string, dir: string): boolean {
  const d = slashes(dir).replace(/\/+$/, "");
  const s = slashes(id);
  return d === "" ? !isAbsolute(s) : s === d || s.startsWith(d + "/");
}

/** `rest` joined to `dir`, with `.` and `..` worked out (a scheme and host kept whole). */
export function joinPath(dir: string, rest: string): string {
  const d = slashes(dir);
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/]*|[a-z][a-z0-9+.-]*:|[A-Za-z]:)?(\/?)(.*)$/i.exec(d)!;
  const out: string[] = [];
  for (const seg of [...m[3].split("/"), ...slashes(rest).split("/")]) {
    if (seg === "" || seg === ".") continue;
    if (seg === ".." && out.length > 0 && out[out.length - 1] !== "..") out.pop();
    else if (seg === ".." && m[2] === "/") continue;   // nothing above a root
    else out.push(seg);
  }
  return (m[1] ?? "") + m[2] + out.join("/");
}

/** The path from folder `from` to folder `to`, ending in `/` (`` when they are the same): what
 *  written before a file's name in `to` names it from `from`. Null when nothing connects them (one
 *  is a full address on another host, or only one of the two is absolute). */
export function folderPath(from: string, to: string): string | null {
  const split = (p: string): { root: string; segs: string[] } => {
    const m = /^([a-z][a-z0-9+.-]*:\/\/[^/]*|[a-z][a-z0-9+.-]*:|[A-Za-z]:)?(\/?)(.*)$/i.exec(slashes(p))!;
    return { root: (m[1] ?? "") + m[2], segs: m[3].split("/").filter((x) => x !== "" && x !== ".") };
  };
  const a = split(from), b = split(to);
  if (a.root !== b.root) return null;
  let same = 0;
  while (same < a.segs.length && same < b.segs.length && a.segs[same] === b.segs[same]) same++;
  const rel = [...a.segs.slice(same).map(() => ".."), ...b.segs.slice(same)];
  return rel.length === 0 ? "" : rel.join("/") + "/";
}

/** A path between folders as it is WRITTEN in a path (the folder the compiler supplies a call): a folder's name may hold a character that
 *  means something else there (`#` begins a place, `?` a query, `%` an escape) or that would end
 *  the quoted text the path is put into; each is written as its escape. */
function written(p: string | null): string | null {
  return p === null ? null : p.replace(/[#?%'"`$\\]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}

export class SourcePaths {
  private readonly appDir: string;
  private readonly libraryRoot: string | null;
  /** (`program`: written outside an attribute's value, where it may be an island's program, named
   *  without its `.declare`.) */
  readonly references: (PathReference & { offset: number; written: string; program: boolean })[] = [];

  constructor(
    originDir: string,
    here: string | undefined,
    libraryRoot: string | undefined,
    /** The included files' spans in the merged text, in order; a position past them all is the
     *  program's own file. */
    private readonly files: readonly FileSpan[],
    private readonly served: readonly Served[] = [],
  ) {
    const o = slashes(originDir);
    // (`here` is where a host whose keys are absolute stands: a relative folder is relative to it)
    this.appDir = o === "" ? slashes(here ?? "") : !isAbsolute(o) && here !== undefined ? joinPath(here, o) : o;
    this.libraryRoot = libraryRoot === undefined ? null : slashes(libraryRoot).replace(/\/+$/, "");
  }

  /** Is this file key in the class library? */
  isLibrary(id: string): boolean {
    return this.libraryRoot !== null && within(id, this.libraryRoot) && slashes(id) !== this.libraryRoot;
  }

  /** The source file a position of the merged text is in: null for the program's own. */
  fileAt(offset: number): string | null {
    for (const f of this.files) if (offset >= f.start && offset < f.end) return f.id;
    return null;
  }

  /** Is the file at `offset` outside the app folder — a file other apps may include, where a
   *  plain path names a different file in each? */
  outside(offset: number): boolean {
    const id = this.fileAt(offset);
    return id !== null && (this.isLibrary(id) || !within(id, this.appDir));
  }

  /** The file at `offset`, as a message names it. */
  nameAt(offset: number): string {
    const id = this.fileAt(offset);
    if (id === null) return "this file";
    return slashes(id).split("/").pop() ?? id;
  }

  /** A folder as the host serves it, where that is not where it is on disk (a dev server's
   *  mounts): the path between two served folders is the one a browser would follow. */
  private address(dir: string): string {
    const d = slashes(dir);
    let best: Served | null = null;
    for (const s of this.served) {
      const root = slashes(s.dir).replace(/\/+$/, "");
      // (the deepest folder that holds it; of two mounts on one folder, the shorter address)
      const held = best === null ? -1 : slashes(best.dir).replace(/\/+$/, "").length;
      if ((d === root || d.startsWith(root + "/")) && (root.length > held || (root.length === held && s.prefix.length < best!.prefix.length))) best = s;
    }
    if (best === null) return d;
    const root = slashes(best.dir).replace(/\/+$/, "");
    return joinPath(best.prefix.startsWith("/") ? best.prefix : "/" + best.prefix, d.slice(root.length));
  }

  /** The folder to supply a call written at `offset`: `` in the program's own file, the path from
   *  the app folder in another file, a library path in a library file — each ending in `/` unless
   *  empty, so the call's path follows it directly. (A file whose folder cannot be reached from
   *  the app folder as a path — another site — is its folder's address.) */
  folderAt(offset: number): string {
    const id = this.fileAt(offset);
    if (id === null) return "";
    const dir = folderOf(id);
    if (this.isLibrary(id)) return LIBRARY_PATH + (written(folderPath(this.libraryRoot!, dir)) ?? "");
    const served = this.served.length > 0;
    return written(folderPath(served ? this.address(this.appDir) : this.appDir, served ? this.address(dir) : dir)) ?? (dir === "" ? "" : dir + "/");
  }

  /** Note what a `ResourcePath(…, true)` call written at `offset` names, for the missing-file
   *  report and the build. `literal` is the call's first argument when it is quoted text, or the
   *  literal a computed one begins with (`folder` true: the build carries that literal's folder,
   *  for names that begin as its last part does). `suffix` completes a name the attribute leaves
   *  short (an island's `program`: `.declare`). A full address names nothing here. */
  note(offset: number, literal: string, folder: boolean, opts: { suffix?: string; address?: boolean; program?: boolean } = {}): void {
    if (WHOLE.test(literal) || literal.startsWith("/")) return;
    const id = this.fileAt(offset);
    const dir = id === null ? this.appDir : folderOf(id);
    // (a module's export after `#`, a request's query: not part of the file's name)
    const bare = literal.replace(/[?#].*$/, "");
    const cut = folder ? bare.lastIndexOf("/") + 1 : bare.length;
    const name = folder ? bare.slice(0, cut) : bare + (bare === "" ? "" : opts.suffix ?? "");
    this.references.push({
      offset, written: literal,
      path: this.folderAt(offset) + (folder ? name : literal),
      target: joinPath(dir, name),
      folder: folder || name === "" || name.endsWith("/"),
      library: id !== null && this.isLibrary(id),
      stem: folder ? bare.slice(cut) : "",
      address: opts.address === true,
      program: opts.program === true,
    });
  }
}

/** A string literal of a `{ }` body, in the body's own offsets. */
export interface BodyString {
  /** The literal's text. */
  text: string;
  /** Where its opening quote is, and where the literal ends. */
  quote: number;
  end: number;
  /** The literal is the expression's value or the start of it: the whole body, a branch of a
   *  `? :`, either side of `||` or `??`, the leftmost operand of a `+`, an item of a list that is
   *  the value — not a comparison's operand, an argument, a later piece of a concatenation.
   *  Only such a literal is the path the attribute is given (the plain-path warning reads these
   *  alone): any other string in the body is a string (`kind == "none"`). */
  leading: boolean;
}

/** Every string literal of an expression body: plain strings, templates with no `${ }`, and the
 *  head of a template that has them. Null when the body does not parse (the checker reports it). */
export function bodyStrings(src: string): BodyString[] | null {
  const filled = fillDatapaths(src);
  const sf = ts.createSourceFile("body.ts", "(" + filled + ")", ts.ScriptTarget.Latest, true);
  if ((sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length) return null;
  const stmt = sf.statements[0];
  if (stmt === undefined || !ts.isExpressionStatement(stmt)) return null;
  const leading = new Set<ts.Node>();
  const lead = (n: ts.Expression): void => {
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n)) lead(n.expression);
    else if (ts.isConditionalExpression(n)) { lead(n.whenTrue); lead(n.whenFalse); }
    else if (ts.isArrayLiteralExpression(n)) { for (const e of n.elements) lead(e); }
    else if (ts.isBinaryExpression(n)) {
      const k = n.operatorToken.kind;
      if (k === ts.SyntaxKind.PlusToken) lead(n.left);
      else if (k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) { lead(n.left); lead(n.right); }
    } else leading.add(n);
  };
  lead(stmt.expression);
  const out: BodyString[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      out.push({ text: n.text, quote: n.getStart(sf) - 1, end: n.getEnd() - 1, leading: leading.has(n) });
    } else if (ts.isTemplateExpression(n)) {
      out.push({ text: n.head.text, quote: n.head.getStart(sf) - 1, end: n.head.getEnd() - 1, leading: leading.has(n) });
      for (const sp of n.templateSpans) walk(sp.expression);
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(stmt.expression);
  // (offsets are in `src`: the parenthesis added above is taken back out)
  return out;
}

/** Is this written value a path relative to the app folder — not empty, not a full,
 *  root-relative or protocol-relative address, not a `#place`, a query or a library path? */
export function isPlainPath(text: string): boolean {
  if (text === "" || text === "." || text === "./") return false;
  if (text.startsWith("#") || text.startsWith("?") || text.startsWith("/")) return false;
  return !WHOLE.test(text);
}

/** One `ResourcePath(…)` call of a body, in the body's own offsets. */
export interface PathCall {
  /** Where the folder goes: after the second argument. -1: nothing to supply (one argument, so
   *  the path is the app folder's; or a third is already there — text compiled once before). */
  insertAt: number;
  /** The second argument is the literal `false`: the call is the plain path. */
  plain: boolean;
  /** The first argument, when it is quoted text; else the literal a computed one begins with (a
   *  `+` chain's leftmost operand, a template's head), null when it begins with none. */
  literal: string | null;
  /** The first argument is computed. */
  computed: boolean;
  /** Where the call is. */
  at: number;
}

/** Every call of `ResourcePath` in a body — an expression (`{ }` value) or statements (a method,
 *  a script block; TypeScript or the JavaScript it was stripped to). Null when the body does not
 *  parse (the checker reports it). A body that binds the name itself (a parameter, a local) is
 *  the program's own function: its calls are not these. */
export function pathCalls(src: string, expression: boolean): PathCall[] | null {
  if (!src.includes("ResourcePath")) return [];
  const lead = expression ? 1 : 0;
  const sf = ts.createSourceFile("body.ts", expression ? "(" + src + ")" : src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if ((sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length) return null;
  const out: PathCall[] = [];
  let own = false;
  const leadingLiteral = (n: ts.Expression): string | null => {
    if (ts.isParenthesizedExpression(n)) return leadingLiteral(n.expression);
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
    if (ts.isTemplateExpression(n)) return n.head.text;
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return leadingLiteral(n.left);
    return null;
  };
  const walk = (n: ts.Node): void => {
    if ((ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name !== undefined && ts.isIdentifier(n.name) && n.name.text === "ResourcePath") own = true;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "ResourcePath" && n.arguments.length >= 1) {
      const [first, second] = n.arguments;
      const quoted = ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first);
      out.push({
        insertAt: n.arguments.length === 2 ? second.getEnd() - lead : -1,
        plain: n.arguments.length === 1 || second.kind === ts.SyntaxKind.FalseKeyword,
        literal: leadingLiteral(first), computed: !quoted,
        at: n.getStart(sf) - lead,
      });
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return own ? [] : out;
}
