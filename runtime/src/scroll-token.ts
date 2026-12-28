// The scroll behaviors written as bare words, `scrollBehavior = ignores`: values with no builder to
// name, so they are in every build. The builders are scroll-value.ts, aboard where a body names `Scroll`.
import type { ScrollValue } from "./scroll-value.js";

export const FOLLOWS: ScrollValue = Object.freeze({ kind: "follows" });
export const IGNORES: ScrollValue = Object.freeze({ kind: "ignores", onTop: true });

/** A literal's value (literal-parse): the bare tokens. */
export function scrollToken(name: string): ScrollValue | null {
  return name === "follows" ? FOLLOWS : name === "ignores" ? IGNORES : null;
}
