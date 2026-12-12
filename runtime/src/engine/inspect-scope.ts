// engine/inspect-scope — `Inspect` in an engine program's body scope (main's services.ts puts the
// Inspector's object-browser service there for every program). Loaded by the engine's entries only:
// an object-model page must not hear the engine's modules. A build without the Inspector carries an
// inert EngineInspect (the inspector-service capability).

import { addBodyServices } from "../expr.js";
import { EngineInspect } from "./inspect-service.js";

// (read through when a body uses it: the engine's modules import one another in a cycle, and this
// one may run before EngineInspect is defined)
addBodyServices({ Inspect: new Proxy({}, { get: (_t, k) => (EngineInspect as unknown as Record<PropertyKey, unknown>)[k] }) });
