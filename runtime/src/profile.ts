// profile — the profiler (profile-core.ts) over the object model: its rules are constraints, its
// slots attributes, its waits a node's afterDelay calls.
import { waitsOf as nodeWaits, type Node } from "./node.js";
import { ownerOf as attrOwner, slotOfCell as attrSlot } from "./attributes.js";
import { constraintOfRule, kernel, type Constraint } from "./reactive.js";
import { refCellsOfTree, type TraceNaming } from "./wake-trace-core.js";
import { startProfileWith, type ProfileRuntime } from "./profile-core.js";
export { motionInFlight, stopProfile, profiling, profileReport, measureDrawings, profileText, framesSeenText, clearProfile } from "./profile-core.js";
export type { ProfileRule, ProfileForNothing, ProfileSpent, ProfileTurn, ProfileBuild, ProfileHandler, ProfileDrawing, ProfileFrames, ProfileReport, ProfileRequest } from "./profile-core.js";

const named = (c: Constraint | null) => (c === null ? null : { label: c.label, source: c.source, sourcePos: c.sourcePos });
const OM_NAMING: TraceNaming = {
  slotOfCell: (cell) => attrSlot(cell) as never,
  ownerOf: (obj, attr) => named(attrOwner(obj as never, attr)),
  ownerOfCell: (cell) => named(constraintOfRule(kernel().owner(cell))),
  refCells: refCellsOfTree,
};
const OM_PROFILE: ProfileRuntime = {
  ownerOf: (node, attr) => attrOwner(node as never, attr) as never,
  slotOfCell: (cell) => attrSlot(cell) as never,
  waitsOf: (n: Node) => nodeWaits(n),
  naming: OM_NAMING,
};

/** Begin recording (profile-core.ts startProfileWith), over the object model. */
export function startProfile(opts: Parameters<typeof startProfileWith>[1] = {}): void { startProfileWith(OM_PROFILE, opts); }

// Profiling from the first settle — boot itself — when the page asked before the
// runtime loaded (declare-profile sets it): construction is most of a slow start.
if ((globalThis as { __declareProfileAtBoot?: boolean }).__declareProfileAtBoot === true) startProfile();
