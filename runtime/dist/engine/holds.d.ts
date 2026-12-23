/** Hold rule `id`: it stops running (the kernel's suspend) with the first holder. */
export declare function holdRule(id: number, moving?: boolean): void;
/** Let rule `id` go: with the last holder gone it runs again, against current values (true: it
 *  did). `run`: run it once more besides — what it computes may have moved while it was held. */
export declare function releaseRule(id: number, run?: boolean, moving?: boolean): boolean;
/** Is rule `id` held by anyone? */
export declare const ruleHeld: (id: number) => boolean;
/** …and by something that sets the attribute in its stead? */
export declare const ruleDisplaced: (id: number) => boolean;
/** Rule `id` is gone (retired, disposed): its holds with it — the kernel gives the id to another. */
export declare function forgetHolds(id: number): void;
