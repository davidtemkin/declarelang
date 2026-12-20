/** Set the base that relative paths resolve against; returns the previous
 *  one, so a scoped caller can restore it — the provideTransport contract. */
export declare function provideAssetBase(base: string | null): string | null;
/** State ONE app's folder. Its host calls it as the app is built — a program
 *  never states its own folder, as it never states its own transport. `null`:
 *  the app has none of its own and takes the page's — still stated, so the app
 *  is known and is never taken for one whose build is under way (below). */
export declare function setAppBase(root: object, base: string | null): void;
/** (the name this had while only pictures, clips and faces resolved through it) */
export declare const setAppAssetBase: typeof setAppBase;
export declare function provideBuildingBase(base: string | null): string | null;
/** The folder in force for `root` — its own if it has one, else the page's. The
 *  folder of the build under way answers only for a root no host has stated: a
 *  known app's path resolved while another app is being built (a host's rule run
 *  by the settle of its tenant's build) is still that app's own. */
export declare function assetBaseFor(root?: object | null): string | null;
/** What a library path starts with: the rest is a path within the class library. */
export declare const LIBRARY_PATH = "declare-library:";
export declare function provideLibraryBase(base: string | null): string | null;
export declare function libraryBaseNow(): string | null;
/** A path as an address, against a stated folder — the rule above, before the
 *  URL map. Callers that hold a folder and no app (a rich text's links while it
 *  renders) use this; everything else asks `resolvePath`. */
export declare function rebaseAsset(source: string, base: string | null): string;
/** `ResourcePath(path, relativeToFile)` — what a program calls to name a file
 *  beside the source file the call is written in. A path is a string, and a
 *  plain one means the app's folder; nothing about how a string starts says
 *  otherwise. With `relativeToFile` true the path is relative to the folder of
 *  the source file the call is in, and the answer is the ordinary path that
 *  names the same file from the app's folder (or a library path). Only the
 *  compiler knows which file a call is in, so it hands the folder over as a
 *  third argument the program never writes (compiler/src/paths.ts). A full
 *  address, a root-relative or protocol-relative one, a `data:` URL and "" are
 *  returned as written.
 *
 *  A call the compiler did not complete has no file to be relative to: one
 *  reached by another name (`const f = ResourcePath`), or one made from a
 *  script file (`script [ "x.js" ]`: another project's code, which the compiler
 *  does not read for this). That is an error naming the fix, not a guess. */
export declare function ResourcePath(path: string, relativeToFile?: boolean, folder?: string): string;
/** THE ONE FUNCTION: a path the app `root` belongs to wrote, as the address
 *  this host loads it from. */
export declare function resolvePath(path: string, root?: object | null): string;
/** (the name this had while only pictures, clips and faces resolved through it) */
export declare const resolveAsset: typeof resolvePath;
/** The same, against a folder in hand. */
export declare function resolveAgainst(path: string, base: string | null): string;
/** A path as the app in `toBase`'s folder must write it, given as the app in
 *  `fromBase`'s folder writes it (`AppIsland.islandPath`): the relative path
 *  from the one folder to the file, or the file's full address when no folder
 *  holds both (another site; on the Mac, a program inside the application
 *  showing a file in the user's folder). */
export declare function pathBetween(path: string, fromBase: string | null, toBase: string | null): string;
/** Install the map (returns the previous one, the provideTransport contract). */
export declare function provideUrlMap(fn: ((url: string) => string) | null): ((url: string) => string) | null;
/** A resolved URL, mapped. */
export declare function mapUrl(url: string): string;
