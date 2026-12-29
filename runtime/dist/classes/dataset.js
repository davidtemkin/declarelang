// classes/dataset — Dataset and DataSource: records a program holds, read with `:` paths and
// changed through the dataset's own verbs (`set`, `insert`, `removeAt`, `move`); a DataSource's
// arrive over HTTP (`fetch`, `clear`, and its flags).
//
// The data machinery is data.ts's: its region cells, cursors, verbs and requests, in a STORE per
// instance (data.ts Dataset). Each instance's store is made as it is built and held here, by handle;
// the instance is otherwise an ordinary engine instance, so a program's own subclass (`class Events
// extends DataSource [ … ]`) adds its methods and attributes as any class does.
//
// The store's attributes — `value`, `schema`, `contents`; a DataSource's address, flags and reply —
// are held by the store (its slots), and these classes' attributes of the same names read and write
// them (`get`/`set`). The store asks the instance for its name, its handlers and its `fetch`
// through its host.
import { defineClass } from "../engine/describe.js";
import { DeclareError } from "../errors.js";
import { Dataset as Store, DataSource as SourceStore } from "../data.js";
import { validateDoc } from "../data-schema.js";
import { tmplOf, rootOf, onForget, provideHeldCells } from "../engine/store.js";
import { objectOf, callHandlerRaw } from "../engine/objects.js";
import { authoredName } from "../engine/facts.js";
import { runDue, pullHeldNow } from "../engine/rules.js";
import { Node } from "./node.js";
import { untracked } from "../reactive.js";
const STORE = [];
/** `h`'s store. */
export function storeOf(h) { return STORE[h]; }
onForget((h) => { const s = STORE[h]; if (s !== undefined) {
    STORE[h] = undefined;
    s.$teardown();
} });
// (its store's own cells — `value`, `contents` — named by the slot they hold)
provideHeldCells((h) => {
    const cells = STORE[h]?.$slotCells;
    return cells === undefined ? undefined : [...cells].filter(([, c]) => c.id >= 0).map(([n, c]) => [n, c.id]);
});
/** What the store asks of its instance. */
function hostOf(h) {
    return {
        className: () => tmplOf[h].cls.name,
        name: () => authoredName(h),
        // (uncontained: the store's own guard reports a throw in its words — main's data.ts)
        handler: (name) => { const m = tmplOf[h]?.handlers.get(name); return m === undefined ? undefined : () => callHandlerRaw(m, h, []); },
        fetch: () => objectOf(h).fetch(),
        root: () => objectOf(rootOf(h)),
        node: () => objectOf(h),
        handle: () => h,
        prepareRequest: () => pullHeldNow(h),
    };
}
/** An attribute the store holds (read tracked through the store's own slot). */
const slot = (name, def, readOnly = false) => ({
    def, kind: "value", readOnly,
    get: (h) => STORE[h][name],
    // (untracked: what the store reads as it takes a value — its standing tree, to merge into — is no
    // read of the rule that lands it; a `contents` answer of a new shape replaces the value wholesale)
    set: (h, v) => { untracked(() => { STORE[h][name] = v; }); },
});
/** Make `h`'s store: its schema, and its data from the element's `{ }` body when it has one. */
function makeStore(h, t, Kind) {
    const ds = new Kind(hostOf(h));
    STORE[h] = ds;
    // the literals its site and class write (`url = "…"`, `autoFetch = true`), into the store's slots
    for (const [name, v] of Object.entries(t.values))
        if (t.cls.attrs[name]?.set !== undefined)
            ds[name] = v;
    const shape = ds.schema;
    const raw = t.raw;
    if (raw === undefined) {
        if (Kind === Store && !t.rules.some((r) => r.attr === "contents"))
            throw new DeclareError(`a Dataset needs data — a JSON body '{ … }' or a derived 'contents = { … }'`, t.pos);
        return;
    }
    let value;
    try {
        value = JSON.parse(raw.src);
    }
    catch (e) {
        throw new DeclareError(`${t.name ?? t.tag}: its { } body is not JSON — ${e.message}`, raw.pos);
    }
    if (shape != null) {
        const err = validateDoc(value, shape);
        if (err !== null)
            throw new DeclareError(`${t.name ?? t.tag}: the embedded data does not match the schema — ${err}`, raw.pos);
    }
    ds.value = value;
}
export const Dataset = defineClass("Dataset", Node, {
    family: "data",
    make: (h, t) => makeStore(h, t, Store),
    attrs: {
        // (a derived dataset's value is its `contents`' answer: a read before that rule has run runs it)
        value: { ...slot("value", null), get: (h) => { runDue(h, "contents"); return STORE[h].value; } },
        schema: slot("schema", null),
        contents: slot("contents", null),
        // where what it holds is kept (`storage: LocalStorage [ … ]`), which watches the store itself
        storage: { def: null, kind: "value" },
        // (the store's structural count — a re-shaped tree moves it: what a positional cursor re-checks by)
        $shape: { def: 0, kind: "value", readOnly: true, get: (h) => STORE[h].$shape },
    },
    methods: {
        read: (h, path) => storeOf(h).read(path),
        set: (h, path, v) => storeOf(h).set(path, v),
        insert: (h, path, index, v) => storeOf(h).insert(path, index, v),
        removeAt: (h, path, index) => storeOf(h).removeAt(path, index),
        move: (h, path, from, to) => storeOf(h).move(path, from, to),
    },
});
const source = (h) => STORE[h];
export const DataSource = defineClass("DataSource", Dataset, {
    make: (h, t) => makeStore(h, t, SourceStore),
    attrs: {
        url: slot("url", ""),
        autoFetch: slot("autoFetch", false),
        format: slot("format", "json"),
        method: slot("method", "GET"),
        body: slot("body", null),
        headers: slot("headers", null),
        // (who the request carries credentials for: same-origin, the fetch default, sends nothing of its own)
        credentials: slot("credentials", "sameOrigin"),
        timeout: slot("timeout", 60),
        errorSchema: slot("errorSchema", null),
        // what the request did: the store's to write
        loading: slot("loading", false, true),
        failed: slot("failed", false, true),
        failure: slot("failure", "none", true),
        error: slot("error", null, true),
        statusCode: slot("statusCode", 0, true),
        errorBody: slot("errorBody", null, true),
        responseHeaders: slot("responseHeaders", null, true),
        loaded: { def: false, kind: "value", readOnly: true, get: (h) => source(h).loaded },
    },
    methods: {
        fetch: (h) => source(h).fetch(),
        clear: (h) => source(h).clear(),
    },
});
//# sourceMappingURL=dataset.js.map