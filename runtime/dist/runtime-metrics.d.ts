import { Node } from "./node.js";
/** What a program reads in a report; `internals` is unpromised. The compiler
 *  declares the same shape for programs (compiler/src/scaffold.ts, RuntimeReport). */
export interface RuntimeReport {
    at: number;
    memory: {
        used: number;
        peak: number;
        reserved: number;
        views: number;
        hidden: number;
        outOfTree: number;
        outOfTreeClasses: string[];
        programs: {
            name: string;
            views: number;
            bytes: number;
        }[];
        byClass: {
            className: string;
            views: number;
            source?: string;
        }[];
        jsHeap: number | null;
    };
    growth: {
        checkpoint: string;
        what: string;
        perVisit: number;
        visits: number;
    }[];
    graphics: {
        drawings: {
            count: number;
            bytes: number;
        };
        images: {
            count: number;
            bytes: number;
        };
        layers: number | null;
        rasterCache: {
            entries: number;
            bytes: number;
            budgetScale: number;
            shrinks: number;
            paints: number;
            rasterized: number;
        } | null;
        estimated: boolean;
    };
    data: {
        datasets: number;
        records: number;
        sources: {
            count: number;
            loading: number;
            failed: number;
        };
        streams: number;
        network: {
            requests: number;
            failures: number;
            bytes: number;
            ms: number;
        };
        virtualized: {
            lists: number;
            rows: number;
        };
    };
    media: {
        audio: {
            sounds: number;
            bytes: number;
        };
        videos: number;
    };
    text: {
        faces: number;
        measures: number;
        measureMs: number;
        measureHits: number;
        cacheClears: number;
    };
    failures: {
        total: number;
        rules: number;
        handlers: number;
        fetches: number;
        last: {
            kind: string;
            where: string;
            message: string;
        } | null;
    };
    frames: {
        motion: number;
        slow: number;
        long: number;
        longest: number;
        interval: number | null;
        lastLong: {
            ms: number;
            moving: string;
        } | null;
    };
    input: {
        interactions: number | null;
        slow: number;
        worst: {
            ms: number;
            event: string;
            cause: string;
        } | null;
    } | null;
    activity: {
        animations: number;
        moving: string[];
        overlays: number;
    };
    startup: {
        path: string | null;
        compile: number | null;
        render: number | null;
        firstFrame: number | null;
    };
    environment: {
        version: string;
        build: "production" | "debug";
        renderer: "dom" | "canvas" | "gpu" | "mac" | null;
        kernel: "wasm" | "js";
        host: "web" | "mac" | "headless";
    };
    internals: Record<string, unknown>;
}
export interface RuntimeAlert {
    kind: "growth" | "longFrame" | "slowInput" | "failure";
    message: string;
    value: number;
}
/** The page's report, for the page API (declare-boot.js runtimeMetrics) and the
 *  inspect bridge: every program on the page. */
export declare function pageReport(): RuntimeReport;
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
