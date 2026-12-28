<!-- nav: Running and checking -->
<!-- part: Start here -->

# Running and checking a program

The examples in this guide run in the page. This chapter is how to run your own
programs, read what the compiler tells you, and check that a program does what you
meant. It comes this early because everything after it is easier with the loop in hand:
edit, run, read the error, apply the fix.

> **A program's URL is its address — for running it, editing it, reading it, and
> checking what a crawler sees.**

## Running a program

Clone the repository and start the dev server:

```bash
git clone --depth 1 https://github.com/davidtemkin/declarelang.git && cd declarelang
npm install
npm start
```

The server prints its address: `http://127.0.0.1:8200/` by default, another when `PORT` is set
or 8200 is taken. Use the address it prints. Write a program to `my-apps/hello.declare` and
browse to it under that address (`…/my-apps/hello.declare`). The server compiles the file and returns the running app. There is no build step, no
project scaffold and no configuration: edit the file, reload, and the change is there.
A directory whose program shares its name is the same address in short form —
`…/apps/calendar/` means `…/apps/calendar/calendar.declare`. The
[getting-started page](declare-docs:operational:getting-started) has the details.

To run the dev server from your own project instead of the repository, add the package
as a dependency and run `npx declare-dev` from the project directory;
[Embedding Declare in a project](declare-docs:operational:embedding) covers the setup.

The same address answers a few requests, each a query on the URL:

| append | you get |
|---|---|
| `?viewer=edit` | a live editor beside the running program |
| `?viewer=reader` | the source as a highlighted, readable document |
| `?viewer=sizes` | what the program's production build weighs: every file and how it came in; the runtime's core, what the program brought in and why, and what it left out |
| `?render=canvas` | the program drawn to a single canvas instead of DOM elements ([Renderers and hosts](declare-docs:guide:renderers)); `?render=gpu`, experimental, with WebGPU from workers |
| `?inspector` | the Inspector, open over the running program (also **⌃⌘I**, or Ctrl+Alt+I on Windows and Linux, unless the program uses those keys itself) |
| `?extract` | the HTML a crawler reads ([Packaging for production](declare-docs:guide:packaging)) |

## Reading an error

Every compiler message has the same parts: what is wrong, where, and — for the
mistakes the compiler anticipates — what to write instead. For example:

```
Text has no attribute 'color' — use 'textColor'.
Set on a container, it applies to all the text inside [DECLARE2000] (line 2, col 28)
```

Trust the message and apply the fix it names; that habit is worth more than any
chapter here. The code in brackets identifies the family of error. `npx declare-help`
answers any code, class or attribute from the command line:

```bash
npx declare-help DECLARE7001      # an error code
npx declare-help Slider.value     # an attribute, with its type, default and notes
npx declare-help textColor        # every class that carries it
```

Every error in a compile is reported at once, in source order, so you can fix several
in one pass.

A program that compiles can still draw **warnings and hints**, and they come in four
kinds, reported in this order:

- **bugs**: it will misbehave as written. A key handler that swallows Space and Enter,
  an animation nothing starts. Fix these.
- **accessibility**: it works, but not for someone using a screen reader or a keyboard.
- **devices**: it works, but not on some device: a text field small enough that a phone
  zooms the page when it is focused.
- **lint**: advice on reading the program, such as choices nested three deep.

Each kind is printed once per code, with how many places share it (`--all` lists every
one). When a kind doesn't apply to a program, the program says so in its
[`defaultFlags`](declare-docs:language:defaultFlags) rather than reading past it:
`devices = desktop` for a program that is only for a desktop, `lint = false` for one that has
decided against the advice, `accessibility = false` for one that is all drawing. What a
flag quiets is still counted on every run. Errors and bugs are never quieted.

## Checking a program: `declare-verify`

`npx declare-verify app.declare` is the edit-run-read loop as a single command. It
climbs a ladder, cheapest rung first, and reports the first real problem instead of a
cascade of consequences:

1. **structure** — does it parse?
2. **resolution** — does every name, tag and data path resolve?
3. **analysis** — does every `{ }` typecheck, with every constraint's reads known?
4. **boot** — does it construct and settle, in a browser, at a laptop's size (or a phone's, with `--phone`)?
5. **behavior** — does it do what a drive-and-assert script says?
6. **visual** — does it match its named screenshots?

The first four need no flags. In a program of several files that more than one person (or
agent) edits at once, `--only rooms/pulse.declare` checks that one file: it reports that file's
diagnostics, and takes every other file as it last compiled cleanly, so a sibling someone is
halfway through editing does not fail your check.

The last two rungs are worth adding once a program does something. A behavior script drives the real app and asserts by **view
path** rather than by DOM selector, so it keeps working whatever renderer draws the
view:

```js
// checks.mjs — npx declare-verify app.declare --assert checks.mjs
export default async ({ drive, expect }) => {
  await drive.click("app.card.add");
  await drive.settleMotion();                   // run any motion to rest, frame-exact
  await expect.text("app.card.count", "1 open");
};
```

`settleMotion` takes the app's clock and runs animation to rest deterministically, so a
spring's end state can be asserted at all.

### Testing the model's rules

A behavior script like the one above tests what a person can do: it presses the controls
they press. The rules in a program's model, its dataset class and what derives from it, can
also be tested directly, many cases at a time, without going through the screen: the same
kind of script calls the model's methods and checks what follows. Vortex tests its field of
play this way, in the running game, where the field is empty until a game starts:

```js
// tests/assert.mjs
export default async ({ drive, expect }) => {
  await drive.call("app.field", "standSpikes", 0.4);             // a spike in every lane…
  await drive.call("app.field", "set", ["spikes", 5, "h"], 0.1);  // …lane 5's the shortest
  expect(await drive.call("app.field", "shortestSpike")).toBe(5);
  await drive.call("app.field", "lay", 20);
  expect((await drive.read("app.field.value.nymphs")).length).toBe(20);
};
```

`drive.call(path, method, …args)` calls a method, the model's own or a dataset's `set`, and
returns its result; `drive.read` and `expect.attr` read what derives from it, a view's
attributes included.

The two kinds answer different questions. A call goes around the controls, so it says
whether a rule is right, never whether a person can reach it: test the app by pressing what
a person presses, and test the model's rules by calling them
([Checking and looking](declare-docs:operational:verify)).

To look at a program as a person would, without writing a script, `npx declare-look` opens
it at a size, uses it a little and takes a picture: `npx declare-look app.declare --size
390x844 --touch --click app.card.add --shot phone.png`. `--touch` makes the window a touch
device and `--dark` a dark one ([Checking and looking](declare-docs:operational:verify)).

## Debugging a running program

A green rung means that rung found nothing. The first four press nothing — rung 4 boots
the program and looks at it, but routes no input — so some problems are invisible to
them: a transparent view swallowing clicks, a screen reached only after a press. When the checker is happy and the program is not, stop
re-reading the source and **ask the running program**. In the page's console:

```js
__declare.explain("app.card.list", "height")
// → the expression, every value it read, and their current values
```

Where a State sets the value (a theme's `dark` mode, say), the answer names the State, any
States beneath it, and what the value is without them. From the command line,
`declare-look app.declare --why app.theme.colorAccent` prints that answer as a chain: what
sets the value and where, then the same for each value it reads, `@theme` reads included.

The Inspector (**⌃⌘I**, or `?inspector`) is the same answer with a face: click a value
to see what produced it, pick a view to see which one a click actually reaches, and
type an expression to see what it evaluates to right now.
[Introspection](declare-docs:operational:introspection) documents the whole surface.

## Measuring a running program

A program can ask how it is doing: how much memory it holds, whether something grows
each time it returns to a screen, how smooth its motion is, how quickly it answers a
click, what failed. `RuntimeMetrics.report()`, from any body, returns the report as data:

```declare
App [ width = 360, height = 140, fill = white, textColor = black,
    status: string = "",
    check: Button [ x = 20, y = 20, label = "How am I doing?",
        onClick() {
            const r = RuntimeMetrics.report()
            app.status = Math.round(r.memory.used / 1024) + " KB · " + r.memory.views + " views · "
                + r.frames.slow + " slow frames · " + r.failures.total + " failures"
            } ],
    Text [ x = 20, y = 80, text = { app.status } ] ]
```

A value kept on screen reads a member instead: `metrics: RuntimeMetrics [ tick = 2000 ]`
keeps `metrics.report` current every two seconds while something reads it, and reports
on its own program; the statics report on the whole page.

**Growth is found by returning.** Memory that rises is not a leak — a program fills its
caches, opens screens, loads records. A leak is what is still larger *each time* the
program comes back to the same place. Name those places with `checkpoint`, and the
report compares each return with the last:

```declare-fragment
onChange() { RuntimeMetrics.checkpoint(app.location.address) },
metrics: RuntimeMetrics [ onAlert(a: RuntimeAlert) { console.log(a.kind, a.message) } ],
```

On the third return in a row that something is larger — views of a class, views in no
tree, records, drawing bytes, images, open streams, or memory with no count to account for
it — it is listed in `report.growth` and alerted once: `on each of the last 3 returns to
"list": views: Row (list.declare:12:5) +1`. The class and where it was declared say where
to look.

The alerts — `growth`, `longFrame`, `slowInput`, `failure` — arrive in `onAlert` when they
happen, never on the tick.

**What the report holds.** The areas sit directly on it:

| Area | Fields |
|---|---|
| `memory` | `used`, `peak`, `reserved` (bytes); `views`, `hidden` (built under a hidden view, kept current, unseen), `outOfTree` and `outOfTreeClasses` (live in no tree: a leak), `programs`, `byClass`, `jsHeap` |
| `growth` | one entry per checkpoint and what grew: `checkpoint`, `what`, `perVisit`, `visits` |
| `frames` | while something moves: `motion` (frames run), `slow` (over 25 ms), `long` (over 50 ms), `longest`, `interval` (mean), `lastLong` (`ms`, and what was `moving`) |
| `input` | `interactions`, `slow` (over 200 ms), `worst` (`ms`, `event`, and the handler that took longest — its `cause`); null where the browser does not time events |
| `activity` | `animations` and what is `moving` now, `overlays` open |
| `text` | `faces`, `measures` (text measured by the browser) and `measureMs`, `measureHits` (answered from the cache), `cacheClears` |
| `graphics` | `drawings` and `images` (count, bytes — estimated from their sizes), `layers`, `rasterCache` |
| `data` | `datasets`, `records`, `sources`, `streams`, `network` (`requests`, `failures`, `bytes`, `ms`), `virtualized` (`lists`, `rows`) |
| `media` | `audio` (`sounds`, `bytes`), `videos` |
| `failures` | `total`, `rules`, `handlers`, `fetches`, `last` (`kind`, `where`, `message`) |
| `startup` | `path`, `compile`, `render`, `firstFrame` (ms); null outside a page's own boot |
| `environment` | `version`, `build`, `renderer`, `kernel`, `host` |
| `internals` | the runtime's own counters: their names can change in any release |

Times are wall-clock, so they include everything that ran in them — the runtime's work
and the browser's style, layout and paint. Frames count only while something moves, and
only frames the screen showed: a test harness that steps time by hand runs none.
Measuring costs the program nothing as it runs; a production build carries the report
only when the program names `RuntimeMetrics`.

**From outside the program**, the same report: the Inspector's **metrics** button puts it
in the console; `__declare.metrics()` answers it in the page's console or to an agent;
and a page that hosts a Declare app reads it with `runtimeMetrics()` from
`declare-boot.js` ([Embedding](declare-docs:guide:embedding)).

## Keeping a program fast

Most programs need nothing here. When one is slow, [profile it](declare-docs:operational:profile)
first; these are the usual causes.

**Build fewer views.** Views are the main cost: each one is built, laid out and drawn. So:

- **Don't add one for looks.** A border, a background and rounded corners are attributes of the view
  you have, and a hundred marks on a chart are one [`draw`](declare-docs:guide:your-own-views@custom-drawing).
- **Build only what is seen.** A view with `visible = false` is hidden, but it is still built. A screen
  with `buildWhenShown = true` is built on the first visit to it, a part with `exists` only while it is
  there ([Structure](declare-docs:guide:structure)), and a long list with `virtualize = true` only near
  what is on screen ([Virtualization](declare-docs:guide:collections@virtualization)).

**Do less on each frame.** A constraint that reads the pointer, a scroll position or a frame clock
runs each time it changes. Let most views read something that changes less often: `clock.minute`, or a
true-or-false value worked out in one place.

**Work a thing out once.** Filter or total a list in a dataset, and let the rows read the result, rather
than each row doing it again.

There is nothing to memoize: a constraint runs only when something it read has changed. Judge speed on
a [production build](declare-docs:guide:packaging), since a development page also compiles the program.

## Formatting

There is one canonical layout for Declare source, and `npx declare-format --write
app.declare` produces it. It never reorders your attributes or re-wraps your lines; it
fixes indentation, commas and spacing. `--check` makes it a CI gate.
[Formatting](declare-docs:guide:formatting) is the appendix with the rules.

---

**What you can now do:** run any program from its URL, read an error and apply its
fix, check a program up the six rungs, question a running program when reading its
source is not enough, and keep it fast.

[Next: **Size, position and layout** →](declare-docs:guide:layout)
