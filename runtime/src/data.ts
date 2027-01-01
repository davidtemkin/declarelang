// JSON data — datasets, the region-precise reactive store, and cursors
// (language §9). The doc is JSON-native by design: a Dataset holds an
// embedded JSON value, a DataSource is a reactive remote resource, and a
// `:path` read is a standing computation over a *region* of that data — the
// R4 core's promise cashed for data.
//
// Wake granularity (the rung's design center — every choice below serves "a
// one-field update wakes exactly the bindings that read that region"):
//
//   - A region cell is (container, key): one Cell per data slot, keyed by the
//     container's IDENTITY (a WeakMap), created on first tracked read —
//     pay-per-use, and identity-anchored so reordering an array never touches
//     the cells of the items themselves.
//   - A read of `:a.b.c` registers exactly ONE cell — the deepest slot the
//     walk reached (`(b, "c")` when resolved; the first missing/primitive
//     step's slot when not, so the read re-runs the moment that region gains
//     shape). Every read also rides the dataset's `value` attribute, so a
//     whole-value replacement (arrival, clear) wakes every data reader
//     through the ordinary attribute machinery — no tree walk needed.
//   - A write at a path wakes: the target's cell, the cells of every ANCESTOR
//     slot on the path (a binding that read `:item` as an object can observe
//     a deep change inside it), and — when a container is replaced or removed
//     — every cell under the OLD value (readers registered inside the region
//     being swapped out). Sibling regions never wake. Writes are
//     equality-gated (===) like attribute writes.
//   - Structural array edits (insert/remove/move) additionally wake every
//     cell registered ON the array container itself (order, membership,
//     length readers — the replicator's read) and nothing per surviving item:
//     an item's cells are anchored to the item, which moved but did not
//     change.
//
// A Cursor is an interned (dataset, path) handle — the `datapath` attribute's
// value. Interning makes re-derived cursors `===`-equal, so the attribute
// layer's equality gate stops cascades whose cursor came out the same.
//
// The LZX data machinery (LzDataset/LzDataElement/LzDatapointer, xpath) was
// read for intent only — what data binding feels like; its XML node model,
// datapointer objects, and string-event plumbing are exactly what this
// module's plain-JSON + region-cells design sheds (APPROACH §2/§6).

import { formBody } from "./files.js";
import { noteFailure, noteRequest, now as metricNow } from "./metric-sources.js";
import { resolvePath } from "./asset-base.js";
import { Cell, afterSettle, isSettling, isTracking, noteOrigin, noteWrite, profileAnswered, profileRequest, retireCell, setRetireValue, settle, untracked } from "./reactive.js";
import { DeclareError, diag } from "./errors.js";
import { toColor, type AttrType } from "./value.js";
import { validateDoc, fieldValueError, type ShapeField } from "./data-schema.js";
import { isArrayDoc, type DataShape } from "./shape-resolve.js";

/** A place in a dataset: the `datapath` attribute's value. Interned per
 *  dataset (see Dataset.cursorAt), so equal places are equal values. */
export interface Cursor {
  readonly data: Dataset;
  readonly path: readonly string[];
}

// container → per-key region cells. Module-level (identity-keyed, so datasets
// can never collide) and weak: cells live exactly as long as their data.
const CELLS = new WeakMap<object, Map<string, Cell>>();

// A region cell holds a kernel cell, which the WeakMap cannot give back: when a
// container is collected, its cells' kernel ids are returned. Without this a
// program that replaces records it shows (a game writing its field every frame)
// leaks kernel cells until the kernel's memory runs out. Freed only once the
// container is unreachable, so nothing can read or wake those cells again.
const RETIRE = typeof FinalizationRegistry === "undefined" ? null
  : new FinalizationRegistry<Map<string, Cell>>((cells) => { for (const c of cells.values()) c.free(); });

// container → its current location. Written when a dataset adopts a value
// (arrival, embedded parse, an inserted subtree); healed lazily by toCursor
// when structure has shifted underneath it. This is what lets the doc's
// `datapath = { weatherData.value.rss.channel }` — plain TS dereferences —
// come back out as a place: the value itself knows where it lives.
//
// A tag holds its parent's tag and its own key, not a copy of its whole path:
// a dataset of many records would otherwise keep one path array per container.
// The path is built when it is asked for (pathOf). `at` is an explicit path:
// where tagging started (the value's root, an inserted subtree), or where a
// read found the container moved and healed its place. A path is a hint every
// reader verifies (and heals by identity when the structure has shifted).
type Tag = { data: Dataset; up: Tag | null; key: string; at?: string[] };
const TAGS = new WeakMap<object, Tag>();

function pathOf(t: Tag): string[] {
  if (t.at !== undefined) return [...t.at];
  const keys: string[] = [];
  let u: Tag | null = t;
  for (; u !== null && u.at === undefined; u = u.up) keys.push(u.key);
  const out = u === null ? [] : [...u.at!];
  for (let i = keys.length - 1; i >= 0; i--) out.push(keys[i]);
  return out;
}

/** A data CONTAINER is an array or a plain object — the shapes data is made of.
 *  Any other object in a value tree (a Font or a view a record points at, a Date)
 *  is a LEAF: never walked, tagged, merged or proxied. A node carries parent
 *  pointers, so walking one recursed forever (a Segmented whose choice ids were
 *  Fonts overflowed the stack at boot, 2026-09-14), and proxying one broke the
 *  identity a control compares by. */
const isContainer = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null) return false;
  if (Array.isArray(v)) return true;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

// ── the tracked VIEW of a value tree (#15 / open-items L-23) ────────────────
// A { } reading `db.value.issues` gets a PROXY of the tree: each property step
// tracks the SAME per-key region cell read([…]) subscribes to, and nested
// containers come back proxied, lazily. Untracked readers (handlers, methods)
// get the raw tree — plain JS, one-time reads, structuredClone-safe. One proxy
// per raw container (memoized), so identity is stable across reads; the raw
// container stays reachable (RAW) for the identity-keyed lookups (TAGS/
// toCursor, the verbs), which unwrap at their boundaries.
const RAW = Symbol("declare.raw");
const VIEWS = new WeakMap<object, object>();
export function unwrapValue<T>(v: T): T {
  if (isContainer(v)) {
    const raw = (v as Record<PropertyKey, unknown>)[RAW as unknown as string];
    if (raw !== undefined) return raw as T;
  }
  return v;
}
export function trackedView(v: unknown): unknown {
  if (!isContainer(v)) return v;
  // (a view already: the same one — a record reached through a view is not wrapped twice, so it is
  // the same object however it was reached)
  if ((v as Record<symbol, unknown>)[RAW as unknown as symbol] !== undefined) return v;
  let view = VIEWS.get(v);
  if (view === undefined) {
    view = new Proxy(v, {
      get(t, key, recv) {
        if (key === (RAW as unknown as string)) return t;
        const out = Reflect.get(t, key, recv);
        if (typeof key === "string") {
          if (isTracking()) cellAt(t, key).track();
          return trackedView(out);
        }
        return out;                      // symbols (iterators, brands) pass raw
      },
    });
    VIEWS.set(v, view);
  }
  return view;
}

/** Whether a dataset holds this container (it, or the record it is a view of):
 *  only such a container is changed in place, by a dataset write that wakes its
 *  cells. A freshly computed object belongs to no dataset; a change to it is a
 *  new object, which its holder's own cell already announces. */
export function inDataset(v: unknown): boolean {
  return isContainer(v) && TAGS.has(unwrapValue(v));
}

/** A tracked read of `container[key]`: the running rule subscribes to that key's region cell, as
 *  a `{ }` reading through the tracked view does (the engine's `:field` reads, engine/data.ts). */
export function readKey(container: object, key: string): unknown {
  if (isTracking()) cellAt(unwrapValue(container), key).track();
  return (unwrapValue(container) as Record<string, unknown>)[key];
}

function cellAt(container: object, key: string): Cell {
  let cells = CELLS.get(container);
  if (cells === undefined) { CELLS.set(container, (cells = new Map())); RETIRE?.register(container, cells); }
  let cell = cells.get(key);
  if (cell === undefined) {
    cells.set(key, (cell = new Cell()));
    // (the view the data is held by: the tools name the cell by it — engine/store.ts)
    cell.owner = TAGS.get(container)?.data.$host.handle?.() ?? -1;
  }
  return cell;
}

const wake = (container: object, key: string): void => {
  CELLS.get(container)?.get(key)?.changed();
};

const wakeAll = (container: object): void => {
  const cells = CELLS.get(container);
  if (cells !== undefined) for (const c of cells.values()) c.changed();
};

/** Wake every cell registered inside `v` — the readers of a region being
 *  replaced or removed. Proportional to the OLD subtree, which is exactly
 *  the region that changed. */
function wakeTree(v: unknown, data?: Dataset): void {
  if (!isContainer(v)) return;
  // a derived dataset (`data`) wakes only what it made: a record it held from
  // a source did not change by leaving it, and the source's readers — its own
  // computation among them — must not wake for it. A row reading that record
  // THROUGH the derived dataset also tracks the slot that held it (read), so
  // it wakes with the container it sat in.
  if (data !== undefined && foreign(data, v)) return;
  wakeAll(v);
  const cells = CELLS.get(v);
  if (cells !== undefined) for (const c of cells.values()) retireCell(c);
  for (const k of Object.keys(v)) wakeTree(v[k], data);
}

/** Retire the region cells inside `v`, a value that has left where it was
 *  read (reactive.ts retireCell: each is freed once no rule listens to it).
 *  A container is entered only if it has cells: a proxy is reached only by a
 *  tracked read of its parent, so what was never read costs nothing. */
function retireTree(v: unknown): void {
  if (!isContainer(v)) return;
  const cells = CELLS.get(v);
  if (cells === undefined) return;
  for (const c of cells.values()) retireCell(c);
  for (const k of Object.keys(v)) retireTree(v[k]);
}
setRetireValue(retireTree);
/** retireTree for a value's last home going away (a Dataset torn down): every
 *  container is entered, read or not. retireTree's shortcut — enter only what
 *  has cells — holds for a value replaced while its readers stand, but a row
 *  reads its record through its own cursor, so the array between holds no
 *  cells and the records under it were never reached. Visits the whole value
 *  once, on teardown only. */
function retireAll(v: unknown, seen = new Set<object>()): void {
  if (!isContainer(v) || seen.has(v)) return;
  seen.add(v);
  const cells = CELLS.get(v);
  if (cells !== undefined) for (const c of cells.values()) retireCell(c);
  for (const k of Object.keys(v)) retireAll(v[k], seen);
}

function tagTree(data: Dataset, v: unknown, path: string[]): void {
  if (!isContainer(v)) return;
  const t: Tag = { data, up: null, key: "", at: path };
  TAGS.set(v, t);
  for (const k of Object.keys(v)) tagUnder(data, v[k], t, k);
}

function tagUnder(data: Dataset, v: unknown, up: Tag, key: string): void {
  if (!isContainer(v)) return;
  // a derived dataset's own container may hold a record its source owns: that
  // record keeps its own tag (it is referred to, never adopted — see below), so
  // the walk stops there. Re-tagging it would orphan it the moment the derived
  // dataset drops the container that held it, while its source still holds it.
  if (DERIVED.has(data) && foreign(data, v)) return;
  const t: Tag = { data, up, key };
  TAGS.set(v, t);
  for (const k of Object.keys(v)) tagUnder(data, v[k], t, k);
}

// ── Derived datasets hold their sources' records ────────────────────────────
// A derived dataset (`contents = { … }`) usually SELECTS records — filter,
// sort, group, slice — and wraps them in containers its code made. A record it
// selected already lives in its source and stays there: the derived dataset
// refers to it without re-tagging it, so its region cells are the source's,
// a read through either dataset tracks the same cell, and a write through the
// derived dataset goes to the source (Dataset.home). What its code MADE — a
// copy, a group wrapper, a summary, a new array — belongs to the derived
// dataset and is read-only: the next recompute would replace a write there.

/** The datasets whose value is computed by `contents`. */
const DERIVED = new WeakSet<Dataset>();

/** A container another dataset owns (it arrived there first). */
const foreign = (data: Dataset, v: unknown): boolean => {
  if (!isContainer(v)) return false;
  const t = TAGS.get(v);
  return t !== undefined && t.data !== data;
};

/** Land `v` in the derived dataset `data` at `path`, returning what to store:
 *  a tracked view unwraps to the record it views (a projection built from a
 *  `.value` read holds the source's records, never the wrappers); a record
 *  that already lives in another dataset stays home, untagged; everything
 *  else — what the code made — lands as the dataset's own copy (MADE, below),
 *  tagged to `data`, its children landed the same way. */
function adoptTree(data: Dataset, v: unknown, path: string[]): unknown {
  return adoptUnder(data, v, { data, up: null, key: "", at: path });
}

/** The derived datasets, in the order they first computed — where a record is
 *  still found once its own dataset has moved on (toCursor searches them). A
 *  per-record list of referrers cost a WeakRef and an array per record held (a
 *  100,000-row projection: 100,000 of each) for a lookup that is rare. */
const DERIVED_LIST: WeakRef<Dataset>[] = [];
function noteDerived(d: Dataset): void {
  if (DERIVED.has(d)) return;
  DERIVED.add(d);
  for (let i = DERIVED_LIST.length - 1; i >= 0; i--) if (DERIVED_LIST[i].deref() === undefined) DERIVED_LIST.splice(i, 1);
  DERIVED_LIST.push(new WeakRef(d));
}

// A container the program made and still holds (an attribute's records, an
// undo snapshot) is not the derived dataset's to write: a recompute merges
// into what it holds. So a container that arrives from the program is copied
// as it lands (one level — its children land the same way), and the dataset
// writes only into its own copies (MADE). The copy remembers what it was taken
// from (FROM), so a later recompute that hands back the same container skips
// it as `===` would.
const MADE = new WeakMap<object, Dataset>();
const FROM = new WeakMap<object, object>();

/** The same contents: one object, or the dataset's copy of that object. */
const same = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || (typeof a === "object" && a !== null && FROM.get(a) === b);

/** adoptTree's walk: `place` is the tag `v` takes if it is this dataset's. */
function adoptUnder(data: Dataset, v: unknown, place: Tag): unknown {
  const got = unwrapValue(v);
  if (!isContainer(got)) return got;
  if (foreign(data, got)) return got;
  let own = got;
  if (MADE.get(got) !== data) {
    own = Array.isArray(got) ? got.slice() as unknown as Record<string, unknown>
      : Object.getPrototypeOf(got) === null ? Object.assign(Object.create(null) as Record<string, unknown>, got) : { ...got };
    MADE.set(own, data); FROM.set(own, got);
  }
  TAGS.set(own, place);
  for (const k of Object.keys(own)) {
    const c = own[k], raw = adoptUnder(data, c, { data, up: place, key: k });
    if (raw !== c) own[k] = raw;
  }
  return own;
}

/** Own-key read — data lookups must never climb prototypes (the R2 own-key
 *  discipline: a field named "constructor" is data, not Object.prototype). */
const getOwn = (container: object, key: string): unknown =>
  Object.hasOwn(container, key) ? (container as Record<string, unknown>)[key] : undefined;

// ── The path currency (B2, data-paths.md §11 — RULED 2026-07-30) ──────────
//
// The mutation/read API takes SEGMENTS (the documented form — an array of
// strings/numbers, no escaping anywhere) or an RFC 6901 POINTER STRING (the
// interop spelling: "/events/3/y", "~0"/"~1" escapes honored — the testable
// conformance claim). The dot-string form is RETIRED: it is the one spelling
// that can never address a dotted key, and its silent ambiguity was the §2
// hole. Diagnostics SPEAK pointer (authors never have to write one).

/** The path a diagnostic shows: the pointer rendering of `segs` — exact for
 *  every key, including dotted, slashed, and empty ones. */
const showPath = (segs: readonly string[]): string =>
  "/" + segs.map((t) => t.replace(/~/g, "~0").replace(/\//g, "~1")).join("/");

/** RFC 6901 §4: a pointer is "" (the whole document) or "/"-led tokens;
 *  unescape ~1 → "/" then ~0 → "~" (that order — "~01" must yield "~1", not
 *  "/"). A "~" before anything but 0/1 is malformed and refused. */
function parsePointer(p: string): string[] {
  const out: string[] = [];
  for (const raw of p.slice(1).split("/")) {
    const bad = raw.match(/~(?![01])/);
    if (bad !== null) {
      throw new DeclareError(`'${p}' is not an RFC 6901 pointer — '~' escapes only as ~0 ('~') or ~1 ('/')`);
    }
    out.push(raw.replace(/~1/g, "/").replace(/~0/g, "~"));
  }
  return out;
}

/** Normalize a path argument to segments. Arrays pass through (numbers become
 *  the string keys JS indexing already treats them as); a string must be a
 *  pointer. Any other string — the retired dot-string form included — is a
 *  pointed refusal naming both living spellings. */
function toSegs(path: string | readonly (string | number)[]): string[] {
  if (typeof path !== "string") return path.map(String);
  if (path.startsWith("/")) return parsePointer(path);
  if (path === "") return []; // the whole dataset — each verb refuses it with its own message
  throw new DeclareError(
    `'${path}' — paths are segments (["${path.split(".").join('", "')}"]) or an RFC 6901 pointer ("/${path.split(".").join("/")}")`
  );
}

// ── the store's host, and its slots ─────────────────────────────────────────────────────────
//
// A Dataset here is the data machinery of one Dataset (or DataSource) instance: the store. The
// runtime that holds the instance makes it and gives it a HOST — the instance's name for messages,
// and its handlers (`onLoad`, `onError`) and its own `fetch` (a declared `fetch()` replaces the
// runtime's, so the store's own calls reach it). The store's attributes — its value, its address,
// its flags — are its SLOTS: each a value with a cell made on the first tracked read, and the
// runtime's attributes of the same names read and write them.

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
const NO_HOST: StoreHost = { className: () => "Dataset", name: () => null, handler: () => undefined, fetch: () => undefined, root: () => NO_HOST };

interface SlotSpec<D> {
  def: unknown;
  /** After a write that changed it. */
  push?: (d: D, v: unknown) => void;
  /** What a tracked read gets in its place. */
  tracked?: (d: D, v: unknown) => unknown;
}
/** Give `cls`'s instances these slots, as properties. */
function defineSlots<D extends object>(cls: { prototype: D }, specs: Record<string, SlotSpec<D>>): void {
  for (const [name, spec] of Object.entries(specs)) {
    Object.defineProperty(cls.prototype, name, {
      configurable: true,
      get(this: D & Slotted) {
        const own = this.$slots;
        const v = own !== undefined && name in own ? own[name] : spec.def;
        if (!isTracking()) return v;
        cellOf(this, name).track();
        return spec.tracked !== undefined ? spec.tracked(this, v) : v;
      },
      set(this: D & Slotted, v: unknown) {
        if (FORMULA_CHECK?.("A record field write") === true) return;
        const own = (this.$slots ??= {});
        const was = name in own ? own[name] : spec.def;
        if (Object.is(was, v)) return;
        own[name] = v;
        this.$slotCells?.get(name)?.changed();
        // (told as a write that changed a value: the wake trace names it, the profiler counts it)
        noteWrite((this as unknown as Dataset).$host?.node?.() ?? this, name, was, v);
        spec.push?.(this, v);
      },
    });
  }
}
interface Slotted { $slots?: Record<string, unknown>; $slotCells?: Map<string, Cell> }
function cellOf(d: Slotted, name: string): Cell {
  const m = (d.$slotCells ??= new Map());
  let c = m.get(name);
  if (c === undefined) { m.set(name, (c = new Cell())); c.owner = (d as { $host?: StoreHost }).$host?.handle?.() ?? -1; }
  return c;
}
/** A runtime write of a slot (as the program's would be). */
function setBound(d: object, name: string, v: unknown): void { (d as Record<string, unknown>)[name] = v; }
/** "DataSource 'weather'" — a store as a trace or a report names it. */
function labelOf(d: Dataset): string { const nm = d.$host.name(); return `${d.$host.className()}${nm !== null ? ` '${nm}'` : ""}`; }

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

export class Dataset {
  /** Its storage, told of every write (none: null, and a write costs one test). */
  $watch: StoreWatch | null = null;
  /** The instance this store is the data of (its name, its handlers). */
  readonly $host: StoreHost;
  /** Its instance was discarded: a step queued for the settle's close is dropped. */
  $gone = false;
  constructor(host: StoreHost = NO_HOST) { this.$host = host; }

  /** The data itself. Replacing it wholesale is one reactive write: every
   *  `:path` read tracks this slot too, so arrival/clear wakes them all. */
  declare value: unknown;

  /** A derived Dataset's write slot: `contents = { … }` binds here and its
   *  push mirrors the computed value into `value` (see defineAttributes). */
  declare contents: unknown;

  /** The optional data shape (B4 + typed data 2026-09-01): the resolved
   *  field list (a record document), the array-root wrapper (`schema =
   *  Task[]`), or null. Presence is the only switch — arrival validates
   *  against it, mutation verbs validate against it, and the compiler checks
   *  `:path`s and types `{ }` reads from it. */
  declare schema: DataShape | null;

  private readonly cursors = new Map<string, Cursor>();

  /** Retire with the program: the cells readers made inside its value are freed
   *  once no rule listens to them (retireAll — a record shared with a program
   *  still running keeps its listened ones). Without this they waited for the
   *  collector to find the records, so a program built after a discarded one
   *  found them still held, and the cell table's high-water mark crept with each
   *  program discarded (2026-11-01). */
  $teardown(): void {
    this.$gone = true;
    retireAll(unwrapValue(untracked(() => this.value)));
    for (const c of (this as Slotted).$slotCells?.values() ?? []) c.free();
  }

  /** Counts changes to the dataset's SHAPE — a record inserted, removed,
   *  moved or replaced, or the whole value adopted. A replicated row's
   *  positional cursor is current while this matches the count it was given
   *  at (rowPlace): the cheap test that spares every ordinary read a check. */
  $shape = 0;

  /** The interned cursor for `path` — one object per distinct place, so a
   *  re-derived cursor is `===` the old one and the equality gate holds.
   *  The intern key joins on NUL, not "." — a key containing a dot must not
   *  collide with the path that spells it as two segments. */
  $cursorAt(path: readonly string[]): Cursor {
    const key = path.join("\u0000");
    let c = this.cursors.get(key);
    if (c === undefined) this.cursors.set(key, (c = { data: this, path: [...path] }));    return c;
  }

  /** Tracked read of the region at `path` (root-relative). Registers exactly
   *  one region cell — the deepest slot the walk reaches (see the header) —
   *  plus the `value` attribute read the first line makes. `undefined` means
   *  unresolved (a missing region); consumers surface it as null. Takes the
   *  path currency: segments, or an RFC 6901 pointer string. */
  read(path: string | readonly (string | number)[]): unknown {
    let cur: unknown = unwrapValue(this.value);   // the machinery navigates the RAW tree (tracked views are the { } boundary's) // tracked: whole-value replacement wakes every reader
    let container: object | null = null;
    let key = "";
    // in a derived dataset, the last slot of ITS OWN a walk passed through
    // before entering a source's record: a reader of that record through this
    // dataset rides the slot too, so replacing what sits there wakes it
    let edge: object | null = null, edgeKey = "";
    const derived = DERIVED.has(this);
    for (const seg of toSegs(path)) {
      if (!isContainer(cur)) { cur = undefined; break; }
      container = cur;
      key = seg;
      cur = getOwn(cur, seg);
      if (derived && edge === null && foreign(this, cur)) { edge = container; edgeKey = seg; }
    }
    if (isTracking() && container !== null) {
      cellAt(container, key).track();
      if (edge !== null && edge !== container) cellAt(edge, edgeKey).track();
      // a read that stops at a source's record or list held here, in a slot of
      // this dataset's own: through the source, the same read stands on the
      // record's slot there, which every write beneath it wakes (the ancestor
      // chain) — so this read rides that slot too
      if (derived && !foreign(this, container) && foreign(this, cur)) {
        const home = homeSlot(cur as object);
        if (home !== null) cellAt(home[0], home[1]).track();
      }
    }
    return cur;
  }

  // ── The mutation API — THE structural-mutation authoring surface (D7,
  //    ratified 2026-07-30 with data-paths.md §11: handler-called dataset
  //    methods plus `<->` for leaf edits close language §13's open design).
  //    Paths are the currency above: segments (documented) or an RFC 6901
  //    pointer (interop); leaf writes address the slot, structural verbs
  //    address the ARRAY and take indices as arguments (the §11.2 ruling —
  //    a structural edit is an operation on the array, which is literally
  //    the wake model below). ────────────────────────────────────────────

  /** Set the field at `path`. The path's containers must exist (a pointed
   *  error names the first missing step); the final field may be new.
   *  Against an array, the final token `-` (RFC 6901's after-last) APPENDS —
   *  `set("/rows/-", v)` / `set(["rows", "-"], v)`; against an object, "-"
   *  is just the key "-". Equality-gated: writing the value already there
   *  wakes nothing. */
  set(path: string | readonly (string | number)[], v: unknown): void {
    if (FORMULA_CHECK?.("A dataset write (set)") === true) return;
    if (this.$watch !== null) this.$watch.before();
    v = unwrapValue(v);                  // never store a tracked view
    // An EMPTY path addresses the whole document (guide ch. 9's draft-lands
    // spelling: `record.set([], app.draft.value)`) — one reactive write
    // through the value slot: retag and wake every reader, exactly like
    // arrival. (Field report 2026-08-21: this threw advice to "assign
    // .value", which the typechecker refuses as read-only — a dead end.)
    if (toSegs(path).length === 0) {
      if (DERIVED.has(this) && isContainer(unwrapValue(this.value))) {
        const h = homeOf(this, unwrapValue(this.value) as object, [], "set");
        h.data.set(h.path, v); return;
      }
      if (this.schema !== null) {
        const err = validateDoc(v, this.schema);
        if (err !== null) throw new DeclareError(`this write does not match the schema — ${err}`);
      }
      this.value = v;
      return;
    }
    const segs = this.$segs(path);
    const { chain, container, key: at } = this.$locate(segs);
    if (DERIVED.has(this)) {
      const h = homeOf(this, container, segs, "set");
      h.data.set([...h.path, at], v); return;
    }
    // `/-` append: resolve to the real index so the tag, the wake, and the
    // write all speak the element's actual location.
    const key = at === "-" && Array.isArray(container) ? String(container.length) : at;
    if (key !== at) { segs[segs.length - 1] = key; chain[chain.length - 1] = [container, key]; }
    const werr = this.$writeError(segs, v, "set");
    if (werr !== null) {
      throw new DeclareError(`'${showPath(segs)}' refuses this write — ${werr} (the write is held to the dataset's schema)`);
    }
    const old = getOwn(container, key);
    if (old === v) return;
    if (isContainer(old) || isContainer(v)) this.$shape++;
    (container as Record<string, unknown>)[key] = v;
    tagTree(this, v, segs);
    this.$wakeChain(chain);
    if (key !== at) wakeAll(container); // an append is structural: length/order readers wake
    wakeTree(old);
    if (this.$watch !== null) this.$watch.wrote(key !== at ? "insert" : "set", segs, v, old);
  }

  /** Insert `v` at `index` of the array at `path`. */
  insert(path: string | readonly (string | number)[], index: number, v: unknown): void {
    if (FORMULA_CHECK?.("A dataset write (insert)") === true) return;
    if (this.$watch !== null) this.$watch.before();
    v = unwrapValue(v);                  // never store a tracked view
    const { arr, chain, segs } = this.$array(path);
    if (DERIVED.has(this)) {
      const h = homeOf(this, arr, segs, "insert");
      h.data.insert(h.path, index, v); return;
    }
    const werr = this.$writeError(segs, v, "insert");
    if (werr !== null) {
      throw new DeclareError(`'${showPath(segs)}' refuses this insert — ${werr} (the write is held to the dataset's schema)`);
    }
    arr.splice(index, 0, v);
    this.$shape++;
    tagTree(this, v, [...segs, String(index)]);
    wakeAll(arr);
    this.$wakeChain(chain);
    if (this.$watch !== null) this.$watch.wrote("insert", [...segs, String(index)], v, undefined);
  }

  /** Remove (and return) the element at `index` of the array at `path`. */
  removeAt(path: string | readonly (string | number)[], index: number): unknown {
    if (FORMULA_CHECK?.("A dataset write (removeAt)") === true) return undefined;
    if (this.$watch !== null) this.$watch.before();
    const { arr, chain, segs } = this.$array(path);
    if (DERIVED.has(this)) {
      const h = homeOf(this, arr, segs, "removeAt");
      return h.data.removeAt(h.path, index);
    }
    const [removed] = arr.splice(index, 1);
    this.$shape++;
    wakeAll(arr);
    this.$wakeChain(chain);
    wakeTree(removed);
    if (this.$watch !== null) this.$watch.wrote("remove", [...segs, String(index)], undefined, removed);
    return removed;
  }

  /** Move the element at `from` to `to` within the array at `path` — a pure
   *  reorder: item regions are identity-anchored, so only order readers (the
   *  array's own cells, the ancestors) wake; no item REGION cell stirs (the
   *  replicator's re-pointed cursors are the only item-side wake, and their
   *  equal re-reads die at the equality gate — replicate.ts). */
  move(path: string | readonly (string | number)[], from: number, to: number): void {
    if (FORMULA_CHECK?.("A dataset write (move)") === true) return;
    if (from === to) return;
    if (this.$watch !== null) this.$watch.before();
    const { arr, chain, segs } = this.$array(path);
    if (DERIVED.has(this)) {
      const h = homeOf(this, arr, segs, "move");
      h.data.move(h.path, from, to); return;
    }
    const [item] = arr.splice(from, 1);
    arr.splice(to, 0, item);
    this.$shape++;
    wakeAll(arr);
    this.$wakeChain(chain);
    if (this.$watch !== null) this.$watch.wrote("move", [...segs, String(to)], item, undefined);
  }

  /** The ShapeField whose slot `segs` (root-relative) addresses under this
   *  dataset's schema — the declared expectation both the verb wall below and
   *  an editor's session floor (editor.ts) consult. `element` marks a path
   *  that stepped INTO an array field (the slot holds one element). Null =
   *  no schema, or the path leaves the declared world (an undeclared key, a
   *  step through a scalar/`any`) — extras pass untouched, by design. */
  $declaredField(segs: readonly string[]): { f: ShapeField; element: boolean } | null {
    const shape = this.schema;
    if (shape === null) return null;
    let fields: readonly ShapeField[] | null = null;         // standing IN a record
    let at: { f: ShapeField; element: boolean } | null = null; // standing AT a field's slot
    if (isArrayDoc(shape)) at = { f: { name: "(document)", array: true, optional: false, type: null, fields: [...shape.fields] }, element: false };
    else fields = shape;
    for (const seg of segs) {
      if (at !== null) {
        if (at.f.array && !at.element) { at = { f: at.f, element: true }; continue; } // the index step into the array
        if (at.f.fields !== undefined) { fields = at.f.fields; at = null; }           // into the record — this seg names a field
        else return null; // through a scalar/any — beyond the declared world
      }
      if (fields !== null) {
        const f = fields.find((x) => x.name === seg);
        if (f === undefined) return null; // an undeclared key — extras pass untouched
        at = { f, element: false };
        fields = null;
        continue;
      }
      return null;
    }
    return at;
  }

  /** The verb-side boundary (typed data, 2026-09-01): with a schema present,
   *  a write is held to the declared shape at its target. Returns the first
   *  mismatch, or null when the write conforms — or when the path leaves the
   *  declared world (extras, `any` fields): a schema declares what the
   *  program RELIES on, and validation stays permissive about the rest.
   *  `mode` "insert" validates `v` as one ELEMENT of the array at the path. */
  private $writeError(segs: readonly string[], v: unknown, mode: "set" | "insert"): string | null {
    const at = this.$declaredField(segs);
    if (at === null) return null;
    if (mode === "insert") {
      if (!at.f.array || at.element) return null; // insert() itself refuses non-arrays
      return fieldValueError(at.f, v, true);
    }
    return fieldValueError(at.f, v, at.element);
  }

  private $segs(path: string | readonly (string | number)[]): string[] {
    const segs = toSegs(path);
    if (segs.length === 0) {
      throw new DeclareError(`an empty path addresses the whole document — set([], v) replaces it; a structural edit (insert/removeAt/move) needs the path of an array`);
    }
    return segs;
  }

  /** Walk `segs` from the root, collecting the (container, key) step chain —
   *  which is exactly the ancestor set a write must wake. */
  private $locate(segs: string[]): { chain: [object, string][]; container: object; key: string } {
    let cur: unknown = unwrapValue(this.value);   // the machinery navigates the RAW tree (tracked views are the { } boundary's)
    const chain: [object, string][] = [];
    for (let i = 0; ; i++) {
      if (!isContainer(cur)) {
        const at = i === 0 ? diag`the dataset has no value` : diag`'${showPath(segs.slice(0, i))}' is ${cur === undefined ? "missing" : "not a container"}`;
        throw new DeclareError(`'${showPath(segs)}' addresses nothing — ${at}`);
      }
      chain.push([cur, segs[i]]);
      if (i === segs.length - 1) return { chain, container: cur, key: segs[i] };
      cur = getOwn(cur, segs[i]);
    }
  }

  private $array(path: string | readonly (string | number)[]): { arr: unknown[]; chain: [object, string][]; segs: string[] } {
    const segs = this.$segs(path);
    const { chain, container, key } = this.$locate(segs);
    const arr = getOwn(container, key);
    if (!Array.isArray(arr)) {
      throw new DeclareError(`'${showPath(segs)}' is not an array — structural edits need one`);
    }
    return { arr, chain, segs };
  }

  private $wakeChain(chain: readonly [object, string][]): void {
    for (const [container, key] of chain) wake(container, key);
  }

  /** A derived dataset's recompute lands here (`contents` push): merge into
   *  the standing tree when both are containers of one kind, else replace
   *  wholesale through the value slot (mergeTree, below). */
  $adopt(v: unknown): void {
    const next = unwrapValue(v);
    const old = unwrapValue(this.value);
    if (same(old, next)) return;
    // merge only into this dataset's own tree: a whole value taken from a
    // source (`contents = { app.raw.value }`) is that source's, never merged into
    if (isContainer(old) && isContainer(next) && old !== next && !foreign(this, old) && !foreign(this, next)) {
      if (Array.isArray(old) && Array.isArray(next)) {
        const r = mergeRows(this, old, next, [], []);
        if (r === true) return;
        if (r !== false) { this.value = r; return; }          // a new list: the value slot wakes its readers
      } else if (mergeTree(this, old, next, [], [])) return;
    }
    this.value = v;
  }
}

/** The copy a derived dataset's value push is storing in place of the
 *  program's container — already landed, so its push does not walk it again. */
let landing: unknown = null;

defineSlots(Dataset, {
  // Adopting a value tags its containers with their locations, which is what
  // lets `datapath = { … }` expressions turn dereferenced values back into
  // places. The write itself is ordinary reactive machinery: every data read
  // tracked this slot, so replacement wakes them all.
  value: {
    def: null,
    // arriving values are stored RAW: a computed contents that embedded another
    // dataset's tracked view normalizes back before tagging
    push: (d, v) => {
      const raw = unwrapValue(v);
      if (raw !== v) { setBound(d, "value", raw); return; }
      if (DERIVED.has(d)) {
        // a derived dataset holds its own copy of what the program made (MADE)
        if (v !== landing) {
          const own = adoptTree(d, v, []);
          if (own !== v) { landing = own; setBound(d, "value", own); return; }
        }
        landing = null;
      } else tagTree(d, v, []);
      d.$shape++;
      if (d.$watch !== null) d.$watch.replaced();
    },
    // a TRACKED reader gets the tracking view (see trackedView above);
    // untracked readers — handlers, methods — keep the raw tree
    tracked: (_d, v) => trackedView(v),
  },
  schema: { def: null },
  // A derived Dataset's `contents = { … }` binds here; its push mirrors the
  // computed value into `value` through value's own reactive setter — so a
  // recompute tags the new tree and wakes every `:path` reader and replicator,
  // exactly as a wholesale `.value` replacement does. `contents` itself is
  // never read back (nothing tracks it); it is the author-facing write slot.
  contents: { def: null, push: (d: Dataset, v: unknown) => { noteDerived(d); d.$adopt(v); } },
});

/** STRUCTURAL MERGE for a derived dataset's recompute. Without it one
 *  appended row re-ran every constraint in a 305-row column — 430 ms —
 *  because `contents = { build() }` replaced the whole value, and
 *  "whole-value replacement wakes every reader". A rebuilt
 *  tree is usually the old tree plus a small change; this walks the two
 *  together and lands only the difference through the ordinary wake model:
 *  an unchanged region keeps its OLD object (so its cells, tags, and tracked
 *  views stay valid and its readers stay asleep); a changed leaf is written
 *  in place and wakes its cell plus the ancestor chain, exactly as a `set`
 *  at that path would; a key added or removed is structural and wakes the
 *  container's readers too. Cost: one walk of the new tree per recompute —
 *  proportional to the DATA, where the replacement it replaces cost a
 *  re-evaluation proportional to the VIEWS. Returns true if it merged, false
 *  if the shapes differ at the root (then the caller replaces wholesale). */
function mergeTree(data: Dataset, old: object, next: object, path: string[], chain: [object, string][]): boolean {
  const oldArr = Array.isArray(old), nextArr = Array.isArray(next);
  if (oldArr !== nextArr) return false;
  if (oldArr) return mergeRows(data, old as unknown[], next as unknown[], path, chain) === true;
  let structural = false;
  const nextKeys = Object.keys(next);
  for (const k of nextKeys) {
    const a = getOwn(old, k), b = unwrapValue(getOwn(next, k));
    if (same(a, b)) continue;
    // a record or list selected from a source is never merged into or from: it
    // is the source's, so a different one here is a replacement
    const mine = !foreign(data, a) && !foreign(data, b);
    if (mine && Array.isArray(a) && Array.isArray(b)) {
      const r = mergeRows(data, a, b, [...path, k], [...chain, [old, k]]);
      if (r === true) continue;                                   // rows merged in place, order and membership unchanged (FROM noted)
      if (r !== false) {                                          // a NEW array (structural change): land it, wake the old one's readers
        // wake the LIST's own readers (index and length cells), not the rows':
        // the rows that survived are the same objects and stay asleep; the
        // removed ones were woken by mergeRows
        (old as Record<string, unknown>)[k] = r; data.$shape++; wake(old, k); wakeAll(a); for (const [c, ck] of chain) wake(c, ck);
        continue;
      }
      // r === false: not a keyed list — falls through to the wholesale landing below
    } else if (mine && isContainer(a) && isContainer(b) && mergeTree(data, a, b, [...path, k], [...chain, [old, k]])) continue;
    // a changed leaf, or a container whose shape changed: land the new value here
    const had = Object.prototype.hasOwnProperty.call(old, k);
    (old as Record<string, unknown>)[k] = adoptTree(data, b, [...path, k]);
    if (isContainer(a) || isContainer(b)) data.$shape++;   // a record or list replaced: positional cursors re-check (rowPlace), as after set
    wake(old, k);
    if (isContainer(a)) wakeTree(a, data);
    if (!had) structural = true;
    for (const [c, ck] of chain) wake(c, ck);
  }
  for (const k of Object.keys(old)) if (!Object.prototype.hasOwnProperty.call(next, k)) { const a = getOwn(old, k); delete (old as Record<string, unknown>)[k]; wake(old, k); if (isContainer(a)) { data.$shape++; wakeTree(a, data); } structural = true; }
  if (structural) { wakeAll(old); for (const [c, ck] of chain) wake(c, ck); }
  FROM.set(old, next);
  return true;
}

/** An ARRAY merges BY KEY, never by index. A row is a record with an `id`
 *  (the same key replication reconciles on); a rebuilt list is matched to the
 *  standing one by that key, so a row that moved keeps its object — and with
 *  it its identity for every consumer that holds one (a selection, a cursor,
 *  a tracked view) — and only a row whose fields changed wakes its readers.
 *  Order and membership changes are structural: the array's own readers wake.
 *  An array whose elements are not all keyed records is NOT merged: the caller
 *  lands the new array wholesale, which is the behaviour before the merge
 *  existed (a keyless derived list rebuilds its changed rows — the
 *  structural-equality fallback replication already performs). Index-wise
 *  merging was tried first and broke exactly this: a sort flip overwrote row
 *  A's object with row B's fields, and everything holding A now held B. */
function mergeRows(data: Dataset, old: unknown[], next: unknown[], path: string[], chain: [object, string][]): boolean | unknown[] {
  // the key is the id as its string reads (1 and "1" are one key) — kept as a number
  // where it is one: a numeric Map key costs far less than a string's
  const keyOf = (v: unknown): string | number | null => {
    if (!isContainer(v) || Array.isArray(v)) return null;
    const id = (v as Record<string, unknown>).id;
    if (typeof id === "number") return id;
    if (typeof id !== "string") return null;
    const n = Number(id);
    return id !== "" && String(n) === id ? n : id;
  };
  if (next.length === 0 && old.length === 0) return true;
  const byKey = new Map<string | number, unknown>();
  for (const v of old) { const k = keyOf(v); if (k === null || byKey.has(k)) return false; byKey.set(k, v); }
  const seen = new Set<string | number>();
  const merged: unknown[] = new Array(next.length);
  let structural = old.length !== next.length;
  for (let i = 0; i < next.length; i++) {
    const nv = unwrapValue(next[i]); const k = keyOf(nv);
    if (k === null || seen.has(k)) return false;
    seen.add(k);
    const ov = byKey.get(k);
    // its place, made only where it is used (a source's record held here needs none)
    const at = (): string[] => [...path, String(i)];
    if (ov !== undefined && (same(ov, nv) || (!foreign(data, ov) && !foreign(data, nv)))) {
      if (!same(ov, nv) && !mergeTree(data, ov as object, nv as object, at(), [...chain, [old, String(i)]])) return false;
      if (ov !== old[i]) { structural = true; if (!foreign(data, ov)) tagTree(data, ov, at()); }   // moved: re-tag its place (a source's record keeps its own)
      merged[i] = ov;
    } else {
      // new here — or a source's record replaced by another with the same key,
      // whose readers here held the old one
      if (ov !== undefined) { byKey.delete(k); wakeTree(ov, data); }
      merged[i] = foreign(data, nv) ? nv : adoptTree(data, nv, at());
      structural = true;
    }
  }
  for (const [k, ov] of byKey) if (!seen.has(k)) { wakeTree(ov, data); structural = true; }
  // A structural change yields a NEW array — the rows keep their objects, the
  // list does not: whoever held the old array holds a stable snapshot, and its
  // readers wake through the parent's landing (wakeAll + chain there). Mutating
  // the standing array in place was tried first: a caller that had read
  // `rows` before a collapse watched its own snapshot shrink.
  if (!structural) { FROM.set(old, next); return true; }
  MADE.set(merged, data); FROM.set(merged, next);
  return merged;
}

/** The injected transport — the network's entry seam, like the measurer's
 *  (measure.ts provideMeasurer). Default = the platform fetch; HEADLESS
 *  execution installs a REFUSING transport (capabilities.md §3: network is
 *  "fixtures, or honestly absent") so extraction/verify can never initiate a
 *  request — the source lands in `failed` with the reason, by construction. */
/** engine/values.ts: is a write refused now, a program's formula running (true: refused, and said)? */
// eslint-disable-next-line no-var
var FORMULA_CHECK: ((what: string) => boolean) | undefined;
export function provideFormulaCheck(f: (what: string) => boolean): void { FORMULA_CHECK = f; }
type Transport = (url: string, init?: RequestInit) => Promise<Response>;
let transport: Transport = (url, init) => globalThis.fetch(url, init);

/** A refusal's body, made readable. JSON is the common shape (RFC 7807 and
 *  every hand-rolled `{ "error": … }`), so it is parsed when it parses —
 *  otherwise the raw text is handed back untouched rather than swallowed. An
 *  empty body is null: nothing was said, and "" would read as if it had been. */
function parseProblem(raw: string): unknown {
  if (raw === "") return null;
  try { return JSON.parse(raw); } catch { return raw; }
}

/** Swap the transport (headless installs a refuser; tests install stubs).
 *  Returns the PREVIOUS transport so a scoped caller can restore it. */
export function provideTransport(fn: Transport): Transport {
  const prev = transport;
  transport = fn;
  return prev;
}

/** A source's `url` as the address to ask for: resolved as every path a program
 *  writes is (asset-base.ts resolvePath) — relative to its app's folder, a
 *  library path joined to the host's library. The result is handed to the one
 *  global transport above, so a headless refuser still refuses and a test stub
 *  still intercepts: this decides which file is named, never who may fetch it. */
export function resolveDataUrl(root: object, url: string): string { return resolvePath(url, root); }
/** (the names these had while data kept a folder of its own, apart from assets) */
export { setAppBase as setAppDataBase, provideBuildingBase as provideBuildingDataBase } from "./asset-base.js";

/** A DataSource is a Dataset whose value arrives over HTTP (language §9): a
 *  reactive remote resource whose LIFECYCLE is reactive state — screens
 *  derive from `.loading`/`.loaded`/`.failed` with ordinary constraints
 *  instead of imperative show/hide. One arrival is one write burst in one
 *  turn: value + status settle together, ahead of one frame. */
/** Declare token → the Fetch API's own spelling. `same-origin` cannot be a
 *  token (the hyphen is subtraction), so the language spells it camelCase and
 *  the translation happens here — the same shape `blendMode` uses for CSS's
 *  hyphenated blend modes (colorDodge → color-dodge). */
const FETCH_CREDENTIALS: Record<string, RequestCredentials> = {
  omit: "omit", sameOrigin: "same-origin", include: "include",
};

/** Why a request failed — DataSource.failure, and a Stream's. A closed set, so
 *  `onError` can tell retry from report, and a write's caller whether it was
 *  carried out: not for `unsent`, `rejected`; unknown for `offline`,
 *  `networkError`, `timedOut`, `serverError`; yes for `unreadable` (the server
 *  said yes; its reply could not be read). */
export type RequestFailureKind = "none" | "unsent" | "offline" | "networkError" | "timedOut" | "rejected" | "serverError" | "unreadable";
class RequestFailure extends Error {
  constructor(readonly kind: RequestFailureKind, message: string) { super(message); }
}

/** Data a source loaded is landing: from the response's write until the settle
 *  it opens closes. A list's first rows built then arrive without entering
 *  (replicate.ts); rows the program writes itself are arrivals like any other. */
let loadsLanding = 0;
export function dataLanding(): boolean { return loadsLanding > 0; }
function landData(write: () => void): void {
  loadsLanding++;
  afterSettle(() => { loadsLanding--; });
  write();
}

export class DataSource extends Dataset {
  declare url: string;
  /** What the bytes ARE: "json" (the default — parsed, `:path` navigable),
   *  "text" (the raw string as `value` — a Markdown article, a source file), or
   *  "bytes" (the raw bytes as a Uint8Array — data the program reads itself;
   *  pictures and sounds have their own views). Text is a first-class material:
   *  an authored .md is fetched directly, no JSON-wrapping projection beside it. */
  declare format: "json" | "text" | "bytes";
  /** The HTTP method — "GET" (the default) or a body-carrying verb. A non-GET
   *  request sends `body`, so a Declare app can POST to a real REST API without
   *  a backend-for-frontend shim (field report A9). */
  declare method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** The request payload for a non-GET `method`: an object or array is
   *  JSON-encoded (with a JSON `Content-Type`); a string is sent verbatim (the
   *  caller's own encoding); null = no body. Ignored for a GET. */
  declare body: unknown;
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
  declare credentials: "omit" | "sameOrigin" | "include";
  /** Seconds a request may go with nothing arriving before it is given up
   *  (`failure` = timedOut); 0 = no limit. */
  declare timeout: number;
  /** Why the last request failed — a closed set (RequestFailureKind). */
  declare failure: RequestFailureKind;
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
  declare headers: Record<string, string> | null;
  /** The request's two facts: one is in flight; the last one failed. Both
   *  are about the REQUEST — `loaded` (below) is about the value, so a
   *  source is `loaded && loading` for the whole of a refresh: the old
   *  document showing, the new one on its way. */
  declare loading: boolean;
  declare failed: boolean;
  declare error: string | null;
  /** What the server ANSWERED, kept apart from whether it worked. `statusCode`
   *  is the HTTP status (0 before a reply, or when the request never reached
   *  one); `errorBody` is the refusal's payload — parsed when it is JSON, the
   *  raw text otherwise. `error` stays the one-line message, `value` stays the
   *  success value: a failed fetch never writes `value`, so a retry-vs-report
   *  decision can read the code without any of the three fighting. */
  declare statusCode: number;
  declare errorBody: unknown;
  /** The shape a refusal's body is declared to have, or null: `errorBody` is
   *  checked against it when it arrives, as `value` is against `schema`. */
  declare errorSchema: DataShape | null;
  /** The reply's headers, names lowercased — `{ "content-type": …, "etag": … }`
   *  — the paging link, the rate limit, the version tag. Set with `statusCode`
   *  on every reply, a refusal's included; null before one. */
  declare responseHeaders: Record<string, string> | null;

  /** A document is present. True from the first arrival on, through every
   *  later fetch (a refetch never drops it — `value` keeps the last good
   *  document until the new one lands), until `clear()`. A tracked read of
   *  `value`, so a constraint on it wakes exactly when presence changes. */
  get loaded(): boolean { return this.value != null; }

  /** `autoFetch = true`: fetch whenever a NON-EMPTY url arrives or changes — the
   *  reactive-address case, where the url derives from late-landing state
   *  (`url = { app.hostProvided("program", "") != "" ? … : "" }`) and no handler exists to call
   *  fetch() at the right moment. Push-driven off the url/autoFetch slots; a
   *  re-derive to the SAME address never refetches. Resolves the recorded
   *  auto-fetch question: explicit fetch() stays the default, autoFetch is opt-in. */
  declare autoFetch: boolean;
  private autoUrl = "";
  /** The address the value came from, as the program wrote it. */
  $from = "";

  $maybeAuto(): void {
    if (!this.autoFetch) return;
    // The decision waits for the settle's close, always: the request is made from
    // the source as the whole tree settled it. Within a settle, the same assignment
    // that changes the address can take the view holding this source away (`exists`
    // turning false as the location empties the slug), and a source that is leaving
    // must not fetch on its way out. While the tree is being built, `url` takes its
    // value before the attributes declared after it are bound: a request made then
    // went out without its `headers` (RealWorld run 3: a signed-in reload sent
    // GET /user with no Authorization and was answered 401), or on a first value a
    // later attribute was about to change (Front page run 4: the phone ad sizes at
    // a desk width). A source discarded before the settle closes drops the step
    // (Node.afterSettle); one still alive decides on the address as it was left.
    if (!this.$autoQueued) {
      this.$autoQueued = true;
      afterSettle(() => { this.$autoQueued = false; if (!this.$gone) this.$autoNow(); });
    }
  }
  private $autoQueued = false;
  private $autoNow(): void {
    if (!this.autoFetch) return;
    if (this.url === "") {
      // Going empty RESETS the memo: the contract is "fetch whenever a
      // non-empty url arrives or changes", and A → "" → A is an arrival.
      // Keeping the memo across the empty state made the second visit to a
      // screen show the first visit's data — silently, on the most ordinary
      // navigation shape there is.
      this.autoUrl = "";
      return;
    }
    if (this.url === this.autoUrl) return;
    this.autoUrl = this.url;
    this.autoCalling = true;
    try { void this.$host.fetch(); } finally { this.autoCalling = false; }
  }

  /** Discards a superseded request: only the latest fetch/clear may land
   *  (the Image loader's sequence discipline). */
  private seq = 0;
  /** The request in flight, to stop when a newer one supersedes it or clear()
   *  drops it — so a stale reply is not merely ignored but never downloaded. */
  private inFlight: AbortController | null = null;
  /** Whether the request in flight is a write — not stopped when superseded. */
  private inFlightWrite = false;

  /** The fetch init from `method`/`body`/`credentials`. A GET with
   *  `credentials` unset (or `sameOrigin`, its own default) sends neither —
   *  a bare url, unchanged from before `credentials` existed. A non-GET
   *  carries `body`: an object/array is JSON-encoded with a JSON
   *  `Content-Type`; a string is sent verbatim. `credentials` is added
   *  whenever it differs from `sameOrigin` (the fetch default), GET or not,
   *  since it's independent of the verb. */
  private $requestInit(): RequestInit | undefined {
    const method = (this.method || "GET").toUpperCase();
    const init: RequestInit = {};
    if (method !== "GET") {
      init.method = method;
      const body = this.body;
      if (body != null) {
        if (typeof body === "string") init.body = body;
        else { init.body = JSON.stringify(body); init.headers = { "Content-Type": "application/json" }; }
      }
    }
    // Authored headers merge OVER the ones set above, so an explicit
    // Content-Type wins over the JSON default and everything else adds. A
    // header slot is ordinary reactive state, so a token arriving later is
    // simply a changed value — nothing to re-wire.
    const authored = this.headers;
    if (authored !== null && typeof authored === "object") {
      const merged: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
      // An EMPTY value drops the header rather than sending it blank: the
      // reactive idiom for "only when signed in" is
      // `Authorization: token ? "Bearer " + token : ""`, and a bare
      // `Authorization:` on the wire is worse than none (some gateways 401 on
      // it). null/undefined drop for the same reason.
      for (const [k, v] of Object.entries(authored)) if (v != null && v !== "") merged[k] = String(v);
      if (Object.keys(merged).length > 0) init.headers = merged;
    }
    if (this.credentials && this.credentials !== "sameOrigin") init.credentials = FETCH_CREDENTIALS[this.credentials];
    return Object.keys(init).length > 0 ? init : undefined;
  }

  /** Fetch `url` over HTTP. Explicit by design — the weather app's entry screen
   *  decides when (`doEnterDown() { weatherData.fetch() }`); `autoFetch = true` is the
   *  opt-in for reactive addresses (above). A non-GET `method` sends `body`. */
  fetch(): Promise<void> {
    // Called while a settle is under way (an onChange, an attribute's push), the
    // settle below can't run: what the handler just wrote hasn't reached `url`
    // yet. The request starts once this settle has returned (its own after-steps
    // still run inside it), so it reads the address the write made. autoFetch's
    // own call is the exception: it runs off `url`'s push, so the address is
    // already the settled one (it still calls fetch(), so an override sees it).
    if (isSettling() && !this.autoCalling) return Promise.resolve().then(() => this.$request());
    return this.$request();
  }
  private autoCalling = false;

  /** The request itself. */
  private async $request(): Promise<void> {
    // THE REQUEST AS THE PROGRAM'S VALUES STAND (declare.md §5; field report
    // 2026-08-05, three runs): a handler that writes what this source's `url` or
    // `body` derives from, then calls fetch(), sends the new request, not the old
    // one — its address and body are worked out from the values as they stand.
    // (A store with no instance to ask settles instead.)
    const host = (this as unknown as { $host?: StoreHost }).$host;
    if (host?.prepareRequest !== undefined) host.prepareRequest(); else settle();
    // …and only then take this request's number: the settle can start a request of
    // its own (autoFetch, on the address the write changed), and the one taken
    // before it would make THAT the newest, which this one then aborts — both lost,
    // the source failed with an abort (Venue run 21). Numbered after, this request
    // is the newest, and the one it aborts is the older.
    const seq = ++this.seq;
    // The address is read ONCE and carried: `url` is a slot like any other, so a
    // constraint may re-settle it while this request is in flight, and a message
    // that re-read `this.url` after the await named an address that was never
    // requested — the failure reports a different server than it talked to.
    // Resolved in THIS APP's folder (asset-base.ts): on a page running several
    // programs, a relative url means this program's folder, not its host's.
    const from = this.url;
    const url = resolvePath(from, this.$host.root());
    setBound(this, "loading", true);
    setBound(this, "failed", false);
    setBound(this, "failure", "none");
    setBound(this, "error", null);
    setBound(this, "statusCode", 0);
    setBound(this, "errorBody", null);
    setBound(this, "responseHeaders", null);
    const write = (this.method || "GET").toUpperCase() !== "GET";
    // the request this one supersedes: a read is stopped; a write is not —
    // stopping it would not un-send it — but its answer will land nowhere
    if (this.inFlight !== null) {
      if (this.inFlightWrite) console.warn(`[Declare] ${sourceLabel(this)} was asked again while its ${(this.method || "GET").toUpperCase()} was in flight — the earlier request may still be carried out, but its answer is lost`);
      else this.inFlight.abort();
    }
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    this.inFlight = ctl;
    this.inFlightWrite = write;
    // THE SILENCE TIMER. `timeout` is how long the request may go with nothing
    // arriving — no connection, no headers, a gap while the body streams in —
    // not its total time, so a large reply on a slow line that keeps arriving
    // never times out (URLSession's request timeout, OkHttp's read timeout).
    // It races every wait rather than trusting the abort alone: a transport
    // that ignores the signal (a test stub, a host bridge) would otherwise hang
    // the request — and a Form's `pending` — forever.
    const limit = typeof this.timeout === "number" && this.timeout > 0 ? this.timeout : 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stall: (e: RequestFailure) => void = () => {};
    const stalled = new Promise<never>((_, reject) => { stall = reject; });
    stalled.catch(() => {});
    const quiet = (): void => {
      if (timer !== null) clearTimeout(timer);
      if (limit === 0) return;
      timer = setTimeout(() => {
        timer = null;
        ctl?.abort();
        stall(new RequestFailure("timedOut", write ? diag`no answer from ${url} for ${limit} s — it may or may not have been carried out` : diag`no answer from ${url} for ${limit} s`));
      }, limit * 1000);
    };
    const waiting = <T>(p: Promise<T>): Promise<T> => { p.catch(() => {}); return Promise.race([p, stalled]); };
    let sent = false;
    let answered = false;   // a 2xx arrived: a write was carried out, whatever happens to the reply
    let asked = -1;         // the profiler's record of this request (reactive.ts profileRequest)
    try {
      const init = this.$requestInit();
      // a body holding the person's files goes as a form, a file in each file
      // part (files.ts); its multipart Content-Type is the platform's to set
      if (init?.method !== undefined && this.body != null) {
        const form = await formBody(this.body);
        if (form !== null) {
          init.body = form;
          if (init.headers !== undefined) {
            const h = { ...(init.headers as Record<string, string>) };
            for (const k of Object.keys(h)) if (k.toLowerCase() === "content-type") delete h[k];
            init.headers = h;
          }
        }
      }
      // a request the platform can't make — a malformed address, a header or
      // method it refuses — fails here, before anything leaves: `unsent`. (On a
      // page only: headless, a relative address has no base to resolve against.)
      const loc = (globalThis as { location?: { href?: string } }).location?.href;
      if (typeof Request === "function" && typeof loc === "string") {
        try { new Request(new URL(url, loc), init); }
        catch (e) { throw new RequestFailure("unsent", `the request to ${url} could not be made — ${(e as Error).message}`); }
      }
      sent = true;
      quiet();
      asked = profileRequest("data", this.$host.node?.() ?? this, url);
      const t0 = metricNow();
      const res = await waiting(transport(url, ctl === null ? init : { ...init, signal: ctl.signal }));
      quiet();
      // the request's time, and the bytes the server says it sent (RuntimeMetrics' data.network)
      noteRequest(metricNow() - t0, Number(res.headers?.get?.("content-length")) || 0);
      if (seq === this.seq) {
        setBound(this, "statusCode", res.status);
        setBound(this, "responseHeaders", headerRecord(res.headers));
      }
      // 304: what was asked is unchanged (an If-None-Match the app sent) — the
      // value stands, and that is an arrival
      if (res.status === 304) {
        if (timer !== null) clearTimeout(timer);
        if (seq !== this.seq) return;
        if (this.inFlight === ctl) this.inFlight = null;
        setBound(this, "loading", false);
        const h = this.$host.handler("onLoad");
        if (h !== undefined) {
          try { h(); }
          catch (e) { console.error(`[Declare] onLoad on ${labelOf(this)} threw: ${(e as Error)?.message ?? e}`, e); }
        }
        return;
      }
      if (!res.ok) {
        // The BODY of a refusal is the part that says why — the field that
        // failed, the rate-limit reset, the validation list. Throwing on the
        // status line alone discarded it, leaving `.error` with a number and
        // the author with nothing to act on. Read it before raising.
        // Reading the body is best-effort: it may be absent, already consumed,
        // or truncated mid-flight, and none of that may be allowed to replace
        // the real failure — an unreadable body must still report `HTTP 404`,
        // never `res.text is not a function`.
        let raw = "";
        try { raw = typeof res.text === "function" ? await waiting(res.text()) : ""; } catch { raw = ""; }
        const body = parseProblem(raw);
        // a declared refusal shape holds the body to it: one that does not
        // match is not the declared type, so it is not handed over as one
        const misfit = this.errorSchema != null && body !== null ? validateDoc(body, this.errorSchema) : null;
        if (seq === this.seq) setBound(this, "errorBody", misfit === null ? body : null);
        // a 4xx is the server's decision (a write was not carried out); a 5xx —
        // a gateway's 502/503/504 among them — is the server failing, and a
        // write's outcome is not known
        throw new RequestFailure(res.status >= 500 ? "serverError" : "rejected", misfit !== null ? diag`HTTP ${res.status} for ${url} — its body does not match errorSchema: ${misfit}` : diag`HTTP ${res.status} for ${url}`);
      }
      answered = true;
      const value = await this.$readBody(res, quiet, waiting);
      if (seq !== this.seq) return; // superseded
      if (this.inFlight === ctl) this.inFlight = null;
      // Validate on receipt (B4, language §9): malformed data lands in
      // `.failed`/`.error` with the pointed path — never `undefined` three
      // layers into a binding. Schema presence is the only switch.
      if (this.schema !== null && this.format === "json") {
        const err = validateDoc(value, this.schema);
        if (err !== null) throw new RequestFailure("unreadable", diag`the response does not match the schema — ${err}`);
      }
      if (timer !== null) clearTimeout(timer);
      profileAnswered(asked, true, Number(res.headers?.get?.("content-length")) || 0);
      // with how long it waited: a screen slow because it waits shows here, not in any turn
      noteOrigin(`${sourceLabel(this)} arrived (waited ${waitedText(metricNow() - t0)})`, this);
      if (this.$watch !== null) this.$watch.before();
      this.$from = from;
      landData(() => setBound(this, "value", value));
      setBound(this, "loading", false);
      // the arrival EVENT (`onLoad`), after value+flags settle: the hook for
      // work a constraint must not do — publish, chain a dependent fetch. The
      // flags stay the constraint-facing surface.
      const h = this.$host.handler("onLoad");
      // Its OWN catch: a throwing onLoad used to fall into the fetch's catch
      // below and mark the SOURCE as failed — the data had arrived; the
      // handler was the problem. Loud, attributed, never re-labelled.
      if (h !== undefined) {
        try { h(); }
        catch (e) { console.error(`[Declare] onLoad on ${labelOf(this)} threw: ${(e as Error)?.message ?? e}`, e); }
      }
    } catch (e) {
      if (timer !== null) clearTimeout(timer);
      if (seq !== this.seq) return; // superseded (or stopped by clear()): nothing to report
      // stopped by a newer request: not a failure — but a timeout aborts too
      if (ctl !== null && ctl.signal.aborted && !(e instanceof RequestFailure && e.kind === "timedOut")) return;
      if (this.inFlight === ctl) this.inFlight = null;
      // WHY, as a closed set: what the program can do next differs by kind,
      // and for a write, whether it was carried out (DataSource.failure)
      // after a 2xx, whatever went wrong went wrong with the reply: the server
      // said yes (`unreadable`); a network failure while the platform says it
      // is offline is `offline` — decided now, not before sending, since
      // `navigator.onLine` is only a hint (a VPN, a service worker, a LAN server)
      const offline = (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;
      const kind: RequestFailureKind = answered ? "unreadable"
        : e instanceof RequestFailure ? e.kind
        : !sent ? "unsent"
        : offline ? "offline" : "networkError";
      profileAnswered(asked, false);
      noteOrigin(`${sourceLabel(this)} failed`, this);
      const said = e instanceof Error ? e.message : String(e);
      noteFailure("fetch", `${sourceLabel(this)} (${url})`, said);
      setBound(this, "error", answered && !(e instanceof RequestFailure && e.kind === "unreadable")
        ? diag`the reply from ${url} could not be read (${said}) — the request itself was carried out` : said);
      setBound(this, "failure", kind);
      setBound(this, "failed", true);
      setBound(this, "loading", false);
      // the failure EVENT (`onError`), onLoad's mirror: once per failed fetch,
      // after the flags are set — so work that follows a reply either way (the
      // next write in a queue, a retry) has a handler for each outcome
      const h = this.$host.handler("onError");
      if (h !== undefined) {
        try { h(); }
        catch (e2) { console.error(`[Declare] onError on ${labelOf(this)} threw: ${(e2 as Error)?.message ?? e2}`, e2); }
      }
    }
  }

  /** The reply's body, as `format` says. Read as a stream where the platform
   *  gives one, each chunk resetting the silence timer; a reply that says it is
   *  JSON and isn't — an HTML error page served with 200 — is `invalid`, the
   *  server having answered, not the network having failed. */
  private async $readBody(res: Response, quiet: () => void, waiting: <T>(p: Promise<T>) => Promise<T>): Promise<unknown> {
    // 204/205 succeed with no body by definition; parsing one as JSON threw,
    // and a successful DELETE landed in `.failed`.
    if (res.status === 204 || res.status === 205) return null;
    const stream = (res as { body?: { getReader?: () => ReadableStreamDefaultReader<Uint8Array> } | null }).body;
    let bytes: Uint8Array | null = null;
    if (stream != null && typeof stream.getReader === "function") {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await waiting(reader.read());
        quiet();
        if (done) break;
        if (value !== undefined) { chunks.push(value); size += value.byteLength; }
      }
      bytes = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
    }
    if (this.format === "bytes") return bytes ?? new Uint8Array(await waiting(res.arrayBuffer()));
    const text = bytes !== null ? new TextDecoder().decode(bytes) : typeof res.text === "function" ? await waiting(res.text()) : null;
    if (this.format === "text") return text;
    if (text === null) {
      // a transport with no body stream and no text (a stub): its own json()
      try { return await waiting(res.json()); }
      catch (e) { if (e instanceof SyntaxError) throw new RequestFailure("unreadable", `the reply is not JSON — ${e.message}`); throw e; }
    }
    if (text.trim() === "") return null;   // a 200 or 202 that says nothing
    try { return JSON.parse(text); }
    catch (e) { throw new RequestFailure("unreadable", `the reply is not JSON — ${(e as Error).message}`); }
  }

  /** Discarded with a request in flight: a read is stopped (nothing is left
   *  to show it); a write is not — it may already be carried out — but its
   *  answer has nowhere to land, and the program never learns it. Said, in a
   *  dev build: a save that lives inside what closes (a sheet, a screen) is
   *  the shape that loses it. */
  override $teardown(): void {
    if (this.inFlight !== null) {
      this.seq++;   // whatever comes back lands nowhere
      if ((this.method || "GET").toUpperCase() !== "GET") {
        console.warn(`[Declare] ${sourceLabel(this)} was removed while its ${(this.method || "GET").toUpperCase()} was in flight — the request may still be carried out, but its answer is lost: onLoad and onError will not run. Keep a write's source where it outlives what it sends from (a sheet, a screen).`);
      } else {
        this.inFlight.abort();
      }
      this.inFlight = null;
    }
    super.$teardown();
  }

  /** As if never fetched (the doc's "back to the entry screen —
   *  declaratively"): no document, so `loaded` drops; no request, no failure. */
  clear(): void {
    this.seq++;
    this.inFlight?.abort();
    this.inFlight = null;
    setBound(this, "value", null);
    setBound(this, "error", null);
    setBound(this, "statusCode", 0);
    setBound(this, "errorBody", null);
    setBound(this, "responseHeaders", null);
    setBound(this, "loading", false);
    setBound(this, "failed", false);
  }
}

/** A reply's headers as a plain record, names lowercased — what
 *  `responseHeaders` reads. null when the transport gave none (a test stub). */
function headerRecord(h: unknown): Record<string, string> | null {
  if (h == null || typeof (h as { forEach?: unknown }).forEach !== "function") return null;
  const out: Record<string, string> = {};
  (h as { forEach(fn: (v: string, k: string) => void): void }).forEach((v, k) => { out[String(k).toLowerCase()] = String(v); });
  return out;
}

/** A request's wait, as a turn's cause names it: "38 ms", "1.4 s". */
function waitedText(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const sourceLabel = labelOf;

defineSlots(DataSource, {
  // both pushes route through maybeAuto, so `autoFetch = true` + a url that lands
  // later (or the reverse order) fetches exactly once per distinct address
  url: { def: "", push: (d, _v) => (d as DataSource).$maybeAuto() },
  autoFetch: { def: false, push: (d, _v) => (d as DataSource).$maybeAuto() },
  format: { def: "json" },
  method: { def: "GET" },
  body: { def: null },
  headers: { def: null },
  loading: { def: false },
  failed: { def: false },
  error: { def: null },
  // 0 = no reply yet (or none ever arrived) — distinct from every real HTTP
  // code, so a constraint can tell "not asked" from "asked and refused".
  statusCode: { def: 0 },
  errorBody: { def: null },
  errorSchema: { def: null },
  responseHeaders: { def: null },
  // seconds a request may go with nothing arriving; 0 = no limit
  timeout: { def: 60 },
  failure: { def: "none" },
});

/** The tag of the dataset that holds `v`, a raw value; refused where none does. */
function heldBy(v: unknown, context: string): NonNullable<ReturnType<typeof TAGS.get>> {
  if (!isContainer(v)) {
    throw new DeclareError(
      `${context}: a datapath is a place in a dataset — got ${typeof v} (point at an object or array; read leaf fields with :path)`
    );
  }
  const tag = TAGS.get(v);
  if (tag === undefined) {
    throw new DeclareError(
      `${context}: this value belongs to no Dataset/DataSource — a cursor can only point into declared data. For records you compute, derive a Dataset beside the view — 'items: Dataset [ contents = { … } ]' — and point at it: 'datapath = { this.items.value }'`
    );
  }
  return tag;
}

/** What a `datapath = { … }` answered, which has to be in a dataset (or nothing yet): its rows are
 *  written back there, and checked by its schema. A computed array or record is refused here, where
 *  it is given, and not at the write that would have nowhere to land. */
export function inDeclaredData(v: unknown, context: () => string): unknown {
  if (v !== null && v !== undefined && !inDataset(v)) heldBy(unwrapValue(v), context());
  return v;
}

/** Turn a `datapath = { expr }` result into a place. The value must be a
 *  container that belongs to a dataset (its adoption tag says which, and
 *  where); the location is re-verified by navigation — registering a tracked
 *  read of every step, so a structural change anywhere on the chain re-runs
 *  the cursor — and healed by an identity search when the structure shifted
 *  underneath the tag. null/undefined mean "no cursor yet" (a source that
 *  has not loaded). */
export function toCursor(v: unknown, context: string): Cursor | null {
  if (v === null || v === undefined) return null;
  const raw = unwrapValue(v) as object;   // a tracked view unwraps to the tagged raw container
  const tag = heldBy(raw, context);
  let path = pathOf(tag);
  if (resolveTracked(tag.data, path) !== raw) {
    const healed = locateByIdentity(unwrapValue(tag.data.value), raw, []);
    if (healed === null) {
      // its own dataset moved on; a derived dataset that holds it is its place now
      for (const ref of DERIVED_LIST) {
        const d = ref.deref();
        if (d === undefined || d === tag.data) continue;
        const at = locateByIdentity(unwrapValue(d.value), raw, []);
        if (at === null) continue;
        TAGS.set(raw, { data: d, up: null, key: "", at });
        resolveTracked(d, at);
        return d.$cursorAt(at);
      }
      throw new DeclareError(`${context}: this value is no longer anywhere in its dataset`);
    }
    tag.at = path = healed;
    resolveTracked(tag.data, path); // track the healed chain
  }
  return tag.data.$cursorAt(path);
}

/** Navigate `path`, registering a tracked read at EVERY step (unlike
 *  Dataset.read's deepest-slot rule): a cursor stands on its whole chain. */
function resolveTracked(data: Dataset, path: readonly string[]): unknown {
  let cur: unknown = unwrapValue(data.value); // tracked (the slot edge), then the RAW tree
  for (const seg of path) {
    if (!isContainer(cur)) return undefined;
    if (isTracking()) cellAt(cur, seg).track();
    cur = getOwn(cur, seg);
  }
  return cur;
}

/** Where a write to `container` (in the DERIVED dataset `data`, at `segs`) goes:
 *  the source it was selected from, at its current place there — or a
 *  refusal, when its own code made it. The home's path is
 *  re-verified and, when the source's structure shifted, healed by identity
 *  (writes are rare; the walk is paid only then). */
function homeOf(data: Dataset, container: object, segs: readonly string[], verb: string): { data: Dataset; path: string[] } {
  const t = TAGS.get(container);
  const name = data.$host.name() ?? "this dataset";
  if (t === undefined || t.data === data) {
    throw new DeclareError(
      `'${showPath(segs)}' refuses this ${verb} — ${name} computes its value with contents, and this part was made by that computation, not taken from a source; the next recompute would replace it. Write the source dataset instead (what a row needs beyond its record, compute in the row)`
    );
  }
  let path = pathOf(t);
  if (resolveRaw(t.data, path) !== container) {
    const healed = locateByIdentity(unwrapValue(t.data.value), container, []);
    if (healed === null) {
      throw new DeclareError(`'${showPath(segs)}' refuses this ${verb} — the record ${name} holds is no longer in ${t.data.$host.name() ?? "its source"}`);
    }
    t.at = path = healed;
  }
  return { data: t.data, path };
}

/** The slot that holds `v` in its own dataset — `(parent, key)`, the cell a
 *  write beneath `v` wakes as an ancestor. The tag's path is re-verified and,
 *  when the source's structure shifted, healed: within the same array first
 *  (an insert or removal ahead of it, a move), else by identity, as homeOf
 *  heals. Null when `v` is the source's whole value or has left it. */
function homeSlot(v: object): [object, string] | null {
  const t = TAGS.get(v);
  if (t === undefined) return null;
  let path = pathOf(t);
  if (path.length === 0) return null;
  let parent = resolveRaw(t.data, path.slice(0, -1));
  if (isContainer(parent) && getOwn(parent, path[path.length - 1]) === v) return [parent, path[path.length - 1]];
  const i = Array.isArray(parent) ? parent.indexOf(v) : -1;
  if (i >= 0) path = [...path.slice(0, -1), String(i)];
  else {
    const healed = locateByIdentity(unwrapValue(untracked(() => t.data.value)), v, []);
    if (healed === null || healed.length === 0) return null;
    path = healed;
    parent = resolveRaw(t.data, path.slice(0, -1));
  }
  t.at = path;
  return [parent as object, path[path.length - 1]];
}

/** Region cells as `<dataset> /pointer` — a tracked rule's data reads, named
 *  for tooling (inspect.ts explain). Walks each dataset's value once; a record
 *  two datasets hold is named where it is met first (`datasets` in tree order,
 *  so a source before what derives from it, as a rule is usually declared). */
export function nameDataCells(datasets: readonly { data: Dataset; name: string }[], cells: readonly number[]): string[] {
  const want = new Set(cells);
  const out: string[] = [];
  const seen = new Set<object>();
  const walk = (v: unknown, path: string[], name: string): void => {
    if (!isContainer(v) || seen.has(v)) return;
    seen.add(v);
    const cs = CELLS.get(v);
    if (cs !== undefined) for (const [k, c] of cs) if (c.id >= 0 && want.has(c.id)) { want.delete(c.id); out.push(`${name} ${showPath([...path, k])}`); }
    for (const k of Object.keys(v)) walk(v[k], [...path, k], name);
  };
  for (const { data, name } of datasets) if (want.size > 0) walk(unwrapValue(untracked(() => data.value)), [], name);
  return out;
}

/** The record each replicated row presents, and the dataset's shape count
 *  when its cursor was set (replicate.ts). Between a structural change and the
 *  settle that re-points the rows, a row's positional cursor can name another
 *  record or none — the second of two rows removed in one frame read its own
 *  id as empty, and removed nothing. */
const ROW_RECORDS = new WeakMap<object, { rec: object; shape: number; gone?: Cell }>();

/** Views a replicator presents (a row, plain or windowed): each stands for a
 *  RECORD, and its replicator re-points it when that record moves. Every other
 *  view with a cursor stands for a PLACE — standOnPlace. */
const PRESENTED = new WeakSet<object>();
export function markPresented(row: object): void { PRESENTED.add(row); }

/** A read through a view's cursor depends on the place the cursor names, not
 *  only on the record it found there. The deepest-slot rule tracks the record's
 *  field, which an insert, removal or move ahead of it never touches — so a lone
 *  view on `:rows[0]`, or on `{ app.latest }` (whose cursor for "rows.0" compares
 *  equal after a new record lands there), went on showing the record that had
 *  left (Cadence run 24: its flow deleted the wrong session). Its reads also stand
 *  on the cursor's whole path, as a cursor itself does (toCursor); a presented
 *  row does not, since its replicator moves it with its record. */
export function standOnPlace(owner: object, cursor: Cursor): void {
  if (!PRESENTED.has(owner) && isTracking()) resolveTracked(cursor.data, cursor.path);
}

/** The replicator's half: `row` presents the record at `path` (or nothing). */
export function noteRowRecord(row: object, data: Dataset, path: readonly string[]): void {
  PRESENTED.add(row);
  const rec = resolveRaw(data, path);
  // a read that found the row's record gone (rowPlace) stands on `gone`: the
  // re-point wakes it, since a record replaced in place leaves the cursor —
  // the reader's other dependency — equal
  const gone = ROW_RECORDS.get(row)?.gone;
  if (rec !== null && typeof rec === "object") ROW_RECORDS.set(row, { rec, shape: data.$shape, ...(gone !== undefined ? { gone } : {}) });
  else ROW_RECORDS.delete(row);
  gone?.changed();
}

/** Where a row's reads go: its cursor's path while that still holds its
 *  record; the record's new place in the same array when it has moved; the
 *  record itself when it has left the dataset (it reads as it last was, and
 *  takes no writes) — until the settle re-points the row. */
export function rowPlace(owner: object, cursor: Cursor): { path: readonly string[] } | { rec: object } {
  const r = ROW_RECORDS.get(owner);
  if (r === undefined || r.shape === cursor.data.$shape) return { path: cursor.path };
  if (resolveRaw(cursor.data, cursor.path) === r.rec) { r.shape = cursor.data.$shape; return { path: cursor.path }; }
  const up = cursor.path.slice(0, -1);
  const arr = resolveRaw(cursor.data, up);
  if (Array.isArray(arr)) { const i = arr.indexOf(r.rec); if (i >= 0) return { path: [...up, String(i)] }; }
  if (isTracking()) {
    if (r.gone === undefined) { r.gone = new Cell(); RETIRE?.register(owner, new Map([["", r.gone]])); }
    r.gone.track();
  }
  return { rec: r.rec };
}

/** Navigate `path` in the raw tree, untracked. */
function resolveRaw(data: Dataset, path: readonly string[]): unknown {
  let cur: unknown = unwrapValue(data.value);
  for (const seg of path) {
    if (!isContainer(cur)) return undefined;
    cur = getOwn(cur, seg);
  }
  return cur;
}

function locateByIdentity(cur: unknown, target: object, path: string[]): string[] | null {
  if (cur === target) return path;
  if (!isContainer(cur)) return null;
  for (const k of Object.keys(cur)) {
    const found = locateByIdentity(getOwn(cur, k), target, [...path, k]);
    if (found !== null) return found;
  }
  return null;
}

/** Coerce a data value into a typed attribute slot (the dynamic mode's
 *  boundary: no schema yet, so shape arrives at runtime). Unresolved (null)
 *  falls back to `def` — the slot's declared default, per the doc ("an
 *  unresolved path yields null, and the bound attribute falls back to its
 *  default"). Numbers and booleans render into string slots (the doc binds
 *  `text = :item.condition.temp`, an int), and text that names a color into a
 *  color; anything else must match the
 *  slot's type or it reads as unresolved. Recorded as an open question —
 *  these rules are language surface. */
export function coerceData(type: AttrType, v: unknown, def: unknown): unknown {
  if (v === null || v === undefined) return def;
  switch (type.kind) {
    case "string":
      return typeof v === "string" ? v
        : typeof v === "number" || typeof v === "boolean" ? String(v)
        : def;
    case "number":
    case "length":
      return typeof v === "number" ? v : v === null && type.kind === "number" && type.nullable === true ? null : def;
    case "radius":
    case "inset":
      // a number, or the four corners as a data-borne list of four numbers
      return typeof v === "number" ? v
        : Array.isArray(v) && v.length === 4 && v.every((c) => typeof c === "number") ? v
        : def;
    case "boolean":
      return typeof v === "boolean" ? v : v === null && type.nullable === true ? null : def;
    case "flex":
      return typeof v === "boolean" || typeof v === "number" ? v : def;
    case "color":
    case "fill":
      // text that names a color is one ("#C33", "crimson"), as it is from a { }; text that names none is said
      if (typeof v === "string") return toColor(v) ?? def;
      // Dynamic-mode data can carry a solid color (an opaque number); the
      // structured decoration forms are source-side values, not data.
      return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffff ? v : def;
    case "shape":
      return typeof v === "string" ? v : def;
    case "dataschema":
      return def; // a shape is declaration surface, never a data read
    case "enum":
      return typeof v === "string" && type.tokens.includes(v) || type.boolean === true && typeof v === "boolean" ? v : def;
    // the records door: a data-borne array/record binds as itself
    case "array":
      return Array.isArray(v) ? v : def;
    case "object":
      return type.written !== undefined ? v : typeof v === "object" ? v : def;   // a TypeScript type: TypeScript's to judge
    case "view":
      return def; // a View reference never arrives from data
    case "record":
      // a schema-typed slot (`sel: Task`) accepts a data-borne record; the
      // house token records (Theme) never arrive from data
      return type.data === true && typeof v === "object" && !Array.isArray(v) ? v : def;
    case "cursor":
    case "class":
    case "fn":
    case "stroke":
    case "glyphStroke":
    case "shadow":
    case "filter":
    case "mask":
    case "easing":
    case "font":
    case "faceSource":
    case "faceWeight":
    case "slotref":
    case "memberrefs":
    case "scroll":
      return def; // never data-bound in a useful form; total for safety
  }
}
