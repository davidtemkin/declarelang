// external-value.ts — a value held outside any program that page code reads like an app's own.
import { Cell, settle } from "./reactive.js";

/** `get()` is tracked, so an `observe` over it runs again when `set()` changes it (and set settles).
 *  render=gpu's page-side stand-in for an app that runs in a worker is made of these. */
export function externalValue<T>(initial: T): { get(): T; set(v: T): void } {
  let value = initial;
  const cell = new Cell();
  return {
    get: () => { cell.track(); return value; },
    set: (v: T) => { if (Object.is(v, value)) return; value = v; cell.changed(); settle(); },
  };
}
