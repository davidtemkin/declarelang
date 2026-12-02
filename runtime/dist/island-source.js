// island-source — what a DOMIsland's `source` names, shown in an element: the browser
// renderers' island element (island.ts) and render=gpu's page-side box (gpu/shell.ts).
// No imports, so a page that only shows islands carries nothing else for it.
/** Show content in an island's element: a module (a `.js` or `.mjs` URL) whose export — named
 *  after `#`, `default` when none — is called with the element and the island's handle, as a
 *  page mounts a tenant; or a page, in a frame filling the element. Answers what takes it down. */
export function mountSource(el, url, handle) {
    let u;
    try {
        u = new URL(url);
    }
    catch {
        return () => { };
    }
    if (/\.m?js$/.test(u.pathname)) {
        const name = decodeURIComponent(u.hash.slice(1)) || "default";
        u.hash = "";
        let gone = false;
        let stop = null;
        import(/* @vite-ignore */ u.href).then((m) => {
            if (gone)
                return;
            const f = m[name] ?? m.default;
            if (typeof f !== "function") {
                console.warn(`[Declare] DOMIsland source '${url}': no function '${name}' to mount it with`);
                return;
            }
            stop = f(el, handle);
        }).catch((e) => console.error(`[Declare] DOMIsland source '${url}' failed to load`, e));
        return () => {
            gone = true;
            if (typeof stop === "function") {
                try {
                    stop();
                }
                catch { /* its own */ }
            }
            el.replaceChildren();
        };
    }
    const frame = el.ownerDocument.createElement("iframe");
    frame.src = url;
    frame.style.cssText = "display:block;border:0;width:100%;height:100%";
    el.append(frame);
    return () => frame.remove();
}
//# sourceMappingURL=island-source.js.map