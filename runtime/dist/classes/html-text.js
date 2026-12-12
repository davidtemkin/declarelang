// classes/html-text — HTMLText: RichText read from `html` (html.ts), the only reader it carries;
// `unsupported` says what becomes of what it cannot show.
import { defineClass } from "../engine/describe.js";
import { read } from "../engine/values.js";
import { parseHtml } from "../html.js";
import { RichText, provideRichReader, provideRichPolicy } from "./rich-text.js";
export const HTMLText = defineClass("HTMLText", RichText, {
    attrs: { html: { def: "", kind: "value" }, unsupported: { def: "strip", kind: "value" } },
});
provideRichPolicy("HTMLText", (h) => String(read(h, "unsupported") ?? "strip"));
provideRichReader("HTMLText", (h, opts, policy) => parseHtml(String(read(h, "html") ?? ""), policy(h), opts));
//# sourceMappingURL=html-text.js.map