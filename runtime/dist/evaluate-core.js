// evaluate-core — `__declare.evaluate(path, src)`, the Inspector's strip and an agent's REPL: read,
// compute, set, bind or add a view in a node's scope, spelled as source spells it. Every runtime
// answers alike; what it reaches of the runtime's own state is its EvalRuntime (the object model's
// in inspect-service.ts, the engine's in engine/bridge.ts).
import { compileTyped, validateExpr } from "./expr.js";
import { scanDatapaths } from "./datapath.js";
import { DeclareErrors } from "./errors.js";
import { settle } from "./reactive.js";
import { declareName } from "./declare-name.js";
/** The richer syntax check: expr.ts routes this to the COMPILER's TypeScript validator whenever
 *  the compiler is loaded, else the runtime's `new Function` gate. */
const VALIDATE = validateExpr;
/** The parser a view literal is read with (the Inspector provides it from the compiler bundle). */
let evalParser = null;
export function provideEvalParser(parse) { evalParser = parse; }
/** Split `name = rest` at the FIRST top-level `=` that is not `==`/`>=`/… */
function splitAssign(src) {
    let depth = 0;
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (c === "(" || c === "[" || c === "{")
            depth++;
        else if (c === ")" || c === "]" || c === "}")
            depth--;
        else if (c === "=" && depth === 0) {
            const prev = src[i - 1], next = src[i + 1];
            if (next === "=" || prev === "=" || prev === "!" || prev === "<" || prev === ">")
                continue;
            const attr = src.slice(0, i).trim();
            if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(attr))
                return null;
            return { attr, rest: src.slice(i + 1).trim() };
        }
    }
    return null;
}
const isViewLiteral = (s) => /^[A-Z][A-Za-z0-9_]*\s*\[/.test(s.trim());
const unwrapBody = (s) => {
    const t = s.trim();
    return t.startsWith("{") && t.endsWith("}") ? t.slice(1, -1).trim() : null;
};
/** An evaluated value as plain data: what survives JSON, with a view named rather
 *  than walked, and a bound on depth and breadth so a large dataset can't flood. */
/** The runtime of the evaluation under way (a view in a value is shown by its class name). */
let RT = null;
const isViewNow = (v) => RT !== null && RT.isView(v);
function plain(v, depth = 0) {
    if (v === null || v === undefined)
        return null;
    const t = typeof v;
    if (t === "string" || t === "number" || t === "boolean")
        return v;
    if (t === "bigint")
        return String(v);
    if (t === "function" || t === "symbol")
        return undefined;
    if (isViewNow(v))
        return `${declareName(v)} ›`;
    if (depth >= 8)
        return "…";
    if (Array.isArray(v))
        return v.slice(0, 1000).map((x) => plain(x, depth + 1) ?? null);
    const out = {};
    let n = 0;
    for (const [k, x] of Object.entries(v)) {
        if (k.startsWith("$") || n++ >= 200)
            continue;
        const p = plain(x, depth + 1);
        if (p !== undefined)
            out[k] = p;
    }
    return out;
}
/** Render an evaluated value for the transcript. */
export function show(v) {
    if (v === null || v === undefined)
        return "null";
    const t = typeof v;
    if (t === "string")
        return JSON.stringify(v);
    if (t === "number")
        return Number.isInteger(v) ? String(v) : v.toFixed(3);
    if (t === "boolean" || t === "bigint")
        return String(v);
    if (t === "function")
        return "«fn»";
    if (isViewNow(v))
        return `${declareName(v)} ›`;
    if (Array.isArray(v))
        return `array[${v.length}]`;
    try {
        return JSON.stringify(v).slice(0, 400);
    }
    catch {
        return String(v);
    }
}
/** The RECORD a view's inherited cursor points at, and its keys. `:field` reads
 *  land here, so the Inspector shows it as a first-class part of the object and
 *  can tell "this field is absent" from "this field is null" — a distinction the
 *  language deliberately collapses (an unresolved `:path` yields null) but a
 *  REPL must not, or it reports wrong information with a straight face. */
function cursorRecord(node) { return RT.cursorRecord(node); }
function cursorKeys(node) {
    const r = cursorRecord(node);
    if (r === null || r === undefined || typeof r !== "object")
        return [];
    return Array.isArray(r) ? r.map((_, i) => String(i)) : Object.keys(r);
}
/** THE DATAPATH GUARDRAIL. `:field` rewrites to `this.$data("field")`, which
 *  returns null for a view with no inherited cursor — silently. In a constraint
 *  that is the documented behaviour; in a REPL it is a lie, because the
 *  developer cannot tell "the field is null" from "there is no data here". So
 *  an expression that reads `:` against a cursor-less view REFUSES rather than
 *  answering, and says which it is. */
function datapathGuard(node, src) {
    const islands = scanDatapaths(src);
    if (islands.length === 0)
        return null;
    const many = islands.find((p) => p.many);
    if (many !== undefined) {
        return `':${many.path}[]' is a many-path — it replicates, and belongs on a datapath attribute, not in an expression`;
    }
    if (!RT.hasCursor(node)) {
        return `this view has no data cursor, so ':${islands[0].path}' reads nothing.\nSelect a view under a 'datapath' (a replicated row) to read ':' paths.`;
    }
    return null;
}
/** Resolve bare names the way the COMPILER does for a `{ }` body.
 *
 *  compileExpr is the runtime half only: it hands the text to `new Function`
 *  with `this`/`parent`/`classroot` bound. In source, the compiler has already
 *  rewritten free identifiers — `width` → `this.width`, `app` → the root — so a
 *  REPL that skipped that step would reject the very spelling the language
 *  teaches. This is that rewrite, done against the LIVE object: a bare name is
 *  qualified only when the object actually has that member, so anything else
 *  still fails honestly as "not defined" rather than being silently rerouted.
 *
 *  String and template literals are skipped, and a name preceded by `.` or
 *  followed by `:` (an object-literal key) is left alone. */
const KEYWORDS = new Set([
    "true", "false", "null", "undefined", "new", "typeof", "instanceof", "in", "of",
    "return", "const", "let", "var", "if", "else", "for", "while", "do", "function",
    "this", "parent", "classroot", "void", "delete", "class", "extends", "yield", "await",
]);
function qualify(node, src) {
    // Datapath islands pass VERBATIM (field report 2026-09-01 finding 4):
    // `:done` on a node that also has a member spelled `done` was qualifying
    // the word — `:this.done` — which then read `$data(["this","done"])` and
    // answered null with a straight face. A `:path`'s names are data fields,
    // never free identifiers.
    const islands = scanDatapaths(src);
    let island = 0;
    let out = "";
    let i = 0;
    while (i < src.length) {
        while (island < islands.length && islands[island].end <= i)
            island++;
        if (island < islands.length && islands[island].start === i) {
            out += src.slice(i, islands[island].end);
            i = islands[island].end;
            island++;
            continue;
        }
        const ch = src[i];
        // skip string / template literals whole
        if (ch === '"' || ch === "'" || ch === "`") {
            const quote = ch;
            let j = i + 1;
            while (j < src.length && src[j] !== quote) {
                if (src[j] === "\\")
                    j++;
                j++;
            }
            out += src.slice(i, Math.min(j + 1, src.length));
            i = j + 1;
            continue;
        }
        if (/[A-Za-z_$]/.test(ch)) {
            let j = i;
            while (j < src.length && /[A-Za-z0-9_$]/.test(src[j]))
                j++;
            const word = src.slice(i, j);
            const prev = out.replace(/\s+$/, "").slice(-1);
            const after = src.slice(j).replace(/^\s+/, "").slice(0, 1);
            const member = prev === "." || prev === "?";
            const key = after === ":";
            if (!member && !key && !KEYWORDS.has(word)) {
                if (word === "app")
                    out += "this.$root";
                else if (word in node)
                    out += `this.${word}`;
                else
                    out += word;
            }
            else
                out += word;
            i = j;
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}
/** Evaluate `src` in the scope of the node at `path`. See EvalResult.verb for
 *  the five shapes. Compiler diagnostics are surfaced verbatim — a typo here
 *  reads exactly as it would in source. */
export function evaluateWith(rt, app, path, src) {
    RT = rt;
    const R = rt;
    const trimmed = src.trim();
    const fail = (text, input = trimmed) => ({ ok: false, input, text, verb: "error" });
    if (trimmed === "")
        return fail("");
    const node = R.find(app, path);
    if (node === null)
        return fail(`no object at '${path}'`);
    const self = node;
    const classroot = node.classroot ?? null;
    const run = (body) => {
        const guard = datapathGuard(node, body);
        if (guard !== null)
            return { error: guard };
        const bad = VALIDATE(qualify(node, body));
        if (bad !== null)
            return { error: bad };
        const c = compileTyped(qualify(node, body));
        if ("error" in c)
            return { error: c.error };
        try {
            const value = c.fn.call(node, node.parent, classroot);
            // A `:path` that yielded null may mean "absent", which the language does
            // not distinguish. Say which, and list what IS there — never let the
            // developer read an absent field as a null one.
            const islands = scanDatapaths(body);
            if (value === null && islands.length > 0) {
                const keys = cursorKeys(node);
                const missing = islands.filter((p) => {
                    const head = p.path.split(".")[0];
                    return keys.length > 0 && !keys.includes(head);
                });
                if (missing.length > 0) {
                    return { error: `':${missing[0].path}' is not in this record.\nit has: ${keys.join(", ")}` };
                }
            }
            return { value };
        }
        catch (e) {
            return { error: `threw — ${e.message}` };
        }
    };
    // 1. a view literal → instantiate into the selected view
    if (isViewLiteral(trimmed)) {
        if (!R.isView(node))
            return fail("only a View can take a child");
        if (evalParser === null)
            return fail("adding a view needs the parser, which rides the compiler — open the Inspector (⌥⌘D, or ?inspector) and try again; a package has one only when its program declares ship [ compiler = true ]");
        try {
            const prog = evalParser(`App [\n${trimmed}\n]`);
            const el = prog.root.children[0];
            if (el === undefined)
                return fail("that parsed to no view");
            const made = R.addView(app, el, node);
            settle();
            return { ok: true, input: trimmed, verb: "view", temporary: true,
                text: `added ${declareName(made)} to ${path}` };
        }
        catch (e) {
            if (e instanceof DeclareErrors)
                return fail(e.errors.map((x) => x.message).join("\n"));
            return fail(e.message);
        }
    }
    // 2. an assignment: `attr = value` or `attr = { … }`
    const asg = splitAssign(trimmed);
    if (asg !== null) {
        const { attr, rest } = asg;
        const body = unwrapBody(rest);
        if (body !== null) {
            // install a LIVE constraint on the slot
            const guard = datapathGuard(node, body);
            if (guard !== null)
                return fail(guard);
            const q = qualify(node, body);
            const bad = VALIDATE(q);
            if (bad !== null)
                return fail(bad);
            try {
                // A slot already owned by a compiled constraint is REPLACED — that is
                // the point of typing one here. The old owner is disowned first, since
                // bindConstraint refuses to double-bind.
                R.bind(node, attr, q, classroot);
                settle();
                return { ok: true, input: trimmed, verb: "bind", temporary: true,
                    text: `${attr} is now bound — temporary, it will not survive a reload` };
            }
            catch (e) {
                return fail(e.message);
            }
        }
        const r = run(rest);
        if ("error" in r)
            return fail(r.error);
        if (R.held(node, attr)) {
            return fail(`${attr} is held by a constraint, so a plain write would be overwritten on the next settle.\nReplace the constraint instead:  ${attr} = { … }`);
        }
        try {
            self[attr] = r.value;
            settle();
            return { ok: true, input: trimmed, verb: "set", text: `${attr} = ${show(r.value)}`, value: plain(r.value) };
        }
        catch (e) {
            return fail(e.message);
        }
    }
    // 3. a bare `{ … }` body, or 4. a plain expression / 5. a bare slot read
    const body = unwrapBody(trimmed);
    const r = run(body ?? trimmed);
    if ("error" in r)
        return fail(r.error);
    const verb = body === null && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmed) ? "read" : "eval";
    return { ok: true, input: trimmed, verb, text: show(r.value), value: plain(r.value) };
}
//# sourceMappingURL=evaluate-core.js.map