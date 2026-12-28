// The path of the first shown view of a class, found through the program's own
// introspection, so one script can drive every brand's own arrangement.
export async function findKind(page, kind) {
  return page.evaluate((kind) => {
    const walk = (n) => {
      if (n.kind === kind && n.shown) return n.path;
      for (const c of n.children ?? []) { const p = walk(c); if (p) return p; }
      return null;
    };
    return walk(window.__declare.inspect("app"));
  }, kind);
}
