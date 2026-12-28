import { type ReachedBy } from "../location.js";
/** Where the reader was on each entry, kept and restored (the object model's scroll-places.ts);
 *  a runtime without them passes none. */
export type Place = unknown;
export interface Places {
    live(app: unknown): Place;
    hold(app: unknown, p: Place, rootTo: (y: number) => number): void;
    drop(app: unknown): void;
}
/** The program asked its next move to replace the entry, not add one (taken once). */
export type NextVerb = () => "push" | "replace";
export interface AddressSeed {
    /** The page's fragment, decoded, without the '#'. */
    fragment: string;
    /** history.state when the page booted. */
    state: unknown;
    /** The document was entered by Back or Forward (PerformanceNavigationTiming). */
    traversed: boolean;
    /** Where the user was on each entry, from the page's sessionStorage. */
    places?: Record<string, Place>;
}
interface App {
    location: {
        address: string;
        waypoint: string;
        reachedBy: ReachedBy;
        $restore(how: ReachedBy): void;
    };
    history: {
        $feed(back: boolean, forward: boolean): void;
    };
    followLink?: (ref: string) => void;
    $pendingHistoryVerb?: string;
    scrollY: number;
    scrollTo?: (y: number) => void;
    $onDepart?: (() => void) | null;
    $cancelReveal?: () => void;
}
type Post = (m: {
    t: string;
} & Record<string, unknown>) => void;
/** Before the first settle: the step, then the address, from the page (host-client's seed). */
export declare function seedAddress(app: App, seed: AddressSeed): string;
/** After mount: the mirror outward per settle, and Back/Forward inward (`pop`). */
export declare function wireAddress(app: App, initial: string, seed: AddressSeed, post: Post, places$?: Places | null, nextVerb?: NextVerb | null): {
    pop(state: unknown, fragment: string): void;
    userScrolled(): void;
    keep(): void;
};
export {};
