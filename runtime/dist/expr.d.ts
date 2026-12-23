export declare function setBodyServices(services: Record<string, unknown>): void;
/** More services, beside the ones in scope (a tool's: the Inspector's `Inspect`, provided as its
 *  program boots — bodies compiled from then on have it). */
export declare function addBodyServices(services: Record<string, unknown>): void;
/** The names every body has in scope from the runtime (the prelude's list) —
 *  what a build that precompiles bodies (declarec) must put in scope too. */
export declare function bodyScopeNames(): string[];
type PreMake = ($d: Record<string, unknown>, $s: Record<string, unknown>) => readonly unknown[];
export declare function providePrecompiled(make: PreMake, scripts: readonly (($d: Record<string, unknown>) => unknown)[]): void;
/** A body that names `Keyboard` runs as the keyboard's CALLER: while it runs,
 *  `Keyboard.isDown` knows which node is asking — the program it answers for, and
 *  the view that claims the key (keys.ts). Only these bodies pay for it. */
export declare function askingKeys<F extends (this: unknown, ...args: never[]) => unknown>(fn: F): F;
/** Run `build` with `scope` as the active script scope. */
/** The script scope bodies compile against now (a lowering that runs later re-enters it). */
export declare function currentScriptScope(): Record<string, unknown>;
export declare function withScriptScope<T>(scope: Record<string, unknown>, build: () => T): T;
/** Evaluate one compiled `script { … }` body, returning the bindings it
 *  declares. The compiler appended the `return { … }` that makes this possible
 *  (there is no way to enumerate a function's scope from outside it). A script
 *  shares the bodies' runtime scope (`$d`: the value constructors,
 *  `colorWithAlpha`, `measureText`, the services), as the checker's prelude
 *  says it does; the block runs one function in, so its own declarations
 *  shadow those names rather than collide with them. */
export declare function evalScript(js: string): Record<string, unknown>;
/** The builders' names in body scope (`Stroke`, `Gradient`, …): known to the
 *  compile layer as globals a body may name. */
export declare const CONSTRUCTOR_NAMES: readonly string[];
/** A compiled body. Called with `this` bound to the owning node and its
 *  parent and classroot as arguments, so all three scope nouns resolve
 *  naturally. */
export type ExprFn = (this: unknown, parent: unknown, classroot: unknown) => unknown;
/** A compiled body's NAME for a stack: `//# sourceURL=` on its function, so a
 *  frame reads `declare/Form.showProblems@library/form.declare:295` instead of
 *  an anonymous `eval (:6:16)` — what a page error names a program by. Bodies
 *  are memoized by their text, so identical text shares the first site's name. */
export declare function bodyLabel(owner: string, member: string, pos?: {
    line: number;
    file?: string;
} | null): string;
/** A formula typed while the program runs (the Inspector's), which carries no facts: what it names is
 *  read from its text. */
export declare function compileTyped(src: string): {
    fn: ExprFn;
} | {
    error: string;
};
export declare function compileExpr(src: string, label?: string): {
    fn: ExprFn;
} | {
    error: string;
};
/** Check-time body-SYNTAX validation, injectable (2026-07-13): bodies are
 *  authored as TypeScript — the compile front-end type-checks them and strips
 *  the type-level syntax before emission (compiler strip-types.ts) — so at
 *  check time the gate must accept TS. The compiler installs a ts-parser
 *  validator here (both hosts carry `typescript`); the runtime-only path
 *  (build() with no compiler) keeps the JS `Function` gate below — its
 *  callers hand it plain-JS bodies by contract. The validator receives the
 *  DATAPATH-REWRITTEN text (islands are neither JS nor TS). */
export type BodySyntaxValidator = (src: string, expression: boolean) => string | null;
export declare function setBodySyntaxValidator(v: BodySyntaxValidator): void;
/** Check `src` as an expression body — the injected TS validator when the
 *  compiler is present, else the JS gate. Returns the error fragment or null. */
export declare function validateExpr(src: string, slot?: string): string | null;
export declare function validateBody(params: readonly string[], src: string): string | null;
/** A compiled method body: `this` = the owning node, `parent` its view-tree
 *  parent, `classroot` its enclosing class instance, then the declared
 *  parameters. */
/** `base` is the `$base` object — what `super` reaches from this body: the
 *  nearest providers of every method name BELOW it in the class chain
 *  (instantiate.ts installs one snapshot per body). The compiler rewrites
 *  `super.name(…)` to `$base.name(…)` (compile.ts, the super rule). */
export type BodyFn = (this: unknown, parent: unknown, classroot: unknown, base: object, ...args: unknown[]) => unknown;
/** Compile a method member's *statement* body (R5) — the same seam as
 *  compileExpr, statement-shaped: no `return (…)` wrapping, so bodies hold
 *  ordinary TS statements and may `return` a value themselves. Parameter
 *  names precede the body in the Function signature, so they are in scope
 *  exactly as language §4 promises ("their names are in scope in the body").
 *  Scope rules and the replacement plan are compileExpr's, unchanged. The
 *  error fragment matches the compileExpr pattern for callers to prefix. */
export declare function compileBody(params: readonly string[], src: string, label?: string): {
    fn: BodyFn;
} | {
    error: string;
};
export {};
