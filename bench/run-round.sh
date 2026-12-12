#!/bin/sh
# One round of every benchmark: the frameworks, the Declare baseline (main's toolchain) and the prototype (this copy's).
cd "$(dirname "$0")/.."
H=bench/harness
node $H/jfb.mjs --fw vanilla,solid,svelte,vue,react,declare-base,declare --runs 5
node $H/frames.mjs live --fw solid,svelte,react,declare-base,declare,declare-rec-base,declare-rec --runs 3
node $H/frames.mjs chat --fw solid,react,declare-base,declare --runs 3
node $H/typing.mjs filter --fw solid,svelte,react,declare-base,declare --runs 3
node $H/ops.mjs tree --fw solid,svelte,react,declare-base,declare --runs 5
node $H/ops.mjs sheet --fw solid,svelte,react,declare-base,declare --runs 5
node $H/form.mjs --fw solid,svelte,react,declare-base,declare --runs 3
node $H/virtual.mjs --fw solid,react,declare-base,declare --runs 3
