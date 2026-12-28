# Cadence, ten brands: run 1 (Declare, local style tree)

Full report: https://claude.ai/artifact/P7QRzL4sAntbFL3NzS1kt1. Agent's account: account.md. Contact sheet: ten-brands.png.

- Opus 5.5, standard level, 84 min, $44.59, 750 model messages (407 main, 343 in four helper agents), 7,717 lines of Declare: 1,436 for the app itself, 6,281 for the ten brands (counted in the saved run, eval-cadence-brands-1.tgz, blanks and comments included).
- Ten brands (Fahrplan, GX-1, ¡Cadence!, ケイデンス, Zine, Fell Club, Maison, Stickers, Marine Drive, Heart), seven in English, live switching by URL.
- The theme class is 45–58% of each brand; 457 color literals in theme classes, 42 outside; 0 duplicated roles. Arrangement needed a stage class per brand.
- Hidden drive on the English brands: 45 of 63, but unreliable: its add pattern can't match "+ …" labels and it finds controls by English words. Every add and delete re-run by hand worked. Real misses: Sticker's today screen shows no heart rate, and Sticker shows effort only as stars.
- Confirmed engine bug, also in main: a view leaving through `exists` re-runs its rules once against the new theme (throws in this tree, paints nothing in main). Cause (declare-data): `exists` is a State, which removes its subtree when the settle closes, after the woken rules ran. A fix changes when onApply/onRemove fire; DT to rule.
- Gaps: `@theme` unchecked across theme subclasses; no way to choose one child's class by a value; no localization teaching (Dataset of strings).
