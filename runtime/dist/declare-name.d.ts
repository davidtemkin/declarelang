/** The registry's tables, to be read when a name is first asked. */
export declare function nameClassesFrom(f: () => readonly Readonly<Record<string, unknown>>[]): void;
/** The class of `n` as the program names it: stamped, else registered, else its JavaScript name. */
export declare function declareName(n: object): string;
/** Whether `n` is an instance of the class the program calls `name`, or of a class
 *  descending from it — asked by name, so the asker need not import the class
 *  (RuntimeMetrics' walk counts Images and Datasets in a build that may have none). */
export declare function descendsFromNamed(n: object, name: string): boolean;
export declare function noteClassSource(c: object, pos: {
    file?: string;
    line: number;
    col: number;
} | undefined): void;
export declare function classSource(c: object): string | undefined;
