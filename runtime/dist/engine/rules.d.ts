import { type Handle } from "./store.js";
import { type OverrideSpec, type RuleSpec } from "./template.js";
/** A read of `h`'s `attr` (values.ts): its rule's first run, if it is still due. */
export declare function runDue(h: Handle, attr: string): void;
/** A waiting view shown for the first time: its own rules nothing has read yet run now. */
export declare function runDueOf(h: Handle): void;
/** A program's formula, run for the first time as its view is built (not inside a settle): a throw
 *  is contained as a settle contains it — the attribute keeps its value, the build goes on. */
export declare function firstRun(id: number): void;
export declare function provideWaits(f: (h: Handle) => boolean): void;
/** `h` is built: its held formulas bound and run, now that what they read is there. */
export declare function bindHeldRules(h: Handle): void;
/** Bind the rules of every instance a build made, then run each once, in order — unless a read ran
 *  it first (runDue). */
export declare function bindAll(made: readonly Handle[], first?: () => void): void;
/** An engine rule of the runtime's own on `h` (a list's reconcile, a datapath's record): `run` is
 *  called whenever what it read changes, and lands nothing (it writes what it computes itself).
 *  Run once now. Dropped with `h`'s other rules. `what`: what the tools call it, after its owner's
 *  class (`View.datapath`). */
export declare function addInternalRule(h: Handle, run: () => void, now?: boolean, what?: string): number;
/** A class's own rule for `attr` on `h` (a Text's measured width): `compute(h)` lands in the
 *  attribute as a template's rule does. `yielding`: a default anything else that sets the
 *  attribute replaces. Run once now. */
/** Per template, the attributes its class's rules compute (what a first show must write: build.ts). */
export declare const CLASS_RULE_ATTRS: WeakMap<object, Set<string>>;
export declare function addClassRule(h: Handle, attr: string, compute: (h: Handle) => unknown, yielding?: boolean): number;
export declare function ruleYields(id: number): boolean;
/** The rules that compute `h`'s `attr`, the latest bound first (a State's over what it stands over), held or not. */
export declare function rulesOf(h: Handle, attr: string): readonly number[];
/** The first of them that nothing stands in for, or -1. */
export declare function ruleSetting(h: Handle, attr: string): number;
/** Does `h` say itself that it paints in another layer (an overlay does)? One a motion has put there
 *  for its run, a photo flying above every clip, is still part of the view it belongs to. */
export declare const ownLayer: (h: Handle) => boolean;
/** The view `h` goes with, when that one is leaving (engine/exit.ts), and is reached with, by a press
 *  or the focus: the one it says it paints in, else its parent. */
export declare const goesWith: (h: Handle) => Handle;
/** The template rule `id` runs, or null (a class's or an internal rule). */
export declare const ruleSpecOf: (id: number) => RuleSpec | null;
/** Bind a State's override on `h` and run it: a body as `h`'s with `scope` its classroot, or a
 *  percentage or alignment as `h`'s own would be. */
export declare function bindOverride(h: Handle, o: OverrideSpec, scope: Handle): number;
/** The rule of `h`'s that computes `attr` (a template's or its class's), or -1. */
export declare function ruleComputing(h: Handle, attr: string): number;
/** Every rule of `h`'s (a template's, its class's, its internal ones). */
export declare function allRulesOf(h: Handle): number[];
/** What an internal rule is for, where it says ("datapath"). */
export declare const ruleWhat: (id: number) => string | null;
/** Does any of `cells` follow one of `driven`: is it one, or computed by a rule that reads one,
 *  however far back? The walk goes from a cell to the attribute it holds and the rule computing it
 *  (the kernel does not know an engine rule's cell as its own), or to the kernel's owner. */
export declare function followsDriven(cells: readonly number[], driven: ReadonlySet<number>): boolean;
/** Retire one rule of its instance's: disposed, and out of the instance's list (the kernel may hand
 *  its id to another rule). */
export declare function retireRule(id: number): void;
/** Drop `h`'s rules (its discard). */
export declare function dropRules(h: Handle): void;
/** …and did it read its own view's content? */
export declare const readContentLast: (id: number) => boolean;
export declare const readParentLast: (id: number) => boolean;
/** `h`'s content size `size` was read: by its own size rule, that rule now reads its content. */
export declare function noteContentRead(h: Handle, size: string): void;
export declare const branchCellOf: (h: Handle) => number;
/** The cell `h`'s size rules' branch turns touch (tracked by what asks which way they went). */
export declare function sizeBranchCell(h: Handle): number;
export declare const runningRule: () => number;
export declare function noteLateRow(row: Handle): void;
export declare function nameNativeRule(id: number, h: Handle, what: string): void;
export declare function nameRule(id: number, name: () => string): void;
/** A rule's name for diagnostics (the view and what it computes). */
export declare const describeRule: (id: number) => string;
/** A side value landed by a rule: stored, what it decides
 *  with it set (a padding's totals), its readers woken, its host write queued. */
export declare function landSide(h: Handle, attr: string, v: unknown): void;
/** `h`'s `attr` changed outside the kernel's landing (a side value): its host write at the settle's
 *  close. */
export declare function putLater(h: Handle, attr: string): void;
/** What computes rule `id` (tooling: explain): its spec where a template's, else the attribute a
 *  class's own rule computes (`classRule`), and whether it was bound at run time (`live`). */
export declare function ruleInfo(id: number): {
    spec: RuleSpec | null;
    classRule: string | null;
    live: boolean;
    h: Handle;
    internal: boolean;
    what: string | null;
    label: string | null;
};
export declare function markLive(id: number): void;
type Overrides = (view: Handle, attr: string, applied: (s: Handle) => boolean) => {
    kind: "override";
    o: OverrideSpec;
    scope: Handle;
} | {
    kind: "base";
    rule: number;
    value: unknown;
} | undefined;
/** classes/state.ts: what its States will make of an attribute. */
export declare function provideOverrides(f: Overrides): void;
export declare function behind(id: number, depth?: number): boolean;
/** A request about to be sent (data.ts fetch): its address and body as the handler's writes make them. */
export declare function pullHeldNow(h: Handle): void;
/** A provided value read in a handler after its writes: its provider's rule, when behind, now
 *  (build.ts hands this to provide.ts). */
export declare function freshenForRead(id: number): void;
export {};
