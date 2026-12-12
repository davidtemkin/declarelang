import { type StreamCallbacks, type StreamHandle, type StreamRequest } from "./stream-seam.js";
/** The request stream over fetch (the seam's `request` when a host gives none): the reply's body read chunk by chunk and
 *  parsed as server-sent events (the WHATWG event-stream format: `data:` lines
 *  joined, `event:` names the type, `id:` the last-event-id, a blank line
 *  dispatches; an event cut off by the end of the reply is dropped, as the
 *  format says). A named event is delivered only when listened to, as with
 *  EventSource. A refusal ends the stream with its status and what it said. */
export declare function requestStreamOverFetch(url: string, req: StreamRequest, listen: readonly string[], cb: StreamCallbacks): StreamHandle;
