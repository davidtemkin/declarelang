// classes/markdown — Markdown: RichText read from `text` in Markdown (md.ts), the only reader it
// carries.
import { defineClass } from "../engine/describe.js";
import { read } from "../engine/values.js";
import { parse } from "../md.js";
import { RichText, provideRichReader } from "./rich-text.js";
export const Markdown = defineClass("Markdown", RichText, {
    attrs: { text: { def: "", kind: "value" } },
});
provideRichReader("Markdown", (h, opts) => parse(String(read(h, "text") ?? ""), opts));
//# sourceMappingURL=markdown.js.map