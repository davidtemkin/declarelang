// engine/pointer-in — the pointer facts of a program in a box of the page (a page's embedded program,
// an island's tenant), from the box's own events. Apart from engine/page.ts so a host with no page
// of elements (the Mac, the GPU worker) never carries the page's renderer for it.
import { localPoint } from "../page-scroll.js";
import { noteFinger } from "../interaction.js";
/** The pointer facts of a program in a box (a page's embedded program, an island's tenant): where it
 *  is in the box's own units — through any transform the box is under (a scaled window) — whether it
 *  hovers, is down, is over text; a finger's quick tap held pressed a moment (noteFinger). Returns
 *  the way to stop: a release is heard at the window, which outlives the program. */
export function wirePointerIn(app, host) {
    const stop = new AbortController(), heard = { passive: true, signal: stop.signal };
    const at = (e) => {
        const p = localPoint(host, e.clientX, e.clientY);
        app.pointerX = p.x;
        app.pointerY = p.y;
        app.pointerHovering = e.pointerType !== "touch";
    };
    host.addEventListener("pointermove", (e) => {
        at(e);
        const t = e.target;
        app.pointerOverText = t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA");
    }, heard);
    host.addEventListener("pointerleave", () => { app.pointerHovering = false; app.pointerOverText = false; }, heard);
    // (a finger's quick tap is held pressed a moment: interaction.ts noteFinger, as main's box wiring)
    host.addEventListener("pointerdown", (e) => { at(e); app.pointerDown = true; if (e.pointerType === "touch")
        noteFinger(app, "down", Number(app.pointerX), Number(app.pointerY)); }, heard);
    addEventListener("pointerup", (e) => {
        if (app.pointerDown === true)
            app.pointerDown = false;
        if (e.pointerType === "touch") {
            const p = localPoint(host, e.clientX, e.clientY);
            noteFinger(app, "up", p.x, p.y);
        }
    }, heard);
    // a finger the browser takes for a scroll, or a host's drag takes, ends in a cancel, not an up:
    // the press is over all the same (a tenant's row left drawn pressed under a sideways swipe)
    addEventListener("pointercancel", () => { if (app.pointerDown === true)
        app.pointerDown = false; }, heard);
    return () => stop.abort();
}
//# sourceMappingURL=pointer-in.js.map