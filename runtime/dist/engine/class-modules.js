// engine/class-modules — the object model's class modules (runtime/dist/spring.js, state.js) as a
// headless suite sees them (test/engine-resolve.mjs): what each exports,
// with its class as the engine's class value, so `x instanceof Spring` asks the engine's chain.
import { classValue } from "./objects.js";
export const Spring = classValue("Spring"), State = classValue("State");
//# sourceMappingURL=class-modules.js.map