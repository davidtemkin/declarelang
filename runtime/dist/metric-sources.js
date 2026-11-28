// metric-sources — the counts RuntimeMetrics reports, kept where things happen.
//
// The report (runtime-metrics.ts) ships only in a program that asks for it; the
// counting has to happen in every build, as things happen, at the places they
// happen: text measured, a request answered, a rule or a handler throwing. This
// module is where those places count, and where the parts a build may leave out
// — a renderer, streams, audio — register a reader for their own figures. It
// holds numbers and two hooks, and imports nothing, so anything can import it.
//
// Every count here is at an event that is already rare or already costly (a
// measurement that missed the memo, a request, a failure, a decode): nothing is
// counted on a path that runs per frame or per view.
/** What the runtime counts as it runs. Cumulative from the start of the page. */
export const counts = {
    /** text measured (memo misses), and the time those measurements took, ms */
    measures: 0,
    measureMs: 0,
    /** faces loaded */
    faces: 0,
    /** sounds decoded and held in memory, and their decoded bytes */
    sounds: 0,
    soundBytes: 0,
    /** DataSource requests answered or failed, the bytes the servers said they sent, the time */
    requests: 0,
    requestFailures: 0,
    requestBytes: 0,
    requestMs: 0,
    /** rules and handlers that threw */
    ruleFailures: 0,
    handlerFailures: 0,
};
let lastFailure = null;
export function lastFailureSeen() { return lastFailure; }
let sink = null;
export function setAlertSink(f) { sink = f; }
/** A rule, a handler or a request failed. */
export function noteFailure(kind, where, message) {
    if (kind === "rule")
        counts.ruleFailures++;
    else if (kind === "handler")
        counts.handlerFailures++;
    else
        counts.requestFailures++;
    lastFailure = { kind, where, message };
    sink?.({ kind: "failure", message: `${kind === "fetch" ? "request" : kind} failed — ${where}: ${message}`, value: 1 });
}
/** A request answered: its time and the bytes the server said it sent. */
export function noteRequest(ms, bytes) {
    counts.requests++;
    counts.requestMs += ms;
    counts.requestBytes += bytes;
}
export function now() {
    const p = globalThis.performance;
    return p !== undefined ? p.now() : Date.now();
}
// ── frames (animate.ts Clock: the frames it runs while something moves) ─────
/** Motion frames: how many ran, the gaps between consecutive ones (ms), the
 *  slow ones — a gap over SLOW_FRAME_MS, motion under 40 frames a second, uneven
 *  on any display — and the long ones, a gap over LONG_FRAME_MS: a stall a person
 *  sees as one. Fixed lines, not the display's rate: a page cannot know what rate
 *  a display with a variable refresh meant to run at. */
export const SLOW_FRAME_MS = 25;
export const LONG_FRAME_MS = 50;
export const frames = { motion: 0, gaps: 0, gapMs: 0, slow: 0, long: 0, longest: 0, lastLong: null };
/** Names what was moving in a long frame (RuntimeMetrics installs it). */
let nameMoving = null;
export function setMovingNamer(f) { nameMoving = f; }
let alertedBurst = false;
/** A motion frame ran, `gap` ms after the one before it (-1: the first after the
 *  clock was idle, which has no gap). `tickers` is what it ticked. */
export function noteMotionFrame(gap, tickers) {
    frames.motion++;
    if (gap < 0) {
        alertedBurst = false;
        return;
    }
    frames.gaps++;
    frames.gapMs += gap;
    if (gap > SLOW_FRAME_MS)
        frames.slow++;
    if (gap <= LONG_FRAME_MS)
        return;
    frames.long++;
    if (gap > frames.longest)
        frames.longest = gap;
    // what moved, by name; something with no place in the tree says so
    const named = nameMoving?.(tickers) ?? "";
    const moving = named !== "" || tickers.length === 0 ? named : "(unnamed)";
    frames.lastLong = { ms: gap, moving };
    // one alert for a run of motion, at its first long frame
    if (!alertedBurst) {
        alertedBurst = true;
        sink?.({ kind: "longFrame", message: `a frame took ${Math.round(gap)} ms${moving !== "" ? ` while moving ${moving}` : ""}`, value: gap });
    }
}
let graphics = null;
/** The renderer in this build says what its drawings hold (dom-backend.ts, canvas-backend.ts). */
export function setGraphicsSource(f) { graphics = f; }
export function graphicsFigures() { return graphics?.() ?? null; }
let streams = null;
/** Streams and sockets open (streams.ts, when the build carries it). */
export function setStreamsSource(f) { streams = f; }
export function openStreams() { return streams?.() ?? 0; }
let images = null;
/** Images decoded for drawing (draw-image.ts). */
export function setDrawImagesSource(f) { images = f; }
export function drawImages() { return images?.() ?? { count: 0, bytes: 0 }; }
//# sourceMappingURL=metric-sources.js.map