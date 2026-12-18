import { type Handle } from "./store.js";
import type { Template } from "./template.js";
export interface Plan {
    /** "pending": the leader has run, nobody has asked yet; "shared"; "own": each instance its own. */
    state: "pending" | "shared" | "own";
    rule: number;
    leader: Handle;
    attr: string;
    /** Instances of the template that run the rule themselves (the leader is not among them). */
    own: Set<Handle>;
    /** Bind this rule for `h` (as its own): the plan's fault, and a new leader. */
    bindOwn: (h: Handle) => number;
    /** The template's entry in its list: its instances, and the plan's key there. */
    home: TemplatePlans;
    key: string;
    /** Its leader was discarded and its hand-on waits for the settle's close (leaderGone): nothing
     *  follows it meanwhile — the leader's handle may be given to another view before then. */
    orphan?: boolean;
}
interface TemplatePlans {
    instances: Handle[];
    plans: Map<string, Plan>;
    children: Map<Template, TemplatePlans>;
    id: number;
}
declare let ownerOfBlockCell: (cell: number) => Handle;
declare let attrCell: (h: Handle, attr: string) => number;
declare let landSide: (h: Handle, attr: string, v: unknown) => void;
declare let valueOf: (h: Handle, attr: string) => unknown;
export declare function providePlanAccess(owner: typeof ownerOfBlockCell, cell: typeof attrCell, side: typeof landSide, read: typeof valueOf): void;
/** Build one row of `list`: every handle made inside `make` is marked as in that row. */
export declare function asRow<T>(list: Handle, make: () => T): T;
/** A handle was made (build.ts make): marked as in the row being built, if one is, and counted
 *  among its slot's instances in that list. */
export declare function noteMade(h: Handle): void;
/** Is `h` in a row of some list? */
export declare function inARow(h: Handle): boolean;
/** The rule `h` takes `attr` from, shared by its list's rows (a shared plan it follows), or -1. */
export declare function sharedRuleOf(h: Handle, attr: string): number;
/** `h`'s `attr` was written (values.ts: a write, or a rule's landing): in a row, each shared plan whose
 *  rule read it there leaves that row — its instance in the row runs the rule itself. A WRITE in the
 *  LEADER's row (`written`: a script, an animator — not a rule landing, which is every row's answer)
 *  makes what the leader's rule read its own row's: its answer is no longer every row's, so every
 *  row takes a rule of its own (a Spring moving one row's `mag`, the rest still at rest). */
export declare function rowWrote(h: Handle, attr: string, written?: boolean): void;
export declare function provideStateBuilt(f: (h: Handle) => readonly Handle[]): void;
/** The plan for `h`'s rule `key` (a template rule's index, or a class rule's attribute), or null
 *  when there is none yet (`h` will lead). Asking decides a pending plan. `h` must be in a row. */
export declare function planFor(h: Handle, key: string): Plan | null;
/** `h` leads the plan for `key` with its rule (pending until another instance asks). */
export declare function lead(h: Handle, key: string, rule: number, attr: string, bindOwn: (h: Handle) => number): void;
/** `h` follows a shared plan: it takes the leader's value now (and every later one: landedRule). */
/** `h` follows plan `p`: it takes the leader's value (planFor gives no plan whose leader is gone). */
export declare function follow(h: Handle, p: Plan): void;
export declare function provideRunDue(f: (id: number) => void): void;
/** Rule `id` computed `n` (rules.ts; for a block attribute, the number the kernel will store — null
 *  through its body-null byte): a shared plan's followers take it. */
export declare function landedRule(id: number, n: number): void;
export declare function planOfRule(id: number): Plan | undefined;
/** The rules `h` takes its values from: the shared plans it follows, each led by another row. */
export declare function followedRules(h: Handle): number[];
/** Has script written `h`'s `attr`? (tooling: what a node holds of its own) */
export declare const scriptHasWritten: (h: Handle, attr: string) => boolean;
/** Arm `row` (afresh: a re-pointed row starts untouched). */
export declare function armRow(row: Handle): void;
export declare const rowTouched: (row: Handle) => boolean;
export declare function scriptWrote(h: Handle, attr: string): void;
/** The slot's entry in the list `h` is a row's view of (what a row's views share by), or null:
 *  `h` is in no row. */
export declare function rowHomeOf(h: Handle): object | null;
/** The row `h` is in (-1: none). */
export declare const rowOf: (h: Handle) => Handle;
/** Did rule `id`, run for `h`, read nothing of `h`'s own row (every row would answer the same)? */
export declare function readsNothingOfRow(id: number, h: Handle): boolean;
export declare function onRowChanged(f: ((row: Handle) => void) | null): void;
/** Has script written `h`'s `attr`? */
export declare function wroteByScript(h: Handle, attr: string): boolean;
/** `h` wrote its own `attr` (values.ts write): it no longer follows that attribute's plan. */
export declare function wroteOwn(h: Handle, attr: string): void;
/** A leader's rule is going with it (rules.ts dropRules): its plan passes to another instance that
 *  follows it, which binds the rule; with none, the plan is dropped (the next row leads afresh). */
export declare function leaderGone(rule: number): void;
export declare function provideShareAudit(answer: (rule: number, key: string, h: Handle) => unknown, label: (h: Handle) => string): void;
export {};
