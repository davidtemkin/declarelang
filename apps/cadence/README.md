# Cadence, thirteen ways

A training log for someone who runs, rides, lifts and swims — open it in the
morning to see where you are, open it after a session to put it in — sold as
thirteen brands in one app that switches between them while it runs.

The first, **Cadence** itself, is the baseline: the log as a mainstream American product would
ship it, on the library's theme roles and plain cards. It opens by default. Read it first, then
any other brand, to see what that brand changed.

## Running it

Its data is a sample: fourteen months of sessions, a fixed "today" and a session in progress,
in `data/`. What you add, correct or delete is kept while the app runs. From the repository:

```bash
npm start            # the dev server
```

and open `apps/cadence/cadence.declare` there. A brand can be linked directly by its id after
`#`: `…/cadence.declare#gx`.

## How it is put together

| file | what it holds |
|---|---|
| `model.declare` | the records (`Sessions`, a `DataSource` kept current by the app's own writes) and everything true of them: this week, the streak, the week's shape, the year as a series, where a session stands, what a new session most likely is |
| `brand.declare` | `Brand`, the theme class every brand extends: its identity, its voice (every word, number and date), and its drawing hooks (`drawSport`, `drawDay`, `drawYear`, `drawMark`, `drawPanel`, `drawEffort`, `drawStanding`, `drawLive`) |
| `parts.declare` | the shared views: the year surface and its gestures, a session row, the session page, the add form, the brand switcher. Each asks the theme in force to draw its marks |
| `cadence.declare` | the App: where the person is (brand in the URL, screen, what is open, the year's window), the writes to the history, the live session, the sprung figures, the overlays |
| `brands/<id>.declare` | one brand each: its theme class (`<Id>Brand`), its stage (`<Id>Stage`, its own arrangement of the shared parts), the bar a phone has at its foot (`<Id>Chrome`), and its own feature |

Rules a new brand follows:

- It never re-words the English week and streak lines; an English brand inherits them.
- Its add control and Save are named with its own `wAdd` / `wSave`.
- A stage reads a setting or method only its brand has through its own instance
  (`app.rotulo.inkOn(…)`). `@theme` there is typed as the App's `Brand`, which has only what
  every brand has.
- A row that reads takes the layout `ReadingRow`, which runs from the right where the language
  does; a row of geometry, such as the year's controls, takes a plain `SimpleLayout`. The body of
  a stage is a `BrandPages`: its parts side by side on a desk, today's or the year's on a phone.
- Its bar at a phone's foot extends `BrandChrome` and holds two `BrandTab`s and a `LogKey`; its
  height is a setting, `barHeight`. The content scrolls in a pane of its own (`app.pane`), which
  ends where the bar begins, so the bar stays still however the content is pulled.
- The year's seven keys are records (`app.yearKeys`); a brand with keys of its own draws each as a
  class extending `BrandKey`.
- A new brand is an instance on the App and a place in its `brands` list.

## Switching

One key (`BrandKeys`) stands at the top right of every brand's page. It belongs to the app
and not to any brand, so it is in the same place and looks the same on all of them; a header
leaves room for it with a `BrandSlot`. It holds light and dark, at rest on a brand with one look, and the word Brands beside four
squares, which open the list (`b` does too); on a phone, the brands alone, and on the narrowest
the squares alone. The list has light and dark at its head and the app's source at its foot, and only
what is between them scrolls. The list shows the thirteen,
each in its own face and colors. Picking one changes the theme and the stage
and nothing else: the data, the screen and the year's window stay as they were.

## The thirteen brands

| brand | for whom | language | the idea | its own feature | beyond its theme |
|---|---|---|---|---|---|
| **Cadence** `cadence` (the default) | everyone; an American audience | English (US) | the baseline: the log as a mainstream American product ships it, with white cards on a light gray page, the system's type, one indigo accent, soft shadows and a pill for the main action; a dark version that follows the system | miles, mph and per-100-yard swims; US dates | a stage of cards (two columns on a desk, one screen at a time on a phone), a bottom bar on a phone, the week and the year as rounded bars |
| **Cadence Fahrplan** `fahrplan` | Zurich triathletes | English | training kept as a railway keeps time: a yellow departure poster by day, a navy departure board by night; every session a departure, the year a line through the months as stations | **Timetable** — the rest of the week's departures planned from the person's own weekday habits, each marked departed, departing, due or cancelled | a board-beside-the-line stage; a drawn station clock; light and dark |
| **Cadence GX-1** `gx` | Flemish club road racers | English | the log is the bike computer on the stem: rubber case, monochrome LCD, seven-segment figures, pixel icons, and keys that work (MODE turns the page, ◀ ▶ step through sessions or push the year, LOG records, LIGHT throws the amber backlight) | **FORM** — freshness as a head unit works it out: last week's load against the last six weeks' | the stage is the device: case, bezel, status bar with a recording indicator, working keys; seven-segment type drawn; a fixed frame whose screen scrolls inside; light (LCD) and dark (backlight) |
| **¡Cadence!** `rotulo` | a boxing-and-running gym in Mexico City | Spanish (es-MX) | the log painted like the hand-lettered signs on the gym wall: tilted signboards, papel picado, a sunburst, brush script | **Reto del barrio** — the crew's weekly challenge (4 sessions and 4 hours) as a painted sign meter, with what is left in words | signboard panels and painted buttons, the meter, a Spanish voice for every word and figure |
| **ケイデンス (判子帳)** `hanko` | the company sports club of an Osaka firm, in their 40s–50s | Japanese | an attendance stamp card: washi paper, ruled boxes, a vermilion seal with its kanji for every session, vertical headings | **皆勤** — this month as a stamp calendar with the perfect-attendance seal when every week has three sessions, and today's seasonal term (二十四節気) | a stamp-book spread, the month's attendance rule, drawn seals, Japanese dates and durations |
| **CADENCE zine** `zine` | a Bristol punk lifting crew | English | the crew's photocopied fanzine: xerox speckle, ransom-note headings cut letter by letter, taped crooked scraps, marker over typewriter | **Wall of fame** — personal records from the real history, each with the date it was set, stamped NEW when set this week | a collage arrangement, ransom headings built from real views (so they are still read as words), tape and torn paper |
| **Cadence Fell Club** `fell` | Highland hill runners, 35–65 | English | your training as a survey map sheet: grid, contours, woodland, a legend and scale bar; the week a ridge of seven hills, the year an elevation profile | **The Way** — this year's distance laid along the West Highland Way, with the next waypoint and how far to it | a legend margin, map face and long view; north arrow, the Way drawing, a drawn scale bar |
| **Maison Cadence** `maison` | affluent Parisians in their 50s with a private coach | French | a couture house's client book: ivory laid paper, hairlines, Bodoni, roman week numbers, an embossed MC monogram, figures set like catalogue prices | **Récupération** — hours since the last demanding session, when the body is ready again, and a discreet recommendation, on a hairline gauge | an asymmetric editorial page, the client-book entry row, the monogram and gauge, a French voice |
| **Cadence Stickers** `sticker` | kids 8–12 in a Melbourne junior triathlon club, with a parent | English | a sticker book: die-cut stickers with white borders, rounded type, gold stars for the hard days, a two-page spread on a desk | **Sticker rewards** — eight badges earned from the real history, the next one ghosted with what it takes | the spread, sticker-shaped panels and tabs, the badge rules |
| **Cadence Marine Drive** `marine` | a Mumbai dawn running group | English (a little Hinglish) | the log painted like the back of a Mumbai lorry, under dawn over the bay: scalloped tailgates, lotus corners, zig-zag borders | **Queen's Necklace** — this week's distance as lengths of Marine Drive, a streetlight lit for each | the dawn panorama, tailgate panels, the necklace drawing |
| **Cadence Heart** `rehab` | cardiac-rehab patients 60–80 in Toronto | English | the calm of a good clinic, set large in a typeface designed for low vision: notes paper and ECG graph paper by day, a bedside monitor by night; the heartbeat as the signature | **Safe zone** — this week's sessions by average heart rate against the program's zone, a gentle note for anything above it, and a sentence to read to the nurse | large type and 56-point targets in every mode; light and dark |
| **קדנס · קו** `kav` | a Tel Aviv promenade runners' club | Hebrew, right to left | training kept the way the White City is built: white plaster, long rounded balconies, the sea's blue for what is done and terracotta for what was hard; the week as balconies filling from the right | **the tide**: the year as a body of sea, the rolling week's load, with a float on each hard day | a right-to-left brand: its text and dates run from the right |
| **كادنس · زليج** `zellij` | a Marrakech palm-grove runners' club | Arabic, right to left | training kept the way a Moroccan wall is tiled: ivory plaster, panels under arches, a band of eight-pointed stars in cobalt, emerald and saffron; the week as rows of tiles laid from the right | **the mosaic**: the year as a tiled panel, a column a week and a row a weekday, each session a star sized by its length and colored by its effort; pulled close, a frieze of one tile a day | Arabic's four forms of a count (one, two, a few, many) and its own units |

Eight brands are in English, and in those "This week" reads
`2 sessions · 1h 24m` and the streak `2 days` / `no streak`. Five speak their audience's language in their own words; Kav's Hebrew and
Zellij's Arabic read right to left, because the App's `language` follows the brand's.

## Checks

`tests/` holds the scripts that establish what the app does, each run with
`npx declare-verify apps/cadence/cadence.declare --assert apps/cadence/tests/<script>`
and `BRAND=<id>`. `assert.mjs`, the desk flow, is the one the test ladder runs.

| script | what it establishes |
|---|---|
| `phone-add.mjs` | on a phone, the add control is under the thumb and ≥ 44 pt; one tap opens the form with the likely session filled in; Save is on screen without scrolling, in the lower half; one tap saves; the week and the streak take it in; deleting it puts them back |
| `assert.mjs` | at a desk: the year from fourteen months to a season to 1–20 October; an October session opened from its row; then `n`, Ride, Yesterday, `75`, Return logs it, and the week rolls over |
| `phone-year.mjs` | on a phone, the year stays with the hand: a sideways drag pans it, a pinch pulls it open about the fingers, a vertical drag still scrolls the page; a session on the year can be pressed; switching brand keeps the screen and the window |
| `correct.mjs` | a session opened from Today, corrected (longer, harder), saved, and this week follows at once |
| `switch-all.mjs` | the switcher walked through all thirteen brands by tapping, with no errors and the place kept |
| `review-shots.mjs` | pictures of every screen of a brand (`DEVICE=phone` or `desk`) for a person to look at |
