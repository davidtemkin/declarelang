// Data for the motion and layout cases (reorder, resize, expand): seeded, identical for every framework.
import { people } from "./people.js";
const WORDS = ("alpha amber basin cedar delta ember fjord glacier harbor island jasper kestrel lagoon meadow nectar orchard " +
  "pebble quarry ridge summit thicket upland valley willow yarrow zephyr signal ledger market report quarter forecast " +
  "region revenue margin volume channel partner pipeline review update target growth steady").split(" ");
let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const words = (n) => { const w = []; for (let i = 0; i < n; i++) w.push(WORDS[rnd(WORDS.length)]); const s = w.join(" "); return s[0].toUpperCase() + s.slice(1) + "."; };
const title = () => { const s = WORDS[rnd(WORDS.length)] + " " + WORDS[rnd(WORDS.length)]; return s[0].toUpperCase() + s.slice(1); };

/** reorder: 500 rows of three texts; `byAmount` is the second order. */
export const reorderRows = () => people(500);
export const byAmount = (rows) => [...rows].sort((a, b) => a.amount - b.amount);

/** resize: a dashboard — nav, 60 cards whose text wraps, a list of 30. */
export function dashboard() {
  seed = 7;
  const nav = []; for (let i = 0; i < 12; i++) nav.push({ id: i + 1, label: title() });
  const cards = []; for (let i = 0; i < 60; i++) cards.push({ id: i + 1, title: title(), body: words(14 + rnd(26)), value: (rnd(100000) / 100).toFixed(2) });
  const items = []; for (let i = 0; i < 30; i++) items.push({ id: i + 1, title: title(), text: words(8 + rnd(14)) });
  return { nav, cards, items };
}

/** expand: 50 rows, each with a long body shown once it opens into the pane. */
export function details() {
  seed = 13;
  const out = []; for (let i = 0; i < 50; i++) out.push({ id: i + 1, title: `Item ${i + 1} · ${title()}`, sub: words(8), body: words(120) });
  return out;
}

// The shared geometry, so both sides draw the same picture.
export const ROW_H = 32, ITEM_H = 56, DURATION = 400;
