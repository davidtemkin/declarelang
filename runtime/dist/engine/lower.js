// engine/lower — a program's elements, lowered to class descriptions and templates.
//
// The input is a ROUTED program (route.ts): the compiler has checked it, turned its literals into
// values (`kind: "value"`), and written onto each attribute how it is wired (`route`: a provided
// value, a record cursor, a theme, a font, a list, a class-typed slot, a State's override) and its
// slot type where a value still needs converting (a data read). Lowering reads those answers; it
// never asks a schema.
//
// Two products:
//   describeProgram — each Declare class (the library's and the program's) as a ClassDesc on top
//                     of its base, with the bodies its instances are made from, base first;
//   lowerTemplate   — one use site as a Template (template.ts), its children and members lowered
//                     with it.
//
// SOURCES AND ORDER. An instance's attributes, methods and children come from its class bodies,
// base first, then its use site; a later source replaces an earlier one's attribute or method,
// while children are concatenated (tree order is paint order). Attributes are read in the routes'
// order (main's instantiate.ts, which this replaces): a literal list, a theme, a font, a provided
// value, a `{ }`, a `:` path, a percentage or alignment, a plain value.
//
// NOT YET CARRIED (each its own step, in this module, before the apps that use it):
//   defaultPlacement (children of later sources go into a named child), keyBindings layers,
//   links (the compiler's navigation relation), `exists` and State (lowered by the parser to a
//   State), class-typed slots other than `layout`.
import { SLOW } from "./slow.js";
import { DeclareError, diag } from "../errors.js";
import { compileBody, compileExpr, askingKeys, bodyLabel, currentScriptScope, withScriptScope } from "../expr.js";
import { isPercent, isAlign, nullablePrimitive } from "../value.js";
import { literalValue, literalList, declDefault } from "../literal-read.js";
import { builtIn, describeDeclared, descends, viewFixed, viewExt } from "./describe.js";
import { themeSetter } from "./adjust.js";
import { STATE_CHILD_NAMES, overridesOn } from "./template.js";
import { shapeNames } from "../shape-resolve.js";
import { computingBody } from "./provide.js";
/** May this program make a `tag` it names by a string (`createView`, `classFor`)? A class of its own, always;
 *  a built-in one where the compile found the program uses it, or `use [ … ]` keeps it. The same answer on
 *  a development page, which carries every class, as in a production build, which carries those. */
export const mayMake = (ctx, tag) => ctx.classes.has(tag) || (builtIn(tag) !== undefined && (ctx.permitted === undefined || ctx.permitted.has(tag) || tag === "View" || tag === "Node"));
export const noClassNamed = (by, tag) => new DeclareError(diag `${by}: no class named '${tag}' — declare the class, include its library, or keep it with 'use [ ${tag} ]'`);
/** A class's own position and size are defaults a parent's layout may take over (main's
 *  CLASS_DEFAULT_GEOMETRY): what a class body binds there yields; what a use site binds claims. */
const CLASS_DEFAULT_GEOMETRY = new Set(["x", "y", "width", "height"]);
/** Every Declare class of `program`, described on top of its base (a built-in or another
 *  Declare class), in any order of declaration — each the first time it is asked for. */
const NO_SHAPES = new Set();
export function describeProgram(program) {
    const decls = new Map(program.classes.map((c) => [c.name, c]));
    const shapes = shapeNames(program);
    const out = new Map();
    const visiting = new Set();
    // (a type that is Theme or extends it, by name: asked while the classes are still being described)
    const isTheme = (type) => {
        for (let n = type, i = 0; n !== undefined && i < 64; i++) {
            if (n === "Theme")
                return true;
            const d = decls.get(n);
            if (d === undefined)
                return descends(builtIn(n) ?? null, "Theme");
            n = d.base;
        }
        return false;
    };
    const describe = (c) => {
        const had = out.get(c.name);
        if (had !== undefined)
            return had;
        if (visiting.has(c.name))
            throw new DeclareError(`class ${c.name} extends itself, through ${[...visiting].join(" → ")}`, c.body.pos);
        visiting.add(c.name);
        try {
            const baseDecl = decls.get(c.base);
            const base = baseDecl !== undefined ? describe(baseDecl) : null;
            const baseDesc = base?.desc ?? builtIn(c.base);
            if (baseDesc === undefined)
                throw new DeclareError(`class ${c.name} extends '${c.base}', which is no class`, c.body.pos);
            const dc = {
                name: c.name,
                desc: describeDeclared(c.name, baseDesc, { attrs: declaredAttrs(c.body.decls, c.name, shapes, isTheme) }),
                chain: [...(base?.chain ?? []), c.body],
            };
            out.set(c.name, dc);
            return dc;
        }
        finally {
            visiting.delete(c.name);
        }
    };
    return {
        get: (name) => { const c = decls.get(name); return c === undefined ? undefined : describe(c); },
        has: (name) => decls.has(name),
        family: (name) => {
            const seen = new Set();
            for (let c = decls.get(name); c !== undefined; c = decls.get(c.base)) {
                if (seen.has(c.name))
                    return undefined;
                seen.add(c.name);
                if (!decls.has(c.base))
                    return builtIn(c.base)?.family;
            }
            return undefined;
        },
        // (every class: a rich text's tags ask which are views — boot.ts programViewClasses)
        *[Symbol.iterator]() { for (const c of program.classes)
            yield [c.name, describe(c)]; },
    };
}
/** A body's declared attributes (`count: number = 0`) as attribute specs: a number or boolean
 *  (or either `| null`) is a cell in the block; anything else a side value. A `{ }` default is
 *  not a spec value: it stands as the template's `default` rule (lowerTemplate). */
function declaredAttrs(decls, owner, shapes = NO_SHAPES, isTheme = () => false) {
    const specs = {};
    for (const d of decls) {
        const written = d.type.endsWith("?") ? d.type.slice(0, -1) : d.type;
        const nullable = nullablePrimitive(d.type);
        const kind = nullable === "n" || written === "number" ? "number" : nullable === "b" || written === "boolean" ? "boolean" : "value";
        const literal = d.def !== null && d.def.kind !== "code" ? declDefault(d, owner) : undefined;
        specs[d.name] = {
            def: literal !== undefined ? literal : nullable !== null ? null : kind === "number" ? 0 : kind === "boolean" ? false : undefined,
            kind,
            nullable: nullable !== null,
            readOnly: d.readOnly,
            ...(d.def !== null && d.def.kind === "code" ? { byFormula: true } : {}),
            ...(written === "Color" ? { color: true } : {}),
            ...(shapes.has(written.endsWith("[]") ? written.slice(0, -2) : written) ? { record: true } : {}),
            // (a Theme-typed attribute: an adjustment lands as its copy — adjust.ts themeSetter)
            ...(isTheme(written) ? { set: themeSetter(d.name) } : {}),
        };
    }
    return specs;
}
/** The template of one use site. `root`: the program's root, whose own body is its use site (its
 *  bindings are written in its own scope, not outward). */
/** Each program's templates by element: a class body's child is the same element at every use of
 *  the class, and lowers the same there (nothing of the use site reaches it: a placement copies the
 *  child it fills, lower.ts placeChildren), so it is lowered once and its template shared — as one
 *  use site's template is by all its instances. (A group's settings make one of their own.) */
const LOWERED = new WeakMap();
export function lowerTemplate(el, ctx, root = false, cascade = null, owner = null) {
    if (root || cascade !== null)
        return lowerFresh(el, ctx, root, cascade, owner);
    let byEl = LOWERED.get(ctx);
    if (byEl === undefined)
        LOWERED.set(ctx, (byEl = new WeakMap()));
    let t = byEl.get(el);
    if (t === undefined)
        byEl.set(el, (t = lowerFresh(el, ctx, false, null, owner)));
    return t;
}
/** (`owner`: the class of the view a State is lowered under — its overrides' slots are that view's) */
function lowerFresh(el, ctx, root, cascade, owner = null) {
    const dc = ctx.classes.get(el.tag);
    let cls = dc?.desc ?? builtIn(el.tag);
    if (cls === undefined)
        throw new DeclareError(`unknown class '${el.tag}'`, el.pos);
    // inline declarations (`App [ count: number = 0, … ]`) make the use site its own subclass
    if (el.decls.length > 0)
        cls = describeDeclared(el.tag, cls, { attrs: declaredAttrs(el.decls, el.tag, ctx.shapes, (type) => descends(ctx.classes.get(type)?.desc ?? builtIn(type) ?? null, "Theme")) });
    const sources = placeChildren([...(dc?.chain ?? []).map((b) => ({ el: b, outer: false })), { el, outer: !root }], ctx);
    const t = {
        tag: el.tag, cls, el, pos: el.pos, name: el.name ?? null,
        ...(el.raw !== undefined ? { raw: el.raw } : {}),
        plainLayout: el.tag === "SimpleLayout" && el.methods.length === 0 && el.decls.length === 0 && el.children.length === 0,
        // (laid out over the class's whole block while lowering; made compact at the end: compactBlock)
        slots: cls.slots, init: cls.slots.defaults.slice(), initNulls: cls.slots.defaultNulls.slice(), consts: {}, ext: null, keyLayers: null,
        values: {}, rules: [], provisions: [], methods: new Map(), handlers: new Map(),
        children: [], members: [], datapath: null, layout: null, filled: [],
        ownNames: [...new Set([...(dc?.chain ?? []), el].flatMap((b) => levelNames(b, ctx)))],
        written: new Set(), atSite: new Set(),
        overrides: [], perInstance: new Set(), reads: Object.create(null),
    };
    // methods and handlers: a later source's replaces an earlier one's; a source that says `super`
    // keeps what was there before it, for its bodies' `$base`
    const sofar = new Map();
    for (const s of sources) {
        const base = s.el.methods.some((m) => m.usesSuper === true) ? new Map(sofar) : null;
        for (const m of s.el.methods) {
            if (m.name.startsWith("$"))
                throw new DeclareError(`${el.tag}.${m.name}: '${m.name}' is runtime plumbing (a $-member) — choose another name`, m.pos);
            // a method may replace a runtime METHOD, never a field of its class, nor a member of every object
            if (cls.attrs[m.name] !== undefined && cls.methods[m.name] === undefined && !/^on[A-Z]/.test(m.name))
                throw new DeclareError(`${cls.name}.${m.name}: '${m.name}' is a built-in field of the runtime ${cls.name}, not a method — a method may not take its name`, m.pos);
            if (m.name in Object.prototype)
                throw new DeclareError(`${cls.name}.${m.name}: '${m.name}' is a member of every object — choose another name`, m.pos);
            const params = m.params.map((p) => p.name);
            let fn;
            {
                const c = compileBody(params, m.body, bodyLabel(el.tag, m.name, m.pos));
                if ("error" in c)
                    throw new DeclareError(`${el.tag}.${m.name}: ${c.error}`, m.pos);
                fn = withUses(c.fn, m.uses);
            }
            const spec = { fn, outer: s.outer, name: m.name, base };
            (/^on[A-Z]/.test(m.name) ? t.handlers : t.methods).set(m.name, spec);
            sofar.set(m.name, spec);
        }
    }
    // attributes: the last source to write one decides it
    const attrs = new Map();
    for (const s of sources)
        for (const a of s.el.attrs)
            attrs.set(a.name, { attr: a, outer: s.outer, site: s === sources[sources.length - 1] });
    // `keyBindings` is read layer by layer (key-bindings.md, main's instantiate.ts): every source that
    // declares it keeps its own table, the use site's first, then each class body's from the leaf
    // down — declaring one adds a layer, never replaces one. Its formula is compiled here, as every
    // formula is, and run as a key arrives (focus.ts, through the object's `$keyLayers`): no rule stands
    // for it — every control carries a table, and few are ever asked.
    if (attrs.has("keyBindings")) {
        const layers = [];
        for (let i = sources.length - 1; i >= 0; i--)
            for (const a of sources[i].el.attrs)
                if (a.name === "keyBindings" && a.value.kind === "code")
                    layers.push({ fn: body(a.value, t.tag, a.name), outer: sources[i].outer });
        t.keyLayers = layers;
        attrs.delete("keyBindings");
    }
    for (const { attr, outer, site } of attrs.values())
        lowerAttr(t, attr, outer, site, ctx, owner);
    t.written = new Set([...attrs.values()].filter((a) => a.attr.route !== "override").map((a) => a.attr.name));
    t.atSite = new Set([...attrs.values()].filter((a) => a.site && a.attr.route !== "override").map((a) => a.attr.name));
    // an animator in a group: the group's settings it does not make itself
    if (cascade !== null && cls.family === "animator" && !descends(cls, "AnimatorGroup"))
        for (const [n, v] of cascade)
            if (!t.written.has(n))
                setLiteral(t, n, v);
    const passes = descends(cls, "AnimatorGroup") ? groupCascade(t, cascade) : null;
    // a declared `{ }` default stands where no source set or bound its attribute
    for (const s of sources) {
        for (const d of s.el.decls) {
            if (d.def?.kind !== "code" || attrs.has(d.name))
                continue;
            t.rules.push({ kind: "default", attr: d.name, fn: body(d.def, el.tag, d.name), outer: s.outer, pos: d.def.pos, src: d.def.src, ...(d.def.deps?.length ? { deps: d.def.deps } : {}), ...ruleFacts(d.def.uses) });
        }
    }
    // (the link an activation handler's openURL names: the nearest source's — main's instantiate)
    for (const s of sources)
        if (s.el.link)
            t.navLink = s.el.link;
    // children and members, every source's in order; the instances filling attributes; replicated children
    const scope = currentScriptScope();
    for (const s of sources) {
        // (an attribute set to null — `layout = null` — cancels the instance a source before it wrote in
        // place for it: the nearest source decides)
        for (const a of s.el.attrs)
            if (a.value.kind === "ident" && a.value.name === "null")
                t.filled = t.filled.filter((f) => f.name !== a.name);
        for (const c of s.el.children) {
            if (c.classSlot !== undefined && c.name !== null) {
                // (`classSlot` is the slot's type; the element's name is the attribute it fills, and a later
                // source's instance for the same attribute replaces an earlier one)
                const slotName = c.name;
                t.filled = [...t.filled.filter((f) => f.name !== slotName), { name: slotName, t: lowerTemplate(c, ctx), outer: s.outer }];
                continue;
            }
            const rows = rowsOf(c);
            // (`classFor` on one child: its class is a rule's answer, so the element is lowered without it)
            const one = rows === null ? c.attrs.find((a) => a.name === "classFor" && a.value.kind === "code") : undefined;
            const el = rows !== null || one !== undefined ? withoutRowAttrs(c) : c, under = cls.name;
            // (a view or a Node is lowered when something first builds or reads it; a State at once — its
            // view takes its children and names from it now — as is a class this cannot place yet, so its
            // error is said at load)
            const family = familyOf(c.tag, ctx);
            const spec = family === undefined || family === "state" ? new Child(c.name, s.outer, lowerTemplate(el, ctx, false, passes, under))
                : new Child(c.name, s.outer, null, family, () => withScriptScope(scope, () => lowerTemplate(el, ctx, false, passes, under)));
            const from = PLACED_FROM.get(c);
            if (from !== undefined)
                spec.placed = from;
            if (rows !== null) {
                spec.rows = rows;
                // a class per record: each class's rows from the same element, as that class
                if (rows.classFor !== undefined) {
                    // (lowered on first use, in the program's script scope, as the rest was)
                    const row = withoutRowAttrs(c), made = new Map();
                    rows.variant = (cls) => {
                        if (cls === c.tag)
                            return spec.t;
                        let v = made.get(cls);
                        if (v === undefined && !mayMake(ctx, cls))
                            throw noClassNamed("classFor", cls);
                        if (v === undefined)
                            made.set(cls, (v = withScriptScope(scope, () => lowerTemplate({ ...row, tag: cls }, ctx))));
                        return v;
                    };
                }
            }
            if (one !== undefined && one.value.kind === "code") {
                // one child of the class a value names: the same element lowered as that class, on first use
                const made = new Map();
                spec.oneOf = {
                    classFor: body(one.value, c.tag, "classFor"),
                    variant: (cls) => {
                        if (cls === c.tag)
                            return spec.t;
                        let v = made.get(cls);
                        if (v === undefined)
                            made.set(cls, (v = withScriptScope(scope, () => lowerTemplate({ ...el, tag: cls }, ctx))));
                        return v;
                    },
                };
            }
            (spec.family === "view" ? t.children : t.members).push(spec);
            // a State's children are built into this view while it is applied, at its place among them
            if (spec.family === "state" && spec.t.children.length > 0) {
                const slot = new Child(null, spec.outer, spec.t);
                slot.stateSlot = spec.t;
                t.children.push(slot);
                for (const k of spec.t.children)
                    if (k.name !== null)
                        STATE_CHILD_NAMES.add(k.name);
            }
            // (its members come and go with it too: `exists` on a Node or a Spring)
            if (spec.family === "state")
                for (const k of spec.t.members)
                    if (k.name !== null)
                        STATE_CHILD_NAMES.add(k.name);
        }
    }
    // (the layout pass's own: the instance filling an attribute whose class is a layout)
    const lay = t.filled.find((f) => f.t.cls.family === "layout");
    t.layout = lay === undefined ? null : { t: lay.t, outer: lay.outer };
    // a view that names an exit animation: what its `visible` is given (a formula, a literal; a State's
    // override, template.ts overridesOn; an assignment, objects.ts) is its wish to be shown, and
    // `visible` stays true while it goes (classes/view.ts bindGoing)
    if (t.cls.family === "view" && (t.values.exitAnimation != null || t.rules.some((r) => r.attr === "exitAnimation"))) {
        const moved = (x) => { if (x.attr === "visible")
            x.attr = "$wantVisible"; };
        t.goes = true;
        for (const r of t.rules)
            moved(r);
        // (one written hidden is built hidden, and wishes to be)
        if (t.init[t.cls.slots.index.visible] === 0)
            setLiteral(t, "$wantVisible", false);
    }
    compactBlock(t);
    return t;
}
/** What the compiler found a body uses (runtime/src/deps.ts, compiler dep-extract.ts bodyUses), on the
 *  body itself: engine/objects.ts reads it before the body's text. (A body is one function per text, and
 *  one text uses what it uses.) */
function withUses(fn, uses) {
    // (a program whose bodies carry what they use gives a body that uses nothing no entry: none)
    const u = uses ?? (BODY_FACTS ? 0 : undefined);
    if (fn === null || typeof fn !== "function")
        return fn;
    // (one that names Keyboard runs as the keyboard's caller: expr.ts)
    // (a program that carries no facts — one parsed and never compiled — is asked by its text, as
    // engine/objects.ts usesOf asks it)
    if (u !== undefined ? (u & BODY_KEYBOARD) !== 0 : /\bKeyboard\b/.test(Function.prototype.toString.call(fn)))
        fn = askingKeys(fn);
    if (u !== undefined)
        fn.$uses = u;
    return fn;
}
/** What layout and building ask of a formula before it runs, as the compiler found it (dep-extract.ts
 *  BODY_USES) and carried on the formula: never its text, which a built program does not have. */
const BODY_PARENT_WIDTH = 64, BODY_PARENT_HEIGHT = 128, BODY_BRANCHES = 256, BODY_CONTENT_SIZE = 512, BODY_OWN_CONTENTS = 1024, BODY_KEYBOARD = 2048;
function ruleFacts(uses) {
    const u = uses ?? 0;
    return { ...((u & BODY_BRANCHES) !== 0 ? { branches: true } : {}), ...((u & BODY_CONTENT_SIZE) !== 0 ? { contentSize: true } : {}), ...((u & BODY_OWN_CONTENTS) !== 0 ? { readsContents: true } : {}) };
}
/** Does the program being built carry its bodies' facts (compiler dep-extract.ts)? boot.ts says. */
let BODY_FACTS = false;
export function programCarriesFacts(on) { BODY_FACTS = on; }
/** A child or member as its parent's template holds it. Its own template is lowered the first time
 *  anything reads `t`: a screen or an overlay not built at load is not lowered at load either. */
class Child {
    name;
    outer;
    #t;
    #make;
    family;
    constructor(name, outer, t, family, make) {
        this.name = name;
        this.outer = outer;
        this.#t = t;
        this.#make = make ?? null;
        this.family = t !== null ? t.cls.family : family;
        // (the shortcut off: lowered now, as its parent is — engine/slow.ts)
        if (t === null && SLOW.has("lazy")) {
            this.#t = this.#make();
            this.#make = null;
        }
    }
    get t() {
        let t = this.#t;
        if (t === null) {
            t = this.#t = this.#make();
            this.#make = null;
        }
        return t;
    }
}
const CASCADE_ATTRS = ["attribute", "to", "from", "duration", "easing", "relative"];
/** What a group gives its members: what it was given, overlaid with its own literals. */
function groupCascade(t, given) {
    const out = new Map(given ?? []);
    for (const n of CASCADE_ATTRS) {
        if (!t.written.has(n) || t.rules.some((r) => r.attr === n))
            continue;
        const i = t.slots.index[n];
        out.set(n, i === undefined ? t.values[n] : t.initNulls[i] === 1 ? null : t.slots.kinds[i] === "b" ? t.init[i] === 1 : t.init[i]);
    }
    return out;
}
const CLASS_COMPACT = new WeakMap();
function classCompact(cls) {
    let c = CLASS_COMPACT.get(cls);
    if (c !== undefined)
        return c;
    const C = cls.slots, isView = cls.family === "view";
    const consts = Object.create(null);
    C.names.forEach((n, ci) => { consts[n] = C.nullable[ci] && C.defaultNulls[ci] === 1 ? null : C.kinds[ci] === "b" ? C.defaults[ci] !== 0 : C.defaults[ci]; });
    c = { consts, fixed: new Set(isView ? viewFixed() : []), ext: new Set(isView ? viewExt() : []) };
    CLASS_COMPACT.set(cls, c);
    return c;
}
function compactBlock(t) {
    const C = t.cls.slots, CC = classCompact(t.cls);
    const keep = new Set();
    const all = t.cls.family === "layout";
    // (a fact the runtime writes — a read-only attribute — is a constant until it is written: the
    // write gives that instance its own value, values.ts landOwn)
    if (all)
        for (const n of C.names)
            keep.add(n);
    for (const r of t.rules)
        keep.add(r.attr);
    for (const n of t.cls.ruleAttrs)
        keep.add(n);
    for (const m of t.members)
        if (m.family === "animator" && typeof m.t.values.attribute === "string")
            keep.add(m.t.values.attribute);
    // (what a State of its overrides while applied)
    for (const m of t.members)
        if (m.family === "state")
            for (const o of overridesOn(t, m.t))
                keep.add(o.attr);
    t.perInstance = new Set(keep);
    // a view's extension: its own per instance where the template moves one of its fields (a rule,
    // an animator, a State's override) or scrolls (its offsets are written as it scrolls); else
    // shared — an instance that writes one later takes its own then (values.ts)
    const isView = t.cls.family === "view";
    if (isView) {
        const EXT = viewExt();
        const sc = "scrolls" in t.values ? t.values.scrolls : t.cls.attrs.scrolls?.def;
        const own = EXT.some((n) => keep.has(n) && t.cls.attrs[n]?.readOnly !== true) || keep.has("scrolls") || (sc != null && sc !== "none");
        const init = new Float64Array(EXT.length), initNulls = new Uint8Array(EXT.length);
        const kinds = [], nl = [];
        EXT.forEach((n, j) => { const ci = C.index[n]; init[j] = t.init[ci]; initNulls[j] = t.initNulls[ci]; kinds.push(C.kinds[ci]); nl.push(C.nullable[ci]); });
        t.ext = { own, init, initNulls, kinds, nullable: nl, shared: -1 };
    }
    // the fixed prefix first, in its order; the rest in the class's order (a view's extension: apart)
    const names = isView ? [...viewFixed()] : [];
    for (const n of C.names)
        if (keep.has(n) && !CC.fixed.has(n) && !CC.ext.has(n))
            names.push(n);
    const index = Object.create(null);
    const kinds = [], nullable = [];
    const init = new Float64Array(names.length), initNulls = new Uint8Array(names.length);
    for (let i = 0; i < names.length; i++) {
        const n = names[i], ci = C.index[n];
        index[n] = i;
        kinds.push(C.kinds[ci]);
        nullable.push(C.nullable[ci]);
        init[i] = t.init[ci];
        initNulls[i] = t.initNulls[ci];
    }
    // the rest: constants, as values (a boolean as a boolean, a nullable's null as null) — the class's,
    // inherited, with this template's own where it differs; a block attribute is never one
    const consts = Object.create(CC.consts);
    for (let ci = 0; ci < C.names.length; ci++) {
        const n = C.names[ci];
        // (a block or extension attribute reads its cell first: values.ts value — never this)
        if (index[n] !== undefined || CC.ext.has(n))
            continue;
        if (t.init[ci] === C.defaults[ci] && t.initNulls[ci] === C.defaultNulls[ci])
            continue;
        consts[n] = C.nullable[ci] && t.initNulls[ci] === 1 ? null : C.kinds[ci] === "b" ? t.init[ci] !== 0 : t.init[ci];
    }
    t.slots = { index, names, kinds, nullable, defaults: init, defaultNulls: initNulls };
    t.init = init;
    t.initNulls = initNulls;
    t.consts = consts;
}
// ── default placement ────────────────────────────────────────────────────────────────────────
//
// A class body may name one of its children (`defaultPlacement = body`): the VIEWS every LATER
// source writes — a subclass's body, the use site — go into that child instead, appended in order,
// and a layout written with them goes there too, in place of the child's own. A member with no view
// (a Spring, a State, a Dataset) stays on the instance it was written on. A later class may name a
// placement of its own for the sources after it. The moved views keep their scope: a use site's
// bind to the use site's (ChildSpec `placed`).
/** Where each moved child came from: a use site's, or a class body's. */
const PLACED_FROM = new WeakMap();
/** The sources with every later source's views moved into the placement a body names. */
function placeChildren(sources, ctx) {
    const out = sources.map((s) => ({ ...s }));
    for (let i = 0; i < out.length; i++) {
        const name = placementName(out[i].el);
        if (name === null)
            continue;
        // the views of the sources after it (until one names its own), and the layout written with them
        const moved = [];
        let layout = null;
        for (let j = i + 1; j < out.length; j++) {
            const s = out[j], keep = [];
            for (const c of s.el.children) {
                if (c.classSlot !== undefined) {
                    if (familyOf(c.tag, ctx) === "layout")
                        layout = c;
                    else
                        keep.push(c);
                    continue;
                }
                if (!viewish(c, ctx)) {
                    keep.push(c);
                    continue;
                }
                const copy = { ...c };
                PLACED_FROM.set(copy, s.outer ? "site" : "body");
                moved.push(copy);
            }
            out[j] = { ...s, el: { ...s.el, children: keep } };
            if (placementName(s.el) !== null)
                break;
        }
        if (moved.length === 0 && layout === null)
            continue;
        const placed = into(out[i].el, name, moved, layout);
        if (placed === null)
            throw new DeclareError(`defaultPlacement = ${name} — '${out[i].el.tag}' has no child named '${name}' to place children into`, out[i].el.pos);
        out[i] = { ...out[i], el: placed };
    }
    return out;
}
/** The child a body names as its placement, or null. */
function placementName(body) {
    const a = body.attrs.find((x) => x.name === "defaultPlacement");
    if (a === undefined)
        return null;
    const v = a.value;
    return v.kind === "ident" && typeof v.name === "string" ? v.name : typeof v.value === "string" ? v.value : null;
}
/** Is `c` a view — what a placement takes (a State standing for one, by `exists`, too)? */
/** A tag's class family, without describing a Declare class (undefined: no such class). */
function familyOf(tag, ctx) {
    return ctx.classes.has(tag) ? ctx.classes.family(tag) : builtIn(tag)?.family;
}
function viewish(c, ctx) {
    const family = familyOf(c.tag, ctx);
    return family === undefined || family === "view" || (c.existsOf === true && c.children.length === 1 && viewish(c.children[0], ctx));
}
/** `body` with `moved` appended to its descendant named `name` (the shallowest), and `layout` as
 *  that descendant's; null when there is none. */
function into(body, name, moved, layout) {
    // breadth-first: the path to the shallowest child of that name
    const paths = [[body]];
    while (paths.length > 0) {
        const path = paths.shift(), at = path[path.length - 1];
        for (const c of at.children) {
            if (c.name === name && c.classSlot === undefined) {
                const target = { ...c, children: [...c.children.filter((k) => !(layout !== null && k.classSlot !== undefined && k.name === layout.name)), ...(layout !== null ? [layout] : []), ...moved] };
                // copy the path down to it
                let made = target, from = c;
                for (let k = path.length - 1; k >= 0; k--) {
                    const p = path[k];
                    made = { ...p, children: p.children.map((x) => (x === from ? made : x)) };
                    from = p;
                }
                return made;
            }
            paths.push([...path, c]);
        }
    }
    return null;
}
/** The names written in these bodies, at any depth: a named element belongs to the scope of the
 *  body it is written in (its classroot), not to the view it sits under. */
/** The names written one level inside `b`'s brackets — through a State (`exists` lowers to one),
 *  whose children are its view's while it is applied. */
function levelNames(b, ctx) {
    const out = [];
    for (const c of b.children) {
        if (c.classSlot !== undefined)
            continue;
        if (c.name !== null)
            out.push(c.name);
        if (familyOf(c.tag, ctx) === "state")
            out.push(...levelNames(c, ctx));
    }
    return out;
}
/** One attribute, by its route (main's instantiate.ts order). */
function lowerAttr(t, attr, outer, site, ctx, owner = null) {
    const v = attr.value, route = attr.route, name = attr.name;
    if (route === "override") {
        t.overrides.push(lowerOverride(t, attr, outer, ctx, owner));
        return;
    }
    if (name === "defaultPlacement")
        return; // (structure, not a value: placeChildren)
    // a bare list: corners or insets as four numbers, or an array slot's list
    // (through setLiteral: a padding's totals go with it)
    if (route === "corners" && v.kind === "list") {
        setLiteral(t, name, Object.freeze(v.items.map((it) => (it.kind === "number" ? it.value : 0))));
        return;
    }
    if (route === "list" && v.kind === "list") {
        setLiteral(t, name, literalList(v.items));
        return;
    }
    // `theme = SanFrancisco`: the named theme record, provided to everything below
    // `fontFamily = ["Helvetica Neue", "sans-serif"]`: one ordered family chain
    if (route === "font" && ((v.kind === "ident" && v.name !== "null") || v.kind === "list")) {
        const items = v.kind === "ident" ? [v] : v.items;
        t.values[name] = items.map((i) => {
            if (i.kind === "string")
                return i.value;
            throw new DeclareError(`a fontFamily names family strings; a font object is reached in a { }`, i.pos);
        }).join(", ");
        return;
    }
    // a provided value this instance gives everything below it
    if (route === "provision") {
        if (v.kind === "code")
            t.provisions.push({ name, fn: body(v, t.tag, name), outer });
        // (a theme is an instance: `theme = { brand }`; a bare name is refused at check, check.ts)
        else
            t.provisions.push({ name, value: v.kind !== "value" && ctx.provisionValue !== undefined ? ctx.provisionValue(attr) : literalValue(v, attr.slotType, `${t.tag}.${name}`, attr.pos, ctx.unchecked), outer });
        return;
    }
    if (v.kind === "path") {
        // (a many-path is the parent's list, and the record it gives each row is the row's cursor: it
        // replaces the class's own, as any value written where a class is used does)
        if (route === "cursor") {
            t.datapath = v.many ? null : v.plan !== undefined ? { path: v.path, plan: v.plan } : { path: v.path };
            return;
        }
        t.rules.push({ kind: "path", attr: name, path: v.path, ...(v.plan !== undefined ? { plan: v.plan } : {}), type: attr.slotType ?? null, pos: v.pos });
        return;
    }
    const yielding = !site && CLASS_DEFAULT_GEOMETRY.has(name);
    if (v.kind === "code") {
        if (route === "cursor")
            t.datapath = { fn: body(v, t.tag, name), outer };
        // (a size taken from the parent's: left out of the parent's content — in only some branches,
        // `byBranch`, while its last run took it, as main's bind.ts marks it)
        // (`deps`: the compiler's read-paths, for the tools — what explain names a wired rule's reads by)
        else {
            const rule = formula(v, t.tag, name, outer, yielding);
            // (a provided attribute's formula runs as that attribute being worked out: provide.ts)
            if (t.cls.attrs[name]?.provided === true)
                rule.fn = computingBody(rule.fn, name);
            t.rules.push(rule);
        }
        return;
    }
    const value = literalValue(v, attr.slotType, `${t.tag}.${name}`, attr.pos, ctx.unchecked);
    if (isPercent(value)) {
        t.rules.push({ kind: "percent", attr: name, percent: value.percent, yielding, pos: v.pos ?? attr.pos });
        return;
    }
    if (isAlign(value)) {
        t.rules.push({ kind: "align", attr: name, align: value.align, yielding, pos: attr.pos });
        return;
    }
    setLiteral(t, name, value);
}
/** A State's override of its view: a body, a percentage or alignment, or a literal. */
function lowerOverride(t, attr, outer, ctx, owner = null) {
    const v = attr.value, name = attr.name;
    if (v.kind === "path")
        throw new DeclareError(`${t.tag}.${name}: a state override is a value or a { }, not a data read`, v.pos);
    if (v.kind === "code")
        return formula(v, t.tag, name, outer, false);
    // (a State class's literal stayed as written — its body is for whatever view a use puts it in: the
    // view it is lowered under types it, as main's instantiate routes it where the view is known)
    // (asked only of a literal the compile left as written: a shipped value needs no type — and a
    // production build carries no router)
    const type = attr.slotType ?? (owner !== null && v.kind !== "value" ? ctx.typeOf?.(owner, name) ?? undefined : undefined);
    const value = literalValue(v, type, `${t.tag}.${name}`, attr.pos, ctx.unchecked);
    if (isPercent(value))
        return { attr: name, kind: "percent", percent: value.percent, yielding: false, pos: v.pos ?? attr.pos };
    if (isAlign(value))
        return { attr: name, kind: "align", align: value.align, yielding: false, pos: attr.pos };
    return { attr: name, kind: "value", value };
}
/** A literal into the template: a block attribute into `init`, anything else into `values`. */
function setLiteral(t, name, value) {
    const also = t.cls.attrs[name]?.alsoSets;
    if (also !== undefined)
        for (const [n, v] of Object.entries(also(value)))
            setLiteral(t, n, v);
    const i = t.cls.slots.index[name];
    if (i === undefined) {
        t.values[name] = value;
        return;
    }
    if (value === null) {
        t.init[i] = 0;
        t.initNulls[i] = 1;
        return;
    }
    t.init[i] = t.cls.slots.kinds[i] === "b" ? (value ? 1 : 0) : value;
    t.initNulls[i] = 0;
}
function body(v, owner, member) {
    const c = compileExpr(v.src, bodyLabel(owner, member, v.pos));
    if ("error" in c)
        throw new DeclareError(`${owner}.${member} = { … } ${c.error}`, v.pos);
    return withUses(c.fn, v.uses);
}
/** The rule a formula is for `name`, on a view or in a State of one. (`fromParent`: a size it takes from
 *  the parent's — `branches`, in some of them; `deps`: the compiler's read-paths, for the tools.) */
function formula(v, owner, name, outer, yielding) {
    const parentSize = ((v.uses ?? 0) & (name === "width" ? BODY_PARENT_WIDTH : name === "height" ? BODY_PARENT_HEIGHT : 0)) !== 0;
    return { kind: "body", attr: name, fn: body(v, owner, name), outer, yielding, pos: v.pos, src: v.src, ...(v.deps?.length ? { deps: v.deps } : {}), ...ruleFacts(v.uses), ...(parentSize ? { fromParent: true } : {}) };
}
// ── replication ──────────────────────────────────────────────────────────────────────────────
/** The attributes of a replicated element that are the list's, not a row's. */
const ROW_POLICY = new Set(["identityKey", "virtualize", "classFor"]);
/** A replicated child's list (`Row [ datapath = :items[] ]`), or null for an ordinary child. */
function rowsOf(c) {
    const many = c.attrs.find((a) => a.route === "cursor" && a.value.kind === "path" && a.value.many);
    if (many === undefined || many.value.kind !== "path")
        return null;
    if (c.name !== null)
        throw new DeclareError(`a replicated child cannot be named — ':${many.value.path}[]' makes one instance per record, and '${c.name}' names one`, c.pos);
    const key = c.attrs.find((a) => a.name === "identityKey" && a.value.kind === "path");
    const virt = c.attrs.find((a) => a.name === "virtualize");
    let virtualize = false;
    if (virt !== undefined) {
        const vv = virt.value;
        if (vv.kind === "code")
            virtualize = { fn: body(vv, c.tag, "virtualize") };
        // (a list's policy, not a routed attribute: its literal as written — a production build carries
        // no literal parser, and a boolean needs none)
        else if (vv.kind === "value")
            virtualize = vv.value === true;
        else if (vv.kind === "ident")
            virtualize = vv.name === "true";
        else
            virtualize = literalValue(vv, virt.slotType, `${c.tag}.virtualize`, virt.pos) === true;
    }
    const cf = c.attrs.find((a) => a.name === "classFor");
    const keyExpr = c.attrs.find((a) => a.name === "identityKey" && a.value.kind === "code");
    return {
        ...(keyExpr !== undefined && keyExpr.value.kind === "code" ? { keyFn: body(keyExpr.value, c.tag, "identityKey") } : {}),
        path: many.value.path,
        ...(many.value.plan !== undefined ? { plan: many.value.plan } : {}),
        keyPath: key !== undefined && key.value.kind === "path" ? key.value.path : null,
        virtualize,
        ...(cf !== undefined && cf.value.kind === "code" ? { classFor: body(cf.value, c.tag, "classFor") } : {}),
    };
}
/** A replicated element as one row: without the list's policy. (Its path stays: a `datapath` written
 *  where the class is used, it replaces the class's own: lowerAttr.) */
function withoutRowAttrs(c) {
    return { ...c, attrs: c.attrs.filter((a) => !ROW_POLICY.has(a.name)) };
}
//# sourceMappingURL=lower.js.map