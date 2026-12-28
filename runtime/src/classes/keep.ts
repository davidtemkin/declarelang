// classes/keep — Keep, a member of an AnimatorGroup that holds an attribute at a value, of any type,
// for the group's run, and gives it back when the run ends: a view lifted above every clip
// (`paintsIn`), the view a flight stands in for hidden (`opacity`), a page's chrome made inert. What
// the group's springs and animators move, they move; what a Keep keeps, it only holds. In its own
// module: a program that keeps nothing carries none of it (the `keep` capability).
//
//   AT[h]   where a Keep holds now: its target, attribute, what was there, whether a rule set it

import { defineClass } from "../engine/describe.js";
import { forgetAt, type Handle } from "../engine/store.js";
import { value, write } from "../engine/values.js";
import { ruleComputing } from "../engine/rules.js";
import { Animator, targetOf, provideTurn } from "./animator.js";

interface At { target: Handle; attr: string; had: unknown; ruled: boolean }
const AT: (At | undefined)[] = [];
forgetAt(AT);

/** Its turn in its group's run: the attribute takes its value. A rule that set the attribute the
 *  group holds, and gives back; a value set outright, it keeps to give back itself. */
function turn(h: Handle): void {
  const target = targetOf(h), attr = String(value(h, "attribute") ?? "");
  if (target < 0 || attr === "") return;
  if (AT[h] === undefined) AT[h] = { target, attr, had: value(target, attr), ruled: ruleComputing(target, attr) >= 0 };
  write(target, attr, value(h, "value"));
}
/** The run ended: what was there comes back (a rule's own value, by its group). */
function ended(h: Handle): void {
  const at = AT[h];
  AT[h] = undefined;
  if (at !== undefined && !at.ruled) write(at.target, at.attr, at.had);
}
provideTurn("Keep", { turn, ended });

export const Keep = defineClass("Keep", Animator, {
  attrs: {
    // the value it keeps its attribute at while its group runs; moved during the run, followed
    value: { def: null, kind: "value", put: (h) => { const at = AT[h]; if (at !== undefined) write(at.target, at.attr, value(h, "value")); } },
  },
  // it is not timed and is never "running": it holds from its turn to its group's end
  methods: { start: turn as never, stop: (() => {}) as never },
  rules: [],
  replacesRules: true,
});
