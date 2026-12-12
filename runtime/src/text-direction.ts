// text-direction — which way a run of text reads, and where `start` and `end` put it on the page:
// the same answer for every runtime (main's text.ts, the engine's classes/text.ts).

/** A Text's alignment on the page: `start` and `end` by the run's direction,
 *  `left`, `center` and `right` as written. */
export function physicalAlign(a: string, dir: "ltr" | "rtl"): "left" | "center" | "right" {
  if (a === "start") return dir === "rtl" ? "right" : "left";
  if (a === "end") return dir === "rtl" ? "left" : "right";
  return a === "center" || a === "right" ? a : "left";
}

/** The base direction a Text's run is laid out in: its own `direction`, else
 *  the nearest ancestor's; "auto" reads the first strong letter of the text. */
export function runDirection(t: { text?: unknown; direction?: string; parent?: unknown }): "ltr" | "rtl" {
  let d = "inherit";
  for (let v: { direction?: string; parent?: unknown } | null = t; v != null && d === "inherit"; v = (v.parent as typeof v) ?? null) d = v.direction ?? "inherit";
  if (d === "rtl") return "rtl";
  if (d !== "auto") return "ltr";
  const first = /[\p{L}]/u.exec(String(t.text ?? ""));
  return first !== null && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(first[0]) ? "rtl" : "ltr";
}
