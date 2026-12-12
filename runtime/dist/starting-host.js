// starting-host — what a program starts from, set by the boot (or a test) for the build it is about to
// run: its host's size (its first evaluation reads the window's, not 0) and the values its host
// provides (a DataSource url or an onInit read them before any link could deliver them). One seam for
// either runtime (view.ts's App on the object model; engine/instantiate.ts).
let startingHost = null;
export function withStartingHost(size, build) {
    const was = startingHost;
    startingHost = size;
    try {
        return build();
    }
    finally {
        startingHost = was;
    }
}
/** The size set for the build under way, or null. */
export function currentStartingHost() { return startingHost; }
let seedProvides = null;
/** Run `fn` (a build) with `values` as the host values its root App starts with. */
export function withHostProvides(values, fn) {
    if (values === undefined)
        return fn();
    const prev = seedProvides;
    seedProvides = { ...values };
    try {
        return fn();
    }
    finally {
        seedProvides = prev;
    }
}
/** The host values set for the build under way, or null. */
export function currentHostProvides() { return seedProvides; }
//# sourceMappingURL=starting-host.js.map