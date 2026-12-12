import { startProfileWith } from "./profile-core.js";
export { motionInFlight, stopProfile, profiling, profileReport, measureDrawings, profileText, framesSeenText, clearProfile } from "./profile-core.js";
export type { ProfileRule, ProfileForNothing, ProfileSpent, ProfileTurn, ProfileBuild, ProfileHandler, ProfileDrawing, ProfileFrames, ProfileReport, ProfileRequest } from "./profile-core.js";
/** Begin recording (profile-core.ts startProfileWith), over the object model. */
export declare function startProfile(opts?: Parameters<typeof startProfileWith>[1]): void;
