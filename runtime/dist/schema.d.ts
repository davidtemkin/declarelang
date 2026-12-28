/** For the refusal above: the concrete members an abstract base's would-be
 *  subclass should extend instead. */
/** The built-in color attributes, by name: a name means one thing on every
 *  class (a program cannot redeclare `fill` as a string). Pinned against the
 *  schemas' color and fill attributes by test/color-strings.test.mjs. */
export declare const ABSTRACT_CONCRETE: Readonly<Record<string, string>>;
/** The schemas NO runtime class implements — the abstract family bases. They
 *  are in SCHEMAS so the reference documents each once and its concrete
 *  members inherit checkably, but nothing constructs one: not as a tag, and
 *  not as a class's base (`class X extends Stream` is refused, naming the
 *  concrete members). Every other schema is a base a program class may
 *  extend. A test pins this set against the registry (SCHEMAS − REGISTRY_NAMES),
 *  so it cannot drift when a class joins either table. */
export declare const ABSTRACT_SCHEMAS: ReadonlySet<string>;
import { type AttrType } from "./value.js";
export interface ClassSchema {
    readonly name: string;
    readonly base: ClassSchema | null;
    readonly attrs: Readonly<Record<string, AttrType>>;
    /** Its class-typed attributes whose default is an instance: the class each is an instance of, by
     *  name (the runtime imports no library class). The compiler writes it in place where the default
     *  can be read (compile.ts). */
    readonly defaultInstances?: Readonly<Record<string, string>>;
    /** Which of this schema's OWN attrs are `readonly` — a computed/intrinsic
     *  value a constraint may READ but nothing may set (checkAttr refuses an
     *  assignment; the runtime accessor's setter throws). Part of the slot's
     *  identity. Absent = none of its own. */
    readonly readOnly?: readonly string[];
    /** Which of this schema's OWN attrs are the runtime's plumbing for a library
     *  class (Floating's policies) — settable, but not the class's interface: the
     *  reference leaves them out (tools/internal/doc/extract.mjs). */
    readonly internal?: readonly string[];
    /** Events this class itself fires — a handler member `on<Event>` must
     *  answer one (language §8: a class *declares* the events it fires, and
     *  the checker verifies against the declaration, so a typo'd handler is a
     *  compile error, not a silent no-op). Inherited events come from the
     *  `base` chain; absent = declares none of its own. */
    readonly events?: readonly string[];
    /** Attributes this class does not take though its base does, each with what to
     *  write instead: the checker refuses them by name (a Spring inherits Animator's
     *  timed members, which a spring has no use for). Also names retired spellings. */
    readonly withheld?: Readonly<Record<string, string>>;
}
/** The BUILT-IN provided values — the names a container may set BARE (no type)
 *  to provide to its subtree, because the language already knows them: the text
 *  face, the rich-text structure, selection, icon size, and the theme record. A
 *  bare set of ANY OTHER undeclared name is a typo, not a provision (the near-miss
 *  diagnostic stays). A NEW provided value is introduced with a type where it is
 *  first provided (`density: number = 2`) — an ordinary instance-declared slot —
 *  so it is never a bare unknown name. */
export declare const BUILTIN_PROVIDED: ReadonlySet<string>;
export declare const TextSchema: ClassSchema;
export declare const RichTextSchema: ClassSchema;
/** Tag → schema: the checker's class registry. Must stay in step with
 *  instantiate.ts's tag → class table (layout strategies with its layout
 *  table, data nodes with its data table, animators with its animator table);
 *  R6 registers user classes into both. */
export declare const SCHEMAS: Readonly<Record<string, ClassSchema>>;
/** Does `schema`'s inheritance chain pass through a class named
 *  `ancestor`? The checker's kind test — "is this tag a Layout?", "may a
 *  class extend this base?" — kept name-based so per-program schema copies
 *  need no object identity discipline (names are unique per program). */
export declare function descendsFrom(schema: ClassSchema, ancestor: string): boolean;
/** The declared type of `name` on `schema`, walking the inheritance chain;
 *  null when no ancestor declares it. Own-key lookups, so an attribute named
 *  `toString` can't resolve through Object.prototype. */
export declare function attrType(schema: ClassSchema, name: string): AttrType | null;
/** Is `name` a read-only attribute anywhere on this schema's base chain — a
 *  computed/intrinsic slot a constraint may read but nothing may set? Walks the
 *  chain exactly like attrType (a subclass inherits its base's read-only slots). */
export declare function isReadOnly(schema: ClassSchema, name: string): boolean;
/** The handler naming rule (click → onClick, and back), shared by the checker
 *  and dispatch — it lives in its own leaf so dispatch need not import this table. */
export { handlerName, eventOfHandler } from "./handlers.js";
/** EVENT NAME → the payload type its handler receives, as a TYPE NAME the
 *  scaffold can emit. Absent = the handler takes nothing.
 *
 *  Flat and global rather than per-schema because event names mean one thing
 *  across the language: `keyDown` is a KeyEvent whether it fires on a focused
 *  View or on a `Keys` member; `start`/`stop`/`repeat` mean the same on an
 *  Animator and an AnimatorGroup. The payload shapes themselves live in
 *  events.ts (the pointer family), keys.ts (KeyEvent), tip.ts (TooltipEvent) and
 *  focus.ts (FocusGeometry) — this table is only the mapping.
 *
 *  This is what makes a handler's parameter checkable: the scaffold emits each
 *  event's handler on the declaring class with this signature, so a user
 *  handler that writes a WRONG type is an override mismatch (TS2416), exactly
 *  as TypeScript treats any other override. */
export declare const EVENT_PAYLOAD: Readonly<Record<string, string>>;
/** The payload TYPE NAMES, for "is this a legal written signature type?".
 *  Derived from the table so the two cannot drift. */
export declare const PAYLOAD_TYPE_NAMES: ReadonlySet<string>;
/** Every event `schema` answers, base-first — the inheritance walk of
 *  attrType, over the events half of the declaration. */
export declare function eventsOf(schema: ClassSchema): string[];
