// boot-check — what a booted program can be asked before anyone looks at it:
// rung 4 of declare-verify. One implementation, reached through the page
// bridge (`__declare.bootCheck`), so a boot in a browser and a boot headless
// (tools/internal/verify-boot.mjs) say the same things in the same words.
//
// The runtime decides every box, so a boot has the real layout. In a browser it
// also has the real text; headless, text is measured by a stand-in, and the
// checks that rest on text are left out (`realText`).

//
// The checks are boot-check-core.ts's, over what they read of a runtime: here, the object
// model's (the engine gives its own: engine/bridge.ts).

import { constructedClasses, type Node } from "./node.js";
import { View } from "./view.js";
import { isSet, ownerOf, percentOwned, setBound } from "./attributes.js";
import { DataSource } from "./data.js";
import { inColumns } from "./columns.js";
import { judgeEmptyContainers } from "./size-report.js";
import { bootCheckWith, type CheckRuntime, type BootCheckOptions, type BootCheckRecord } from "./boot-check-core.js";
export type { BootCheckOptions, BootCheckRecord } from "./boot-check-core.js";

const OM_CHECK: CheckRuntime = {
  isView: (v): v is View => v instanceof View,
  isA: (v, name) => {
    for (let c = (v as { constructor: Function }).constructor; c && c !== View; c = Object.getPrototypeOf(c)) if (c.name === name) return true;
    return false;
  },
  isSet: (v, attr) => isSet(v, attr),
  percentOwned: (v, attr) => percentOwned(v, attr),
  ownerOf: (v, attr) => ownerOf(v, attr) as never,
  setBound: (v, attr, value) => setBound(v, attr, value),
  inColumns: (v) => inColumns(v),
  judgeEmpty: (app, fresh) => judgeEmptyContainers(app, fresh),
  constructedClassNames: function* () { for (const k of constructedClasses()) for (let c = k; c && c !== Object; c = Object.getPrototypeOf(c)) yield c.name; },
  isDataSource: (n) => n instanceof DataSource,
  pinsToFrame: (v) => v.$pinsToFrame(),
  endAnchored: (v, axis) => v.$endAnchor.has(axis),
};

export function bootCheck(app: Node, opts: BootCheckOptions = {}): BootCheckRecord { return bootCheckWith(OM_CHECK, app, opts); }
