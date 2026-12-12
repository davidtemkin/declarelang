import { type Handle } from "./store.js";
interface Full {
    x: number;
    y: number;
    w: number;
    h: number;
    vis: boolean;
}
/** Arrange `h`'s children by the TweenLayout member `m`. */
export declare function bindTweenPass(h: Handle, m: Handle): void;
/** `retarget(animate)`: snap or glide to place()'s answer now. */
export declare function retarget(m: Handle, animate: boolean): void;
/** The two snapshots, as a program reads them (`from`, `to`). */
export declare const snapshotsOf: (m: Handle, which: "from" | "to") => readonly Full[];
export {};
