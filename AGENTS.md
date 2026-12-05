Before writing, reviewing or changing `.declare` source, load the `declare` skill ([skill/SKILL.md](skill/SKILL.md)).

Everything Declare writes for itself goes in `declare-cache/` at the repository root
(`tools/internal/scratch.mjs`): caches in `cache/`, held to 256 MB, and scratch in `tmp/`.
Your own scratch, such as probes, shots, logs and one-off scripts, goes in
`declare-cache/tmp/agent/` (make it if need be), never `/tmp` or the system temp folder. What sits there unused
for a week is removed the next time a Declare tool runs. A tool that needs a folder takes it from `scratch.mjs`: `runDir()`
for one run, `scratchDir()` for output read afterwards, `generationDir()` for a cache.
`test/scratch.test.mjs` fails on a tool that writes anywhere else.
