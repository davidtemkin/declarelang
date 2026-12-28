import { type Body, type MethodSpec } from "./template.js";
import { type Handle } from "./store.js";
type Obj = {
    $h: Handle;
};
export declare function provideHostIsland(f: (h: Handle) => Handle): void;
export declare function provideTenant(f: (h: Handle) => Handle): void;
export declare function provideTakesPointer(f: (h: Handle) => boolean): void;
export declare function providePaintGuests(f: (h: Handle) => Handle[]): void;
export declare function creatingProps<T>(h: Handle, f: () => T): T;
declare let ATTACH: ((h: Handle, backend: unknown, host: unknown) => void) | null;
export declare function provideAttach(f: typeof ATTACH): void;
export declare function provideInputSink(f: (h: Handle) => unknown): void;
export declare function provideMembersOf(f: (h: Handle) => readonly Handle[]): void;
export declare function provideFillsAttribute(f: (m: Handle) => boolean): void;
export declare function provideArranged(f: (h: Handle, slot: string) => string | null): void;
/** CLASS VALUES: a class named as a value — a function carrying the class's name, which answers
 *  `instanceof` by the engine's class chain (an object of a subclass is one of its base's). It is
 *  also each object's `constructor`, as a class instance's is on main. */
export declare function classValue(name: string): unknown;
/** `name` in `scope` came or went (a State built or took down its child, a view was discarded): its
 *  readers read again. */
export declare function nameMoved(scope: Handle, name: string): void;
/** `h`'s own object: made on first ask, kept until it is discarded. */
export declare function objectOf(h: Handle): Obj;
export declare function objectOrNull(h: Handle): Obj | null;
/** The handle behind an object script code holds (a cursor's current one), or -1. */
export declare function handleOf(o: unknown): Handle;
/** Drop `h`'s object (its discard). */
/** `h`'s view is gone: its object, if a script still holds one, answers for no view (never for the
 *  next view this handle is given). */
/** `h`'s object, cut loose (the view is gone): it keeps, readable, the values its program wrote,
 *  computed or declared as they last stood — a script still holding it reads what it last was, as on
 *  main — and every other attribute answers its class's default. */
export declare function forgetObject(h: Handle, keep?: boolean): void;
export declare function provideBuildOnCall(f: (h: Handle) => boolean): void;
/** `h.name` is assigned (a handler's write, a Spring's step): a rule that only fills in for it
 *  (yielding — a declared default, a measure, a size from its children) gives way for good, as
 *  declare.md §5 says of a declared default: the assignment lands, and the formula is gone. */
export declare function assigned(h: Handle, name: string): void;
/** Fire `h`'s handler `name` (`onStop`, `onPost`…), when it declares one: contained as callHandler is.
 *  True: it had one. */
export declare function fireHandler(h: Handle, name: string, args?: readonly unknown[]): boolean;
/** Run a handler as `h`'s, on its own object: what a handler does with `this` (hands it to the
 *  focus service, keeps it) must outlive the call. */
export declare function callHandler(m: MethodSpec, h: Handle, args: readonly unknown[]): unknown;
/** Call handler `m` and let what it throws through: for a caller with a guard of its own (a Time
 *  counts its ticks' throws; a stream says its own). Timed while a profile records. */
export declare function callHandlerRaw(m: MethodSpec, h: Handle, args: readonly unknown[]): unknown;
/** Run `fn` as `h`'s: `this` is its template's cursor set to `h` (or its own object, when it has
 *  one), `parent` and `classroot` its, where the body names them. `outer`: a use site's body,
 *  whose classroot is the enclosing one; a class body's classroot is the instance itself. */
export declare function callBody(fn: Body, h: Handle, outer: boolean, ...args: unknown[]): unknown;
/** Run `fn` as `h`'s with `scope` as its classroot (a State's override: the view's body, written in
 *  the State's scope). */
export declare function callBodyIn(fn: Body, h: Handle, scope: Handle): unknown;
/** Run method `m` as `h`'s, on its template's cursor (an instance with no object of its own gets
 *  none for it): what the runtime calls on many instances alike (a drawing's `draw(d)`). */
export declare function callMethod(m: MethodSpec, h: Handle, args: readonly unknown[]): unknown;
/** Run a list's own formula (`virtualize`): for the view `h` that holds the list, which is both the
 *  row's parent and, there being no row, its stand-in; `scope`: the classroot it was written in. */
export declare function callListBody(fn: Body, h: Handle, scope: Handle): unknown;
export {};
