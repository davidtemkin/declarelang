import type { Node } from "./view-types.js";
import type { View } from "./view-types.js";
import { type Where } from "./errors.js";
export interface BootCheckOptions {
    /** The window is a touch device: targets too small for a finger are said. */
    touch?: boolean;
    /** Text is measured for real (a browser): the checks that rest on it run. */
    realText?: boolean;
    /** The program's own classes (not the library's), to say which were never built. */
    classes?: readonly string[];
    /** Hand each unloaded DataSource with a schema a sample of it, as a fetch would. */
    feed?: boolean;
    queries?: {
        reads?: readonly string[];
        outline?: string | true | null;
        semantics?: string | true | null;
    } | null;
    /** Every string the program and the library write as a literal (data in a
     *  Dataset's literal records left out): a control's label cut short is a
     *  finding only when it is one of these, the author's own words, and never
     *  when it shows data, whose length nobody chose. */
    authorText?: readonly string[];
    /** Controls already reported, by `flagged` key: a check asked again (a state a
     *  script reached) names only what it finds new. */
    skip?: readonly string[];
}
export interface BootCheckRecord {
    nodes: number;
    notes: string[];
    layout: string[];
    /** Faults, not judgements — a view whose size nothing decides, or only its
     *  padding with its children hanging outside: they fail the rung that finds them. */
    faults: string[];
    /** The program's classes with no instance standing now… */
    unbuilt: string[];
    /** …and of those, the ones never constructed at all in this page. */
    neverBuilt: string[];
    answers: string[];
    samples: {
        source: string;
        value: unknown;
    }[];
    /** The controls this check reported, as keys a later check `skip`s. */
    flagged: string[];
}
/** What the checks read of a runtime (the object model's in boot-check.ts; the engine's in
 *  engine/bridge.ts). */
export interface CheckRuntime {
    isView(v: unknown): v is View;
    /** Is it of the class named (its own, or one it extends)? */
    isA(v: object, name: string): boolean;
    /** Was the attribute written (declared, or by script), not computed? */
    isSet(v: Node, attr: string): boolean;
    /** Is it a share of the parent's size (`50%`)? */
    percentOwned(v: Node, attr: string): boolean;
    /** What computes the attribute, or null: its source, where, what arranged it. */
    ownerOf(v: Node, attr: string): {
        isAutoExtent?: boolean;
        source?: string | null;
        sourcePos?: Where | null;
        arrangedBy?: string | null;
    } | null;
    setBound(v: Node, attr: string, value: unknown): void;
    inColumns(v: View): boolean;
    judgeEmpty(app: View, fresh: (key: string) => boolean): string[];
    constructedClassNames(): Iterable<string>;
    isDataSource(n: Node): boolean;
    pinsToFrame(v: View): boolean;
    endAnchored(v: View, axis: "x" | "y"): boolean;
}
export declare function bootCheckWith(rt: CheckRuntime, app: Node, opts?: BootCheckOptions): BootCheckRecord;
