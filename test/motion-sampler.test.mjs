// The motion sampler (apps/motion) and the recipes in the Animated arrangements chapter
// (docs/guide/23-animated-arrangements.md) stay in step: every card a recipe cites is a
// card in the sampler, and every card in the sampler is cited by a recipe. A new
// card needs a recipe; a renamed card needs its recipe to follow.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const recipes = readFileSync(resolve(ROOT, "docs/guide/23-animated-arrangements.md"), "utf8");
const cited = new Set([...recipes.matchAll(/\*Sampler: ([^*]+?)\.\*/g)].flatMap((m) => m[1].split(/;\s*/)).map((s) => s.trim()));
const cards = new Map();
for (const f of readdirSync(resolve(ROOT, "apps/motion/pages"))) {
  const src = readFileSync(resolve(ROOT, "apps/motion/pages", f), "utf8");
  for (const m of src.matchAll(/class (\w+) extends Specimen \[ title = "([^"]+)"/g)) cards.set(m[2], `${f} ${m[1]}`);
}

await test("every card the recipes cite is a card in the motion sampler", () => {
  assert.ok(cited.size > 20, "the recipes cite their cards as *Sampler: <title>.*");
  assert.deepEqual([...cited].filter((t) => !cards.has(t)), [], "cited, but no card has that title");
});

await test("every card in the motion sampler is cited by a recipe", () => {
  assert.ok(cards.size > 20, "the sampler's cards are `class X extends Specimen [ title = \"…\"`");
  assert.deepEqual([...cards.keys()].filter((t) => !cited.has(t)).map((t) => `${t} (${cards.get(t)})`), [], "a card with no recipe");
});

summarize("motion-sampler");
