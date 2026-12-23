// engine/holds — ONE OWNER of whether a rule runs. A rule another writer stands in for — a layout
// that takes the size or place it computes (place-pass.ts takeSlot), a drag holding a parent's size
// from its children (extent.ts holdHome), an Animator moving the attribute (classes/animator.ts), a
// State setting it (classes/state.ts) — is HELD, and it runs again only when the LAST holder lets
// go. The kernel's own suspend is a switch, not a count: two writers suspending the same rule each
// on their own let the first to finish resume it under the other (a drag inside a layout).

import { kernel } from "../reactive.js";

const HOLDS = new Map<number, number>();
/** …of them, the holds of what only MOVES the value for a while (an Animator): the rule waits, and still
 *  says what kind of value the attribute has (setter.ts). */
const MOVING = new Map<number, number>();

/** Hold rule `id`: it stops running (the kernel's suspend) with the first holder. */
export function holdRule(id: number, moving = false): void {
  if (moving) MOVING.set(id, (MOVING.get(id) ?? 0) + 1);
  const n = HOLDS.get(id) ?? 0;
  HOLDS.set(id, n + 1);
  if (n === 0) kernel().suspend(id);
}

/** Let rule `id` go: with the last holder gone it runs again, against current values (true: it
 *  did). `run`: run it once more besides — what it computes may have moved while it was held. */
export function releaseRule(id: number, run = false, moving = false): boolean {
  if (moving) { const m = (MOVING.get(id) ?? 0) - 1; if (m > 0) MOVING.set(id, m); else MOVING.delete(id); }
  const n = HOLDS.get(id) ?? 0;
  if (n <= 0) return false;
  if (n > 1) { HOLDS.set(id, n - 1); return false; }
  HOLDS.delete(id);
  kernel().resume(id);
  if (run) kernel().run(id);
  return true;
}

/** Is rule `id` held by anyone? */
export const ruleHeld = (id: number): boolean => (HOLDS.get(id) ?? 0) > 0;

/** …and by something that sets the attribute in its stead? */
export const ruleDisplaced = (id: number): boolean => (HOLDS.get(id) ?? 0) > (MOVING.get(id) ?? 0);

/** Rule `id` is gone (retired, disposed): its holds with it — the kernel gives the id to another. */
export function forgetHolds(id: number): void { HOLDS.delete(id); MOVING.delete(id); }
