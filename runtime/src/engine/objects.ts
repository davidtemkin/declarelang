// engine/objects — what script code sees of an instance: an object made on demand, never the store.
//
// An instance is a handle; its values are the engine's (values.ts). Script code — a `{ }` body, a
// method, a handler, a script, the Inspector — sees an object whose properties read and write
// those values by handle, and whose methods are the class's and the template's.
//
// THE PROTOTYPE CHAIN (made once each, shared):
//   template prototype — the template's own methods and handlers (Declare code), and a getter for
//                        each name its scope declares (`app.rows`)
//   class prototype    — an accessor per attribute, and the class's built-in methods, each
//                        forwarding to its handle function (classes/*)
//   engine prototype   — what every instance answers: `$root`, `$data(path)`, `parent`,
//                        `classroot`, `children`
//
// TWO KINDS OF OBJECT:
//   objectOf(h) — the instance's own object, made the first time something asks for one and
//                 kept until the instance is discarded (a handler's `this`, a returned view,
//                 a name looked up);
//   a CURSOR    — one per template, its handle set for the length of a call: the `this` of
//                 every `{ }` body run, so ten thousand rows running one body share one object.
//                 A body that returns its `this` gets the instance's own object instead.
//                 (A body that keeps `this` in a closure for later sees the cursor: none of the
//                 library's does; engine.md records the limit.)
//
// A body is called as `fn.call(this, parent, classroot, ...args)`. Whether it names `parent` or
// `classroot` at all is read once from its own text (`usesOf`), so a body that names neither is
// handed nulls and no object is made for them.

import { descends, viewExt, type ClassDesc } from "./describe.js";
import { type Body, type MethodSpec, type Template } from "./template.js";
import { tmplOf, parentOf, croot, kids, named, ownNamed, rootOf, alive, onForget, ownCell, disownCell, type Handle, paintsElsewhere } from "./store.js";
import { kernel, trackCell, touchCell, isTracking, profileHook } from "../reactive.js";
import { read, write, value, slotReader } from "./values.js";
import { scriptWrote, rowWrote, wroteOwn, sharedRuleOf } from "./plans.js";
import { ruleComputing, ruleYields, retireRule } from "./rules.js";
import { slotTaken } from "./place-pass.js";
import { dropAxis } from "./extent.js";
import { readData, readPlan, writeData } from "./data.js";
import { RD } from "./host.js";
import { nodeLabel } from "../view-facts.js";
import { DeclareError, layoutConflictMessage } from "../errors.js";
import { declareName } from "../declare-name.js";
import { noteFailure } from "../metric-sources.js";
import { enterMethod, leaveMethod } from "./data.js";

type Obj = { $h: Handle };

/** The island hosting a program's root (engine/islands.ts provides it) */
// eslint-disable-next-line no-var
var HOST_ISLAND: ((h: Handle) => Handle) | undefined;
export function provideHostIsland(f: (h: Handle) => Handle): void { HOST_ISLAND = f; }
/** The program an island holds (its tenant's root), or -1 (engine/islands.ts link). */
// eslint-disable-next-line no-var
var TENANT: ((h: Handle) => Handle) | undefined;
export function provideTenant(f: (h: Handle) => Handle): void { TENANT = f; }

/** Does a view take presses (engine/input.ts provides it) */
// eslint-disable-next-line no-var
var TAKES_POINTER: ((h: Handle) => boolean) | undefined;
export function provideTakesPointer(f: (h: Handle) => boolean): void { TAKES_POINTER = f; }

/** The views painting in a view (classes/view.ts provides it: View is loaded after this module). */
// (hoisted, uninitialized: registered by a module that may load first — the engine's modules import
// one another in a cycle; an initializer would overwrite the registration)
// eslint-disable-next-line no-var
var PAINT_GUESTS: ((h: Handle) => Handle[]) | undefined;
export function providePaintGuests(f: (h: Handle) => Handle[]): void { PAINT_GUESTS = f; }

/** The view whose creation props are being written (createView): its fixed attributes may be set. */
let CREATING: Handle = -1;
export function creatingProps<T>(h: Handle, f: () => T): T { const was = CREATING; CREATING = h; try { return f(); } finally { CREATING = was; } }

let ATTACH: ((h: Handle, backend: unknown, host: unknown) => void) | null = null;
export function provideAttach(f: typeof ATTACH): void { ATTACH = f; }
/** A view's input sink — main's `view.$inputSink()`, the seam a host delivers pointer events
 *  through (engine/input.ts provides it as it loads). */
// (an uninitialized var: a module in the import cycle may provide it before this one's body runs,
// and an initializer would reset it)
// eslint-disable-next-line no-var
var SINK: ((h: Handle) => unknown) | undefined;
export function provideInputSink(f: (h: Handle) => unknown): void { SINK = f; }
/** The members a node holds (build.ts membersOf, provided as it loads). */
// (uninitialized, as SINK above)
// eslint-disable-next-line no-var
var MEMBERS_OF: ((h: Handle) => readonly Handle[]) | undefined;
export function provideMembersOf(f: (h: Handle) => readonly Handle[]): void { MEMBERS_OF = f; }
/** Who arranges a child's place now (engine/layout.ts arrangedBy, provided as it loads). */
// (uninitialized, as SINK above)
// eslint-disable-next-line no-var
var ARRANGED: ((h: Handle, slot: string) => string | null) | undefined;
export function provideArranged(f: (h: Handle, slot: string) => string | null): void { ARRANGED = f; }

// ── the engine prototype ──────────────────────────────────────────────────────────────────────

const ENGINE_PROTO: object = Object.create(Object.prototype, {
  $root: { get(this: Obj) {
    const h = this.$h;
    if (h >= 0) return objectOf(rootOf(h));
    // (its view is gone: the program it was in, while that stands)
    const r = GONE_ROOT.get(this);
    return r !== undefined && alive(r) ? objectOf(r) : null;
  } },
  // (`:a.b` in a body: a path that runs out reads as null, as every unresolved read does)
  $data: { value(this: Obj, path: string | readonly unknown[]) {
    // (a string is a dotted path — `$data("user.name")`, main's runtime form)
    const segs = typeof path === "string" ? path.split(".") : path;
    // (a plain run of names, the common case; selectors, an index or `@` walk the plan)
    const plain = segs.every((s) => typeof s === "string" && s !== "@");
    return (plain ? readData(this.$h, segs as readonly string[]) : readPlan(this.$h, segs)) ?? null;
  } },
  // (`:a.b = v` in a handler: the field as an assignable place; reading it is `$data`'s read)
  $cell: { value(this: Obj, segs: readonly unknown[]) {
    const self = this as Obj & { $data(p: readonly unknown[]): unknown };
    return {
      get value(): unknown { return self.$data(segs); },
      set value(v: unknown) { writeData(self.$h, segs.map(String), v); },   // a computed key writes by its string form
    };
  } },
  parent: { get(this: Obj) { return objectOrNull(parentOf[this.$h]); } },
  // (its view is gone: outside.ts lets go of an overlay torn down while open)
  $tornDown: { get(this: Obj) { return this.$h < 0; } },
  // does it take presses (a handler, a link, a scroll axis, focus)? — what the router routes by,
  // asked by the tools' pressAt (interaction.ts)
  // the island a program's root is hosted in (main's $hostIsland: what transformTo and the hit and
  // focus walks cross to reach the host's frame), or null
  $hostIsland: { get(this: Obj) { const i = this.$h >= 0 && HOST_ISLAND !== undefined ? HOST_ISLAND(this.$h) : -1; return i >= 0 ? objectOf(i) : null; } },
  // …and the other way: the program an island holds (main's $tenant: what focus hands the keyboard to)
  $tenant: { get(this: Obj) { const r = this.$h >= 0 && TENANT !== undefined ? TENANT(this.$h) : -1; return r >= 0 ? objectOf(r) : null; } },
  // (the page's tools' name for it, as main's island views carry it)
  __childApp: { get(this: Obj) { return (this as unknown as { $tenant: object | null }).$tenant; } },
  $takesPointer: { value(this: Obj) { return this.$h >= 0 && TAKES_POINTER !== undefined && TAKES_POINTER(this.$h); } },
  // the paint tree the hit walk reads (interaction.ts): a view painting elsewhere, and the views
  // painting here though declared elsewhere
  $paintsElsewhere: { value(this: Obj) { return this.$h >= 0 && paintsElsewhere(this.$h); } },
  $paintGuests: { get(this: Obj) { return this.$h < 0 || PAINT_GUESTS === undefined ? [] : PAINT_GUESTS(this.$h).map((g) => objectOf(g)); } },
  // (a root shown on a surface backend — main's `app.$attach(backend, host)`: a headless run's
  // renderer; the entry that carries it provides it, engine/instantiate.ts)
  // (for the tools: the link an activation handler names — template.ts navLink — and the class
  // chain, asked by name: the static extractor's overlay test)
  $navLink: { get(this: Obj) { return this.$h >= 0 ? tmplOf[this.$h]?.navLink : undefined; } },
  // (where its element was written, and its class: what a refusal inside a library class names —
  // errors.ts writtenAt)
  $createdAt: { get(this: Obj) { const t = this.$h >= 0 ? tmplOf[this.$h] : undefined; return t === undefined || t.pos == null ? undefined : { ...(t.pos as object), tag: t.tag }; } },
  $descends: { value(this: Obj, name: string) { return this.$h >= 0 && descends(tmplOf[this.$h]?.cls ?? null, name); } },
  $attach: { value(this: Obj, backend: unknown, host: unknown) { if (ATTACH === null) throw new Error("$attach: no renderer entry here"); ATTACH(this.$h, backend, host); } },
  $inputSink: { value(this: Obj) { return SINK!(this.$h); } },
  // (its keyBindings layers, as the focus service walks them: each with the classroot it was
  // written against — the use site's, the enclosing scope; a class body's, the view itself)
  $keyLayers: { get(this: Obj) {
    const t = tmplOf[this.$h];
    if (t === undefined || t.keyLayers === null) return undefined;
    return t.keyLayers.map((l) => ({ attr: l.attr, croot: l.outer ? objectOrNull(croot[this.$h]) : objectOf(this.$h) }));
  } },
  classroot: { get(this: Obj) { return objectOrNull(croot[this.$h]); } },
  // (every child node, as main's Node.children: its views, then the members it holds — a spring, a
  // dataset — which the tools' walks find there; `childViews` is the views alone)
  children: { get(this: Obj) {
    const out = kids[this.$h].filter((k) => k >= 0 && alive(k)).map(objectOf);
    // (not its layout: main attaches that apart from its children)
    if (MEMBERS_OF !== undefined) for (const m of MEMBERS_OF(this.$h)) if (alive(m) && tmplOf[m]?.cls.family !== "layout") out.push(objectOf(m));
    return out;
  } },
  // (the platform services — focus, semantics — find a view's host element through its surface)
  // (the view's surface, as main's `$surface`: the renderer's own object where it keeps one — a
  // surface backend's, the headless one's — else its element)
  $surface: { get(this: Obj) { const o = RD?.objectOf?.(this.$h) ?? null; if (o !== null) return o; const el = RD?.elementOf?.(this.$h) ?? null; return el === null ? null : { element: el }; } },
  // (is a view-local point inside its clip — its path where it has one: the renderer's answer, for
  // the hit walk; null where no renderer shows it)
  $insideClip: { value(this: Obj, lx: number, ly: number): boolean | null { const f = RD?.insideClip; return f === undefined || RD === null || !RD.has(this.$h) ? null : f.call(RD, this.$h, lx, ly); } },
});

// ── class prototypes ─────────────────────────────────────────────────────────────────────────

const CLASS_PROTOS = new Map<ClassDesc, object>();
const CLASS_VALUE = new Map<string, unknown>();
/** CLASS VALUES: a class named as a value — a function carrying the class's name, which answers
 *  `instanceof` by the engine's class chain (an object of a subclass is one of its base's). It is
 *  also each object's `constructor`, as a class instance's is on main. */
export function classValue(name: string): unknown {
  let f = CLASS_VALUE.get(name);
  if (f === undefined) {
    f = function () { /* a class as a value: named, and asked `instanceof` */ };
    Object.defineProperty(f, "name", { value: name });
    Object.defineProperty(f, Symbol.hasInstance, { value: (v: unknown) => { const h = handleOf(v); return h >= 0 && descends(tmplOf[h]?.cls ?? null, name); } });
    CLASS_VALUE.set(name, f);
  }
  return f;
}

/** A method on a prototype, as main's: read from a view's own object — what a script holds — it is
 *  that object's, bound, so `const f = v.nudge; f(3)` acts on `v` (cached on the object once read);
 *  read from a body's borrowed object (runBody's cursor, which is the next view's after the body
 *  returns), it is the shared function, called on what it was read from. Writable per object: a
 *  program may give one instance its own (`menu.picked = (id) => …`). */
function defineMethod(P: object, name: string, fn: (this: Obj, ...args: never[]) => unknown): void {
  Object.defineProperty(P, name, {
    configurable: true,
    get(this: Obj) {
      const h = this.$h;
      if (h < 0) return fn;
      // (read from a body's stand-in — the cursor runBody lends — the method stays this view's
      // when it is handed on: `items.map(this.fmt)`, kept and called after the stand-in has moved on)
      if (OBJECTS[h] !== this) {
        const cur = this;
        return function (this: unknown, ...args: never[]) { return fn.apply(this === cur && cur.$h === h ? cur : objectOf(h), args); };
      }
      const bound = fn.bind(this);
      Object.defineProperty(this, name, { configurable: true, writable: true, value: bound });
      return bound;
    },
    set(this: Obj, v: unknown) { Object.defineProperty(this, name, { configurable: true, writable: true, value: v }); },
  });
}

function classProto(cls: ClassDesc): object {
  const hit = CLASS_PROTOS.get(cls);
  if (hit !== undefined) return hit;
  const P = Object.create(cls.base === null ? ENGINE_PROTO : classProto(cls.base)) as object;
  Object.defineProperty(P, "constructor", { configurable: true, writable: true, value: classValue(cls.name) });
  // this class's own attributes and methods (a base's are on the base's prototype)
  for (const name of Object.keys(cls.attrs)) {
    if (cls.base !== null && cls.base.attrs[name] === cls.attrs[name]) continue;
    const fixed = cls.attrs[name]!.fixed;
    // (a program's `readonly` declaration: computed from its declaration, assigned by nothing)
    const declaredReadOnly = cls.declared && cls.attrs[name]!.readOnly === true && (cls.base === null || cls.base.attrs[name] === undefined);
    Object.defineProperty(P, name, {
      configurable: true,
      // (an object whose view is gone answers its class's default and takes no writes: a script may
      // still hold it — a timer, a closure — after the view was discarded)
      get(this: Obj) { const h = this.$h; if (h >= 0) return read(h, name); const last = LAST.get(this); return last !== undefined && name in last ? last[name] : cls.attrs[name]!.def; },
      set(this: Obj, v: unknown) {
        const h = this.$h;
        if (h < 0) return;
        if (fixed !== undefined && CREATING !== h) throw new DeclareError(`${nodeLabel(this as never)}.${name} ${fixed}`);
        if (declaredReadOnly) throw new DeclareError(`${declareName(this as never)}.${name} is read-only — it is computed from its declaration and cannot be assigned`);
        // a slot a constraint owns (one that does not yield: written in the program, not a default
        // or a measure) is the constraint's — a write would be silently overwritten
        // (…a row that takes the value from its list's shared rule holds that rule as much as the row
        // that runs it: plans.ts sharedRuleOf)
        let own = ruleComputing(h, name);
        if (own < 0) own = sharedRuleOf(h, name);
        if (own >= 0 && !ruleYields(own)) throw new DeclareError(`${declareName(this as never)}.${name} is bound by a constraint (${declareName(this as never)}.${name}) — a direct write would be silently overwritten; change what the constraint reads instead`);
        // a place its parent's layout arranges is the layout's while it arranges the child (main's
        // layout claim: layout.ts arrangedBy)
        // (…and a size it gives — a flexing, shrinking or stretched child's: main's claim on the size)
        if ((name === "x" || name === "y" || name === "width" || name === "height") && ARRANGED !== undefined) {
          const by = ARRANGED(h, name);
          if (by !== null) throw new DeclareError(layoutConflictMessage(declareName(this as never), name, by, null, null, true, this));
        }
        // (a scroll offset written from outside a program — a tool, a test, a host page; a program
        // may not assign one — is a request of the surface, as main's push makes it: clamped by the
        // platform, held for a pane that cannot take it yet)
        if ((name === "scrollY" || name === "scrollX") && typeof v === "number") {
          const go = (this as unknown as Record<string, unknown>)[name === "scrollY" ? "scrollTo" : "scrollToX"];
          if (typeof go === "function") { (go as (n: number) => void).call(this, v); return; }
        }
        programWrites(h, name); write(h, name, v);
      },
    });
  }
  for (const [name, m] of Object.entries(cls.methods)) {
    if (cls.base !== null && cls.base.methods[name] === m) continue;
    defineMethod(P, name, function (this: Obj, ...args: never[]) { return this.$h >= 0 ? m(this.$h, ...args) : undefined; });
  }
  for (const [sym, get] of cls.symbols) {
    if (cls.base?.symbols.some(([s]) => s === sym) === true) continue;
    Object.defineProperty(P, sym, { configurable: true, get(this: Obj) { return get(this.$h); } });
  }
  CLASS_PROTOS.set(cls, P);
  return P;
}

// ── template prototypes ──────────────────────────────────────────────────────────────────────

const TEMPLATE_PROTOS = new WeakMap<Template, object>();
function templateProto(t: Template): object {
  const hit = TEMPLATE_PROTOS.get(t);
  if (hit !== undefined) return hit;
  const P = Object.create(classProto(t.cls)) as object;
  // a method runs on the receiver it was called on (a body's cursor, or a held object)
  const define = (m: MethodSpec): void => defineMethod(P, m.name, function (this: Obj, ...args: unknown[]) { return callOn(this, m, args); });
  for (const m of t.methods.values()) define(m);
  for (const m of t.handlers.values()) define(m);
  // the names its scope declares, and its own named children and members
  // (a State's children — `exists` lowers to one — are this view's own while it is applied)
  const own = [...t.children, ...t.members].flatMap((c) => (c.stateSlot !== undefined ? c.t.children.map((k) => k.name)
    : c.family === "state" ? [c.name, ...c.t.members.map((k) => k.name)] : [c.name])).filter((n): n is string => n !== null);
  for (const name of new Set([...t.ownNames, ...own])) {
    // (an attribute of the class keeps its name: a scope's element of the same name is reached by it
    // only where no attribute is)
    if (Object.prototype.hasOwnProperty.call(P, name) || t.cls.attrs[name] !== undefined) continue;
    // (a name comes and goes — a State's child, a view discarded — and what reads it reads again)
    Object.defineProperty(P, name, { configurable: true, get(this: Obj) {
      if (isTracking()) trackCell(nameCell(this.$h, name));
      // (its own child or member by that name: each bracket steps one level — declare.md §3)
      const n = ownNamed[this.$h]?.[name] ?? named[this.$h]?.[name];
      return n === undefined || !alive(n) ? undefined : objectOf(n);
    } });
  }
  // (each attribute the table holds, read straight from its slot — the class's getter finds the slot
  // by name on every read; its setter stays the class's. Only those: slotReader has none for the rest)
  for (const name of t.ext !== null ? [...t.slots.names, ...viewExt()] : t.slots.names) {
    if (Object.prototype.hasOwnProperty.call(P, name)) continue;
    const reader = slotReader(t, name);
    if (reader === null) continue;
    let d: PropertyDescriptor | undefined;
    for (let q: object | null = Object.getPrototypeOf(P); q !== null && d === undefined; q = Object.getPrototypeOf(q)) d = Object.getOwnPropertyDescriptor(q, name);
    if (d === undefined || d.get === undefined) continue;
    const slow = d.get;
    Object.defineProperty(P, name, { configurable: true, set: d.set, get(this: Obj) { const h = this.$h; return h >= 0 ? reader(h) : slow.call(this); } });
  }
  TEMPLATE_PROTOS.set(t, P);
  return P;
}

/** A scope's cell for one name: read by what reads the name, touched when the view it names comes or
 *  goes (a State's child, a view discarded). One per name read, so a name moving wakes its readers
 *  alone — not every reader of a name in the scope. */
const NAME_CELLS: (Map<string, number> | undefined)[] = [];
function nameCell(scope: Handle, name: string): number {
  let m = NAME_CELLS[scope];
  if (m === undefined) NAME_CELLS[scope] = m = new Map();
  let c = m.get(name);
  // (named, so a list's rows may share a rule that reads a name: names move rarely, and nameMoved
  // takes the row off the plan when one does — plans.ts)
  if (c === undefined) m.set(name, (c = ownCell(kernel().addCell(0, false), scope, "$names")));
  return c;
}
/** `name` in `scope` came or went (a State built or took down its child, a view was discarded): its
 *  readers read again. */
export function nameMoved(scope: Handle, name: string): void {
  // (a name that moves — a State, `exists` among them, building or taking down a named view, a
  // discard — is this row's own, as a write is: whether the named view is there can differ row to
  // row, so a rule that reads the name is not shared across rows, whenever the move came, the row's
  // build included — and whether or not this row has read it yet: plans.ts)
  wroteOwn(scope, "$names");
  rowWrote(scope, "$names", true);
  const c = NAME_CELLS[scope]?.get(name);
  if (c !== undefined) touchCell(c);
}
onForget((h) => {
  const m = NAME_CELLS[h];
  if (m === undefined) return;
  NAME_CELLS[h] = undefined;
  for (const c of m.values()) { disownCell(c); kernel().freeCell(c); }
});

// ── objects ──────────────────────────────────────────────────────────────────────────────────

const OBJECTS: (Obj | undefined)[] = [];


/** `h`'s own object: made on first ask, kept until it is discarded. */
export function objectOf(h: Handle): Obj {
  let o = OBJECTS[h];
  if (o === undefined) {
    o = Object.create(templateProto(tmplOf[h]!)) as Obj;
    o.$h = h;
    OBJECTS[h] = o;
  }
  return o;
}
export function objectOrNull(h: Handle): Obj | null { return h >= 0 && alive(h) ? objectOf(h) : null; }
/** The handle behind an object script code holds (a cursor's current one), or -1. */
export function handleOf(o: unknown): Handle { return typeof o === "object" && o !== null && typeof (o as Obj).$h === "number" ? (o as Obj).$h : -1; }

/** Drop `h`'s object (its discard). */
/** `h`'s view is gone: its object, if a script still holds one, answers for no view (never for the
 *  next view this handle is given). */
/** `h`'s object, cut loose (the view is gone): it keeps, readable, the values its program wrote,
 *  computed or declared as they last stood — a script still holding it reads what it last was, as on
 *  main — and every other attribute answers its class's default. */
export function forgetObject(h: Handle, keep = true): void {
  const o = OBJECTS[h];
  if (o === undefined) return;
  const t = tmplOf[h], last: Record<string, unknown> = {};
  if (keep && t !== undefined) {
    // (untracked: a discard reads, it subscribes nothing)
    for (const n of keptNames(t)) { try { last[n] = value(h, n); } catch { /* gone with it */ } }
  }
  LAST.set(o, last);
  // (and the program it was in: a handler that discards its own view goes on to reach `app`)
  const r = rootOf(h);
  if (r !== h && alive(r)) GONE_ROOT.set(o, r);
  o.$h = -1;
  OBJECTS[h] = undefined;
}
/** The attributes a cut-loose object keeps answering: what its template writes or computes, and
 *  what its program's classes declare (worked out once per template). */
const KEPT_NAMES = new WeakMap<Template, string[]>();
function keptNames(t: Template): string[] {
  let k = KEPT_NAMES.get(t);
  if (k !== undefined) return k;
  const names = new Set<string>([...t.written, ...t.rules.map((r) => r.attr)]);
  for (let c: typeof t.cls | null = t.cls; c !== null; c = c.base) {
    if (!c.declared) continue;
    for (const a of Object.keys(c.attrs)) if (c.base === null || c.base.attrs[a] === undefined) names.add(a);
  }
  KEPT_NAMES.set(t, (k = [...names].filter((n) => t.cls.attrs[n] !== undefined)));
  return k;
}
/** What a cut-loose object last was (forgetObject). */
const LAST = new WeakMap<object, Record<string, unknown>>();
/** The program root a discarded view's object belonged to. */
const GONE_ROOT = new WeakMap<object, Handle>();

// ── calling a body ───────────────────────────────────────────────────────────────────────────

const CURSORS = new WeakMap<Template, Obj>();

/** Does a body name its `parent` or its `classroot` parameter? Read once from its text. */
const USES = new WeakMap<Body, { parent: boolean; classroot: boolean; keepsThis: boolean; keepsClassroot: boolean }>();
/** THIS, KEPT: a body that hands `this` on (an argument, a value stored) or closes over it (an arrow
 *  or a function that mentions it, run later) is given the view's own object — the cursor a body
 *  borrows (runBody) is the next view's after it returns. Only `this.x` reads, made while the body
 *  runs, may use the cursor. */
const ESCAPES = /\bthis\b(?!\s*(?:\.|\?\.|\[))/;
const CLOSURE = /=>|\bfunction\b/;
/** Does a body use its view, its parent or its classroot AS A VALUE (`chosen == this`, `{ parent }`),
 *  not only read through it (`this.x`)? Such a body's answer differs by view even where every cell it
 *  reads is the same: a list's rows may not share it (rules.ts bindRules, plans.ts). */
const IDENTITY = new WeakMap<Body, boolean>();
/** A body whose answer is not a function of what it reads — a random number, the clock read
 *  directly — answers each view anew: rows may not share it either (`tint = { … Math.random() … }`
 *  is each row's own tint). Global names, kept by every build. */
const UNREPEATABLE = /\bMath\.random\s*\(|\bDate\.now\s*\(|\bperformance\.now\s*\(|\bnew\s+Date\s*\(\s*\)|\bcrypto\.(?:randomUUID|getRandomValues)\s*\(/;
const esc = (n: string): string => n.replace(/\$/g, "\\$");
/** The compiler's facts on a body (lower.ts withUses), when it gave them: bits of BODY_USES. */
const BODY_IDENTITY = 1, BODY_UNREPEATABLE = 2, BODY_KEEPS_THIS = 4, BODY_KEEPS_ROOT = 8, BODY_PARENT = 16, BODY_ROOT = 32;
const usesBits = (fn: Body): number | undefined => {
  const u = (fn as { $uses?: number }).$uses ?? ((fn as { $inner?: Body }).$inner as { $uses?: number } | undefined)?.$uses;
  return typeof u === "number" ? u : undefined;
};
export function usesIdentity(fn: Body): boolean {
  const bits = usesBits(fn);
  if (bits !== undefined) return (bits & (BODY_IDENTITY | BODY_UNREPEATABLE)) !== 0;
  let v = IDENTITY.get(fn);
  if (v === undefined) {
    const inner = (fn as { $inner?: Body }).$inner ?? fn;
    if ((inner as { $thisSafe?: boolean }).$thisSafe === true) v = (inner as { $identity?: boolean }).$identity === true;
    else {
      // `parent` and `classroot` are the body's first two parameters, under whatever names the
      // build gave them (a bundled program renames them); `this` is itself. A cast,
      // `(parent as Row)._rad`, compiles to `(parent)._rad`: a read through it, not its use
      const src = Function.prototype.toString.call(inner);
      const open = src.indexOf("("), close = src.indexOf(")", open);
      const names = ["this", ...src.slice(open + 1, close).split(",").map((p) => p.trim()).slice(0, 2).filter((p) => p !== "")];
      let body = src.slice(close + 1);
      // (only a cast's parentheses: a call's, `passage(parent)`, follow a name and stay)
      for (const n of names) body = body.replace(new RegExp(`(?<![\\w$)\\]])\\(\\s*(${esc(n)})\\s*\\)`, "g"), "$1");
      v = names.some((n) => new RegExp(`(?<![.\\w$])${esc(n)}(?![\\w$])(?!\\s*(?:\\.|\\?\\.|\\[|:|=(?!=)))`).test(body));
    }
    if (!v && UNREPEATABLE.test(Function.prototype.toString.call(inner))) v = true;
    IDENTITY.set(fn, v);
  }
  return v;
}
function usesOf(fn: Body): { parent: boolean; classroot: boolean; keepsThis: boolean; keepsClassroot: boolean } {
  let u = USES.get(fn);
  if (u === undefined) {
    const bits = usesBits(fn);
    if (bits !== undefined) {
      u = { parent: (bits & BODY_PARENT) !== 0, classroot: (bits & BODY_ROOT) !== 0, keepsThis: (bits & BODY_KEEPS_THIS) !== 0, keepsClassroot: (bits & BODY_KEEPS_ROOT) !== 0 };
      USES.set(fn, u);
      return u;
    }
    const inner = (fn as { $inner?: Body }).$inner ?? fn;   // (a body that names Keyboard is wrapped: askingKeys)
    const src = Function.prototype.toString.call(inner);
    const open = src.indexOf("("), close = src.indexOf(")", open);
    const params = src.slice(open + 1, close).split(",").map((p) => p.trim());
    const body = src.slice(close + 1);
    const names = (p: string | undefined): boolean => p !== undefined && p !== "" && new RegExp(`(^|[^\\w$.]|\\.\\.\\.)${p.replace(/\$/g, "\\$")}(?![\\w$])`).test(body);
    const keepsThis = (inner as { $thisSafe?: boolean }).$thisSafe !== true && (ESCAPES.test(body) || (CLOSURE.test(body) && /\bthis\b/.test(body)));
    // (`classroot` handed on, not only read through — `{ [classroot] }` — in a class's own body is
    // the view itself, as `this` is: it too needs the view's own object, never the stand-in)
    const cr = params[1];
    const keepsClassroot = cr !== undefined && cr !== "" && new RegExp(`(?<![.\\w$])${cr.replace(/\$/g, "\\$")}\\b(?!\\s*(?:\\.|\\?\\.|\\[))`).test(body.replace(new RegExp(`\\(\\s*(${cr.replace(/\$/g, "\\$")})\\s*\\)`, "g"), "$1"));
    u = { parent: names(params[0]), classroot: names(params[1]), keepsThis, keepsClassroot };
    USES.set(fn, u);
  }
  return u;
}

/** Run a method on `self` (whatever it was called on): its `parent` and `classroot` handed where
 *  the body names them, and its `$base` where its source says `super`. */
/** A view waiting to be built (`buildWhenShown`, build.ts): a call of one of its methods builds it
 *  first — the method may read what it holds. */
// (hoisted: provided while this module may still be loading)
// eslint-disable-next-line no-var
var WAITED: ((h: Handle) => boolean) | null;
export function provideBuildOnCall(f: (h: Handle) => boolean): void { WAITED = f; }
function callOn(self: Obj, m: MethodSpec, args: readonly unknown[]): unknown {
  const u = usesOf(m.fn), h0 = self.$h;
  if (h0 < 0) return undefined;                          // (its view is gone: forgetObject)
  // (called on a body's stand-in, a method that hands its view on — `return [this]` — is given the
  // view's own object: the stand-in is the next view's once the body returns)
  if (OBJECTS[h0] !== self && (u.keepsThis || (!m.outer && u.keepsClassroot))) self = objectOf(h0);
  const h = h0;
  if (WAITED != null) WAITED(h);
  const parent = u.parent ? objectOrNull(parentOf[h]) : null;
  const classroot = u.classroot ? (m.outer ? objectOrNull(croot[h]) : self) : null;
  enterMethod();
  try { return m.fn.call(self, parent, classroot, m.base === null ? NO_BASE : baseOf(self, m.base), ...args); } finally { leaveMethod(); }
}

/** A program writes `h`'s `name` itself: a rule that only fills in for it (yielding — a measure, a
 *  size from its children) gives way for good, as main's direct write displaces it. */
function programWrites(h: Handle, name: string): void {
  scriptWrote(h, name);
  assigned(h, name);
}

/** `h.name` is assigned (a handler's write, a Spring's step): a rule that only fills in for it
 *  (yielding — a declared default, a measure, a size from its children) gives way for good, as
 *  declare.md §5 says of a declared default: the assignment lands, and the formula is gone. */
export function assigned(h: Handle, name: string): void {
  const own = ruleComputing(h, name);
  if (own >= 0 && ruleYields(own) && !slotTaken(h, name)) retireRule(own);
  if ((name === "width" || name === "height") && !slotTaken(h, name)) dropAxis(h, name);
}

/** What `super.name(…)` reaches from a body: the methods installed before its source, on `self`,
 *  and beneath them the runtime class's own. (Made per call: only a body that says super has one.) */
const NO_BASE: object = Object.freeze({});
function baseOf(self: Obj, before: ReadonlyMap<string, MethodSpec>): object {
  const b = Object.create(baseProto(tmplOf[self.$h]!.cls, before)) as { $h: Handle; $self: Obj };
  b.$h = self.$h; b.$self = self;
  return b;
}
/** The methods a `$base` answers, for one class and one set of earlier sources: made once, each
 *  reading the instance from the `$base` object it is called on. */
const BASE_PROTOS = new WeakMap<ReadonlyMap<string, MethodSpec>, Map<ClassDesc, object>>();
function baseProto(cls: ClassDesc, before: ReadonlyMap<string, MethodSpec>): object {
  let byCls = BASE_PROTOS.get(before);
  if (byCls === undefined) BASE_PROTOS.set(before, (byCls = new Map()));
  let P = byCls.get(cls) as Record<string, unknown> | undefined;
  if (P !== undefined) return P;
  P = {};
  for (let c: ClassDesc | null = cls; c !== null; c = c.base) {
    for (const [name, fn] of Object.entries(c.methods)) if (!(name in P)) P[name] = function (this: { $h: Handle }, ...a: unknown[]) { return fn(this.$h, ...(a as never[])); };
  }
  for (const [name, m] of before) P[name] = function (this: { $self: Obj }, ...a: unknown[]) { return callOn(this.$self, m, a); };
  byCls.set(cls, P);
  return P;
}

/** Fire `h`'s handler `name` (`onStop`, `onPost`…), when it declares one: contained as callHandler is.
 *  True: it had one. */
export function fireHandler(h: Handle, name: string, args: readonly unknown[] = []): boolean {
  const m = tmplOf[h]?.handlers.get(name);
  if (m === undefined) return false;
  callHandler(m, h, args);
  return true;
}

/** Run a handler as `h`'s, on its own object: what a handler does with `this` (hands it to the
 *  focus service, keeps it) must outlive the call. */
export function callHandler(m: MethodSpec, h: Handle, args: readonly unknown[]): unknown {
  // A throwing handler is loud and attributed, never fatal (main's fireEvent): the settle it fired
  // in goes on; the error rides as the second argument, its stack naming the program's own frames
  try { return callHandlerRaw(m, h, args); }
  catch (e) {
    const o = objectOf(h);
    console.error(`[Declare] ${m.name} on ${nodeLabel(o as never)} threw: ${(e as Error)?.message ?? e}`, e);
    noteFailure("handler", `${m.name} on ${nodeLabel(o as never)}`, String((e as Error)?.message ?? e));
    return undefined;
  }
}
/** Call handler `m` and let what it throws through: for a caller with a guard of its own (a Time
 *  counts its ticks' throws; a stream says its own). Timed while a profile records. */
export function callHandlerRaw(m: MethodSpec, h: Handle, args: readonly unknown[]): unknown {
  const p = profileHook;
  const o = objectOf(h);
  if (p === null) return callOn(o, m, args);
  p.begin();
  const t0 = performance.now();
  try { return callOn(o, m, args); }
  finally { p.spent("handler", `${m.name} on ${nodeLabel(o as never)}`, performance.now() - t0); }
}

/** Run `fn` as `h`'s: `this` is its template's cursor set to `h` (or its own object, when it has
 *  one), `parent` and `classroot` its, where the body names them. `outer`: a use site's body,
 *  whose classroot is the enclosing one; a class body's classroot is the instance itself. */
export function callBody(fn: Body, h: Handle, outer: boolean, ...args: unknown[]): unknown {
  return runBody(fn, h, outer ? croot[h] : -2, args);
}
/** Run `fn` as `h`'s with `scope` as its classroot (a State's override: the view's body, written in
 *  the State's scope). */
export function callBodyIn(fn: Body, h: Handle, scope: Handle): unknown {
  return runBody(fn, h, scope, []);
}
/** Run method `m` as `h`'s, on its template's cursor (an instance with no object of its own gets
 *  none for it): what the runtime calls on many instances alike (a drawing's `draw(d)`). */
export function callMethod(m: MethodSpec, h: Handle, args: readonly unknown[]): unknown {
  enterMethod();
  try { return runBody(m.fn, h, m.outer ? croot[h] : -2, args, m.base); } finally { leaveMethod(); }
}

/** (`scope`: the classroot's handle; -2, the instance itself. `base`: a method's — its `$base`
 *  goes before its arguments; undefined for a rule's body, which takes none.) */
function runBody(fn: Body, h: Handle, scope: Handle, args: readonly unknown[], base?: ReadonlyMap<string, MethodSpec> | null): unknown {
  const u = usesOf(fn);
  const own = OBJECTS[h] ?? (u.keepsThis || (scope === -2 && u.keepsClassroot) ? objectOf(h) : undefined);
  const t = tmplOf[h]!;
  let self: Obj;
  let cur: Obj | undefined;
  let was = -1;
  if (own !== undefined) self = own;
  else {
    cur = CURSORS.get(t);
    if (cur === undefined) { cur = Object.create(templateProto(t)) as Obj; cur.$h = -1; CURSORS.set(t, cur); }
    was = cur.$h;
    cur.$h = h;
    self = cur;
  }
  try {
    const parent = u.parent ? objectOrNull(parentOf[h]) : null;
    const classroot = u.classroot ? (scope === -2 ? self : objectOrNull(scope)) : null;
    const v = base === undefined ? fn.call(self, parent, classroot, ...args) : fn.call(self, parent, classroot, base === null ? NO_BASE : baseOf(self, base), ...args);
    return cur !== undefined && v === cur ? objectOf(h) : v;
  } finally {
    if (cur !== undefined) cur.$h = was;
  }
}
