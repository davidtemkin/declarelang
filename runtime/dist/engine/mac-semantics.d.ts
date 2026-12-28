/** What the host is handed: the tree as JSON, and what a program announces. */
export interface SemanticsHost {
    semantics(json: string): void;
    announce(text: string, assertive: boolean): void;
}
type Tenant = {
    app: unknown;
    surface: number;
};
/** Something asked: the tree goes to `host` from now on. `programs`: the window's, and those in its
 *  islands with the surfaces they are shown in. */
export declare function startSemantics(host: SemanticsHost, programs: () => {
    app: unknown;
    tenants: readonly Tenant[];
} | null): void;
/** A request of the platform's: what was asked is done as the keyboard does it, and settled. True: done. */
export declare function semanticRequest(id: number, action: string, arg?: string): boolean;
export {};
