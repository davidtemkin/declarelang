/** The views under `root` that break the deferral's invariant, each with why. */
export declare function deferralProblems(root: unknown): string[];
/** The deferral's counts (engine/build.ts keeps them). */
export declare function deferralStats(): {
    deferred: number;
    came: Record<string, number>;
    hiddenCame: number;
    detached: number;
};
