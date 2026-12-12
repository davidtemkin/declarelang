import { type Node } from "./node.js";
import { type BootCheckOptions, type BootCheckRecord } from "./boot-check-core.js";
export type { BootCheckOptions, BootCheckRecord } from "./boot-check-core.js";
export declare function bootCheck(app: Node, opts?: BootCheckOptions): BootCheckRecord;
