type Stats = Record<string, unknown>;
/** Run the workload; answers the worker's timing for each part. */
export declare function run(): Promise<Record<string, Stats>>;
export {};
