import { type Node } from "./node.js";
/** A program on the page: its root, the name it goes by, when it started. */
export interface OwnedProgram {
    readonly owner: number;
    readonly root: Node;
    readonly name: string;
    readonly startedAt: number;
}
/** Record a built program under the next number; however it ends — disposeApp,
 *  or a plain discard — the registry lets it go. */
export declare function registerProgram(root: Node, name: string): void;
export declare function programOf(owner: number): OwnedProgram | undefined;
/** The program a tree's root is (0, the page's, for a root that is none). */
export declare function ownerOfRoot(root: Node): number;
/** Every program on the page, the page's own first. */
export declare function programs(): OwnedProgram[];
/** What the tree under `root` holds now, in the units a report converts to
 *  bytes: its views, the cells of their slot blocks, and the rules its nodes hold. */
export declare function holdingsUnder(root: Node): {
    views: number;
    cells: number;
    rules: number;
};
/** What a program holds now (zeros for one that has gone). */
export declare function holdingsOf(owner: number): {
    views: number;
    cells: number;
    rules: number;
};
/** After a hosted program's discard (`root`, the App it was): free what its tree
 *  still holds. Returns what was left, which a correct teardown makes zero. */
export declare function sweepProgram(root: Node): {
    views: number;
    rules: number;
};
