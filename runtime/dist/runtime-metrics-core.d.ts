/** What a report reads of a runtime (the object model's in runtime-metrics.ts; the engine's in
 *  classes/runtime-metrics.ts): its programs, the bytes each holds, its trees walked, the views
 *  left in none, and what is moving, named. */
export interface MetricsRuntime {
    usedBytes(owner: number): number;
    walk(owner: number): Walked;
    viewsInNoTree(w: Walked): object[];
    programs(): {
        owner: number;
        name: string;
    }[];
    holdings(owner: number): {
        cells: number;
        rules: number;
        views: number;
    };
    startedAt(owner: number): number | undefined;
    pools(): {
        slotBlockCells: number;
        dataCells: number;
    };
    movingNames(tickers: readonly unknown[]): string[];
}
export declare function useMetricsRuntime(rt: MetricsRuntime, owns?: boolean): void;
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
/** The live trees of the programs a report covers, walked once: views per
 *  class and how many the walk reached, and the nodes the report counts by
 *  kind — images, videos, datasets and sources, virtualized rows. Classes are
 *  recognized by name (declare-name.ts), so a build need not carry them. */
export interface Walked {
    byClass: Map<Function, number>;
    reached: number;
    hidden: number;
    seen: Set<object>;
    images: {
        count: number;
        bytes: number;
    };
    videos: number;
    datasets: number;
    records: number;
    sources: {
        count: number;
        loading: number;
        failed: number;
    };
    virtualRows: number;
    virtualLists: number;
    overlays: number;
}
/** The records a dataset holds: the elements of the arrays in its value, to two
 *  levels (a list of records, or a record of lists). Array lengths only — a
 *  million issues are counted without being looked at. */
export declare function recordsIn(v: unknown, depth?: number): number;
/** The members a program declared (`RuntimeMetrics [ … ]`), by owner: each hears the alerts. */
export interface MetricsMember {
    $alert(a: RuntimeAlert): void;
}
export declare function addMetricsMember(owner: number, m: MetricsMember): void;
export declare function removeMetricsMember(owner: number, m: MetricsMember): void;
export declare function record(owner: number, name: string): void;
/** A report reads every live tree; it is read untracked, so a { } that asks for
 *  one does not come to depend on everything in it (a constraint that wants it
 *  kept current reads the member's `report` fact, which refreshes on its tick). */
export declare function reportFor(owner: number): RuntimeReport;
/** Start measuring input, once: the first report, checkpoint or member. */
export declare function startMeasuring(): void;
/** The page's report, for the page API (declare-boot.js runtimeMetrics) and the
 *  inspect bridge: every program on the page. */
export declare function pageReport(): RuntimeReport;
/** `RuntimeMetrics` as every body has it in scope: the page's report, and a checkpoint. */
export declare const RuntimeMetricsService: {
    /** The page's report, as of now: every program on it. */
    report(): RuntimeReport;
    /** Name a state the page returns to: what is live is recorded once this settle has finished,
     *  and compared with the last return to the same name. */
    checkpoint(name: string): void;
};
