export interface DeviceStore {
    get(name: string): string | null;
    /** Throws a QuotaExceededError when there is no room. */
    set(name: string, text: string): void;
    remove(name: string): void;
    /** How long a change may wait to be kept with those after it, in ms (absent: as in a browser). */
    pause?: number;
    /** One store for programs from every site: what a program keeps is named by its whole address (a
     *  browser keeps each site's apart itself). */
    wholeAddress?: boolean;
    /** Tell `heard` of each write another window makes: the item and its text (null: removed); a null
     *  name: every item. */
    watch?(heard: (name: string | null, text: string | null) => void): void;
}
export declare function provideDeviceStore(s: DeviceStore | null): DeviceStore | null;
export declare function currentDeviceStore(): DeviceStore | null;
