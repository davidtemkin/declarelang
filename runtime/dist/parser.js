// The parser for the `[ ]` declarative layer — pure syntax, no semantics.
// It turns Declare source into an Element tree of raw literals; deciding what
// a literal *means* (which type it coerces to) is the attribute schema's job
// (instantiate.ts), keeping the closed value vocabulary out of the grammar.
//
// R0–R6 grammar (literal + `{ }` attributes, method members, child instances,
// and — since R6 — class declarations, attribute declarations, and named
// children; since 2026-07-28 a method signature carries its parameter and
// return TYPES, language §4's canonical form):
//
//   program  := class* element
//   class    := 'class' IDENT 'extends' IDENT '[' members ']'
//   element  := IDENT ( '[' members ']' )?
//   members  := ( member ( ',' member )* ','? )?
//   member   := IDENT '=' value             -- set an attribute
//             | IDENT ':' IDENT ( '=' literal )?
//                                            -- declare an attribute (typed,
//                                               optionally defaulted)
//             | IDENT ':' IDENT '[' … ']'    -- a named child instance
//             | IDENT '(' params ')' ret? CODE  -- a method (language §4)
//             | element                      -- an anonymous child instance
//   params   := ( param ( ',' param )* ','? )?
//   param    := IDENT ( ':' IDENT '?'? )?        -- name-first; '?' = nullable
//   ret      := ( '->' | ':' ) IDENT '?'?        -- '->' is house style
//   value    := literal | '{' ts-expression '}'
//   literal  := NUMBER '%'? | STRING | HASHCOLOR | IDENT | PATH
//   PATH     := ':' IDENT ( '.' IDENT )* '[]'?    -- a datapath (language §9)
//
// R8 adds the data surface: the `:path` literal (a datapath — its own value
// mode, neither literal-typed nor TypeScript; the trailing `[]` is the
// replication form), and the embedded-JSON member `name: Dataset { … }` —
// a named child whose body is a raw `{ }` region instead of `[ ]` members
// (the one place `{ }` carries its JSON meaning, language §9). Whether a
// tag admits a raw body is the checker's question, like every other meaning.
//
// `class` and `extends` are contextual (top level only) — the language stays
// keyword-free inside `[ ]`. The one deliberate ambiguity: `name: Type`
// *without* brackets is always an attribute declaration; a named child needs
// its `[ ]` (even empty). The parser stays pure syntax — whether `Type` names
// a value type or a class is the checker's question, and this rule keeps
// it out of the grammar (recorded in HANDOFF §R6).
//
// A `{ }` value is captured as raw source (language §3: "when you see `{`,
// you have stepped into TypeScript until the matching `}`") — the parser
// finds the matching brace, nothing more; compiling the body is expr.ts's
// job (and tsc's, later). Matching must respect TS's own lexical islands —
// strings, template literals (with nested `${ }`), comments and regular
// expressions — so a brace inside them cannot end the body. A `/` is a regex
// where a value can begin and division after one, TypeScript's own rule
// (skipRegex below).
import { DeclareError, DeclareErrors } from "./errors.js";
import { Diag } from "./diagnostics.js";
import { FLAG_SPECS, flagWords, flagValue } from "./flags.js";
/** The hosts a script can be marked for (`script [ host = browser ] { … }`):
 *  code that reaches past what every host provides names the hosts it runs
 *  on. A new host is a new name here. */
export const SCRIPT_HOSTS = ["browser", "mac"];
/** A top-level `script { … }` block: free TypeScript that is not a class —
 *  models, helpers, the stateless logic shared across unrelated parts of the
 *  tree (declare-language.md §5's fourth home for code). The body is captured
 *  RAW, exactly like a `Dataset`'s literal body: the parser proves only that
 *  the braces balance; TypeScript's own checker judges the contents, and the
 *  emitter places it in the program's module scope so a constraint or handler
 *  can call what it declares. */
/** The compiler's marks in a compiled source's text: a script block's bindings
 *  return, and a method body's `super` (rewritten to `$base`). Parsing a
 *  compiled source turns them back into the fields a program carries. */
const BINDINGS_MARK = "/*$b*/";
const superOf = (body) => (body.includes("$base") ? { usesSuper: true } : {});
/** Two ship declarations as one — lists unioned, facts OR-ed. A program may
 *  state its block before or after the root, and each included class may
 *  bring its own. */
export function mergeShip(a, b) {
    if (a === undefined)
        return b;
    if (b === undefined)
        return a;
    return {
        islands: [...new Set([...a.islands, ...b.islands])],
        files: [...new Set([...a.files, ...b.files])],
        compiler: a.compiler || b.compiler,
        inspector: a.inspector || b.inspector,
    };
}
const SHIP_MEMBERS = new Set(["islands", "files", "compiler", "inspector"]);
/** Each member's words — the registry's, as on every surface. */
export const FLAG_WORDS = Object.fromEntries(FLAG_SPECS.map((s) => [s.name, flagWords(s)]));
const isDigit = (c) => c >= "0" && c <= "9";
const isIdentStart = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
const isIdentPart = (c) => isIdentStart(c) || isDigit(c);
const isHex = (c) => isDigit(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
/** A `"""…"""` text block's content, dedented like a Swift/Java text block:
 *  drop the newline right after the opening delimiter, strip the least common
 *  leading indentation from every line, and drop the final line if it holds
 *  only the closing delimiter's indentation. Source layout stays cosmetic. */
function dedent(raw) {
    let s = raw.replace(/\r\n?/g, "\n");
    if (s[0] === "\n")
        s = s.slice(1); // opening-delimiter line
    const lines = s.split("\n");
    let min = Infinity;
    for (const ln of lines) {
        if (ln.trim() === "")
            continue;
        min = Math.min(min, ln.length - ln.trimStart().length);
    }
    if (!Number.isFinite(min))
        min = 0;
    return lines.map((ln) => ln.slice(min)).join("\n").replace(/\n[ \t]*$/, "");
}
function tokenize(src) {
    const tokens = [];
    let i = 0, line = 1, col = 1;
    const here = () => ({ line, col, offset: i });
    const advance = () => {
        if (src[i] === "\n") {
            line++;
            col = 1;
        }
        else {
            col++;
        }
        i++;
    };
    // ── the `{ }` body scan: balanced braces, blind to TS except its lexical
    //    islands (strings / templates / comments), where a brace is just text.
    //    skipBraces and skipTemplate are mutually recursive because the
    //    islands nest: `{ \`a ${ { b: "}" } } c\` }` is one body. ───────────
    const skipString = (quote, at) => {
        advance(); // opening quote
        while (i < src.length && src[i] !== quote && src[i] !== "\n") {
            if (src[i] === "\\")
                advance();
            advance();
        }
        if (src[i] !== quote)
            throw new DeclareError("unterminated string in { } expression", at);
        advance(); // closing quote
    };
    const skipTemplate = (at) => {
        advance(); // opening backtick
        while (i < src.length && src[i] !== "`") {
            if (src[i] === "\\") {
                advance();
                advance();
                continue;
            }
            if (src[i] === "$" && src[i + 1] === "{") {
                advance();
                advance();
                skipBraces(at);
                continue;
            }
            advance();
        }
        if (i >= src.length)
            throw new DeclareError("unterminated template literal in { } expression", at);
        advance(); // closing backtick
    };
    // A REGEX LITERAL is a lexical island too: `/\//g` holds `//`, which is no
    // comment, and `/}/` a brace that ends nothing. A `/` starts one where a value
    // can begin — after an operator, an opening bracket, a comma, or a keyword
    // such as `return` — and is division after a value (a name, a number, a
    // closing bracket, a string, a datapath's `@`, a postfix `!` or `++`),
    // TypeScript's own rule.
    const skipRegex = (at) => {
        advance(); // opening slash
        let inClass = false;
        while (i < src.length && src[i] !== "\n") {
            const c = src[i];
            if (c === "\\") {
                advance();
                advance();
                continue;
            }
            if (c === "[")
                inClass = true;
            else if (c === "]")
                inClass = false;
            else if (c === "/" && !inClass)
                break;
            advance();
        }
        if (src[i] !== "/")
            throw new DeclareError("unterminated regular expression in { } expression", at);
        advance(); // closing slash
        while (i < src.length && /[a-z]/i.test(src[i]))
            advance(); // flags
    };
    const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
    // `@name`, a provided read (style.md Part V.3): where each one starts, so the body's text can
    // carry it as `$name`, the same length (every offset, and so every error's column, holds), a
    // name no program writes. Not `:@`, a datapath's own record.
    let SIGILS = [];
    const skipBraces = (at) => {
        // Called just inside a `{`; consumes through its matching `}`.
        let depth = 1;
        // what came last, outside comments and whitespace: decides whether a `/` is a
        // regex or division ("" — the start, or an operator; "v" — a value; a word)
        let prev = "";
        while (i < src.length && depth > 0) {
            const ch = src[i];
            if (ch === "{") {
                depth++;
                advance();
                prev = "";
            }
            else if (ch === "}") {
                depth--;
                advance();
                prev = "v";
            }
            else if (ch === '"' || ch === "'") {
                skipString(ch, at);
                prev = "v";
            }
            else if (ch === "`") {
                skipTemplate(at);
                prev = "v";
            }
            else if (ch === "/" && src[i + 1] === "/") {
                while (i < src.length && src[i] !== "\n")
                    advance();
            }
            else if (ch === "/" && src[i + 1] === "*") {
                advance();
                advance();
                while (i < src.length && !(src[i] === "*" && src[i + 1] === "/"))
                    advance();
                if (i >= src.length)
                    throw new DeclareError("unterminated comment in { } expression", at);
                advance();
                advance();
            }
            else if (ch === "/" && (prev === "" || REGEX_AFTER_WORD.has(prev))) {
                skipRegex(at);
                prev = "v";
            }
            else if (/[A-Za-z_$0-9]/.test(ch)) {
                let w = "";
                while (i < src.length && /[A-Za-z_$0-9]/.test(src[i])) {
                    w += src[i];
                    advance();
                }
                prev = REGEX_AFTER_WORD.has(w) ? w : "v";
            }
            else if (ch === "@" && src[i - 1] !== ":" && i + 1 < src.length && isIdentStart(src[i + 1])) {
                SIGILS.push(i);
                advance();
                prev = "";
            }
            else if (ch === ")" || ch === "]" || ch === "@") {
                advance();
                prev = "v";
            } // `@`: a datapath's own record (`:@`)
            // after a value, a postfix keeps it one: TypeScript's non-null `x!`, and `i++`
            else if (prev === "v" && ch === "!" && src[i + 1] !== "=")
                advance();
            else if (prev === "v" && (ch === "+" || ch === "-") && src[i + 1] === ch) {
                advance();
                advance();
            }
            else if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n")
                advance();
            else {
                advance();
                prev = "";
            }
        }
        if (depth > 0)
            throw new DeclareError("unterminated { } expression", at);
    };
    while (i < src.length) {
        const c = src[i];
        // whitespace
        if (c === " " || c === "\t" || c === "\r" || c === "\n") {
            advance();
            continue;
        }
        // line comment
        if (c === "/" && src[i + 1] === "/") {
            while (i < src.length && src[i] !== "\n")
                advance();
            continue;
        }
        // block comment — trivia like a line comment, but also the home of LITERATE
        // Markdown: a `/* … */` at the top level documents the code around it, and the
        // code viewer renders it as prose (compiler/src/highlight.ts). Skipped here so
        // it is valid anywhere a line comment is (a comment inside a `{ }` body is the
        // body scanner's job, not this).
        if (c === "/" && src[i + 1] === "*") {
            const at = here();
            advance();
            advance();
            while (i < src.length && !(src[i] === "*" && src[i + 1] === "/"))
                advance();
            if (i >= src.length)
                throw new DeclareError("unterminated block comment", at);
            advance();
            advance();
            continue;
        }
        const start = here();
        // two-way data-binding arrow (language §9, the leaf-input exception):
        // `name <-> :path`. Multi-char, so it is lexed before the single-char table.
        if (c === "<" && src[i + 1] === "-" && src[i + 2] === ">") {
            advance();
            advance();
            advance();
            tokens.push({ kind: "bindtwo", text: "<->", pos: start });
            continue;
        }
        // `=>` — a TypeScript function type's arrow, beside Declare's own `->`;
        // lexed before `=`. No Declare literal begins with `>`, so `name: T = v`
        // is untouched.
        if (c === "=" && src[i + 1] === ">") {
            advance();
            advance();
            tokens.push({ kind: "fatarrow", text: "=>", pos: start });
            continue;
        }
        // single-character punctuation
        const punct = {
            "[": "lbracket", "]": "rbracket", "(": "lparen", ")": "rparen", "=": "eq", ",": "comma", ":": "colon", ".": "dot", "*": "star", "!": "bang", "|": "pipe", "@": "at",
            "<": "lt", ">": "gt", "&": "amp",
        };
        if (punct[c]) {
            advance();
            tokens.push({ kind: punct[c], text: c, pos: start });
            continue;
        }
        // triple-quoted text block: raw, multi-line, common indentation stripped
        // (docs/system-design/text-and-markdown.md). Pleasant hand-authored Markdown without
        // `\n` noise; the language stays content-agnostic — this is just a
        // dedented RAW string (no escape processing, so Markdown's own `\` is its
        // own), and the dedent keeps source indentation cosmetic.
        if (c === '"' && src[i + 1] === '"' && src[i + 2] === '"') {
            advance();
            advance();
            advance();
            let raw = "";
            while (i < src.length && !(src[i] === '"' && src[i + 1] === '"' && src[i + 2] === '"')) {
                raw += src[i];
                advance();
            }
            if (i >= src.length)
                throw new DeclareError('unterminated text block (""")', start);
            advance();
            advance();
            advance();
            const v = dedent(raw);
            tokens.push({ kind: "string", text: v, pos: start, str: v });
            continue;
        }
        // string
        if (c === '"' || c === "'") {
            const quote = c;
            advance();
            let str = "";
            while (i < src.length && src[i] !== quote) {
                // a NEWLINE inside a quoted string is refused: multi-line text is a
                // `\"\"\"` block's job (dedented, content-agnostic), and the loose form
                // was usually an unterminated string swallowing the rest of the member
                if (src[i] === "\n") {
                    throw new DeclareError('a quoted string ends at its line — for multi-line text use a \"\"\"…\"\"\" block, or \\n for a literal newline', start);
                }
                if (src[i] === "\\") {
                    advance();
                    const e = src[i];
                    str += e === "n" ? "\n" : e === "t" ? "\t" : e; // minimal escapes
                    advance();
                }
                else {
                    str += src[i];
                    advance();
                }
            }
            if (i >= src.length)
                throw new DeclareError("unterminated string", start);
            advance(); // closing quote
            tokens.push({ kind: "string", text: str, pos: start, str });
            continue;
        }
        // `{ … }` — a constraint body: capture the raw source between the braces
        if (c === "{") {
            advance(); // the `{`
            const from = i;
            SIGILS = [];
            skipBraces(start);
            const raw = src.slice(from, i - 1);
            let str = raw;
            if (SIGILS.length > 0) {
                const cs = str.split("");
                for (const o of SIGILS)
                    cs[o - from] = "$";
                str = cs.join("");
            }
            tokens.push({ kind: "code", text: "{…}", pos: start, str, raw });
            continue;
        }
        // hash color
        if (c === "#") {
            advance();
            let hex = "";
            while (i < src.length && isHex(src[i])) {
                hex += src[i];
                advance();
            }
            tokens.push({ kind: "hexColor", text: "#" + hex, pos: start });
            continue;
        }
        // number: -?  ( 0x[hex]+ | [0-9]+ ( . [0-9]+ )?  '%'? )
        if (isDigit(c) || (c === "-" && isDigit(src[i + 1]))) {
            let text = "";
            if (c === "-") {
                text += "-";
                advance();
            }
            if (src[i] === "0" && (src[i + 1] === "x" || src[i + 1] === "X")) {
                text += "0x";
                advance();
                advance();
                let hex = "";
                while (i < src.length && isHex(src[i])) {
                    hex += src[i];
                    advance();
                }
                // the digit count survives to the checker: `0x` colors are RULED
                // 6-digit opaque, so an 8-digit form (alpha intent) can be caught
                tokens.push({ kind: "number", text: text + hex, pos: start, num: parseInt(hex, 16) * (text[0] === "-" ? -1 : 1), hex: true, hexLen: hex.length });
                continue;
            }
            while (i < src.length && isDigit(src[i])) {
                text += src[i];
                advance();
            }
            if (src[i] === "." && isDigit(src[i + 1])) {
                text += ".";
                advance();
                while (i < src.length && isDigit(src[i])) {
                    text += src[i];
                    advance();
                }
            }
            if (src[i] === "%") {
                // `%` binds to the number it follows (no space), like CSS.
                advance();
                tokens.push({ kind: "percent", text: text + "%", pos: start, num: parseFloat(text) });
                continue;
            }
            tokens.push({ kind: "number", text, pos: start, num: parseFloat(text) });
            continue;
        }
        // identifier
        if (isIdentStart(c)) {
            let name = "";
            while (i < src.length && isIdentPart(src[i])) {
                name += src[i];
                advance();
            }
            tokens.push({ kind: "ident", text: name, pos: start });
            continue;
        }
        // `?` — the NULLABLE marker on a signature type (`c: Menu?`). Only legal
        // there; anywhere else the parser reports it as the unexpected token it is.
        if (c === "?") {
            advance();
            tokens.push({ kind: "query", text: "?", pos: start });
            continue;
        }
        // `->` — the return-type marker (language §4). Inside a { } body it rides
        // the opaque code token, so it reaches the lexer only in a signature.
        if (c === "-" && src[i + 1] === ">") {
            advance();
            advance();
            tokens.push({ kind: "arrow", text: "->", pos: start });
            continue;
        }
        throw new DeclareError(`unexpected character '${c}'${c === "-" && /[A-Za-z]/.test(src[i - 1] ?? "") && /[A-Za-z]/.test(src[i + 1] ?? "") ? " — a name here is one word, its parts marked by capitals: fontSize for font-size"
            : c === "+" || c === "-" || c === "*" || c === "/" ? " — a value worked out goes in braces: { parent.width - 20 }, { \"$\" + :price }"
                : c === ";" ? " — members are separated by commas"
                    : c === "<" ? " — a view is written by its name and brackets: Text [ text = \"hello\" ]"
                        : ""}`, start);
    }
    tokens.push({ kind: "eof", text: "", pos: here() });
    return tokens;
}
// ── Parser ────────────────────────────────────────────────────────────────
/** One parser over a token stream; parse() and parseProgram() both drive it. */
class Parser {
    tokens;
    /** Recovered-through errors (the TS-ism recognition layer, E-series): a
     *  RECOGNIZED foreign production is consumed whole, its fix-naming error
     *  recorded here, and parsing continues at the member comma — so one compile
     *  reports the full list, the way check() already does. Unrecognized junk
     *  still throws immediately (blind recovery manufactures cascades). The
     *  entry points raise these as one DeclareErrors at completion. */
    errors = [];
    i = 0;
    constructor(tokens) {
        this.tokens = tokens;
    }
    peek() { return this.tokens[this.i]; }
    /** The token just consumed (the first token when none has been). */
    previous() { return this.tokens[Math.max(this.i - 1, 0)]; }
    peekAt(ahead) { return this.tokens[Math.min(this.i + ahead, this.tokens.length - 1)]; }
    next() { return this.tokens[this.i++]; }
    expect(kind, what) {
        const t = this.tokens[this.i];
        if (t.kind !== kind) {
            const err = new DeclareError(`expected ${what}, got '${t.text || t.kind}'`, t.pos);
            // a hard stop with recovered errors pending reports ALL of them
            throw this.errors.length > 0 ? new DeclareErrors([...this.errors, err]) : err;
        }
        return this.tokens[this.i++];
    }
    /** Read a type reference and return it AS WRITTEN. Two shapes (language §4):
     *  a name (`number`, `Menu`, either optionally `?`-marked), or a FUNCTION type
     *  `(params) -> Ret` — the type a method IS ("a method is a named field of
     *  function type … the `{ body }` is its value"), and therefore the type a
     *  callback parameter or a callback-holding slot needs. Before this,
     *  library/dialog.declare had to write `cb: object = null` for a slot holding
     *  a function, because `object` was the closest thing sayable.
     *
     *  The result is the written source TEXT, because that is what a written type
     *  has always been in this AST — a compound one is no different. Translating
     *  it to TypeScript is a single `->` → `=>` rewrite (scaffold.ts); validating
     *  the names inside it is the checker's job, as for every written type. */
    /** A written TYPE — a declaration's, a parameter's, a return's — as
     *  normalized text. The grammar is TypeScript's: unions and intersections,
     *  `T[]` and `T["k"]` glued to the type, generics, tuples, object types,
     *  function types (`(a: T) => R`, or Declare's own `->`), parenthesized
     *  types, string and number literal types, `keyof`/`typeof`/`readonly`. Two
     *  spellings are Declare's beside it: `T?` (= `T | null`) and `->`. The one
     *  place a type meets Declare's member syntax is a `[` after the type: glued
     *  and empty it is an array (`Window[]`), glued around a literal it is an
     *  indexed access (`Row["id"]`); with a space it opens a named child's body
     *  (`w: Window [ … ]`). A type TypeScript can write but a declaration cannot
     *  hold (a conditional type, a template literal type) is named once in a
     *  `script` block and used by name. */
    parseTypeRef(what) {
        const pos = this.peek().pos;
        return { text: this.typeUnion(what), pos };
    }
    /** `nullable`: whether a trailing `?` is taken here — a function type's
     *  return leaves it to the function (`(x: T) -> R?` is a callback that may
     *  be null), as Declare's `?` has always read. */
    typeUnion(what, nullable = true) {
        const parts = [this.typeIntersection(what)];
        while (this.peek().kind === "pipe") {
            this.next();
            parts.push(this.typeIntersection(what));
        }
        let text = parts.join(" | ");
        if (nullable && this.peek().kind === "query") {
            this.next();
            text += "?";
        }
        return text;
    }
    typeIntersection(what) {
        const parts = [this.typePostfix(what)];
        while (this.peek().kind === "amp") {
            this.next();
            parts.push(this.typePostfix(what));
        }
        return parts.join(" & ");
    }
    /** The end offset of the token just consumed, for the glued `[` tests. */
    lastEnd() {
        const t = this.tokens[this.i - 1];
        return t.pos.offset + t.text.length;
    }
    typePostfix(what) {
        let text = this.typePrimary(what);
        for (;;) {
            const prev = this.tokens[this.i - 1].kind;
            const glued = (prev === "ident" || prev === "rbracket" || prev === "rparen" || prev === "gt") && this.peek().pos.offset === this.lastEnd();
            if (!glued || this.peek().kind !== "lbracket")
                break;
            const inner = this.peekAt(1);
            if (inner.kind === "rbracket") {
                this.next();
                this.next();
                text += "[]";
                continue;
            }
            if ((inner.kind === "string" || inner.kind === "number") && this.peekAt(2).kind === "rbracket") {
                this.next();
                this.next();
                this.next();
                text += `[${inner.kind === "string" ? JSON.stringify(inner.str) : inner.text}]`;
                continue;
            }
            break; // a glued `[` around members is a named child's body
        }
        return text;
    }
    typePrimary(what) {
        const t = this.peek();
        if (t.kind === "lparen") {
            // a FUNCTION type when what follows `(` is a parameter list; else a
            // parenthesized type (`(A | B)[]`)
            const mark = this.i;
            const fn = this.tryFunctionType();
            if (fn !== null)
                return fn;
            this.i = mark;
            this.next();
            const inner = this.typeUnion(what);
            this.expect("rparen", "')'");
            return `(${inner})`;
        }
        if (t.kind === "string") {
            this.next();
            return JSON.stringify(t.str);
        }
        if (t.kind === "number") {
            this.next();
            return t.text;
        }
        if (t.kind === "lbracket") {
            // a TUPLE type
            this.next();
            const items = [];
            while (this.peek().kind !== "rbracket") {
                items.push(this.typeUnion("a tuple element type"));
                if (this.peek().kind === "comma")
                    this.next();
                else
                    break;
            }
            this.expect("rbracket", "']'");
            return `[${items.join(", ")}]`;
        }
        if (t.kind === "code") {
            // an OBJECT type — its braces are a code token, as a body's are
            this.next();
            return `{ ${t.str.trim()} }`;
        }
        const name = this.expect("ident", what);
        if (name.text === "keyof" || name.text === "typeof" || name.text === "readonly" || name.text === "unique") {
            return `${name.text} ${this.typePostfix(what)}`;
        }
        let text = name.text;
        while (this.peek().kind === "dot" && this.peekAt(1).kind === "ident") {
            this.next();
            text += "." + this.next().text;
        }
        if (this.peek().kind === "lt") {
            this.next();
            const args = [];
            while (this.peek().kind !== "gt") {
                args.push(this.typeUnion("a type argument"));
                if (this.peek().kind === "comma")
                    this.next();
                else
                    break;
            }
            this.expect("gt", "'>'");
            text += `<${args.join(", ")}>`;
        }
        return text;
    }
    /** `(a: T, b?: U) -> R` or `=> R` — or null, consuming nothing the caller
     *  keeps, when the parentheses do not hold a parameter list. A function type
     *  with no return is void, as a method's signature is. */
    tryFunctionType() {
        this.next(); // (
        const params = [];
        while (this.peek().kind !== "rparen") {
            if (this.peek().kind !== "ident")
                return null;
            let p = this.next().text;
            if (this.peek().kind === "query") {
                this.next();
                p += "?";
            }
            if (this.peek().kind === "colon") {
                this.next();
                try {
                    p += ": " + this.typeUnion("a parameter type name");
                }
                catch {
                    return null;
                }
            }
            params.push(p);
            if (this.peek().kind === "comma") {
                this.next();
                continue;
            }
            if (this.peek().kind !== "rparen")
                return null;
        }
        this.next(); // )
        let text = `(${params.join(", ")})`;
        // `-> Ret` / `=> Ret` is optional: made explicit, so every function type
        // carries a return and the TypeScript translation stays one token rewrite
        if (this.peek().kind === "arrow" || this.peek().kind === "fatarrow") {
            this.next();
            text += " -> " + this.typeUnion("a return type name", false);
        }
        else
            text += " -> void";
        return text;
    }
    /** `'class' Name ['extends' Base] '[' members ']'` — `extends` is a contextual
     *  ident. A class with no base is a View, the common case; any other base
     *  is named: `extends Node` for a class with no view, `extends Dataset` for a
     *  document, or any class of the program or the library. */
    parseClass() {
        const kw = this.expect("ident", "'class'");
        const name = this.expect("ident", "the class's name");
        let base = "View";
        let basePos = name.pos;
        const ext = this.peek();
        if (ext.kind === "ident" && ext.text === "extends") {
            this.next();
            const b = this.expect("ident", "the base class's name");
            base = b.text;
            basePos = b.pos;
        }
        // The body is an Element whose tag is the class's own name, positioned at
        // the name — the checker validates it exactly like an instance of the
        // class (once the schema is registered), with zero new machinery.
        const body = { tag: name.text, name: null, attrs: [], decls: [], methods: [], children: [], pos: name.pos };
        this.expect("lbracket", "'['");
        this.parseMembers(body);
        this.expect("rbracket", "']'");
        // `class S extends Dataset [ … ] { { … } }`: embedded data is an instance's
        // (a document is one place), never a class's
        if (this.peek().kind === "code") {
            const inst = name.text[0].toLowerCase() + name.text.slice(1);
            throw new DeclareError(`a class takes no embedded data — a { } after a class's [ ] is a data body, and data belongs to an instance: ${inst}: ${name.text} { { … } }`, this.peek().pos);
        }
        return { name: name.text, base, basePos, body, pos: kw.pos };
    }
    parseElement() {
        const tag = this.expect("ident", "a class name");
        const el = { tag: tag.text, name: null, attrs: [], decls: [], methods: [], children: [], pos: tag.pos };
        if (this.peek().kind === "lbracket") {
            this.next();
            this.parseMembers(el);
            this.expect("rbracket", "']'");
        }
        return el;
    }
    parseMembers(el) {
        while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
            let name = this.expect("ident", "a member name");
            // The contextual declaration modifier `readonly`: recognized ONLY when a
            // declaration head follows (`readonly name :`), so a member actually
            // NAMED `readonly` still parses everywhere else. A value that cascades
            // to a subtree is a `provided(…)` read.
            let readOnly = false;
            const declPos = name.pos;
            while (name.text === "readonly") {
                const nxt = this.peek();
                if (!(nxt.kind === "ident" && this.peekAt(1).kind === "colon"))
                    break;
                readOnly = true;
                name = this.next();
            }
            // E-4: `t.opacity = …` — a dotted member, reaching into a child
            // (commonly inside a State, to override a child). A member sets its OWN
            // element's attributes; name the rule, CONSUME the production, continue —
            // so the rest of the body still gets checked (recognition layer).
            if (this.peek().kind === "dot") {
                // `child.press() { … }` is the same for a method: a use site
                // overrides only the element's own methods, and saying so — rather than
                // the attribute rule and a parse error after it — names the two fixes
                let k = 0;
                while (this.peekAt(k).kind === "dot" && this.peekAt(k + 1).kind === "ident")
                    k += 2;
                const method = this.peekAt(k).kind === "lparen";
                this.errors.push(new DeclareError(method
                    ? `'${name.text}.…()' — a use site overrides this element's OWN methods, never a child's. Make '${name.text}' a class of its own whose method does it, or make this element the control that acts`
                    : `'${name.text}.…' — a member sets this element's OWN attributes, never a child's. Write the attribute on '${name.text}' itself, usually as a { } constraint reading the state or flag that drives it`, name.pos));
                while (this.peek().kind === "dot") {
                    this.next();
                    if (this.peek().kind === "ident")
                        this.next();
                }
                // the method's parameters, return type and body: consumed, so the rest of
                // the element is still checked
                if (method) {
                    while (this.peek().kind !== "code" && this.peek().kind !== "eof" && this.peek().kind !== "rbracket")
                        this.next();
                    if (this.peek().kind === "code")
                        this.next();
                }
                if (this.peek().kind === "eq") {
                    this.next();
                    this.parseLiteral();
                }
                if (this.peek().kind === "comma") {
                    this.next();
                    continue;
                }
                break;
            }
            if (this.peek().kind === "eq") {
                this.next();
                el.attrs.push({ name: name.text, value: this.parseLiteral(), pos: name.pos });
            }
            else if (this.peek().kind === "bindtwo") {
                // `value <-> place` — the shorthand for a control bound both ways: it shows
                // the place (`value = { place }`) and commits the person's change to it
                // (`commit(v) { place = v }`), lowered at parse (lowerTwoWay) so every reader
                // sees the two members. The place is a datapath (`:title`, or `{ :@[(name)] }`
                // for a field chosen by name) or a writable attribute (`app.volume`, `classroot.size`).
                this.next();
                if (this.peek().kind === "ident") {
                    const start = this.peek().pos;
                    let chain = this.next().text;
                    while (this.peek().kind === "dot") {
                        this.next();
                        if (this.peek().kind !== "ident")
                            break;
                        chain += "." + this.next().text;
                    }
                    el.attrs.push({ name: name.text, value: { kind: "code", src: chain, pos: start }, pos: name.pos, bind: "two" });
                }
                else if (this.peek().kind === "code") {
                    // a field chosen by name is a computed key — TypeScript, so in braces
                    // like any computed path: `value <-> { :@[(classroot.field)] }`
                    const t = this.next();
                    const src = t.str.trim();
                    if (!/^:@\[\(.*\)\]$/s.test(src)) {
                        this.errors.push(new DeclareError(`'${name.text} <-> { … }' takes only a field chosen by name, { :@[(name)] } — anything else in braces is a value, not a place; write '${name.text} = { … }' with a commit(v)`, t.pos));
                    }
                    else {
                        el.attrs.push({ name: name.text, value: { kind: "code", src: t.str, pos: t.pos }, pos: name.pos, bind: "two" });
                    }
                }
                else {
                    const bv = this.parseLiteral();
                    if (bv.kind !== "path") {
                        this.errors.push(new DeclareError(`'${name.text} <-> …' binds a PLACE — a datapath (${name.text} <-> :field, or { :@[(name)] } for a field chosen by name) or a writable attribute (${name.text} <-> app.${name.text})`, bv.pos));
                    }
                    else {
                        el.attrs.push({ name: name.text, value: bv, pos: name.pos, bind: "two" });
                    }
                }
            }
            else if (this.peek().kind === "colon") {
                // `name: Type …` — a declaration (R6): with `[ ]` it is a named child
                // instance; without, an attribute declaration (optionally defaulted).
                // See the header note on this rule — the parser never asks whether
                // `Type` names a class or a value type.
                this.next();
                // `v: [number, number]` — a TUPLE type, when what the brackets hold is
                // a type list and a default, a separator or the end follows it.
                let tuple = null;
                if (this.peek().kind === "lbracket") {
                    const mark = this.i;
                    try {
                        const t = this.parseTypeRef("a type");
                        const after = this.peek().kind;
                        if (after === "eq" || after === "comma" || after === "rbracket")
                            tuple = t;
                        else
                            this.i = mark;
                    }
                    catch {
                        this.i = mark;
                    }
                }
                if (tuple === null && this.peek().kind === "lbracket") {
                    // `Button: [ … ]` — a class-keyed ENTRY; the checker refuses it
                    // (no declaration admits one).
                    const child = { tag: name.text, name: null, entry: true, attrs: [], decls: [], methods: [], children: [], pos: name.pos };
                    this.next();
                    this.parseMembers(child);
                    this.expect("rbracket", "']'");
                    el.children.push(child);
                    if (this.peek().kind === "comma") {
                        this.next();
                        continue;
                    }
                    break;
                }
                const type = tuple ?? this.parseTypeRef("a type or class name");
                if (tuple === null && this.peek().kind === "lbracket") {
                    if (readOnly) {
                        throw new DeclareError(`readonly marks an attribute declaration — a child instance cannot carry it`, declPos);
                    }
                    const child = { tag: type.text, name: name.text, attrs: [], decls: [], methods: [], children: [], pos: name.pos };
                    this.next();
                    this.parseMembers(child);
                    this.expect("rbracket", "']'");
                    // `d: Dataset [ schema = [ … ] ] { …json… }` (B4): attributes AND
                    // an embedded body compose — the schema'd embedded dataset's form.
                    // Pure syntax here; the checker owns whether the tag admits a body.
                    if (this.peek().kind === "code") {
                        const body = this.next();
                        child.raw = { src: body.str, pos: body.pos };
                    }
                    el.children.push(child);
                }
                else if (this.peek().kind === "code") {
                    // `events: Dataset { …json… }` — a named child with an embedded raw
                    // body (language §9). Pure syntax here; the checker owns whether
                    // the tag admits one and whether the text is valid JSON.
                    if (readOnly) {
                        throw new DeclareError(`'readonly' marks an attribute declaration — a child instance cannot carry it`, declPos);
                    }
                    const body = this.next();
                    el.children.push({
                        tag: type.text, name: name.text, attrs: [], decls: [], methods: [], children: [],
                        raw: { src: body.str, pos: body.pos }, pos: name.pos,
                    });
                }
                else {
                    // `theme: { bg: 0xE9EAEC }` and `v: [1, 2]` are usually a VALUE written
                    // object-style; as written they declare a type with nothing in it,
                    // which TypeScript refuses as well (no initializer). Say both readings.
                    if ((type.text.startsWith("{") || type.text.startsWith("[")) && this.peek().kind !== "eq" && !type.text.endsWith("?") && !/\| (null|undefined)$/.test(type.text)) {
                        const shape = type.text.startsWith("{") ? "an object" : "a tuple";
                        throw new DeclareError(`'${name.text}: ${type.text.length > 40 ? type.text.slice(0, 37) + "…" : type.text}' declares ${shape} TYPE with no value — to set '${name.text}' to a value, write '${name.text} = ${type.text.startsWith("{") ? "{ { … } }" : "[ … ]"}'; to declare it with a type, give it one: '${name.text}: ${type.text.startsWith("{") ? "{ a: number }" : "[number, number]"} = …'`, declPos);
                    }
                    let def = null;
                    if (this.peek().kind === "eq") {
                        this.next();
                        def = this.parseLiteral();
                    }
                    // `record: Seat` — the record the `:` reads here stand on, not a member
                    if (name.text === "record" && def === null && !readOnly)
                        el.recordType = { name: type.text, pos: type.pos };
                    else
                        el.decls.push({ name: name.text, type: type.text, typePos: type.pos, def, readOnly, pos: declPos });
                }
            }
            else if (this.peek().kind === "lparen") {
                // a method — `name(p: Type, …) -> Ret { statements }` (language §4:
                // "Parameters are name-first (`h: int`) … Omit `-> Ret` for a void
                // method"). Parameter names are in scope in the body. A trailing comma
                // is legal, as everywhere in the language.
                //
                // Both these annotations were PARSED and discarded until 2026-07-28,
                // with an error (E-9) telling the author they were illegal — a
                // diagnostics pass that mistook a not-yet-built feature for a rule and
                // then defended it. They are the spec; the type is now kept.
                this.next();
                const params = [];
                while (this.peek().kind === "ident") {
                    const pname = this.next().text;
                    let ptype, ptypePos, pnullable = false;
                    // `c?: T` — TypeScript's optional parameter, the same as Declare's `c: T?`
                    // (a parameter that may be null may be omitted)
                    let optional = false;
                    if (this.peek().kind === "query") {
                        this.next();
                        optional = true;
                    }
                    if (this.peek().kind === "colon") {
                        this.next();
                        // `ident` (a name), `(` (a function type), or `"` (a literal union
                        // — the same spelling declarations and schema fields take)
                        const k = this.peek().kind;
                        if (k === "ident" || k === "lparen" || k === "string" || k === "number" || k === "lbracket" || k === "code") {
                            const tr = this.parseTypeRef("a parameter type name");
                            ptypePos = tr.pos;
                            if (tr.text.endsWith("?")) {
                                ptype = tr.text.slice(0, -1);
                                pnullable = true;
                            }
                            else
                                ptype = tr.text;
                            if (optional)
                                pnullable = true;
                        }
                        else
                            this.errors.push(new DeclareError(`'${pname}:' needs a type name — write '${pname}: number' (a primitive or a class), or drop the ':' for an untyped parameter`, this.peek().pos));
                    }
                    params.push(ptype === undefined ? { name: pname }
                        : pnullable ? { name: pname, type: ptype, typePos: ptypePos, nullable: true }
                            : { name: pname, type: ptype, typePos: ptypePos });
                    if (this.peek().kind === "comma")
                        this.next();
                    else
                        break;
                }
                this.expect("rparen", "')'");
                // The return annotation. `-> Ret` is house style (what §4 writes);
                // `: Ret` parses too — the formatter normalizes it.
                let returns, returnsPos, returnsNullable = false;
                if (this.peek().kind === "arrow" || this.peek().kind === "colon") {
                    const marker = this.next();
                    if (this.peek().kind === "ident" || this.peek().kind === "lparen" || this.peek().kind === "string") {
                        const tr = this.parseTypeRef("a return type name");
                        returnsPos = tr.pos;
                        if (tr.text.endsWith("?")) {
                            returns = tr.text.slice(0, -1);
                            returnsNullable = true;
                        }
                        else
                            returns = tr.text;
                    }
                    else
                        this.errors.push(new DeclareError(`'${marker.text}' needs a return type name — write '${name.text}(…) -> number { … }', or drop the '${marker.text}' for a method that returns nothing`, this.peek().pos));
                }
                const body = this.peek();
                if (body.kind !== "code") {
                    throw new DeclareError(`expected the method body '{ … }', got '${body.text || body.kind}'`, body.pos);
                }
                this.next();
                el.methods.push(returns === undefined
                    ? { name: name.text, params, body: body.str, pos: name.pos, bodyPos: body.pos, ...superOf(body.str) }
                    : { name: name.text, params, returns, returnsPos, returnsNullable, body: body.str, pos: name.pos, bodyPos: body.pos, ...superOf(body.str) });
            }
            else {
                // an anonymous child instance — bare `Name` or `Name [ … ]` (or the
                // raw-bodied form, for the checker to judge: data nodes need names).
                const child = { tag: name.text, name: null, attrs: [], decls: [], methods: [], children: [], pos: name.pos };
                if (this.peek().kind === "lbracket") {
                    this.next();
                    this.parseMembers(child);
                    this.expect("rbracket", "']'");
                }
                else if (this.peek().kind === "code") {
                    const body = this.next();
                    child.raw = { src: body.str, pos: body.pos };
                }
                el.children.push(child);
            }
            // Members are SEPARATED by commas (ruled 2026-07-28, reversing the
            // optional-comma stance above this line once took): the grammar could
            // delimit by idents alone, but a missing comma is nearly always an
            // editing accident — a deleted line's survivor gluing onto the next
            // member — and the formatter has always refused the comma-free form.
            // The parser now agrees. A TRAILING comma before `]` stays legal;
            // house style omits it. Recovery: report and keep parsing, so every
            // missing comma in a body is one positioned error, not a cascade.
            if (this.peek().kind === "comma") {
                this.next();
                continue;
            }
            // `class` or `schema` here begins the next top-level declaration: what is
            // missing is this body's `]`, not a comma — said once, not as a comma
            // before every word of the next declaration (Codex Venue 3, 2026-11-02)
            const kw = this.peek();
            if (kw.kind === "ident" && (kw.text === "class" || kw.text === "schema")) {
                throw new DeclareError(`${el.tag} (line ${el.pos.line}) is missing its closing ']' — a ${kw.text} is declared at the top level, so close ${el.tag} before it`, kw.pos);
            }
            if (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
                this.errors.push(new DeclareError(this.gluedMembers(), this.peek().pos));
            }
        }
    }
    /** Two members with nothing between them: a missing comma, unless the two
     *  words are another language's one (`10px`, `let count`, `function go()`). */
    gluedMembers() {
        const before = this.previous(), here = this.peek();
        const word = here.text || here.kind;
        if (before.kind === "number" && here.kind === "ident" && /^(px|em|rem|pt|vh|vw|ms|s|deg)$/.test(here.text)) {
            const n = Number(before.text), unit = here.text, written = `${before.text}${unit}`;
            const side = unit === "vh" ? "height" : "width";
            // the number to write where the unit is not already Declare's (pixels, milliseconds, degrees)
            if (unit === "vh" || unit === "vw")
                return `a number has no unit here — for ${written}, write { app.${side}${n === 100 ? "" : ` * ${n / 100}`} }`;
            if (unit === "s")
                return `a number has no unit here — a time is in milliseconds: write ${Math.round(n * 1000)}, not ${written}`;
            if (unit === "em" || unit === "rem")
                return `a number has no unit here — a size is in pixels: write ${Math.round(n * 16)}, not ${written}`;
            return `a number has no unit here — write ${before.text}, not ${written}`;
        }
        if (before.kind === "ident" && here.kind === "ident") {
            if (/^(let|const|var)$/.test(before.text))
                return `an attribute is declared by its name and type, without '${before.text}': '${word}: number = 0'`;
            if (before.text === "function")
                return `a method is declared by its name, without 'function': '${word}() { … }'`;
            if (before.text === "get")
                return `a value worked out from others is an attribute: '${word}: number = { … }', with no 'get'`;
            if (before.text === "async")
                return `a method is not marked 'async' — drop the word. A request is a DataSource, whose onLoad() runs as the reply lands`;
        }
        return `members are separated by commas — add ',' before '${word}'`;
    }
    parseLiteral() {
        const t = this.next();
        switch (t.kind) {
            case "number": return { kind: "number", value: t.num, hex: t.hex === true, hexLen: t.hexLen, pos: t.pos };
            case "percent": return { kind: "percent", value: t.num, pos: t.pos };
            case "string": return { kind: "string", value: t.str, pos: t.pos };
            case "hexColor": return { kind: "hexColor", raw: t.text, pos: t.pos };
            case "ident":
                // `Type.builder(args)` — a builder reached through its type
                // (`Gradient.linear(…)`, `VisualFilter.blur(3)`, `Easing.steps(4)`)
                let callee = t.text;
                if (this.peek().kind === "dot" && this.peekAt(1).kind === "ident" && this.peekAt(2).kind === "lparen") {
                    this.next();
                    callee = callee + "." + this.next().text;
                }
                // `Name(args)` — a builder call (`Stroke(1, #ccc)`, `Shadow(…)`, or the dotted form above).
                if (this.peek().kind === "lparen") {
                    this.next();
                    const args = [];
                    while (this.peek().kind !== "rparen" && this.peek().kind !== "eof") {
                        args.push(this.parseLiteral());
                        if (this.peek().kind === "comma")
                            this.next();
                        else
                            break;
                    }
                    this.expect("rparen", "')'");
                    return { kind: "call", name: callee, args, pos: t.pos };
                }
                // `Name[]` — an array-of-schema type expression (`schema = Task[]`,
                // a response that is a bare array of records). The suffix folds into
                // the name; the checker splits it back and resolves the schema.
                if (this.peek().kind === "lbracket" && this.peekAt(1).kind === "rbracket") {
                    this.next();
                    this.next();
                    return { kind: "ident", name: t.text + "[]", pos: t.pos };
                }
                return { kind: "ident", name: t.text, pos: t.pos };
            case "code": return { kind: "code", src: t.str, pos: t.pos };
            case "colon": return this.parsePath(t.pos);
            case "at": {
                // `@name.a.b` standing alone as a value: a provided read (style.md Part V.3), the same as
                // `{ @name.a.b }`. More than a chain of names goes in braces.
                const first = this.expect("ident", "a name after '@' (a provided value: @theme, @fontSize)");
                let src = "$" + first.text;
                while (this.peek().kind === "dot" && this.peekAt(1).kind === "ident") {
                    this.next();
                    src += "." + this.next().text;
                }
                // the body begins one past its position, as a braced one's does past its `{`
                return { kind: "code", src, pos: { line: t.pos.line, col: t.pos.col - 1, offset: t.pos.offset - 1 }, bare: true };
            }
            case "lbracket": {
                // `[ name: … ]` — a data-shape literal (B4): a field name followed by
                // a shape marker or `:` distinguishes it from a plain list at two
                // tokens of lookahead ([a, b] hits comma; [a] hits rbracket).
                if (this.peek().kind === "ident") {
                    const after = this.peekAt(1).kind;
                    if (after === "colon" || after === "query" || after === "bang" ||
                        (after === "lbracket" && this.peekAt(2).kind === "rbracket")) {
                        return { kind: "schema", shape: this.parseShapeFields(), pos: t.pos };
                    }
                }
                // `[a, b, …]` — a list literal (idents for `styles`; font names,
                // strings, and url()/local() sources for the font slots).
                const items = [];
                while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
                    items.push(this.parseLiteral());
                    if (this.peek().kind === "comma")
                        this.next();
                    else
                        break;
                }
                // a name reached through a dot (`app.gutter`) is an expression, not a
                // literal: the list goes in braces, as any value that reads something does
                const nx = this.peek();
                if ((nx.kind === "dot" || nx.kind === "lparen") && items.length > 0 && items[items.length - 1].kind === "ident")
                    throw new DeclareError(`a list written bare holds literals only, and '${items[items.length - 1].name}${nx.text}…' reads a value — write the whole list in braces: { [ … ] }`, nx.pos);
                this.expect("rbracket", "']'");
                return { kind: "list", items, pos: t.pos };
            }
            default: throw new DeclareError(t.text === "("
                ? "expected a value, got '(' — a value written bare is a literal; an expression goes in braces: { {} }, { (a + b) / 2 }"
                : `expected a value, got '${t.text || t.kind}'`, t.pos);
        }
    }
    /** The fields of a data-shape literal (B4), after the opening `[`:
     *  `name markers : (type | [ nested ])` comma-separated to the `]`.
     *  Markers, in this order when combined: `[]` (array), `?` (optional).
     *  Identity is never declared — a record's `id` field is its identity by
     *  convention (the invisible rule), so `!` refuses pointedly. */
    parseShapeFields() {
        const fields = [];
        while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
            const name = this.expect("ident", "a field name in the schema shape");
            if (this.peek().kind === "lparen") {
                throw new DeclareError(`'${name.text}(' — a schema declares shape, not behavior: no methods, no handlers. Methods live on classes; a record's derived values live in { } constraints that read its fields`, this.peek().pos);
            }
            let array = false, optional = false;
            if (this.peek().kind === "lbracket" && this.peekAt(1).kind === "rbracket") {
                this.next();
                this.next();
                array = true;
            }
            if (this.peek().kind === "query") {
                this.next();
                optional = true;
            }
            if (this.peek().kind === "bang") {
                throw new DeclareError(`'${name.text}!' — identity is never declared: a record's 'id' field IS its identity by convention (identityKey = :field overrides an unconventional name); drop the '!'`, this.peek().pos);
            }
            this.expect("colon", `':' after the shape field '${name.text}'`);
            let field;
            if (this.peek().kind === "lbracket") {
                this.next();
                const nested = this.parseShapeFields();
                field = { name: name.text, array, optional, type: null, fields: nested };
            }
            else if (this.peek().kind === "string" || this.peek().kind === "number") {
                // A LITERAL UNION — `status: "open" | "doing" | "closed"`, or of
                // numbers: `col: 0 | 1 | 2` (enum-as-int contracts). Validated by
                // membership, projected as the TS union it is. Homogeneous: all
                // strings or all numbers — a mixed union has no single field type.
                const kind = this.peek().kind;
                const tokens = [];
                for (;;) {
                    const t = this.peek();
                    if (t.kind !== kind && (t.kind === "string" || t.kind === "number")) {
                        throw new DeclareError(`a literal union is all strings or all numbers — '${name.text}' mixes them`, t.pos);
                    }
                    if (kind === "string")
                        tokens.push(this.expect("string", "a string literal in the union").str);
                    else
                        tokens.push(this.expect("number", "a number literal in the union").num);
                    if (this.peek().kind === "pipe")
                        this.next();
                    else
                        break;
                }
                field = { name: name.text, array, optional, type: kind === "string" ? "string" : "number", tokens };
            }
            else {
                const ty = this.expect("ident", "a shape field's type — string | number | boolean | any, a schema name, a literal union, or a nested [ … ]");
                if (ty.text === "string" || ty.text === "number" || ty.text === "boolean" || ty.text === "any") {
                    field = { name: name.text, array, optional, type: ty.text };
                }
                else if (/^[A-Z]/.test(ty.text)) {
                    // a NAMED schema ref (`owner: Person`) — resolved by the checker,
                    // which refuses an unknown name with the declared schemas listed
                    field = { name: name.text, array, optional, type: null, ref: ty.text, refPos: ty.pos };
                }
                else {
                    throw new DeclareError(`a shape field's type is string | number | boolean | any, a schema name (capitalized), a literal union of strings, or a nested [ … ] — not '${ty.text}'`, ty.pos);
                }
            }
            // TypeScript's spellings of the same field, beside the name-first ones:
            // `tags: string[]` is `tags[]: string`; `x: T | null` and Declare's
            // `x: T?` are a field that may be null (`x?: T`, which also admits it
            // absent — a schema checks JSON, where the two arrive alike).
            if (this.peek().kind === "lbracket" && this.peekAt(1).kind === "rbracket") {
                if (field.array) {
                    throw new DeclareError(`'${name.text}' is marked an array twice — write '${name.text}: ${field.ref ?? field.type ?? "[ … ]"}[]' or '${name.text}[]: ${field.ref ?? field.type ?? "[ … ]"}', not both (a field is one array deep)`, this.peek().pos);
                }
                this.next();
                this.next();
                field.array = true;
            }
            if (field.array && this.peek().kind === "lbracket" && this.peekAt(1).kind === "rbracket") {
                const t = field.ref ?? field.type ?? "[ … ]";
                throw new DeclareError(`'${name.text}: ${t}[][]' — a schema field is one array deep: a list of lists is a list of records ('${name.text}[]: Row', with 'schema Row [ items[]: ${t} ]'), or 'any' when the program only passes it along`, this.peek().pos);
            }
            if (this.peek().kind === "query") {
                this.next();
                field.optional = true;
            }
            while (this.peek().kind === "pipe" && this.peekAt(1).kind === "ident" && (this.peekAt(1).text === "null" || this.peekAt(1).text === "undefined")) {
                this.next();
                this.next();
                field.optional = true;
            }
            if (this.peek().kind === "pipe") {
                const shown = field.ref ?? field.type ?? "[ … ]";
                throw new DeclareError(`'${name.text}: ${shown} | …' — a schema field has one type; a union is a literal union of strings or of numbers ('status: "open" | "closed"'), or a type with null ('${name.text}: ${shown} | null')`, this.peek().pos);
            }
            if (this.peek().kind === "eq") {
                throw new DeclareError(`'${name.text} = …' — a schema field takes no default: a schema declares shape, never values. Defaults belong to attribute declarations ('name: Type = value' on a class), or to the code that builds the record`, this.peek().pos);
            }
            fields.push(field);
            if (this.peek().kind === "comma")
                this.next();
            else
                break;
        }
        this.expect("rbracket", "']' closing the schema shape");
        return fields;
    }
    /** `:field(.field)*` with selectors (B3, jsonpath-spelling.md): glued
     *  bracket groups carry the RFC 9535 v1 subset — `[2]` index (negative from
     *  the end), `[a:b]`/`[a:b:c]` slice, `[*]` wildcard (`.​*` normalizes to
     *  it), `["name"]`/`['name']` quoted name — and the empty `[]` remains the
     *  replication marker, trailing only (D4 §2: `[]` replicates, `[*]`
     *  selects). Brackets sit hard against the path (`%`-style adjacency);
     *  filters and unions refuse with their gate named. `plan` is attached
     *  exactly when the spelling used anything beyond dot-idents. */
    parsePath(pos) {
        // `:@` — the record itself (JSONPath's current node); selectors may follow
        const at = this.peek().kind === "at" ? this.next() : null;
        if (at === null && this.peek().kind === "lbracket") {
            throw new DeclareError("a list that is itself the record in force is ':@[]' — ':name[]' is a list the record holds", this.peek().pos);
        }
        const first = at ?? this.expect("ident", "a field name after ':' (or '@', the record itself)");
        let path = at !== null ? "@" : first.text;
        const plan = at !== null ? [] : [first.text];
        let planful = at !== null;
        let end = first.pos.offset + first.text.length;
        let many = false;
        for (;;) {
            const t = this.peek();
            if (t.kind === "dot") {
                this.next();
                if (this.peek().kind === "star") {
                    const st = this.next();
                    path += "[*]";
                    plan.push({ w: 1 });
                    planful = true;
                    end = st.pos.offset + 1;
                    continue;
                }
                const name = this.expect("ident", "a field name after '.' (an index is written [2])");
                path += "." + name.text;
                plan.push(name.text);
                end = name.pos.offset + name.text.length;
                continue;
            }
            if (t.kind === "lbracket" && t.pos.offset === end) {
                this.next();
                const s = this.peek();
                if (s.kind === "rbracket") {
                    this.next();
                    many = true;
                    break; // the replication marker is trailing by grammar
                }
                if (s.kind === "lparen") {
                    throw new DeclareError("a computed key [( … )] is TypeScript, so its path is written in braces — { :@[(key)] }", s.pos);
                }
                if (s.kind === "query") {
                    throw new DeclareError("filter selectors ([?…]) are not in the path subset yet — derive the subset in a Dataset [ contents = { … } ] and bind to that", s.pos);
                }
                if (s.kind === "star") {
                    this.next();
                    path += "[*]";
                    plan.push({ w: 1 });
                }
                else if (s.kind === "string") {
                    this.next();
                    path += `[${JSON.stringify(s.str)}]`;
                    plan.push(s.str);
                }
                else if (s.kind === "number" || s.kind === "colon") {
                    const readInt = () => {
                        if (this.peek().kind !== "number")
                            return null;
                        const nt = this.next();
                        if (!Number.isInteger(nt.num) || nt.hex === true)
                            throw new DeclareError("a path index is a plain integer", nt.pos);
                        return nt.num;
                    };
                    const parts = [readInt()];
                    let colons = 0;
                    while (this.peek().kind === "colon" && colons < 2) {
                        this.next();
                        colons++;
                        parts.push(readInt());
                    }
                    if (colons === 0) {
                        path += `[${parts[0]}]`;
                        plan.push({ i: parts[0] });
                    }
                    else {
                        while (parts.length < 3)
                            parts.push(null);
                        path += `[${parts.map((v) => (v === null ? "" : String(v))).join(":").replace(/:$/, "")}]`;
                        plan.push({ s: parts });
                    }
                }
                else {
                    throw new DeclareError("a path selector is [index], [start:end:step], [*], or ['name']", s.pos);
                }
                if (this.peek().kind === "comma") {
                    throw new DeclareError("union selectors ([a, b]) are not in the path subset — write separate reads, or derive the set in a Dataset [ contents = { … } ]", this.peek().pos);
                }
                const rb = this.expect("rbracket", "']' closing the path selector");
                end = rb.pos.offset + 1;
                planful = true;
                continue;
            }
            break;
        }
        return planful
            ? { kind: "path", path, many, pos, plan }
            : { kind: "path", path, many, pos };
    }
    atClass() {
        // Contextual: `class` followed by another identifier opens a class
        // declaration; a bare class happens never to be named `class` in
        // practice, and `class [ … ]` would still parse as one.
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        return t.kind === "ident" && t.text === "class" && u.kind === "ident";
    }
    /** At a `schema Name [ … ]` top-level declaration (typed data) — the same
     *  contextual-keyword rule as atClass; the `[` disambiguates from a
     *  class that happens to be named `schema`. */
    atSchemaDecl() {
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        if (t.kind !== "ident" || t.text !== "schema" || u.kind !== "ident")
            return false;
        const w = this.tokens[this.i + 2];
        // `schema Name [` opens one; `schema Name extends` is one too — mis-written,
        // and parseSchemaDecl names what a schema is not (never a bare shape error)
        return w?.kind === "lbracket" || (w?.kind === "ident" && w.text === "extends");
    }
    /** `'schema' NAME '[' shape-fields ']'` — a named data shape: ONE type,
     *  projected as a TS interface for every `{ }` body (scaffold) and
     *  enforced by the runtime wherever data crosses a boundary. The name is
     *  capitalized like a class's — one namespace of type names, so the
     *  checker refuses a schema/class collision. */
    parseSchemaDecl() {
        const kw = this.next(); // 'schema'
        const name = this.expect("ident", "the schema's name");
        if (!/^[A-Z]/.test(name.text)) {
            throw new DeclareError(`a schema's name is capitalized ('schema ${name.text[0].toUpperCase()}${name.text.slice(1)} [ … ]') — it is a type name, like a class's`, name.pos);
        }
        if (this.peek().kind === "ident" && this.peek().text === "extends") {
            throw new DeclareError(`schemas do not extend — a schema is composed by NESTING (a field typed by another schema: 'owner: Person') or by repeating the fields it shares`, this.peek().pos);
        }
        this.expect("lbracket", `'[' opening schema ${name.text}'s fields`);
        const fields = this.parseShapeFields();
        return { name: name.text, fields, pos: kw.pos };
    }
    /** At a `script { … }` block — contextual, like every other top-level
     *  keyword: the ident `script` followed by a `{ … }` body. (`script`
     *  followed by anything else is an ordinary class name.) */
    atScript() {
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        return t.kind === "ident" && t.text === "script" && u.kind === "code";
    }
    /** At a `script [ "file.ts" ]` directive — script from a FILE: the ident
     *  `script` followed by `[` (the `{` form is the inline block above). */
    atScriptFiles() {
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        return t.kind === "ident" && t.text === "script" && u.kind === "lbracket";
    }
    /** `'script' '[' ( STRING | 'host' '=' HOSTS ) ( ',' … )* ','? ']' ( '{' … '}' )?`
     *  — script files, each a quoted path relative to this file's directory, or,
     *  followed by braces, the script itself with its attributes. `host` marks
     *  code for the hosts it runs on: a name (`host = browser`) or a list
     *  (`host = [browser, mac]`). */
    parseScriptFiles() {
        const kw = this.expect("ident", "'script'");
        this.expect("lbracket", "'['");
        const refs = [];
        let hosts;
        const hostName = () => {
            const t = this.expect("ident", "a host name");
            if (!SCRIPT_HOSTS.includes(t.text)) {
                throw new DeclareError(`'${t.text}' is not a host — a script runs on ${SCRIPT_HOSTS.join(" or ")}`, t.pos);
            }
            return t.text;
        };
        while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
            const t = this.peek();
            if (t.kind === "string") {
                this.next();
                refs.push({ path: t.str, pos: t.pos });
            }
            else if (t.kind === "ident" && t.text === "host") {
                this.next();
                this.expect("eq", "'='");
                if (this.peek().kind === "lbracket") {
                    this.next();
                    const list = [];
                    while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
                        list.push(hostName());
                        if (this.peek().kind === "comma")
                            this.next();
                        else
                            break;
                    }
                    this.expect("rbracket", "']'");
                    if (list.length === 0)
                        throw new DeclareError("host = [ ] names no host — list the hosts this script runs on, or drop host to run on every host", t.pos);
                    hosts = list;
                }
                else {
                    hosts = [hostName()];
                }
            }
            else {
                throw new DeclareError("a script takes file paths and host — script [ \"helpers.ts\" ], script [ host = browser ] { … }; for inline code on every host, braces alone: script { … }", t.pos);
            }
            if (this.peek().kind === "comma")
                this.next();
            else
                break;
        }
        const rb = this.expect("rbracket", "']'");
        if (this.peek().kind === "code") {
            if (refs.length > 0) {
                throw new DeclareError("a script is from files or written here, not both — script [ \"a.ts\", host = browser ] or script [ host = browser ] { … }", refs[0].pos);
            }
            const body = this.next();
            const end = body.pos.offset + body.raw.length + 2;
            return {
                refs, span: { start: kw.pos.offset, end },
                inline: { src: body.raw, pos: kw.pos, span: { start: kw.pos.offset, end }, ...(body.raw.includes(BINDINGS_MARK) ? { compiled: true } : {}), ...(hosts ? { hosts } : {}) },
            };
        }
        if (refs.length === 0) {
            throw new DeclareError("script [ ] names no file — script [ \"helpers.ts\" ], or follow it with the code: script [ host = browser ] { … }", kw.pos);
        }
        if (hosts)
            for (const r of refs)
                r.hosts = hosts;
        return { refs, span: { start: kw.pos.offset, end: rb.pos.offset + rb.text.length } };
    }
    /** `'script' '{' … '}'` — the body is captured raw; TypeScript judges it. */
    parseScript() {
        const kw = this.next(); // 'script'
        const body = this.expect("code", "the script body '{ … }'");
        // A `code` token's `text` is the placeholder "{…}", not the source — the
        // real extent is the captured body plus its two braces, measured from the
        // opening one (the token's own position).
        const end = body.pos.offset + body.raw.length + 2;
        return { src: body.raw, pos: kw.pos, span: { start: kw.pos.offset, end }, ...(body.raw.includes(BINDINGS_MARK) ? { compiled: true } : {}) };
    }
    /** At an `include [ … ]` directive (composition.md §1) — contextual: the
     *  ident `include` followed by `[`. (`include` followed by anything else is
     *  an ordinary class name, exactly as `class`/`theme` are.) */
    atInclude() {
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        return t.kind === "ident" && t.text === "include" && u.kind === "lbracket";
    }
    /** At a `use [ … ]` directive — the dependency KEEP-LIST (composition.md §1c):
     *  contextual, the ident `use` followed by `[`. Names classes the app may
     *  construct by a name static analysis can't see (create-by-string, §8), so the
     *  build keeps them. `use` followed by anything else is an ordinary class
     *  name, exactly as `include`/`class`/`theme` are. */
    atUse() {
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        return t.kind === "ident" && t.text === "use" && u.kind === "lbracket";
    }
    /** `'use' '[' IDENT ( ',' IDENT )* ','? ']'` — the keep-list: bare class
     *  NAMES (not quoted paths — these are types, like a `class` base). A non-ident
     *  entry is a positioned error. Returns the names; the used-set folds them in. */
    parseUseDirective() {
        this.expect("ident", "'use'");
        this.expect("lbracket", "'['");
        const names = [];
        while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
            const t = this.peek();
            if (t.kind !== "ident") {
                throw new DeclareError("a use entry is a class name", t.pos);
            }
            this.next();
            names.push(t.text);
            if (this.peek().kind === "comma")
                this.next();
            else
                break;
        }
        this.expect("rbracket", "']'");
        return names;
    }
    /** `declareVersion [` — the release a file was written for (migration.md
     *  §2.1). Contextual, as `ship` and `use` are. */
    atDeclareVersion() {
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        return t.kind === "ident" && t.text === "declareVersion" && u.kind === "lbracket";
    }
    /** `'declareVersion' '[' STRING ']'` — one release, `"0.6"` or `"0.6.1"`. */
    parseDeclareVersion() {
        const at = this.expect("ident", "'declareVersion'").pos;
        this.expect("lbracket", "'['");
        const v = this.parseLiteral();
        if (v.kind !== "string" || !/^\d+\.\d+(\.\d+)?$/.test(v.value)) {
            throw new DeclareError(`declareVersion names a release in quotes — declareVersion [ "0.6" ]`, v.pos);
        }
        this.expect("rbracket", "']'");
        return { version: v.value, pos: at };
    }
    /** `ship [` at the current position — the ship declaration (see Ship).
     *  `ship` followed by anything else is an ordinary name. */
    atShip() {
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        return t.kind === "ident" && t.text === "ship" && u.kind === "lbracket";
    }
    /** `'ship' '[' ( NAME '=' VALUE ),* ']'` — a closed set of members with
     *  fixed shapes, validated HERE, positioned, so a build reads the result as
     *  plain data: `islands = ["…"]`, `files = ["…"]` (lists of quoted
     *  paths), `compiler = true`, `inspector = true`. */
    parseShip() {
        this.expect("ident", "'ship'");
        this.expect("lbracket", "'['");
        const ship = { islands: [], files: [], compiler: false, inspector: false };
        const seen = new Set();
        while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
            const t = this.peek();
            if (t.kind !== "ident" || !SHIP_MEMBERS.has(t.text)) {
                throw new DeclareError(`ship has no member '${t.text}' — islands, files, compiler, or inspector`, t.pos);
            }
            this.next();
            const name = t.text;
            if (seen.has(name))
                throw new DeclareError(`ship names '${name}' twice — one entry per member`, t.pos);
            seen.add(name);
            this.expect("eq", "'='");
            const v = this.parseLiteral();
            if (name === "islands" || name === "files") {
                if (v.kind !== "list")
                    throw new DeclareError(`ship's ${name} is a list of quoted paths — ${name} = [ "…" ]`, v.pos);
                for (const it of v.items) {
                    if (it.kind !== "string" || it.value === "") {
                        throw new DeclareError(name === "islands"
                            ? "a ship islands entry is a program name in quotes — the same name an AppIsland's `program` takes"
                            : "a ship files entry is a path in quotes, relative to the program", it.pos);
                    }
                    ship[name].push(it.value);
                }
            }
            else {
                if (v.kind !== "ident" || (v.name !== "true" && v.name !== "false")) {
                    throw new DeclareError(`ship's ${name} is true or false`, v.pos);
                }
                ship[name] = v.name === "true";
            }
            if (this.peek().kind === "comma")
                this.next();
            else
                break;
        }
        this.expect("rbracket", "']'");
        return ship;
    }
    /** `defaultFlags [` at the current position — the flags declaration (see Flags).
     *  `defaultFlags` followed by anything else is an ordinary name. */
    atFlags() {
        const t = this.tokens[this.i];
        const u = this.tokens[this.i + 1];
        return t.kind === "ident" && t.text === "defaultFlags" && u.kind === "lbracket";
    }
    /** `'defaultFlags' '[' ( NAME '=' WORD ),* ']'` — the registry's members, each a
     *  word from its own set, validated HERE so a host reads plain data. */
    parseFlags() {
        this.expect("ident", "'defaultFlags'");
        this.expect("lbracket", "'['");
        const flags = {};
        const names = Object.keys(FLAG_WORDS);
        while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
            const t = this.peek();
            if (t.kind !== "ident" || !names.includes(t.text)) {
                throw new DeclareError(`defaultFlags has no member '${t.text}' — ${names.join(", ")}`, t.pos);
            }
            this.next();
            const name = t.text;
            if (flags[name] !== undefined)
                throw new DeclareError(`defaultFlags names '${name}' twice — one entry per member`, t.pos);
            this.expect("eq", "'='");
            const v = this.parseLiteral();
            const words = FLAG_WORDS[name];
            if (v.kind !== "ident" || !words.includes(v.name)) {
                throw new DeclareError(`defaultFlags' ${name} is ${words.length > 2 ? words.slice(0, -1).join(", ") + " or " + words[words.length - 1] : words.join(" or ")}`, v.pos);
            }
            flags[name] = flagValue(FLAG_SPECS.find((s) => s.name === name), v.name);
            if (this.peek().kind === "comma")
                this.next();
            else
                break;
        }
        this.expect("rbracket", "']'");
        return flags;
    }
    /** `'include' '[' STRING ( ',' STRING )* ','? ']'` — a top-level directive
     *  whose body is Declare's list grammar restricted to quoted paths. Non-string
     *  entries are a positioned error (paths are quoted strings, no bare-token
     *  magic — composition.md §1). Returns one IncludeRef per path plus the
     *  directive's whole source span (the `include` keyword through `]`), which
     *  the source-merge excises to build a self-contained program. */
    parseIncludeDirective() {
        const kw = this.expect("ident", "'include'");
        this.expect("lbracket", "'['");
        const refs = [];
        while (this.peek().kind !== "rbracket" && this.peek().kind !== "eof") {
            const t = this.peek();
            if (t.kind !== "string") {
                throw new DeclareError("an include path is a quoted string", t.pos);
            }
            this.next();
            refs.push({ path: t.str, pos: t.pos });
            if (this.peek().kind === "comma")
                this.next();
            else
                break;
        }
        const rb = this.expect("rbracket", "']'");
        return { refs, span: { start: kw.pos.offset, end: rb.pos.offset + rb.text.length } };
    }
}
/** Parse a class fragment — one element, no class declarations. The
 *  entry tools and tests use for pieces; a whole source goes through
 *  parseProgram (which build()/render() call). */
export function parse(source) {
    const p = new Parser(tokenize(source));
    const root = p.parseElement();
    p.expect("eof", "end of input");
    if (p.errors.length > 0)
        throw new DeclareErrors(p.errors);
    lowerExists(root);
    lowerTwoWay(root);
    return root;
}
/** Parse the top-level declarations shared by a program and a library:
 *  `include` directives, class, schema and script declarations, in any order. Stops at the first token that opens none of
 *  them (the root element in a program, or eof in a library). */
function parseTopDecls(p) {
    const classes = [];
    const shapes = [];
    const includes = [];
    const includeSpans = [];
    const uses = [];
    let ship;
    let flags;
    let flagsPos;
    let declareVersion;
    const scripts = [];
    const scriptFiles = [];
    const scriptFileSpans = [];
    for (;;) {
        if (p.atInclude()) {
            const { refs, span } = p.parseIncludeDirective();
            includes.push(...refs);
            includeSpans.push(span);
        }
        else if (p.atUse())
            uses.push(...p.parseUseDirective());
        else if (p.atDeclareVersion()) {
            const v = p.parseDeclareVersion();
            if (declareVersion !== undefined)
                throw new DeclareError(ONE_DECLARE_VERSION, v.pos);
            declareVersion = v;
        }
        else if (p.atShip())
            ship = mergeShip(ship, p.parseShip());
        else if (p.atFlags()) {
            const at = p.peek().pos;
            if (flags !== undefined)
                throw new DeclareError(ONE_FLAGS, at);
            flags = p.parseFlags();
            flagsPos = at;
        }
        else if (p.atScriptFiles()) {
            const { refs, span, inline } = p.parseScriptFiles();
            if (inline)
                scripts.push(inline);
            else {
                scriptFiles.push(...refs);
                scriptFileSpans.push(span);
            }
        }
        else if (p.atScript())
            scripts.push(p.parseScript());
        else if (p.atClass())
            classes.push(p.parseClass());
        else if (p.atSchemaDecl())
            shapes.push(p.parseSchemaDecl());
        else
            break;
    }
    return { classes, shapes, includes, includeSpans, uses, ship, ...(flags === undefined ? {} : { flags, flagsPos }), ...(declareVersion === undefined ? {} : { declareVersion }), scripts, scriptFiles, scriptFileSpans };
}
export const ONE_DECLARE_VERSION = "a file says once which release it was written for, and this is a second declareVersion";
/** A program states its flags once, in whichever of its files. */
export const ONE_FLAGS = "a program has one defaultFlags block, and this is a second";
/** Parse a whole Declare source: `include`s and top-level declarations
 *  (classes, themes, style bundles), the root instance, and — ruled
 *  2026-08-06 — declarations may FOLLOW the root too, in any order. The
 *  reading convention stays declarations-first (the guide says so; the
 *  formatter never reorders), but the parser accepts the natural writing
 *  motion: a class extracted from the tree and pasted at the bottom of the
 *  file compiles. The languages Declare keeps company with (Go, Rust, Swift,
 *  Kotlin, LZX) are all order-free at the top level; the define-before-use
 *  holdouts (C, F#, XAML's StaticResource) are the resented company. */
/** Rewrite a program's positions with a line map (the compiler's LineMap:
 *  `files`, file 0 the program's own, and runs `[firstLine, count, fileIndex,
 *  firstFileLine]`), so a position names the file and line its author wrote.
 *  The offset is left as it is — it indexes the text the program was parsed
 *  from. In place; each position is rewritten once. */
export function applyLineMap(program, map) {
    const runs = map.runs;
    if (runs.length === 0)
        return;
    const seen = new WeakSet();
    const visit = (o) => {
        if (o === null || typeof o !== "object" || seen.has(o))
            return;
        seen.add(o);
        const p = o;
        if (typeof p.line === "number" && typeof p.col === "number" && typeof p.offset === "number") {
            let lo = 0, hi = runs.length - 1;
            while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (runs[mid][0] <= p.line)
                    lo = mid;
                else
                    hi = mid - 1;
            }
            const r = runs[lo];
            if (p.line >= r[0] && p.line < r[0] + r[1]) {
                p.line = r[3] + (p.line - r[0]);
                const file = map.files[r[2]];
                if (file !== "" && file !== undefined)
                    p.file = file;
            }
            return;
        }
        if (Array.isArray(o)) {
            for (const x of o)
                visit(x);
            return;
        }
        for (const k in p)
            visit(p[k]);
    };
    visit(program);
}
export function parseProgram(source) {
    const p = new Parser(tokenize(source));
    const before = parseTopDecls(p);
    const root = p.parseElement();
    const closed = p.previous();
    const after = parseTopDecls(p);
    const classes = [...before.classes, ...after.classes];
    const includes = [...before.includes, ...after.includes];
    const includeSpans = [...before.includeSpans, ...after.includeSpans];
    const uses = [...before.uses, ...after.uses];
    const ship = mergeShip(before.ship, after.ship);
    if (before.flags !== undefined && after.flags !== undefined)
        throw new DeclareError(ONE_FLAGS, after.flagsPos);
    const flags = before.flags ?? after.flags;
    const scripts = [...before.scripts, ...after.scripts];
    const scriptFiles = [...(before.scriptFiles ?? []), ...(after.scriptFiles ?? [])];
    const scriptFileSpans = [...(before.scriptFileSpans ?? []), ...(after.scriptFileSpans ?? [])];
    const shapes = [...before.shapes, ...after.shapes];
    if (before.declareVersion !== undefined && after.declareVersion !== undefined)
        throw new DeclareError(ONE_DECLARE_VERSION, after.declareVersion.pos);
    const declareVersion = before.declareVersion ?? after.declareVersion;
    // more after the top-level element: most often its body was closed early, by
    // one ']' too many inside it — so say where it closed, by that line's text
    const left = p.peek();
    if (left.kind !== "eof" && closed.kind === "rbracket" && after.classes.length + after.shapes.length + after.scripts.length === 0) {
        const from = source.lastIndexOf("\n", closed.pos.offset - 1) + 1;
        const to = source.indexOf("\n", closed.pos.offset);
        const line = source.slice(from, to < 0 ? undefined : to).trim();
        const up = left.pos.line - closed.pos.line;
        const err = new DeclareError(`expected end of input, got '${left.text || left.kind}' — the ${root.tag}'s body ended at the ']' of \`${line.length > 60 ? line.slice(0, 59) + "…" : line}\`${up > 0 ? ` (${up} line${up === 1 ? "" : "s"} up)` : ""}; if the body goes on past it, a ']' at or before it closes one bracket too many`, left.pos);
        throw p.errors.length > 0 ? new DeclareErrors([...p.errors, err]) : err;
    }
    if (closed.kind === "ident" && (left.kind === "code" || left.text === "(")) {
        throw new DeclareError(`${root.tag}'s body goes in square brackets: '${root.tag} [ … ]'`, left.pos);
    }
    p.expect("eof", "end of input");
    if (p.errors.length > 0)
        throw new DeclareErrors(p.errors);
    for (const c of classes) {
        lowerExists(c.body);
        lowerTwoWay(c.body);
    }
    lowerExists(root);
    lowerTwoWay(root);
    return { classes, shapes, includes, includeSpans, uses, ...(ship === undefined ? {} : { ship }), ...(flags === undefined ? {} : { flags }), ...(declareVersion === undefined ? {} : { declareVersion }), scripts, scriptFiles, scriptFileSpans, root };
}
/** `value <-> place` on a control: the shorthand for showing the place and committing
 *  the person's change to it — `value = { place }` (a datapath: the one-way `value =
 *  :field`) plus `commit(v) { place = v }`. Lowered at parse, as `exists` is, so the
 *  checker, the typechecker and the runtime see the two ordinary members. One place
 *  decides where a change goes: `<->` beside a `commit` of the element's own is refused. */
function lowerTwoWay(el) {
    for (const c of el.children)
        lowerTwoWay(c);
    const two = el.attrs.filter((a) => a.bind === "two");
    if (two.length === 0)
        return;
    if (two.length > 1)
        throw new DeclareError(`one control binds one value both ways — '${two[1].name} <-> …' is a second`, two[1].pos);
    const a = two[0];
    if (el.methods.some((m) => m.name === "commit")) {
        throw new DeclareError(`'${a.name} <-> …' already says where the person's change goes, and this element also declares commit(…) — keep one: the shorthand, or '${a.name} = { … }' with your own commit`, a.pos);
    }
    const v = a.value;
    if (v.kind === "path" && v.many === true)
        throw new DeclareError(`'${a.name} <-> :${v.path}[]' — a control binds one place, not a many-path`, a.pos);
    const place = v.kind === "path" ? ":" + v.path : String(v.src);
    const written = v.kind === "path" ? place : place.trim();
    el.attrs = el.attrs.map((x) => (x === a ? { name: a.name, value: a.value, pos: a.pos, shorthand: true, place: written.startsWith(":@[") ? `{ ${written} }` : written } : x));
    const body = ` ${place} = v `;
    el.methods.push({ name: "commit", params: [{ name: "v", type: "any" }], body, pos: a.pos, bodyPos: a.pos, ...superOf(body) });
}
/** `exists = { … }` on a child: the child is built while the value is true
 *  and discarded while it is false (its state goes with it). That is exactly
 *  what a `State`'s child subtree already is — instantiated INTO its owner at
 *  the state's own place, so the child keeps its position in the owner's order
 *  and layout — so the child is lowered to one: `State [ applied = <value>,
 *  <the child, without exists> ]`. The value is decided before the child
 *  exists, so it reads the owner, `classroot`, data and `app`, never the
 *  child's own attributes. Lowered at parse, so every reader — checker,
 *  typechecker, runtime — sees one tree. Idempotent. */
function lowerExists(el) {
    for (let i = 0; i < el.children.length; i++) {
        const c = el.children[i];
        lowerExists(c);
        const k = c.attrs.findIndex((a) => a.name === "exists");
        if (k < 0)
            continue;
        const ex = c.attrs[k];
        const inner = { ...c, attrs: c.attrs.filter((_, j) => j !== k) };
        el.children[i] = { tag: "State", name: null, attrs: [{ name: "applied", value: ex.value, pos: ex.pos }], decls: [], methods: [], children: [inner], pos: c.pos, existsOf: true };
    }
}
/** Parse an INCLUDED file (composition.md §1): the same top-level
 *  declarations as a program, then eof — a library declares classes, themes,
 *  and styles, never a root. A stray root element is a positioned error: an
 *  included file is a library of definitions, not an App. */
export function parseLibrary(source) {
    const p = new Parser(tokenize(source));
    const decls = parseTopDecls(p);
    if (p.peek().kind !== "eof") {
        // what is stray says what happened: a `]` with nothing open, or a member left outside its
        // class because a `]` above closed the class early — commoner than a root written in a library
        const at = p.peek().pos, rest = source.slice(at.offset);
        const member = /^([A-Za-z_]\w*)\s*(?:[:=]|\(|<->)/.exec(rest);
        // a child element after a class (a class's part, not an App) is there because a ']' above
        // closed the class early, the commoner case by far than a root written in a library
        const child = decls.classes.length > 0 ? /^([A-Z]\w*)\s*\[/.exec(rest) : null;
        throw Diag.strayRoot(rest.startsWith("]")
            ? "an extra ']' — nothing is open here, so the class it was meant to close ended earlier; remove one ']' above"
            : member !== null && !/^[A-Z]/.test(member[1])
                ? `'${member[1]}' is outside any class — a ']' above closed its class early; look for one ']' too many before it`
                : child !== null && child[1] !== "App"
                    ? `'${child[1]} [ … ]' is outside any class — a ']' above closed its class early (unbalanced ']'); look for one ']' too many before it`
                    : "an included file is a library of definitions — it declares classes, not an App/root", at);
    }
    if (p.errors.length > 0)
        throw new DeclareErrors(p.errors);
    for (const c of decls.classes) {
        lowerExists(c.body);
        lowerTwoWay(c.body);
    }
    return decls;
}
//# sourceMappingURL=parser.js.map