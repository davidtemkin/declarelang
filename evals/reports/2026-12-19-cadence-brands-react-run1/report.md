# Cadence, ten brands: run 1 in React (comparison)

Full report: https://claude.ai/artifact/2wEBW1Lyca6pwZKVC1wwtr. Contact sheet: react-ten.png. Declare run: ../2026-12-19-cadence-brands-run1-local/.

- Opus 5.5, standard level, React + TypeScript + Vite. Stopped at the 90-minute limit during final cleanup (README unwritten); cost not recorded.
- 34,843 lines (13,530 TS/TSX, 21,313 CSS), 4.5x the Declare app's 7,717. A brand is a typed object plus a whole Shell component and a 1,600–2,600-line stylesheet.
- Hidden drive: 34 of 63 on the seven most-English brands. Add and delete misses are the drive's: it pressed a "LOG" tab or "Add a note" instead of Save, and delete sits inside the edit form. Checked by hand in FIELD-7 and Ward.
- Sawari is in Hinglish, so arguably only six brands are English.
- React's cleaner seams: a brand's shell rendered by value; words as a typed Copy object; a loading and failure state.
