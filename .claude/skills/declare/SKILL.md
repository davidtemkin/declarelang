---
name: declare
description: Write programs in Declare, a language for user interfaces (.declare files). Use when writing, fixing, or reviewing .declare source, when building a UI in Declare from a spec, mockup, or screenshot, or when porting a UI to Declare from another framework.
---

# Writing Declare

Declare is a language for user interfaces. No LLM has been trained on it, and it
resembles React, CSS and HTML only on the surface: a rule carried over from them is the
surest way to be wrong.

Learning it comes first: the reading below. When there is a program to write, the work
then goes in this order: plan, check the plan against what Declare handles for you,
write, then check it to the level the request asks for (§ Checking).

## Read first, in order

1. **`docs/declare.md`** — the whole language: its forms, its rules, how a program fits
   together.
2. **Four guide chapters**: `docs/guide/01-what-declare-is.md`, how a Declare program
   works and the shape of a whole app; `docs/guide/04-structure.md`, where the records,
   the user's place, the views and any script each belong; `docs/guide/05-run-and-check.md`,
   the working loop (run, read an error, check, debug); and `docs/guide/06-layout.md`, who
   decides each size and place, and how a child asks its layout. Every program has layout,
   and it is not CSS, even where it looks like it.
3. **The to-do app, whole** — `apps/todo/todo.declare` and the parts it includes,
   `apps/todo/todo-parts.declare`, read together: <!--stat:todo.codeWithParts-->849<!--/stat--> lines of code, with
   comments written for a first reader. It is a familiar program written in the grain
   Declare is designed for, one program for phone and desktop. Read it for how the work
   divides — the tasks as a dataset class that makes every write, the user's place on the
   App (`location.address`, what is open, what is being added), the list derived from both as lines
   of more than one class, a row that opens in place and travels when its group changes —
   and for what comes with the language rather than being built: layout that follows
   content, swipes, a drawer, a sheet and a popover, search, menus, shortcuts and undo,
   two themes.

Read each of these files whole, one at a time. Declare is not in your training data, so
what you know of it is what you read here: reading this material in full is critical, and
what you skip, you will get wrong. These are long files, so if your read tool stops short
or truncates its output, read the rest in parts until you reach the end of each.

Then stop reading. Everything else is read when you reach the part that needs it.

If your context is summarized partway through a session, the summary keeps what you
did but not what you read. Read items 1 and 2 again before you write or review any
more Declare.

When a program was written for an earlier release of Declare — it fails to compile with
names the reference doesn't have, or the compiler says which release it was written for —
run `npx declare-changes <file>` before changing anything else, and work through its list.

## Planning a program

**A spec, a mockup, or a program in another stack** says what the result should be, not
how to build it here. Take literally what a person experiences, the exact values (copy,
colors, sizes) and the stated requirements. Where it names a technique ("modal", "route",
"hover state"), ask what the technique is for and choose the Declare form that does
that. (`docs/operational/intake.md` covers this at length, for a large or unclear spec.)

For a new program, write the plan down before its first line:

- **The data** — which datasets hold the records. One source of truth; everything a view
  shows is derived from it.
- **The state** — the few attributes that say where the user is (the selection, the mode,
  what is open), on the App.
- **The classes** — one per kind of thing the program has many of, or that is a thing in
  its own right.
- **The changes between states** — a row opens, a panel appears, a list reorders. Each can
  switch at once, or carry the view from one state to the other: the row grows, the panel
  slides in, the items travel. In Declare the second costs about the same to write, so it
  is an ordinary option wherever it helps a person follow what happened; which changes
  move is a design decision, not a rule.

**For a phone.** One Declare program serves phones and desktops. When it is for use on a
phone — the person says so, or the app plainly is — make it a phone app rather than a
desktop page that fits: controls within a thumb's reach, and the swipes, sheets and drawers
the library has (the to-do app uses each). The theme sizes the library's controls and rows
for a finger by itself, below 600 points wide or on a touch-first device; a control of your
own reads its height from `@theme.sizeControlHeight` and its rows from
`@theme.sizeRowHeight` so it does too.
Check it with `--phone`.

**Styling goes through the theme.** Start from `SanFrancisco`, or another preset, and change
the theme, not the views. A brand color is the theme's `accent`. Your other colors, corners,
type and shadows go in a class that extends the preset, set on the theme's own roles
(`colorBackground`, `colorSurface`, `colorText`, `colorTextMuted`, `colorLine`, the
`colorControl…` states, `colorError`, `colorSuccess`, `colorWarning`, `radiusM`, `typeFamily`,
`shadowMid`…), and every view reads them with `@theme`. Before adding a setting of your own,
check the roles (`npx declare-help Theme --all`, or the appendix of `11-paint-and-themes.md`):
add one only for a value no role covers. Give your design's dark and touch values in States
of the theme class, not by pinning one appearance unless the design really has one. The steps,
from a brand color to controls of your own: `11-paint-and-themes.md` § How far to go;
tracker's `Tracker` theme is the usual case, todo's `Paper` a look of its own.

Then check every need in the plan against
[What Declare handles for you](#what-declare-handles-for-you), below.

## What's where

- **The language** — `docs/declare.md`.
- **The guide** — `docs/guide/`, thirty-two chapters in numbered files. Below, a guide
  reference is the file and a section heading inside it: `16-collections.md` §
  Virtualization.
- **Links inside the docs** are written as symbolic `declare-docs:` addresses, not file
  paths; the docs site resolves them to its pages. Reading the files directly, take them
  this way: `declare-docs:guide:urls` is the guide chapter whose file ends in `-urls.md`
  (`docs/guide/20-urls.md`), and `@slug` after it names a section heading in it;
  `operational:<name>` is `docs/operational/<name>.md`; `spec:core` is
  `docs/declare.md`; anything else is a name to ask `npx declare-help` about, with its
  prefix dropped (`View.width` as it stands, `type:Easing` as `Easing`).
- **The reference** — every class, attribute, type, enum token and error code — is not a
  set of files: ask for a name with `npx declare-help <name>` (`Slider.value`,
  `scrollAnchor`, `DECLARE3005`). Ask before guessing — a guessed name is a compile error,
  and the widget you are about to build is often already in the library — and before
  deciding Declare can't do something. A miss exits 1; `--example` shows the name in
  the guide's working code.
- **Complete programs** — each opens with a comment on how it is put together, and the
  table below cites the class or App member to look at. Beyond the to-do app, read a
  program by its parts, not whole — a program you are changing, too: its header, then
  `npx declare-help map <file>`, which lists each class and App member with its lines and
  what it is, and the parts your plan needs. Find the one nearest what you are building:
  - **A list of things to tick off, on phone and desktop** — tasks, reminders, a reading
    list. → `apps/todo/todo.declare` with `todo-parts.declare`, read first (above).
  - **Records people list, search, filter and edit** — most applications: issues, mail,
    tickets, listings, transactions, a catalog. → `apps/tracker/tracker.declare`, ten
    thousand records and a million on demand: one dataset class holds them and makes every
    write; the list is a dataset derived from it, virtualized, with headings as a second
    row class; editing through a draft; menus, shortcuts, undo. It is
    <!--stat:tracker.code-->1,020<!--/stat--> lines of code, and worth reading whole.
  - **A form people fill in and send** — a sign-up, a checkout, settings that are judged
    before they are saved. → the `SignUp` class in `apps/sampler/sampler.declare` (its
    Forms page), with `docs/guide/14-data.md` § A form beside it.
  - **A surface over time, or things dragged between places** — a schedule, a timeline, a
    board, a grid you zoom from years to a day (to pan and zoom a surface about the
    fingers — drag, pinch, trackpad, wheel — see `10-touch.md` § Pan and zoom about the
    fingers). → `apps/calendar/calendar.declare`, with
    `docs/guide/28-calendar.md` beside it as its commentary: a change of view is one
    assignment, and the screen follows it continuously, with no transition code. The
    events as a dataset class with their own rules, a drag as a class with no view, four
    springs that every cell reads, records edited in place. Its month surface is a scene
    whose geometry is mapped through those springs, which is where hand-written `x` and
    `y` belong; an ordinary page's cards and rows are a layout's job (see the drift
    check). It is <!--stat:calendar.code-->593<!--/stat--> lines of code.
  - **Status to take in at a glance, on phone and desktop alike** — conditions, a dashboard
    of instruments, a list whose rows open into pages. → `apps/weather/weather.declare` and
    its drawn instruments in `weather-art.declare`: one program in two designs, a row that
    grows into a page on one spring, swipe paging, a masonry layout of its own.
  - **Data drawn and changing, zoomed into** — charts, a map of many tiles, values
    scrubbed through time. → `apps/marketmap/marketmap.declare`: a data class that answers
    queries, a layout of its own that reshapes as a sprung value moves, zoom and drill on
    springs, drawn sparklines.
  - **Pages with addresses, or steps in a sequence** — a guide or gallery whose pages can
    be linked, a quiz or lesson where Back undoes a step. →
    `apps/birds/birds.declare`: `location.address` for the page you could hand a stranger,
    `location.waypoint` for each step, `location.reachedBy` so the page flies in only when
    followed to, links throughout, a picture that flies from its tile to its page and back.
  - **A content site** — a landing page, documents, a long article. →
    `apps/homepage/homepage.declare`: sections in one column, documents fetched as Markdown
    at their own addresses, a header and nav built from records, a narrow-screen sheet,
    embedded live programs (`live.declare`), and a long article with live figures
    (`how-it-works/article.declare`).
  - **Objects people move and resize on a surface; windows** — a canvas, a board of
    cards, a window system. → `apps/desktop/desktop.declare`, the largest program, best
    read a class at a time: windows as records whose order is their stacking, drag and
    resize, a window manager and launcher as classes with no view, menus and shortcuts
    from one set of records, other programs running in windows.
  - **Another library's widget inside your program** — a map, a video player, a code
    editor, a chart library. → a `DOMIsland` whose `source` names a module beside the
    program (`apps/docs/demos/DOMIsland.declare` and its `DOMIsland-content.js`).
    `apps/two-way/crossings.declare` shows the boundary at size — two plain-JavaScript apps,
    which its page (`index.html`) mounts by `slot`: values go down with `provides`, come
    back with `exposed(…)`, and commands cross with `post`. (`dial.declare` and
    `pulse.declare` are the other direction: Declare programs inside an HTML page.)

  Three programs are references rather than models (the sampler's `SignUp` aside, above):
  `apps/sampler` shows every library control under every theme, `apps/swatchbook` shows everything a view can look like,
  and `apps/motion` shows every kind of motion, its code on the back of each card,
  one case per card: look a control, an appearance or a motion up there to see it rendered
  and how it is spelled.

  `apps/games/` holds games, which are not typical Declare programs. Three of them,
  `asteroids`, `stargate` and `tempest`, are written to mimic the classic arcade games
  exactly, and are not models of how to write Declare. The fourth, `vortex`, is
  structured more typically.
- **The library** — every library class is written in Declare, in `library/`. Look a class
  up with `npx declare-help`, not in its source: the reference is the place for what a class
  does and takes. Read the source as a model when you write a control or a layout of your
  own (`17-your-own-views.md`).
- **Running, checking and building** — `docs/operational/`.
- **Why the language is shaped as it is** — `docs/tenets/`.

The rest of the repository — `runtime/`, `compiler/`, `kernel/`, `tools/` and the others —
is how Declare itself is built, and is not part of writing a program in it.

## What Declare handles for you

Most of what an interface needs, Declare already does, and building it again by hand
is the most common way a working program ends up wrong. Find each need here before you
build it: the guide section that teaches it, a program that does it, and names to ask
`npx declare-help` about.

| Need | Guide (`docs/guide/`) | See it in | Ask about |
|---|---|---|---|
| Arranging views; sizes that follow content; one program for phone and desktop; a view that changes with where the user is | `06-layout.md`; `04-structure.md` § A view in each of the user's places | tracker: `SimpleLayout` and `padding` throughout; sampler: `Specimen extends Card`; weather: the App's `desk: State [ applied = { !app.phone } ]` | `SimpleLayout`, `ResponsiveLayout`, `Card`, `padding`, `State` |
| Scrolling panes; views that stay put while the page scrolls, stay at the top of their section, or move with the scroll (a collapsing header, parallax); what is on screen staying still when content above it changes; a log that follows its newest line | `07-scrolling.md` | weather: `HourStrip`'s `scroller` (`scrolls = x`), the App's `pill` and `back` (`scrollBehavior = ignores`); motion: the Scrolling page (`scrollBehavior`); keeping the reader's place is the default, so the tracker's list has no code for it | `scrolls`, `scrollBehavior`, `scrollTo`, `scrollAnchor` |
| Buttons, fields, toggles; your own control, with keyboard, focus, hover and pressed built in | `08-controls.md`; `17-your-own-views.md` § View or Control | sampler: every library control; tracker: `Chip`, `Facet`, `RailStat`; calendar: `NavArrow` (each `extends Control`, with `press()`) | `Control`, `Button`, `TextInput`, `Segmented` |
| Dragging and dropping; keys, key bindings, commands from menus and buttons; keyboard shortcuts | `09-pointer-and-keyboard.md` § Dragging, § Keyboard events (§ Key bindings, § Commands: menus and buttons, § Keyboard shortcuts) | calendar: `Ev` (`onPointerDown`, `onPointerUp`) and its `Drag` class; desktop: `DeskWindow`'s `beginDrag`, and its menu bar's records, whose `key:` fields are the program's shortcuts | `onPointerDown`, `viewAt`, `keyBindings`, `Commands`, `Shortcuts`, `Keyboard` |
| Touch: a drag inside a scrolling page, press and hold; a surface panned and zoomed about the fingers (pinch, drag, wheel) | `10-touch.md` § Gesture claims, § Pan and zoom about the fingers | calendar: `Ev`'s `onHold`; tracker: `IssueRow`'s `onHold` (opens the context menu) | `claim`, `onHold` |
| Themes, dark mode, a value every descendant reads; sizes for touch | `11-paint-and-themes.md` | tracker: `class Tracker extends SanFrancisco`, the App's `look: Tracker [ appearance = … ]` and `appear: AppearanceSwitch`; sampler: the presets as instances; any view: `fill = @theme.colorSurface` | `Theme`, `@` (a provided value), `adjusted`, `SanFrancisco`, `AppearanceSwitch` |
| Text, fonts, styled runs, views inside a line, Markdown | `12-text.md` | swatchbook: the Type and Rich text sections; desktop: `ViewerWindow` (a Markdown document in a window) | `Text`, `Text.textRole`, `Font`, `Style`, `HTMLText`, `Markdown` |
| Images, video, audio | `13-media.md` | birds: `Plate`'s `pic: Image`; weather: `RowSky`'s `photo` | `Image`, `Video`, `Audio` |
| Where records live; a dataset with its own logic; a list derived from it that edits still write through; a job with no view | `14-data.md` § A Node class on a record, § Data in a whole app | tracker: the App's derived `shown: Dataset`; calendar: the App's `cal: Dataset`; desktop: `WinManager extends Node` and its `list` of window records | `Dataset`, `Dataset.contents`, `Node` |
| Data from a service: loading, failure, typed records | `14-data.md` § Where data comes from; `15-schemas.md` | tracker: `schema Issue` and `class Issues extends DataSource`; marketmap: `class Market extends DataSource` | `DataSource`, `schema` |
| Data still there at the next visit: kept in the browser, or with a Mac app; settings; a server's last answer shown at once | `14-data.md` § Data kept on the device | the guide section's two programs | `LocalStorage`, `Dataset.storage`, `DeviceStorage` |
| Records edited in place; forms; a draft saved or cancelled; refusing or tidying what is typed | `08-controls.md` § While the person is editing; `14-data.md` § Writing a record, § Editing text, and forms | tracker: `EditorCard` (`value <-> :it.title`); calendar: `DetailSection` | `<->`, `TextInput`, `ValueControl.commit`, `ValueControl.admit`, `ValueControl.commitOn` |
| A form that checks itself and sends: required fields and rules, every problem shown on submit, the first focused, a service's refusal shown on the field it names, sending once while pending; fields that start from the signed-in account; one of many chosen; money and dates written out | `14-data.md` § Editing text, and forms (§ A form, § A form with no service, § Errors shown your own way, § A form in a sheet); `08-controls.md` § Choosing one of many, § Keyboard focus; `12-text.md` (numbers, money and dates) | sampler: `SignUp`; tracker: `EditorCard` | `Form`, `Field`, `TextInput.required`, `validate`, `Form.source`, `Form.method.refusedWith`, `ValueControl`, `RadioGroup`, `Combobox`, `globals` (for `Intl`) |
| An app of several screens: each built on the first visit to it | `04-structure.md`; `05-run-and-check.md` § Keeping a program fast | sampler: `grid`, `formsPage` and the other pages (`visible = { app.page == "forms" }`, `buildWhenShown = true`) | `buildWhenShown`, `exists` |
| A long list: only the rows near the screen built, rows of different heights and kinds, a heading between records | `16-collections.md` | tracker: the App's `ListRow [ … virtualize = true, classFor = { … } ]` over `GroupRow` and `IssueRow`; desktop: the App's `wins` (a class per kind of window) | `virtualize`, `classFor`, `rowIndex`, `exists` |
| Drawing what attributes can't express: a gauge, a chart, an icon | `17-your-own-views.md` § Custom drawing, § Icons | weather (`weather-art.declare`): `WindDial`, `PressureGauge`; marketmap: `StageTile`'s sparkline | `draw`, `DrawContext`, `Icon` |
| A layout of your own | `17-your-own-views.md` § Writing a layout | weather (`weather-art.declare`): `MasonryLayout`; marketmap: `MarketLayout` | `Layout`, `place` |
| Anything that opens over the interface — a menu, a context menu, a popover, a dialog, a sheet, a toast — closing when it should, holding focus and keys while open, staying with its window | `18-overlays.md` | tracker: the App's `sortMenu`, `facetMenu`, `ctx: ContextMenu` and its undo `Toast`; sampler: the Overlays page, every kind opened from a card; desktop: a Files window's row menu, which opens in the window's layer | `Menu`, `ContextMenu`, `Popover`, `Dialog`, `Sheet`, `Toast`, `Window` |
| A screen reader and the keyboard alone: names for what shows none, your own drawn control's role, a sheet, board or grid of your own, announcements; what a field holds, for autofill and a phone's keyboard | `19-accessibility.md` (§ Your own controls, for a sheet, board or grid); `08-controls.md` § Text fields | tracker: its icon buttons' `accessibilityLabel`; library: `Toast` (`Accessibility.announce`), `Slider`'s role contract | `accessibilityLabel`, `accessibilityRole`, `Accessibility`, `TextInput.purpose` |
| Addresses, back and forward, deep links | `20-urls.md` | birds: the App's `location` (its `address`, `waypoint`, `reachedBy`) and what derives from them | `Location`, `History` |
| Motion that can be interrupted and redirected; a view carried in and out as it appears and goes | `22-motion.md` | tracker: `ListRow`'s height spring; calendar: `DetailSection`'s spring; desktop: `DockIcon`'s `magSpring`; motion: every card, with its recipe in `23-animated-arrangements.md` | `Spring`, `exitAnimation`, `Momentum` |
| Clocks, a later call, one action when something changes | `21-time.md` | calendar: the App's `clock: Time [ tick = day ]`; tracker: `Toast` (`afterDelay`), the App's `trackChanges` and `onChange` | `Time`, `afterDelay`, `onChange` |
| A whole arrangement moving from one view to another; one view becoming the next | `23-animated-arrangements.md` | calendar: the App's four springs (`c0`, `r0`, `nc`, `nr`) that every cell reads; weather: `CityView`, carried by one spring (`openT`); marketmap: the App's `flight` and `zoomer`; motion: the Layouts and Flying pages | `Spring`, `glides`, `matchKey` |
| Another program inside yours; web content inside yours; yours inside a page | `25-embedding.md` | desktop: `AppWindow`'s `island: AppIsland`; two-way: `crossings` — values go down with `provides`, come back up with the method `exposed(…)` (what the tenant `exposes`), and commands cross with `post` | `AppIsland`, `DOMIsland`, `DOMIsland.source`, `Island`, `provides`, `exposes`, `Island.exposed` |

The rows follow the guide's order. For anything else, each chapter opens with a `# ` title
that says what it covers.

## Drift check — before you write, and again once it works

A program can work and still be written in another framework's shape, which makes it
harder to change. Each of these means it has drifted; the guide section in parentheses
shows the Declare form.

- **A long `script` block.** Script is for pure helper functions and glue to a host or
  library API, and many programs have none. A long block usually means the program is being
  written in script rather than in Declare: data, state and logic belong in the tree as
  datasets, attributes, constraints and methods — on the App, or in a `Dataset` or `Node`
  subclass (`declare.md` §4). Two tells: color or font constants (a theme's job), and script
  that places views or times motion (constraints and springs). (`04-structure.md` § What
  script is for; `11-paint-and-themes.md` § Themes; `22-motion.md`)
- **Styling beside the theme.** Colors, shadows or sizes written into views, or a theme
  class with settings of its own (`hover`, `danger`, `cardColor`) beside the roles that already
  mean them (`colorControlHovered`, `colorError`, `colorSurface`): the library's controls and the
  modes read the roles, so the two drift apart. (`11-paint-and-themes.md` § A theme of your own,
  and its appendix)
- **Rebuilding what Declare does** — row heights measured by hand, a scroll position
  saved and restored, a window of rows computed from the scroll offset, a list's records
  copied into a second list only to put a heading over each section (the heading belongs
  to the row that starts one; a group row the reader collapses is a kind of record of its
  own). Each is already done for you.
  (`16-collections.md`; `07-scrolling.md` § Keeping the reader's place)
- **`as any` on your own data** — a cast to quiet the checker. Give that dataset a `schema`
  instead, and its values arrive typed. (`15-schemas.md`)
- **A flag set when data arrives** (`booted = true` in a callback) — derive it:
  `ready: boolean = { app.src.loaded }`. (`14-data.md` § Where data comes from)
- **Polling** — a `Time` firing every second to act every five, or a value recomputed on a
  timer that a constraint would recompute when its inputs change. Give the `Time` its
  period (`tick = 5000`) and let a constraint read what it depends on; per-frame work is for
  animation and physics. (`21-time.md`; `03-constraints.md`)
- **A list built by a loop** where a `datapath` ending in `[]` would replicate it. (One view
  created when the user asks for it, with `createView`, is fine.) (`14-data.md` § Datasets,
  cursors and paths)
- **Design written as records**: a fixed set of unlike parts kept in a `Dataset`, with a `kind`
  that a lookup turns into colors or behavior. Write them out, a class for each kind.
  (`16-collections.md`)
- **Many controls together, each a Tab stop.** `focusScope = stop` on what holds them makes one Tab
  stop, and the arrows move within it. (`08-controls.md` § Keyboard focus)
- **Every kind of record in one row, the others hidden** (`visible = { :kind == … }`) — each
  kind is its own class, picked by `classFor`. (`16-collections.md` § Records of different
  kinds)
- **Something a person presses, built from a `View` with pointer handlers** — it is a
  control: use the library's, or subclass `Control` and put the action in `press()`;
  keyboard, focus and pressed and hover states come with it. (`08-controls.md`;
  `17-your-own-views.md` § View or Control)
- **Hit-testing by hand** — a press's coordinates compared against your own records'
  geometry to find which thing was pressed. (Reading a position along one drawing, a chart
  scrubbed across, is not this.) The things on a surface are views, and each takes its
  own presses: an ellipse or any other outline through its `clip` path (a press outside the
  path goes to what is beneath), a line as a thin view rotated along it. `viewAt` answers
  what is under a point by the same walk the pointer takes. (`09-pointer-and-keyboard.md` §
  Finding what is under the pointer)
- **An overlay built by hand** — a full-window view with a scrim, shown by a flag; a panel
  positioned from a snapshot of its anchor, with its own flip and clamp; an empty `onClick`
  to stop presses falling through; Esc handled as a chain of checks in a `KeyListener` member. A
  full-window view with a scrim is a `Dialog` or a `Sheet`; a panel at a control is a
  `Popover` or a `Menu`, opened with `openFor`. Each closes itself on Esc and on a press past
  it, holds back what is behind it as its kind should, keeps Tab inside while open, and
  animates out before it goes. (`18-overlays.md`)
- **Keys as a chain of tests** in a `KeyListener` member — `if (e.meta && e.key == "s")`. A key a
  view answers is a `keyBindings` record on that view (on the App for the whole program), and
  a command a menu or button also runs is a `command:` on it. A key walks from the focused
  view outward to the App and the nearest binding takes it, so a binding gets a label a panel
  can list, stays out of a text field's typing, comes after a focused control's own keys, and
  stands down while an overlay is open. Bindings are for commands: where many characters
  mean much the same thing, one `onKeyDown` on the focused views' class does it. (`09-pointer-and-keyboard.md` § Keyboard events)
- **Placing everything by hand.** A page's cards, rows and insets are a layout's job; `x` and
  `y` are for a diagram's scene or an overlay. Four tells: a container whose height is
  arithmetic over its children (it sizes from its content);
  `x = { (parent.width - this.width) / 2 }`, which is `x = center`; equal widths by
  arithmetic, `width = { (parent.width - 24) / 4 }`, which is `flexes = true` on each; and
  `width = { app.wide ? parent.width - 280 : parent.width }` with its like on several
  siblings, which is one layout that divides the room: `ResponsiveLayout` when its plans
  say the arrangement, else one of your own.
  (`06-layout.md`)
- **A method per control that only passes the press on** — `picked() { }` declared on the
  class, `press() { this.picked() }`, the use site overriding `picked`. The use site overrides
  `press()` itself (a `Button`'s action slot is `onClick`). (`04-structure.md` § Reaching other parts of the tree)

## Checking

A request says, or implies, how sure it wants you to be. Read that first. Then establish each
bar the level holds, however you choose; the tools below are how Declare answers each one.
When the request says nothing, work to **standard**.

**The levels.** Each one holds the bars of the one before it.

- **Light**: it builds and starts, and the automatic checks pass. For a sketch, a spike, or
  "a quick pass is fine".
- **Standard**: what the request asks for works, at each size it is used at, and so does
  every screen a person reaches using it.
- **Deeper**: it holds up the way a person will treat it. A long list scrolls from end to
  end and by its scrollbar, the window resizes, and dark mode and touch work. Every screen
  is named for a screen reader, and Tab moves in reading order. When the request asks for
  care or finish.

**What answers each bar.** In a fresh checkout, run `npm install` once first. The runtime
and compiler come built.

| Bar | What answers it |
|---|---|
| Builds, starts, no layout faults on the first screen | `npx declare-verify app.declare` (`--phone`, `--tablet`, or any of `--phone --tablet --desktop` for each). It checks syntax, names and types, boots the program in a browser, and reports what it can see wrong: a child spilling out of a box sized by its content, text past its box or the window, a target too small for a finger, a control with no name, Tab out of reading order. A program that never finishes is stopped, with its line quoted. Each error names its fix. It lists the classes the boot never built, which it could not check. |
| A value or a place, without a picture | `--read app.list.height --outline app.sheet` on the same call: a value, and every view under a path with its place and size, as text. |
| How it looks | `npx declare-look app.declare --shot out.png` (`--phone`, `--dark`, `--touch`). It can click, drag, hold, pinch, scroll, type and press keys first, in the order you write them, then picture the window or one view (`--shot-of`). Paint, fonts and real text exist only in a browser, so a look is the only answer to "does it look right". |
| A flow works | an assert script, `npx declare-verify app.declare --assert flow.mjs` (`docs/operational/verify.md`). `drive` presses, types and waits as a person does; `expect` checks what is shown and what was sent (`expect.request`). A view is found by its path, by what it says (`app.form."Pay $40.00"`), or with Playwright's locators by role and name. Each screen the script stops on gets the same layout checks as the first. End each flow by expecting what it should have done. Keep the scripts, so the bar can be established again after a change. Don't build a browser harness of your own. |
| It holds up in use | the deeper bars are flows too: drive the scroll, the thumb drag, the resize, dark mode and touch in a script, or check them in a look. |
| A person can try it | `npm start` serves a program at its file's path, at the address it prints (`my-apps/app.declare` at `http://127.0.0.1:8200/my-apps/app.declare` when 8200 is free). Start it before you give anyone the address. |

**Scratch.** A shot, a probe, a log, anything written only to check, goes in
`declare-cache/tmp/agent/` (make it if it is not there yet): the folder beside the Declare
install that its own tools write in. Git ignores it. Whatever sits there unused for a week
is removed the next time a Declare tool runs. Not `/tmp` or the system's temp folder. The
scripts that establish a bar are not scratch: they stay with the program.

**When a bar fails and the reason isn't plain**, the running program can say why: why a
value is what it is, which view is under a point, where a value came from
(`05-run-and-check.md` § Debugging a running program; `docs/operational/introspection.md`).
When it is slow: `npx declare-profile app.declare --scenario <script.mjs>`
(`docs/operational/profile.md`); `expect.budget` holds a script to it.

**When you hand it over**, say which level you worked to and how you established each bar.
