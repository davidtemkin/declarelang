// library-files — the library classes a program has by including their file, and what is said of
// one it names without that. Its own module so the schema half of a program (program-schema.ts,
// aboard the boot) can say it without the include phase, and the parser with it, coming along.

let byInclude: Readonly<Record<string, string>> = {};

/** Set by the auto-include phase, from the manifest's `$include`: class name → library file. */
export function noteLibraryFiles(files: Readonly<Record<string, string>> | undefined): void { byInclude = files ?? {}; }

/** The library file that declares `name`, when it is one a program must include. */
export function libraryFileOf(name: string): string | undefined { return Object.hasOwn(byInclude, name) ? byInclude[name] : undefined; }

export const notIncluded = (name: string, file: string): string => `'${name}' is in the library, in a file this program doesn't include — add: include [ "${file}" ]`;
