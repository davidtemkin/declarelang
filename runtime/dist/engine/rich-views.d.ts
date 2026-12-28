import type { RichNode, SlotBox } from "../backend.js";
/** A view to make: its class, its values, its children. */
export interface ViewDesc {
    tag: "View" | "Text";
    props: Record<string, unknown>;
    kids?: ViewDesc[];
    href?: string;
}
/** The document laid out at `width`: its views, its height, its first baseline (null: it opens
 *  with structure), the right edge of its widest line, the lines it holds, its headings' tops, and
 *  whether `keep` left anything out. */
export interface LaidDoc {
    views: ViewDesc[];
    height: number;
    firstBaseline: number | null;
    widest: number;
    lines: number;
    anchors: Map<string, number>;
    cut: boolean;
    tail?: {
        view: ViewDesc;
        room: number;
    };
    flowed?: boolean;
    slots: Record<string, SlotBox>;
}
/** Lay `nodes` out at `width`; `keep` lines at most (0: all). */
export declare function layoutDoc(nodes: readonly RichNode[], width: number, keep?: number, rtl?: boolean): LaidDoc;
