import { type ClassDesc } from "../engine/describe.js";
import { type Handle } from "../engine/store.js";
import type { Block, ReadOptions } from "../md.js";
import "./text.js";
/** How a format reads its source into blocks: each format's module registers its own reader (so a
 *  build carries only the readers of the formats its program uses). */
export type RichReader = (h: Handle, opts: ReadOptions, refuseAs: (h: Handle) => string) => Block[];
export declare function provideRichReader(cls: string, read: RichReader): void;
export declare function provideRichPolicy(cls: string, policy: (h: Handle) => string): void;
export declare const RichText: ClassDesc;
