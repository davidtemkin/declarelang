// color-attrs — the built-in attributes that hold a color by name: text written to one at run time
// (from data, a hex or a name) is read as its color. Its own module, so a runtime that asks only
// this carries none of the class schemas (schema.ts re-exports it).
export const BUILTIN_COLOR_ATTRS = new Set(["fill", "textColor", "textFill", "tint"]);
//# sourceMappingURL=color-attrs.js.map