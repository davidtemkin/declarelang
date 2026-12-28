import type { Axis } from "./scroll-value.js";
import { type Handle } from "./engine/store.js";
/** The nearest pane above `h` scrolling along `axis` (the App's page included). */
export declare function paneOf(h: Handle, axis: Axis): Handle;
/** A pane or a passage, as a surface reads it: whether it is the App (it has a parent), and its
 *  surface (the renderer's object, or the DOM element it is). */
export interface PlanPane {
    readonly parent: object | null;
    readonly $surface: unknown;
}
/** A plan the surface runs as its pane scrolls. Positions are the pane's scroll offsets along
 *  `axis`; between `from` and `to` the sampled values blend in a straight line; outside, the end
 *  values hold. */
export type ScrollPlan = {
    readonly kind: "stay";
    readonly pane: PlanPane;
    readonly axis: Axis;
    readonly from: number;
    readonly to: number;
    readonly shift0: number;
    readonly shift1: number;
} | {
    readonly kind: "change";
    readonly pane: PlanPane;
    readonly axis: Axis;
    readonly passage: PlanPane | null;
    /** whether the passage is this view or one of its ancestors: its trip through the pane is then
     *  the platform's own view timeline (the view tree says so; the DOM may not hold it yet) */
    readonly passageEncloses: boolean;
    /** the passage's own stretch of the scroll (its "cover" range), when keyed to one */
    readonly passFrom: number;
    readonly passTo: number;
    readonly from: number;
    readonly to: number;
    readonly samples: readonly {
        at: number;
        values: Readonly<Record<string, number>>;
    }[];
    readonly owned: readonly string[];
};
/** `scrollBehavior`'s put (classes/view.ts): the behavior installed, the last one undone. It is put
 *  again as the view is shown, so a surface made after the first put is handed it too. */
export declare function applyScrollBehavior(h: Handle): void;
