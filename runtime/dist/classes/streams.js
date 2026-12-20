// classes/streams — EventStream (server-sent events) and Socket (WebSocket): a live connection a
// program declares, open exactly while `active` and a non-empty `url` say so (streams.md). The same
// contract as main's streams.ts, on the engine's handles:
//
//   LIFECYCLE   connected once the stream is built and its first values have settled (never on
//               the initial bindings); a `url` (or request) change closes and reopens; `active =
//               false` closes; its discard closes it quietly (no handlers into a tree going away).
//   STATUS      closed | connecting | open | retrying | failed, with `error`, `failure` (the closed
//               set a DataSource uses), `closeCode`/`closeReason`, `last` (the latest message).
//   RETRY       `retry` seconds, doubling to a minute, jittered; a refusal is not retried; offline
//               waits the longest; back online or shown again dials soon.
//   TIMEOUTS    `connectTimeout` gives up a connection that never opens; `idleTimeout` takes an
//               open one that hears nothing for that long as dead.
//
//   STATE[h]    a stream's connection: its handle, timers and the generation its callbacks carry
import { defineClass } from "../engine/describe.js";
import { tmplOf, onForget, rootOf } from "../engine/store.js";
import { read, value, write } from "../engine/values.js";
import { callHandlerRaw as callHandler, objectOf } from "../engine/objects.js";
import { resolveDataUrl } from "../data.js";
import { afterSettle } from "../reactive.js";
import { currentStreams, defaultEventSource, offlineNow } from "../stream-seam.js";
import { requestStreamOverFetch } from "../stream-request.js";
import { setStreamsSource } from "../metric-sources.js";
import { diag } from "../errors.js";
import { Node } from "./node.js";
/** A connection that stays open this long was a success: the retry delay starts over after it. */
const STABLE_MS = 10_000;
/** The longest a retry waits, in seconds — and how long it waits while offline. */
const RETRY_CAP_S = 60;
const STATE = new Map();
setStreamsSource(() => STATE.size);
onForget((h) => { const s = STATE.get(h); if (s !== undefined) {
    drop(h, s, true);
    STATE.delete(h);
} });
const str = (h, n) => String(value(h, n) ?? "");
const num = (h, n) => Number(value(h, n)) || 0;
/** A handler the program may have declared (pay-per-use); a throwing one is said, never fatal. */
function fire(h, name, arg) {
    const m = tmplOf[h]?.handlers.get(name);
    if (m === undefined)
        return;
    try {
        callHandler(m, h, arg === undefined ? [] : [arg]);
    }
    catch (e) {
        console.error(`[Declare] ${name} on ${tmplOf[h].cls.name} threw: ${e?.message ?? e}`, e);
    }
}
/** Converge on what the declaration wants: connected exactly when `active` and a non-empty `url`. */
function sync(h, s) {
    if (value(h, "active") === true && str(h, "url") !== "") {
        if (s.handle === null && s.timer === null)
            connect(h, s);
    }
    else if (value(h, "status") !== "closed")
        write(h, "status", "closed");
}
function connect(h, s) {
    const gen = ++s.gen;
    write(h, "status", "connecting");
    const cb = {
        open: () => {
            if (gen !== s.gen)
                return;
            clearTimers(s);
            s.wasOpen = true;
            s.openedAt = s.heardAt = Date.now();
            write(h, "error", "");
            write(h, "failure", "none");
            write(h, "status", "open");
            armIdle(h, s);
            fire(h, "onOpen");
        },
        message: (m) => {
            if (gen !== s.gen)
                return;
            s.heardAt = Date.now();
            write(h, "last", m.data);
            fire(h, "onMessage", m);
        },
        alive: () => { if (gen === s.gen)
            s.heardAt = Date.now(); },
        end: (error, final, how) => { if (gen === s.gen)
            ended(h, s, error, final, how); },
    };
    try {
        s.handle = s.dial(h, cb);
    }
    catch (e) {
        // the factory could not even construct a connection (the headless refuser, a missing host
        // service): structural, not transient — straight to "failed", never a retry loop
        s.handle = null;
        write(h, "error", e instanceof Error ? e.message : String(e));
        write(h, "failure", "unsent");
        write(h, "status", "failed");
        fire(h, "onError");
        return;
    }
    const ct = num(h, "connectTimeout");
    if (ct > 0)
        s.connectTimer = setTimeout(() => { s.connectTimer = null; if (gen === s.gen)
            lost(h, s, `no connection to ${str(h, "url")} after ${ct} s`); }, ct * 1000);
}
/** Nothing has arrived for `idleTimeout`: checked against when something last did. */
function armIdle(h, s) {
    if (s.idleTimer !== null)
        clearTimeout(s.idleTimer);
    s.idleTimer = null;
    const it = num(h, "idleTimeout");
    if (!(it > 0) || value(h, "status") !== "open")
        return;
    const gen = s.gen;
    s.idleTimer = setTimeout(() => {
        s.idleTimer = null;
        if (gen !== s.gen || value(h, "status") !== "open")
            return;
        if (Date.now() - s.heardAt >= it * 1000)
            lost(h, s, `nothing from ${str(h, "url")} for ${it} s`);
        else
            armIdle(h, s);
    }, Math.max(0, s.heardAt + it * 1000 - Date.now()));
}
function lost(h, s, error) {
    const hd = s.handle;
    s.gen++;
    s.handle = null;
    try {
        hd?.close();
    }
    catch { /* best-effort */ }
    ended(h, s, error, true, { failure: "timedOut" }, true);
}
function clearTimers(s) {
    if (s.connectTimer !== null) {
        clearTimeout(s.connectTimer);
        s.connectTimer = null;
    }
    if (s.idleTimer !== null) {
        clearTimeout(s.idleTimer);
        s.idleTimer = null;
    }
}
/** The connection went down. Not final: the platform repairs it itself (SSE's own retry). Final: a
 *  declared `retry` schedules the reconnect, else it rests at "failed" or "closed". */
function ended(h, s, error, final, how, bumped = false) {
    clearTimers(s);
    if (how?.code !== undefined) {
        write(h, "closeCode", how.code);
        write(h, "closeReason", how.reason ?? "");
    }
    if (error !== "") {
        write(h, "error", error);
        write(h, "failure", how?.failure ?? (offlineNow() ? "offline" : "networkError"));
        fire(h, "onError");
    }
    if (!final) {
        write(h, "status", "retrying");
        return;
    }
    if (!bumped)
        s.gen++;
    s.handle = null;
    if (s.wasOpen && Date.now() - s.openedAt >= STABLE_MS)
        s.attempts = 0;
    // onClose runs before any retry is scheduled: a program that turns `active` off there stops it
    if (s.wasOpen) {
        s.wasOpen = false;
        fire(h, "onClose");
    }
    // a refusal is not retried: asking again asks for the same no
    const refused = how?.failure === "rejected" || how?.failure === "unreadable";
    const retry = num(h, "retry");
    if (retry > 0 && value(h, "active") === true && !refused) {
        write(h, "status", "retrying");
        const base = Math.min(retry * 2 ** s.attempts, RETRY_CAP_S);
        const wait = offlineNow() ? RETRY_CAP_S : base / 2 + Math.random() * base / 2;
        s.attempts++;
        s.timer = setTimeout(() => { s.timer = null; sync(h, s); }, wait * 1000);
    }
    else
        write(h, "status", error !== "" ? "failed" : "closed");
}
/** Close whatever is live or pending; `quiet` (a discard) fires no handlers. */
function drop(h, s, quiet) {
    s.gen++;
    clearTimers(s);
    if (s.timer !== null) {
        clearTimeout(s.timer);
        s.timer = null;
    }
    if (s.drainTimer !== null) {
        clearTimeout(s.drainTimer);
        s.drainTimer = null;
    }
    if (s.handle !== null) {
        try {
            s.handle.close();
        }
        catch { /* best-effort */ }
        s.handle = null;
    }
    if (s.wasOpen) {
        s.wasOpen = false;
        if (!quiet)
            fire(h, "onClose");
    }
}
/** `url` or the request changed: close and reopen at the new address. */
function readdressed(h) { const s = STATE.get(h); if (s === undefined || !s.wired)
    return; drop(h, s, false); sync(h, s); }
/** `active` changed: the gate. */
function gated(h) { const s = STATE.get(h); if (s === undefined || !s.wired)
    return; if (value(h, "active") !== true)
    drop(h, s, false); sync(h, s); }
/** Back from the background, or back online: a missed idle check runs, a stream waiting to retry dials soon. */
function resume(h, s) {
    const st = value(h, "status");
    if (st === "open") {
        if (num(h, "idleTimeout") > 0)
            armIdle(h, s);
        return;
    }
    if (st !== "retrying" || s.timer === null || value(h, "active") !== true)
        return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => { s.timer = null; sync(h, s); }, Math.random() * 1000);
}
let lifecycleWatched = false;
function watchLifecycle() {
    if (lifecycleWatched)
        return;
    lifecycleWatched = true;
    const g = globalThis;
    if (typeof g.addEventListener !== "function")
        return;
    const all = () => { for (const [h, s] of STATE)
        resume(h, s); };
    g.addEventListener("online", all);
    g.addEventListener("pageshow", all);
    g.addEventListener("visibilitychange", () => { if (g.document?.visibilityState === "visible")
        all(); });
}
/** The class rule: the stream's state, and its connection once its first values have settled. */
const wire = (dial) => (h) => {
    const s = { handle: null, timer: null, connectTimer: null, idleTimer: null, drainTimer: null, gen: 0, wasOpen: false, wired: false, attempts: 0, openedAt: 0, heardAt: 0, dial };
    STATE.set(h, s);
    watchLifecycle();
    afterSettle(() => { if (STATE.get(h) !== s)
        return; s.wired = true; sync(h, s); });
};
export const Stream = defineClass("Stream", Node, {
    attrs: {
        url: { def: "", kind: "value", put: readdressed },
        active: { def: true, kind: "boolean", put: gated },
        retry: { def: 0, kind: "number" },
        status: { def: "closed", kind: "value", readOnly: true },
        error: { def: "", kind: "value", readOnly: true },
        last: { def: "", kind: "value", readOnly: true },
        connectTimeout: { def: 30, kind: "number" },
        idleTimeout: { def: 0, kind: "number", put: (h) => { const s = STATE.get(h); if (s !== undefined)
                armIdle(h, s); } },
        failure: { def: "none", kind: "value", readOnly: true },
        closeCode: { def: 0, kind: "number", readOnly: true },
        closeReason: { def: "", kind: "value", readOnly: true },
        // the boolean view of `status`, like a DataSource's `loaded`
        open: { def: false, kind: "value", readOnly: true, get: (h) => read(h, "status") === "open" },
    },
    // (the seam's protected delivery — a handler that throws is said and the stream goes on — as
    // main's `$fire`: what a transport, or a test standing in for one, delivers through)
    methods: { $fire: ((h, name, arg) => fire(h, name, arg)) },
});
/** SSE: a plain GET keeps the platform's EventSource (its own retry and Last-Event-ID resume); a
 *  stream that is the reply to a request is that request, read as its reply arrives. */
function dialEvents(h, cb) {
    const listenTo = value(h, "listenTo");
    const listen = (Array.isArray(listenTo) ? listenTo : []).filter((x) => typeof x === "string" && x !== "");
    const f = currentStreams();
    let req = requestOf(h);
    // a host with fetch but no EventSource (the native host) reads a plain GET as the reply to one
    if (req === null && typeof EventSource !== "function" && defaultEventSource())
        req = { method: "GET", headers: {}, body: null };
    // (beside the program, as a DataSource's url is: not the page's address)
    const url = resolveDataUrl(objectOf(rootOf(h)), str(h, "url"));
    if (req === null)
        return f.eventSource(url, listen, cb);
    return (f.request ?? requestStreamOverFetch)(url, req, listen, cb);
}
/** The request, when this stream is more than a plain GET (encoded as a DataSource encodes its own). */
function requestOf(h) {
    const method = (str(h, "method") || "GET").toUpperCase();
    const headers = {};
    let body = null;
    const b = value(h, "body");
    if (method !== "GET" && b != null) {
        if (typeof b === "string")
            body = b;
        else {
            body = JSON.stringify(b);
            headers["Content-Type"] = "application/json";
        }
    }
    const authored = value(h, "headers");
    if (authored !== null && typeof authored === "object")
        for (const [k, v] of Object.entries(authored))
            if (v != null && v !== "")
                headers[k] = String(v);
    const c = value(h, "credentials");
    const credentials = c === "omit" ? "omit" : c === "include" ? "include" : undefined;
    if (method === "GET" && Object.keys(headers).length === 0 && credentials === undefined)
        return null;
    return { method, headers, body, ...(credentials !== undefined ? { credentials } : {}) };
}
export const EventStream = defineClass("EventStream", Stream, {
    attrs: {
        // listeners attach at construction: a change of what is heard reopens, as a new url does
        listenTo: { def: Object.freeze([]), kind: "value", put: readdressed },
        method: { def: "GET", kind: "value", put: readdressed },
        headers: { def: null, kind: "value", put: readdressed },
        body: { def: null, kind: "value", put: readdressed },
        credentials: { def: "sameOrigin", kind: "value", put: readdressed },
    },
    rules: [wire(dialEvents)],
});
/** Bytes sent and not yet on the wire, refreshed after each send and while they drain. */
function refreshBuffered(h, s) {
    const n = s.handle?.buffered?.() ?? 0;
    if (n !== value(h, "bufferedAmount"))
        write(h, "bufferedAmount", n);
    if (s.drainTimer !== null)
        clearTimeout(s.drainTimer);
    s.drainTimer = n > 0 ? setTimeout(() => { s.drainTimer = null; refreshBuffered(h, s); }, 250) : null;
}
export const Socket = defineClass("Socket", Stream, {
    attrs: {
        bufferedAmount: { def: 0, kind: "number", readOnly: true },
    },
    methods: {
        // a call you make; onMessage is it calling you — on a socket not open, a reported error, never a
        // silent queue
        send: ((h, text) => {
            const s = STATE.get(h);
            if (s !== undefined && value(h, "status") === "open" && s.handle?.send !== undefined) {
                s.handle.send(text);
                refreshBuffered(h, s);
                return;
            }
            write(h, "error", diag `send(…) on a socket that is not open — nothing was sent (gate on .open, or send from onOpen)`);
            fire(h, "onError");
        }),
    },
    rules: [wire((h, cb) => currentStreams().socket(resolveDataUrl(objectOf(rootOf(h)), str(h, "url")), cb))],
});
//# sourceMappingURL=streams.js.map