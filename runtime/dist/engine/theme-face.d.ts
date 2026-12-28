import type { Handle } from "./store.js";
/** The theme's value for face `name` at `h`, in its text role (a Text's, `hasRole`; else body), or undefined (no theme, or a
 *  name the theme does not answer). Tracked, as any read of the theme is. A run's measured face
 *  (its family, size and weight) is the theme's one `Face` for the role, read whole; its color is
 *  read apart, so a color changing measures nothing. */
export declare function themeFace(h: Handle, name: string, hasRole?: boolean): unknown;
export declare function oneTheme<T>(h: Handle, work: (h: Handle) => T): T;
/** The same, from a theme already in hand (a region's own: `providedTextStyle` at the view that
 *  provides the theme reads that theme, not the one above it). */
export declare function faceOf(theme: unknown, name: string, role: unknown, system?: boolean): unknown;
