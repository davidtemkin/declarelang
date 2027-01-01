// check — the typecheck pass over a parsed tree. It validates every class
// tag and every literal attribute against the class schemas and reports
// EVERY problem, in source order, each with its exact position — never just
// the first. Messages name the class, the attribute, the expected type,
// and what was found.
//
// It is deliberately separable from instantiation: this module imports only
// the parse tree, the schemas, the value vocabulary, and the (runtime-free)
// expression compiler — no runtime classes — so the compiler front-end
// (APPROACH §5) runs it standalone. Bare-name scope resolution (R6) is NOT
// here: it needs real identifier analysis (the typescript package), which
// must stay out of the zero-dependency runtime graph — compile.ts owns it.
//
// A `{ }` value (R4) checks as: attribute must exist, body must be valid
// expression syntax (compileExpr, whose messages this shares with the
// binding path). Its *type* is deliberately not checked here — that is the
// tsc half of the compiler plan; the runtime path trusts the body (HANDOFF
// §R4 records the gap and the plan that closes it). Method members (R5)
// check the same way — name rules against the schema (attributes and
// methods share the member namespace; a handler must answer a declared
// event), statement-body syntax via compileBody.
//
// R6 adds the program level: user classes register as schemas (the checker's
// half of the twin tables — programSchemas), a class body checks as an
// instance of the class it declares, inline attribute declarations grow an
// element an anonymous schema, and named children join the one member
// namespace.
import { DeclareError, jsonBodyError, givenWidthMessage, insetOrRadiusMessage, noBaselineMessage, stackBaselineMessage, placedAttributeMessage, diag } from "./errors.js";
import { SCHEMAS, ABSTRACT_SCHEMAS, ABSTRACT_CONCRETE, attrType, isReadOnly, descendsFrom, eventOfHandler, eventsOf, handlerName, EVENT_PAYLOAD, BUILTIN_PROVIDED } from "./schema.js";
import { Diag, nearestName } from "./diagnostics.js";
import { RUNTIME_METHODS, runtimeFieldsOf, runtimeMethodsOf } from "./runtime-methods.js";
import { cssAttributeHint, hintedForeignName, htmlHandlerHint, renamedClassMember } from "./teach.js";
import { autoIncludableNames } from "./include.js";
import { libraryFileOf } from "./library-files.js";
import { coerce, describeLiteral, noteLiteral, DECLARED_TYPE_NAMES } from "./value.js";
import { resolveShapes, shapeNames } from "./shape-resolve.js";
// The program-under-check's declared schema names — set at check() entry
// (checkElement recurses too deep to thread one more parameter through).
let CHECK_SHAPES = new Set();
/** The program's class declarations by name — what the placed-attribute check
 *  reads to learn what an author-written layout places (checkPlacedAttributes). */
let CHECK_CLASSES = new Map();
/** Class name → every member its body declares (decls, methods, named children),
 *  base chain included. A use site that names a child the same thing is
 *  redeclaring a member of the class it is instantiating — refused below,
 *  where the source shows it, rather than at boot. */
let CLASS_MEMBERS = new Map();
/** Class name → every attribute its class chain SETS (`class Reveal extends
 *  Spring [ attribute = opacity ]`). A use site inherits those sets, so a
 *  requirement one family has — an animator's `attribute`, a Dataset's data —
 *  is met by the class as well as by the site. */
let CLASS_SETS = new Map();
/** Does the class chain of `tag` (if it is a program class) set `attr`? */
function classSets(tag, attr) {
    return CLASS_SETS.get(tag)?.has(attr) === true;
}
import { validateExpr, validateBody } from "./expr.js";
import { isSelective, staticSegs } from "./path-plan.js";
import { fontObjectHint } from "./font-value.js";
import { NOUNS, structuralReason, programSchemas, checkDecl, withDecls, manyPathOf, provisionValue } from "./program-schema.js";
/** Typecheck a parsed tree — a whole Program (classes + root) or a bare
 *  Element fragment. Returns every error found, in source order — an empty
 *  array means the tree is well-typed and safe to instantiate. */
/** Candidates for the unknown-class near-miss: everything that RESOLVED,
 *  plus everything the auto-include manifest could have supplied. Without the
 *  second half a misspelled library tag has no candidate at all — it was never
 *  pulled, precisely because it was misspelled. Deduped; nearestName rejects
 *  ties, so a larger pool cannot lower confidence. */
function tagCandidates(schemas) {
    return [...new Set([...Object.keys(schemas), ...autoIncludableNames()])];
}
export function check(input) {
    const program = "root" in input ? input : { classes: [], includes: [], includeSpans: [], uses: [], scripts: [], root: input };
    // Schema resolution first (typed data): named `schema =` forms rewrite to
    // resolved shape literals, refs resolve, and collisions/unknown names
    // report here. CHECK_SHAPES then answers type-position lookups below.
    const shapeResolution = resolveShapes(program, (n) => Object.hasOwn(SCHEMAS, n));
    CHECK_SHAPES = shapeNames(program);
    CHECK_CLASSES = new Map(program.classes.map((c) => [c.name, c]));
    AUTHOR_CALLS = authorCalls(program);
    // A BUILT-IN CLASS NAME, taken by a program class: programSchemas refuses
    // the declaration, and its uses then resolve to the built-in — so they are
    // left unchecked (REFUSED_TAGS) rather than reported as if the author meant
    // the built-in. (A LIBRARY name is refused by the include pass, which knows
    // the manifest.)
    // The same for a class that takes one of Declare's own type names (LayoutAxis…):
    // refused at the declaration (DECLARE4015), its uses not reported again.
    REFUSED_TAGS = new Set(program.classes.filter((c) => Object.hasOwn(SCHEMAS, c.name) || (/^[A-Z]/.test(c.name) && DECLARED_TYPE_NAMES.includes(c.name))).map((c) => c.name));
    const placementErrors = [...checkPlacements(program), ...checkAnimationNames(program), ...checkControlledInput(program), ...checkTagStyleNames(program)];
    const { infos, schemas, errors } = programSchemas(program.classes, CHECK_SHAPES);
    errors.push(...placementErrors);
    // A class body declaring one of the runtime's own members (the instantiate
    // backstop refuses it at boot). Here, not in checkDecl: the tables are
    // checker-only, and checkDecl ships with every runtime.
    for (const c of program.classes) {
        const cs = Object.hasOwn(schemas, c.name) ? schemas[c.name] : null;
        if (cs !== null)
            for (const d of c.body.decls) {
                const e = runtimeMemberDecl(cs, d);
                if (e !== null)
                    errors.push(e);
            }
    }
    {
        const byName = new Map(program.classes.map((c) => [c.name, c]));
        // (does `child` fill a class-typed attribute `cls` declares or inherits?)
        const fillsClassSlot = (cls, child) => {
            const sc = Object.hasOwn(schemas, cls) ? schemas[cls] : null;
            return sc !== null && attrType(sc, child)?.kind === "class";
        };
        const members = new Map();
        const membersOf = (name, seen = new Set()) => {
            const hit = members.get(name);
            if (hit !== undefined)
                return hit;
            const out = new Set();
            members.set(name, out);
            const decl = byName.get(name);
            if (decl === undefined || seen.has(name))
                return out;
            seen.add(name);
            for (const n of membersOf(decl.base, seen))
                out.add(n);
            for (const d of decl.body.decls)
                out.add(d.name);
            for (const m of decl.body.methods)
                out.add(m.name);
            for (const c of decl.body.children)
                if (c.name !== null)
                    out.add(c.name);
            return out;
        };
        for (const c of program.classes)
            membersOf(c.name);
        CLASS_MEMBERS = members;
        // A subclass cannot re-declare a child it inherits: the base builds that child
        // first, and a second one of the same name has nowhere to go (instantiate.ts
        // refuses it when the program boots). Said here, where the fix can be named.
        const childOwner = (name, child, seen = new Set()) => {
            const decl = byName.get(name);
            if (decl === undefined || seen.has(name))
                return null;
            seen.add(name);
            if (decl.body.children.some((c) => c.name === child))
                return name;
            return childOwner(decl.base, child, seen);
        };
        for (const c of program.classes) {
            for (const child of c.body.children) {
                // an instance written in place for a class-typed attribute (`layout:`, `theme:`) is that
                // attribute's value, which a subclass replaces
                if (child.name === null || fillsClassSlot(c.name, child.name))
                    continue;
                const owner = childOwner(c.base, child.name);
                if (owner === null)
                    continue;
                // every name the chain takes, so one message ends the guessing
                const taken = [];
                for (let n = c.base, hops = 0; n !== undefined && hops < 32; n = byName.get(n)?.base, hops++) {
                    for (const k of byName.get(n)?.body.children ?? []) {
                        if (k.name !== null && !fillsClassSlot(n, k.name) && !k.name.startsWith("_") && !taken.includes(k.name))
                            taken.push(k.name);
                    }
                }
                const placed = byName.get(owner).body.attrs.find((a) => a.name === "defaultPlacement")?.value;
                const into = placed !== undefined && placed.kind === "ident" ? placed.name : null;
                errors.push(new DeclareError(`'${child.name}' is a child ${c.name} inherits from ${owner} — a subclass cannot declare it again; give yours another name (${c.name} inherits ${taken.join(", ")}). `
                    + (into !== null
                        ? `What ${c.name} declares already goes into ${owner}'s ${into}`
                        : `If ${owner} is yours and the views belong INSIDE its ${child.name}, write 'defaultPlacement = ${child.name}' in ${owner}'s body; to vary it, make what varies an attribute of ${owner} that the child reads, or a method the subclass overrides`), child.pos));
            }
        }
        // …nor take the name of a method its base declares: the child would be
        // the member of that name, and the instance cannot hold both (instantiate.ts
        // refuses it only when the class is first built — a sheet's form, opened
        // after boot, passes every check before it). A use site gets the same rule
        // in checkElement.
        const methodOwner = (name, method, seen = new Set()) => {
            const decl = byName.get(name);
            if (decl === undefined || seen.has(name))
                return null;
            seen.add(name);
            if (decl.body.methods.some((m) => m.name === method))
                return name;
            return methodOwner(decl.base, method, seen);
        };
        for (const c of program.classes) {
            for (const child of c.body.children) {
                if (child.name === null || fillsClassSlot(c.name, child.name))
                    continue;
                const owner = methodOwner(c.base, child.name);
                if (owner === null)
                    continue;
                errors.push(new DeclareError(`'${child.name}' is a method of ${owner}, which ${c.name} extends — a child cannot take its name; choose another (or, to change what ${child.name}() does, override the method)`, child.pos));
            }
        }
        const sets = new Map();
        const setsOf = (name, seen = new Set()) => {
            const hit = sets.get(name);
            if (hit !== undefined)
                return hit;
            const out = new Set();
            sets.set(name, out);
            const decl = byName.get(name);
            if (decl === undefined || seen.has(name))
                return out;
            seen.add(name);
            for (const n of setsOf(decl.base, seen))
                out.add(n);
            for (const a of decl.body.attrs)
                out.add(a.name);
            return out;
        };
        for (const c of program.classes)
            setsOf(c.name);
        CLASS_SETS = sets;
    }
    errors.push(...shapeResolution.errors);
    // A class body checks as an instance of its own (just-registered) class:
    // sets against declared + inherited attributes, handlers against inherited
    // events, children recursively — no class-specific checking machinery.
    // Its decls were consumed by registration, so only their namespace
    // membership is re-checked here (declsOwned).
    for (const info of infos) {
        checkBodyRootReplication(info.decl.body, errors, `class ${info.decl.name}'s own body`);
        checkElement(info.decl.body, errors, schemas, true, null, true);
    }
    checkBodyRootReplication(program.root, errors, "the program root");
    checkElement(program.root, errors, schemas, false);
    // Signature TYPE NAMES (`f(w: Window) -> number`). Checked program-wide,
    // here, because a written type may name any class in the program — the
    // per-method checkMethod sees only its own schema. Unresolvable names must
    // error rather than fall back to `any`: a silent `any` is exactly the
    // under-report that blinds both typecheck and dep-extraction.
    for (const info of infos)
        checkSignatureTypes(info.decl.body, errors, schemas);
    checkSignatureTypes(program.root, errors, schemas);
    // The `use` keep-list (composition.md §1c): every name must resolve to a known
    // class — a built-in, or a class the program declares or auto-includes —
    // else it is a typo that would silently keep nothing. `schemas` is the merged
    // name→schema table (built-ins + user/auto-included classes). `Layout` is in
    // the table (a class may extend it), but as a use-entry it names no
    // buildable class — reject it with the pointed reason, as for the abstract
    // bases (ABSTRACT_SCHEMAS: Island, Media, Stream, RichText).
    for (const name of program.uses) {
        if (name === "Layout") {
            errors.push(new DeclareError(`use [ Layout ]: 'Layout' is the abstract base — it names no arrangement to keep. Name a concrete strategy (SimpleLayout, WrappingLayout, ResponsiveLayout, …)`, program.root.pos));
        }
        else if (ABSTRACT_SCHEMAS.has(name)) {
            errors.push(new DeclareError(`use [ ${name} ]: '${name}' is an abstract base — it names nothing to keep. Name its concrete members (${ABSTRACT_CONCRETE[name] ?? "a built-in that descends from it"})`, program.root.pos));
        }
        else if (!Object.hasOwn(schemas, name)) {
            errors.push(new DeclareError(`use [ ${name} ]: unknown class '${name}' — a use entry names a built-in or a declared/included class`, program.root.pos));
        }
    }
    // (An 0xRRGGBBAA 8-hex literal is the `0x` twin of #RRGGBBAA — an alpha
    // color: compile.ts lowers it to colorWithAlpha(…) and the typecheck grounds
    // it as Color, so a color in a numeric slot fails there (or in coerce for a
    // literal attr). No source-scan lint needed.)
    // Members of different kinds interleave freely in source but are checked
    // per kind (attrs, then methods, then the child recursion); a stable sort
    // on position restores the promised source order. Every check error is
    // positioned, so the fallback never actually fires.
    errors.sort((a, b) => (a.pos?.offset ?? 0) - (b.pos?.offset ?? 0));
    return errors;
}
// ── Styling declarations: themes + style bundles ────────────────────────────
/** Validate a program's `theme`/`style`/`font` declarations and produce the
 *  StyleEnv the element walk resolves against. One message source with
 *  instantiate: both consume the same helpers (checkAttr, coerceToken via
 *  checkThemeRecord), so a direct instantiate of an unchecked tree dies with
 *  the same wording. */
/** Every method signature's written type names, recursively. A name resolves
 *  if it is in the declarable value vocabulary (`number`, `string`, `View`, an
 *  enum) or names a class in this program. */
function checkSignatureTypes(el, errors, schemas) {
    // A signature's types are TypeScript's: whether the names in them exist is
    // TypeScript's to say, at the parameter (typecheck.ts, the declared-type
    // probes) — a built-in, a class, a schema, a type a script block declares.
    const schema = schemas[el.tag];
    for (const m of el.methods) {
        // A HANDLER's payload is not the author's to choose. `onMouseUp` receives a
        // PointerUpEvent; writing anything else is the override mismatch TypeScript
        // reports as TS2416 — but tsc sees it on a SYNTHESIZED class line with no
        // author position, so it is caught here instead, where the position and the
        // language's own vocabulary are both in hand.
        const ev = schema === undefined ? null : eventOfHandler(m.name);
        if (ev !== null && eventsOf(schema).includes(ev)) {
            const payload = EVENT_PAYLOAD[ev];
            const first = m.params[0];
            if (payload === undefined && first?.type !== undefined) {
                errors.push(new DeclareError(`'${m.name}' receives nothing — the '${ev}' event carries no payload, so write '${m.name}()'`, first.typePos ?? m.pos));
            }
            else if (payload !== undefined && first?.type !== undefined && first.type !== payload) {
                errors.push(new DeclareError(`'${m.name}' receives a ${payload} — write '${m.name}(${first.name}: ${payload})', not '${first.type}'`, first.typePos ?? m.pos));
            }
        }
        // A view's `draw` receives the drawing context, as a handler receives its
        // payload: any other type is the same mismatch, caught here with a position.
        // Canvas code arrives writing `ctx: CanvasRenderingContext2D`.
        if (m.name === "draw" && schema !== undefined && descendsFrom(schema, "View")) {
            const first = m.params[0];
            if (first !== undefined && first.type !== undefined && first.type !== "DrawContext") {
                errors.push(new DeclareError(`'draw' receives a DrawContext — write 'draw(${first.name}: DrawContext)', not '${first.type}'`, first.typePos ?? m.pos));
                continue;
            }
            if (first !== undefined && first.type === undefined) {
                errors.push(new DeclareError(`'${first.name}' needs its type — write 'draw(${first.name}: DrawContext)'`, m.pos));
                continue;
            }
        }
        for (const prm of m.params) {
            // A parameter with NO written type is an error (ruled 2026-07-28: the
            // language leans into typing and static analysis — an untyped parameter
            // silently disables both, exactly the under-report an agent audit
            // flagged). The message names the payload when the runtime knows it.
            if (prm.type === undefined) {
                const payload = ev !== null && schema !== undefined && eventsOf(schema).includes(ev) ? EVENT_PAYLOAD[ev] : undefined;
                errors.push(new DeclareError(payload !== undefined
                    ? `'${prm.name}' needs its payload type — write '${m.name}(${prm.name}: ${payload})'`
                    : `parameter '${prm.name}' has no type — a signature is typed name-first: '${m.name}(${prm.name}: number)' (a primitive, a class, a function type, or 'object' for a genuinely shapeless value)`, m.pos));
                continue;
            }
        }
    }
    for (const c of el.children)
        checkSignatureTypes(c, errors, schemas);
}
// ── The element walk ────────────────────────────────────────────────────────
/** A body root cannot be a replication template: the program root is one
 *  view, and a class body replicating ITSELF would make every instantiation
 *  many (put the `:path[]` on the use site instead). */
function checkBodyRootReplication(el, errors, where) {
    const many = el.attrs.find((a) => a.name === "datapath" && a.value.kind === "path" && a.value.many);
    if (many !== undefined) {
        errors.push(new DeclareError(`${where} cannot replicate — ':${many.value.path}[]' makes many instances; put it on a child element (or a use site)`, many.value.pos));
    }
}
function checkElement(el, errors, schemas, declsOwned, 
/** The enclosing element's schema — the animator's TARGET context. Threaded
 *  so the one animation check (animation.md §3) can resolve `attribute`
 *  against the parent's numeric slots; null at the root / under an unknown
 *  parent (no target to check against). */
parentSchema = null, 
/** True only for a class-declaration body root: the body IS a class
 *  definition, so the "a layout is not a child" guard — which catches a
 *  layout used as a tree child or the app root — must not fire on a legitimate
 *  `class X extends Layout [ … ]`. */
classRoot = false) {
    if (REFUSED_TAGS.has(el.tag))
        return; // its declaration was refused; checking it as the built-in only cascades
    if (el.entry === true) {
        errors.push(new DeclareError(`'${el.tag}: [ … ]' is a class-keyed entry — no declaration admits one`, el.pos));
        return;
    }
    // Own-key lookup: a tag named `constructor` must not resolve through
    // Object.prototype.
    const schema = Object.hasOwn(schemas, el.tag) ? schemas[el.tag] : null;
    // Elements consumed as class-typed attribute VALUES (a `layout:` member)
    // are checked by checkClassValue, not as tree children.
    const consumed = new Set();
    // A typeface's shape (font.ts): a FontFace lives only in a Font and holds nothing;
    // a Font holds FontFace children only; `family` names a SYSTEM font (one with no
    // faces) — a font with faces is named by its object, never by a string.
    if (schema !== null && descendsFrom(schema, "FontFace")) {
        if (parentSchema === null || !descendsFrom(parentSchema, "Font")) {
            errors.push(new DeclareError(`a FontFace belongs inside a Font — 'brand: Font [ FontFace [ source = "brand.woff2" ] ]'`, el.pos));
        }
        for (const c of el.children)
            errors.push(new DeclareError(`a FontFace has no children — source, weight and italic only`, c.pos));
        // (a face still written with the attribute's former name is told that, by the unknown-attribute
        // report: one message for one mistake)
        if (!el.attrs.some((a) => a.name === "source" || a.name === "src"))
            errors.push(new DeclareError(`a FontFace needs a source — the file (or local("…") face) it is`, el.pos));
    }
    if (schema !== null && descendsFrom(schema, "Font")) {
        let faces = 0;
        for (const c of el.children) {
            const cs = Object.hasOwn(schemas, c.tag) ? schemas[c.tag] : null;
            if (cs !== null && descendsFrom(cs, "FontFace")) {
                faces++;
                continue;
            }
            errors.push(new DeclareError(`a Font holds FontFace children only — not '${c.tag}'`, c.pos));
        }
        const family = el.attrs.find((a) => a.name === "family");
        if (faces > 0 && family !== undefined) {
            errors.push(new DeclareError(`'family' names a system font (a Font with no faces) — a font with faces is named by its object; drop 'family'`, family.pos));
        }
    }
    // Inline declarations (an instance carrying its own members, §5) — on a
    // view and on every non-view family alike (`feed: Feed [ rows: number = 0 ]`
    // is the same one-off subclass `View [ n: number ]` is). On a class body the
    // registration pass already validated and absorbed them into the class's
    // schema (declsOwned), so only namespace membership remains to check below;
    // elsewhere they are validated here, once, and the effective schema carries
    // them for every member check that follows.
    let eff = schema;
    if (schema !== null && !declsOwned && el.decls.length > 0) {
        for (const d of el.decls) {
            const r = checkDecl(schema, d, schema.name, (n) => schemas[n] !== undefined, (n) => CHECK_SHAPES.has(n));
            if (!r.ok)
                errors.push(r.error);
            else {
                const e = runtimeMemberDecl(schema, d);
                if (e !== null)
                    errors.push(e);
            }
        }
        eff = withDecls(schema, el.decls, (n) => schemas[n] !== undefined, (n) => CHECK_SHAPES.has(n));
    }
    if (schema === null || eff === null) {
        // A SCHEMA used as a tag (typed data): the compiler knows exactly what
        // the name is — say so, never "unknown" (the truthful-diagnostics rule).
        if (CHECK_SHAPES.has(el.tag)) {
            errors.push(new DeclareError(`'${el.tag}' is a schema — a data shape, not a class; it cannot be instantiated. Bind its data to a view (datapath = …), or declare a class for behavior`, el.pos));
        }
        else {
            errors.push(Diag.unknownClass(el.tag, el.pos, tagCandidates(schemas), libraryFileOf(el.tag)));
        }
    }
    else if (ABSTRACT_SCHEMAS.has(schema.name) && !classRoot) {
        // An abstract base names a family, not a thing to make (Island, Media, Stream,
        // RichText): write one of its concrete members. (Extending one is refused where the
        // class is registered, program-schema.ts.)
        errors.push(new DeclareError(`'${el.tag}' is an abstract base — it names no class to construct; write one of its concrete members (${ABSTRACT_CONCRETE[el.tag] ?? "a built-in that descends from it"})`, el.pos));
        return;
    }
    else if (descendsFrom(schema, "Layout") && !classRoot) {
        // A layout reached as an element in the tree — anonymous, mis-named, or
        // the root. The doc's ruling (language §5, Appendix A): a layout is an
        // attribute, never a child. (A class-declaration body root is exempt — it
        // is the DEFINITION of a custom layout, not a misplaced use.)
        errors.push(new DeclareError(`'${el.tag}' is a layout — a layout is an attribute, not a child: write 'layout: ${el.tag} [ … ]' on the view it arranges`, el.pos));
        return; // nothing beneath a misplaced layout to salvage
    }
    else if (descendsFrom(schema, "Dataset")) {
        checkDataNode(el, eff, errors, classRoot);
        // A data node holds no views — its structure is its data — but it may hold
        // non-visual members like any node: a derived Dataset over its records, a
        // Time. They check as members of it.
        for (const c of el.children) {
            const cs = Object.hasOwn(schemas, c.tag) ? schemas[c.tag] : null;
            if (cs !== null && (descendsFrom(cs, "View") || descendsFrom(cs, "Layout")))
                errors.push(new DeclareError(`a data node holds no views — its structure is its data; a non-visual member (a derived Dataset over its records, a Time) is welcome`, c.pos));
            else
                checkElement(c, errors, schemas, false, eff);
        }
        return;
    }
    else if (descendsFrom(schema, "Animator")) {
        checkAnimatorNode(el, eff, parentSchema, errors, false, classRoot);
        return; // an animator's whole surface is judged here — no subtree
    }
    else if (descendsFrom(schema, "AnimatorGroup")) {
        checkAnimatorGroupNode(el, eff, schemas, parentSchema, errors, false);
        return; // a group judges its whole subtree (its members are animators)
    }
    else if (descendsFrom(schema, "Stream")) {
        // A stream is a source with attributes (streams.md): the same shape check.
        checkSourceNode(el, eff, errors);
        return; // a stream's whole surface is judged here — no subtree
    }
    else if (isSourceSchema(schema)) {
        checkSourceNode(el, eff, errors);
        return; // a source's whole surface is judged here — no subtree
    }
    else if (descendsFrom(schema, "State")) {
        checkStateNode(el, eff, schemas, parentSchema, errors, classRoot);
        return; // a state judges its whole subtree (overrides + child views)
    }
    else {
        if (el.raw !== undefined) {
            errors.push(new DeclareError(`only a Dataset carries a { } body — a ${el.tag}'s members go in [ ]`, el.raw.pos));
        }
        checkNamespace(el, eff, errors);
        // `identityKey = :field` is replication metadata (language §9): on a child
        // whose datapath matches many, it names each record's STABLE identity so a
        // re-derived collection reconciles by that field (reusing instances)
        // instead of by object identity (rebuilding every fresh object).
        const replicated = manyPathOf(el, schemas) !== null;
        for (const attr of el.attrs) {
            // Both are REPLICATION metadata. They sit in View's schema so they
            // document themselves (the reference is generated from those tables) and
            // so a `{ }` body has a declared type to check against — but they mean
            // nothing on a node that replicates nothing, and schema membership alone
            // would make them silently legal there.
            // identityKey is allowed on a single view too: the value it stands for
            // (replicate.ts KeyedReplicator), a new value making a new view
            if (attr.name === "virtualize" && !replicated) {
                errors.push(new DeclareError(`'${attr.name}' is replication metadata — it belongs on a node whose datapath matches many ('datapath = :rows[]'), beside that path. This node replicates nothing, so there is no collection for it to describe`, attr.pos));
                continue;
            }
            // `trackChanges` (the change event) names this node's reactive values:
            // schema attributes and the element's own declarations. Data is heard
            // through an attribute over the path (`kind: string = { :kind }`) — one
            // door. A COMPUTED list is not visible here; the runtime refuses an
            // unknown name when the node arms (change-event.ts trackNode).
            if (attr.name === "trackChanges" && attr.value.kind === "list") {
                for (const it of attr.value.items) {
                    if (it.kind !== "string") {
                        errors.push(new DeclareError(`${schema.name}.trackChanges: a list of attribute names as strings — 'trackChanges = [ "loaded", "kind" ]'`, it.pos));
                    }
                    else if (attrType(schema, it.value) === null && !el.decls.some((d) => d.name === it.value)) {
                        errors.push(new DeclareError(`${schema.name}.trackChanges: '${it.value}' is not a reactive value of ${schema.name} — it names this node's own attributes and facts (to hear a record's field, declare an attribute over the path: 'kind: string = { :kind }')`, it.pos));
                    }
                }
                // A handler doesn't assign a value it tracks: it would hear its own
                // assignment as the next change. Refused where the code shows it — a
                // written list and a handler beside it; anything less visible (an
                // assignment through a method, a computed list) runs, and a handler
                // that never comes to rest is stopped and named at run time.
                const handler = el.methods.find((m) => m.name === "onChange");
                if (handler !== undefined) {
                    for (const it of attr.value.items) {
                        if (it.kind !== "string")
                            continue;
                        const viaApp = schema.name === "App" && new RegExp(`(?:^|[^.\\w$])app\\.${it.value}\\s*=(?![=>])`).test(handler.body.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ""));
                        if (writesMember(handler, it.value) || viaApp) {
                            errors.push(new DeclareError(`${schema.name}.onChange assigns '${it.value}', which it tracks — a change handler doesn't assign a value it is told about. Correct a value where it is assigned (the method that sets it, or admit on a control), or derive the corrected one ('shown = { … }'); assigning a different value is allowed`, handler.pos));
                        }
                    }
                }
                continue;
            }
            if (attr.name === "identityKey" && replicated) {
                if ((attr.value.kind !== "path" && attr.value.kind !== "code") || (attr.value.kind === "path" && attr.value.many)) {
                    errors.push(new DeclareError(`identityKey on a replicated view names each record's identity: a field ('identityKey = :sku') or an expression of its fields ('identityKey = { :last + "," + :first }') — not ${attr.value.kind === "path" ? "a many-path" : "a literal"}`, attr.value.pos));
                }
                continue;
            }
            if (attr.name === "identityKey" && !replicated) {
                continue;
            }
            // `key` is an ordinary name — a class may declare one. Where none is
            // declared, `key = :field` on a replicated node means
            // `identityKey`: name it, with the field.
            if (attr.name === "key" && replicated && attrType(eff, "key") === null) {
                const field = attr.value.kind === "path" && !attr.value.many ? `:${attr.value.path}` : ":field";
                errors.push(new DeclareError(`${schema.name} has no attribute 'key' — use 'identityKey = ${field}'. It tells one replicated record from another`, attr.pos));
                continue;
            }
            // `virtualize` is replication metadata like `identityKey` (materialization.md;
            // spelled `virtualize` since the 2026-08-02 naming ruling — the
            // MECHANISM stays materialization, the KNOB takes the word its audience
            // arrives with). A BOOLEAN, default false, and a `{ }` constraint is
            // legal: the policy is read inside the replication match, so it engages
            // and disengages reactively. Magic only on a replication template;
            // elsewhere `virtualize` is an ordinary attribute name.
            // `classFor = { … }` picks the class the element is built as (compile.ts
            // lowers and checks the class names the body reads): each record's on a
            // list, one child's from a value. Only a `{ }`: a single fixed class is
            // just the element's own tag.
            if (attr.name === "classFor") {
                if (attr.value.kind !== "code") {
                    errors.push(new DeclareError(replicated
                        ? `classFor = { … } picks each record's class from the record — '{ :kind == "header" ? HeaderRow : ItemRow }'. One class for every record is the element's own: write it as the tag`
                        : `classFor = { … } picks this element's class from a value — '{ parent.bodyClass }'. A class that never changes is the element's own: write it as the tag`, attr.value.pos));
                }
                continue;
            }
            if (attr.name === "virtualize" && replicated) {
                const v = attr.value;
                const okIdent = v.kind === "ident" && (v.name === "true" || v.name === "false");
                if (!okIdent && v.kind !== "code") {
                    errors.push(new DeclareError(`virtualize = true | false | { … } — virtualize this collection (default false: every record is constructed). It is a boolean because there is no threshold to tune: a windowed block is a flat ~0.06 ms/frame at any size, while constructing every record costs N × per-instance construction`, v.pos));
                }
                continue;
            }
            const t = attrType(eff, attr.name);
            // `theme = Cupertino` — a bare name naming a theme, resolved against the
            // program's `theme` declarations (the built-in presets plus any it
            // declares itself). A Theme-typed slot or a bare `theme` provision takes
            // one; the runtime-free coercion cannot see the declarations, so it is
            // routed here. A `{ }` binding or an inline `Theme [ … ]` record needs no
            // name resolution.
            // A bare family slot takes a family string or a list of them
            // (`fontFamily = ["Helvetica Neue", "sans-serif"]`). A font is an OBJECT
            // (`brand: Font [ … ]`) reached in a { } — a bare name here names the fix.
            // Validated when PROVIDED too (`App [ fontFamily = … ]`, where the name is
            // a provided value rather than a slot of the node).
            const fontTyped = t?.kind === "font" || (t === null && (attr.name === "fontFamily" || attr.name === "codeFamily"));
            if (fontTyped && ((attr.value.kind === "ident" && attr.value.name !== "null") || attr.value.kind === "list")) {
                const items = attr.value.kind === "ident" ? [attr.value] : attr.value.items;
                for (const i of items) {
                    if (i.kind === "string")
                        continue;
                    errors.push(new DeclareError(i.kind === "ident" ? diag `'${i.name}' is not a family — ${fontObjectHint(i.name)}` : diag `a fontFamily list holds family strings`, i.pos));
                }
                // one ordered family chain — what the slot, or the provision, holds
                if (items.every((i) => i.kind === "string"))
                    noteLiteral(attr.value, items.map((i) => i.value).join(", "));
                continue;
            }
            // A bare `[ … ]` on an array slot is the ORDINARY literal form: the parser
            // already produces a list node and leaves item kinds to the slot ("Which
            // item kinds a slot admits is the checker's", parser.ts). Routed here like
            // the styling lists above, because AttrValue has no array arm — an array
            // reaches its slot as a whole value, not through coerce(). Without this,
            // `rows: array = [1, 2]` was refused and the message sent the author to
            // `{ [1, 2] }`, which spells a static seed as a standing relationship.
            // A bare `[tl, tr, br, bl]` on a radius slot: four numbers, clockwise from
            // the top-left. Routed around coerce() like every list, and refused here
            // by shape — a two-item list is not a shorthand, it is a mistake.
            const k0 = attrType(eff, attr.name)?.kind;
            if ((k0 === "radius" || k0 === "inset") && attr.value.kind === "list") {
                // four items, one of them computed, is the right shape in the wrong form: say the form
                const computed = attr.value.items.find((it) => it.kind !== "number");
                if (attr.value.items.length === 4 && computed !== undefined) {
                    errors.push(new DeclareError(`${eff.name}.${attr.name}: a bare list holds numbers only. For anything computed, write the whole list as a { } constraint: { [ … ] }`, computed.pos));
                }
                else if (attr.value.items.length !== 4 || computed !== undefined) {
                    errors.push(new DeclareError(insetOrRadiusMessage(eff.name, attr.name), attr.value.pos));
                }
                continue;
            }
            if (attrType(eff, attr.name)?.kind === "array" && attr.value.kind === "list") {
                for (const it of attr.value.items) {
                    // a color item is coerced here, so the compile ships it as its value
                    // (lower-literals.ts) and the build needs no color names to read it
                    const keyword = it.kind === "ident" && (it.name === "null" || it.name === "true" || it.name === "false");
                    const color = (it.kind === "hexColor" || (it.kind === "ident" && !keyword)) && coerce({ kind: "color" }, it).ok;
                    const plain = it.kind === "number" || it.kind === "string" || it.kind === "hexColor" || keyword || color;
                    if (!plain) {
                        errors.push(new DeclareError(`${eff.name}.${attr.name}: a bare list holds plain values — numbers, strings, booleans, null, colors. For anything computed, write the whole list as a { } constraint`, it.pos));
                    }
                }
                continue;
            }
            const r = checkAttr(eff, attr);
            if (!r.ok)
                errors.push(r.error);
        }
        for (const m of el.methods) {
            const r = checkMethodHere(eff, m);
            if (!r.ok)
                errors.push(r.error);
        }
        for (const written of el.children) {
            // a child with `exists` is lowered to a State standing for it: its name
            // is still a member of this element, and obeys the same namespace
            const child = written.existsOf === true && written.children.length === 1 ? written.children[0] : written;
            const many = manyPathOf(child, schemas);
            // (`exists` makes one view or none, and a State's child is one view)
            if (many !== null && written.existsOf === true) {
                errors.push(new DeclareError(`'exists' and a list ('datapath = :${many.value.path}[]') are on one ${child.tag} — 'exists' makes one view or none. To show or hide the whole list, put 'exists' on a view around it; to leave out some of its records, give it only those (a Dataset [ contents = { … } ] that filters them)`, child.attrs.find((a) => a.name === "datapath")?.pos ?? child.pos));
            }
            if (many !== null && child.name !== null) {
                errors.push(new DeclareError(`a replicated child cannot be named — ':${many.value.path}[]' makes one instance per record, and '${child.name}' can only name one; reach the instances through their data`, child.pos));
            }
            if (many !== null) {
                const cs = schemas[child.tag];
                if (cs !== undefined && cs.name !== "View" && !descendsFrom(cs, "View")) {
                    errors.push(new DeclareError(`a ${child.tag} cannot replicate — ':${many.value.path}[]' makes one instance per record, and only a view replicates; a model class stands on ONE record ('datapath = :${many.value.path}[0]', or a { } yielding the place)`, child.pos));
                }
            }
            if (child.name === null)
                continue;
            const declared = attrType(eff, child.name);
            // a class-typed attribute's value that is not a layout (`location: Location
            // [ … ]` on the App) is a member like any other: its class must fit, and it
            // is checked as the element it is, handlers and all
            if (declared !== null && declared.kind === "class" && Object.hasOwn(schemas, declared.of) && !descendsFrom(schemas[declared.of], "Layout")) {
                if (!Object.hasOwn(schemas, child.tag) || !descendsFrom(schemas[child.tag], declared.of)) {
                    errors.push(new DeclareError(`${schema.name}.${child.name} is a ${declared.of} — '${child.name}: ${declared.of} [ … ]'`, child.pos));
                }
                continue;
            }
            if (declared !== null && declared.kind === "class") {
                // The member `layout: SimpleLayout [ … ]` — a class-typed
                // attribute's VALUE in named-member clothing (the doc's layout
                // surface), not a tree child.
                consumed.add(child);
                errors.push(...checkClassValue(schemas, schema.name, child.name, declared.of, child));
                errors.push(...checkBaselineAlignment(schemas, child, el));
                const isLayout = Object.hasOwn(schemas, child.tag) && descendsFrom(schemas[child.tag], "Layout");
                if (isLayout)
                    errors.push(...checkPlacedAttributes(schemas, child, el));
                // a view arranged by a ResponsiveLayout chooses its plan by the width it
                // is given, so it has no content width; `shrinks` sizes it from that
                if (isLayout && descendsFrom(schemas[child.tag], "ResponsiveLayout")) {
                    const sh = el.attrs.find((a) => a.name === "shrinks" && a.value.kind === "ident" && a.value.name === "true");
                    if (sh !== undefined)
                        errors.push(new DeclareError(givenWidthMessage(el.tag, child.tag, "shrinks sizes it from its content"), sh.pos));
                }
                continue;
            }
            // A named child is a member of THIS element (language §4: "reachable
            // as `bg` / `this.bg`") — so its name obeys the member namespace.
            const structural = structuralReason(child.name);
            if (NOUNS.includes(child.name)) {
                errors.push(new DeclareError(`'${child.name}' is a reserved word (language §3: this, parent, classroot, app) — a child cannot take its name; rename the child (e.g. '${child.name === "this" ? "self" : child.name}${child.tag.replace(/^.*\./, "")}')`, child.pos));
            }
            else if (structural !== null) {
                errors.push(new DeclareError(`'${child.name}' is ${structural} — a child cannot take its name; choose another`, child.pos));
            }
            else if (declared !== null) {
                errors.push(new DeclareError(`${schema.name}.${child.name} is an attribute — a child may not take an attribute's name; rename the child (e.g. '${child.name}${child.tag.replace(/^.*\./, "")}')`, child.pos));
            }
            else if (!declsOwned && CLASS_MEMBERS.get(el.tag)?.has(child.name) === true) {
                // The use site is configuring the class's own child by redeclaring
                // it. Naming a different child is how to silence this and never what
                // was wanted: it puts a SECOND child beside the styled one. The answer
                // is the attribute door, so the message names it.
                errors.push(new DeclareError(`'${child.name}' is already a member of ${el.tag} — a use site configures a class through its attributes, not by redeclaring its children. Give ${el.tag} an attribute and read it in the child ('text: string = ""' on the class, 'text = { classroot.text }' on '${child.name}')`, child.pos));
            }
            else if (objectMember(schema, child.name)) {
                errors.push(new DeclareError(`'${child.name}' is a member of every object — a child cannot take its name; choose another`, child.pos));
            }
            else if (runtimeMethodsOf(schema).has(child.name) || runtimeFieldsOf(schema).has(child.name)) {
                // The runtime's own member (a method, or a field like `surface`): the
                // instantiate backstop refuses it at boot; this is the same rule, here.
                errors.push(new DeclareError(`'${child.name}' is a member of the running ${builtinOf(schema)} (the runtime's own) — a child cannot take its name; choose another`, child.pos));
            }
        }
    }
    // An unknown parent doesn't silence its subtree — child tags stand on
    // their own, so one typo can't mask every error beneath it. The children's
    // target context for the animation check is the parent's EFFECTIVE schema —
    // base + its inline attribute declarations — so a Spring/animator can target
    // a user-declared numeric attribute, not only a built-in slot. (A class body
    // already absorbed its decls into `schema`; an unknown parent stays null.)
    const childCtx = schema !== null && !declsOwned ? withDecls(schema, el.decls, (n) => schemas[n] !== undefined, (n) => CHECK_SHAPES.has(n)) : schema;
    for (const child of el.children) {
        if (!consumed.has(child))
            checkElement(child, errors, schemas, false, childCtx);
    }
    // A Spring child driving a slot this element binds, or one another Spring
    // already drives: two owners for one slot.
    const sprung = new Set();
    for (const child of el.children) {
        const cs = Object.hasOwn(schemas, child.tag) ? schemas[child.tag] : null;
        if (cs === null || !descendsFrom(cs, "Spring"))
            continue;
        const target = child.attrs.find((a) => a.name === "attribute");
        if (target === undefined || target.value.kind !== "ident")
            continue;
        const slot = target.value.name;
        const bound = el.attrs.find((a) => a.name === slot && (a.value.kind === "code" || a.value.kind === "path" || a.value.kind === "percent"));
        if (bound !== undefined)
            errors.push(Diag.springsBoundSlot(el.name ?? el.tag, slot, child.tag, target.value.pos));
        else if (sprung.has(slot))
            errors.push(Diag.springsSameSlot(el.name ?? el.tag, slot, child.tag, target.value.pos));
        sprung.add(slot);
    }
}
/** A declaration taking one of the runtime's own members' names (a field like
 *  `surface`, or a method) — the runtime-free twin of instantiate's refusal,
 *  from the pinned tables (runtime-methods.ts). */
function runtimeMemberDecl(schema, d) {
    if (objectMember(schema, d.name))
        return new DeclareError(`'${d.name}' is a member of every object — a declared attribute cannot take its name; choose another`, d.pos);
    if (!runtimeMethodsOf(schema).has(d.name) && !runtimeFieldsOf(schema).has(d.name))
        return null;
    return new DeclareError(`'${d.name}' is a member of the running ${builtinOf(schema)} (the runtime's own) — a declared attribute cannot take its name; choose another`, d.pos);
}
/** A name every JavaScript object already answers (`valueOf`, `toString`,
 *  `constructor`, …) that the running class does not implement itself. A node
 *  is an object, so a member wearing the name would replace what the engine
 *  calls on its own; instantiate refuses it at boot, and this is that rule
 *  without a runtime. */
function objectMember(schema, name) {
    return Object.hasOwn(Object.prototype, name) && !runtimeMethodsOf(schema).has(name) && !runtimeFieldsOf(schema).has(name);
}
/** The built-in a schema's runtime members come from — itself, or the nearest
 *  built-in up a program class's chain. */
function builtinOf(schema) {
    for (let s = schema; s !== null; s = s.base)
        if (Object.hasOwn(SCHEMAS, s.name))
            return s.name;
    return schema.name;
}
/** Validate a data node (R8: Dataset / DataSource — descendsFrom "Dataset").
 *  A data node is a NAMED member (bindings reach its lifecycle by name); its
 *  members are a class's — attributes, declarations, methods and handlers
 *  (`onLoad`), checked like any node's — but it has no children: its
 *  structure is its data. A Dataset carries its JSON in the raw `{ }` body
 *  (validated here, positioned), and a DataSource's data arrives from `url`
 *  instead. `:path` attributes are refused: a data node is where data LIVES,
 *  not a reader of some other cursor. A class body (`classRoot`) is the
 *  definition, not a member: it needs no name, and its data may come from
 *  the use site. */
function checkDataNode(el, schema, errors, classRoot) {
    if (el.name === null && !classRoot) {
        errors.push(new DeclareError(`a ${el.tag} needs a name — write 'events: ${el.tag} …' so bindings can reach it`, el.pos));
    }
    if (!descendsFrom(schema, "DataSource")) {
        // A Dataset's value comes from EITHER a literal `{ }` JSON body OR a
        // derived `contents = { … }` constraint — one, not both, not neither
        // (a class body may leave it to the use site; its own `contents` counts
        // at every use site).
        const derived = el.attrs.some((a) => a.name === "contents") || classSets(el.tag, "contents");
        if (el.raw === undefined && !derived && !classRoot) {
            errors.push(new DeclareError(`a Dataset needs data — a literal JSON body ('${el.name ?? "events"}: ${el.tag} { … }'; one the program fills itself starts from its shape's empty form, such as '{ "rows": [] }') or a derived 'contents = { … }'`, el.pos));
        }
        else if (el.raw !== undefined && derived) {
            errors.push(new DeclareError(`${el.name ?? el.tag}: a Dataset is EITHER a literal '{ … }' body OR a derived 'contents = { … }', not both`, el.raw.pos));
        }
        else if (el.raw !== undefined) {
            try {
                JSON.parse(el.raw.src);
            }
            catch (e) {
                errors.push(jsonBodyError(el.name ?? el.tag, el.raw, e));
            }
        }
        // (what a derived dataset holds is worked out again, so there is nothing of its own to keep)
        const kept = derived ? el.children.find((c) => c.name === "storage") : undefined;
        if (kept !== undefined) {
            errors.push(new DeclareError(`${el.name ?? el.tag}: a Dataset with 'contents = { … }' is worked out afresh from other data, so there is nothing of its own to keep — put the storage on the dataset it reads`, kept.pos));
        }
    }
    else if (el.raw !== undefined) {
        errors.push(new DeclareError(`a ${el.tag}'s data arrives from its url — only a Dataset embeds a { } body`, el.raw.pos));
    }
    // Methods and handlers check like any node's: a handler answers a declared
    // event (a DataSource fires `load`, so `onLoad() { … }` is its arrival
    // hook); the built-in lifecycle (fetch, clear, set, …) is guarded at
    // instantiate, the runtime-member fact.
    for (const m of el.methods) {
        const r = checkMethodHere(schema, m);
        if (!r.ok)
            errors.push(r.error);
    }
    for (const a of el.attrs) {
        if (a.name === "contents" && a.value.kind !== "code") {
            // A derived value is a constraint over other state, not a literal or a
            // cursor into itself: `contents = { app.buildGrid() }`.
            errors.push(new DeclareError(`${el.tag}.contents is a derived value — write 'contents = { … }' (a constraint over your reactive state)`, a.value.pos));
            continue;
        }
        if (a.value.kind === "path") {
            errors.push(new DeclareError(diag `${el.tag}.${a.name} = :${a.value.path}: a data node is where data lives — a :path reads a view's cursor`, a.value.pos));
            continue;
        }
        const r = checkAttr(schema, a);
        if (!r.ok)
            errors.push(r.error);
    }
}
/** Validate an animator node (animation.md §1–§3: descendsFrom "Animator").
 *  Like a data node it is a member that takes attributes only — no new
 *  declarations, no children, no { } body — BUT it carries the on* handlers
 *  (checkMethod against its declared events) and the built-in start()/stop()
 *  (guarded at instantiate, the runtime-member fact). The one animation
 *  compile check lives here, where the PARENT (the animator's target) is in
 *  context. */
/** Is this one of the SOURCE classes (sources.ts) — a non-visual member
 *  whose handlers are called from outside the tree — or a program class
 *  descending from one (`class Hot extends Keys`)? Three chains rather than
 *  one base: what unites them is the shape checked below, not an inheritance
 *  relationship. */
function isSourceSchema(schema) {
    return descendsFrom(schema, "KeyListener") || descendsFrom(schema, "Focus") || descendsFrom(schema, "Tooltips");
}
/** A source node (`KeyListener [ onKeyUp(e) { … } ]`, `EventStream [ onMessage(m) { … } ]`):
 *  its own attributes and its handlers, nothing else. Deliberately NOT the
 *  animator path — a source drives no slot, so it has no `attribute`/`to` to
 *  validate. */
function checkSourceNode(el, schema, errors) {
    if (el.raw !== undefined) {
        errors.push(new DeclareError(`only a Dataset carries a { } body — a ${el.tag}'s members go in [ ]`, el.raw.pos));
    }
    for (const c of el.children) {
        errors.push(new DeclareError(`a ${el.tag} takes no children — it delivers events to its handlers, it is not a container`, c.pos));
    }
    for (const a of el.attrs) {
        // A bare `[ … ]` on an array slot (`listenTo = ["delta", "done"]`) — the
        // same literal form the generic walk admits; checkAttr's coercion has no
        // list arm, so it is routed around here exactly as there.
        if (attrType(schema, a.name)?.kind === "array" && a.value.kind === "list") {
            for (const it of a.value.items) {
                const plain = it.kind === "number" || it.kind === "string" || it.kind === "hexColor" ||
                    (it.kind === "ident" && (it.name === "null" || it.name === "true" || it.name === "false"));
                if (!plain) {
                    errors.push(new DeclareError(`${schema.name}.${a.name}: a bare list holds plain values — numbers, strings, booleans, null. For anything computed, write the whole list as a { } constraint`, it.pos));
                }
                // `listenTo` names SSE event types, and three names are the transport's
                // own, not channels: "message" is every unnamed event and is always
                // delivered (listing it double-delivered), and "open"/"error" are
                // lifecycle Events with no data — subscribing to one delivered the
                // literal string "undefined" as a message. The list is usually a bare
                // literal, so this is refusable at compile time; a data-borne list is
                // guarded at the transport (stream-seam.ts).
                if (a.name === "listenTo" && it.kind === "string" &&
                    (it.value === "message" || it.value === "open" || it.value === "error")) {
                    errors.push(new DeclareError(`${schema.name}.listenTo: "${it.value}" is the transport's own channel, not an SSE event name — unnamed messages always arrive (drop the entry), the connection's lifecycle is the read-only 'status'/'open'/'error' surface, and failures arrive at onError`, it.pos));
                }
            }
            continue;
        }
        const r = checkAttr(schema, a);
        if (!r.ok)
            errors.push(r.error);
    }
    for (const m of el.methods) {
        const r = checkMethodHere(schema, m);
        if (!r.ok)
            errors.push(r.error);
    }
}
/** `from` checked as an Animator's, for a spring in a group (see checkAnimatorNode). */
const ANIMATOR_FOR_FROM = { name: "Spring", base: null, attrs: { from: { kind: "number" } } };
function checkAnimatorNode(el, schema, parentSchema, errors, 
/** An enclosing AnimatorGroup already provides `attribute` (the LZX
 *  default-cascade) — so a member that omits its own `attribute` is legal. */
attributeCascaded = false, 
/** A class body (`class Reveal extends Spring [ … ]`): the definition, not a
 *  use — it may leave `attribute` to its use sites, and has no target to
 *  check the slot against. */
classRoot = false, 
/** A member of an AnimatorGroup: a Spring there may say where it starts (`from`). */
inGroup = false) {
    if (el.raw !== undefined) {
        errors.push(new DeclareError(`only a Dataset carries a { } body — an ${el.tag}'s members go in [ ]`, el.raw.pos));
    }
    for (const c of el.children) {
        errors.push(new DeclareError(`an animator drives an attribute — it has no children`, c.pos));
    }
    // Handlers (onStart/onStop/onRepeat) and any plain method install like a
    // View's; checkMethod verifies a handler answers a declared event.
    for (const m of el.methods) {
        const r = checkMethodHere(schema, m);
        if (!r.ok)
            errors.push(r.error);
    }
    let hasAttribute = false;
    // an animator that names its `target` moves a node the checker can't see from
    // here: its slot is checked when it runs
    if (el.attrs.some((a) => a.name === "target"))
        parentSchema = null;
    // The physical constants a Spring was once described by: refused once, naming
    // the same motion in the words it is described by now.
    const physics = el.attrs.filter((a) => a.name === "stiffness" || a.name === "damping" || a.name === "mass");
    if (physics.length > 0 && withheldReason(schema, "stiffness") !== null) {
        const lit = (n, d) => {
            const a = physics.find((p) => p.name === n);
            if (a === undefined)
                return d;
            return a.value.kind === "number" ? a.value.value : null;
        };
        const k = lit("stiffness", 170), c = lit("damping", 22), m = lit("mass", 1);
        const same = k !== null && c !== null && m !== null ? springEquivalent(k, c, m) : "";
        errors.push(new DeclareError(`${schema.name} is described by 'duration' (ms, the main swing) and 'bounce' (−1 to 1, 0 no overshoot), not ${physics.map((p) => `'${p.name}'`).join(", ")}` +
            (same !== "" ? `: the same motion is '${same}'` : ": duration = 2π·√(mass/stiffness) seconds; bounce = 1 − damping / (2·√(stiffness·mass))"), physics[0].pos));
    }
    for (const a of el.attrs) {
        if (physics.includes(a))
            continue;
        if (a.name === "attribute") {
            hasAttribute = true;
            // A bare token, not a value — the whole point is that a typo dies at
            // compile time (animation.md §1). `{ }` and `:path` are refused here.
            if (a.value.kind === "ident" && a.value.name !== "null") {
                // a Keep holds an attribute of any type; the others move numbers
                if (descendsFrom(schema, "Keep")) {
                    if (parentSchema !== null && attrType(parentSchema, a.value.name) === null) {
                        errors.push(new DeclareError(`${schema.name}.attribute = ${a.value.name}: ${parentSchema.name} has no attribute '${a.value.name}' to keep`, a.value.pos));
                    }
                }
                else
                    checkTargetSlot(schema, a.value.name, parentSchema, a.value.pos, errors);
                noteLiteral(a.value, a.value.name); // the slot's name is its value (lower-literals.ts)
                // A SLOT, not a fact: an animator writes its target every tick, and a
                // read-only attribute — the scroll offsets above all — is the platform's
                // report, not a slot Declare controls. The glide belongs to the verb.
                if (parentSchema != null && isReadOnly(parentSchema, a.value.name)) {
                    const scroll = a.value.name === "scrollX" || a.value.name === "scrollY";
                    errors.push(new DeclareError(scroll
                        ? `an animator drives an attribute — ${parentSchema.name}.${a.value.name} is a platform fact, which nothing drives. Glide the scroller with ${a.value.name === "scrollX" ? "scrollToX(x" : "scrollTo(y"}, { duration, easing }) instead`
                        : `an animator drives an attribute — ${parentSchema.name}.${a.value.name} is read-only (computed), so it cannot be driven`, a.value.pos));
                }
            }
            else {
                errors.push(new DeclareError(`${schema.name}.attribute names the attribute to drive as a bare token (like 'height' or 'x') — not ${describeLiteral(a.value)}`, a.value.pos));
            }
            continue;
        }
        if (a.value.kind === "path") {
            errors.push(new DeclareError(diag `${schema.name}.${a.name} = :${a.value.path}: an animator attribute is a value or a { }, not a data read`, a.value.pos));
            continue;
        }
        // a spring in a group starts where `from` says when its group starts it: a
        // number, as an Animator's (withheld only from a spring on its own)
        if (inGroup && a.name === "from" && descendsFrom(schema, "Spring")) {
            const r = checkAttr(ANIMATOR_FOR_FROM, a);
            if (!r.ok)
                errors.push(r.error);
            continue;
        }
        const r = checkAttr(schema, a);
        if (!r.ok)
            errors.push(r.error);
    }
    if (!hasAttribute && !attributeCascaded && !classRoot && !classSets(el.tag, "attribute")) {
        errors.push(new DeclareError(`${/^[AEIOU]/.test(el.tag) ? "an" : "a"} ${el.tag} needs 'attribute = <name>' — the attribute it drives`, el.pos));
    }
}
/** The refusal for a State overriding a provided value (`fontSize`): the
 *  override engine drives the view's own slots only, so the condition goes
 *  into the value itself — named with the State's own condition and value. */
export function stateProvidedMessage(state, a) {
    const applied = state.attrs.find((x) => x.name === "applied")?.value;
    const cond = applied?.kind === "code" ? applied.src.trim() : "cond";
    const v = a.value;
    const val = v.kind === "code" ? v.src.trim() : v.kind === "number" ? (v.hex ? "0x" + v.value.toString(16).toUpperCase() : String(v.value))
        : v.kind === "string" ? JSON.stringify(v.value) : v.kind === "hexColor" ? v.raw : v.kind === "ident" ? v.name : "…";
    return `${state.tag}.${a.name}: a state override sets a declared attribute of the view, not a provided value — put the condition in the value instead: ${a.name} = { ${cond} ? ${val} : … }, with … what it is otherwise`;
}
/** Validate a state node (docs/system-design/states.md: descendsFrom "State"). Its
 *  body is special and does NOT walk as a generic class: `applied` is the
 *  one control slot (checked against StateSchema — boolean or a `{ }` gate),
 *  every OTHER attribute is an OVERRIDE checked against the ENCLOSING view's
 *  schema (the parent it targets), and the children are a conditional subtree
 *  checked as views in that same parent context. It carries the onApply /
 *  onRemove handlers; it declares no new attributes and takes no `{ }` body. */
function checkStateNode(el, schema, schemas, parentSchema, errors, 
/** A class body (`class Wide extends State [ … ]`): the definition — its
 *  overrides target whatever view each use site puts it in. */
classRoot = false) {
    if (el.raw !== undefined) {
        errors.push(new DeclareError(`only a Dataset carries a { } body — a ${el.tag}'s members go in [ ]`, el.raw.pos));
    }
    if (parentSchema === null && !classRoot) {
        errors.push(new DeclareError(`a ${el.tag} must be a member of a view — at the top level it has no view whose attributes it could override`, el.pos));
    }
    // Handlers (onApply / onRemove) and methods install like a View's.
    for (const m of el.methods) {
        const r = checkMethodHere(schema, m);
        if (!r.ok)
            errors.push(r.error);
    }
    for (const a of el.attrs) {
        // The state's OWN slots — `applied` (a boolean literal or a { } gate) and
        // any attribute its class declares — check against the state; everything
        // else is an override of the enclosing view.
        if (attrType(schema, a.name) !== null) {
            const r = checkAttr(schema, a);
            if (!r.ok)
                errors.push(r.error);
            continue;
        }
        // Every other attribute overrides the ENCLOSING view — a value or a { },
        // never a data read (the override engine drives a literal or a constraint).
        if (a.value.kind === "path") {
            errors.push(new DeclareError(`${el.tag}.${a.name} = :${a.value.path}: a state override is a value or a { }, not a data read`, a.value.pos));
            continue;
        }
        if (parentSchema === null)
            continue;
        // A name the enclosing view does not declare would be a provided value, and
        // an override drives the view's own slots only (the engine's rule too).
        if (attrType(parentSchema, a.name) === null && a.name === "when") {
            errors.push(new DeclareError(`${el.tag} has no attribute 'when' — ${renamedClassMember(["State"], "when")}`, a.pos));
            continue;
        }
        if (attrType(parentSchema, a.name) === null) {
            errors.push(new DeclareError(stateProvidedMessage(el, a), a.value.pos));
            continue;
        }
        const r = checkAttr(parentSchema, a);
        if (!r.ok)
            errors.push(r.error);
    }
    // Children: a conditional subtree for the enclosing view, checked as views in
    // the parent's context (their target, and the animation-check parent, is the
    // enclosing view — not the State).
    for (const child of el.children) {
        // E-6: `layout: SimpleLayout [ … ]` INSIDE a state — a responsive
        // switch. The generic layout-as-child guard would tell the author to
        // write exactly what they wrote; the real rule is the STATE context: an
        // override drives value slots, not class slots. Name the idioms.
        const cs = Object.hasOwn(schemas, child.tag) ? schemas[child.tag] : null;
        if (cs !== null && descendsFrom(cs, "Layout")) {
            errors.push(new DeclareError(`a state cannot swap '${child.tag}' in — an override drives the view's attribute values, not its layout. Keep one layout and constrain geometry off the state's flag, or reassign the view's layout in an onApply()/onRemove() handler`, child.pos));
            continue;
        }
        checkElement(child, errors, schemas, false, parentSchema);
    }
}
/** Validate an animatorgroup (animation.md §1, §4: descendsFrom
 *  "AnimatorGroup"). Like an animator it takes attributes + on* handlers only —
 *  no new declarations, no { } body — but its children ARE its members: each
 *  must be an Animator or a nested AnimatorGroup. The group's target is its
 *  PARENT (same as an animator's; `target =` is deferred), so its own
 *  `attribute` — and every member's — is checked against `parentSchema`, and
 *  that target is threaded UNCHANGED to the members (their target cascades from
 *  the group, not the group itself). A member may omit `attribute` when the
 *  group (or an enclosing group) supplies it — the LZX default-cascade. */
function checkAnimatorGroupNode(el, schema, schemas, parentSchema, errors, attributeCascaded) {
    if (el.raw !== undefined) {
        errors.push(new DeclareError(`only a Dataset carries a { } body — an ${el.tag}'s members go in [ ]`, el.raw.pos));
    }
    for (const m of el.methods) {
        const r = checkMethodHere(schema, m);
        if (!r.ok)
            errors.push(r.error);
    }
    // a group that names its `target` moves a node the checker can't see from here:
    // its members' slots are checked when it runs
    if (el.attrs.some((a) => a.name === "target"))
        parentSchema = null;
    // The group's own `attribute` (if any) cascades to members that omit theirs.
    let providesAttribute = attributeCascaded;
    for (const a of el.attrs) {
        if (a.name === "attribute") {
            providesAttribute = true;
            if (a.value.kind === "ident" && a.value.name !== "null") {
                checkTargetSlot(schema, a.value.name, parentSchema, a.value.pos, errors);
                noteLiteral(a.value, a.value.name); // the slot's name is its value (lower-literals.ts)
                // A SLOT, not a fact: an animator writes its target every tick, and a
                // read-only attribute — the scroll offsets above all — is the platform's
                // report, not a slot Declare controls. The glide belongs to the verb.
                if (parentSchema != null && isReadOnly(parentSchema, a.value.name)) {
                    const scroll = a.value.name === "scrollX" || a.value.name === "scrollY";
                    errors.push(new DeclareError(scroll
                        ? `an animator drives an attribute — ${parentSchema.name}.${a.value.name} is a platform fact, which nothing drives. Glide the scroller with ${a.value.name === "scrollX" ? "scrollToX(x" : "scrollTo(y"}, { duration, easing }) instead`
                        : `an animator drives an attribute — ${parentSchema.name}.${a.value.name} is read-only (computed), so it cannot be driven`, a.value.pos));
                }
            }
            else {
                errors.push(new DeclareError(`${schema.name}.attribute names the attribute to drive as a bare token (like 'height' or 'x') — not ${describeLiteral(a.value)}`, a.value.pos));
            }
            continue;
        }
        if (a.value.kind === "path") {
            errors.push(new DeclareError(diag `${schema.name}.${a.name} = :${a.value.path}: an animator attribute is a value or a { }, not a data read`, a.value.pos));
            continue;
        }
        const r = checkAttr(schema, a);
        if (!r.ok)
            errors.push(r.error);
    }
    // Members: animators / nested groups, each targeting the SAME parent (the
    // group's target cascades to them), inheriting `attribute` if the group set it.
    for (const child of el.children) {
        const cs = Object.hasOwn(schemas, child.tag) ? schemas[child.tag] : null;
        if (cs !== null && descendsFrom(cs, "Animator")) {
            checkAnimatorNode(child, cs, parentSchema, errors, providesAttribute, false, true);
        }
        else if (cs !== null && descendsFrom(cs, "AnimatorGroup")) {
            checkAnimatorGroupNode(child, cs, schemas, parentSchema, errors, providesAttribute);
        }
        else {
            errors.push(new DeclareError(`an ${el.tag} coordinates animators — '${child.tag}' is not an Animator or AnimatorGroup`, child.pos));
        }
    }
}
/** The one animation compile check (animation.md §3): the `attribute` token
 *  must name a NUMERIC slot (length | number) on the target — the parent
 *  class, since v1's target defaults to the parent (explicit `target =`
 *  deferred). A typo, or a non-numeric slot (`attribute = visible`), is a
 *  positioned compile error — the same shape as the existing `axis = y` enum
 *  check, nothing more. */
function checkTargetSlot(animSchema, slot, parentSchema, pos, errors) {
    if (parentSchema === null)
        return; // no resolvable target — the parent error already fired
    const t = attrType(parentSchema, slot);
    if (t === null) {
        errors.push(new DeclareError(`${animSchema.name}.attribute = ${slot}: ${parentSchema.name} has no attribute '${slot}' to animate`, pos));
        return;
    }
    if (t.kind !== "length" && t.kind !== "number" && t.kind !== "radius" && t.kind !== "inset") {
        errors.push(new DeclareError(`${animSchema.name}.attribute = ${slot}: only numeric attributes animate — ${parentSchema.name}.${slot} is not a number`, pos));
    }
}
/** Validate a class-typed attribute's element value (R7: the `layout:`
 *  member). The element must name a class descending from `of`, and carry no
 *  children or methods (a strategy has neither by nature). Attribute values may be
 *  literals OR `{ }` constraints — a layout attribute is reactive like any other
 *  (its setter re-flows: axis re-installs via rearm, spacing is read under
 *  tracking), so a built-in strategy takes `{ }` exactly as a user layout subclass
 *  already does (installLayoutClass). Only a `:path` cursor is refused. One message
 *  source: check() collects these, instantiate() throws the first. */
export function checkClassValue(schemas, owner, attrName, of, el) {
    const schema = Object.hasOwn(schemas, el.tag) ? schemas[el.tag] : null;
    if (schema === null)
        return [Diag.unknownClass(el.tag, el.pos, tagCandidates(schemas), libraryFileOf(el.tag))];
    if (!descendsFrom(schema, of)) {
        return [new DeclareError(`${owner}.${attrName} expects a ${of} — '${el.tag}' is not one`, el.pos)];
    }
    if (el.tag === "Layout") {
        return [new DeclareError(`${owner}.${attrName}: 'Layout' is the abstract base — it names no arrangement. Use a concrete strategy (SimpleLayout, WrappingLayout, …) or a class extending Layout that supplies place()`, el.pos)];
    }
    const errors = [];
    if (el.raw !== undefined) {
        errors.push(new DeclareError(`a layout takes [ ] members, not a { } body`, el.raw.pos));
    }
    for (const d of el.decls) {
        errors.push(new DeclareError(`${el.tag}.${d.name}: a layout declares no new attributes`, d.pos));
    }
    for (const m of el.methods) {
        errors.push(new DeclareError(`${el.tag}.${m.name}: a layout has no methods — it takes literal attributes only`, m.pos));
    }
    for (const c of el.children) {
        errors.push(new DeclareError(`a layout has no children — it arranges its view's`, c.pos));
    }
    for (const a of el.attrs) {
        if (a.value.kind === "path") {
            errors.push(new DeclareError(`${el.tag}.${a.name} = :${a.value.path}: a layout attribute takes a literal or { } (a :path cursor cannot bind a layout)`, a.value.pos));
            continue;
        }
        const r = checkAttr(schema, a);
        if (!r.ok)
            errors.push(r.error);
    }
    return errors;
}
/** `align = baseline` on a layout member, checked against the tree it will
 *  arrange — statically, wherever the checker can see it. A stack has no line
 *  (a y-axis SimpleLayout), so baseline is refused there outright. On a row,
 *  every laid sibling must DECLARE a baseline: a `Text` reports its own; a
 *  composite says which part carries it (`baseline: number = { cap.y +
 *  cap.baseline }`); or it leaves the arrangement with `ignoreLayout`. A
 *  baseline is claimed, never discovered — the layout never reaches into a
 *  child's composition to guess one. The runtime holds the same line for what
 *  only exists at run time (a bound `align`, a created child), contained and
 *  once-reported, so this is the door a mistake meets first. */
function checkBaselineAlignment(schemas, layoutEl, owner) {
    const lit = (el, name) => {
        const a = el.attrs.find((x) => x.name === name);
        return a !== undefined && a.value.kind === "ident" ? a.value.name : null;
    };
    if (lit(layoutEl, "align") !== "baseline")
        return [];
    const errors = [];
    const ls = Object.hasOwn(schemas, layoutEl.tag) ? schemas[layoutEl.tag] : null;
    if (ls !== null && descendsFrom(ls, "SimpleLayout") && (lit(layoutEl, "axis") ?? "y") === "y") {
        errors.push(new DeclareError(stackBaselineMessage(layoutEl.tag), layoutEl.pos));
        return errors;
    }
    const ownerSchema = Object.hasOwn(schemas, owner.tag) ? schemas[owner.tag] : null;
    for (const c of owner.children) {
        if (c === layoutEl || !Object.hasOwn(schemas, c.tag))
            continue;
        // a named member that is itself an attribute value (`reveal: Spring [ ]`)
        // is not a tree child; nor is any non-View — laid() arranges views only
        if (c.name !== null && ownerSchema !== null) {
            const t = attrType(ownerSchema, c.name);
            if (t !== null && t.kind === "class")
                continue;
        }
        const cs = schemas[c.tag];
        if (!descendsFrom(cs, "View"))
            continue; // Text and RichText carry `baseline` in their schemas
        if (descendsFrom(cs, "Spacer"))
            continue; // a Spacer is a flow-axis thing: never aligned, so it claims no baseline
        if (leavesLayout(c))
            continue;
        const eff = withDecls(cs, c.decls, (n) => schemas[n] !== undefined, (n) => CHECK_SHAPES.has(n));
        if (attrType(eff, "baseline") !== null)
            continue;
        errors.push(new DeclareError(noBaselineMessage(c.tag, layoutEl.tag), c.pos));
    }
    return errors;
}
/** `ignoreLayout` takes a child out of the arrangement — literally, or by a
 *  binding the checker cannot decide (the runtime decides that one). The use
 *  site says it first; failing that, the nearest class in the child's chain
 *  whose body sets it (`class Chip [ ignoreLayout = true, … ]`). A child that
 *  says where it paints (`paintsIn`) has left it too: its x/y are in that
 *  view's frame (planes.md §3.1). */
function leavesLayout(c) {
    const says = (el) => {
        if (el.attrs.some((a) => a.name === "paintsIn"))
            return true;
        const ig = el.attrs.find((a) => a.name === "ignoreLayout");
        return ig === undefined ? null : !(ig.value.kind === "ident" && ig.value.name === "false");
    };
    const here = says(c);
    if (here !== null)
        return here;
    const seen = new Set();
    for (let d = CHECK_CLASSES.get(c.tag); d !== undefined && !seen.has(d.name); d = CHECK_CLASSES.get(d.base)) {
        seen.add(d.name);
        const v = says(d.body);
        if (v !== null)
            return v;
    }
    return false;
}
/** THE RULE, AT COMPILE TIME (docs/system-design/layout-ownership.md §1–§3): a
 *  layout places its children, and what it places a child does not declare.
 *  What a layout places is KNOWN, never declared — from the library's own
 *  table, read per instance from the layout's literal configuration (a
 *  computed one answers the union), or, for a layout the author wrote, from
 *  the box keys its `place()` returns. Where that cannot be told — a computed
 *  box key, a layout reached through an unknown class — this says nothing and
 *  the runtime holds the line, so an answer here is never wrong, only
 *  sometimes absent. Every spelling of a declaration is the same declaration:
 *  a literal, a percent, `center`, a `{ }`, a two-way path. */
function checkPlacedAttributes(schemas, layoutEl, owner) {
    const ls = Object.hasOwn(schemas, layoutEl.tag) ? schemas[layoutEl.tag] : null;
    if (ls === null || !descendsFrom(ls, "Layout"))
        return [];
    const known = layoutPlaces(layoutEl);
    if (known === null)
        return [];
    const errors = [...known.errors];
    // the run's one flow axis (a SimpleLayout's): a WrappingLayout flows both
    const flows = [...known.placed].filter(([k, v]) => v === "flow" && (k === "x" || k === "y")).map(([k]) => k);
    // …but its runs go along x, and a child that flexes takes its width from its run
    const flow = flows.length === 1 ? flows[0] : flows.length === 2 && descendsFrom(ls, "WrappingLayout") ? "x" : null;
    const arranger = `${owner.tag}'s ${layoutEl.tag}`;
    const ownerSchema = Object.hasOwn(schemas, owner.tag) ? schemas[owner.tag] : null;
    for (const c of owner.children) {
        if (c === layoutEl || !Object.hasOwn(schemas, c.tag))
            continue;
        // a named member that is itself an attribute value (`reveal: Spring [ ]`)
        // is not a tree child; nor is any non-View — a layout arranges views only
        if (c.name !== null && ownerSchema !== null) {
            const t = attrType(ownerSchema, c.name);
            if (t !== null && t.kind === "class")
                continue;
        }
        if (!descendsFrom(schemas[c.tag], "View"))
            continue;
        if (leavesLayout(c))
            continue;
        for (const a of c.attrs) {
            const kind = known.placed.get(a.name) ?? (c.name !== null ? known.byName.get(c.name)?.get(a.name) : undefined);
            if (kind === undefined)
                continue;
            errors.push(new DeclareError(placedAttributeMessage(c.tag, a.name, arranger, kind, null), a.pos));
        }
        // A FLEXING CHILD of a run is sized along the flow by the run (the room
        // left, shared among the flexing children), so it does not declare that
        // size where it is used. What its CLASS says is a default, not a claim (a
        // field written to fill its column, `width = 100%`): the run's share
        // replaces it, as it replaces any class geometry (instantiate.ts
        // CLASS_DEFAULT_GEOMETRY).
        const flexHere = c.attrs.some((a) => a.name === "flexes");
        const sized = flow === null ? null : flexesStatically(c) ? (flexHere ? "flex" : "flex-class") : saysStatically(c, "shrinks") ? "shrink" : null;
        if (flow !== null && sized !== null) {
            const size = flow === "x" ? "width" : "height";
            const here = c.attrs.find((a) => a.name === size);
            if (here !== undefined)
                errors.push(new DeclareError(placedAttributeMessage(c.tag, size, arranger, sized, null), here.pos));
        }
        // …and what a child's States set is declared too, wherever each applies (layout-ownership.md §2:
        // two standing owners): a State may not set what the layout places, nor the flow size of a child
        // the run sizes — unless it stops the flex there itself — nor make a child flex beside a size its
        // use site declares
        const states = c.children.filter((s) => Object.hasOwn(schemas, s.tag) && descendsFrom(schemas[s.tag], "State"));
        for (const st of states) {
            for (const a of st.attrs) {
                const kind = known.placed.get(a.name) ?? (c.name !== null ? known.byName.get(c.name)?.get(a.name) : undefined);
                if (kind !== undefined)
                    errors.push(new DeclareError(placedAttributeMessage(c.tag, a.name, arranger, kind, null), a.pos));
            }
            if (flow === null)
                continue;
            const size = flow === "x" ? "width" : "height";
            const by = sized === "shrink" ? "shrinks" : "flexes";
            const stateSays = (name) => {
                const f = st.attrs.find((a) => a.name === name);
                return f === undefined ? null : (f.value.kind === "ident" && f.value.name === "true") || (f.value.kind === "number" && f.value.value > 0);
            };
            const inState = st.attrs.find((a) => a.name === size);
            if (sized !== null && inState !== undefined && stateSays(by) !== false) {
                errors.push(new DeclareError(placedAttributeMessage(c.tag, size, arranger, "flex-state", null), inState.pos));
            }
            const here = c.attrs.find((a) => a.name === size);
            if (sized === null && here !== undefined && (stateSays("flexes") === true || stateSays("shrinks") === true) && inState === undefined) {
                errors.push(new DeclareError(placedAttributeMessage(c.tag, size, arranger, "flex-state-on", null), here.pos));
            }
        }
        // …and a child whose `flexes` is computed flexes in whichever states make it
        // true, where the run gives it that size: a size declared beside it meets the
        // run there, refused here at its line rather than at runtime in that state
        const flexesCode = c.attrs.find((a) => a.name === "flexes" && a.value.kind === "code");
        if (flow !== null && sized === null && flexesCode !== undefined) {
            const size = flow === "x" ? "width" : "height";
            const here = c.attrs.find((a) => a.name === size);
            if (here !== undefined)
                errors.push(new DeclareError(placedAttributeMessage(c.tag, size, arranger, "flex-computed", null), here.pos));
        }
        // …and under a COMPUTED axis the run may take either one, so a child that
        // flexes or shrinks declares neither: refused here, at its line, rather
        // than at runtime in whichever arrangement the program reaches
        const either = known.placed.get("x") === "computed" && known.placed.get("y") === "computed";
        const sizedEither = !either ? null : flexesStatically(c) ? "flex-either" : saysStatically(c, "shrinks") ? "shrink-either" : null;
        if (sizedEither !== null) {
            for (const size of ["width", "height"]) {
                const here = c.attrs.find((a) => a.name === size);
                if (here !== undefined)
                    errors.push(new DeclareError(placedAttributeMessage(c.tag, size, arranger, sizedEither, null), here.pos));
            }
        }
    }
    return errors;
}
/** Does this child flex — `flexes = true` or a weight above 0, where it is
 *  used or in its class? */
function flexesStatically(c) {
    return saysStatically(c, "flexes");
}
/** Does this child say `name = true` (or a number above 0) where it is used,
 *  or failing that in its class? */
function saysStatically(c, name) {
    const says = (el) => {
        const f = el.attrs.find((a) => a.name === name);
        if (f === undefined)
            return null;
        return (f.value.kind === "ident" && f.value.name === "true") || (f.value.kind === "number" && f.value.value > 0);
    };
    const here = says(c);
    if (here !== null)
        return here;
    const seen = new Set();
    for (let d = CHECK_CLASSES.get(c.tag); d !== undefined && !seen.has(d.name); d = CHECK_CLASSES.get(d.base)) {
        seen.add(d.name);
        const v = says(d.body);
        if (v !== null)
            return v;
    }
    return false;
}
/** What a layout places, from the source alone: `placed` for every laid
 *  child, `byName` for what a plan allocates to a named child, and any error
 *  in the configuration itself. null when it cannot be told statically. */
function layoutPlaces(layoutEl) {
    // Walk the class chain from the layout's tag to the library layout it rests on, remembering the author classes passed through:
    // their bodies can set configuration (`class Row extends SimpleLayout [ axis
    // = x ]`) or supply their own place().
    const chain = [];
    let name = layoutEl.tag;
    for (;;) {
        if (name === "Layout" || name === "SimpleLayout" || name === "WrappingLayout" || name === "ResponsiveLayout")
            break;
        const cd = CHECK_CLASSES.get(name);
        if (cd === undefined || chain.includes(cd))
            return null; // an unknown chain
        chain.push(cd);
        name = cd.base;
    }
    const base = name;
    const result = (placed) => ({ placed, byName: new Map(), errors: [] });
    // an author's own place() anywhere in the chain replaces the library's
    const definer = chain.findIndex((cd) => cd.body.methods.some((m) => m.name === "place"));
    if (definer >= 0) {
        const scanned = scanPlaceKeys(chain.slice(0, definer + 1));
        if (scanned === null)
            return null;
        if (scanned.callsSuper) {
            const inherited = libraryPlaces(base, layoutEl, chain);
            for (const [k, v] of inherited.placed)
                if (!scanned.keys.has(k))
                    scanned.keys.set(k, v);
        }
        return result(scanned.keys);
    }
    // the bare base supplies no place() of its own — nothing to read
    if (base === "Layout")
        return null;
    return libraryPlaces(base, layoutEl, chain);
}
/** A configuration attribute as the source states it: a literal (an ident or
 *  a string), computed, or absent — the use site first, then the author
 *  classes in the chain, most derived first. */
function configOf(layoutEl, chain, name) {
    const a = layoutEl.attrs.find((x) => x.name === name) ?? chain.map((cd) => cd.body.attrs.find((x) => x.name === name)).find((x) => x !== undefined);
    if (a === undefined)
        return "absent";
    if (a.value.kind === "ident")
        return { lit: a.value.name };
    if (a.value.kind === "string")
        return { lit: a.value.value };
    return "computed";
}
/** The library's own table (layout-ownership.md §3). */
function libraryPlaces(base, layoutEl, chain) {
    const placed = new Map();
    const byName = new Map();
    const errors = [];
    if (base === "SimpleLayout") {
        const axis = configOf(layoutEl, chain, "axis");
        const align = configOf(layoutEl, chain, "align");
        if (axis === "computed") {
            placed.set("x", "computed");
            placed.set("y", "computed");
        }
        else {
            const flow = axis === "absent" ? "y" : axis.lit;
            const cross = flow === "x" ? "y" : "x";
            placed.set(flow, "flow");
            if (align === "computed")
                placed.set(cross, "computed");
            else if (align !== "absent" && align.lit !== "none")
                placed.set(cross, "cross");
        }
    }
    else if (base === "WrappingLayout") {
        placed.set("x", "flow");
        placed.set("y", "flow");
    }
    else if (base === "ResponsiveLayout") {
        placed.set("x", "cross-offset");
        placed.set("y", "cross-offset");
        const align = configOf(layoutEl, chain, "align");
        const alignAttr = layoutEl.attrs.find((a) => a.name === "align");
        if (align !== "computed" && align !== "absent" && align.lit === "none") {
            errors.push(new DeclareError(`ResponsiveLayout.align = none — a ResponsiveLayout places both axes of its children, so it always says where they sit across the flow: start, center, end or baseline`, alignAttr?.pos ?? layoutEl.pos));
        }
        // what a LITERAL plan allocates by name: a numeric share sizes the child,
        // a share of 0 drops it. A plan that is not plainly literal is the
        // runtime's to read.
        const plan = layoutEl.attrs.find((a) => a.name === "plan");
        if (plan !== undefined && plan.value.kind === "code") {
            const alloc = planAllocations(plan.value.src);
            if (alloc !== null) {
                for (const n of alloc.widths)
                    (byName.get(n) ?? byName.set(n, new Map()).get(n)).set("width", "share");
                for (const n of alloc.drops)
                    (byName.get(n) ?? byName.set(n, new Map()).get(n)).set("visible", "drop");
            }
        }
    }
    return { placed, byName, errors };
}
/** The names a literal plan allocates: every `share: { name: n }` entry across
 *  its tiers — a positive number sizes the child, 0 drops it, "auto" leaves it
 *  alone. null unless every `share` in the plan is a plain object literal of
 *  numbers and "auto". */
function planAllocations(src) {
    const widths = new Set();
    const drops = new Set();
    const mentions = (src.match(/\bshare\s*:/g) ?? []).length;
    const literal = [...src.matchAll(/\bshare\s*:\s*\(?\s*\{([^{}]*)\}/g)];
    if (literal.length !== mentions)
        return null;
    for (const m of literal) {
        for (const entry of m[1].split(",")) {
            if (entry.trim() === "")
                continue;
            const e = /^\s*["']?([A-Za-z_$][\w$]*)["']?\s*:\s*(.+?)\s*$/.exec(entry);
            if (e === null)
                return null;
            const v = e[2];
            if (/^["']auto["']$/.test(v))
                continue;
            if (!/^-?\d+(\.\d+)?$/.test(v))
                return null;
            if (Number(v) === 0)
                drops.add(e[1]);
            else
                widths.add(e[1]);
        }
    }
    return { widths, drops };
}
/** What an author-written place() returns, read from its source: the box keys
 *  of its object literals and assignments (`{ x: … }`, `box.w = …`), across
 *  every method of the classes that define it (a helper may build the boxes).
 *  Lexical, so it over-counts — a stray `{ x: 1 }` reads as a key, which only
 *  ever makes the answer stricter. A COMPUTED key (`box[axis] = …`) cannot be
 *  read at all, and then the answer is null: the runtime decides. */
function scanPlaceKeys(classes) {
    const KEY = { x: "x", y: "y", w: "width", h: "height", vis: "visible" };
    const keys = new Map();
    let callsSuper = false;
    for (const cd of classes) {
        for (const m of cd.body.methods) {
            const src = m.body
                .replace(/\/\*[\s\S]*?\*\//g, " ")
                .replace(/\/\/[^\n]*/g, " ")
                .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
            if (/[\w$)\]]\s*\[[^\]]+\]\s*=(?!=)/.test(src) || /[{,]\s*\[[^\]]+\]\s*:/.test(src))
                return null;
            if (/\bsuper\s*\.\s*place\s*\(/.test(src))
                callsSuper = true;
            for (const k of src.matchAll(/(?:^|[{,(])\s*(x|y|w|h|vis)\s*:/gm))
                keys.set(KEY[k[1]], "flow");
            for (const k of src.matchAll(/\.(x|y|w|h|vis)\s*=(?!=)/g))
                keys.set(KEY[k[1]], "flow");
        }
    }
    return keys.size === 0 && !callsSuper ? null : { keys, callsSuper };
}
/** Attributes, declarations, methods, and named children are ONE member
 *  namespace per element (language §4/§8) — walk them in source order and
 *  flag every reuse, keeping the established wordings for the two same-kind
 *  cases the earlier rungs pinned. */
function checkNamespace(el, schema, errors) {
    const members = [
        ...el.attrs.map((a) => ({ name: a.name, pos: a.pos, kind: "set" })),
        ...el.decls.map((d) => ({ name: d.name, pos: d.pos, kind: "decl" })),
        ...el.methods.map((m) => ({ name: m.name, pos: m.pos, kind: "method" })),
        // a child with `exists` is lowered to a State standing for it: its name is
        // still a member here, in the same namespace
        ...el.children.map((c) => (c.existsOf === true && c.children.length === 1 ? c.children[0] : c))
            .filter((c) => c.name !== null && c.defaultOf !== true).map((c) => ({ name: c.name, pos: c.pos, kind: "child" })),
    ].sort((a, b) => a.pos.offset - b.pos.offset);
    const seen = new Map();
    const kindName = { set: "set", decl: "declared", method: "a method", child: "a child" };
    for (const m of members) {
        const first = seen.get(m.name);
        if (first === undefined) {
            seen.set(m.name, m);
            continue;
        }
        // a provided value that holds an object is set from the member of its name, written in place:
        // `theme: Paper [ … ]` is that member and `theme = { this.theme }` (the compile's lowering)
        const at = "(first {at0})";
        errors.push(new DeclareError(m.kind === "set" && first.kind === "set"
            ? `${schema.name}.${m.name} is set twice (first set {at0})`
            : m.kind === "method" && first.kind === "method"
                ? `${schema.name}.${m.name} is declared twice ${at}`
                : `${schema.name}.${m.name}: '${m.name}' is already ${kindName[first.kind]} ${at} — members share one namespace`, m.pos, { related: [first.pos] }));
    }
}
/** Every attribute name a schema answers to, its base chain included — the
 *  candidate pool for the near-miss below. Same walk `attrType` does, so the
 *  suggestion can only name something the very next compile would accept. */
function attrNames(schema) {
    const out = [];
    for (let sc = schema; sc !== null; sc = sc.base) {
        out.push(...Object.keys(sc.attrs));
        // Handlers are declared as events, not attrs, but they are WRITTEN in the
        // same position and misspelled the same way — `onclick` was the second of
        // the four names the cold reads called out. handlerName() is the one naming
        // rule, so the pool spells them exactly as the next compile would accept.
        for (const e of sc.events ?? [])
            out.push(handlerName(e));
    }
    return [...new Set(out)];
}
/** The suffix for an unknown attribute: a retired spelling names its rewrite, a
 *  CSS name names the Declare slot, and otherwise a calibrated near-miss.
 *
 *  The near-miss is last on purpose — the two tables know the reader's INTENT
 *  ('padding' is not a typo for anything, it is a concept that does not exist
 *  here), while edit distance only knows the letters. It was also the gap the
 *  cold-read rounds kept finding: `fontsize`, `onclick`, `labl` and `colour`
 *  each got a bare "has no attribute", with the whole legal list in hand and
 *  the fix one character away. Those are precisely the errors a model makes. */
function attributeMiss(schema, name) {
    const chain = [];
    for (let s = schema; s !== null; s = s.base)
        chain.push(s.name);
    // A METHOD of the chain, set as if it were an attribute (`focusShape = null`):
    // it is a member, just not one that takes a value — said before any hint or
    // spelling, which would otherwise answer a name that exists with another one.
    const method = methodOfChain(chain, name);
    if (method !== null)
        return ` — '${name}' is a method of ${method.owner}, not an attribute: override it in the body, ${name}(${method.params}) { … }, or call it from a handler`;
    // a member this class's chain had under another name (teach.ts): answered
    // only here, where it was the class's — elsewhere the name is free
    const renamed = renamedClassMember(chain, name);
    if (renamed !== "")
        return ` — ${renamed}`;
    // a handler given a value (`onClick = { … }`, React's form): it is a method
    const handler = eventsOf(schema).map(handlerName).find((h) => h.toLowerCase() === name.toLowerCase());
    if (handler !== undefined)
        return ` — ${handler === name ? "" : `did you mean '${handler}'? `}${handler === name ? `'${name}'` : "It"} is a handler, which is a method: write '${handler}() { … }'`;
    const hint = cssAttributeHint(name);
    if (hint !== "")
        return hint;
    // A near-miss on a HINTED name answers with the hint, not the spelling —
    // the routing and its calibration live in teach.ts (shared with the doc CLI).
    const hinted = hintedForeignName(name);
    if (hinted !== null)
        return cssAttributeHint(hinted);
    // A CLASS OF ONE'S OWN THAT IS A VIEW, given a leaf's attribute: written
    // without `extends` (or extending View), it has none of Text's or Image's
    // members. Name the class that has it, rather than a near spelling.
    if (schema.base?.name === "View" && !(schema.name in SCHEMAS)) {
        const owner = ["Text", "TextInput", "Image", "Button"].find((c) => SCHEMAS[c] !== undefined && attrType(SCHEMAS[c], name) !== null);
        if (owner !== undefined)
            return ` — ${schema.name} is a View (a class written without \`extends\` is one), and '${name}' is ${owner}'s: \`class ${schema.name} extends ${owner} [ … ]\``;
    }
    const near = nearestName(name, attrNames(schema));
    return near === null ? "" : ` — did you mean '${near}'?`;
}
/** The words CSS takes for a size, a place or a state, and what Declare takes. */
const BARE_WORDS = {
    auto: "leave it out: a size that isn't set follows the content",
    right: "the far edge is 'end'", bottom: "the far edge is 'end'",
    left: "the near edge is 0", top: "the near edge is 0",
    hidden: "write false", none: "write null, or leave it out",
};
/** The suffix for a bare word where a value goes: in braces when it names
 *  something there to read, else what the word means here, else nothing —
 *  braces round a name that resolves to nothing only fail the next compile. */
function bareWordHint(schema, slot, word, text) {
    const reads = PROGRAM_NAMES.has(word) || attrType(schema, word) !== null;
    const literal = text ? `"${word}" for the literal text` : "";
    if (reads)
        return ` — write { ${word} } to read it in a constraint${text ? `, or ${literal}` : ""}`;
    if (text)
        return ` — write ${literal}`;
    const known = Object.hasOwn(BARE_WORDS, word) ? BARE_WORDS[word] : undefined;
    if (known !== undefined && (word !== "hidden" || slot === "visible"))
        return ` — ${known}`;
    return "";
}
/** The suffix for a name nothing else accounts for, when its value has a plain
 *  type and the program's own code uses the name: `count = 0` is an attribute of its
 *  own, written without one. A name no code uses (`bold = true`) gets nothing: declared,
 *  it would compile and do nothing. */
function ownAttribute(schema, attr) {
    // (state lives on the App or a class of the program's; on a library field, `inputType` is another platform's name)
    if (schema.name !== "App" && (schema.name in SCHEMAS || autoIncludableNames().includes(schema.name)))
        return "";
    if (!AUTHOR_WORDS.has(attr.name))
        return "";
    const v = attr.value;
    const [type, text] = v.kind === "number" && !v.hex ? ["number", String(v.value)]
        : v.kind === "string" ? ["string", JSON.stringify(v.value.length > 24 ? "" : v.value)]
            : v.kind === "ident" && (v.name === "true" || v.name === "false") ? ["boolean", v.name]
                : [null, ""];
    return type === null ? "" : `. To give this view an attribute of your own, declare it with its type: '${attr.name}: ${type} = ${text}'`;
}
/** The methods a built-in calls when a view declares one, which its runtime
 *  class does not itself define (so runtime-methods.ts, which pins the
 *  prototype, does not list them): name → the parameters an override takes. */
const HOOK_METHODS = {
    View: { tabOrder: "", draw: "d: DrawContext" },
};
/** The class in `chain` (most derived first) that declares `name` as a method —
 *  a program or library class's body, a built-in's hook, or its runtime class —
 *  with the parameters an override writes. */
function methodOfChain(chain, name) {
    for (const c of chain) {
        const m = CHECK_CLASSES.get(c)?.body.methods.find((x) => x.name === name);
        if (m !== undefined)
            return { owner: c, params: m.params.map((q) => q.name).join(", ") };
        const hook = HOOK_METHODS[c]?.[name];
        if (hook !== undefined)
            return { owner: c, params: hook };
        if (RUNTIME_METHODS[c]?.includes(name) === true)
            return { owner: c, params: "…" };
    }
    return null;
}
/** Validate one attribute against a schema. check() collects the errors and
 *  instantiate() throws them — one message source, so the reporting and the
 *  running paths cannot drift apart. */
/** Why `schema` does not take `name` though a base does (ClassSchema.withheld), or null. */
export function withheldReason(schema, name) {
    for (let s = schema; s !== null; s = s.base) {
        if (s.withheld !== undefined && Object.hasOwn(s.withheld, name))
            return s.withheld[name];
    }
    return null;
}
/** The old spring constants, said as `duration` and `bounce`: the same motion. */
function springEquivalent(stiffness, damping, mass) {
    const k = stiffness / mass, c = damping / mass;
    if (!(k > 0) || !(c >= 0))
        return "";
    const duration = Math.round(2 * Math.PI / Math.sqrt(k) * 1000);
    const zeta = c / (2 * Math.sqrt(k));
    const bounce = zeta <= 1 ? 1 - zeta : 1 / zeta - 1;
    return `duration = ${duration}, bounce = ${Math.round(bounce * 100) / 100}`;
}
export function checkAttr(schema, attr) {
    if (schema.name === "App" && (attr.name === "width" || attr.name === "height") && attr.value.kind === "percent") {
        return { ok: false, error: new DeclareError(`App.${attr.name} = ${attr.value.value}%: the App has no parent to be a part of — leave ${attr.name} out, and the App fills the window`, attr.value.pos) };
    }
    const why = withheldReason(schema, attr.name);
    if (why !== null)
        return { ok: false, error: new DeclareError(`${schema.name} has no '${attr.name}' — ${why}`, attr.pos) };
    const type = attrType(schema, attr.name);
    if (type === null && BUILTIN_PROVIDED.has(attr.name)) {
        // A PROVISION of a BUILT-IN provided value (the face/theme/rich/icon names):
        // a set of a name the node's class does not declare provides it to the
        // subtree, read by a descendant's `provided("name")`. The value is validated
        // for its own well-formedness — a `{ }` compiles, a literal by its written
        // form — but not against a slot type (provided() is `any`, typed where read).
        // An undeclared name that is NOT a built-in provided value falls through to
        // the near-miss error below: a new provided value is introduced with a type
        // (`density: number = 2`), so a bare unknown name is a typo, not a provision.
        if (attr.value.kind === "code") {
            const e = validateExpr(attr.value.src, attr.name);
            if (e !== null)
                return { ok: false, error: new DeclareError(`${schema.name}.${attr.name} = { … } ${e}`, attr.value.pos) };
            return { ok: true, provision: { name: attr.name, binding: { src: attr.value.src, pos: attr.value.pos } } };
        }
        if (attr.value.kind === "path") {
            return { ok: false, error: new DeclareError(`${schema.name}.${attr.name} = :${attr.value.path}: a provided value is a plain value or a { }, not a datapath`, attr.value.pos) };
        }
        // A literal provision is a scalar, a color, a value constructor, a font
        // list or an enum token, and the checker computes what it provides
        // (provisionValue — the instantiation's own function), so the compile ships
        // the value rather than the text. A theme name is the instantiation's (it
        // resolves against the build's themes); a font name in a family list is
        // reported by check() itself. A literal no form admits would provide
        // nothing — every reader falling to its default — so it is refused, as the
        // same literal is in a declared slot.
        {
            let value = null;
            try {
                value = provisionValue(attr);
            }
            catch { /* reported by check() */ }
            if (value === undefined) {
                return { ok: false, error: new DeclareError(`${schema.name}.${attr.name} = ${describeLiteral(attr.value)}: a provided value is a number, string, boolean, color, a value constructor (gradient/stroke/shadow/frost), an enum token, or a list of them — this one would provide nothing`, attr.value.pos) };
            }
        }
        return { ok: true, provision: { name: attr.name } };
    }
    if (type === null) {
        // Not a declared slot and not a built-in provided value: a genuine unknown
        // attribute — a typo (named with a near-miss), or a new provided value that
        // must be introduced with a type (`density: number = 2`) rather than bare.
        return { ok: false, error: new DeclareError(`${schema.name} has no attribute '${attr.name}'${attributeMiss(schema, attr.name) || ownAttribute(schema, attr)}`, attr.pos) };
    }
    if (isReadOnly(schema, attr.name)) {
        // The scroll facts get their own message: the natural mistake is to treat
        // the offset as a slot Declare controls (everything else is), and the fix
        // is a VERB (a request to the scroll process) or the declared start.
        const scroll = attr.name === "scrollY" || attr.name === "scrollX" || attr.name === "userScrolling";
        const msg = scroll
            ? `${schema.name}.${attr.name} is a fact the platform reports — nothing may set it. To move the scroller, call ${attr.name === "scrollX" ? "scrollToX(x" : "scrollTo(y"}[, { duration, easing }]); for a declared starting offset use ${attr.name === "scrollX" ? "scrollStartX" : "scrollStartY"}`
            // a RangeSlider's ends come from its value, one record (2026-11): name the form
            : (attr.name === "low" || attr.name === "high") && descendsFrom(schema, "RangeSlider")
                ? `${schema.name}.${attr.name} is read-only — a RangeSlider's range is its value, one record: value = { { low: …, high: … } }, and commit(v) reads v.low and v.high`
                : attr.name === "location" && descendsFrom(schema, "App")
                    ? `${schema.name}.location is where the user is, a member the runtime keeps — start somewhere other than "" by declaring it, 'location: Location [ address = ${attr.value.kind === "string" ? JSON.stringify(attr.value.value) : "\"home\""} ]', and move by writing app.location.address`
                    : attr.name === "refused"
                        ? `${schema.name}.refused is read-only — a refusal is said of the value it concerns, with refuse(message) (a form's submit does it for a service's reply)`
                        : `${schema.name}.${attr.name} is read-only — it is computed, so a constraint may read it but nothing may set it`;
        return { ok: false, error: new DeclareError(msg, attr.pos) };
    }
    // An App is clipped by definition (ruled 2026-07-29): a program owns its
    // rectangle. `clip = false` would promise an un-clipping no realization
    // provides — refused with the rule named. (`clip = true` is legal and
    // redundant; a path clip keeps its meaning.)
    if (attr.name === "clip" && descendsFrom(schema, "App") &&
        attr.value.kind === "ident" && attr.value.name === "false") {
        return { ok: false, error: new DeclareError(`${schema.name}.clip = false: an App is clipped by definition — overflow along a declared scroll axis is the page's scroll range, and everything else is out of frame. Remove the attribute (a path clip is still legal).`, attr.pos) };
    }
    if (attr.value.kind === "code" && type.kind === "class" && type.of === "Layout") {
        // The ONE class slot that stays member-or-null: a layout ATTACHES
        // (the kernel wires it, D-7), so swapping one is a lifecycle act, not a
        // pointer write. Every OTHER class-typed slot may be constrained —
        // L-20 (RULED 2026-09-01): the { } computes WHICH existing node the slot
        // points at. A pointer, re-derived like any value: never creation, never
        // ownership — the node's lifetime stays with its declaration, and
        // repointing tears nothing down. Reads THROUGH such a slot ride the
        // runtime tracking path (dep-extract sends them there): a prewired edge
        // would pin the PREVIOUS node's cells across a repoint.
        return {
            ok: false,
            error: new DeclareError(`${schema.name}.${attr.name} = { … }: the layout attribute takes a member ('${attr.name}: SimpleLayout [ … ]') or null — a layout attaches; it is not a pointer to swap by constraint`, attr.value.pos),
        };
    }
    if (attr.value.kind === "code") {
        const e = validateExpr(attr.value.src, attr.name);
        if (e !== null) {
            return {
                ok: false,
                error: new DeclareError(`${schema.name}.${attr.name} = { … } ${e}`, attr.value.pos),
            };
        }
        return { ok: true, binding: { src: attr.value.src, pos: attr.value.pos } };
    }
    if (attr.value.kind === "path") {
        // A datapath (language §9). On the cursor slot it is the cursor (or the
        // replication form — legality of `[]` is contextual, checked at the
        // element walk); on a value slot it is a standing data read, whose type
        // resolves at runtime until schemas land (the doc's dynamic mode). A
        // many-path never fits a value slot: one slot, many records.
        if (type.kind === "class") {
            return {
                ok: false,
                error: new DeclareError(`${schema.name}.${attr.name} expects a ${type.of} — a :path reads data`, attr.value.pos),
            };
        }
        if (attr.value.many && type.kind !== "cursor") {
            return {
                ok: false,
                error: new DeclareError(`${schema.name}.${attr.name} = :${attr.value.path}[] — a many-path replicates, which is 'datapath's meaning; any other attribute reads a single :path`, attr.value.pos),
            };
        }
        // The D4 legality table (jsonpath-spelling.md §4): a SELECTIVE path
        // (slice/wildcard) is legal in value reads and in `:path[]` replication;
        // a write target and a bare cursor are ONE place each — and must be
        // STATIC (a negative index reads the array's length, a live fact).
        if (attr.value.plan !== undefined && staticSegs(attr.value.plan) === null) {
            const why = isSelective(attr.value.plan)
                ? "a selective path (slice/wildcard) matches many"
                : "a negative index resolves against the array's length — a live fact, not a place";
            if (type.kind === "cursor" && !attr.value.many) {
                return {
                    ok: false,
                    error: new DeclareError(`datapath = :${attr.value.path} — a cursor is ONE place; ${why}. Read it as a value, or replicate over it: datapath = :${attr.value.path}[]`, attr.value.pos),
                };
            }
        }
        return { ok: true, datapath: { path: attr.value.path, many: attr.value.many, pos: attr.value.pos, plan: attr.value.plan } };
    }
    const c = coerce(type, attr.value);
    if (c.ok && typeof c.value === "object" && c.value !== null && "align" in c.value &&
        attr.name !== "x" && attr.name !== "y") {
        return { ok: false, error: new DeclareError(`${schema.name}.${attr.name} = ${c.value.align}: the position literals center | end are legal on x and y only — a size wants a number or a percent (width = 100%)`, attr.value.pos) };
    }
    if (!c.ok) {
        // A bare identifier in a value slot has exactly two plausible intents —
        // name them both (E-5: `text = label` cost eval cells that `text = { label }`
        // or `text = "label"` would have passed; the type rule alone names no fix).
        // Enum slots excepted: a bare ident there is a token typo, and c.expected
        // already lists the tokens.
        const hint = attr.value.kind === "ident" && (attr.value.name === "null" || attr.value.name === "undefined")
            ? ` — ${attr.name} can't be unset: leave it out to keep the value it has, or give it one`
            : attr.value.kind === "ident" && type.kind !== "enum"
                ? bareWordHint(schema, attr.name, attr.value.name, type.kind === "string")
                : "";
        return {
            ok: false,
            error: new DeclareError(`${schema.name}.${attr.name} expects ${c.expected}, got ${c.found ?? describeLiteral(attr.value)}${hint}`, attr.value.pos),
        };
    }
    return { ok: true, value: c.value };
}
/** Validate one method member against a schema (R5): its name must be free
 *  (not an attribute's — methods and attributes are one member namespace,
 *  language §4), a handler-shaped name must answer a declared event (the
 *  typo'd-handler compile error §8 promises), a parameter may not shadow
 *  a reserved word, and the body must be valid statement syntax. Like checkAttr,
 *  check() collects these and instantiate() throws them — one message
 *  source. */
/** checkMethod, plus the rule only a whole program can decide: a METHOD
 *  named exactly like one of this class's EVENTS is a dead member unless
 *  something calls it. The runtime fires the event, which resolves to the
 *  `on…` handler, so a method named for the event compiles, typechecks and
 *  silently saves nothing (cold agent run, 2026-08-05: `input(v)` on a TextInput). But the author may also
 *  call a method of that name themselves (`hold()`) — then it is
 *  alive, and refusing it squats an ordinary verb. So the rule fires only when
 *  the author's own code never calls the name; library code does not count, or
 *  a library class's own call of the name would excuse every use in the program.
 *
 *  Keyed on the schema's own event list, so it covers every such collision and
 *  cannot fire where the event does not exist — except where the name is ALSO
 *  the built-in's own runtime method (an Animator fires `start` AND implements
 *  start()): then the member is an override the runtime calls. Checker-only:
 *  the runtime's instantiate backstop has no program to ask. */
function checkMethodHere(schema, m) {
    const r = checkMethod(schema, m);
    if (!r.ok)
        return r;
    if (eventsOf(schema).includes(m.name) && !runtimeMethodsOf(schema).has(m.name) && !AUTHOR_CALLS.has(m.name) && !AUTHOR_CALLS.has(schema.name + ":" + m.name)) {
        return { ok: false, error: new DeclareError(`${schema.name}.${m.name}(…) is never called — '${m.name}' is an EVENT here, delivered to '${handlerName(m.name)}'. ` +
                `Rename it to '${handlerName(m.name)}(…)'. (A change the person makes to a control's value — a Checkbox's, a ` +
                `Slider's, a Segmented's — reaches 'commit(v)'.)`, m.pos) };
    }
    // the same dead member, written with HTML's capitals: `onclick()` for `onClick()`, or
    // HTML's name for another event (`ondblclick`, `onmousedown`)
    const handler = miscasedHandler(schema, m.name);
    const html = handler === null ? htmlHandlerHint(m.name) : "";
    if ((handler !== null || html !== "") && !AUTHOR_CALLS.has(m.name) && !AUTHOR_CALLS.has(schema.name + ":" + m.name)) {
        return { ok: false, error: new DeclareError(`${schema.name}.${m.name}(…) is never called — ${handler !== null ? `the handler is spelled '${handler}'. Rename it to '${handler}(…)'` : html}`, m.pos) };
    }
    return r;
}
/** The handler of this class that `name` spells but for its capitals, or null. */
function miscasedHandler(schema, name) {
    if (!/^on/i.test(name))
        return null;
    const lower = name.toLowerCase();
    const handler = eventsOf(schema).map(handlerName).find((h) => h.toLowerCase() === lower);
    return handler === undefined || handler === name ? null : handler;
}
/** The value pattern's one trap, caught where it is written: a class whose
 *  `commit(v)` writes one of its own attributes (`commit(v) { value = v }`, a
 *  Slider's; `commit(v) { visible = v }`, every overlay's) delivers its own
 *  changes — a drag, Esc, a press past it — through that write. Constrain the
 *  attribute at a use site (`visible = { app.editing }`) and the write is refused
 *  at run time, the first time the user acts. So a constrained attribute that
 *  the class's own `commit` writes needs a `commit` override beside it, or the
 *  two-way `<->` that says both at once. */
function checkControlledInput(program) {
    const errors = [];
    const byName = new Map(program.classes.map((c) => [c.name, c]));
    // the delivery method, `commit` — on a value control (ValueControl's edit
    // contract) and on everything else that hands a change back (an overlay's `visible`)
    const writes = new Map();
    const writtenByInput = (name) => {
        if (writes.has(name))
            return writes.get(name);
        writes.set(name, null);
        let out = null;
        for (let c = byName.get(name), n = 0; c !== undefined && n < 32; c = byName.get(c.base), n++) {
            const m = c.body.methods.find((x) => x.name === "commit");
            if (m === undefined)
                continue;
            const p = m.params[0]?.name;
            const hit = p === undefined || m.params.length > 1 ? null : new RegExp(`^\\s*\\{?\\s*(?:this\\.)?(\\w+)\\s*=\\s*${p}\\s*;?\\s*\\}?\\s*$`).exec(m.body);
            out = hit !== null ? { attr: hit[1], via: m.name } : null;
            break;
        }
        writes.set(name, out);
        return out;
    };
    const visit = (el, tag, who = tag) => {
        const w = writtenByInput(tag);
        if (w !== null && !el.methods.some((m) => m.name === w.via)) {
            const attr = w.attr, via = w.via;
            // a constraint, or a one-way datapath (`checked = :done`): either way the attribute isn't the control's to write
            const a = el.attrs.find((x) => x.name === attr && (x.value.kind === "code" || x.value.kind === "path") && x.bind === undefined);
            if (a !== undefined) {
                // the place to name: the one written (`:done`, `{ app.muted }`), else a plain attribute of the app's
                const chain = a.value.kind === "code" ? /^\s*((?:app|classroot)(?:\.[A-Za-z_$][\w$]*)+)\s*$/.exec(a.value.src)?.[1] : undefined;
                const state = a.value.kind === "path" ? `:${a.value.path}` : chain ?? `app.${attr === "visible" ? "open" : attr}`;
                const type = ["visible", "checked", "open", "on", "dark"].includes(attr) ? "boolean" : "any";
                errors.push(new DeclareError(`${tag}.${attr} is constrained here, but the ${tag} also changes it itself — its own '${via}(…)' writes ${attr} ` +
                    `(whatever the user does to it — a press, a drag, Esc, a pick), and that write is refused against your constraint. ` +
                    `Write '${attr} <-> ${state}' to bind it both ways, or add 'commit(…)' beside it that writes your state — ` +
                    `'${attr} = ${a.value.kind === "path" ? state : `{ ${state} }`}' with 'commit(v: ${type}) { ${state} = v }'`, a.pos));
            }
        }
        // …and the element's OWN method writing what the element itself binds
        // (`value = { src }` beside `commit(t) { value = t }`, the homepage's editor
        // after the 0.6.0 migration): the write is refused when it runs — the first
        // keystroke — so it is said here. A declared attribute with a computed
        // default (`edited: string = { src }`) is the form that gives way to a write.
        for (const a of el.attrs) {
            if ((a.value.kind !== "code" && a.value.kind !== "path") || a.bind !== undefined)
                continue;
            const m = el.methods.find((x) => writesMember(x, a.name));
            if (m === undefined)
                continue;
            const bound = a.value.kind === "path" ? `:${a.value.path}` : `{ ${a.value.src.trim()} }`;
            errors.push(new DeclareError(`${who}'s own '${m.name}(…)' writes ${a.name}, which it binds with a constraint (${a.name} = ${bound}) — the write is refused when it runs. ` +
                `Hold what changes in a declared attribute that starts from the same value ('edited: <type> = ${bound}'), bind '${a.name} = { edited }', and write 'edited'`, m.pos ?? a.pos));
        }
        for (const c of el.children)
            visit(c, c.tag);
    };
    visit(program.root, program.root.tag);
    for (const c of program.classes)
        visit(c.body, c.base, c.name);
    return errors;
}
/** Does this method write the member `name`? `this.name = …` always does; a
 *  bare `name = …` does unless the method declares a local of that name — a
 *  `const x` in a `draw()` is the method's own `x`, not the view's (shadowing).
 *  The checker has no TypeScript parser (it stays browser-loadable), so a local
 *  is recognised by its declaring forms: `const`/`let`/`var` (plain or
 *  destructured), a parameter of the method or of a function or arrow inside
 *  it, and `catch (name)`. A declaration anywhere in the method shadows the
 *  bare name throughout it: a missed refusal here still meets the run-time
 *  refusal at the first write; a false one refuses correct code. */
function writesMember(m, name) {
    const body = m.body.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
    if (new RegExp(`(?:^|[^.\\w$])this\\.${name}\\s*=(?![=>])`).test(body))
        return true;
    if (!new RegExp(`(?:^|[^.:\\w$])${name}\\s*=(?![=>])`).test(body))
        return false;
    const id = new RegExp(`(?<![\\w$.])${name}(?![\\w$])`);
    const declares = m.params.some((p) => p.name === name) ||
        new RegExp(`\\b(?:const|let|var)\\s+${name}(?![\\w$])`).test(body) ||
        [...body.matchAll(/\b(?:const|let|var)\s*([[{][^=;]*)/g)].some((g) => id.test(g[1])) ||
        laterDeclarators(body).includes(name) ||
        [...body.matchAll(/(?:\bfunction\b[\w$\s]*|\bcatch\s*)\(([^()]*)\)/g)].some((g) => id.test(g[1])) ||
        [...body.matchAll(/\(([^()]*)\)\s*(?::[^=;{]*)?=>/g)].some((g) => id.test(g[1])) ||
        new RegExp(`(?<![\\w$.])${name}\\s*=>`).test(body);
    return !declares;
}
/** The names a `const`/`let`/`var` statement declares after its first:
 *  `const a = 1, on = !app.flag` declares `on` too. The statement is read to its
 *  `;`, or to a line break that does not continue it (one after a comma does), and
 *  a name counts where it follows a comma outside any bracket. */
function laterDeclarators(body) {
    const out = [];
    for (const m of body.matchAll(/\b(?:const|let|var)\s/g)) {
        let depth = 0, last = "";
        for (let i = m.index + m[0].length; i < body.length; i++) {
            const c = body[i];
            if (c === "(" || c === "[" || c === "{")
                depth++;
            else if (c === ")" || c === "]" || c === "}") {
                if (--depth < 0)
                    break;
            }
            else if (depth === 0 && c === ";")
                break;
            else if (depth === 0 && c === "\n" && last !== ",")
                break;
            else if (depth === 0 && c === ",") {
                const d = /^\s*([A-Za-z_$][\w$]*)\s*(?=[=:,;\n]|$)/.exec(body.slice(i + 1));
                if (d !== null)
                    out.push(d[1]);
            }
            if (!/\s/.test(c))
                last = c;
        }
    }
    return out;
}
/** `enterAnimation` and `exitAnimation` (exit.ts): each name is one of the view's
 *  own animations, a member of the element or of the classes it is built from,
 *  whose class is a Spring, an Animator (a Momentum is one) or an AnimatorGroup. */
function checkAnimationNames(program) {
    const errors = [];
    const classes = new Map(program.classes.map((c) => [c.name, c]));
    const isAnimation = (tag) => {
        for (let t = tag, n = 0; t !== undefined && n < 50; n++) {
            const s = SCHEMAS[t];
            if (s !== undefined)
                return descendsFrom(s, "Animator") || descendsFrom(s, "AnimatorGroup");
            t = classes.get(t)?.base;
        }
        return false;
    };
    // the members an element has by name: its own, then its classes' bodies
    const memberTag = (el, name) => {
        const own = el.children.find((c) => c.name === name);
        if (own !== undefined)
            return own.tag;
        for (let t = el.tag, n = 0; t !== undefined && n < 50; n++) {
            const c = classes.get(t);
            if (c === undefined)
                break;
            const m = c.body.children.find((ch) => ch.name === name);
            if (m !== undefined)
                return m.tag;
            t = c.base;
        }
        return null;
    };
    // the element a member name stands for: the view's own child, or one its classes declare
    const memberEl = (el, name) => {
        const own = el.children.find((c) => c.name === name);
        if (own !== undefined)
            return own;
        for (let t = el.tag, n = 0; t !== undefined && n < 50; n++) {
            const c = classes.get(t);
            if (c === undefined)
                break;
            const m = c.body.children.find((ch) => ch.name === name);
            if (m !== undefined)
                return m;
            t = c.base;
        }
        return null;
    };
    // what a literal or `{ exiting ? a : b }` says, here (not leaving): b
    const hereOf = (v) => {
        if (v === undefined)
            return null;
        if (v.kind === "number")
            return v.value ?? null;
        if (v.kind === "code") {
            const m = /^\s*exiting\s*\?\s*(-?[\d.]+)\s*:\s*(-?[\d.]+)\s*$/.exec(v.src ?? "");
            return m === null ? null : Number(m[2]);
        }
        return null;
    };
    // where the view's slot starts: a literal on it or declared by its classes,
    // else a look's own default (opacity and the scales stand at 1)
    const startOf = (el, slot) => {
        const set = el.attrs.find((a) => a.name === slot);
        if (set !== undefined)
            return set.value.kind === "number" ? set.value.value : null;
        const own = el.decls.find((d) => d.name === slot);
        if (own !== undefined)
            return own.def?.kind === "number" ? own.def.value : null;
        for (let t = el.tag, n = 0; t !== undefined && n < 50; n++) {
            const c = classes.get(t);
            if (c === undefined)
                break;
            const a = c.body.attrs.find((x) => x.name === slot);
            if (a !== undefined)
                return a.value.kind === "number" ? a.value.value : null;
            const d = c.body.decls.find((x) => x.name === slot);
            if (d !== undefined)
                return d.def?.kind === "number" ? d.def.value : null;
            t = c.base;
        }
        return slot === "opacity" || slot === "scale" || slot === "scaleX" || slot === "scaleY" ? 1 : null;
    };
    const walk = (el, self) => {
        for (const a of el.attrs) {
            if (a.name !== "enterAnimation" && a.name !== "exitAnimation")
                continue;
            const v = a.value;
            // a { } chooses as it goes: one of the view's own animations, a list of
            // them, or null for none (the type checker holds it to those)
            if (v.kind === "code")
                continue;
            const names = v.kind === "ident" ? [v.name ?? ""] : v.kind === "list" && (v.items ?? []).every((it) => it.kind === "ident") ? (v.items ?? []).map((it) => it.name ?? "") : null;
            if (names === null) {
                errors.push(new DeclareError(`${a.name} names one of this view's own animations, written bare: '${a.name} = presence', or a list of them: '[fade, drop]', or chooses one as it goes: '${a.name} = { parked ? null : presence }'`, a.value.pos));
                continue;
            }
            for (const n of names) {
                const tag = memberTag(self, n);
                if (tag === null)
                    errors.push(new DeclareError(`${a.name} = ${n} — this view has no member named '${n}'; name one of its own animations: '${n}: Spring [ attribute = t, to = { exiting ? 0 : 1 } ]'`, a.value.pos));
                else if (!isAnimation(tag))
                    errors.push(new DeclareError(`${a.name} = ${n} — '${n}' is a ${tag}, not an animation; name a Spring, an Animator or an AnimatorGroup of this view`, a.value.pos));
                else if (a.name === "enterAnimation") {
                    // an entrance plays from where its value starts: one that starts where
                    // it ends moves nothing, and the view comes in without moving
                    const m = memberEl(self, n);
                    const slotAttr = m?.attrs.find((x) => x.name === "attribute");
                    const slot = slotAttr?.value.kind === "ident" ? slotAttr.value.name : null;
                    const hasFrom = m?.attrs.some((x) => x.name === "from") === true;
                    const here = hereOf(m?.attrs.find((x) => x.name === "to")?.value);
                    const start = slot === null ? null : startOf(self, slot);
                    if (m !== null && slot !== null && !hasFrom && here !== null && start !== null && here === start) {
                        errors.push(new DeclareError(`enterAnimation = ${n} — '${slot}' starts at ${start}, which is where ${n} takes it, so the view comes in without moving; start '${slot}' where the view comes from (the value it has while it is away)`, a.value.pos));
                    }
                }
            }
        }
        for (const c of el.children)
            walk(c, c);
    };
    walk(program.root, program.root);
    for (const c of program.classes)
        walk(c.body, { ...c.body, tag: c.name });
    return errors;
}
/** `defaultPlacement = name` (instantiate.ts DEFAULT PLACEMENT): written on a
 *  CLASS body, and naming a child that body declares, at any depth. */
function checkPlacements(program) {
    const errors = [];
    const hasNamed = (el, name) => el.children.some((c) => c.name === name || hasNamed(c, name));
    const nameOf = (a) => (a.value.kind === "ident" ? a.value.name : null);
    for (const c of program.classes) {
        const a = c.body.attrs.find((x) => x.name === "defaultPlacement");
        if (a === undefined)
            continue;
        const name = nameOf(a);
        if (name === null)
            errors.push(new DeclareError(`defaultPlacement names one of the class's children, written bare: 'defaultPlacement = body'`, a.value.pos));
        else if (!hasNamed(c.body, name))
            errors.push(new DeclareError(`defaultPlacement = ${name} — '${c.name}' declares no child named '${name}'; name the child its subclasses' and use sites' children should go into`, a.value.pos));
    }
    const elsewhere = (el) => {
        for (const ch of el.children) {
            const a = ch.attrs.find((x) => x.name === "defaultPlacement");
            if (a !== undefined)
                errors.push(new DeclareError(`defaultPlacement belongs on a class — it says where the children of its subclasses and use sites go; write it in the class body`, a.pos));
            elsewhere(ch);
        }
    };
    const rootAttr = program.root.attrs.find((x) => x.name === "defaultPlacement");
    if (rootAttr !== undefined)
        errors.push(new DeclareError(`defaultPlacement belongs on a class — it says where the children of its subclasses and use sites go; write it in the class body`, rootAttr.pos));
    elsewhere(program.root);
    for (const c of program.classes)
        elsewhere(c.body);
    return errors;
}
/** A `tagStyles` entry names a style: one a `textStyles` palette defines, a class
 *  extending Style, or an instance of one. A name that appears in neither is a misspelling, said at
 *  its line — but only where every palette in the program is written out, so a
 *  palette built in code (whose names this cannot read) never draws a false report. */
function checkTagStyleNames(program) {
    const all = [];
    const gather = (el) => { all.push(el); for (const c of el.children)
        gather(c); };
    gather(program.root);
    for (const c of program.classes)
        gather(c.body);
    const attrsNamed = (name) => all.flatMap((el) => el.attrs.filter((a) => a.name === name));
    const tags = attrsNamed("tagStyles");
    if (tags.length === 0)
        return [];
    const defined = new Set();
    // a style is a class extending Style (style.md V.5): a span finds an instance by its class's
    // name or its own member name
    const baseOf = new Map(program.classes.map((c) => [c.name, c.base]));
    const isStyle = (name) => { for (let n = name, i = 0; n !== undefined && i < 64; n = baseOf.get(n), i++)
        if (n === "Style")
            return true; return false; };
    for (const c of program.classes)
        if (isStyle(c.name))
            defined.add(c.name);
    for (const el of all)
        if (el.name !== null && isStyle(el.tag))
            defined.add(el.name);
    for (const a of attrsNamed("textStyles")) {
        // a palette written out is `{ { Name: …, … } }`; anything else is built in code
        if (a.value.kind !== "code" || !/^\s*\{/.test(a.value.src))
            return [];
        for (const m of a.value.src.matchAll(/["']?([A-Za-z_$][\w$-]*)["']?\s*:/g))
            defined.add(m[1]);
    }
    const errors = [];
    for (const a of tags) {
        if (a.value.kind !== "code")
            continue;
        for (const m of a.value.src.matchAll(/\b(\w+)\s*:\s*["']([^"']*)["']/g)) {
            if (m[2] === "" || defined.has(m[2]))
                continue;
            const near = [...defined].find((d) => d.toLowerCase() === m[2].toLowerCase());
            errors.push(new DeclareError(`tagStyles.${m[1]} names '${m[2]}', which no textStyles entry or Style instance defines${near !== undefined ? ` — did you mean '${near}'?` : ""}; name one of the program's styles`, a.value.pos));
        }
    }
    return errors;
}
/** Every name the author's own code calls, for checkMethodHere, keyed by the
 *  class the call reaches as `Tag:name`. A bare `name(` reaches a member of
 *  where it is written: the element's own tag, and the class (or App) whose
 *  body it sits in, at any depth down to the next class boundary — a bare call
 *  in a Button inside `class Stepper` reaches Stepper's member. A dotted call
 *  belongs to its receiver, never to the bare scope: `this.name(` to where it
 *  is written, `app.a.b.name(` to the element that path names; a receiver
 *  this pass cannot follow counts as plain `name`, for any class. Each key is
 *  also filed under the user bases of its class, which declare the members it
 *  inherits. A Disclosure's own `toggle()` keeps a Disclosure's `toggle`
 *  alive and says nothing of another class's. (Library code does not count where
 *  its file is known; where it is not, the scoping above is what keeps it out.) */
let AUTHOR_CALLS = new Set();
/** Every name the program's own code says: set beside AUTHOR_CALLS, by the same scan. */
let AUTHOR_WORDS = new Set();
/** Every attribute and child name the program declares. */
let PROGRAM_NAMES = new Set();
/** Built-in class names a program class tried to take (see check()). */
let REFUSED_TAGS = new Set();
function authorCalls(program) {
    const out = new Set();
    AUTHOR_WORDS = new Set();
    PROGRAM_NAMES = new Set(["app", "parent", "classroot"]);
    const names = (el) => {
        for (const d of el.decls)
            PROGRAM_NAMES.add(d.name);
        for (const c of el.children) {
            if (c.name !== null && c.name !== undefined)
                PROGRAM_NAMES.add(c.name);
            names(c);
        }
    };
    for (const c of program.classes)
        names(c.body);
    names(program.root);
    // what a script block declares at its top level is there to read, too
    for (const b of program.scripts)
        for (const m of b.src.matchAll(/^[ \t]*(?:export\s+)?(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/gm))
            PROGRAM_NAMES.add(m[1]);
    const libraryNames = new Set(autoIncludableNames());
    const byName = new Map(program.classes.map((c) => [c.name, c]));
    /** A named child of `el`, its own or one its class chain declares. */
    const childNamed = (el, name) => {
        const bodies = [el];
        const seen = new Set();
        for (let t = el.tag; t !== undefined && !seen.has(t); t = byName.get(t)?.base) {
            seen.add(t);
            const c = byName.get(t);
            if (c !== undefined)
                bodies.push(c.body);
        }
        for (const b of bodies) {
            const c = b.children.find((ch) => ch.name === name);
            if (c !== undefined)
                return c;
        }
        return null;
    };
    const add = (tag, name) => {
        const seen = new Set();
        for (let t = tag; t !== undefined && !seen.has(t); t = byName.get(t)?.base) {
            seen.add(t);
            out.add(t + ":" + name);
        }
    };
    const scan = (src, tags) => {
        // (a class of the library is not the program's code)
        if (!libraryNames.has(tags[tags.length - 1]))
            for (const m of src.matchAll(/(?<![\w$])[A-Za-z_$][\w$]*/g))
                AUTHOR_WORDS.add(m[0]);
        for (const m of src.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
            const before = src.slice(0, m.index);
            const dotted = /\??\.\s*$/.exec(before);
            if (dotted === null) {
                for (const t of tags)
                    add(t, m[1]);
                continue;
            }
            const recv = /(?<![\w$.])((?:[A-Za-z_$][\w$]*\s*\??\.\s*)*[A-Za-z_$][\w$]*)\s*$/.exec(before.slice(0, dotted.index));
            const segs = recv === null ? [] : recv[1].split(/\s*\??\.\s*/);
            if (segs[0] === "this" && segs.length === 1) {
                for (const t of tags.slice(0, 1))
                    add(t, m[1]);
                continue;
            }
            let at = segs[0] === "app" ? program.root : null;
            for (const s2 of segs.slice(1))
                at = at === null ? null : childNamed(at, s2);
            if (at !== null)
                add(at.tag, m[1]);
            else
                out.add(m[1]);
        }
    };
    // a library file is named from its `library/` root, or carries the whole path to it
    const ours = (pos) => !/(^|\/)library\//.test(pos?.file ?? "");
    // `tags`: what a bare call here names — the element's own tag, then the class
    // (or the App) whose body it is written in
    const walk = (v, tags, cls) => {
        if (v === null || typeof v !== "object")
            return;
        if (Array.isArray(v)) {
            for (const x of v)
                walk(x, tags, cls);
            return;
        }
        const o = v;
        if (typeof o.name === "string" && typeof o.base === "string" && typeof o.body === "object") {
            walk(o.body, tags, o.name);
            return;
        }
        if (typeof o.tag === "string" && Array.isArray(o.children)) {
            if (cls === null)
                cls = o.tag; // the main tree's root: the App's own body
            tags = o.tag === cls ? [o.tag] : [o.tag, cls];
        }
        if (typeof o.body === "string" && typeof o.bodyPos === "object") {
            if (ours(o.bodyPos))
                scan(o.body, tags);
        }
        else if (o.kind === "code" && typeof o.src === "string") {
            if (ours(o.pos))
                scan(o.src, tags);
        }
        for (const k in o)
            if (k !== "pos" && k !== "bodyPos")
                walk(o[k], tags, cls);
    };
    walk(program.classes, [], null);
    walk(program.root, [], null);
    for (const k in program)
        if (k !== "classes" && k !== "root")
            walk(program[k], [], null);
    return out;
}
export function checkMethod(schema, m) {
    const err = (message, pos) => ({ ok: false, error: new DeclareError(message, pos) });
    if (attrType(schema, m.name) !== null) {
        return err(`${schema.name}.${m.name} is an attribute — a method may not take an attribute's name`, m.pos);
    }
    const structural = structuralReason(m.name);
    if (structural !== null) {
        return err(`'${m.name}' is ${structural} — a method cannot take its name; choose another`, m.pos);
    }
    if (objectMember(schema, m.name)) {
        return err(`${schema.name}.${m.name}: '${m.name}' is a member of every object — choose another name`, m.pos);
    }
    // The `on` prefix is a naming convention, not syntax (language §8): a method
    // so named that answers no event of its class is an ordinary method, and the
    // compiler's warning (DECLARE4019) says so, in case it was a misspelt handler.
    // The one spelling refused outright is the pointer stream other toolkits
    // call `onMouse*`: one handler serves mouse and finger alike, immediately,
    // with no compatibility delay.
    const event = eventOfHandler(m.name);
    if (event !== null && !eventsOf(schema).includes(event)) {
        const renamed = /^onMouse(Down|Up|Move|Over|Out)$/.exec(m.name);
        if (renamed !== null) {
            return err(`'${m.name}' is 'onPointer${renamed[1]}' here — one handler serves a mouse and a fingertip alike (the touch-specific stream is 'onTouch…')`, m.pos);
        }
    }
    const noun = m.params.map((p) => p.name).find((p) => p === "parent" || p === "classroot" || p === "app");
    if (noun !== undefined) {
        return err(`${schema.name}.${m.name}: a parameter may not be named '${noun}' — it is a reserved word (language §3: this, parent, classroot, app); rename the parameter (e.g. '${noun}View')`, m.pos);
    }
    const e = validateBody(m.params.map((p) => p.name), m.body);
    if (e !== null) {
        return err(`${schema.name}.${m.name}(…) ${e}`, m.bodyPos);
    }
    return { ok: true };
}
//# sourceMappingURL=check.js.map