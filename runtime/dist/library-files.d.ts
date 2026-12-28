/** Set by the auto-include phase, from the manifest's `$include`: class name → library file. */
export declare function noteLibraryFiles(files: Readonly<Record<string, string>> | undefined): void;
/** The library file that declares `name`, when it is one a program must include. */
export declare function libraryFileOf(name: string): string | undefined;
export declare const notIncluded: (name: string, file: string) => string;
