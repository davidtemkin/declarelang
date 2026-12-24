# docs — the Declare documentation root

Everything here is **category B**: knowledge documentation, authoritative, the same
prose for humans and LLMs — only the packaging differs. (The internal design record —
category A — lives in [`system-design/`](system-design/), and is *not* part of the
teaching corpus.) The governing spec is
[`system-design/documentation.md`](system-design/documentation.md).

## The layout

| where | what | start at |
|---|---|---|
| [`declare.md`](declare.md) | **The core doc** — the whole language stated once: spec, rationale, and the working brief. | top |
| [`guide/`](guide/) | **The guide** — the teaching path, in chapter order (the numeric prefix is ordering, not identity). | [`01-what-declare-is.md`](guide/01-what-declare-is.md) |
| [`operational/`](operational/) | **Operating the toolchain** — server, builds, verify, format, flags, the Mac host. | [`getting-started.md`](operational/getting-started.md) |
| the reference | **Generated from the `@api` surface** — browsable in the docs app (`apps/docs/`); the data rides [`declare-model.json`](declare-model.json). | the docs app |
| [`declare-model.json`](declare-model.json) | **The comprehensive machine model** — the SPINE (schemas, enum tokens, flags, requests, diagnostic codes, library, commands) + reference + types + the guide's list, assembled from the live registries (`tools/internal/doc/assemble.mjs`); its `meta.pipeline` describes its own derivation. Generated; do not edit. | — |

Reading order for a newcomer (human or model): `operational/getting-started.md` →
`guide/` in order → `declare.md` when you want the whole language at once → the
reference to look things up.

## Linking — `declare-docs:` symbolic IDs

Docs link to each other by **symbolic ID**, never by file path or heading text:
`[Program structure](declare-docs:guide:structure)`. IDs are *generated* from the corpus — a guide
chapter's ID is its filename minus the ordering prefix (`04-structure.md` → `guide:structure`),
an operational page's is its filename (`operational:verify`), a reference symbol's is
the symbol itself (`View.width`) — so files renumber and move freely under stable IDs.

- **The registry and the gate:** `node tools/internal/doc/links.mjs` builds the ID registry and
  reports every link; `--check` (run by `npm run test:derived`) fails on any dangling link, so a
  wrong target cannot ship.
- **Resolvers:** each packaging resolves the same IDs its own way — the docs app
  navigates in-app (guide and reference IDs switch the pane; the rest leave through
  `openURL`); on disk and for LLMs, a guide or operational
  ID is its file's name, as above, and any other is a name to ask `npx declare-help` about.

## For LLMs

The corpus is designed to be consumed directly: plain markdown, one concept per
place, and every ` ```declare ` fence is a **complete program verified against the
compiler on every test run** (` ```declare-fragment ` marks illustrative excerpts).
Walk it either way:

- **File-system:** this directory, in the reading order above — entered through
  the skill at [`skill/SKILL.md`](../skill/SKILL.md) (the resident kernel + the
  routing table into these chapters).
- **Walkable JSON:** [`declare-model.json`](declare-model.json) — the one
  comprehensive structure: exact facts (names, tokens, flags, commands) in its
  `spine`, plus the reference by name, the types, and the guide's list as data. For a
  quick fact, grep the spine before reading prose.
