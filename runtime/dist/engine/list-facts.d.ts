import { type Handle } from "./store.js";
/** What the window answers for a list it holds (undefined: it holds none there). Tracked. */
export interface WindowFacts {
    /** does `h` window now? (undefined: no window of `h`'s has started) */
    active(h: Handle): boolean | undefined;
    /** the records in view, as its window last walked them (undefined: not windowing) */
    inView(h: Handle): [number, number] | undefined;
}
export declare function provideWindowFacts(f: WindowFacts): void;
/** Does `h` hold a list the window places now (its layout stands aside)? Tracked. Before its window
 *  has started: whether it asks to window by a literal (no layout is bound for it at all). */
export declare function windowed(h: Handle): boolean;
/** `virtualized`: does `h` hold a list that windows now? Tracked. */
export declare const isVirtualized: (h: Handle) => boolean;
/** `firstVisibleRow` / `lastVisibleRow`: the logical indices of the first and the last record any
 *  part of which is in the nearest scroller's viewport; -1 when none is. A windowed list's, as its
 *  window last walked them; a list built in full, read off its rows' places. Tracked. */
export declare function visibleRows(h: Handle): [number, number];
