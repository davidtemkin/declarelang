import { type AttrType } from "./value.js";
import { type ShapeField } from "./data-schema.js";
import { type DataShape } from "./shape-resolve.js";
/** A place in a dataset: the `datapath` attribute's value. Interned per
 *  dataset (see Dataset.cursorAt), so equal places are equal values. */
export interface Cursor {
    readonly data: Dataset;
    readonly path: readonly string[];
}
export declare function unwrapValue<T>(v: T): T;
export declare function trackedView(v: unknown): unknown;
/** Whether a dataset holds this container (it, or the record it is a view of):
 *  only such a container is changed in place, by a dataset write that wakes its
 *  cells. A freshly computed object belongs to no dataset; a change to it is a
 *  new object, which its holder's own cell already announces. */
export declare function inDataset(v: unknown): boolean;
/** A tracked read of `container[key]`: the running rule subscribes to that key's region cell, as
 *  a `{ }` reading through the tracked view does (the engine's `:field` reads, engine/data.ts). */
export declare function readKey(container: object, key: string): unknown;
export interface StoreHost {
    /** The class the program declared it as (`DataSource`, `Events`). */
    className(): string;
    /** The name it was declared by (`events`), or null. */
    name(): string | null;
    /** Its handler for an event (`onLoad`), or undefined. */
    handler(name: "onLoad" | "onError"): (() => unknown) | undefined;
    /** Fetch as the program would: its own declared `fetch()` when it has one. */
    fetch(): unknown;
    /** Its program's App (a relative address resolves against that program's data base). */
    root(): object;
    /** Itself, as the program sees it (the tools name what its writes changed by it). */
    node?(): object;
    /** Its view's handle in the engine (what owns the cells its data is read through). */
    handle?(): number;
    /** Its address and body as a handler's writes make them, before a request is built from them
     *  (declare.md §5: the program's values are current while a handler runs). */
    prepareRequest?(): void;
}
/** A Dataset holds embedded JSON (language §9: `events: Dataset { … }` — the
 *  `{ }` carries its JSON meaning there) and is the data half every source
 *  shares: the reactive `value` slot, region reads, and the mutation API.
 *  A Node, not a View — it sits in the tree (a named member, so bindings
 *  reach it by name) with no visual incarnation. */
/** What a dataset's storage is told (classes/local-storage.ts), when it has one. */
export interface StoreWatch {
    /** A write is about to be made: it belongs to what is kept under the key in force now. */
    before(): void;
    /** A write was made at `segs` (a structural one: at the element it added, removed or moved). */
    wrote(kind: "set" | "insert" | "remove" | "move", segs: readonly string[], now: unknown, was: unknown): void;
    /** The whole value was replaced. */
    replaced(): void;
}
export declare class Dataset {
    /** Its storage, told of every write (none: null, and a write costs one test). */
    $watch: StoreWatch | null;
    /** The instance this store is the data of (its name, its handlers). */
    readonly $host: StoreHost;
    /** Its instance was discarded: a step queued for the settle's close is dropped. */
    $gone: boolean;
    constructor(host?: StoreHost);
    /** The data itself. Replacing it wholesale is one reactive write: every
     *  `:path` read tracks this slot too, so arrival/clear wakes them all. */
    value: unknown;
    /** A derived Dataset's write slot: `contents = { … }` binds here and its
     *  push mirrors the computed value into `value` (see defineAttributes). */
    contents: unknown;
    /** The optional data shape (B4 + typed data 2026-09-01): the resolved
     *  field list (a record document), the array-root wrapper (`schema =
     *  Task[]`), or null. Presence is the only switch — arrival validates
     *  against it, mutation verbs validate against it, and the compiler checks
     *  `:path`s and types `{ }` reads from it. */
    schema: DataShape | null;
    private readonly cursors;
    /** Retire with the program: the cells readers made inside its value are freed
     *  once no rule listens to them (retireAll — a record shared with a program
     *  still running keeps its listened ones). Without this they waited for the
     *  collector to find the records, so a program built after a discarded one
     *  found them still held, and the cell table's high-water mark crept with each
     *  program discarded (2026-11-01). */
    $teardown(): void;
    /** Counts changes to the dataset's SHAPE — a record inserted, removed,
     *  moved or replaced, or the whole value adopted. A replicated row's
     *  positional cursor is current while this matches the count it was given
     *  at (rowPlace): the cheap test that spares every ordinary read a check. */
    $shape: number;
    /** The interned cursor for `path` — one object per distinct place, so a
     *  re-derived cursor is `===` the old one and the equality gate holds.
     *  The intern key joins on NUL, not "." — a key containing a dot must not
     *  collide with the path that spells it as two segments. */
    $cursorAt(path: readonly string[]): Cursor;
    /** Tracked read of the region at `path` (root-relative). Registers exactly
     *  one region cell — the deepest slot the walk reaches (see the header) —
     *  plus the `value` attribute read the first line makes. `undefined` means
     *  unresolved (a missing region); consumers surface it as null. Takes the
     *  path currency: segments, or an RFC 6901 pointer string. */
    read(path: string | readonly (string | number)[]): unknown;
    /** Set the field at `path`. The path's containers must exist (a pointed
     *  error names the first missing step); the final field may be new.
     *  Against an array, the final token `-` (RFC 6901's after-last) APPENDS —
     *  `set("/rows/-", v)` / `set(["rows", "-"], v)`; against an object, "-"
     *  is just the key "-". Equality-gated: writing the value already there
     *  wakes nothing. */
    set(path: string | readonly (string | number)[], v: unknown): void;
    /** Insert `v` at `index` of the array at `path`. */
    insert(path: string | readonly (string | number)[], index: number, v: unknown): void;
    /** Remove (and return) the element at `index` of the array at `path`. */
    removeAt(path: string | readonly (string | number)[], index: number): unknown;
    /** Move the element at `from` to `to` within the array at `path` — a pure
     *  reorder: item regions are identity-anchored, so only order readers (the
     *  array's own cells, the ancestors) wake; no item REGION cell stirs (the
     *  replicator's re-pointed cursors are the only item-side wake, and their
     *  equal re-reads die at the equality gate — replicate.ts). */
    move(path: string | readonly (string | number)[], from: number, to: number): void;
    /** The ShapeField whose slot `segs` (root-relative) addresses under this
     *  dataset's schema — the declared expectation both the verb wall below and
     *  an editor's session floor (editor.ts) consult. `element` marks a path
     *  that stepped INTO an array field (the slot holds one element). Null =
     *  no schema, or the path leaves the declared world (an undeclared key, a
     *  step through a scalar/`any`) — extras pass untouched, by design. */
    $declaredField(segs: readonly string[]): {
        f: ShapeField;
        element: boolean;
    } | null;
    /** The verb-side boundary (typed data, 2026-09-01): with a schema present,
     *  a write is held to the declared shape at its target. Returns the first
     *  mismatch, or null when the write conforms — or when the path leaves the
     *  declared world (extras, `any` fields): a schema declares what the
     *  program RELIES on, and validation stays permissive about the rest.
     *  `mode` "insert" validates `v` as one ELEMENT of the array at the path. */
    private $writeError;
    private $segs;
    /** Walk `segs` from the root, collecting the (container, key) step chain —
     *  which is exactly the ancestor set a write must wake. */
    private $locate;
    private $array;
    private $wakeChain;
    /** A derived dataset's recompute lands here (`contents` push): merge into
     *  the standing tree when both are containers of one kind, else replace
     *  wholesale through the value slot (mergeTree, below). */
    $adopt(v: unknown): void;
}
export declare function provideFormulaCheck(f: (what: string) => boolean): void;
type Transport = (url: string, init?: RequestInit) => Promise<Response>;
/** Swap the transport (headless installs a refuser; tests install stubs).
 *  Returns the PREVIOUS transport so a scoped caller can restore it. */
export declare function provideTransport(fn: Transport): Transport;
/** A source's `url` as the address to ask for: resolved as every path a program
 *  writes is (asset-base.ts resolvePath) — relative to its app's folder, a
 *  library path joined to the host's library. The result is handed to the one
 *  global transport above, so a headless refuser still refuses and a test stub
 *  still intercepts: this decides which file is named, never who may fetch it. */
export declare function resolveDataUrl(root: object, url: string): string;
/** (the names these had while data kept a folder of its own, apart from assets) */
export { setAppBase as setAppDataBase, provideBuildingBase as provideBuildingDataBase } from "./asset-base.js";
/** Why a request failed — DataSource.failure, and a Stream's. A closed set, so
 *  `onError` can tell retry from report, and a write's caller whether it was
 *  carried out: not for `unsent`, `rejected`; unknown for `offline`,
 *  `networkError`, `timedOut`, `serverError`; yes for `unreadable` (the server
 *  said yes; its reply could not be read). */
export type RequestFailureKind = "none" | "unsent" | "offline" | "networkError" | "timedOut" | "rejected" | "serverError" | "unreadable";
export declare function dataLanding(): boolean;
export declare class DataSource extends Dataset {
    url: string;
    /** What the bytes ARE: "json" (the default — parsed, `:path` navigable),
     *  "text" (the raw string as `value` — a Markdown article, a source file), or
     *  "bytes" (the raw bytes as a Uint8Array — data the program reads itself;
     *  pictures and sounds have their own views). Text is a first-class material:
     *  an authored .md is fetched directly, no JSON-wrapping projection beside it. */
    format: "json" | "text" | "bytes";
    /** The HTTP method — "GET" (the default) or a body-carrying verb. A non-GET
     *  request sends `body`, so a Declare app can POST to a real REST API without
     *  a backend-for-frontend shim (field report A9). */
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    /** The request payload for a non-GET `method`: an object or array is
     *  JSON-encoded (with a JSON `Content-Type`); a string is sent verbatim (the
     *  caller's own encoding); null = no body. Ignored for a GET. */
    body: unknown;
    /** How the browser handles cookies, TLS client certificates and HTTP auth
     *  headers on this request — the Fetch API's three modes, as tokens:
     *    `sameOrigin` — the default; send only when `url` shares the page's origin
     *    `include`    — send cross-origin too, so the app can carry a session
     *                   cookie/header/cert to a separately-hosted authenticated
     *                   API. Takes effect only if that origin's CORS response
     *                   allows credentials explicitly.
     *    `omit`       — never send credentials
     *  `sameOrigin` is the camelCase spelling of the wire's `same-origin` (a
     *  hyphen is subtraction, so it cannot be a token); FETCH_CREDENTIALS maps it
     *  back, as `blendMode` does for CSS's color-dodge. */
    credentials: "omit" | "sameOrigin" | "include";
    /** Seconds a request may go with nothing arriving before it is given up
     *  (`failure` = timedOut); 0 = no limit. */
    timeout: number;
    /** Why the last request failed — a closed set (RequestFailureKind). */
    failure: RequestFailureKind;
    /** Request HEADERS — a plain record, `{ "x-api-key": "…" }`, merged over the
     *  ones this source sets for itself (a JSON body's `Content-Type`, which an
     *  explicit entry may override). REACTIVE like any other slot, which is the
     *  point: `headers = { ({ Authorization: "Bearer " + app.token }) }` re-reads
     *  when the token lands, so an authenticated source needs no imperative
     *  re-plumbing — and with `autoFetch = true` a changed address refetches with the
     *  current header. A header whose value is empty (or null) is NOT sent —
     *  `Authorization: signedIn ? "Bearer " + t : ""` is the whole conditional-
     *  header idiom, with no branch to write.
     *
     *  Added 2026-09-04 after a field report ported a real product onto an
     *  AppSync GraphQL endpoint: every such API wants `x-api-key` or
     *  `Authorization` on EVERY request, so without this the declarative
     *  primitive could not be used at all — the whole app fell back to
     *  hand-written `fetch()` in a script block and re-declared the
     *  loading/loaded/failed lifecycle by hand, once per screen. */
    headers: Record<string, string> | null;
    /** The request's two facts: one is in flight; the last one failed. Both
     *  are about the REQUEST — `loaded` (below) is about the value, so a
     *  source is `loaded && loading` for the whole of a refresh: the old
     *  document showing, the new one on its way. */
    loading: boolean;
    failed: boolean;
    error: string | null;
    /** What the server ANSWERED, kept apart from whether it worked. `statusCode`
     *  is the HTTP status (0 before a reply, or when the request never reached
     *  one); `errorBody` is the refusal's payload — parsed when it is JSON, the
     *  raw text otherwise. `error` stays the one-line message, `value` stays the
     *  success value: a failed fetch never writes `value`, so a retry-vs-report
     *  decision can read the code without any of the three fighting. */
    statusCode: number;
    errorBody: unknown;
    /** The shape a refusal's body is declared to have, or null: `errorBody` is
     *  checked against it when it arrives, as `value` is against `schema`. */
    errorSchema: DataShape | null;
    /** The reply's headers, names lowercased — `{ "content-type": …, "etag": … }`
     *  — the paging link, the rate limit, the version tag. Set with `statusCode`
     *  on every reply, a refusal's included; null before one. */
    responseHeaders: Record<string, string> | null;
    /** A document is present. True from the first arrival on, through every
     *  later fetch (a refetch never drops it — `value` keeps the last good
     *  document until the new one lands), until `clear()`. A tracked read of
     *  `value`, so a constraint on it wakes exactly when presence changes. */
    get loaded(): boolean;
    /** `autoFetch = true`: fetch whenever a NON-EMPTY url arrives or changes — the
     *  reactive-address case, where the url derives from late-landing state
     *  (`url = { app.hostProvided("program", "") != "" ? … : "" }`) and no handler exists to call
     *  fetch() at the right moment. Push-driven off the url/autoFetch slots; a
     *  re-derive to the SAME address never refetches. Resolves the recorded
     *  auto-fetch question: explicit fetch() stays the default, autoFetch is opt-in. */
    autoFetch: boolean;
    private autoUrl;
    /** The address the value came from, as the program wrote it. */
    $from: string;
    $maybeAuto(): void;
    private $autoQueued;
    private $autoNow;
    /** Discards a superseded request: only the latest fetch/clear may land
     *  (the Image loader's sequence discipline). */
    private seq;
    /** The request in flight, to stop when a newer one supersedes it or clear()
     *  drops it — so a stale reply is not merely ignored but never downloaded. */
    private inFlight;
    /** Whether the request in flight is a write — not stopped when superseded. */
    private inFlightWrite;
    /** The fetch init from `method`/`body`/`credentials`. A GET with
     *  `credentials` unset (or `sameOrigin`, its own default) sends neither —
     *  a bare url, unchanged from before `credentials` existed. A non-GET
     *  carries `body`: an object/array is JSON-encoded with a JSON
     *  `Content-Type`; a string is sent verbatim. `credentials` is added
     *  whenever it differs from `sameOrigin` (the fetch default), GET or not,
     *  since it's independent of the verb. */
    private $requestInit;
    /** Fetch `url` over HTTP. Explicit by design — the weather app's entry screen
     *  decides when (`doEnterDown() { weatherData.fetch() }`); `autoFetch = true` is the
     *  opt-in for reactive addresses (above). A non-GET `method` sends `body`. */
    fetch(): Promise<void>;
    private autoCalling;
    /** The request itself. */
    private $request;
    /** The reply's body, as `format` says. Read as a stream where the platform
     *  gives one, each chunk resetting the silence timer; a reply that says it is
     *  JSON and isn't — an HTML error page served with 200 — is `invalid`, the
     *  server having answered, not the network having failed. */
    private $readBody;
    /** Discarded with a request in flight: a read is stopped (nothing is left
     *  to show it); a write is not — it may already be carried out — but its
     *  answer has nowhere to land, and the program never learns it. Said, in a
     *  dev build: a save that lives inside what closes (a sheet, a screen) is
     *  the shape that loses it. */
    $teardown(): void;
    /** As if never fetched (the doc's "back to the entry screen —
     *  declaratively"): no document, so `loaded` drops; no request, no failure. */
    clear(): void;
}
/** What a `datapath = { … }` answered, which has to be in a dataset (or nothing yet): its rows are
 *  written back there, and checked by its schema. A computed array or record is refused here, where
 *  it is given, and not at the write that would have nowhere to land. */
export declare function inDeclaredData(v: unknown, context: () => string): unknown;
/** Turn a `datapath = { expr }` result into a place. The value must be a
 *  container that belongs to a dataset (its adoption tag says which, and
 *  where); the location is re-verified by navigation — registering a tracked
 *  read of every step, so a structural change anywhere on the chain re-runs
 *  the cursor — and healed by an identity search when the structure shifted
 *  underneath the tag. null/undefined mean "no cursor yet" (a source that
 *  has not loaded). */
export declare function toCursor(v: unknown, context: string): Cursor | null;
/** Region cells as `<dataset> /pointer` — a tracked rule's data reads, named
 *  for tooling (inspect.ts explain). Walks each dataset's value once; a record
 *  two datasets hold is named where it is met first (`datasets` in tree order,
 *  so a source before what derives from it, as a rule is usually declared). */
export declare function nameDataCells(datasets: readonly {
    data: Dataset;
    name: string;
}[], cells: readonly number[]): string[];
export declare function markPresented(row: object): void;
/** A read through a view's cursor depends on the place the cursor names, not
 *  only on the record it found there. The deepest-slot rule tracks the record's
 *  field, which an insert, removal or move ahead of it never touches — so a lone
 *  view on `:rows[0]`, or on `{ app.latest }` (whose cursor for "rows.0" compares
 *  equal after a new record lands there), went on showing the record that had
 *  left (Cadence run 24: its flow deleted the wrong session). Its reads also stand
 *  on the cursor's whole path, as a cursor itself does (toCursor); a presented
 *  row does not, since its replicator moves it with its record. */
export declare function standOnPlace(owner: object, cursor: Cursor): void;
/** The replicator's half: `row` presents the record at `path` (or nothing). */
export declare function noteRowRecord(row: object, data: Dataset, path: readonly string[]): void;
/** Where a row's reads go: its cursor's path while that still holds its
 *  record; the record's new place in the same array when it has moved; the
 *  record itself when it has left the dataset (it reads as it last was, and
 *  takes no writes) — until the settle re-points the row. */
export declare function rowPlace(owner: object, cursor: Cursor): {
    path: readonly string[];
} | {
    rec: object;
};
/** Coerce a data value into a typed attribute slot (the dynamic mode's
 *  boundary: no schema yet, so shape arrives at runtime). Unresolved (null)
 *  falls back to `def` — the slot's declared default, per the doc ("an
 *  unresolved path yields null, and the bound attribute falls back to its
 *  default"). Numbers and booleans render into string slots (the doc binds
 *  `text = :item.condition.temp`, an int), and text that names a color into a
 *  color; anything else must match the
 *  slot's type or it reads as unresolved. Recorded as an open question —
 *  these rules are language surface. */
export declare function coerceData(type: AttrType, v: unknown, def: unknown): unknown;
