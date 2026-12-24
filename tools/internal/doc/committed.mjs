// committed.mjs — the documentation as the tree holds it, read back whole. A class, a form or a
// type is stored once, as the page the docs app fetches (apps/docs/pages/, listed by
// docs-index.json); the model for tools (docs/declare-model.json) has the reference by name. What
// needs them together asks here: the audit, the inspection pass, and an assemble run where no
// extract has left its working file (a fresh clone).
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** `{ …the model, tree, classGroups, forms, types }`: `tree` every class's page. */
export function committedDocs(ROOT) {
  const json = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
  const page = (p) => json("apps/docs/" + p);
  const model = json("docs/declare-model.json"), index = page("docs-index.json");
  // (the registries' own orders, which the rail regroups)
  const slugs = model.spine.concepts.forms.map((f) => f.slug), at = new Map(Object.keys(model.reference).map((id, i) => [id, i]));
  return {
    ...model,
    tree: index.classGroups.flatMap((g) => g.classes.map((c) => page(c.page))).sort((a, b) => at.get(a.id) - at.get(b.id)),
    classGroups: index.classGroups.map((g) => ({ ...g, classes: g.classes.map(({ page: _, ...c }) => c) })),
    forms: { ...index.forms, pages: Object.fromEntries(slugs.map((s) => [s, page(`pages/language/${s}.json`)])), order: slugs },
  };
}
