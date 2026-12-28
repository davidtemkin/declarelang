// crawl — extraction generalized from the t=0 snapshot to t=0 PER REACHABLE
// LOCATION (docs/system-design/location.md §7). The single-page extractor (static-html.ts) settles the
// DEFAULT location and serializes; the crawl follows the fragment links out of that
// settled tree, cold-boots each new location, and serializes it too, to closure.
//
// Enumeration is a CRAWL, not source analysis: staticHtml already wraps every
// location link — an `app.location.address = <expr>` write (compiler/src/links.ts) and a
// `[x](#frag)` in rendered content alike — in a real `<a href="#…">`. So the reachable
// set is exactly the `href="#…"` values in the emitted HTML, per settled instance,
// data-driven links included (the docs rail's `"guide/" + cid` over replicated tabs).
// The extractor sees what a live crawler pointed at the running site would see.
//
// THE OUTPUT IS ONE DOCUMENT (David's ruling, 2026-07-15): the program URL is the
// sole address, so the crawl does not mint per-location addresses — it appends each
// reachable location's content to the one extracted document as a `<section
// id="<location>">`. The fragment links then resolve INTRA-document (the docs rail
// is a working table of contents in the static form), and because a section's `id`
// IS the live `app.location.address`, any fragment that survives into a click-through
// opens the live app at exactly that location. No rewriting, no synonym addresses,
// no second URL space. The known trade: search engines rank one URL for all the
// content — a click lands on the program URL; at worst, at the default location.
//
// Each location is a FRESH cold boot (seed fragment, settle, serialize) with NO LIVE
// NETWORK (§9, and the build-time data rule): a DataSource url resolves from the
// app's own material — a caller-supplied fixture, or the `data` resolver (disk under
// the origin dir in Node; the same deployed file in the browser) — and anything else
// FAILS THE CRAWL LOUDLY: network-fetched data is never indexed, and silence would
// read as "indexed" when it isn't. Deterministic by construction — fixed env vector,
// fixed measurer, same data bytes — so the browser and Node crawls are byte-identical,
// extending the oracle discipline to the whole document.
import * as Runtime from "../../runtime/dist/engine/instantiate.js";
// (a program's objects, as the engine answers them; `x instanceof View` asks its class chain)
const { buildProgram, settle, App, HeadlessBackend, arriveAs, linkIslandTenant, islandProvisions, provideMeasurer, provideTransport, provideStreams } = Runtime;
import { approximateMeasurer, DEFAULT_ENV } from "./headless.js";
import { staticHtml } from "./static-html.js";
/** How deep tenants-within-tenants are followed. */
const ISLAND_DEPTH = 2;
/** A url with a scheme (or protocol-relative) — the NETWORK, never crawled. A bare
 *  relative path is the app's own material. */
const isAbsoluteUrl = (url) => /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//");
/** The crawl transport: fixtures, then the own-material resolver for relative urls;
 *  everything else is recorded as a refusal (and rejected, so the DataSource lands
 *  `failed` for THIS boot) — the crawl throws on any refusal once enumeration ends.
 *  Every request is tracked in `pending` until it lands, so the boot can wait for
 *  data to QUIESCENCE rather than a fixed pump — the browser's resolver is a real
 *  same-origin fetch, and serializing before it lands would race (and break the
 *  byte-identical discipline vs Node's synchronous disk read). */
function crawlTransport(opts, refusals, pending) {
    const fixtures = opts.fixtures ?? {};
    const track = (p) => {
        pending.add(p);
        p.catch(() => { }).finally(() => pending.delete(p));
        return p;
    };
    return (url) => {
        // Resolvers hand back the file's MATERIAL — parsed JSON, or the raw string
        // for a text file. Both DataSource formats read from the one response: a
        // `format = "text"` source takes the string; json takes the value.
        const respond = (value) => ({
            ok: true, status: 200,
            json: () => Promise.resolve(value),
            text: () => Promise.resolve(typeof value === "string" ? value : JSON.stringify(value)),
        });
        if (Object.prototype.hasOwnProperty.call(fixtures, url))
            return track(Promise.resolve(respond(fixtures[url])));
        if (isAbsoluteUrl(url)) {
            refusals.set(url, "a network url — network-fetched data is never indexed (docs/system-design/location.md §9)");
            return track(Promise.reject(new Error(`crawl refused network fetch — ${url}`)));
        }
        if (opts.data !== undefined) {
            return track(Promise.resolve(opts.data(url)).then((value) => {
                if (value !== null && value !== undefined)
                    return respond(value);
                refusals.set(url, "not found in the app's own material");
                throw new Error(`crawl: no such data file — ${url}`);
            }));
        }
        refusals.set(url, "no data resolver supplied to the crawl");
        return track(Promise.reject(new Error(`crawl has no data source for ${url}`)));
    };
}
/** Pump microtasks and one macrotask — lets a landed transport response flow
 *  through the DataSource's remaining awaits (`res.json()`, the value write). */
async function drainAsync() {
    for (let i = 0; i < 8; i++)
        await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
}
/** Cold boot the program at `location` under the crawl transport and settle to DATA
 *  quiescence: wait out every in-flight transport request (a landed batch may settle
 *  into code that fetches MORE — loop until none remain), then serialize. The caller
 *  serializes then `app.discard()`s. */
async function bootAt(program, opts, location, refusals, beforeSettle) {
    const env = { ...DEFAULT_ENV, ...opts.env };
    if (typeof document === "undefined")
        provideMeasurer(approximateMeasurer());
    const pending = new Set();
    const prev = provideTransport(crawlTransport(opts, refusals, pending));
    // Streams never open under a crawl (streams.md §4): a stream is live,
    // ordered, transient — nothing a snapshot could honestly index. Unlike a
    // refused FETCH this is not recorded as a refusal (which would fail the
    // crawl): fetched data has build-time remedies (inline it, ship a file),
    // a stream by definition has none — the source just lands `failed` and
    // the app's static content is what the snapshot honestly is.
    const refuseStream = (url) => {
        throw new Error(`crawl refused stream connection — ${url} (streams are never indexed)`);
    };
    const prevStreams = provideStreams({ eventSource: refuseStream, socket: refuseStream, request: refuseStream });
    try {
        const app = buildProgram(program, { provides: opts.provides });
        app.$attach(new HeadlessBackend(), null);
        app.hostWidth = env.hostWidth;
        app.hostHeight = env.hostHeight;
        app.systemDark = env.dark;
        // an island tenant: built with what its island provides and linked before
        // its first settle, exactly as the live hosts do it
        beforeSettle?.(app);
        // "" = the declared default (seed nothing). A seeded location routes
        // through FOLLOW when the app declares an onFollowLink (location.md §0.8.3):
        // the crawl sees the same redirects users do — the hook runs at t=0
        // initials, exactly the cold-arrival contract (§0.6).
        if (location !== "") {
            arriveAs("address", () => {
                if (typeof app.onFollowLink === "function")
                    app.followLink("#" + location);
                else
                    app.location.address = location;
            });
        }
        settle();
        await drainAsync();
        let spins = 0;
        while (pending.size > 0) {
            await Promise.allSettled([...pending]);
            settle();
            await drainAsync();
            // DIAGNOSTIC (Declare-Optimize): a wait that never empties is a spin, not a wait
            if (++spins > 2000)
                throw new Error(`crawl: the transport wait spun ${spins} times with ${pending.size} request(s) still pending at #${location}`);
        }
        settle();
        return app;
    }
    finally {
        provideTransport(prev);
        provideStreams(prevStreams);
    }
}
/** Extract every VISIBLE island tenant under a settled app (CrawlOptions.islands):
 *  each `run:<name>` slot's program is booted headlessly, linked to its island,
 *  settled to data quiescence, and serialized — its own islands followed to
 *  ISLAND_DEPTH. Returns island view → tenant HTML, for staticHtml to inline.
 *  Names starting "__" are the live-edit channels (no program on disk) and stay
 *  empty. A tenant's paths are its own: its relative data urls, and the programs
 *  its own islands name, resolve in the folder of the tenant's program, as on a
 *  live page — so each is handed to the page's resolver as the path from the
 *  page's folder (the tenant's folder, then the path it wrote). */
async function tenantsOf(app, opts, refusals, depth) {
    const out = new Map();
    if (opts.islands === undefined || depth >= ISLAND_DEPTH)
        return out;
    const found = [];
    const scan = (v) => {
        if (v.visible === false)
            return;
        // (the key a runtime gives its island: a getter, or a method that answers it)
        const key = typeof v.$embedKey === "function" ? v.$embedKey.call(v) : v.$embedKey;
        if (typeof key === "string" && key.startsWith("run:")) {
            found.push({ view: v, name: key.slice(4) });
            return;
        }
        for (const c of v.children ?? [])
            if (c !== null && typeof c === "object")
                scan(c);
    };
    scan(app);
    for (const { view, name } of found) {
        if (name === "" || name.startsWith("__"))
            continue;
        const prog = await opts.islands(name);
        if (prog === null) {
            throw new Error(`crawl: the island program '${name}' was not found — an AppIsland's program must resolve ` +
                `as the host resolves it (<program>.declare, relative to the host program)`);
        }
        if (prog.program === null) {
            throw new Error(`crawl: the island program '${name}' did not compile:\n${prog.report ?? ""}`);
        }
        let unlink = () => { };
        // (the tenant's folder, from this program's: where what it names is found)
        const dir = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
        const own = (path) => dir === "" || isAbsoluteUrl(path) || path.startsWith("/") ? path : dir + path;
        const within = {
            ...opts,
            ...(opts.data !== undefined ? { data: (url) => opts.data(own(url)) } : {}),
            islands: (n) => opts.islands(own(n)),
        };
        const tenant = await bootAt(prog.program, { ...within, registry: undefined, provides: islandProvisions(view) }, "", refusals, (t) => { unlink = linkIslandTenant(view, t); });
        try {
            const inner = await tenantsOf(tenant, within, refusals, depth + 1);
            out.set(view, rebaseTenant(staticHtml(tenant, inner), name));
        }
        finally {
            unlink();
            tenant.discard();
        }
    }
    return out;
}
/** A tenant's media resolve BESIDE ITS OWN PROGRAM at run time (host-client
 *  childAssetBase: the island's program path, relative to the host's), but
 *  its serialized HTML is inlined into the HOST's document — so a relative
 *  `src`/`poster` is rewritten to the same place, relative to the host's
 *  directory (`resources/a.png` in "../architecture/architecture" becomes
 *  `../architecture/resources/a.png`). Absolute, root-relative, data: and
 *  fragment URLs pass through; hrefs are never touched (navigation targets are
 *  authored against the deploy root, not a directory). */
function rebaseTenant(html, name) {
    const parts = [];
    for (const seg of name.split("/").slice(0, -1)) {
        if (seg === "..") {
            if (parts.length > 0 && parts[parts.length - 1] !== "..")
                parts.pop();
            else
                parts.push("..");
        }
        else if (seg !== "." && seg !== "")
            parts.push(seg);
    }
    if (parts.length === 0)
        return html;
    const prefix = parts.join("/") + "/";
    return html.replace(/\b(src|poster)="([^"]*)"/g, (m, attr, url) => /^([a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(url) ? m : `${attr}="${prefix}${url}"`);
}
/** Serialize a settled app for the crawl: the document HTML (island tenants
 *  inlined) and the HOST-ONLY HTML the location links are discovered from — a
 *  tenant's own fragment links name the TENANT's locations, never the host's. */
async function serialize(app, opts, refusals) {
    const linkHtml = staticHtml(app);
    const tenants = await tenantsOf(app, opts, refusals, 0);
    return { html: tenants.size === 0 ? linkHtml : staticHtml(app, tenants), linkHtml };
}
/** A WARM crawl session (CrawlOptions.warm): the same boot bootAt performs,
 *  but the transport/stream providers stay installed for the session's whole
 *  life — later flips may fetch (a location-derived DataSource url) — and the
 *  app is REUSED: `flip(location)` is an incremental settle plus data
 *  quiescence, not a build. Arrival semantics match bootAt exactly (follow
 *  when the app declares onFollowLink; a raw seed otherwise), so the two paths
 *  cannot drift in what an arrival MEANS — only in what it costs. */
async function warmSession(program, opts, refusals) {
    const env = { ...DEFAULT_ENV, ...opts.env };
    if (typeof document === "undefined")
        provideMeasurer(approximateMeasurer());
    const pending = new Set();
    const prev = provideTransport(crawlTransport(opts, refusals, pending));
    const refuseStream = (url) => {
        throw new Error(`crawl refused stream connection — ${url} (streams are never indexed)`);
    };
    const prevStreams = provideStreams({ eventSource: refuseStream, socket: refuseStream, request: refuseStream });
    const app = buildProgram(program, { provides: opts.provides });
    app.$attach(new HeadlessBackend(), null);
    app.hostWidth = env.hostWidth;
    app.hostHeight = env.hostHeight;
    app.systemDark = env.dark;
    const quiesce = async () => {
        settle();
        await drainAsync();
        let spins = 0;
        while (pending.size > 0) {
            await Promise.allSettled([...pending]);
            settle();
            await drainAsync();
            if (++spins % 200 === 0)
                console.error(`crawl(warm): still waiting after ${spins} rounds, ${pending.size} pending`);
            if (spins > 2000)
                throw new Error(`crawl(warm): the transport wait spun ${spins} times with ${pending.size} request(s) pending`);
        }
        settle();
    };
    await quiesce();
    return {
        app,
        flip: async (location) => {
            if (location !== "" && location !== app.location.address) {
                arriveAs("address", () => {
                    if (typeof app.onFollowLink === "function")
                        app.followLink("#" + location);
                    else
                        app.location.address = location;
                });
            }
            await quiesce();
        },
        dispose: () => {
            app.discard();
            provideTransport(prev);
            provideStreams(prevStreams);
        },
    };
}
/** The fragment locations linked from an emitted document — every `href="#…"`
 *  (staticHtml's realization of a location link). Anchors ride along; the caller
 *  canonicalizes. Minimal unescaping (only `&amp;`, the sole char escAttr emits). */
export function fragmentHrefs(html) {
    const out = [];
    for (const m of html.matchAll(/href="#([^"]*)"/g))
        out.push(m[1].replace(/&amp;/g, "&"));
    return out;
}
/** The canonical document key for a location (§7 dedup rules 1–2): the anchor is
 *  stripped (`#x@a` ≡ `#x` — an anchor is a viewpoint, not a page), and the declared
 *  default is canonicalized to "" (an empty fragment and the declared initial are the
 *  same page). Everything else is its own key. */
export function canonKey(location, defaultLoc) {
    const base = location.split("@")[0];
    return base === "" || base === defaultLoc ? "" : base;
}
/** Crawl the reachable locations to closure, one cold boot each (§7). Returns one
 *  CrawlDoc per DISTINCT document: dedup by canonical key (visited set), then by
 *  output hash (rule 3 — different keys, identical bytes → one document, the first
 *  key kept, deterministic since extraction is). A location nothing links to is not
 *  emitted (rule: discoverable = linked). The default is always docs[0]. THROWS when
 *  any boot needed data the crawl could not honestly supply (the loud-failure rule):
 *  the message names each url and the fix. */
export async function crawlLocations(program, opts = {}) {
    return (await crawlAll(program, opts)).docs;
}
/** The crawl plus the app's settled `appName` — the human name the crawled
 *  page's <title> should carry (SEO: the extractor reads the SETTLED value, so
 *  a constraint-derived name is as extractable as a literal). One title per
 *  crawl, matching the one-document ruling (the program URL is the sole
 *  address); "" when the app declares no name — the caller keeps its default. */
async function crawlAll(program, opts = {}) {
    const refusals = new Map();
    // The declared default = a fresh boot's location, so `""`/default canonicalize.
    const probe = await bootAt(program, opts, "", refusals);
    const defaultLoc = probe.location.address;
    const title = probe.appName, language = probe.language;
    probe.discard();
    const byKey = new Map();
    const byHash = new Map(); // output hash → the key that owns it
    const queue = [""]; // start at the default
    const badRefs = new Map(); // unknown bare name → where it was met
    // A traversal EDGE, resolved (location.md §0.3/§0.8): a bare name may be an
    // anchor — its location is the registry-derived destination, compounded so
    // the anchor rides to the reveal. An unknown bare name under a registry is
    // the data tier's check failing — recorded, and fatal below. Compounds and
    // computed locations pass through (canonKey strips/keeps as ruled).
    const resolveEdge = (l, at) => {
        const reg = opts.registry;
        if (reg === undefined)
            return l; // pre-registry caller
        if (l === "" || l.includes("@") || l.includes("/"))
            return l;
        if (reg.anchors[l] !== undefined)
            return reg.anchors[l] === "" ? null : reg.anchors[l] + "@" + l;
        if (!reg.destinations.includes(l)) {
            badRefs.set("#" + l, at);
            return null;
        }
        return l;
    };
    // SEEDS (§0.8.2): the authored surface needs no discovery — every registry
    // destination, plus the app's own `crawlSeeds` (an ordinary attribute, read
    // at t=0 off the probe).
    for (const d of opts.registry?.destinations ?? [])
        queue.push(d);
    const declaredSeeds = probe.crawlSeeds;
    if (Array.isArray(declaredSeeds)) {
        for (const s of declaredSeeds)
            if (typeof s === "string" && s.startsWith("#"))
                queue.push(s.slice(1));
    }
    const budget = opts.budget ?? 512;
    let boots = 0;
    // WARM mode (CrawlOptions.warm): one session, flips instead of boots.
    const session = opts.warm === true ? await warmSession(program, opts, refusals) : null;
    try {
        while (queue.length > 0) {
            const location = queue.shift();
            const key = canonKey(location, defaultLoc);
            if (byKey.has(key))
                continue;
            // §0.8.4 — termination is DECLARED, never inferred: overflow names the
            // frontier it abandoned. An unbounded family (next-month, forever) is the
            // app's bug; bound what the links emit over fixtures, or raise the budget
            // deliberately.
            if (++boots > budget) {
                const frontier = [location, ...queue].slice(0, 12).map((q) => "#" + (q || defaultLoc)).join(", ");
                throw new Error(`crawl exceeded its budget of ${budget} locations — the reachable set over fixture ` +
                    `material must be finite (docs/system-design/location.md §0.8.4). Abandoned frontier: ${frontier}` +
                    (queue.length > 11 ? ` … and ${queue.length - 11} more` : ""));
            }
            let html;
            let linkHtml;
            if (session !== null) {
                await session.flip(key === "" ? defaultLoc : location);
                ({ html, linkHtml } = await serialize(session.app, opts, refusals));
            }
            else {
                const app = await bootAt(program, opts, key === "" ? "" : location, refusals);
                try {
                    ({ html, linkHtml } = await serialize(app, opts, refusals));
                }
                finally {
                    app.discard();
                }
            }
            const links = fragmentHrefs(linkHtml);
            // Rule 3: identical serialized bytes → one document (an output-hash alias).
            const h = hashOf(html);
            const owner = byHash.get(h);
            if (owner !== undefined) {
                byKey.set(key, byKey.get(owner));
                continue;
            }
            byHash.set(h, key);
            byKey.set(key, { key, location: key === "" ? "" : location, html });
            for (const raw of links) {
                const l = resolveEdge(raw, "#" + (key || defaultLoc));
                if (l === null)
                    continue;
                const k = canonKey(l, defaultLoc);
                if (!byKey.has(k) && !queue.some((q) => canonKey(q, defaultLoc) === k))
                    queue.push(l);
            }
        }
        // The warm/cold PARITY GATE: a deterministic sample of documents is
        // re-derived by cold boot and compared byte-for-byte — an app whose
        // rendering depends on HOW a location is arrived at must be crawled cold,
        // and silence here would put the divergence IN THE INDEX.
        if (session !== null) {
            const keys = [...byKey.keys()].filter((k) => k !== "");
            const n = Math.min(opts.verifyWarm ?? 2, keys.length);
            const picks = new Set();
            for (let i = 0; i < n; i++)
                picks.add(keys[Math.floor((i * (keys.length - 1)) / Math.max(1, n - 1))]);
            for (const k of picks) {
                const doc = byKey.get(k);
                const app = await bootAt(program, opts, doc.location, refusals);
                let coldHtml;
                try {
                    coldHtml = (await serialize(app, opts, refusals)).html;
                }
                finally {
                    app.discard();
                }
                if (coldHtml !== doc.html) {
                    throw new Error(`warm crawl diverged from a cold boot at '#${k}' (${doc.html.length} vs ${coldHtml.length} bytes) — ` +
                        `this app's rendering depends on how a location is arrived at, which the index must not ` +
                        `encode. Crawl it cold (warm: false), or remove the arrival-order dependence.`);
                }
            }
        }
    }
    finally {
        session?.dispose();
    }
    if (badRefs.size > 0) {
        const lines = [...badRefs].map(([ref, at]) => `  ${ref} (linked from ${at})`).join("\n");
        throw new Error(`crawl found references naming no declared destination or anchor:\n${lines}\n` +
            `Every bare '#name' must be a shows or anchor name (docs/system-design/location.md §0.3) — ` +
            `the data tier is crawl-checked, so a bad reference in nav data fails the build here.`);
    }
    if (refusals.size > 0) {
        const lines = [...refusals].map(([url, why]) => `  ${url} — ${why}`).join("\n");
        throw new Error(`crawl failed — data this app fetches is not part of its build-time material:\n${lines}\n` +
            `Indexable content must be baked at build time (docs/system-design/location.md §9): inline the data ` +
            `(Dataset contents), ship it as a file beside the app (a relative url), or accept that ` +
            `this content is not indexed (build it with crawler=false, and drop ?extract).`);
    }
    // De-alias: distinct keys that resolved to one doc share its object; return the
    // unique documents (the owners), in first-seen order.
    const seen = new Set();
    const out = [];
    for (const doc of byKey.values())
        if (!seen.has(doc)) {
            seen.add(doc);
            out.push(doc);
        }
    return { docs: out, title, language };
}
/** A small, stable content hash (FNV-1a) — deterministic across Node and the
 *  browser, so the crawl's output-hash dedup is identical on both. */
function hashOf(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
}
const escId = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
/** The ONE crawled document: the default location's content, then each other
 *  reachable location's content as a `<section id="<location>">` — so the emitted
 *  `href="#<location>"` links resolve intra-document, and a fragment that survives
 *  into a click-through addresses the live app identically. This is what `?extract`
 *  returns and `crawler=true` bakes when the caller asks for the crawl. */
export async function crawlDocument(program, opts = {}) {
    return (await crawlExtract(program, opts)).html;
}
/** crawlDocument plus the settled `appName` as `title` and `language` — for callers baking a
 *  full page around the extraction (`crawlerDocument`, the run-page `<title>`),
 *  so the crawled page is named by the app, not the filename. "" = no declared
 *  name; the caller falls back to whatever it titled the page before. */
export async function crawlExtract(program, opts = {}) {
    const { docs, title, language } = await crawlAll(program, opts);
    const parts = [docs[0].html];
    for (const d of docs.slice(1))
        parts.push(`<section id="${escId(d.key)}">\n${d.html}\n</section>`);
    return { html: parts.join("\n"), title, language };
}
//# sourceMappingURL=crawl.js.map