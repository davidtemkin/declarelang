// trackpad-pinch — a trackpad's pinch, delivered as the pinch two fingers make on
// a touch screen: `onPinchStart`, `onPinch` with a cumulative `scale` and a
// `center`, `onPinchEnd`. One handler serves both devices.
//
// Two sources, by browser:
//   - the wheel with ctrl set (Chrome, Firefox, Safari alike, and the Mac host's
//     magnify): a scale step per event, no start and no end. The start is the
//     first event, the end a pause of END_MS; the center is the pointer.
//   - Safari's own gesture events (desktop only): a real start and end, a
//     cumulative scale, and rotation. While one runs, the wheel's copies of the
//     same pinch are ignored, so a pinch is never counted twice.
/** A pause this long ends a wheel-made pinch, in ms. */
export const END_MS = 140;
/** How far one unit of the wheel's delta scales: the browsers' own page zoom rate. */
const WHEEL_RATE = 100;
const WHEEL = new WeakMap();
const GESTURE = new WeakMap();
// Safari: a gesture under way, and when the last one ended (its wheel copies trail it)
let gestures = 0;
let gestureEnded = -1e9;
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const payload = (s) => ({ scale: s.scale, rotation: s.rotation, center: { x: s.x, y: s.y } });
/** One wheel event of a trackpad pinch over the view `key` claims, at the root point. */
export function pinchFromWheel(key, sink, rootX, rootY, deltaY) {
    if (gestures > 0 || now() - gestureEnded < 120)
        return;
    let s = WHEEL.get(key);
    if (s === undefined) {
        s = { sink, scale: 1, rotation: 0, x: rootX, y: rootY, timer: 0 };
        WHEEL.set(key, s);
        sink("pinchStart", rootX, rootY, payload(s));
    }
    s.x = rootX;
    s.y = rootY;
    s.scale *= Math.exp(-deltaY / WHEEL_RATE);
    sink("pinch", rootX, rootY, payload(s));
    if (s.timer !== 0)
        clearTimeout(s.timer);
    const done = s;
    done.timer = setTimeout(() => {
        if (WHEEL.get(key) !== done)
            return;
        WHEEL.delete(key);
        done.sink("pinchEnd", done.x, done.y, payload(done));
    }, END_MS);
}
/** Safari's gesture events over the view `key` claims: `scale` and `rotation` are
 *  the gesture's own, cumulative. */
export function pinchFromGesture(key, sink, phase, scale, rotation, rootX, rootY) {
    if (phase === "start") {
        gestures++;
        // a wheel-made pinch already under way on this view hands over to the gesture
        const w = WHEEL.get(key);
        if (w !== undefined) {
            if (w.timer !== 0)
                clearTimeout(w.timer);
            WHEEL.delete(key);
        }
        const s = { sink, scale: 1, rotation: 0, x: rootX, y: rootY, timer: 0 };
        GESTURE.set(key, s);
        if (w === undefined)
            sink("pinchStart", rootX, rootY, payload(s));
        return;
    }
    const s = GESTURE.get(key);
    if (s === undefined)
        return;
    s.x = rootX;
    s.y = rootY;
    if (Number.isFinite(scale) && scale > 0)
        s.scale = scale;
    if (Number.isFinite(rotation))
        s.rotation = rotation;
    if (phase === "change") {
        sink("pinch", rootX, rootY, payload(s));
        return;
    }
    GESTURE.delete(key);
    gestures = Math.max(0, gestures - 1);
    gestureEnded = now();
    sink("pinchEnd", rootX, rootY, payload(s));
}
//# sourceMappingURL=trackpad-pinch.js.map