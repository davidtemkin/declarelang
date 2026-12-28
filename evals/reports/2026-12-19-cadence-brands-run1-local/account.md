# Cadence in Declare — a project write-up

Some context first. I wrote the shared core (`model`, `brand`, `parts`, `cadence`) and two of the ten brands (Fahrplan and GX-1). Four parallel helper agents wrote the other eight brands. They started from a copy of my context and briefs I wrote. I reviewed every screen they made and fixed a number of things, but I didn't watch their compile loops. Where something below comes from their reports rather than what I saw, I say so.

---

## (a) Learning Declare

**What I read, in order:**

1. `README.md`, then `CLAUDE.md`/`AGENTS.md`, which point to the skill.
2. `skill/SKILL.md`, whole (it was saved to a file because of its length, then read in full). It was the most useful single document: it set a reading order, a planning checklist, the "What Declare handles for you" table and the drift check.
3. `docs/declare.md`, whole.
4. Guide chapters 01 (core concepts), 04 (structure), 05 (run and check) and 06 (layout), each whole.
5. `apps/todo/todo.declare` and `todo-parts.declare`, whole.
6. Chapter 11 (paint and themes), whole, because the brief told me to read it first. Then 10 (touch), 14 (data, in two parts), 17 (your own views), 18 (overlays), 12 (text) and 21 (motion).
7. `docs/operational/verify.md`, whole, and the table at the top of `introspection.md`.
8. The header of `apps/weather/weather.declare` and `declare-help map` on it, since it is "one program in two designs".
9. About 25 `declare-help` lookups: Sheet (including `--all`), Time, ResponsiveLayout, PinchEvent, WheelEvent, `Theme.typeFamily`, `App.safeTop`, DatePicker, `View.keyBindings`, Spring, App, `Dataset.contents`, `DataSource.onLoad`, `DataSource.method`, afterDelay, `TextInput.purpose`, Icon, `Animator.repeat`, `TextInput.onEnter`, Toast, ChoiceControl (including `--all`), ChoiceItem and DrawContext.

**What I skipped.** Chapters 02, 03, 07–09, 13, 15, 16, 19, 20, 22–31, the calendar app, the tracker and the sampler. I skipped them to save time, not because anything was wrong with them. Two of those skips cost me:

- **Chapter 07 (scrolling).** Chapter 06 says "what must stay on screen opts out with `ignoreScroll`". I didn't learn that this needs the parent to be the scroller until a layout note told me (see (d)).
- **The library `Stepper`.** I built my own stepper without checking whether `stepperStyle` and the theme would have given me thumb-sized − and + buttons.

**What helped most:**

1. SKILL.md's table of needs.
2. Chapter 11's appendix of every theme setting.
3. Chapter 10's "pan and zoom about the fingers" snippet, which I adapted almost line for line.
4. `declare-help`. Asking before guessing paid off nearly every time.

**What was long or missing:**

- **Chapter 11 is 1,300 lines.** About 500 of those are the appendix, which is valuable but would be better as a separate reference.
- **Switching between several theme subclasses at runtime isn't covered.** That's the core of this brief. It worked first time in a probe, but I only knew it would by testing.
- **What `@theme`'s type is when `theme = { app.look }` and `look: Brand` isn't said.** Neither is how a view reaches a setting that only one subclass has.
- **`contentHeight`'s relation to padding isn't stated** (see (d)).
- **Fonts.** The docs say a `FontFace` takes a single `src`, which is fine, but say nothing about Google Fonts' unicode-range subsets. I picked the wrong subset at first. That was my mistake, but a line there would help.

---

## (b) Writing the app

**Layout:**

- **`model.declare`:** the schemas; `Sessions extends DataSource` holding every derivation (this week, the streak, the week's shape as a derived Dataset, daily series for the year, standing percentiles, the likely next session, period summaries) and the writes (`absorb`, `drop`); a script of date and format helpers.
- **`brand.declare`:** `Brand extends SanFrancisco`, carrying:
  - identity;
  - voice, as string attributes plus methods (`weekLine`, `dur`, `relDay`, `periodLine`…) that non-English brands override;
  - drawing hooks (`drawSport`, `drawDay`, `drawYear`, `drawMark`, `drawPanel`, `drawEffort`, `drawStanding`, `drawLive`).
- **`parts.declare`:** the shared views. Each one calls `@theme.drawX(d, …)` inside its own `draw()`.
- **`cadence.declare`:** the App — where the person is, the write sources, the live poll, the sprung figures, the three Sheets, a Toast, and the stage holding ten brand stages, each with `exists = { app.brandId == … }`.
- **`brands/<id>.declare`:** for each brand, `XBrand`, `XStage` and `XChrome`.

**What shaped it.** The brief's "use the theme system as far as it goes" plus chapter 11. And one probe early on: a theme method that draws into a view's DrawContext works, and a theme class can own `Font` children. Once those two held, everything visual could live in the brand's theme class, and the shared views could stay brand-agnostic. The todo app's shape (a dataset class, place on the App, Sheets for adding) set the rest.

**Where Declare made things easy:**

- **"Nothing is stale."** Writes land in the DataSource and every number follows in the same settle. I wrote no refresh code at all.
- **Moving figures** were three springs plus `arrive()` on load. That idiom is in chapter 21, almost word for word.
- **Gestures.** A drag, a pinch and wheel zoom on one view, with `claim = x` so a vertical drag still scrolls the page. Trackpad pinch worked despite `claim = x`. I expected to fight that and didn't have to.
- **Theme methods for voice and drawing** gave per-brand language and drawing with no branching in shared code.
- **ResponsiveLayout plans** that read `app.screen` gave phone paging and desktop side-by-side in about four lines.
- **Sheets.** I wrote no focus, scrim or Escape code.

**Where I worked around it:**

- Pinned chrome had to be App children (see (g)).
- Brand-only settings aren't reachable through `@theme`.
- Ten `exists` lines stand in for "a stage of whichever class".
- Whole-program verify broke while helpers were mid-edit, so I wrote a stub-sandbox script.

---

## (c) The first run

1. **Probe, step 1: the font didn't render.** Text showed in a Times-like fallback. I saw it in a screenshot. The URL I'd copied was the latin-ext subset; fetching the latin-subset URLs fixed it.
2. **Probe, step 2:** fine.
3. **The first full compile failed at R1** with 11 errors (listed in (d)). I fixed them all in one pass from the messages.
4. **Boot failed** because `SessionRow [ datapath = { app.lastRec } ]` threw while `lastRec` was null. The R4 message named the line. I fixed it with an `exists` guard.
5. **First screenshots:**
   - The effort mark was garbled at small sizes (I had drawn letters into an 18-px-tall box).
   - The live row was crammed on the phone.
   - A layout note said the pinned foot moved with the page.
6. **First behaviour run:** the phone add flow passed, apart from one layout finding: the Swim label was 2 px too wide.

---

## (d) Errors and surprises

The source of each one is in brackets.

1. **Font fallback.**
   - What happened: nothing was printed; I saw serif text in the screenshot.
   - Cause: the latin-ext woff2 URL.
   - Fix: re-fetched the latin URLs. [my code]
2. **`DECLARE4047`.**
   - Message: "Red sets 'colorBackground', which Theme's 'dark' mode also sets — while that mode applies, its 'colorBackground' shows…"
   - Fix: none in the probe. In brands, a dark State where the brand has one. [docs as designed; a good warning]
3. **Value bodies containing statements** (`longestStreak`, `dayEffort`).
   - I caught these myself before compiling, from declare.md's "a value body is a single expression", and moved the bodies into methods. [my code]
4. **`DECLARE2000` ×7: bare colours inside braces.**
   - Message: "inside { } a color is a string or a number: write "#FFFFFF" (or 0xffffff), not a bare #FFFFFF"
   - Fix: `0x…`, or theme tokens. [my code; the docs say this clearly]
5. **`DECLARE2000`: a State setting a provided value.**
   - Message: "State.textColor: a state override sets a declared attribute of the view, not a provided value — put the condition in the value instead…"
   - Fix: `textColor = { on ? … : … }`. [my code]
6. **`DECLARE2000`: a child named like an attribute.**
   - Message: "View.scale is an attribute — a child may not take an attribute's name; rename the child"
   - Fix: renamed it `steps`. [my code]
7. **A JSONPath filter.** I wrote `"$.sessions[?(@.id=='…')]"` as a datapath, then replaced it with `{ app.hardestRec }` before compiling because the docs list only a subset. I never learned whether filters are supported. [unsure]
8. **R4 boot: a null record.**
   - Message: "SessionRow.accessibilityLabel … threw: Cannot read properties of null (reading 'sport')", plus "a color attribute received "undefined"".
   - Fix: `exists = { app.lastRec != null }`. [my code]
9. **`DECLARE4020`.**
   - Message: "YearMark (a button) is inside YearSurface (a button)…"
   - Fix: made YearSurface a plain `focusable` View. [my code]
10. **`DECLARE4022`, `4026` and `4032`:** a hand-made "on" state, and Choices that were really one choice among several.
    - Fix: rebuilt them on ChoiceControl/ChoiceItem, and added `accessibilityPressed`. [my code; excellent guidance]
11. **`DECLARE4035`.**
    - Message: "liveRow has an accessibilityLabel but no role…"
    - Fix: `accessibilityRole = group`. [my code]
12. **`DECLARE4025` lint:** three nested `?:` in Fahrplan's status. It took two passes, because the first fix still nested three deep. [my code]
13. **Layout note on the pinned foot.**
    - Message: "app.stage.0.foot has ignoreScroll, but its parent app.stage.0 does not scroll, so it moves with app.stage.0… make it a child of the App"
    - Fix: moved it into a `FahrplanChrome` class placed at App level. [code; the docs could say it in chapter 06]
14. **Swim label overflow.**
    - Message: "app.addSheet.entry.sports.3's children need 66 across and it has 64"
    - Fix: icon stacked over the label. [code]
15. **GX: `DECLARE4005`.**
    - Message: "'bold' is one of fontWeight's values — bare only as the whole value… inside { } write it as a string"
    - Fix: `"bold"`. [my code]
16. **GX: `DECLARE6001`.**
    - Message: "Type 'Gradient' is not assignable to type 'string | number | DrawGradient | null'."
    - What I wanted: `Gradient.linear` inside `draw`.
    - Fix: `d.createLinearGradient`. [code. A view's `fill` takes `Gradient`, a DrawContext doesn't. Reasonable, but surprising.]
17. **Desk flow: a press opened nothing.**
    - What happened: "opened null" after "press at (514, 202)". A session mark for a day just outside the window was built but clipped, and the press went elsewhere.
    - Fix: built marks only for days inside the window. [my code]
18. **Tab-order note:** marks were declared newest-first, so Tab ran right to left.
    - Fix: `.reverse()`. [my code]
19. **Touch targets too close.**
    - Message: "a tap on 'app.stage.fahrplan…markLayer.0' lands within 12 px of…"
    - Fix: marks only appear once a day is wide enough for a finger. [my code; a valuable check]
20. **Startup motion.** `--from-start` showed the year's title gliding from "1 Jan – 30 Apr 1970" over 1,350 ms.
    - Fix: place the window at once on load, and leave the title empty until the data is ready. [my code]
21. **The GX brand name was invisible in the switcher** (dark on dark). I saw it in a screenshot.
    - Fix: added `brandSwitch…` tokens. [my code]
22. **`declare-look --shot-of` used wrongly** (twice).
    - Messages: "…png is not an option", then "--shot-of needs a value". `--help` shows `--shot-of PATH FILE.png`. [my misuse]
23. **`DatePicker.iconLeft` drew nothing.**
    - Fix: overlaid a `CalendarIcon` with `pointerEvents = none`. [unsure — platform or my misuse]
24. **`contentHeight` includes padding.**
    - With padding [8, 4, 8, 4], `height = { this.contentHeight + 16 }` read 87; `{ this.contentHeight }` read 71.
    - Fix: used `contentHeight` as is. [docs: not stated]
25. **A misleading message for an extra bracket** (introduced while editing Maison).
    - Message: "an included file is a library of definitions — it declares classes, themes, and styles, not an App/root [DECLARE5003] (brands/maison.declare:541:5)"
    - Actual cause: one extra `]`, which closed the class early, so the next members parsed as a root. [platform message]
26. **A page error when switching brands.**
    - Message: "page error: this.$at(...).inkOn is not a function — in RotuloBoard.textColor", and the same for Hanko's `sekki` and Maison's `isoWeek`.
    - What happened: the outgoing stage's constraints re-ran against the incoming theme before `exists` took the stage down.
    - Fix: read brand-only members through `app.rotulo.…`. [platform ordering, and code that relied on it; unsure whether the ordering is intended]
27. **Marks covering each other after I clamped them inside the surface.**
    - Message: "…markLayer.0 … would reach …markLayer.1: it is covered there"
    - Fix: build marks only for days whose middle sits well inside the window. [my code]
28. **Notes from the runtime about negative radii** (Hanko, written by a helper).
    - Message: "arc was given a negative radius (-2.2) — a canvas refuses it, so that mark is skipped". [their code; harmless; not fixed]
29. **Overflows after adding a session:**
    - Rótulo, Hanko and Rehab day labels: for example "text is 47 wide and … the view it sits in, is 44".
    - Hanko's foot: "children need 360 across and it has 358".
    - Fix: smaller labels, and 4 px off Hanko's tabs. [code]
30. **Reported by helpers** (I did not reproduce these):
    - a stale year canvas after the surface is unhidden (Marine);
    - a drawing that reads back `strokeStyle` throws;
    - `Panel` with `width = 100%` fills only its padded parent's content box;
    - the base `relDay` uses `wToday`, so a brand can't rename its Today tab without the form's date chip changing too.
    - [unsure for the first two; the third is by design; the fourth is my core]

---

## (e) Checking my work

- **`declare-verify`, rungs 1–4,** after every change. It caught all of the compile errors above and the null boot error.
- **`--from-start`** caught the startup glide.
- **`declare-look`** at 390×844 with touch and at 1280×860, with `--drag`, `--pinch`, `--wheel`, `--call` and `--read`. It showed:
  - pinch works with `claim = x`;
  - a plain mouse wheel goes to the page;
  - a vertical drag scrolls.
- **Six assert scripts**, run for all ten brands:
  - `phone-add`
  - `desk-flow`
  - `phone-year`
  - `correct`
  - `switch-all`
  - `review-shots` (screenshots; I assembled them into contact sheets with PIL).

  Between them they caught the touch-target problems, edge marks that couldn't be pressed, the brand-switch page error, and sport-choice and label overflows. Running the screenshot script for all ten brands found nothing, which gave me confidence. Viewing the contact sheets caught the first-screen ordering problems in four brands and the switcher's contrast. No tool can catch those.

**How well the tools worked:** very well. The layout findings were precise and actionable. A failing locator explained itself ("found nothing within 5 s"). The note "the script sent 2 writes to the live service" was useful.

**Pain points:**

- Whole-program verify fails when any included file is broken, even with `--only`. I needed a sandbox script while the helpers worked.
- There's no find-by-class in introspection. I walked `inspect()` instead.
- `declare-look`'s flag order caught me twice.
- I didn't use `--fixtures`, so my tests depend on the live service. One failed run left a session modified, and I restored it by hand.

---

## (f) How done it is

- **Today:** done in all ten brands. The exact English lines are asserted, the week's shape is drawn against a fixed scale, and the live session is clearly shown as running.
  - Risk: in Rótulo, while a session is live, the last-session row starts right at the fold on an 844-pt phone.
- **The year:** done. It's handled by drag, pinch and keys, and says what it's showing.
  - Risk: on a phone, individual sessions only become tappable at about a week's span. At wider spans the person picks from the list.
  - Risk: performance on a slow phone is untested. The year redraws every frame of a drag.
- **A session:** done. Hard sessions look hard.
- **Adding, correcting, deleting:** done and tested.
  - Gap: undo after a delete isn't tested.
  - Gap: the "sport at this hour" default uses the weekday, because the data has no times.
  - Gap: a refusal from the service is shown, but I never made one happen.
- **Gap: there is no loading or failure state anywhere.** If the service is down, the app shows zeros. A tester will most likely find this first.
- **Ten brands:** done. Three have a night mode.
  - Risk: the Japanese brand needs a system Mincho font; outside macOS it falls back.
  - Risk: I reviewed the eight helper-built brands by screen and test, not line by line.
- **Phone gestures on real hardware:** untested.

---

## (g) Missing features

1. **A pinned element owned by a nested view.**
   - What I wanted: each brand's stage to own its pinned foot.
   - Where I looked: chapter 06, then the layout note.
   - What I built instead: an `XChrome` class placed at App level.
   - What that can't do: brand code is split between two classes.
   - Verdict: probably a deliberate rule. `paintsIn` might have done it — unsure.
2. **A view whose class is chosen by a value.**
   - What I wanted: one child whose class depends on the brand.
   - What I found: `classFor` exists only on replicated views.
   - What I built instead: ten `exists` lines. Replicating over a one-record dataset would also have worked.
   - Verdict: unsure whether a better way exists.
3. **A typed way to reach one subclass's settings through `@theme`.**
   - What I built instead: generic settings on `Brand` (`colorChrome…`, `brandSwitch…`) and `app.<brand>.x`.
   - What that can't do: `app.<brand>` ignores any `adjusted()` copy of the theme.
   - Verdict: lacking, or not documented.
4. **Seven-segment and pixel type.** I drew them in script functions. Done the intended way — that's what `draw` is for.
5. **A calendar mark on the DatePicker.** `iconLeft` didn't work, so I used an overlay. Unsure which is at fault.
6. **Find-by-class in tests.** I walked `inspect()`. It looks like it really is missing.
7. **Unicode-range font subsets.** I used system fonts for Japanese. Unsure.

---

## (h) Rewrites

1. **Choices → ChoiceControl/ChoiceItem.** Done just after the first compile, driven by the accessibility warnings. The result is announced as one choice among several, and the arrow keys move between options.
2. **YearSurface: from a Control to a focusable View.** Same time, from `DECLARE4020`. Its marks are now reachable by a screen reader.
3. **The pinned foot: from inside the stage to an App-level chrome class.** After the first screenshot, from the layout note. It now actually stays put.
4. **SportChoice:** horizontal with a fixed height of 64, then vertical, then sized by its content. Driven by overflow findings, first on the phone and later in the helpers' faces.
5. **Save button.** "Save — ready to save" became "Save" with a separate readiness line. I saw the redundancy when it ran.
6. **The date row.** Long day labels and a wide picker became short chips and a compact picker with an icon. Driven by cropped chips.
7. **Year marks: four versions.**
   - First: built for ±1 day around the window, any width.
   - Then: inside the window only, after the mis-press in (d) 17.
   - Then: on touch, only once a day is 44 px wide; later 40 px so they appear on GX's narrow screen.
   - Then: clamped inside the surface, and only for days well inside the window.

   Each step came from a test finding. This was the loop where I went round in circles most (detail at the end).
8. **Window on load:** a glide became an immediate placement, after `--from-start`.
9. **Brand switcher rows:** a fixed-height Control became a content-sized ChoiceItem with its own colours. Driven by the screenshot, the checker and accessibility.
10. **GX:** typed glyphs (☼ ◀) became drawn icons, prompted by the brief's "no emoji standing in for icons". Its state moved from planned App attributes into the stage, to keep the brand in one file.
11. **First-screen order in Maison, Rótulo, Stickers and Marine.** Feature panels moved below the week's shape and last session, after the contact sheets showed the brief's "at a glance" answers below the fold.
12. **Brand-only reads through `@theme` became `app.<brand>`**, after the switch-time page error.
13. **Tests: English-only became language-independent** once the other brands landed.

---

## (i) Repro cases

1. **A stale theme during a switch.** The original printed: `page error: this.$at(...).inkOn is not a function — in RotuloBoard.textColor (brands/rotulo.declare:…)`. This is a cut-down version I did not run; unsure whether it compiles or throws as written:
   ```declare
   class A extends SanFrancisco [ ink() -> Color { return 0xFF0000 } ]
   class B extends SanFrancisco [ ]
   class AStage [ Text [ text = "a", textColor = { @theme.ink() } ] ]
   App [ a: A [ ], b: B [ ], which: string = "a",
       theme = { app.which == "a" ? app.a : app.b },
       AStage [ exists = { app.which == "a" } ],
       Button [ y = 40, label = "switch", onClick() { app.which = "b" } ] ]
   ```
   Also: why did `@theme.inkOn` compile when the App's `look` is typed `Brand`? Unsure.
2. **A bracket error reported as a misplaced root.** An extra `]` inside a class in an included file prints: `an included file is a library of definitions — it declares classes, themes, and styles, not an App/root [DECLARE5003]`.
3. **`contentHeight` includes padding.**
   ```declare
   View [ padding = [8,4,8,4], height = { this.contentHeight }, layout: SimpleLayout [ axis = y ], View [ width = 20, height = 55 ] ]
   ```
   This read 71; with `+ 16` it read 87.
4. **`DatePicker [ width = 56, placeholder = "", iconLeft = "CalendarIcon" ]`** shows only the chevron. The class has `use [ CalendarIcon ]`.
5. **Gradient in a draw:** `draw(d: DrawContext) { d.fillStyle = Gradient.linear("180deg", 0x000000, 0xFFFFFF) }` gives `Type 'Gradient' is not assignable to type 'string | number | DrawGradient | null'. [DECLARE6001]`.
6. **`--only` still fails on other files:** `note --only brands/gx.declare: 0 diagnostic(s) in this file, 2 error(s) elsewhere in the program (not shown — they still fail the rung)`.
7. **The stale canvas after unhiding (Marine)** — reported by a helper; I have no repro.

---

## Overall

**What surprised me:**

- How far the theme system stretches. Methods on a theme class turned out to be a clean home for each brand's voice and drawing.
- That the compiler's accessibility advice was genuinely right about the design.

**What was good:**

- Errors that name the fix.
- `declare-verify`'s layout findings.
- Springs and `arrive()`.
- Gesture claims.
- Sheets.
- Derived datasets.
- Zero update code.

**What was bad:**

- Long chapters.
- `@theme` typing across subclasses.
- The bracket error message.
- Whole-program verify while files are broken.
- The `contentHeight` semantics.
- No class lookup in introspection.

**Compared with what I know:** it's closest to QML (bindings, states, a declarative tree) with SwiftUI's `@Environment` for provided values, Flutter-like themes, and Elm-like discipline about where state lives. It also reminded me of OpenLaszlo, which it says it descends from. Compared with React, the absence of a render and reconcile step changes how you think more than any one feature does.

**What I'd most like improved:**

1. A typed path from `@theme` to one subclass's own settings, and a defined order for tearing down `exists` views relative to theme changes.
2. A way to verify one file against stubs for the rest.
3. Find-by-class in introspection.

**What I'd use it for:** dashboards and tools for phone and desk, and anything with direct manipulation and motion. I'd be more cautious for content sites that need ecosystem libraries.

**The main costs:**

- **Getting the first screen right across ten different layouts** came up again and again, in four brands. It cost several review passes, perhaps 10% of the effort. A per-brand assertion that the week's shape and last session are in the first viewport, written on day one, would have caught it immediately.
- **The year-mark targets** went round four times, about 30–40 minutes. Reading chapter 10's guidance on small targets closely, and filtering marks to the window from the start, would have avoided most of it.
- **The switch-time theme error** happened once but was latent until the `switch-all` script. A rule in the docs — "a stage may outlive its theme for one settle" — would have prevented it.
