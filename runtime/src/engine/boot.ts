// engine/boot — a program, from its routed form to a built, settled root.
//
// Once per kernel: View's block offsets handed to the kernel (its native layouts, extents and
// visibility read them), and the push hook installed (values.ts landed: a rule's landed value
// reaches its host write). Per program: its Declare classes described, its root lowered to a
// template, the tree built and settled. Showing it is the host's step (build.ts realize), once a
// renderer is in place.

import { programCarriesFacts } from "./lower.js";
import { provideTemplateFor, provideInlineSupport } from "../classes/view.js";
import { kernel, kernelReady, kernelReadySync, settleContaining, setPushHook, afterSettle } from "../reactive.js";
import { DeclareError } from "../errors.js";
import type { Element, Program } from "../parser.js";
import type { Template } from "./template.js";
import type { TagClasses } from "../inline-tags.js";
import { THEME_PRESETS } from "../themes.js";
import { coerceToken } from "../value.js";
import { evalScript, withScriptScope } from "../expr.js";
import { bundleRecord, setStyleBundles } from "../style-bundles.js";
import { makeRouter, routeProgram } from "../route.js";
import { resolveShapes, shapeNames } from "../shape-resolve.js";
import { describeProgram, lowerTemplate, mayMake, noClassNamed, type LowerCtx } from "./lower.js";
import { build } from "./build.js";
import { landed, write, value } from "./values.js";
import { kernelViewLayout } from "../classes/view.js";
import { onForget, tmplOf, type Handle } from "./store.js";
import { fireHandler, classValue } from "./objects.js";
// the runtime services and theme presets every body has in scope (expr.ts setBodyServices)
import "../services.js";
// the built-in classes (each registers its description)
// the built-in classes every program has; the rest are imported by what builds it — every one by
// all-classes.ts (development, headless, a page that compiles), those its program names by a
// production entry (declarec: engine/classes.ts names each one's module)
import "../classes/node.js";
import "../classes/view.js";
import "../classes/app.js";
import { claimSeams } from "./facts.js";
import { descends, builtIn } from "./describe.js";

let wired = false;
function wireKernel(): void {
  if (wired) return;
  wired = true;
  // (the shared seams are the engine's: facts.ts claimSeams)
  claimSeams();
  kernel().viewLayout(kernelViewLayout());
  // the device pixel ratio, in a cell of the host's (an apparentScale is the scale it is seen at)
  const K = kernel(), dpr = K.addCell(0, false);
  K.table[dpr] = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  K.viewDprCell(dpr);
  setPushHook(landed);
}

/** Build `program` and settle it. Returns its root. A program the compiler did not route (a source
 *  handed in directly) is routed first. */
/** Each running program's lowering context and script scope, by its root — kept for what is
 *  built at run time. (One page runs several programs: its own, and each island's tenant.) */
interface ProgramCtx { ctx: LowerCtx; scope: Record<string, unknown>; byTag: Map<string, Template>; islands: ReadonlySet<string> | null }
const PROGRAMS = new Map<Handle, ProgramCtx>();
onForget((h) => { PROGRAMS.delete(h); });
/** The roots of the programs running now (tooling: RuntimeMetrics walks them). */
export function programRoots(): Handle[] { return [...PROGRAMS.keys()]; }
/** May the program `root` runs mount the program `name` in an island (Program.permittedIslands)? One it names
 *  as a literal, or in `ship [ islands ]`; any, where it ships the compiler. A live-edit channel (`__raw__`)
 *  is the host's, not the program's. */
export function islandPermitted(root: Handle, name: string): boolean {
  const may = PROGRAMS.get(root)?.islands ?? null;
  return may === null || name.startsWith("__") || may.has(name);
}
/** The template of a `tag` made at run time in `root`'s program (View.createView): one per class,
 *  lowered on first use as an element with nothing written at its site. */
export function templateFor(tag: string, root: Handle, named = false): Template {
  const p = PROGRAMS.get(root);
  if (p === undefined) throw new DeclareError(`createView("${tag}"): no program is running here`);
  if (named && !mayMake(p.ctx, tag)) throw noClassNamed("createView", tag);
  let t = p.byTag.get(tag);
  if (t !== undefined) return t;
  // (a name no class answers to: said with the fix, as main's createView says it)
  if (!p.ctx.classes.has(tag) && builtIn(tag) === undefined) throw noClassNamed("createView", tag);
  t = withScriptScope(p.scope, () => lowerTemplate(bareElement(tag), p.ctx));
  p.byTag.set(tag, t);
  return t;
}
provideTemplateFor(templateFor);
provideInlineSupport((el, root) => templateOfElement(el, root), (root) => tagClassesOf(root));

/** The template an element parsed at run time builds (the evaluator's `Tag [ … ]`), in `root`'s
 *  program: lowered as its own source's would be. */
export function templateOfElement(el: Element, root: Handle): Template {
  const p = PROGRAMS.get(root);
  if (p === undefined) throw new DeclareError("a view literal needs a program running here");
  return withScriptScope(p.scope, () => lowerTemplate(el, p.ctx));
}

/** What a rich text in `root`'s program asks to turn a tag into a view (inline-tags.ts): the
 *  program's own view classes, their declared types, a class written as a value. */
export function tagClassesOf(root: Handle): TagClasses | null {
  const p = PROGRAMS.get(root);
  if (p === undefined) return null;
  const ctx = p.ctx;
  const own = programViewClasses(root);
  return {
    declares: (name) => own.has(name),
    nameOf: (v) => (typeof v === "function" && typeof (v as { name?: unknown }).name === "string" && own.has((v as { name: string }).name) ? (v as { name: string }).name : null),
    attrType: (cls, name) => ctx.typeOf?.(cls, name) ?? null,
    readOnly: (cls, name) => ctx.readOnlyOf?.(cls, name) ?? false,
  };
}
/** The program's own view classes (declared in it, deriving from View), by root. */
const VIEW_CLASSES = new Map<Handle, Set<string>>();
onForget((h) => { VIEW_CLASSES.delete(h); });
function programViewClasses(root: Handle): Set<string> {
  let s = VIEW_CLASSES.get(root);
  if (s !== undefined) return s;
  s = new Set();
  const p = PROGRAMS.get(root);
  if (p !== undefined) for (const [name, d] of p.ctx.classes) if (d.desc.family === "view" && builtIn(name) === undefined) s.add(name);
  VIEW_CLASSES.set(root, s);
  return s;
}

/** CLASS VALUES: a class named as a value — a function carrying the class's name, which answers
 *  `instanceof` by the engine's class chain (an object of a subclass is one of its base's). */
const CLASS_VALUES = new Proxy({}, { get: (_t, name) => (typeof name === "string" ? classValue(name) : undefined) });

/** The themes a program can name: the presets, then its own (each a frozen record). */
function themesOf(program: Program): Map<string, unknown> {
  const themes = new Map<string, unknown>(Object.entries(THEME_PRESETS));
  for (const t of program.themes) {
    const rec: Record<string, unknown> = {};
    for (const a of t.body.attrs) rec[a.name] = coerceToken(a.value);
    themes.set(t.name, Object.freeze(rec));
  }
  return themes;
}

/** What lowering reads of a program: its classes, its themes, its routing. */
function lowerCtxOf(program: Program, themes: Map<string, unknown>): LowerCtx {
  // the program's schema declarations resolved (a named `schema =` to its shape), then its routing
  resolveShapes(program);
  let router = program.routed !== true ? routeProgram(program).router : null;
  return {
    classes: describeProgram(program),
    shapes: shapeNames(program),
    ...(program.permitted === undefined ? {} : { permitted: new Set(program.permitted) }),
    unchecked: program.trusted !== true,
    // (a provided literal still as written — `fontFamily = "Inter"` on an App — is coerced by its
    // name's face slot: a routed program's router made on first need, as main's ctx.router)
    provisionValue: (a) => (router ??= makeRouter(program)).provisionValue(a),
    typeOf: (cls, name) => (router ??= makeRouter(program)).attrTypeOf(cls, name),
    readOnlyOf: (cls, name) => (router ??= makeRouter(program)).readOnlyOf(cls, name),
    theme(name, at) {
      const t = themes.get(name);
      if (t === undefined) throw new DeclareError(`no theme named '${name}' — declared themes: ${[...themes.keys()].join(", ")}`, at);
      return t;
    },
  };
}

const bareElement = (tag: string): Element => ({ tag, name: null, attrs: [], decls: [], methods: [], children: [], pos: { line: 0, col: 0, offset: 0 } }) as unknown as Element;

/** Build and settle `program`. `host`: the size it starts in — written before any rule runs, so
 *  its first values are its final ones (a spring snaps to where the page puts it, rather than
 *  moving there from a size of 0). Its templates are lowered here, as the page starts. */
export async function bootProgram(program: Program, host?: { width: number; height: number }, prepare?: (root: Handle) => void): Promise<Handle> {
  await kernelReady();
  return bootProgramNow(program, host, prepare);
}
/** The same, with the kernel already loaded (or loadable at once: kernelReadySync) — main's
 *  synchronous `instantiate`, on the engine. */
export function bootProgramNow(program: Program, host?: { width: number; height: number }, prepare?: (root: Handle) => void): Handle {
  kernelReadySync();
  programCarriesFacts(program.bodyFacts === true);
  wireKernel();
  const themes = themesOf(program);
  // the scope every body compiles against: the program's script, its style bundles, its themes
  const scope: Record<string, unknown> = {};
  for (const t of program.themes) scope[t.name] = themes.get(t.name);
  for (const s of program.styles) scope[s.name] = bundleRecord(s.body);
  // (and the program's `style` bundles as rich text finds them by name: a `<span class>`, a
  // `tagStyles` entry — after the rich text's own `textStyles`, as main's instantiate registers them)
  setStyleBundles(new Map(program.styles.map((s) => [s.name, s.body])));
  // a class named as a value in a body (`v instanceof Card`, `tagViews = { { Chip: Chip } }`): the
  // compiler writes `$classes.Card`
  scope.$classes = CLASS_VALUES;
  // a script marked for some hosts (`script [ host = browser ]`) runs on those alone: on any other,
  // the program is refused before any of it runs, saying which host it needs
  const here = (globalThis as { __declareHostName?: string }).__declareHostName ?? "browser";
  for (const s of program.scripts) {
    if (s.hosts !== undefined && !s.hosts.includes(here)) {
      const where = here === "gpu" ? "render=gpu, which runs the program in a worker with no page to reach (run it with render=dom or render=canvas)" : `the ${here} host`;
      throw new DeclareError(`this program has a script written for ${s.hosts.join(" or ")} (script [ host = ${s.hosts.length === 1 ? s.hosts[0] : `[${s.hosts.join(", ")}]`} ]) — it does not run on ${where}`, s.pos);
    }
  }
  if (program.scripts.some((s) => s.compiled === true)) { for (const s of program.scripts) Object.assign(scope, evalScript(s.src)); }
  else if (program.scripts.length > 0) Object.assign(scope, evalScript(program.scripts.map((s) => s.src).join("\n;\n")));
  const ctx = lowerCtxOf(program, themes);
  const rootT: Template = withScriptScope(scope, () => lowerTemplate(program.root, ctx, true));
  const entry: ProgramCtx = { ctx, scope, byTag: new Map(), islands: program.permittedIslands == null ? null : new Set(program.permittedIslands) };
  // a program's root is an App; a percent on it has no parent to resolve against
  if (!descends(rootT.cls, "App")) throw new DeclareError("a program's root must be 'App [ … ]'", program.root.pos);
  for (const r of rootT.rules) if (r.kind === "percent") {
    throw new DeclareError(`${rootT.cls.name}.${r.attr} = ${r.percent}%: the root has no parent for a percent to resolve against`, r.pos);
  }
  // (`prepare`: what its host gives it before any rule runs — an island's provided values)
  const root = withScriptScope(scope, () => build(rootT, -1, -1, (h) => {
    PROGRAMS.set(h, entry);
    if (host !== undefined) {
      write(h, "hostWidth", host.width); write(h, "hostHeight", host.height);
      // an unset width and height START at the host's (main's App), so the program's first
      // evaluation reads the window's size, not 0: App's own rule (fillHost) keeps them after
      const t = tmplOf[h]!;
      for (const [size, from] of [["width", host.width], ["height", host.height]] as const) {
        if (!t.written.has(size) && !t.rules.some((r) => r.attr === size)) write(h, size, Math.max(from, Number(value(h, size === "width" ? "minWidth" : "minHeight")) || 0));
      }
    }
    prepare?.(h);
  }));
  // onReady: the close of the first settle — tree standing, geometry computed, nothing painted, so
  // what it writes is in the first frame
  afterSettle(() => { fireHandler(root, "onReady"); });
  settleContaining();
  return root;
}
