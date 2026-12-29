// engine/classes — which module defines each built-in class the engine carries. A class is in a
// build when its module is imported (its defineClass registers it): a production build imports the
// modules of the classes its program names (declarec), development imports every one
// (all-classes.ts). Node, View and App are every program's, imported by boot.ts.
export const CLASS_MODULES = {
    Text: "classes/text.js",
    Dataset: "classes/dataset.js", DataSource: "classes/dataset.js",
    DeviceStorage: "classes/local-storage.js", LocalStorage: "classes/local-storage.js",
    Layout: "classes/layout.js",
    Animator: "classes/animator.js", AnimatorGroup: "classes/animator.js", Spring: "classes/spring.js", Momentum: "classes/momentum.js", Keep: "classes/keep.js",
    KeyListener: "classes/sources.js",
    Time: "classes/time.js",
    Location: "classes/location.js", History: "classes/location.js",
    RuntimeMetrics: "classes/runtime-metrics.js",
    State: "classes/state.js",
    Style: "classes/style.js",
    NativeText: "classes/native-text.js",
    Font: "classes/font.js", FontFace: "classes/font.js",
    Image: "classes/image.js",
    Island: "classes/island.js", DOMIsland: "classes/island.js", AppIsland: "classes/island.js",
    Media: "classes/media.js", Video: "classes/media.js", Audio: "classes/media.js",
    SimpleLayout: "classes/simple-layout.js",
    Stream: "classes/streams.js", EventStream: "classes/streams.js", Socket: "classes/streams.js",
    RichText: "classes/rich-text.js", Markdown: "classes/markdown.js", HTMLText: "classes/html-text.js",
};
//# sourceMappingURL=classes.js.map