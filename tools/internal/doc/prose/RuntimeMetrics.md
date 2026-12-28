How the running program is doing — memory, growth, frames, input, startup, failures and
the rest — asked for by the program itself, as data, in two forms. `RuntimeMetrics.report()`
from any body is the report as of now; a `RuntimeMetrics` member keeps a `report` fact
current while something reads it, and raises `onAlert` when something happens. The report
is the same record either way (`RuntimeReport`; every field is in the guide's "Measuring
a running program").

What the two forms cover differs. The statics report on **the page** — every program on
it, the ones it hosts listed in `memory.programs`, and `checkpoint` names a state of the
page. A member reports on **the program it belongs to**, found from its own tree.

Times in the report are wall-clock: a frame's interval, an input's delay, a startup stage
take in everything that ran in them — the runtime's work and the browser's style, layout
and paint included. Counting costs the program nothing as it runs (it is measured at an
A/B against a build without it): views are counted when a report is asked for, by walking
the trees, and the browser's own measurements are read where it keeps them. A production
build carries the report only when the program names `RuntimeMetrics`.

```declare
App [ width = 320, height = 120, fill = white, textColor = black,
    metrics: RuntimeMetrics [ tick = 2000 ],
    Text [ x = 20, y = 30, fontSize = 15,
        text = { app.metrics.report == null ? "measuring…"
            : (app.metrics.report.memory.used / 1048576).toFixed(1) + " MB · " + app.metrics.report.memory.views + " views" } ] ]
```

## report()
The page's report as of now, from any body: a handler, a script function, a test.
Read in a `{ }`, it is read untracked — the `{ }` does not come to depend on everything
in it — so a value kept current from it reads a member's `report` instead.

## checkpoint()
Name a state the program returns to — a list after its detail closes, a page after a
dialog — with the name it goes by (`RuntimeMetrics.checkpoint(app.location.address)`). What is
live is recorded once the settle that follows the call has finished, and compared with
the last return to the same name: anything larger on three returns in a row — views of a
class, views in no tree, records, drawing bytes, images, open streams, or memory that
grew with no count to show for it — is growth, listed in `report.growth` and alerted
once. A state reached in more than one way should be named the same each way.

## tick
How often `report` refreshes while something reads it. Nothing refreshes until a `{ }`
tracks `report`; a handler's untracked read reports as of that moment.

## report
The member's program's report, refreshed every `tick` while tracked. Read-only.

## onAlert
Fires when something happens, never on the tick: `growth` (on a third return to a
checkpoint), `longFrame` (once per run of motion, at its first frame over 50 ms),
`slowInput` (an interaction over 200 ms, with the handler that took longest in it), and
`failure` (a rule, handler or request that threw or failed). `message` says what and where.
