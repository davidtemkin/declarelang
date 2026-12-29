// classes/local-storage — LocalStorage (a Dataset's `storage`): the dataset starts with what it
// last held on this device, and what is written to it is kept as it is written. Its abstract base,
// DeviceStorage, is the type of `Dataset.storage`; both are here, so a program that names neither
// carries neither.
//
// WHAT IS KEPT. One item, the HEAD, under the dataset's real key: each list's order (its records'
// ids), and every other top-level field. Each record of a list whose records all have an `id` of
// their own is an item of its own, `<real key>#<list>/<id>`, so an edit writes one record. A list
// with an id missing or repeated is a field like any other, written whole. A document that is not a
// record (a list, a text) is kept as one field, named "".
//
// THE REAL KEY is the program's folder and its `storageKey`: programs published under one address
// share the browser's storage, and must not meet. A program in an island has its own folder, so it
// keeps what it keeps when it runs alone.
//
// THE KEY IN FORCE. A write belongs to the key in force when it is made (`before`): what is waiting
// is kept under the old one, the new one's data is taken, and then the write is made.
//
// NO SCAN. The store tells what each write added, removed or changed (data.ts StoreWatch); the ids
// of each list are counted as they come, so an edit costs the same however long the list is.
//
// OTHER WINDOWS. The browser tells every other window of a write; this one takes the record or
// field written, unless it has a later change to it waiting here. The later write stands. Two windows
// that write a list's order at the same moment each write one without the other's new record; the
// record is still an item, and that is how it is told from one the other window removed: a removed
// record's item goes BEFORE the order that leaves it out. So the window that finds its record missing
// from an order, and the item there, puts it back.
import { defineClass, descends } from "../engine/describe.js";
import { DeclareError, diag } from "../errors.js";
import {} from "../data.js";
import { validateDoc } from "../data-schema.js";
import { assetBaseFor } from "../asset-base.js";
import { tmplOf, parentOf, rootOf, onForget, alive } from "../engine/store.js";
import { read, value, write } from "../engine/values.js";
import { callHandlerRaw, objectOf } from "../engine/objects.js";
import { addInternalRule, runDue } from "../engine/rules.js";
import { labelOf } from "../engine/facts.js";
import { afterSettle, untracked } from "../reactive.js";
import { currentDeviceStore } from "../device-store.js";
import { storeOf } from "./dataset.js";
import { Node } from "./node.js";
/** How long a change waits, so that a burst of them is one write. */
const PAUSE_MS = 300;
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
const idOf = (r) => {
    const id = isRecord(r) ? r.id : undefined;
    return typeof id === "string" || typeof id === "number" ? String(id) : null;
};
class Keeper {
    h;
    data;
    store;
    isSource;
    /** The key in force; null before the first is taken. */
    key = null;
    /** Its item's name; "" while nothing is kept. */
    real = "";
    lists = new Map();
    /** What the head held when it was last read or written here: each field as text, each list's ids. */
    known = { fields: new Map(), lists: new Map() };
    dirtyFields = new Set();
    dirtyOrder = new Set();
    dirtyRecords = new Map();
    dirtyAll = false;
    /** The data being taken is what is kept, not a change to keep. */
    taking = false;
    /** What the dataset holds is not this key's to keep (a reply for an address it has left). */
    apart = false;
    timer = null;
    constructor(h, data, store, isSource) {
        this.h = h;
        this.data = data;
        this.store = store;
        this.isSource = isSource;
    }
    // ── the key ────────────────────────────────────────────────────────────────────────────────
    /** Take `key` as the one in force. */
    take(key) {
        if (key === this.key) {
            // a DataSource given its address late: the answer kept for it, while it has none
            if (this.isSource && this.real !== "" && this.store.value == null)
                this.load(true);
            return;
        }
        const first = this.key === null;
        this.flush();
        this.key = key;
        this.real = key === "" ? "" : `declare:${folderOf(this.data)}:${encodeURIComponent(key)}`;
        this.apart = false;
        if (this.real !== "")
            for (const k of KEEPERS.values())
                if (k !== this && k.real === this.real) {
                    console.error(`[Declare] ${labelOf(this.data)} and ${labelOf(k.data)} both keep their data under storageKey "${key}" — each will write over the other; give each a key of its own`);
                }
        this.load(first);
    }
    /** The key in force as the program's values stand (a handler may have just moved it). */
    before() {
        if (this.taking)
            return;
        runDue(this.h, "storageKey");
        this.take(String(value(this.h, "storageKey") ?? ""));
    }
    /** The address a DataSource's answer is for. */
    address() {
        if (!this.isSource)
            return "";
        // (asked of the store: the last save is made as the dataset goes)
        if (alive(this.data))
            runDue(this.data, "url");
        return String(this.store.url ?? "");
    }
    // ── reading ────────────────────────────────────────────────────────────────────────────────
    /** Take what is kept; with nothing kept, the data the dataset starts with (`first`: it has it). */
    load(first) {
        this.clean();
        this.known.fields.clear();
        this.known.lists.clear();
        let doc, found = false;
        const s = currentDeviceStore();
        if (this.real !== "" && s !== null) {
            let head = null, text = null;
            try {
                text = s.get(this.real);
            }
            catch (e) {
                this.fail("blocked", said(e));
            }
            if (text !== null) {
                try {
                    head = parseHead(text);
                    if ((head.from ?? "") === this.address()) {
                        doc = this.assemble(head, s);
                        const err = this.store.schema != null ? validateDoc(doc, this.store.schema) : null;
                        if (err !== null)
                            throw new Error(diag `what is kept does not match the schema — ${err}`);
                        found = true;
                        this.note(head);
                    }
                }
                catch (e) {
                    doc = undefined;
                    found = false;
                    this.setAside(text, head);
                    this.fail("unreadable", said(e));
                }
            }
        }
        if (found)
            this.put(doc);
        else if (!first)
            this.put(this.start());
        else
            this.index();
    }
    /** The document `head` names, over the data the dataset starts with. */
    assemble(head, s) {
        const start = this.isSource ? null : this.start();
        const doc = { ...(isRecord(start) && !Object.hasOwn(head.fields, "") && !Object.hasOwn(head.lists, "") ? start : null), ...head.fields };
        for (const f of Object.keys(head.lists)) {
            const rows = [];
            for (const id of head.lists[f]) {
                const t = s.get(this.item(f, id));
                if (t !== null)
                    rows.push(JSON.parse(t));
            }
            doc[f] = rows;
        }
        return Object.hasOwn(doc, "") ? doc[""] : doc;
    }
    /** The data the dataset starts with: its literal body, afresh; a DataSource's none. */
    start() {
        const raw = tmplOf[this.data].raw;
        return raw === undefined ? null : JSON.parse(raw.src);
    }
    put(doc) {
        this.taking = true;
        try {
            if (this.isSource)
                this.store.$from = this.address();
            untracked(() => { this.store.value = doc; });
        }
        finally {
            this.taking = false;
        }
        this.index();
    }
    note(head) {
        this.known.fields = new Map(Object.keys(head.fields).map((f) => [f, JSON.stringify(head.fields[f])]));
        this.known.lists = new Map(Object.keys(head.lists).map((f) => [f, new Set(head.lists[f])]));
    }
    /** What is kept can't be used. A DataSource's can be had again: dropped. A Dataset's is moved to an
     *  item of its own, whole, so that what is kept from now on doesn't write over it. */
    setAside(text, head) {
        const s = currentDeviceStore();
        if (s === null)
            return;
        try {
            const names = head === null ? [] : Object.keys(head.lists).flatMap((f) => head.lists[f].map((id) => this.item(f, id)));
            if (!this.isSource) {
                const items = {};
                for (const n of names) {
                    const t = s.get(n);
                    if (t !== null)
                        items[n] = t;
                }
                s.set(this.real + "#", JSON.stringify({ head: text, items }));
            }
            s.remove(this.real);
            for (const n of names)
                s.remove(n);
        }
        catch { /* no room for it, or no way to: what is kept next writes over it */ }
    }
    // ── what the dataset holds, by field and id ────────────────────────────────────────────────
    fieldsOf() {
        const v = untracked(() => this.store.value);
        return isRecord(v) ? v : { "": v };
    }
    index() {
        this.lists.clear();
        const doc = this.fieldsOf();
        for (const f of Object.keys(doc))
            this.indexField(f, doc[f]);
    }
    indexField(f, v) {
        if (!Array.isArray(v)) {
            this.lists.delete(f);
            return;
        }
        const ids = { by: new Map(), bad: 0 };
        this.lists.set(f, ids);
        for (const r of v)
            this.add(ids, r);
    }
    add(ids, r) {
        const id = idOf(r);
        if (id === null) {
            ids.bad++;
            return;
        }
        const at = ids.by.get(id);
        if (at === undefined)
            ids.by.set(id, { rec: r, n: 1 });
        else {
            at.n++;
            ids.bad++;
            at.rec = r;
        }
    }
    drop(ids, id) {
        if (id === null) {
            ids.bad--;
            return;
        }
        const at = ids.by.get(id);
        if (at === undefined)
            return;
        if (at.n === 1)
            ids.by.delete(id);
        else {
            at.n--;
            ids.bad--;
        }
    }
    replaced() {
        if (this.taking)
            return;
        if (this.isSource)
            this.apart = this.store.$from !== this.address();
        this.index();
        this.dirtyAll = true;
        this.changed();
    }
    wrote(kind, path, now, was) {
        // (what is taken is indexed by what takes it)
        if (this.taking)
            return;
        const v = untracked(() => this.store.value);
        const segs = isRecord(v) ? path : ["", ...path];
        const f = segs[0], ids = this.lists.get(f);
        if (segs.length === 1 || ids === undefined) {
            if (segs.length === 1) {
                this.indexField(f, now);
                this.dirtyOrder.add(f);
                for (const id of this.lists.get(f)?.by.keys() ?? [])
                    this.mark(f, id);
            }
            this.dirtyFields.add(f);
            this.changed();
            return;
        }
        const wasWhole = ids.bad > 0;
        if (segs.length === 2) {
            // an element of the list itself
            if (kind === "set" || kind === "remove")
                this.drop(ids, idOf(was));
            if (kind === "set" || kind === "insert") {
                this.add(ids, now);
                const id = idOf(now);
                if (id !== null)
                    this.mark(f, id);
            }
            if (kind !== "set" || idOf(was) !== idOf(now))
                this.dirtyOrder.add(f);
        }
        else {
            // something inside one of its records
            const rec = this.fieldsOf()[f][Number(segs[1])];
            if (segs.length === 3 && segs[2] === "id") {
                this.drop(ids, typeof was === "string" || typeof was === "number" ? String(was) : null);
                this.add(ids, rec);
                this.dirtyOrder.add(f);
            }
            const id = idOf(rec);
            if (id !== null) {
                const at = ids.by.get(id);
                if (at !== undefined)
                    at.rec = rec;
                this.mark(f, id);
            }
        }
        const whole = ids.bad > 0;
        if (whole)
            this.dirtyFields.add(f);
        // (every record is to be written, or none is an item of its own any longer)
        if (wasWhole !== whole) {
            this.dirtyOrder.add(f);
            if (whole)
                this.sayWhole(f);
            // (counted afresh: of two records that shared an id, the count can't say which is left)
            else {
                this.indexField(f, this.fieldsOf()[f]);
                for (const id of this.lists.get(f).by.keys())
                    this.mark(f, id);
            }
        }
        this.changed();
    }
    mark(f, id) {
        let s = this.dirtyRecords.get(f);
        if (s === undefined)
            this.dirtyRecords.set(f, (s = new Set()));
        s.add(id);
    }
    saidWhole = false;
    sayWhole(f) {
        if (this.saidWhole || this.real === "")
            return;
        this.saidWhole = true;
        const rows = this.fieldsOf()[f], seen = new Set();
        const i = rows.findIndex((r) => { const id = idOf(r); if (id === null || seen.has(id))
            return true; seen.add(id); return false; });
        const id = idOf(rows[i]);
        console.warn(`[Declare] ${labelOf(this.data)}: "${f}" is kept as one item, since record ${i} ${id === null ? "has no id" : `has the id ${id} of another`} — each change writes the whole list, and one made in another window replaces it. Give each record an id of its own.`);
    }
    // ── writing ────────────────────────────────────────────────────────────────────────────────
    changed() {
        if (this.real === "" || this.apart || currentDeviceStore() === null) {
            this.clean();
            return;
        }
        // (cleared: what was kept goes with it, at once)
        if (this.store.value == null) {
            this.forgetKept();
            return;
        }
        if (this.timer === null)
            this.timer = setTimeout(() => { this.timer = null; this.flush(); }, currentDeviceStore().pause ?? PAUSE_MS);
    }
    clean() {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.dirtyFields.clear();
        this.dirtyOrder.clear();
        this.dirtyRecords.clear();
        this.dirtyAll = false;
    }
    get waiting() { return this.dirtyAll || this.dirtyFields.size > 0 || this.dirtyOrder.size > 0 || this.dirtyRecords.size > 0; }
    item(f, id) { return `${this.real}#${encodeURIComponent(f)}/${id}`; }
    /** Keep what is waiting to be kept. */
    flush() {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const s = currentDeviceStore();
        if (!this.waiting || this.real === "" || s === null)
            return;
        try {
            this.save(s);
        }
        catch (e) {
            // (what is waiting still is: the next change tries again)
            this.fail(outOfRoom(e) ? "full" : "blocked", said(e));
            return;
        }
        this.clean();
        if (alive(this.h) && value(this.h, "failed") === true)
            this.report("none", null);
    }
    save(s) {
        const doc = this.fieldsOf();
        const keyed = (f) => { const l = this.lists.get(f); return l !== undefined && l.bad === 0 ? l : null; };
        let all = this.dirtyAll, head = null;
        const alone = !all && this.dirtyFields.size === 0 && this.dirtyOrder.size === 0 && this.known.lists.size > 0;
        if (!alone) {
            const t = s.get(this.real);
            if (t !== null)
                try {
                    head = parseHead(t);
                }
                catch {
                    head = null;
                }
            if (head === null)
                all = true;
        }
        const gone = [];
        const next = { v: 1, fields: all ? {} : head?.fields ?? {}, lists: all ? {} : head?.lists ?? {} };
        if (this.isSource)
            next.from = this.address();
        for (const f of Object.keys(doc)) {
            const ids = keyed(f), kept = head === null ? undefined : own(head.lists, f), knew = this.known.lists.get(f);
            const ordered = all || this.dirtyOrder.has(f);
            if (ids !== null) {
                // records first, then what names them: a stop between the two loses nothing
                for (const id of all ? ids.by.keys() : this.dirtyRecords.get(f) ?? []) {
                    const at = ids.by.get(id);
                    if (at !== undefined)
                        s.set(this.item(f, id), JSON.stringify(at.rec));
                }
                if (!ordered)
                    continue;
                let order = doc[f].map((r) => idOf(r));
                if (kept !== undefined && !all) {
                    // another window's removals stand, and its additions stay
                    const there = new Set(kept), mine = this.dirtyRecords.get(f);
                    order = order.filter((id) => there.has(id) || knew?.has(id) !== true || mine?.has(id) === true || s.get(this.item(f, id)) !== null);
                    for (const id of kept)
                        if (!ids.by.has(id) && knew?.has(id) !== true)
                            order.push(id);
                }
                const stays = new Set(order);
                // (before the order that leaves them out: another window tells a removal by the item being gone)
                for (const id of new Set([...(knew ?? []), ...(kept ?? [])]))
                    if (!stays.has(id))
                        s.remove(this.item(f, id));
                next.lists[f] = order;
                delete next.fields[f];
            }
            else if (all || ordered || this.dirtyFields.has(f)) {
                if (doc[f] !== undefined)
                    next.fields[f] = doc[f];
                if (knew !== undefined || kept !== undefined)
                    for (const id of new Set([...(knew ?? []), ...(kept ?? [])]))
                        gone.push(this.item(f, id));
                delete next.lists[f];
            }
        }
        if (all && head !== null)
            for (const f of Object.keys(head.lists))
                if (!Object.hasOwn(doc, f))
                    for (const id of head.lists[f])
                        gone.push(this.item(f, id));
        if (alone)
            return;
        s.set(this.real, JSON.stringify(next));
        for (const n of gone)
            s.remove(n);
        this.note(next);
    }
    /** Remove what is kept. */
    forgetKept() {
        const s = currentDeviceStore();
        this.clean();
        if (s === null || this.real === "")
            return;
        try {
            const names = new Set();
            for (const [f, ids] of this.known.lists)
                for (const id of ids)
                    names.add(this.item(f, id));
            const t = s.get(this.real);
            if (t !== null)
                try {
                    const head = parseHead(t);
                    for (const f of Object.keys(head.lists))
                        for (const id of head.lists[f])
                            names.add(this.item(f, id));
                }
                catch { /* what it named isn't known */ }
            s.remove(this.real);
            for (const n of names)
                s.remove(n);
        }
        catch (e) {
            this.fail("blocked", said(e));
        }
        this.known.fields.clear();
        this.known.lists.clear();
    }
    /** `reset()`: nothing kept, and the data the dataset starts with. */
    reset() {
        this.before();
        this.forgetKept();
        if (this.isSource) {
            this.taking = true;
            try {
                this.store.clear();
            }
            finally {
                this.taking = false;
            }
            this.index();
        }
        else
            this.put(this.start());
    }
    // ── other windows ──────────────────────────────────────────────────────────────────────────
    /** Another window wrote (or removed) the item `name`; null: all of them. */
    heard(name, text) {
        if (this.real === "" || this.key === null)
            return;
        if (name === null || (name === this.real && text === null)) {
            this.clean();
            this.known.fields.clear();
            this.known.lists.clear();
            this.put(this.start());
            return;
        }
        if (text === null)
            return; // (a record removed: the list's order says so)
        try {
            if (name === this.real)
                this.heardHead(parseHead(text));
            else if (name.startsWith(this.real + "#")) {
                const rest = name.slice(this.real.length + 1), cut = rest.indexOf("/");
                if (cut >= 0)
                    this.heardRecord(decodeURIComponent(rest.slice(0, cut)), rest.slice(cut + 1), JSON.parse(text));
            }
        }
        catch (e) {
            console.warn(`[Declare] ${labelOf(this.data)}: a change made in another window can't be used here, and is passed over — ${said(e)}`);
        }
    }
    /** Write `v` at `segs` as what is kept, not as a change to keep. */
    apply(segs, v) {
        this.taking = true;
        try {
            this.store.set(segs[0] === "" ? segs.slice(1) : segs, v);
        }
        finally {
            this.taking = false;
        }
    }
    heardHead(head) {
        if ((head.from ?? "") !== this.address())
            return;
        const s = currentDeviceStore();
        for (const f of Object.keys(head.fields)) {
            const t = JSON.stringify(head.fields[f]);
            if (this.known.fields.get(f) !== t && !this.dirtyFields.has(f) && !this.dirtyAll) {
                this.apply([f], head.fields[f]);
                this.indexField(f, this.fieldsOf()[f]);
            }
        }
        for (const f of Object.keys(head.lists)) {
            if (this.dirtyAll)
                break;
            const ids = this.lists.get(f), rows = this.fieldsOf()[f];
            const now = Array.isArray(rows) ? rows : [];
            const want = head.lists[f];
            if (ids !== undefined && ids.bad === 0 && want.length === now.length && want.every((id, i) => idOf(now[i]) === id))
                continue;
            const next = [];
            for (const id of want) {
                const at = ids?.by.get(id);
                if (at !== undefined) {
                    next.push(at.rec);
                    continue;
                }
                const t = s.get(this.item(f, id));
                if (t !== null)
                    next.push(JSON.parse(t));
            }
            // what the order leaves out stays if it is added here and not kept yet, or changed here since, or
            // is an item still: then the other window wrote its order without having heard of it
            const has = new Set(want), knew = this.known.lists.get(f), mine = this.dirtyRecords.get(f);
            for (const r of now) {
                const id = idOf(r);
                if (id === null || has.has(id))
                    continue;
                if (knew?.has(id) === true) {
                    if (mine?.has(id) !== true && s.get(this.item(f, id)) === null)
                        continue;
                    this.dirtyOrder.add(f);
                }
                next.push(r);
            }
            this.apply([f], next);
            this.indexField(f, this.fieldsOf()[f]);
        }
        this.note(head);
        if (this.waiting)
            this.changed();
    }
    heardRecord(f, id, rec) {
        const at = this.lists.get(f)?.by.get(id);
        // (one this window doesn't have: the list's order, which follows, brings it)
        if (at === undefined || this.dirtyAll || this.dirtyRecords.get(f)?.has(id) === true || !isRecord(rec) || !isRecord(at.rec))
            return;
        const was = at.rec, i = this.fieldsOf()[f].indexOf(was);
        if (i < 0)
            return;
        if (Object.keys(was).some((k) => !Object.hasOwn(rec, k))) {
            this.apply([f, i], rec);
            at.rec = rec;
            return;
        }
        for (const k of Object.keys(rec))
            if (JSON.stringify(own(was, k)) !== JSON.stringify(rec[k]))
                this.apply([f, i, k], rec[k]);
    }
    // ── failing ────────────────────────────────────────────────────────────────────────────────
    fail(failure, error) { this.report(failure, error); }
    report(failure, error) {
        const h = this.h;
        // (after the settle: a read fails as the dataset is built, inside a rule)
        afterSettle(() => {
            if (!alive(h))
                return;
            write(h, "failed", failure !== "none");
            write(h, "failure", failure);
            write(h, "error", error);
            if (failure === "none")
                return;
            const m = tmplOf[h].handlers.get("onError");
            if (m === undefined)
                return;
            try {
                callHandlerRaw(m, h, []);
            }
            catch (e) {
                console.error(`[Declare] onError on ${labelOf(h)} threw: ${said(e)}`, e);
            }
        });
    }
}
const said = (e) => (e instanceof Error ? e.message : String(e));
/** The browsers' several names for a full storage. */
function outOfRoom(e) {
    const n = e?.name;
    return n === "QuotaExceededError" || n === "NS_ERROR_DOM_QUOTA_REACHED";
}
function parseHead(text) {
    const h = JSON.parse(text);
    if (h?.v !== 1 || !isRecord(h.fields) || !isRecord(h.lists))
        throw new Error(diag `what is kept is not in a form this version reads`);
    return h;
}
/** The folder of `h`'s program, as the page's address has it. */
function folderOf(h) {
    const page = globalThis.location?.href;
    const base = assetBaseFor(objectOf(rootOf(h)));
    try {
        const u = new URL(base ?? ".", page);
        return (currentDeviceStore()?.wholeAddress === true ? u.origin + u.pathname : u.pathname).replace(/[^/]*$/, "");
    }
    catch {
        return base ?? "";
    }
}
const KEEPERS = new Map();
onForget((h) => { const k = KEEPERS.get(h); if (k !== undefined) {
    k.flush();
    k.store.$watch = null;
    KEEPERS.delete(h);
} });
let watching = false;
function watchPage() {
    if (watching)
        return;
    watching = true;
    const g = globalThis;
    if (typeof g.addEventListener !== "function")
        return;
    const flush = () => { for (const k of KEEPERS.values())
        k.flush(); };
    g.addEventListener("pagehide", flush);
    g.addEventListener("visibilitychange", () => { if (g.document?.visibilityState === "hidden")
        flush(); });
    currentDeviceStore()?.watch?.((name, text) => { for (const k of KEEPERS.values())
        k.heard(name, text); });
}
const keeper = (h) => KEEPERS.get(h);
export const DeviceStorage = defineClass("DeviceStorage", Node, {
    attrs: {
        storageKey: { def: "", kind: "value" },
        failed: { def: false, kind: "boolean", readOnly: true },
        failure: { def: "none", kind: "value", readOnly: true },
        error: { def: null, kind: "value", readOnly: true },
    },
    make: (h, t) => {
        const p = parentOf[h], pt = p >= 0 ? tmplOf[p] : null;
        if (pt === null || !descends(pt.cls, "Dataset"))
            throw new DeclareError(`a ${t.tag} keeps a dataset's data — write 'storage: ${t.tag} [ … ]' in the Dataset or DataSource it keeps`, t.pos);
        if (pt.rules.some((r) => r.attr === "contents"))
            throw new DeclareError(`a Dataset with 'contents = { … }' is worked out afresh from other data, so there is nothing of its own to keep — put the storage on the dataset it reads`, t.pos);
        const k = new Keeper(h, p, storeOf(p), descends(pt.cls, "DataSource"));
        KEEPERS.set(h, k);
        k.store.$watch = k;
        watchPage();
        // (a key written as a literal is known now: the dataset has its data before anything reads it)
        if (!k.isSource && !t.rules.some((r) => r.attr === "storageKey"))
            k.take(String(value(h, "storageKey") ?? ""));
    },
    rules: [(h) => {
            addInternalRule(h, () => {
                const key = String(read(h, "storageKey") ?? "");
                const k = keeper(h);
                if (k === undefined)
                    return;
                if (k.isSource)
                    read(k.data, "url");
                untracked(() => k.take(key));
            }, true, "storageKey");
        }],
    methods: { reset: (h) => keeper(h)?.reset() },
});
export const LocalStorage = defineClass("LocalStorage", DeviceStorage, {});
//# sourceMappingURL=local-storage.js.map