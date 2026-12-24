// classes/media — Media and its two kinds: Video (a picture that plays, fitted like an Image) and
// Audio (sound only; it takes no room in a layout).
//
// A Media's `source` is loaded as it is made and whenever it changes, shown or not; only the latest
// load speaks. `playing` is both the program's wish and the element's report: written, it plays or
// pauses; the element starting, pausing or ending writes it back (without asking again). The same
// for `position` (a write seeks; time passing reports it). `loaded`, `duration`, `buffering`,
// `ended` and `failed` are the element's facts. `play()` plays from the start. `onEnded`.
//
// AN AUDIO IN MEMORY (`inMemory`, where the host can decode clips: clip-host.ts) is decoded whole
// and played as voices — overlapping plays, no element; the same attributes, the same facts.
//
// A Video is served a full surface (build.ts fullSurface), which paints the element like an image.
//
//   MEDIA[h]   a media view's element and its load; the Audio's clip, sink and voices
import { defineClass, descends } from "../engine/describe.js";
import { tmplOf, rootOf, alive, onForget } from "../engine/store.js";
import { value, write } from "../engine/values.js";
import { ruleComputing } from "../engine/rules.js";
import { setByState, writeNatural } from "../engine/setter.js";
import { RD, shown, whenShown } from "../engine/host.js";
import { objectOf, fireHandler } from "../engine/objects.js";
import { settleIfIdle } from "../reactive.js";
import { resolvePath } from "../asset-base.js";
import { clipHost } from "../clip-host.js";
import { View } from "./view.js";
const MEDIA = [];
const stateOf = (h) => (MEDIA[h] ??= { seq: 0, el: null, reporting: false, clip: null, sink: null, voices: new Set() });
onForget((h) => {
    const s = MEDIA[h];
    if (s === undefined)
        return;
    s.seq++; // its late events speak for no one
    silence(s);
    s.sink?.release();
    s.sink = null;
    release(s);
    MEDIA[h] = undefined;
});
const isVideo = (h) => descends(tmplOf[h]?.cls ?? null, "Video");
const isAudio = (h) => descends(tmplOf[h]?.cls ?? null, "Audio");
const after = settleIfIdle;
/** A fact the element reported, written back (its put asks nothing of the element). */
function report(h, attr, v) {
    const s = stateOf(h);
    s.reporting = true;
    try {
        write(h, attr, v);
    }
    finally {
        s.reporting = false;
    }
}
const fireEnded = (h) => { fireHandler(h, "onEnded"); };
/** The element let go: paused, its bytes and connection dropped. */
function release(s) {
    const el = s.el;
    if (el === null)
        return;
    s.el = null;
    // (off the page — the Mac, the GPU worker — a stand-in element may carry neither: main's guard)
    if (typeof el.pause === "function")
        el.pause();
    if (typeof el.removeAttribute === "function" && typeof el.load === "function") {
        el.removeAttribute("src");
        el.load(); // (drops the buffered bytes and the connection)
    }
}
/** An in-memory Audio's: the clip host is there to decode it. */
const held = (h) => isAudio(h) && value(h, "inMemory") === true && clipHost() !== null;
/** (Re)load `source`: as the view is made, and when it (or `inMemory`) changes. */
function load(h) {
    const s = stateOf(h);
    const seq = ++s.seq;
    silence(s);
    s.clip = null;
    release(s);
    write(h, "loaded", false);
    write(h, "failed", false);
    write(h, "ended", false);
    const src = String(value(h, "source") ?? "");
    if (held(h)) {
        if (src === "")
            return;
        s.sink ??= clipHost().sink();
        s.sink.setVolume(Number(value(h, "volume")), value(h, "muted") === true);
        clipHost().decode(resolvePath(src, objectOf(rootOf(h)))).then(({ clip, duration }) => {
            if (seq !== s.seq || !alive(h))
                return;
            s.clip = clip;
            write(h, "duration", duration);
            write(h, "loaded", true);
            if (value(h, "playing") === true)
                voice(h, s, Number(value(h, "position")) || 0);
            after();
        }, () => { if (seq === s.seq && alive(h)) {
            write(h, "failed", true);
            after();
        } });
        return;
    }
    if (src === "") {
        if (isVideo(h) && shown(h))
            RD.setImage?.(h, null);
        return;
    }
    if (typeof document === "undefined")
        return;
    const el = document.createElement(isVideo(h) ? "video" : "audio");
    // (by its class, not the element's: off the page — the GPU worker, the Mac — an element stands in)
    const video = isVideo(h);
    if (video)
        el.playsInline = true;
    s.el = el;
    el.muted = value(h, "muted") === true;
    el.loop = value(h, "loop") === true;
    el.volume = Number(value(h, "volume"));
    el.playbackRate = Number(value(h, "playbackRate"));
    el.preload = "metadata";
    const mine = () => seq === s.seq && alive(h);
    el.onloadedmetadata = () => {
        if (!mine())
            return;
        write(h, "duration", isFinite(el.duration) ? el.duration : 0);
        if (video) {
            const vel = el;
            // its natural size, where nothing sets or computes its own; the picture, to its surface
            const t = tmplOf[h];
            if (!t.written.has("width") && (setByState(h, "width") || ruleComputing(h, "width") < 0))
                writeNatural(h, "width", vel.videoWidth);
            if (!t.written.has("height") && (setByState(h, "height") || ruleComputing(h, "height") < 0))
                writeNatural(h, "height", vel.videoHeight);
            if (shown(h))
                RD.setImage?.(h, el);
        }
        write(h, "loaded", true);
        if (value(h, "playing") === true)
            syncPlaying(h);
        after();
    };
    el.onerror = () => { if (mine()) {
        write(h, "failed", true);
        after();
    } };
    el.onplay = () => { if (mine()) {
        report(h, "playing", true);
        write(h, "ended", false);
        after();
    } };
    el.onpause = () => { if (mine()) {
        report(h, "playing", false);
        after();
    } };
    el.onended = () => { if (mine()) {
        report(h, "playing", false);
        write(h, "ended", true);
        fireEnded(h);
        after();
    } };
    el.onwaiting = () => { if (mine()) {
        write(h, "buffering", true);
        after();
    } };
    el.onplaying = () => { if (mine()) {
        write(h, "buffering", false);
        after();
    } };
    el.ontimeupdate = () => { if (mine()) {
        report(h, "position", el.currentTime);
        after();
    } };
    el.src = resolvePath(src, objectOf(rootOf(h)));
}
/** `playing` written by the program: the element plays or pauses (an in-memory Audio: a voice). */
function syncPlaying(h) {
    const s = MEDIA[h];
    if (s === undefined || s.reporting)
        return;
    if (held(h)) {
        if (value(h, "playing") !== true)
            silence(s);
        else if (s.voices.size === 0 && s.clip !== null)
            voice(h, s, Number(value(h, "position")) || 0);
        return;
    }
    const el = s.el;
    if (el === null)
        return;
    if (value(h, "playing") === true)
        el.play()?.catch(() => { if (s.el === el) {
            report(h, "playing", false);
            after();
        } });
    else if (!el.paused)
        el.pause();
}
/** `position` written by the program: a seek. */
function seek(h) {
    const s = MEDIA[h];
    if (s === undefined || s.reporting)
        return;
    const at = Number(value(h, "position")) || 0;
    if (held(h)) {
        if (s.voices.size > 0) {
            silence(s);
            voice(h, s, at);
        }
        return;
    }
    if (s.el !== null)
        s.el.currentTime = at;
}
/** play(): from the start. */
function play(h) {
    const s = stateOf(h);
    report(h, "position", 0);
    if (held(h)) {
        if (s.clip === null)
            write(h, "playing", true);
        else
            voice(h, s, 0);
        return;
    }
    if (s.el === null) {
        write(h, "playing", true);
        return;
    }
    s.el.currentTime = 0;
    if (value(h, "playing") === true)
        syncPlaying(h);
    else
        write(h, "playing", true);
}
// ── an in-memory Audio's voices ──────────────────────────────────────────────────────────────
function voice(h, s, offset) {
    const v = s.sink.start(s.clip, Math.max(0, offset), value(h, "loop") === true, Number(value(h, "playbackRate")), () => {
        s.voices.delete(v);
        if (s.voices.size > 0 || !alive(h))
            return;
        report(h, "position", value(h, "duration"));
        report(h, "playing", false);
        write(h, "ended", true);
        fireEnded(h);
        after();
    });
    if (v === null) {
        report(h, "playing", false);
        return;
    }
    s.voices.add(v);
    write(h, "ended", false);
    report(h, "playing", true);
}
function silence(s) {
    const vs = [...s.voices];
    s.voices.clear();
    for (const v of vs)
        v.stop();
}
/** A setting the element (or the sink and voices) takes as it is. */
const tune = (name) => (h) => {
    const s = MEDIA[h];
    if (s === undefined)
        return;
    const v = value(h, name);
    if (s.el !== null)
        s.el[name] = v;
    s.sink?.setVolume(Number(value(h, "volume")), value(h, "muted") === true);
    for (const x of s.voices) {
        x.setLoop(value(h, "loop") === true);
        x.setRate(Number(value(h, "playbackRate")));
    }
};
whenShown((h) => {
    if (!descends(tmplOf[h]?.cls ?? null, "Media"))
        return;
    if (isVideo(h)) {
        RD.setImageStretch?.(h, value(h, "fit"));
        const el = MEDIA[h]?.el;
        if (el != null && value(h, "loaded") === true)
            RD.setImage?.(h, el);
    }
});
export const Media = defineClass("Media", View, {
    attrs: {
        source: { def: "", kind: "value", put: load },
        playing: { def: false, kind: "boolean", put: syncPlaying },
        loop: { def: false, kind: "boolean", put: tune("loop") },
        muted: { def: true, kind: "boolean", put: tune("muted") },
        position: { def: 0, kind: "number", put: seek },
        volume: { def: 1, kind: "number", put: tune("volume") },
        playbackRate: { def: 1, kind: "number", put: tune("playbackRate") },
        ended: { def: false, kind: "boolean", readOnly: true },
        duration: { def: 0, kind: "number", readOnly: true },
        buffering: { def: false, kind: "boolean", readOnly: true },
        loaded: { def: false, kind: "boolean", readOnly: true },
        failed: { def: false, kind: "boolean", readOnly: true },
    },
    methods: { play: play },
    rules: [load],
});
export const Video = defineClass("Video", Media, {
    // (its views are a full surface of the renderer's, not a bare element)
    fullSurface: true,
    attrs: {
        fit: { def: "none", kind: "value", put: (h) => { if (shown(h))
                RD.setImageStretch?.(h, value(h, "fit")); } },
    },
});
export const Audio = defineClass("Audio", Media, {
    attrs: {
        // (sound: unmuted, and out of its parent's layout, by default)
        muted: { def: false, kind: "boolean", put: tune("muted") },
        ignoreLayout: { def: true, kind: "boolean" },
        inMemory: { def: false, kind: "boolean", put: load },
    },
});
//# sourceMappingURL=media.js.map