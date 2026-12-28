The **follow** half of the animation family: drives its `attribute` toward a **live,
reactive `to`** with spring physics — re-settling whenever `to` changes, and **sleeping at
rest** (zero cost while idle). Use it wherever the target keeps moving: a cursor trail, a
header that springs in on scroll, a value that chases wherever data puts it. Contrast
`Animator`, which runs a fixed `from`→`to` and stops. It descends from `Animator`, so it
inherits `attribute` and `to`; how it moves is its `duration` and `bounce`.

```declare
App [ fill = #F6F8FA, textColor = #6A7883, fontSize = 13,
    track: View [ x = 20, y = 30, width = { app.width - 40 }, height = 4, cornerRadius = 2, fill = #DCE3E9 ],
    dot: View [ y = 18, width = 28, height = 28, cornerRadius = 14, fill = #12A594,
        followX: Spring [ attribute = x, to = { Math.max(20, Math.min(app.width - 48, app.pointerX - 14)) },
            duration = 444, bounce = 0.18 ]
        ],
    Text [ x = 20, y = 60, text = "move the pointer across — the dot springs after it" ]
    ]
```

**One spring per motion.** Declare the spring once, on the thing that moves, and constrain
everything that must move with it to that spring's value — a row's `y`, a panel's `opacity`,
a mark's `scale` all reading one sprung number stay in step for free (the calendar's zoom is
one scalar; a detail pane sliding over its list is one scalar). A `Spring` written inside a
replicated class is *N* springs, one per row; three hundred rows of "the same handful of
constraints" each carrying their own springs is three hundred integrators for motion that
only one row at a time is ever in.

**Move it, and it comes back.** Writing the attribute moves it from where the spring has it;
the spring carries it from there to `to`. Offset a thing by how far it just jumped, and it
glides into its new place.

**It starts where it is going.** The first target a spring computes is where its attribute
begins: a `Switch` declared checked renders checked, a panel whose spring targets "closed"
starts closed — nothing flies in from 0 as the program opens. The same holds for a spring
built later: a row made when its data arrives starts at its first target, not at 0. Physics
governs every change after that. To have the opening itself move, start the target somewhere else and change it
once the program is up (from `onReady`, or a `Time`); to have a *later* first value appear
without travel, use `arrive()`.

## arrive()
Take the **next** target outright instead of travelling to it. A figure sprung toward data
would otherwise count up from zero when the data lands — a change the reader never lived
through. Call `arrive()` where the data arrives, and that first value simply appears; every
change after it travels as usual:

```declare-fragment
count: number = { app.feed.value?.total ?? 0 },
shown: number = 0,
tally: Spring [ attribute = shown, to = { app.count }, duration = 531, bounce = 0.07 ],
feed: DataSource [ url = "/api/totals", autoFetch = true, onLoad() { app.tally.arrive() } ]
```

It arms for one frame — long enough for the arriving value to reach `to`, short enough that a
genuine change a moment later still animates. Replicated rows use it too: a recycled row
takes its new record's geometry at once.

## bounce
How much it overshoots, from −1 to 1. 0 arrives without passing its target; toward 1 it
swings past and back, more each step; below 0 it is slower into rest than it needs to be. A
press that dips and springs back wants a little (0.3); a sheet settling at its height wants
none. The default is 0.16. Together, `duration` and `bounce` describe the same physics a
stiffness, a damping and a mass do: `duration = 2π·√(mass / stiffness)` seconds,
`bounce = 1 − damping / (2·√(stiffness·mass))`.

## velocity
Its speed now, in the attribute's units per second: 0 at rest. Write it to start the next step
from that speed, a kick: `bump.velocity = 1200`. A spring the hand let go (`hold()`) starts
at the hand's speed with nothing written.

## hold()
`hold(v)` puts the hand on the spring: its attribute takes `v` and the spring rests, its `to`
waiting. Call it from a drag with where the finger has the value; when the drag ends (after
`onDragEnd`), the spring carries on toward `to` at the speed the finger was moving, so a throw
continues instead of stopping dead. A hold made outside a gesture ends with its settle. `to`
stays whatever it is written as, so a target derived from the layout keeps following it.

```declare-fragment
knob: View [ x = { 160 + this.offset }, width = 44, height = 44, cornerRadius = 22,
    offset: number = 0,
    home: Spring [ attribute = offset, to = 0, duration = 350, bounce = 0.3 ],
    onDrag(e: PointerEvent) { home.hold(e.deltaX) } ]
```

## epsilon
The rest threshold: how close to `to` counts as at rest, at which point the spring **sleeps**
(and stops costing anything). Larger = sleeps sooner, at the price of stopping a hair short.

`running` and `arrived` are inherited from `Animator`, with one meaning on both.
