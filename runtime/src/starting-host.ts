// starting-host — what a program starts from, set by the boot (or a test) for the build it is about to
// run: its host's size (its first evaluation reads the window's, not 0) and the values its host
// provides (a DataSource url or an onInit read them before any link could deliver them). One seam for
// either runtime (view.ts's App on the object model; engine/instantiate.ts).

let startingHost: { width: number; height: number } | null = null;
export function withStartingHost<T>(size: { width: number; height: number } | null, build: () => T): T {
  const was = startingHost;
  startingHost = size;
  try { return build(); } finally { startingHost = was; }
}
/** The size set for the build under way, or null. */
export function currentStartingHost(): { width: number; height: number } | null { return startingHost; }

let seedProvides: Record<string, unknown> | null = null;
/** Run `fn` (a build) with `values` as the host values its root App starts with. */
export function withHostProvides<T>(values: Readonly<Record<string, unknown>> | undefined, fn: () => T): T {
  if (values === undefined) return fn();
  const prev = seedProvides;
  seedProvides = { ...values };
  try { return fn(); } finally { seedProvides = prev; }
}
/** The host values set for the build under way, or null. */
export function currentHostProvides(): Record<string, unknown> | null { return seedProvides; }
