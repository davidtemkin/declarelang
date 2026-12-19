import { type Handle } from "./store.js";
/** What the window answers for a list it holds (undefined: it holds none there). Tracked. */
export interface WindowFacts {
    /** does `h` window now? (undefined: no window of `h`'s has started) */
    active(h: Handle): boolean | undefined;
    /** the records in view, as its window last walked them (undefined: not windowing) */
    inView(h: Handle): [number, number] | undefined;
    /** the records it presents (undefined: not windowing) */
    items(h: Handle): readonly unknown[] | undefined;
    /** the record at `index` brought into view by the window's ledger, built or not (false: not windowing) */
    reveal(h: Handle, index: number, align: "start" | "nearest", smooth: boolean, inset: number): boolean;
}
export declare function provideWindowFacts(f: WindowFacts): void;
/** Does `h` hold a list the window places now (its layout stands aside)? Tracked. Before its window
 *  has started: whether it asks to window by a literal (no layout is bound for it at all). */
export declare function windowed(h: Handle): boolean;
/** `virtualized`: does `h` hold a list that windows now? Tracked. */
export declare const isVirtualized: (h: Handle) => boolean;
/** `rowOfItem`: the index at which `h` presents `item`, in the list it is in, or -1. A windowed list
 *  answers from its records (a record far off has no row); any other, from the row that shows it. */
export declare function rowOfItem(h: Handle, item: unknown): number;
/** `item` brought into view (scrollItemIntoView): a windowed list by its index there; any other, by
 *  the row that shows it — never by an index, which two lists in one view would both have. */
export declare function scrollItemNow(h: Handle, item: unknown, align: "start" | "nearest", smooth: boolean, inset: number, reveal: (row: Handle) => void): void;
/** `rowOfView`: the index of the row of `h`'s list that holds `v` (the row itself, or anything in
 *  it), or -1. */
export declare function rowOfView(h: Handle, v: Handle): number;
/** The record at `index` brought into view: a windowed list by its window's ledger (its row built,
 *  kept far off, or not built at all); a list built in full, by that row's own reveal (`reveal`). A
 *  view that presents two lists has two rows at an index: the first list's is meant. */
export declare function scrollRowNow(h: Handle, index: number, align: "start" | "nearest", smooth: boolean, inset: number, reveal: (row: Handle) => void): void;
/** `firstVisibleRow` / `lastVisibleRow`: the logical indices of the first and the last record any
 *  part of which is in the nearest scroller's viewport; -1 when none is. A windowed list's, as its
 *  window last walked them; a list built in full, read off its rows' places. Tracked. */
export declare function visibleRows(h: Handle): [number, number];
