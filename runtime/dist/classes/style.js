// classes/style — Style: the look of a run of text that has no view of its own (style.md Part V.1).
// A program's style is a class extending Style that sets the fields it changes; an instance in the
// tree is worn by a `<span class>` in rich text below it (engine/tree-styles.ts) and passed to a
// drawing's `measureText` and `fillText`. A field it does not set is the run's own: unset fields are
// null, and only what is set reaches the run. Its fields are Text's, with Text's types, so a style
// can read the theme where it is (`textColor = @theme.colorAccent`) and follow its modes.
import { defineClass } from "../engine/describe.js";
import { Node } from "./node.js";
const unset = () => ({ def: null, kind: "value" });
export const Style = defineClass("Style", Node, {
    attrs: {
        fontFamily: unset(), fontSize: unset(), fontWeight: unset(), italic: unset(), letterSpacing: unset(), lineHeight: unset(),
        textColor: { ...unset(), color: true }, textFill: { ...unset(), color: true }, textStroke: unset(), textShadow: unset(), textTransform: unset(), smallCaps: unset(),
        numeralStyle: unset(), numeralWidth: unset(), slashedZero: unset(), underline: unset(), strike: unset(),
    },
});
//# sourceMappingURL=style.js.map