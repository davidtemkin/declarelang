import type { Program, Element, Attr } from "../parser.js";
import { DeclareError } from "../errors.js";
import { type ClassDesc } from "./describe.js";
import { type Template } from "./template.js";
/** A Declare class: its description and the bodies its instances are made from, base first. */
export interface DeclaredClass {
    name: string;
    desc: ClassDesc;
    chain: readonly Element[];
}
export interface LowerCtx {
    classes: ClassTable;
    /** A named theme record (`theme = SanFrancisco`): a preset or the program's own. */
    theme(name: string, at: Element["pos"]): unknown;
    /** A literal provision's value when the compile did not ship it as one (route.ts
     *  provisionValue); absent for a compiled program, whose literals arrive as values. */
    provisionValue?(attr: Attr): unknown;
    /** A program no compile checked (not `trusted`): a literal that does not fit its slot is said as
     *  the checker says it, not as an artifact out of step with its runtime. */
    unchecked?: boolean;
    /** The declared type of `cls`'s `name` (route.ts attrTypeOf): what a State class's override
     *  literal, written for whatever view each use puts it in, is coerced by where the view is known. */
    typeOf?(cls: string, name: string): import("../value.js").AttrType | null;
    /** Is `cls.name` read-only (computed, never assignable)? */
    readOnlyOf?(cls: string, name: string): boolean;
    /** The built-in classes this program may make by a name worked out as it runs (Program.permitted);
     *  absent: a program no compile has seen, which may make any. */
    permitted?: ReadonlySet<string>;
    /** The program's schema names (a slot declared as one holds a record: AttrSpec.record). */
    shapes?: ReadonlySet<string>;
}
/** May this program make a `tag` it names by a string (`createView`, `classFor`)? A class of its own, always;
 *  a built-in one where the compile found the program uses it, or `use [ … ]` keeps it. The same answer on
 *  a development page, which carries every class, as in a production build, which carries those. */
export declare const mayMake: (ctx: LowerCtx, tag: string) => boolean;
export declare const noClassNamed: (by: string, tag: string) => DeclareError;
/** The program's Declare classes by name. */
export interface ClassTable extends Iterable<[string, DeclaredClass]> {
    get(name: string): DeclaredClass | undefined;
    has(name: string): boolean;
    /** A Declare class's family — its built-in base's — without describing it (undefined: no such
     *  class, or none at the end of its bases). */
    family(name: string): ClassDesc["family"] | undefined;
}
export declare function describeProgram(program: Program): ClassTable;
export declare function lowerTemplate(el: Element, ctx: LowerCtx, root?: boolean, cascade?: Cascade | null, owner?: string | null): Template;
export declare function programCarriesFacts(on: boolean): void;
type Cascade = ReadonlyMap<string, unknown>;
export {};
