// device-store — where LocalStorage keeps things: names and texts, read at once. In a browser, its
// localStorage; a host with a place of its own gives it here (the Mac app). Nowhere else — a build, a
// crawl, a headless run — is there one, and a program there keeps and finds nothing.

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

let given: DeviceStore | null = null;
export function provideDeviceStore(s: DeviceStore | null): DeviceStore | null { const was = given; given = s; return was; }

const inBrowser: DeviceStore = {
  // (each asks for `localStorage` itself: a browser told to block it throws at the name)
  get: (n) => localStorage.getItem(n),
  set: (n, t) => localStorage.setItem(n, t),
  remove: (n) => localStorage.removeItem(n),
  watch: (heard) => window.addEventListener("storage", (e) => { let mine = true; try { mine = e.storageArea === localStorage; } catch { mine = false; } if (mine) heard(e.key, e.newValue); }),
};
export function currentDeviceStore(): DeviceStore | null {
  return given ?? (typeof document !== "undefined" && typeof window !== "undefined" ? inBrowser : null);
}
