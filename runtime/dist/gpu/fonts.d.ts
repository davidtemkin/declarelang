type Category = "sans" | "serif" | "mono";
/** The bundled families: files in runtime/engine/fonts/ (a build's copy of it), registered at boot. */
export declare const BUNDLED: Record<Category, string[]>;
export declare function setRegistered(cat: Category, family: string): void;
export declare function setDeclared(name: string, family: string): void;
export declare function onDeclared(f: () => void): void;
/** A CSS family list as written → the list the engine shapes with. */
export declare function resolveFamilies(list: string): string;
export {};
