// profile — recording where a program's time goes (profile-core.ts), over the engine's views.
export { motionInFlight, profiling, profileReport, measureDrawings, profileText, framesSeenText, clearProfile } from "./profile-core.js";
export type { ProfileRule, ProfileForNothing, ProfileSpent, ProfileTurn, ProfileBuild, ProfileHandler, ProfileDrawing, ProfileFrames, ProfileReport, ProfileRequest } from "./profile-core.js";
export { startEngineProfile as startProfile, stopEngineProfile as stopProfile } from "./engine/bridge.js";
