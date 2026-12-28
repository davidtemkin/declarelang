A **throw with nowhere in particular to land**: drives its `attribute` from a speed, slowing
as a scroll does, and comes to rest where the speed runs out. A map or a canvas flung across
the screen, a puck flicked, a dial spun. The third member of the motion family beside
`Animator` (from → to, over a duration) and `Spring` (toward a live target). It descends from
`Animator` for its `attribute` and its two facts, `running` and `arrived`.

```declare
App [ width = 360, height = 220, fill = #F6F8FA,
    puck: View [ x = 150, y = 80, width = 60, height = 60, cornerRadius = 30, fill = #2E6FE0,
        x0: number = 0, y0: number = 0,
        onDragStart() { x0 = x; y0 = y },
        onDrag(e: PointerEvent) { gx.hold(x0 + e.deltaX); gy.hold(y0 + e.deltaY) },
        gx: Momentum [ attribute = x, min = 0, max = { app.width - 60 } ],
        gy: Momentum [ attribute = y, min = 0, max = { app.height - 60 } ]
        ]
    ]
```

Throw the puck: it coasts from the finger's speed, slows, and springs back from the edges.

The coast is the one scrolling runs: its speed falls as v₀·e^(−k·t), so it travels `v₀ / k`
in all, exactly where a drag's `predictedDeltaX` said a throw would end. For a throw that
should land on one of a set of places (a dial's marks, a strip's slots), give it `snap`: it
coasts as before and comes to rest exactly on the nearest. Where the program has a state of its
own for the place, such as which page is showing, set that state as the drag ends, from the
prediction, and let a `Spring` follow it.

## velocity
Its speed now, in the attribute's units per second. Write it and it coasts from that speed:
`fling.velocity = 1500`. A Momentum the hand let go (`hold()`) coasts at the hand's speed with
nothing written.

## friction
How quickly it slows: `normal` (the default, scrolling's rate, Apple's 0.998 per millisecond),
`fast` (0.99 per millisecond), or a number, the rate k per second.

## min
The lowest it may rest at. A coast that runs past it is carried back by a spring, at the speed
it arrived with: the rubber band a scroll has at its edge. Unbounded by default.

## max
The highest it may rest at, as `min` says.

## snap
Resting points: `snap = { [0, 320, 640] }`. The coast keeps its shape but lands exactly on the
point nearest where it would have stopped, with no second motion. Empty by default: it rests
anywhere.

## rest
Where it will come to rest, after `snap` and the bounds: known from the moment it is thrown,
so a map can start loading what is there while it is still moving.

## bounce
The edge spring's overshoot, −1 to 1, as on a `Spring`. 0 (the default) settles at the bound
without passing it.

## epsilon
The rest threshold: how close counts as stopped, in the attribute's units.

## hold()
`hold(v)` puts the hand on it: its attribute takes `v`, and a coast under way stops. Call it
from a drag with where the finger has the value; when the drag ends, it coasts at the speed the
finger was moving.

## glideTo()
`glideTo(v)` carries it to `v`, held within `min` and `max`, on the spring its bounds use
(`duration`, `bounce`), from the speed it has now. A zoomed photo's pan coasts where a throw
sends it and glides to the place a double tap chose, on the same value:
`panX.glideTo(-dx * (z - 1))`.
