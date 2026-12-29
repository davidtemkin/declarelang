# `verify` — the checking CLI

`verify` checks a program by climbing a ladder of rungs, cheapest first, stopping at the first
failure. The concept is [Running and checking a program](declare-docs:guide:run-and-check); this page is the command.

```bash
npx declare-verify app.declare
```

## The rungs

| # | rung | catches | needs |
|---|---|---|---|
| 1 | structure | parse errors | — |
| 2 | resolution | unresolved names, tags, datapaths | — |
| 3 | analysis | type errors, constraint reads without a known target | — |
| 4 | boot | fails to construct or settle, or never settles; notes a control nobody can reach, a child spilling out of a box sized by its content, text running past its box, the view it sits in, or the window, a control's own words cut short, a target too small for a finger | — |
| 5 | behavior | drive/expect mismatch; notes rung 4's layout findings wherever the script settles | `--assert <script.mjs>` |
| 6 | visual | mismatch against named baselines; notes rung 4's layout findings in each state | `--states <script.mjs>` `--baselines <dir>` |

Rungs 1–3 read the program and need nothing else. Rung 4 **boots** it, in the Chrome the
tools keep running between calls (a page of its own each time, so it costs about a second):
in a laptop's window (1280×800) — or, with `--phone`, a phone's held upright (390×844,
touch), with `--tablet`, a tablet's on its side (1180×820, touch), and with any of
`--phone --tablet --desktop` together, each of them; `--size WxH [--touch]` names any other. It
hands each `DataSource` with a `schema` a sample of it, and notes what it can see wrong in
the layout: a control outside a view which clips and does not scroll, or above a pane's
origin; a child spilling out of a box sized by its content because its own size is taken
from that box; text that runs past its box, out of the view it sits in (one with a ground of its own, or onto a neighbor), or past the window's edge; a control's label that the program wrote, cut short with an ellipsis (a label showing data, such as a record's title, may be cut, and isn't said; the program's words are its string literals, so words it loads as data, a table of translations among them, or builds as it runs aren't checked); on the phone,
controls smaller than 44 × 44. It lists the program's classes the boot never built —
screens that appear only after data or a change of state — which it could not check.
Rungs 5 and 6 run the app in the same Chrome, drive it with real input, and assert through
the [introspection bridge](declare-docs:operational:introspection) with motion made
deterministic by the driven clock.

Where no Chrome can be found (or with `DECLARE_HEADLESS_BOOT=1`), rung 4 boots in Node
instead: the layout is the runtime's own, but text is measured by a stand-in, so the
checks that rest on text do not run — the run says so.

On a Mac the tools run Chrome for Testing when it is installed, and your own Chrome only
when it is not: a headless copy of your own Chrome counts, to macOS, as the app you use, so
with your windows closed the Dock, ⌘N and Quit can reach a copy that has no window to show.
Install it once with `npx @puppeteer/browsers install chrome@stable --path ~/.cache/puppeteer`.
`PUPPETEER_EXECUTABLE_PATH` names any other Chrome.

**A program that never finishes** — a loop whose exit never comes, as it boots or under a
click a script makes — is stopped at any browser rung once its page has gone the budget
(`--boot-budget`, 15 s) without answering, and the line it was running is quoted:

```
R5 ✗ behavior
     during click app.go: the program stopped answering for 15 s — something it ran does not finish (…)
       it was running  {  let s = ""; while (s != "ready") { app.n = app.n + 1 }  }
```

**A script step that never finishes** while the page goes on answering is the other kind: a
`page.evaluate` waiting on a promise nothing resolves (a database open that an older
version blocks, a request with no answer, an event that never fires). It is stopped at twice
the budget, and the script line that asked is named, with what it was evaluating:

```
R5 ✗ behavior
     checks/flow.mjs:42: an evaluate in the page has not finished in 30 s, though the page answers — it is waiting on something that never comes (…)
       evaluating: () => new Promise((ok) => { const r = indexedDB.open("pagemap", 3); r.onsuccess = ok })
       the step before it: click "Create account"
```

A clean run ends with a count — `clean through R4 (351 of 460 constraints statically
wired)`. It says how many constraints the compiler wired ahead of time; the rest find their
reads as they run, which is correct and costs a little at run time. It is information, not
a task: a program with a lower count is not wrong.

## Flags

| flag | effect |
|---|---|
| `--rung=N` | stop after rung N (default 6) |
| `--json` | machine-readable result (used by the eval harness and editors) |
| `--assert <script.mjs>` | the drive/expect script for rung 5 |
| `--fixtures <dir>` | data fixtures the app consumes |
| `--states <script.mjs>` · `--baselines <dir>` | rung-6 named states and their baseline images (default: `baselines/` beside the states script) |
| `--bless` | write current renders as the baselines |
| `--wrap` | wrap a bare `class … extends` in a probe app, so a library class verifies standalone |
| `--boot-budget=ms` | how long a page may go without answering before the program is stopped and its line quoted, at rungs 4–6 (default 15000); a script's evaluate may wait twice this |
| `--samples` | print the sample each `DataSource` was handed at rung 4 |
| `--size WxH` · `--touch` | boot rung 4 in that window only (a touch device with `--touch`) |
| `--read PATH.ATTR` | print a value from the booted program; repeatable |
| `--outline [PATH]` | print every view under PATH (the App by default) with its place and size, as indented text — "is it where I meant?" without a picture |
| `--semantics [PATH]` | print what a screen reader is given, from the booted program |
| `--no-boot` | skip rung 4 and go to the browser rungs (`declare-look` does) |
| `--url <address>` | rung 5 drives the app where it is served — a dev server's address — instead of a copy hosted for the check: its own origin, its own service |
| `--only <file>` | verify the whole program, print only the diagnostics positioned in that one file (an include, by the path you would write it). The others are counted, and still fail the rung |

Positions name their file: an error in the program file reads `(line 12, col 7)`;
one in an included file reads `(rooms/pulse.declare:118:23)` — relative to the
program's directory, editor-clickable. An include-only file (classes, no `App`) is not
a program: `verify` says so and points at `--only` and `--wrap` rather than parsing it
to `eof`.

## What a rung cannot see

A rung passing means *that rung* found nothing. Rung 4 boots the program and looks at it,
but presses nothing: input routing, a screen reached only after a press, and anything that
only exists in a bundled or minified build are invisible to it — a transparent view
swallowing presses, or a class name minified out from under code that compared it, both
settle cleanly at rung 4. A rung-5 script that drives the program there is the check for
those, and when a bug survives every rung, the next question is a live page, not a re-run.

**Rungs 5 and 6 ask rung 4's layout questions where they drive.** Wherever a script lets
the program come to rest — `drive.settleMotion()`, `drive.settleData()`, its end — and in
each named state, the program is asked what the boot was: a target too small for a finger
(on a touch device), a control another view takes the presses of, text or a child running
past its box. A finding is a `layout` line naming where it was seen (`after tap app.go:`,
`in state 'open':`) and the views by path; a view already reported is not reported again.
What an open overlay or pinned chrome lies over is behind it by design, and not reported.
The verdict also names the program's own classes built nowhere — at boot or in any state a
script reached — so never checked: a screen no script visits is a screen nothing looked at. The tiers and their blind spots are tabulated in
[Introspection](declare-docs:operational:introspection).

## Looking at it, in one call

The usual check — open the program at a size, use it a little, read some values, take a
picture — needs no script:

```bash
npx declare-look app.declare --size 390x844 --touch --dark \
    --click app.toolbar.add --type "Buy milk" --key Enter \
    --wheel app.list 600 --read app.list.scrollY --shot phone.png
```

To look at the app **where it is served** — the dev server's page, with its own address,
cookies and service — give its address instead of (or as well as) the file:
`npx declare-look --url http://127.0.0.1:8200/my-apps/shop/shop.declare --shot served.png`.
Every action works the same there; no browser script of your own is needed.

**What the app does as it loads.** A look normally starts once the app has arrived, with
whatever it set moving run to rest. `--from-start` looks from the first frame instead: it
lets the program's time pass in 50 ms steps until nothing moves, and says what moved — each
view's place, size, opacity and text, from what to what, over which milliseconds:

```bash
npx declare-look app.declare --from-start
# from the start, 2 changes over 1050 ms:
#   app.stats.total.text: "0" → "128", 0–400 ms
#   app.card.y: 140 → 100, 0–650 ms
```

`--filmstrip DIR` saves a picture at each step as well. An assert script starts the same way
with `export const fromStart = true`.

The actions — `--click PATH`, `--dblclick PATH [X,Y]`, `--click-at PATH X,Y` (a point inside it, from its top-left: a
step of a drawn scale), `--drag PATH DX,DY`, a drag a step at a time — `--press PATH [X,Y]`,
`--move DX,DY`, `--release`, with `--shot` and `--read` between them seeing it in progress —
`--wheel PATH DY`, `--pinch PATH SCALE` (two
fingers spread to SCALE, or drawn together below 1), `--type TEXT`,
`--key NAME`, `--wait MS` (the program's time), `--wait-real MS` (real time, for what arrives on the world's clock), `--read PATH.ATTR` (printed as `path.attr = value`; any property
past the view reads too, `app.col.childViews.length`), `--call 'PATH.METHOD(ARGS)'`
(arguments as JSON) and `--set PATH.ATTR=VALUE` to set up a state, and `--shot FILE` — run
in the order written, and each may repeat; a run that goes well prints only what it was asked
for; `--console` prints what the
page writes to its console, and `--help` says it all with examples. It runs as rung 5 — the
same browser and reporting. Motion is run to rest once the page opens and after each action,
so a read or a picture shows where things land rather than a spring mid-flight;
`--no-settle` takes them as they are. A run ends by closing the page as a person closes a tab
at once: the page is told it is leaving (`pagehide`), a "Leave site?" is answered by leaving,
and work the program had only scheduled for later is lost, as it would be; `--wait MS` first is
a person who pauses. A picture shows no scrollbars, as on a Mac or a phone;
`--scrollbars` draws the classic ones. Anything more (polling a live feed, a check to keep)
is an assert script, below — and it stays behind as a test.

## Writing an assert script

`--assert` takes a module whose default export receives `{ drive, expect, page }` (throw to
fail the rung). Everything a check of a flow needs is in them, and there is no reason to
build a browser harness of your own. `drive` and `expect` work by view path (below). `page`
is the page the app is loaded in, with Playwright's locators on it, and `expect` also takes
a locator as Playwright's does:

- **finding:** `getByRole(role, { name, exact, checked, pressed, expanded, selected, level })`,
  `getByLabel`, `getByText`, `getByPlaceholder`, `getByAltText`, `getByTitle`, `getByTestId`,
  `locator(css)` — on the page or on a locator, to look inside it
  (`page.getByRole("dialog").getByRole("button", { name: "Sign in" })`); `filter({ hasText,
  has })`, `first()`, `last()`, `nth(i)`, `count()`, `all()`. Roles and names are Chrome's
  own, as a screen reader is given them; strict when two match. `getByLabel` finds a field by what labels
  it — a `Field`'s caption, an `accessibilityLabel`; a control whose own `label` is its words
  (a `Checkbox`, a `Switch`, a `Radio`, a `Button`) is named by them, and found by role:
  `getByRole("checkbox", { name: "Show password" })`. `getByText` finds words a person sees;
  what the program only says aloud (`Accessibility.announce`) is not among them —
  `expect.announced` checks that.
- **acting:** `click`, `dblclick`, `tap`, `hover`, `fill`, `clear`, `pressSequentially`
  (`type`), `press`, `check`, `uncheck`, `setChecked`, `focus`, `blur`, `selectOption` (a
  `<select>`), `scrollIntoViewIfNeeded` — through the driver: a real press (a finger on a
  touch device), then the program settles, as after a `drive` verb. As the driver's own, a
  press waits for a still target and refuses a point another element covers, naming it
  (`force: true` presses there anyway); unlike the driver's, a locator brings its element
  into view by scrolling it there, not by a swipe. The typing verbs (`fill`, `clear`,
  `pressSequentially`, `press`) reach their field the same way first, so a field a person
  could not get to — below the window in a pane that does not scroll, or under another view —
  is said rather than typed into; `focus` alone does not, as Tab can focus what is out of sight. `click` takes `button`, `clickCount`,
  `modifiers`, `position`, `force` and `trial`; an option it can't honor is refused, never
  ignored. `page.click(css)` and the other selector forms are the same.
- **reading:** `isVisible`, `isHidden`, `isEnabled`, `isDisabled`, `isChecked`, `isEditable`,
  `innerText`, `textContent`, `inputValue`, `getAttribute`, `allInnerTexts`,
  `allTextContents`, `boundingBox`, `evaluate`, `evaluateAll`, `waitFor`, `screenshot`.
- **asserting:** `expect(locator)` `.toBeVisible`, `toBeHidden`, `toBeEnabled`,
  `toBeDisabled`, `toBeChecked`, `toBeFocused`, `toBeEditable`, `toHaveText`,
  `toContainText`, `toHaveValue`, `toHaveAttribute`, `toHaveCount`, `toHaveAccessibleName`,
  each with `.not`, retrying for up to 5 s of real time; `expect(page)` `.toHaveURL`,
  `toHaveTitle`; `expect(value)` the plain matchers (`toBe`, `toEqual`, `toContain`, …).

A Playwright call that is not here fails naming what to write instead. The rest of `page` is
Puppeteer's, for the rare question none of these asks — a computed style, what holds the
browser's focus; `declare-look --js` is the same door for a one-off question.
Its scrollbars are real ones, the classic bar Windows and Linux draw, so a script can grab a
thumb with the page's mouse and drag it as a person would.

**A live service remembers.** A script that talks to a running service changes it: the seats
it bought are sold the next time it runs, and a script that picks a fixed seat then fails for
reasons that are not the program's. Write a script to take what is available now, reset the
service if it offers a way, or answer from files with `--fixtures <dir>`. A run reports the writes
it sent, and a run that fails after earlier runs wrote to the same service says so.

A script runs in the laptop window rung 4 boots in (1280×800) by default. To run it on another device, export one:
`export const device = { width: 390, height: 844, touch: true }` — the app loads once, on it.
`drive` and `expect` drive the app by **view path**, never by DOM selector. A path names
members (`app.toolbar.add`), a replicated row by its index among the views (`app.list.3`: the fourth view, whatever else the list holds; in a virtualized list only the rows near the screen are built, in data order, so `.0` is the first of those, not record 0 — name such a row by what it says; an index
also reaches a library control's unnamed parts, `app.range.0.1` the second view inside the
first; the index counts views in paint order, so a `raise()` moves the view it names), or a view by what
it says — its label, accessible name or text (`app.tabs.Settings`, quoted when it holds a dot
or a space: `app.menu."Save As…"`). Such a step names one view, as a strict locator does: two
that say it alike (a field and a button both "Count") fail, naming both. A press is a person's: a view below the fold is scrolled
into sight first, and a press on a view something else covers fails, naming what it would
have reached, rather than landing elsewhere in silence.

```js
export default async ({ drive, expect }) => {
  await drive.click("app.dock.row.calIcon");
  await drive.settleMotion();
  await expect.visible("app.wins.0");
  await expect.approx("app.dock.row.calIcon", "width", 72, 1);
};
```

**Time in a check is the check's.** The program has one time, and only the script moves it:
its motion, its timers (`afterDelay`, a tooltip's wait, a press-and-hold's half second), `Time`,
and the `Date` it reads all stand still between steps. `drive.wait(ms)` moves them by exactly
`ms`, a frame at a time, **without waiting `ms` of real time** (a 6-second wait takes a fraction
of a second), and `drive.settleMotion()` runs motion to rest, carrying the timers with it.
Time between inputs is the script's too: two presses inside the platform's window are a
double-click (`drive.dblclick(path)` makes one), and `drive.click`, `drive.wait(600)`,
`drive.click` are two clicks.

What the **world** does runs on real time, and a step waits for it: a native scroll's glide,
the visibility the browser reports after it, a request's answer. A step ends once those have
landed, so held time never misses what the world delivered. A script starts the same way,
once the app has arrived: its requests answered (a `DataSource` that fetches on its own has
loaded) and its opening motion run, so it needs no opening wait. A service whose own schedule
sends a message in six seconds, a socket's timed frames, or anything measured over real
frames is waited for with `drive.waitReal(ms)`: the program runs **live** with the world for
`ms`, its motion on real frames and its time keeping pace, and is held again after. Holding
the mouse down for 800 ms of real time fires no hold; `drive.hold(path, 800)` does. What a
press hands to the next frame (`afterDelay(0, …)`: a `Menu` passing on its choice) has run
before the next step, as it has for a person. A failed `expect` says when timers are still
waiting, and `drive.wait(ms)` is what runs them. When the script ends, the page is closed as a
person closes a tab at once: told it is leaving, so a program that saves on leave keeps its
work, and one that only scheduled a save loses it, as a person's would.

**On a touch device the press is a finger.** After `drive.device({ …, touch: true })` (or
`declare-look --touch`, or a state's `touch: true`), every `click`, `clickAt`, `drag` and
`hold` sends touch events: there is no hover, a drag inside a scrolling pane scrolls it
unless the view claims the gesture, and a tap is what a finger's tap is. A mouse in a
phone-sized window is not a phone, and a check made with one passes what a finger fails.
A finger is also not a point: a browser moves a tap onto a control within a finger's reach,
so a tap a few pixels from a pinned button is the button's. A press whose point another
control covers — or, on touch, sits within a finger's width of — is refused, naming that
control, rather than made. It is asked as a real press is routed: a view that takes no
presses (no handler, link, tip or scroll axis) is not in the way, so a row's box over the
controls it holds blocks nothing. And a press waits for its target to hold still — a view
still moving (a native smooth scroll, a scroll landing a frame late) is pressed where it
comes to rest, and one that never settles is said.

**A view out of reach is scrolled to as a person scrolls to it.** A press on a view off the
window, below its pane's fold, or under a bar pinned to the window's foot first swipes —
a finger on a touch device, the wheel otherwise — through the browser's own gesture
input, so the page scrolls natively and asynchronously, as it does for a hand. The swipe
starts where the pane meant is under the finger (on the page, not on a list inside
it); after each one the driver waits until the platform says the scroll is over, then
looks again. A view no swipe brings in is said with what the swipes did. Nothing writes a
scroll offset or asks the program to scroll. (The platform's own processes, such as the
user's scroll coming to rest, keep real time; only the program's time is the driver's.)

| call | what it does |
|---|---|
| `drive.click(path, { modifiers?, button? })`, `drive.drag(path, dx, dy)`, `drive.wheel(path, dy, dx?)` | a press, a drag, a wheel turn on the view, as a person makes them — a click with keys held (`modifiers: ["Shift"]`) or another button (`button: "right"`) |
| `drive.hover(path)` | the pointer brought over the view and left there — what `hovered` answers |
| `drive.press(path, x?, y?)`, `drive.moveBy(dx, dy)`, `drive.release()` | a drag a step at a time: the pointer goes down on the view (at a point inside it, else its center) and stays down while `moveBy` moves it, so `expect` and pictures can look at the drag in progress — the ghost, the target lit — before `release` drops it |
| `drive.clickAt(path, x, y, { modifiers?, button? })`, `drive.hold(path, ms?)` | a press at a point inside the view (from its top-left), with keys held and buttons as `click`'s; a press held `ms` (default 600) of the program's time, then released — what `onHold` answers; `drive.hold(path, ms, { thenDrag: [dx, dy] })` carries it before letting go, the hold that picks a thing up and moves it (on a touch device, a finger, which a plain `drag` inside a pane hands to the scroll) |
| `drive.dblclick(path, x?, y?)` | a double-click (a double tap on a touch device) on the view, or at a point inside it — what `onDoubleClick` answers |
| `drive.pinch(path, scale)` | a pinch about the view's center to `scale`: two fingers on a touch device (`onPinch…` runs), a trackpad pinch otherwise (`onWheel` runs with `e.pinch`) |
| `drive.profile(async () => { … }, { why?, drawings?, samples?, functions?, save? })`, `drive.profileFromBoot({ itemize?, why?, samples?, functions?, save? })`, `drive.profileReport()` | where all the time went meanwhile, by whose it was; a timeline of turns and requests; what the program did, in its own terms — what caused each turn and what it led to, what was built, what its drawings cost the GPU — and the time each frame took to reach the screen ([Profiling](declare-docs:operational:profile)): `{ report, text, frames, time }` |
| `drive.traceInput(async () => { … })` | the gestures inside it, and what the platform did with them, read from Chrome's own trace: `{ platformScrollUpdates, waitedOnPage }` — scroll updates the browser handled itself, on its own thread and time (a swipe the page let it have), and input events that first waited for the page's main thread. A scroll the program sets counts none. Observation only: nothing is slowed or changed |
| `drive.reveal(path)` | the view swiped into sight, as above, and nothing pressed — for a picture or a read of something below the fold. To jump instead, the program's own scroll: `page.evaluate(() => window.__declare.find("app").scrollTo(y))` — `window.scrollTo` moves the browser's page, which on a touch device is not the App's pane |
| `drive.device({ width, height, touch })` | the page becomes that device and the app loads again on it — a phone is `{ width: 390, height: 844, touch: true }` (to start on it, export `device` instead) |
| `drive.requests()` | the requests the page has sent so far — the program's data sources and streams, and a `fetch` the script makes itself from `page.evaluate` (not the page's own files): `{ method, url, path, body, headers, status }` each, the body parsed when it is JSON, `headers` the ones the program set (an `Authorization`, a `Content-Type`), not the browser's own |
| `expect.budget(profile, { runsPerTurn?, built?, builtPerTurn?, reranForNothing?, turnMs?, frameMs?, settled? })` | a profile (`drive.profile`'s answer) within limits: counts hold on every machine, times on the one they were set on — failing, it names each limit passed and what spent it |
| `expect.request(method, path, { count?, body? })` | the program sent that request: `path` a prefix or a RegExp, `count` how many times, `body` the fields it must carry — failing, it lists what was sent |
| `drive.key(name)`, `drive.type(text)`, `drive.tab(n?)` | keys, to whatever has the focus; a chord is written with `+` as a person names it — `"Shift+Tab"`, `"Cmd+Z"`, `"Option+ArrowLeft"`, `"Mod+S"` (⌘ on a Mac, Ctrl elsewhere) — and a Mac's editing chords (⌘C, ⌥⌫, ⌘←…) do what they do on a Mac. `page.keyboard.press` and a locator's `press` take the same names |
| `drive.selectAll(path)` | focus the text field and select everything in it, as select-all does before typing over a value |
| `drive.set(path, attr, value)` | an assignment, as a handler's write |
| `drive.call(path, method, …args)` | a method called on the node, its result returned — for testing the model's rules directly (`drive.call("app.field", "lay", 20)`). It goes around the controls, so it never stands in for what a person does: test the app by pressing what they press |
| `drive.hold({ method?, path })` | every request that matches — `path` a prefix of its path, or a RegExp over the URL — waits, unsent, until the script lets it go: `const h = await drive.hold({ method: "POST", path: "/api/orders" })`, then look at what the program shows while it waits ("Sending…", a disabled button), then `await h.release()`. `h.count` is how many are held |
| `drive.read(path)` | a value, as `--read` gives it — `await drive.read("app.list.height")`: the attribute after the last dot, on the view the rest names; a view comes back as its class's name |
| `drive.wait(ms)` | exactly `ms` of the program's time, run frame by frame — not `ms` of real time; what the program asked for in the meantime (a request, a frame) is waited for as it lands |
| `drive.waitReal(ms)` | the program runs **live** for `ms` of real time, its motion on real frames and its own time keeping pace, then is held again — for what runs on the world's clock: a service's timed messages, a socket's schedule, anything measured over real frames. A check starts once the app has arrived (its first data in), so it needs no opening wait: `waitReal` is for real-time events |
| `drive.settleMotion(maxMs?)` | motion run to rest, frame by frame; loops that never end (`repeat = { Infinity }`, a `Time`) do not hold it |
| `drive.settleData()` | the network gone quiet |
| `drive.download(fn, { timeout? })` | runs `fn` — the press that saves a file — and answers the file the program gave the person, `{ name, size, text }`; a press that saves nothing within `timeout` ms (default 5000) is said |
| `drive.chooseFiles(files, fn)` | runs `fn` — the press that opens a file dialog — and chooses `files` in it, each a path or `{ name, text }` made up in the script |
| `expect.attr(path, attr, expected)`, `expect.approx(path, attr, expected, tol?)`, `expect.text(path, contains)` (the view's text, or a row's or card's: all its visible descendants' together, rich text included), `expect.visible(path)` (on screen: its own `visible` and every view's above it, with a size — failing, it names what hides it; a view still playing its `exitAnimation` is on screen, though its `visible` reads false), `expect.hidden(path)` (gone from the screen, its exit over; a path that names nothing fails, unless the script found a view there earlier: it is gone, which is hidden), `expect.exists(path)`, `expect.count(path, kind, n)`, `expect.equal(a, b)` | assertions: each fails the rung with what it found |
| `expect.announced(contains)` | the program said something containing `contains` through `Accessibility.announce` (the latest 20 since the page loaded) — failing, it lists what was said |
| `expect.explain(path, attr)` | why an attribute holds its value — an assertion about structure, not a number |
| `expect.traceStart(n?)`, `expect.trace()`, `expect.traceText()` | the runtime's own record of what it did |

`page` is there for anything else — a value read now to compare with one read later is
`await page.evaluate(() => window.__declare.find("app").count)`. More on `explain()` and the trace is in
[Introspection](declare-docs:operational:introspection).

## Writing a states script

`--states` takes a module whose default export is an **array of named states** —
each one page-state to capture and compare against its baseline. The full key
vocabulary (anything else warns and is ignored — `width`/`height` at the top
level is the classic mistake; they belong inside `viewport`):

| key | shape | what it does |
|---|---|---|
| `name` | `string` | the baseline's file name — stable across runs |
| `viewport` | `{ width, height }` | the captured window, in CSS pixels |
| `clock` | ISO date `string` | where the program's `Date` starts, so a rendered time reads the same every run — it moves only as the route lets time pass |
| `scheme` | `"light"` \| `"dark"` | the color scheme the capture renders under (default light) |
| `dpr` | `number` | device pixel ratio of the capture (default 1) |
| `touch` | `boolean` | a touch device: the route's presses are fingers (see above) |
| `route` | `async ({ drive, expect, page })` | drive the app INTO this state before capturing — clicks, settles, anything an assert script can do; a route that scrolls the page is captured where it scrolled to |
| `mask` | `[{ x, y, w, h }, …]` | rectangles **excluded from comparison** |

`mask` is what makes rung 6 usable over **live data** at all: mask the clock, the
feed, the avatar — assert everything else to the pixel. Without it, one moving
region forces the whole state off the ladder.

```js
export default [
  { name: "phone-dark", viewport: { width: 390, height: 720 }, scheme: "dark",
    mask: [{ x: 12, y: 40, w: 120, h: 24 }] },
];
```

Three facts assert scripts learn the hard way, recorded here instead:
**`expect.attr(path, name, expected)` is the real check** for any attribute —
including formula-valued ones. It reads `find(path)[name]` live inside the page
and falls back to `explain()`, where `inspect().attrs` carries only *written*
attributes and reports a formula attribute as absent. To take a value **into** the
script rather than assert one, go through the page yourself:
`page.evaluate((p, a) => window.__declare.find(p)[a], path, name)` (`drive.page` is
the same page).
`evaluate()` returns an Inspector **transcript object** that serializes to `{}`,
so read values that way too, never by JSON-ing a transcript.

## Running the ladder across the corpus

Two suites, split at the browser boundary — and one more split by *subject*, below:

| command | what it climbs | cost |
|---|---|---|
| `npm test` | everything that tests the SOURCES, plus rungs **1–4** for every app and library class | seconds for the first two dozen files, no derive needed |
| `npm run test:derived` | the suites whose subject IS a derived artifact — run it straight after `npm run build -- --publish` | seconds |
| `npm run test:ladder` | rungs **5–6** for every app that ships one of the scripts below | minutes, headless Chromium |
| `npm run test:all` | `npm test` + the ladder | |

**The derived tier** (`docs`, `schema-completeness`, `declare-help`, `prewarm`,
`ops`) tests committed artifacts against the tree that produced them, so
it answers nothing on a tree that has not been derived — it would be reporting on
yesterday's artifact. That is why it is a separate command and not a slower part of
`npm test`, and why the rule is *derive immediately before*.
→ [`derive.md`](declare-docs:operational:derive)

The slow suite works by **discovery**, and the discovery rule is the repo's
convention for where an app's checks live — **the `tests/` folder**:

```
apps/<name>/
  <name>.declare        the program (named after its directory)
  tests/
    assert.mjs          rung-5 behavior (optional)
    states.mjs          rung-6 named states (optional)
    baselines/          the blessed captures states.mjs compares against
```

Give an app a `tests/` folder holding either script and it is climbed to the top
of the ladder from then on — nothing to register, so a new script cannot be
forgotten by a future run. The folder pairs with the `.declare` named after its
directory, so sibling includes (`viewer/tour.declare`) don't confuse it, and the
scripts need no name prefix — the folder scopes them.

The folder is not just tidiness; it is the **packaging boundary**. Placement is
the declaration ([`system-design/app-packaging.md`](../system-design/app-packaging.md)): a
deploy or package sweeps everything in the app's directory, and `tests/` is the
one subtree that never ships. Test scripts and baseline PNGs stay out of every
deploy by one rule instead of a per-file exception list.

Keep this split in mind when a green suite and a broken program disagree: `npm test`
alone never opens a browser, so pointer routing, real text metrics, CSS and paint are
all still unproven. That is the blind spot the tier table above describes, and
`test:ladder` is how you close it.

**When a baseline legitimately moves** — a deliberate visual change, or engine drift
after a Chromium upgrade — re-record with `--bless` and read the diff before you commit
it. `--bless` overwrites the baseline with whatever renders *now*; that is only correct
once you have confirmed the difference is the one you intended.

Exit codes: **0** every requested rung passed · **1** a rung failed · **2** usage/toolchain
error. The diagnostics name the fix and report every independent error in a rung at once — read
them, apply them, re-run.
