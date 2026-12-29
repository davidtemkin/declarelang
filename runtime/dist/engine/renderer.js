/** The renderer's own optional calls and properties, which the host asks for by presence. */
const RENDERER_OWN = new Set(["makeSurface", "stencilDrawn", "setInputLater", "resolveInput", "keepRecipe", "makeFrom", "order", "annotates", "platformFocus", "platformPress", "rewrite", "setTenant", "elementOf", "linkElementOf", "then"]);
/** A RenderBackend of surface objects, by handle: one object per handle, every Surface call
 *  forwarded to it. The methods are made once, from the backend's own surface. */
export function objectRenderer(b) {
    const S = [];
    const NEG = new Map();
    const get = (h) => (h >= 0 ? S[h] : NEG.get(h));
    // the views painting in another's frame (travelWith), and whose: put in its parent — first shown, or
    // raised — a view that is away goes there again, and has the place to come home to
    const AWAY = new Map();
    // the surface asked what calls it answers is the first view's: none is made and thrown away
    let spare = null;
    const r = {
        headless: b.headless === true,
        make(h) { const s = spare ?? b.createSurface(); spare = null; if (h >= 0)
            S[h] = s;
        else
            NEG.set(h, s); },
        has: (h) => get(h) !== undefined,
        insert(p, h, before) {
            const ps = get(p), s = get(h);
            if (ps === undefined || s === undefined)
                return;
            ps.insertChild(s, before === null ? null : get(before) ?? null);
            const away = AWAY.get(h);
            if (away !== undefined)
                s.travelWith?.(get(away) ?? null);
        },
        drop(h) {
            const s = get(h);
            if (s === undefined)
                return;
            s.destroy();
            AWAY.delete(h);
            // (and whoever was painting in it: its handle is given to a view made later)
            if (AWAY.size > 0)
                for (const [g, host] of AWAY)
                    if (host === h)
                        AWAY.delete(g);
            if (h >= 0)
                S[h] = undefined;
            else
                NEG.delete(h);
        },
        attachRoot(host, h) { const s = get(h); if (s !== undefined)
            b.attachRoot(host, s); },
        objectOf: (h) => get(h) ?? null,
        elementOf: (h) => get(h)?.element ?? null,
        /** `h` paints in `host`'s frame (-1: at home): the surface is handed the host's surface */
        travelWith(h, host) {
            const s = get(h);
            if (host < 0)
                AWAY.delete(h);
            else
                AWAY.set(h, host);
            s?.travelWith?.(host < 0 ? null : get(host) ?? null);
        },
    };
    // the calls this backend's surfaces answer, from one of its own
    const probe = b.createSurface();
    const names = new Set();
    for (let p = probe; p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p))
        for (const n of Object.getOwnPropertyNames(p))
            if (n !== "constructor" && typeof probe[n] === "function")
                names.add(n);
    for (const n of names) {
        if (n in r || n === "insertChild" || n === "destroy")
            continue;
        // (exactly the arguments given: a surface counts them, as a backend's own caller passes them)
        r[n] = (h, ...args) => {
            const s = get(h);
            return s === undefined ? undefined : s[n](...args);
        };
    }
    r.richBlocks = probe.richBlocks === true;
    r.tellsSelectable = probe.tellsSelectable === true;
    // a document's numbers where nothing is shown: laid out on a surface made for the read, let go
    if (r.richBlocks)
        r.measureRich = (nodes, selectable, width) => {
            const s = b.createSurface();
            try {
                const got = s.setRichContent?.(nodes, selectable, width, () => { }, () => { });
                const m = s.richMetrics?.() ?? { firstBaseline: null, widest: 0 };
                return { height: typeof got === "number" && got >= 0 ? got : 0, firstBaseline: m.firstBaseline, widest: m.widest };
            }
            finally {
                s.destroy();
            }
        };
    // a backend whose surfaces answer any call (a test's stand-in): any surface call is forwarded,
    // and none of the renderer's own optional ones is claimed (the host asks for those by presence)
    const anyCall = typeof probe["$" + "any-call"] === "function";
    spare = probe;
    if (anyCall)
        return new Proxy(r, { get: (o, n) => {
                if (typeof n !== "string" || n in o || RENDERER_OWN.has(n))
                    return o[n];
                return (h, ...args) => {
                    const s = get(h);
                    return s?.[n]?.(...args);
                };
            } });
    return r;
}
//# sourceMappingURL=renderer.js.map