import { Node } from "./node.js";
import { type RuntimeReport, type RuntimeAlert } from "./runtime-metrics-core.js";
export { pageReport, type RuntimeReport, type RuntimeAlert } from "./runtime-metrics-core.js";
export declare class RuntimeMetrics extends Node {
    #private;
    /** How often `report` refreshes while something reads it, in milliseconds. */
    tick: number;
    report: RuntimeReport;
    /** The page's report, as of now: every program on it, the ones it hosts
     *  listed in `memory.programs`. (A member reports on its own program.) */
    static report(): RuntimeReport;
    /** Name a state the page returns to: what is live is recorded once this
     *  settle has finished, and compared with the last return to the same name. */
    static checkpoint(name: string): void;
    constructor();
    /** Construction-complete (instantiate.ts): the fact stands from the first settle. */
    $autoStart(): void;
    /** @internal Something happened (record above, and the other areas' counters). */
    $alert(a: RuntimeAlert): void;
}
