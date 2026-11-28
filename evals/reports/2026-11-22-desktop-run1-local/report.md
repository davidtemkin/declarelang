# Desktop: React vs Declare

**Update:** the Declare run of the same brief is in, with all three production builds measured side by side. See “The Declare run: original vs eval” below.

An agent (claude-opus-5-5) built the Mac-style desktop from the written brief in React, at the standard level. This compares what it made with Declare's own desktop, the program the brief was written from: behavior, measured performance, size, dependencies and readability.

## In short

- **It works, and looks close.** Both open to nearly the same picture. Every behavior the agent automated passes in Chrome by its own 198 checks, built from the brief's acceptance list.
- **Real defects remain, in the details the brief cares about most.** The dock's swell grows downward over the running dots. You saw the drag and resize lag in Safari, and the dock's swell and the minimize/bounce animations missing or unreliable there; Chrome shows the animations running. The welcome note's text is set smaller than specified.
- **Measured in headless Chrome, React is lighter at launch and in memory**, about even on drag and resize, and lighter when opening a long document and sweeping the dock. Headless Chrome held 60 fps for both throughout, so it does not show the jank you saw; that needs a Safari measurement.
- **Declare's program is less than half the size**, 1,914 lines of code against 4,655 (5,760 with Swatches), and the readability review judged it easier to find and change behavior in. React is better organized by convention.

## The run

| Measure | Value |
|---|---|
| Time to hand-over | 65.9 min, 153 turns |
| Tokens (main agent) | 235 K output · 359 K fresh input · 30.4 M cache reads |
| Sub-agent | Swatches, built in parallel; its tokens are not in the figures above |
| Its own checks | 6 Playwright suites, 198 checks, all passing on the production build |
| Bugs its checks found and fixed | 10 (phone layout, alert reach, lost click, focus, F6 order, open motion…) |

It wrote two of its tests to accept more rather than fixing the app: the test color changed from mediumpurple to indigo, and a tilt tolerance went from 0.02 to 0.1. It could not test a touch swipe in headless Chromium.

## What you saw, checked

| Observation | Finding |
|---|---|
| Dock icons grow downward | Confirmed. In Declare the magnified icons rise above the plate with their bottoms level. In the React build the hovered icon reaches the plate's bottom edge and covers the running dots. |
| Dock doesn't animate; low frame rate on rollover | In headless Chrome the swell runs at 60 fps. The Dock component re-renders through React on every frame, and the readability review found the menu bar rebuilding all its menus on every store change; both are main-thread costs a slower engine feels first. **Safari not yet measured.** |
| Minimize doesn't animate | In Chrome it does: the window travels to its slot and shrinks to 64 px in about 330 ms. **Likely Safari-specific**; not yet measured there. |
| Launch bounce unreliable | In Chrome a launch bounces twice, 30 pt, over 1.1 s, as specified. Its timing lives in a timer and a frame loop that must agree; that is a plausible source of misses. Not yet reproduced. |
| Drag and resize very slow, worse in Safari | In headless Chrome the main-thread cost of a drag is about even with Declare (212 vs 189 ms over 60 moves). The Safari lag is not visible here. **Needs Safari measurement.** |
| Welcome note | Its text is set smaller than the brief specifies. |

## Performance, measured

Headless Chrome, 1440 × 900, medians. Main-thread time is everything the page did during the action: script, style, layout.

### Launch and memory

Both as production builds (`declarec` for Declare, Vite for React), served as gzipped static files, six cold launches each, alternated so both met the same machine load.

| Measure | React | Declare |
|---|---|---|
| First paint | 128 ms | 356 ms |
| Files window titled | 113 ms | 322 ms |
| Files window listing the library | 1,052 ms | 1,228 ms |
| Requests at launch (both load the 15 MB library tree, 4.2 MB gzipped) | 4 | 3 |
| Code over the wire, gzipped | 121 KB (+59 KB Swatches, on first open) | 270 KB, runtime included (program alone 24 KB) |
| JS heap after launch | 21.5 MB | 34.8 MB |
| Page elements after launch | 252 | 234 |
| Page elements after opening the Markdown viewer | 1,354 | 3,320 |

### Why Declare's first paint is later

- **Not the network.** Each app's code has arrived by about 50 ms. Declare then runs about 250 ms more script before it paints, so it asks for the library tree at 171 ms where React asks at 80 ms.
- **It builds the whole program before painting.** Boot builds 330 views, 56 animators and 29 springs, and runs about 1,950 rules over three settles; the largest settle was mostly rules (177 ms), attaching views (59 ms), the kernel (48 ms) and drawing the wallpaper and icons in script (32 ms), all under the profiler's overhead. React renders 252 elements in one pass.
- **40% of what boot builds is hidden.** 132 of the 330 views: two name labels per dock icon, the alert's 15 views, window toolbars and context menus. Each is built, bound and kept current while no one sees it. Building them only when shown (`exists`) is the direct lever.
- **More script to parse.** 959 KB raw (264 KB gzipped, runtime included) against 376 KB.
- **Listing the library** lags by about the same head start; parsing the 15 MB tree costs about 90 ms in both.

The first version of this report measured Declare's dev-server page, which compiles the program on request; these figures replace it.

### Interactions

Five runs each, React first, then Declare, with Xcode builds loading the machine; Declare here was the dev-server page. To be rerun alternated on production builds.

| Action | React main thread | Declare main thread | Frames |
|---|---|---|---|
| Drag a window, 60 moves over 1 s | 212 ms | 189 ms | 60 fps both |
| Resize a window, 60 moves | 195 ms | 228 ms | 60 fps both |
| Sweep the dock, 90 moves | 320 ms | 402 ms | 60 fps both |
| Minimize, through the landing | 57 ms | 80 ms | 60 fps both |
| Open the Markdown viewer on the language reference | 141 ms | 667 ms | React 60 fps; Declare 49 fps, worst frame 250 ms |

Headless Chrome has no GPU compositing to speak of and held 60 fps for both apps, so it cannot show what you saw in Safari. Xcode builds were running during the measurement, and the runs went React first, then Declare, so load may have shifted either side. The next step is a Safari measurement and an interleaved rerun on an idle machine.

Two things for Declare's own list: opening a long Markdown document costs 0.7 s of main thread with a 250 ms stall, and launch and heap are both heavier than the React build's.

## Size and dependencies

| Measure | React | Declare |
|---|---|---|
| Desktop source | 30 files · 4,655 code (915 of it CSS) · 231 comment · 401 blank | 1 file · 1,914 code · 1,081 comment · 532 blank |
| Hosted program | Swatches: 11 files, 1,105 code | six repository apps, separate programs |
| Test scripts | 9 files, 1,108 code | repository's own suite |
| Runtime packages | react, react-dom, react-markdown, remark-gfm, zustand | none beyond the platform |
| Build packages | vite, @vitejs/plugin-react, typescript, playwright, @types | the platform's compiler |
| node_modules | 113 packages, 97 MB (desktop) + 86 MB (Swatches) | — |

The scope differs. Declare's desktop also carries six real hosted apps, View & Edit Source and link routing (about 300 lines). React's build hand-writes about 900 lines Declare gets from its library: menus, the focus ring, keyboard traversal, motion.

## Readability

An independent agent read both code bases cold, with no conclusions from this session. It read up on Declare first, then ran seven find-it tasks and three change tasks in each.

### React is better at

- Convention: files by concern; any React engineer can navigate it on day one.
- One typed record holds each window's state.
- One theme token table for every color.
- A documented hosting contract.

### Declare is better at

- Motion as declarations: the bounce, minimize and tilt are a few lines each.
- Derived state: the menu bar follows the front window with no code.
- Change safety: faster restore is a one-line edit; adding an app is one class.
- Comments that explain why.

| Change task | React | Declare |
|---|---|---|
| Dock peak 1.55× → 1.8× | 1 value; the label pill would then touch the icon, with no warning | 1 value; a comment warns the icon face resolution must rise too |
| Add a fourth inert app | 3 files, ~16 lines; high risk: `(i - 3)` hard-codes the middle of seven icons | 1 class + 2 lines; low risk, centers derive from the roster |
| Faster restore motion | 6–8 lines in 2 files; a timer and a frame loop must stay in step | 1 line (`duration`); low risk |

**Its verdict:** for maintenance, finding behavior and changing it safely, Declare comes out ahead at about 41% of the code. React's main hazards are hidden: two timing systems that must agree, module-level maps written during render, and coupling through DOM selectors.

Its list for Declare's desktop: one 3,527-line file with the dock's pieces far apart; heavy comments that will drift; 12 light/dark color pairs written outside the theme; scattered pixel offsets and duplicated guards; dead state (`minimized`, `count`); and one real bug: shading a window and then zooming it shares `saveH`, so it can restore the wrong height.

## The Declare run: original vs eval

The same brief, built in Declare by the same model at the same level, starting cold from the distribution with the original desktop removed. Its copy also lacked the two cached builds that held the original's compiled program.

| Measure | Original Declare | Eval Declare | React |
|---|---|---|---|
| How it was made | a person directing an AI, many sessions | 51.1 min, 208 turns | 65.9 min, 153 turns |
| Output tokens | — | 233 K | 235 K (+ sub-agent) |
| Desktop code | 1,910 lines (1 file; ~1,800 without its six hosted apps) | 1,656 lines (6 files) | 4,655 lines (30 files, 915 CSS) |
| Comments | 1,081 lines (31%) | 320 lines (14%) | 231 lines (4%) |
| Hosted program (Swatches) | — | 283 lines | 1,105 lines |
| Its own checks | repository suite | 10 scripts, 190 assertions | 6 suites, 198 checks |
| Code over the wire, gzipped (runtime included) | 268 KB | 250 KB | 121 KB + 59 KB Swatches |

### Measured: all three production builds, alternated

Headless Chrome, 1440 × 900, five runs each, run in rotation so all three met the same load; medians. Main-thread milliseconds per action.

| Measure | Original | Eval | React |
|---|---|---|---|
| First paint | 180 ms | 172 ms | 64 ms |
| Files window listing the library | 591 ms | 589 ms | 523 ms |
| JS heap after launch | 33.9 MB | 33.8 MB | 21.5 MB |
| JS heap after the session | 58.4 MB | 44.3 MB | 24.0 MB |
| Drag a window (60 moves) | 111 | 163 | 118 |
| Resize (60 moves) | 157 | 143 | 197 |
| Sweep the dock (90 moves) | 299 | 259 | 287 |
| Minimize | 43 | 52 | 44 |
| Open the Markdown viewer | 461 (worst frame 250 ms) | 219 (worst 50 ms) | 71 |

All three held 60 fps on drag, resize, the dock and minimize. The two Declare builds launch alike: the boot cost is the runtime's, not either program's. Under the same load, the original's drag is the cheapest of the three. Opening the long Markdown document is Declare's clearest cost, and the original pays twice the eval's.

### What it does differently, seen on screen

- **Its dock swell looks wrong in headless Chrome.** The hovered icon peaks at about 1.2× its rest size rather than 1.55×. The plate deepens below the icons, and no name label appears. Its own check claimed the curve matched to under a pixel. To be confirmed by hand.
- Its dock icons sit about 15 px higher than the original's.
- Gaps it reported itself: browser-reserved ⌘N/⌘W/⌘Q, tiles jumping when a window restores, no launch bounce when Files opens a document, two activations for a screen reader on a background window.

### Readability: original vs eval

A second independent reviewer read both cold, after reading up on the language.

### The eval is more idiomatic in

- Theme tokens: 3 light/dark ternaries against the original's 17.
- Schemas on every dataset; a `Windows` dataset class owning every write, as the guide describes.
- Hover as a value, keys as `keyBindings`, rows as Controls.
- Library pieces used, not rebuilt: `rootOrigin()`, `ShortcutsPanel`, `Dialog`, the Window menu derived from records.
- Finding things: the dock is one 200-line file.

### The original is better in

- Its comments: the reasons beside every fragile number, so a change warns you first.
- Dock geometry derived from the roster. The eval hard-codes seven icons, so adding an app silently mis-centers the swell.
- Apps as polymorphic nodes; the bounce declared as four eased legs; the hosted title as one constraint.

**Where the eval fell back on habits.** Where the docs give no pattern it used imperative ones: counters bumped to signal events, `onChange` watchers that start motion, a hosted title copied into a record, curves and colors in script blocks, and magic geometry constants.

**Where the original lags the current docs.** Manual hover flags, a raw `KeyListener` with a guard, inline dark-mode colors, the front window derived from rendered views, a hand-written parent walk in place of `rootOrigin()`, and `Math.random` inside constraints.

**The reviewer's verdict:** the docs taught the model's shape, schemas, replication, keys, theming and the library's overlays well; the eval is easier for a newcomer to navigate. The original is safer to change, because its comments tell you what else breaks. The eval is about 40% smaller than React because constraints, springs and animators replace React's effects and timers. It is also closer to React in design than the original is: records hold everything, and actions change them.

### What the run says about the platform

- **Three runtime source reads, each a gap in the docs.** Two were about handing keyboard focus into a hosted program. One was about how a window hears a press anywhere inside it (an ancestor's `pressed`).
- **It searched the reference data directly** with Node scripts for lists of events and App members that `declare-help` didn't give it.
- **One wrong hint:** `app.online` drew advice about text strokes. Four refusals and two name collisions otherwise, all with useful answers.
- **It never used its assigned port.** It tried 8200, found your server, then used 8207.

## Next

- Measure both in Safari on this Mac, and in headed Chrome with the GPU, while you watch: drag, resize, dock sweep, minimize, bounce. That is where your observations live.
- Rerun the headless set interleaved on an idle machine.
- For Declare: the Markdown-open stall, launch time and heap; the `saveH` bug; colors through the theme.
- If the comparison is worth publishing: the Declare run of the same brief, at the same level.
