// paints-of — what a view declares that costs to paint (a shadow, a filter or backdrop, opacity, a
// drawing), as the profiler says it beside a layer the browser repainted or a view that changed
// meanwhile. One list for both runtimes' tools (inspect.ts elementView; engine/bridge.ts viewOf).

/** What `v` declares that costs to paint, in the profiler's words. */
export function paintsOf(v: object): string[] {
  const paints: string[] = [];
  const sh = (v as { shadow?: { blur: number } | null }).shadow;
  if (sh != null) paints.push(`a shadow${sh.blur > 0 ? ` (${sh.blur} px blur)` : ""}`);
  const f = (v as { visualFilter?: unknown }).visualFilter;
  if (f != null && !(Array.isArray(f) && f.length === 0)) paints.push("a filter");
  const b = (v as { backdrop?: unknown }).backdrop;
  if (b != null && !(Array.isArray(b) && b.length === 0)) paints.push("a backdrop filter");
  const o = (v as { opacity?: number }).opacity;
  if (typeof o === "number" && o < 1) paints.push(`opacity ${o}`);
  if (typeof (v as { draw?: unknown }).draw === "function") paints.push("a drawing");
  return paints;
}
