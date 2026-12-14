import { type ClassSchema } from "./schema.js";
export declare const RUNTIME_METHODS: Readonly<Record<string, readonly string[]>>;
/** THE RUNTIME FIELD TABLE — the other half of a runtime class's members: the
 *  names an instance carries that are neither methods (above) nor declared
 *  attributes — a node's place in the tree (`parent`, `children`, `classroot`)
 *  and the few values the engine keeps on an instance. A child or a declared
 *  attribute may not take one (`'view' is a member of the running Layout`): the
 *  checker, being runtime-free, refuses it in the source from this table. OWN
 *  names per schema, as above, so a name is refused only on its class and the
 *  classes under it; PINNED by test/override-runtime.test.mjs, which builds an
 *  instance of each class and asks it for every name. */
export declare const RUNTIME_FIELDS: Readonly<Record<string, readonly string[]>>;
/** The runtime fields a schema's instances carry — its own and every base's up
 *  the schema chain (RUNTIME_FIELDS). By name for a built-in, or by schema
 *  object for any schema, a program class's included. */
export declare function runtimeFieldsOf(schema: string | ClassSchema): ReadonlySet<string>;
/** The runtime methods a schema's instances carry — its own and every base's
 *  up the schema chain, i.e. the whole prototype chain. By NAME for a built-in
 *  (cached; empty for a name that is no schema), or by SCHEMA for any schema
 *  object, a program class's included — it resolves through its bases to the
 *  built-in that implements them. */
export declare function runtimeMethodsOf(schema: string | ClassSchema): ReadonlySet<string>;
