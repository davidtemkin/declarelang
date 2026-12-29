// registry — the built-in classes by name, for the compiler and the tools: names only, no class's
// code (the engine defines the classes: engine/all-classes.ts). The registry test pins these
// against the engine's own table (engine/describe.ts builtInNames), so the two cannot drift.
/** Every built-in class a program names: one it constructs by name, or a layout base it extends. */
export const REGISTRY_NAMES = [
    "App", "View", "Text", "Image", "Video", "Audio", "DOMIsland", "AppIsland", "Markdown", "HTMLText",
    "Node", "NativeText", "Time", "RuntimeMetrics", "Font", "FontFace",
    "Layout", "SimpleLayout",
    "Dataset", "DataSource", "LocalStorage", "Animator", "Spring", "AnimatorGroup", "Momentum", "Keep", "Location", "History",
    "KeyListener", "EventStream", "Socket", "State", "Style",
];
/** The bases a program extends and never constructs: these two by name, and the engine's own
 *  (Island, Media, RichText, Stream, DeviceStorage), which a program does not name at all. */
export const ABSTRACT_NAMES = ["Layout"];
//# sourceMappingURL=registry.js.map