import type { Motion } from "./animate.js";
/** A view, as these values hold one (checked by shape: this module sits below view.ts). */
type View = {
    readonly $surface: unknown;
};
export type Edge = "top" | "bottom" | "left" | "right";
export type Axis = "x" | "y";
/** What `Scroll.passage(v)` describes: v's trip through its pane. */
export interface Passage {
    readonly kind: "passage";
    readonly view: View;
    readonly axis: Axis | null;
}
export interface Entry {
    readonly key: number | "end";
    readonly values: Readonly<Record<string, number>>;
    readonly easing: Motion | null;
}
export type ScrollValue = {
    readonly kind: "follows";
} | {
    readonly kind: "ignores";
    readonly onTop: boolean;
} | {
    readonly kind: "stays";
    readonly edge: Edge;
    readonly within: View | null;
    readonly inset: number;
    readonly onTop: boolean;
} | {
    readonly kind: "changes";
    readonly keyed: "scrollY" | "scrollX" | "progress";
    readonly entries: readonly Entry[];
    readonly of: View | null;
    readonly over: Passage | readonly [number, number] | null;
};
/** The `Scroll` builders, in scope in every `{ }` body (expr.ts). */
export declare const ScrollBuilders: Readonly<{
    follows: ScrollValue;
    ignores(options?: unknown): ScrollValue;
    stays(edge: unknown, options?: unknown): ScrollValue;
    changes(entries: unknown, options?: unknown): ScrollValue;
    passage(v: unknown, axis?: unknown): Passage;
}>;
export {};
