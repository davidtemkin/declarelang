import { type Environment } from "./headless.js";
import type { Program } from "../../runtime/dist/parser.js";
export interface CrawlOptions {
    env?: Environment;
    /** The values a host provides the app from its first evaluation (its
     *  `hostProvided` reads) — an island tenant's, from its island. */
    provides?: Record<string, unknown>;
    /** url → JSON data, highest precedence — a test's canned model, or a snapshot. */
    fixtures?: Record<string, unknown>;
    /** Resolve a RELATIVE url (the app's own material — the build-time data rule) to
     *  its JSON, or null when the file does not exist. Node callers pass a disk reader
     *  over the program's origin dir (compile-node `diskDataResolver`); the browser
     *  passes a same-origin fetch. Absolute urls never reach this — they are the
     *  network, and the network fails the crawl. */
    data?: (url: string) => Promise<unknown> | unknown;
    /** The compile's authored link namespace (Compiled.linkRegistry, location.md
     *  §0.3): destinations SEED the crawl (the authored surface needs no
     *  discovery), and every bare fragment edge met during traversal is resolved
     *  against it — an unknown authored name FAILS the crawl (the data tier's
     *  check). Absent (an old caller): edges pass unchecked, seeds are the
     *  default location only — the pre-registry behavior, kept whole. */
    registry?: {
        destinations: readonly string[];
        anchors: Readonly<Record<string, string>>;
    };
    /** Traversal budget (location.md §0.8.4): the maximum number of location
     *  boots. Overflow THROWS naming the abandoned frontier — silent truncation
     *  forbidden. Termination is the app's obligation: its reachable set over
     *  fixture material must be finite. */
    budget?: number;
    /** WARM crawl (the follow-equivalence dividend, location.md §0.8): ONE boot,
     *  then location flips on the shared app — an incremental settle per
     *  destination instead of a fresh build + data re-parse per destination.
     *  Legal exactly because warm arrival == cold arrival is now follow's
     *  stated postcondition; measured on apps/docs: 206s cold → 2.5s warm,
     *  91/91 documents byte-identical. Guarded, not trusted: `verifyWarm`
     *  documents (default 2, deterministic picks) are ALSO cold-booted and
     *  compared byte-for-byte — a divergence fails the crawl loudly, naming
     *  the location, because a warm/cold split is precisely the dishonesty
     *  §9 exists to keep out of the index. */
    warm?: boolean;
    verifyWarm?: number;
    /** ISLAND TENANTS (composed pages): resolve an `AppIsland`'s program name —
     *  the `run:<name>` its slot carries — to that program, compiled. The host
     *  mounts a tenant only in a live browser, so without this the crawl sees an
     *  empty box; with it, every VISIBLE island's tenant is booted headlessly,
     *  extracted, and inlined where the island sits, so a page composed of
     *  programs is indexed as the page a reader sees. Callers resolve the name
     *  exactly as the host does (`<program>.declare`, relative to the host
     *  program). Absent: islands stay empty, the pre-island behavior. A name that
     *  does not resolve or compile FAILS the crawl (the loud-failure rule). */
    islands?: (name: string) => Promise<IslandProgram | null> | IslandProgram | null;
}
/** A resolved island tenant: its compiled program with its links (null = the
 *  compile failed, with `report` saying why). */
export interface IslandProgram {
    program: Program | null;
    report?: string;
}
/** One crawled location: its canonical KEY (anchor stripped, default canonicalized
 *  — also the section id in the assembled document), a representative LOCATION that
 *  reaches it, and its serialized content. */
export interface CrawlDoc {
    key: string;
    location: string;
    html: string;
}
/** The fragment locations linked from an emitted document — every `href="#…"`
 *  (staticHtml's realization of a location link). Anchors ride along; the caller
 *  canonicalizes. Minimal unescaping (only `&amp;`, the sole char escAttr emits). */
export declare function fragmentHrefs(html: string): string[];
/** The canonical document key for a location (§7 dedup rules 1–2): the anchor is
 *  stripped (`#x@a` ≡ `#x` — an anchor is a viewpoint, not a page), and the declared
 *  default is canonicalized to "" (an empty fragment and the declared initial are the
 *  same page). Everything else is its own key. */
export declare function canonKey(location: string, defaultLoc: string): string;
/** Crawl the reachable locations to closure, one cold boot each (§7). Returns one
 *  CrawlDoc per DISTINCT document: dedup by canonical key (visited set), then by
 *  output hash (rule 3 — different keys, identical bytes → one document, the first
 *  key kept, deterministic since extraction is). A location nothing links to is not
 *  emitted (rule: discoverable = linked). The default is always docs[0]. THROWS when
 *  any boot needed data the crawl could not honestly supply (the loud-failure rule):
 *  the message names each url and the fix. */
export declare function crawlLocations(program: Program, opts?: CrawlOptions): Promise<CrawlDoc[]>;
/** The ONE crawled document: the default location's content, then each other
 *  reachable location's content as a `<section id="<location>">` — so the emitted
 *  `href="#<location>"` links resolve intra-document, and a fragment that survives
 *  into a click-through addresses the live app identically. This is what `?extract`
 *  returns and `crawler=true` bakes when the caller asks for the crawl. */
export declare function crawlDocument(program: Program, opts?: CrawlOptions): Promise<string>;
/** crawlDocument plus the settled `appName` as `title` and `language` — for callers baking a
 *  full page around the extraction (`crawlerDocument`, the run-page `<title>`),
 *  so the crawled page is named by the app, not the filename. "" = no declared
 *  name; the caller falls back to whatever it titled the page before. */
export declare function crawlExtract(program: Program, opts?: CrawlOptions): Promise<{
    html: string;
    title: string;
    language: string;
}>;
