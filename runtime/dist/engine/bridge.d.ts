import type { Node } from "../view-types.js";
import { startProfileWith } from "../profile-core.js";
import { bootCheckWith, type BootCheckOptions } from "../boot-check-core.js";
/** Why a slot holds what it does (main's explain: the same fields). */
export declare function explain(node: Node, attr: string): Record<string, unknown>;
/** The boot check over the engine's program (verify's headless rung 4: engine/boot-check-module.ts). */
export declare function engineBootCheck(app: object, opts?: BootCheckOptions): ReturnType<typeof bootCheckWith>;
/** Begin profiling the engine's program (the profiler's rules are described as they run). */
export declare function startEngineProfile(opts?: Parameters<typeof startProfileWith>[1]): void;
export declare function stopEngineProfile(): void;
export declare function engineBridge(app: object): Record<string, unknown>;
