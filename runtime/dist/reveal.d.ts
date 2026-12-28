/** What the walk reads of a view (either runtime's object answers it). */
interface RevealView {
    readonly children: readonly unknown[];
    readonly parent: unknown;
    readonly visible: boolean;
    readonly anchor: string;
    readonly $surface: unknown;
    scrollIntoView(align?: "start" | "nearest", smooth?: boolean, inset?: number): void;
    anchorSlugs?: () => string[];
    revealAnchor?: (slug: string, inset?: number) => boolean;
    $anchorSlugs?: () => string[];
    $revealAnchor?: (slug: string, inset?: number) => boolean;
    measurePending?: boolean;
}
/** What it reads of the App. */
interface RevealApp extends RevealView {
    readonly location: {
        readonly address: string;
    } | null;
    readonly revealInset: number;
}
/** Resolve the held `@name` against the settled tree (the pump calls it each frame while one is
 *  held; a host or a test may call it too). Returns the name revealed this call, else null. */
export declare function resolveReveal(app: RevealApp): string | null;
/** Enroll the pump at the settle's close when the location carries an `@name` (from `location`'s
 *  write, a re-arm, and once at mount for a cold arrival). Arms; never resolves. */
export declare function scheduleReveal(app: RevealApp): void;
/** Re-follow the current reference (`#why@story` while there): the reveal runs again. */
export declare function rearmReveal(app: RevealApp): void;
/** The person scrolled or touched: a held intent is theirs to drop. */
export declare function cancelReveal(app: RevealApp): void;
/** The default landing: the target scrolled to the top, clear of `revealInset` (the App itself
 *  starts at its top). */
export declare function revealTarget(app: RevealApp, target: RevealView): void;
export {};
