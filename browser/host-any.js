// browser/host-any.js — host-client.js for a page that may be given ANY program (the Viewer, a
// static page, a probe): every built-in class aboard. A production build knows which classes its
// program uses, imports those, and boots through host-client.js without this.
import "../runtime/dist/engine/all-classes.js";
export { bootEngineHost as bootHost, tenantOf } from "./host-client.js";
