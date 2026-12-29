// device-store — where LocalStorage keeps things: names and texts, read at once. In a browser, its
// localStorage; a host with a place of its own gives it here (the Mac app). Nowhere else — a build, a
// crawl, a headless run — is there one, and a program there keeps and finds nothing.
let given = null;
export function provideDeviceStore(s) { const was = given; given = s; return was; }
const inBrowser = {
    // (each asks for `localStorage` itself: a browser told to block it throws at the name)
    get: (n) => localStorage.getItem(n),
    set: (n, t) => localStorage.setItem(n, t),
    remove: (n) => localStorage.removeItem(n),
    watch: (heard) => window.addEventListener("storage", (e) => { let mine = true; try {
        mine = e.storageArea === localStorage;
    }
    catch {
        mine = false;
    } if (mine)
        heard(e.key, e.newValue); }),
};
export function currentDeviceStore() {
    return given ?? (typeof document !== "undefined" && typeof window !== "undefined" ? inBrowser : null);
}
//# sourceMappingURL=device-store.js.map