import { type Place } from "../scroll-places.js";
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
    location: string;
    waypoint: string;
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
export declare function wireAddress(app: App, initial: string, seed: AddressSeed, post: Post): {
    pop(state: unknown, fragment: string): void;
    userScrolled(): void;
    keep(): void;
};
export {};
