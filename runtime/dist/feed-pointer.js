// feed-pointer — the pointer for a program composed into an island.
import { App, View } from "./view.js";
import { rootToLocal } from "./interaction.js";
/** The pointer for a tenant composed into `island` — its root surface a child of the island's
 *  (boot.ts mountEmbeddedApp; the Mac's mac-boot.js `mountCompiled`). Such a tenant has no
 *  element and no input router of its own, so nothing hands it the pointer as
 *  `wireEnvironmentEmbedded` hands an element-mounted one: these listeners do, until the
 *  returned function stops them. Window, capture phase, added after its host's
 *  (wireEnvironment, or the host tenant's own), so each event finds the host's facts current
 *  and lands before the event is routed (a press-then-drag inside one frame must not read
 *  the press point). Its coordinates are its island box's frame (the hit walk's mapping,
 *  rootToLocal: scroll, scale, rotation, 3D) and follow the pointer out of the box, so a drag
 *  that leaves it continues (the DOM's pointer capture); the press is its own only when it
 *  began inside the box; hover is inside the box. Only the renderers that compose call it
 *  (canvas, render=gpu's worker, the Mac host): canvas-backend.ts hands it on, so a DOM
 *  build, which carries that module's stand-in, carries none of it. */
export function feedPointer(app, island) {
    let top = island;
    while (top.parent instanceof View)
        top = top.parent;
    if (!(top instanceof App))
        return () => { };
    const host = top;
    const feed = (type) => {
        if (island.$surface === null)
            return;
        const [lx, ly] = rootToLocal(island, host.pointerX + host.scrollX, host.pointerY + host.scrollY);
        const inside = lx >= 0 && ly >= 0 && lx < island.width && ly < island.height;
        if (app.pointerX !== lx)
            app.pointerX = lx;
        if (app.pointerY !== ly)
            app.pointerY = ly;
        if (type !== "out" && app.lastPointerType !== host.lastPointerType)
            app.lastPointerType = host.lastPointerType;
        if (type === "down" && inside && !app.pointerDown)
            app.pointerDown = true;
        if (type === "up" && app.pointerDown)
            app.pointerDown = false;
        const hovering = type !== "out" && host.pointerHovering && inside;
        if (app.pointerHovering !== hovering)
            app.pointerHovering = hovering;
        const overText = hovering && host.pointerOverText;
        if (app.pointerOverText !== overText)
            app.pointerOverText = overText;
    };
    const move = () => feed("move"), down = () => feed("down"), up = () => feed("up");
    const out = (e) => { if (e.relatedTarget === null)
        feed("out"); };
    const w = window;
    w.addEventListener("pointermove", move, { passive: true, capture: true });
    w.addEventListener("pointerdown", down, { passive: true, capture: true });
    w.addEventListener("pointerup", up, { passive: true, capture: true });
    w.addEventListener("pointercancel", up, { passive: true, capture: true });
    w.addEventListener("pointerout", out);
    return () => {
        w.removeEventListener("pointermove", move, { capture: true });
        w.removeEventListener("pointerdown", down, { capture: true });
        w.removeEventListener("pointerup", up, { capture: true });
        w.removeEventListener("pointercancel", up, { capture: true });
        w.removeEventListener("pointerout", out);
    };
}
//# sourceMappingURL=feed-pointer.js.map