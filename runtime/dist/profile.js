// profile — the profiler (profile-core.ts) over the object model: its rules are constraints, its
// slots attributes, its waits a node's afterDelay calls.
import { waitsOf as nodeWaits } from "./node.js";
import { ownerOf as attrOwner, slotOfCell as attrSlot } from "./attributes.js";
import { constraintOfRule, kernel } from "./reactive.js";
import { refCellsOfTree } from "./wake-trace-core.js";
import { startProfileWith } from "./profile-core.js";
export { motionInFlight, stopProfile, profiling, profileReport, measureDrawings, profileText, framesSeenText, clearProfile } from "./profile-core.js";
const named = (c) => (c === null ? null : { label: c.label, source: c.source, sourcePos: c.sourcePos });
const OM_NAMING = {
    slotOfCell: (cell) => attrSlot(cell),
    ownerOf: (obj, attr) => named(attrOwner(obj, attr)),
    ownerOfCell: (cell) => named(constraintOfRule(kernel().owner(cell))),
    refCells: refCellsOfTree,
};
const OM_PROFILE = {
    ownerOf: (node, attr) => attrOwner(node, attr),
    slotOfCell: (cell) => attrSlot(cell),
    waitsOf: (n) => nodeWaits(n),
    naming: OM_NAMING,
};
/** Begin recording (profile-core.ts startProfileWith), over the object model. */
export function startProfile(opts = {}) { startProfileWith(OM_PROFILE, opts); }
// Profiling from the first settle — boot itself — when the page asked before the
// runtime loaded (declare-profile sets it): construction is most of a slow start.
if (globalThis.__declareProfileAtBoot === true)
    startProfile();
//# sourceMappingURL=profile.js.map