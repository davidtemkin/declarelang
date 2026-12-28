import { type Handle } from "./store.js";
import type { RuleSpec, Template } from "./template.js";
export declare function stateSets(h: Handle, attr: string, on: boolean): void;
export declare const setByState: (h: Handle, attr: string) => boolean;
/** Does the program state it: in the source, or by a State applied now? */
export declare const stated: (h: Handle, attr: string) => boolean;
/** Has the program set it at run time — a script's assignment, or a State applied now? */
export declare const programSet: (h: Handle, attr: string) => boolean;
export declare function mayTakeFromParent(t: Template, size: string): boolean;
/** `h`'s natural `attr` arrived (a picture's size): written, or — a State standing over it — kept for
 *  when the State lifts. */
export declare function writeNatural(h: Handle, attr: string, v: unknown): void;
/** What `h`'s `attr` will be when the State that sets it lifts. */
export declare function keepUnder(h: Handle, attr: string, v: unknown): void;
/** What `h`'s `attr` is when nothing sets it: its natural size, where it has one, else its class's default. */
export declare const unset: (h: Handle, attr: string) => unknown;
export declare function provideUnder(f: (h: Handle, attr: string, v: unknown) => void): void;
export declare function provideSeated(f: (h: Handle, attr: string, v: unknown) => boolean): void;
/** What an instance names for good, over the States of its own that would set it (engine/adjust.ts). */
export declare const PINNED: Map<number, ReadonlySet<string>>;
export declare const pinned: (h: Handle, attr: string) => boolean;
export declare const seatUnder: (h: Handle, attr: string, v: unknown) => boolean;
export declare function provideHanded(f: (h: Handle, attr: string) => void): void;
export declare function provideRestate(f: (h: Handle, attr: string) => void): void;
export declare function restate(h: Handle, attr: string): void;
export declare const setterRule: (h: Handle, attr: string) => number;
export declare function setterSpec(h: Handle, attr: string): RuleSpec | null;
export declare function fromParent(h: Handle, attr: string): boolean;
/** The same, for a measure of the parent's content: asked again when the answer turns. */
export declare function fromParentHeard(h: Handle, attr: string): boolean;
export declare function ownSize(h: Handle, size: "width" | "height"): boolean;
/** Told when what sets `h`'s size changes hands (layout.ts: a stack aligns, and a reversed one mirrors,
 *  within the room its view has of its own). */
export declare function onSetterMoved(f: (h: Handle, attr: string, why: Moved) => void): void;
/** Who moved it: the `program` (a State, an assignment), its parent's `layout` (taken, given back), or
 *  its own formula, `turned` to its other branch. */
export type Moved = "program" | "layout" | "turned";
export declare function setterMoved(h: Handle, attr: string, why?: Moved): void;
