export type Tick = "frame" | "second" | "minute" | "hour" | "day" | number;
/** The tier's boundary at or before `t` (a period has none: `t` is its own floor). */
export declare function floorTick(t: number, tick: Tick): number;
/** The first boundary after `t` (hour and day through Date, so a DST shift lands where it is). */
export declare function nextTick(t: number, tick: Tick): number;
export declare const Time: import("../engine/describe.js").ClassDesc;
