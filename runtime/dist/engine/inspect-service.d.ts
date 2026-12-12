import { type EvalResult } from "../evaluate-core.js";
type Origin = () => {
    x: number;
    y: number;
};
/** Name the subject (an engine program's root object), and where it sits in the Inspector's frame. */
export declare function setEngineInspectionTarget(app: object | null, origin?: Origin): void;
export interface TreeRow {
    path: string;
    name: string;
    kind: string;
    depth: number;
    hasKids: boolean;
    visible: boolean;
    constrained: boolean;
    motion: boolean;
}
/** A value one level open (main's expandValue): a record's fields, a list's members, a view by name. */
type Slice = {
    kind: string;
    text: string;
    rows?: {
        key: string;
        text: string;
        kind: string;
        open: boolean;
    }[];
};
export declare const EngineInspect: {
    ready: () => boolean;
    /** Flattened tree rows honouring the caller's open set — memoised on their content: the same
     *  rows answer the identical array, so the list over them does not rebuild. */
    rows: (open: Record<string, boolean>) => TreeRow[];
    node: (path: string) => unknown;
    kindOf: (path: string) => string;
    slots: (path: string) => unknown;
    explain: (path: string, attr: string) => unknown;
    /** The current value of one of a rule's read paths, resolved against the node. */
    depValue: (path: string, readPath: string) => string;
    /** Does a read path name a view? Then the Why pane can offer to outline it. */
    depTargetPath: (path: string, readPath: string) => string;
    expand: (path: string, attr: string, trail: readonly string[]) => Slice;
    dependents: (_attr: string) => unknown[];
    rect: (path: string) => {
        x: number;
        y: number;
        width: number;
        height: number;
    } | null;
    at: (x: number, y: number) => string;
    explainHit: (x: number, y: number, pierce?: boolean) => unknown;
    stats: () => unknown;
    /** The wake trace, read against the subject. */
    trace: {
        start: (cap?: number) => void;
        stop: () => void;
        clear: () => void;
        active: () => boolean;
        read: () => unknown;
        text: () => string;
    };
    /** The profiler, recording the subject's turns (after the settle the press opens, so the
     *  Inspector's own answer to it is not recorded); `stop` answers the report as text. */
    profile: {
        start: (why?: boolean) => void;
        stop: () => string;
        active: () => boolean;
    };
    hasData: (path: string) => boolean;
    dataKeys: (path: string) => string[];
    dataRows: (path: string) => {
        key: string;
        text: string;
        kind: string;
        open: boolean;
    }[];
    dataPreview: (path: string) => string;
    evaluate: (path: string, src: string) => EvalResult;
    readonly clock: unknown;
};
export {};
