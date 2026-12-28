import type { Handle } from "./store.js";
import type { Template } from "./template.js";
/** How an attribute's value is held. */
export type SlotKind = "number" | "boolean" | "value";
export interface AttrSpec {
    /** Its value when nothing sets it. */
    def: unknown;
    /** A color (or a fill): text written to it at run time (from data, a hex or a name) is read as
     *  its color. Set by its declared type — a program's `Color` attribute, and each built-in one
     *  (`fill`, `textColor`, `tint`…) on its own class; never by name. */
    color?: boolean;
    /** A record slot (its declared type a schema: `sel: Task?`): LIVE past its identity — a tracked
     *  read of a record a dataset holds answers its tracked view, so a later edit of the record wakes
     *  the reader; a tracked view written in is held as the raw record. */
    record?: boolean;
    /** How it is held; inferred from `def` when absent (a number or null → number, a boolean →
     *  boolean, anything else → value). */
    kind?: SlotKind;
    /** A number that may also be null (`number | null`): the kernel's null flag says which. */
    nullable?: boolean;
    /** Two values that count as the same (no change, no write): `===` when absent. */
    equal?: (a: unknown, b: unknown) => boolean;
    /** What a change does: the write to the host (DOM element, canvas node, op stream), by handle.
     *  It reads the value it shows itself (values.ts), as it may read others with it (`x` adds its
     *  parent's padding). Called once the value has landed — at once for a write from script, after
     *  the settle for a rule's — and never during a rule's run. */
    put?: (h: Handle) => void;
    /** Other attributes its value decides (padding → its axis totals, which the kernel reads): set
     *  with it — into the template's block for a literal, and on every write or landing after. */
    alsoSets?: (v: unknown) => Record<string, unknown>;
    /** Computed, never stored (`hovered`, `contentWidth`, `childViews`): its value is this. A
     *  tracked read is its own to make (it subscribes to what it reads). */
    get?: (h: Handle) => unknown;
    /** Held elsewhere (a Dataset's value, in its store): a write or a rule's landing goes here, and
     *  `get` reads it back. */
    set?: (h: Handle, v: unknown) => void;
    /** Where a program's assignment goes in a view that names an exit animation (Template.goes): its
     *  `visible` is given to `$wantVisible`, where its formula and its States' overrides are too. */
    wish?: string;
    /** A default computed from the instance itself while nothing sets it (View's `centerY`: half
     *  its height). Read live; a rule or a write replaces it. */
    derive?: (h: Handle) => unknown;
    /** Declared with a `{ }` default: the formula is its value, and `def` only the block's empty
     *  one. A read inside that formula that finds nothing above has no default to end on. */
    byFormula?: boolean;
    /** Read only for programs: the runtime writes it (a measured size, `hovered`). */
    readOnly?: boolean;
    /** Fixed for the instance's life: written where it is declared or created (createView's
     *  props), never by script afterwards — the message says why (a view's accessibilityRole). */
    fixed?: string;
    /** Inherited down the tree when not set (`textColor`, `fontSize`): read from the nearest
     *  ancestor that sets it (provide.ts). */
    provided?: boolean;
}
export interface SlotLayout {
    /** Slot offset of each block attribute (numbers and booleans) in the view's block. */
    index: Readonly<Record<string, number | undefined>>;
    names: readonly string[];
    kinds: readonly ("n" | "b")[];
    nullable: readonly boolean[];
    /** A fresh instance's block, as its class leaves it (a template copies and overwrites it). */
    defaults: Float64Array;
    defaultNulls: Uint8Array;
}
export type Family = "view" | "node" | "data" | "layout" | "animator" | "state";
export interface ClassDesc {
    name: string;
    base: ClassDesc | null;
    family: Family;
    /** Every attribute, its own and its bases' (a subclass's spec of the same name replaces the
     *  base's, keeping the base's slot). */
    attrs: Readonly<Record<string, AttrSpec>>;
    slots: SlotLayout;
    /** What script and Declare code may call on an instance: each takes the handle first. */
    methods: Readonly<Record<string, (h: Handle, ...args: never[]) => unknown>>;
    /** Rules every instance runs (a measured text size, a content extent): installed by build.ts
     *  as the instance is made, in this order, base classes first. */
    rules: readonly ((h: Handle) => void)[];
    /** A Declare class: its declaration's name in the program (null for a built-in). */
    declared: boolean;
    /** A class whose instances hold state of their own beyond attributes (a Dataset's store): made
     *  as the instance is built, from its template. */
    make: ((h: Handle, t: Template) => void) | null;
    /** The attributes its rules may compute (Text: its size): each instance holds a cell for them. */
    ruleAttrs: readonly string[];
    /** A member's: the view it is a member of was shown (a field's native element can be made). */
    shown: ((h: Handle) => void) | null;
    /** What its instances answer to by symbol (a Font to the text machinery: font-value.ts), each a
     *  getter by handle. */
    symbols: readonly (readonly [symbol, (h: Handle) => unknown])[];
    /** Its views need a full surface of the renderer's (a picture, a flow, a player, an island's box),
     *  not a bare element: its own word, or a base's. */
    fullSurface: boolean;
}
export interface ClassDef {
    family?: Family;
    make?: (h: Handle, t: Template) => void;
    attrs?: Record<string, AttrSpec>;
    methods?: Record<string, (h: Handle, ...args: never[]) => unknown>;
    rules?: ((h: Handle) => void)[];
    /** Its rules REPLACE its base's rather than adding to them (App's size follows its host, not its
     *  children as View's does). */
    replacesRules?: boolean;
    /** The attributes its rules may compute (an instance holds a cell for each: template.ts). */
    ruleAttrs?: readonly string[];
    /** A member's: the view it is a member of was shown. */
    shown?: (h: Handle) => void;
    /** What its instances answer to by symbol, each a getter by handle. */
    symbols?: readonly (readonly [symbol, (h: Handle) => unknown])[];
    /** Its views need a full surface (ClassDesc.fullSurface). */
    fullSurface?: boolean;
}
export declare const VIEW_EXT_INDEX: Record<string, number>;
export declare function setViewFixed(names: readonly string[], ext: readonly string[]): void;
export declare function viewFixed(): readonly string[];
export declare function viewExt(): readonly string[];
/** A built-in class: its attributes, methods and rules on top of `base`'s. */
export declare function defineClass(name: string, base: ClassDesc | null, def: ClassDef): ClassDesc;
/** The built-in class of that name, if there is one. */
export declare function builtIn(name: string): ClassDesc | undefined;
/** Every built-in class's name (engine/all-classes.ts defines them). */
export declare function builtInNames(): string[];
/** A Declare class's description: its base's, plus its declared attributes and methods. */
export declare function describeDeclared(name: string, base: ClassDesc, def: ClassDef): ClassDesc;
/** Is `d` the class named `name`, or one descending from it? */
export declare function descends(d: ClassDesc | null, name: string): boolean;
