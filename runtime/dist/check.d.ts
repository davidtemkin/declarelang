import type { Element, Attr, Method, Program } from "./parser.js";
import { DeclareError, type Pos } from "./errors.js";
import { type ClassSchema } from "./schema.js";
import { type AttrValue } from "./value.js";
import { type PathSeg } from "./path-plan.js";
export declare function check(input: Element | Program): DeclareError[];
/** The refusal for a State overriding a provided value (`fontSize`): the
 *  override engine drives the view's own slots only, so the condition goes
 *  into the value itself — named with the State's own condition and value. */
export declare function stateProvidedMessage(state: Element, a: Attr): string;
/** Validate a class-typed attribute's element value (R7: the `layout:`
 *  member). The element must name a class descending from `of`, and carry no
 *  children or methods (a strategy has neither by nature). Attribute values may be
 *  literals OR `{ }` constraints — a layout attribute is reactive like any other
 *  (its setter re-flows: axis re-installs via rearm, spacing is read under
 *  tracking), so a built-in strategy takes `{ }` exactly as a user layout subclass
 *  already does (installLayoutClass). Only a `:path` cursor is refused. One message
 *  source: check() collects these, instantiate() throws the first. */
export declare function checkClassValue(schemas: Readonly<Record<string, ClassSchema>>, owner: string, attrName: string, of: string, el: Element): DeclareError[];
/** One checked attribute: a coerced literal value, a `{ }` binding to
 *  install, a `:path` data relationship (R8), or the (unthrown) error. */
export type CheckedAttr = {
    ok: true;
    value: AttrValue;
} | {
    ok: true;
    binding: {
        src: string;
        pos: Pos;
    };
} | {
    ok: true;
    datapath: {
        path: string;
        many: boolean;
        pos: Pos;
        plan?: readonly PathSeg[];
    };
} | {
    ok: true;
    provision: {
        name: string;
        value?: AttrValue;
        binding?: {
            src: string;
            pos: Pos;
        };
    };
} | {
    ok: false;
    error: DeclareError;
};
/** Validate one attribute against a schema. check() collects the errors and
 *  instantiate() throws them — one message source, so the reporting and the
 *  running paths cannot drift apart. */
/** Why `schema` does not take `name` though a base does (ClassSchema.withheld), or null. */
export declare function withheldReason(schema: ClassSchema, name: string): string | null;
export declare function checkAttr(schema: ClassSchema, attr: Attr): CheckedAttr;
/** One checked method member: fine, or the (unthrown) error. */
export type CheckedMethod = {
    ok: true;
} | {
    ok: false;
    error: DeclareError;
};
export declare function checkMethod(schema: ClassSchema, m: Method): CheckedMethod;
