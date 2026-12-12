// stream-request — a stream that is the reply to a REQUEST (another verb, headers, a body, a
// credentials mode), read over fetch: what an EventStream dials when it is more than a plain GET and
// the host gives no request stream of its own (stream-seam.ts). Shared by both runtimes' streams.
import { offlineNow } from "./stream-seam.js";
import { diag } from "./errors.js";
/** The request stream over fetch (the seam's `request` when a host gives none): the reply's body read chunk by chunk and
 *  parsed as server-sent events (the WHATWG event-stream format: `data:` lines
 *  joined, `event:` names the type, `id:` the last-event-id, a blank line
 *  dispatches; an event cut off by the end of the reply is dropped, as the
 *  format says). A named event is delivered only when listened to, as with
 *  EventSource. A refusal ends the stream with its status and what it said. */
export function requestStreamOverFetch(url, req, listen, cb) {
    const ctl = new AbortController();
    let closed = false;
    const init = { method: req.method, headers: req.headers, signal: ctl.signal };
    if (req.body !== null)
        init.body = req.body;
    if (req.credentials !== undefined)
        init.credentials = req.credentials;
    (async () => {
        const res = await globalThis.fetch(url, init);
        if (!res.ok) {
            let said = "";
            try {
                said = (await res.text()).trim().slice(0, 300);
            }
            catch {
                said = "";
            }
            cb.end(said !== "" ? diag `HTTP ${res.status} for ${url} — ${said}` : diag `HTTP ${res.status} for ${url}`, true, { failure: res.status >= 500 ? "serverError" : "rejected" });
            return;
        }
        // a 200 that is not an event stream — a sign-in page, a proxy's notice —
        // is no stream at all: said, not read as one
        const replied = res.headers?.get?.("content-type") ?? "";
        if (replied !== "" && !/^text\/event-stream\b/i.test(replied)) {
            cb.end(diag `the reply from ${url} is ${replied.split(";")[0]}, not an event stream`, true, { failure: "unreadable" });
            return;
        }
        if (res.body === null) {
            cb.end(diag `no reply body from ${url}`, true, { failure: "unreadable" });
            return;
        }
        cb.open();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "", data = [], type = "", id = "";
        const line = (l) => {
            if (l === "") {
                if (data.length > 0) {
                    const t = type === "" ? "message" : type;
                    if (t === "message" || listen.includes(t))
                        cb.message({ data: data.join("\n"), type: t, id });
                }
                data = [];
                type = "";
                return;
            }
            if (l.startsWith(":")) {
                cb.alive?.();
                return;
            } // a comment — a keep-alive
            const colon = l.indexOf(":");
            const field = colon < 0 ? l : l.slice(0, colon);
            let value = colon < 0 ? "" : l.slice(colon + 1);
            if (value.startsWith(" "))
                value = value.slice(1);
            if (field === "data")
                data.push(value);
            else if (field === "event")
                type = value;
            else if (field === "id" && !value.includes("\0"))
                id = value;
        };
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            buf += decoder.decode(value, { stream: true });
            let nl;
            while ((nl = buf.search(/\r\n|\r|\n/)) >= 0) {
                if (nl === buf.length - 1 && buf[nl] === "\r")
                    break; // its \n may be in the next chunk
                const sep = buf.startsWith("\r\n", nl) ? 2 : 1;
                line(buf.slice(0, nl));
                buf = buf.slice(nl + sep);
            }
        }
        if (!closed)
            cb.end("", true);
    })().catch((e) => {
        if (closed)
            return;
        cb.end(e instanceof Error ? e.message : String(e), true, { failure: offlineNow() ? "offline" : "networkError" });
    });
    return { close: () => { closed = true; ctl.abort(); } };
}
//# sourceMappingURL=stream-request.js.map