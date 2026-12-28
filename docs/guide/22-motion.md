<!-- nav: Motion -->
<!-- part: Motion -->

# Motion

Declare is designed for interfaces that move continuously: a card grows into the page it
opens, a list makes room for a new row, a sheet follows the finger and carries on at the
finger's speed when let go. This is part of the language and the runtime, not a library added
on top:

- A spring's target is a constraint. When the target changes during the motion, the motion
  turns round from where it is; there is nothing to cancel.
- A view names its own entrance and exit animations. While it leaves, it stays on screen but
  takes no input, and a list keeps its place until it has gone.
- A layout with `glides = true` moves its children to their new places when they arrive,
  leave or change order.
- Two views with the same `matchKey` are one thing in two places: when one appears, it flies
  from where the other is.
- A finger can hold a spring or a `Momentum`; let go, the motion carries on at the finger's
  speed.
- Effects driven by scrolling run on the platform's own scrolling, so they do not lag behind
  it ([Scrolling](declare-docs:guide:scrolling@what-a-view-does-while-its-pane-scrolls)).
- When the person asks for reduced motion, what the runtime moves itself lands at once.

Motion of this kind helps the person using the interface: when a view turns into the next
one, they can see where it went, and when they change their mind halfway, the interface
follows at once instead of finishing what it started. None of it is required. A program
that does not ask for motion changes at once.

This chapter covers the parts that move one value: springs, animators, states, views that
come and go, and motion under the finger. [Animated
arrangements](declare-docs:guide:animated-arrangements) covers whole layouts that move,
views that fly between places, and a list of recipes.

## Springs

A [`Spring`](declare-docs:Spring) moves one attribute toward a target. You say where the
value belongs; the spring moves it there:

```declare
App [ width = 420, height = 120, fill = black,
    on: boolean = false,
    onClick() { on = !on },
    ball: View [ x = 20, y = 40, width = 40, height = 40, cornerRadius = 20, fill = turquoise,
        slide: Spring [ attribute = x, to = { on ? 340 : 20 }, duration = 500, bounce = 0.2 ]
        ]
    ]
```

Click, and the ball moves to the other side. Click again before it gets there, and it turns
round from where it is. `to` is a constraint like any other, so a new target is where
the spring heads next. That is why motion built from springs can always be interrupted
without code for it.

Two numbers describe a spring, the way people describe motion:

- `duration`, how long its main swing takes, in milliseconds;
- `bounce`, how far it overshoots: 0 for none, up to 1 for more; below 0 it eases into rest
  more slowly.

A spring with no bounce suits something that settles, such as a sheet at its height. A
little bounce, 0.15 to 0.3, suits something pressed or thrown.

**One spring for one motion.** Declare the spring on the value that moves, and let everything
that should move with it read that value. The rows below a panel that grows read the panel's
one sprung height; they do not each carry a spring of their own. A `Spring` in a class that a
list repeats is one spring per row, which is fine for a dozen rows and wasteful for hundreds.

**Running and arrived.** A spring has two facts a constraint can read. `running` is true while
it moves. `arrived` is true once it has reached its target without being redirected.
`visible = { open.arrived }` shows something only after the motion has finished, and a change
of target clears `arrived` again. (A spring arrives over many frames; that is different from
the settle of [Constraints](declare-docs:guide:constraints@the-settle-when-writes-take-effect),
which is one round of updates.)

## Animators

Some motion runs for a known time rather than toward a target: a progress bar, a cursor
that plays through a day's events in ninety seconds, an entrance that runs once. An
[`Animator`](declare-docs:Animator) moves one attribute from `from` to `to` over `duration`
milliseconds, along an `easing` curve such as `linear`, `quadOut` or `cubicBoth`:

```declare
App [ width = 360, height = 150, fill = white, textColor = #172530,
    t: number = 0,
    sweep: Animator [ attribute = t, from = 0, to = 1, duration = 1500, easing = linear ],
    col: View [ x = 20, y = 20, width = 320,
        layout: SimpleLayout [ axis = y, spacing = 12 ],
        track: View [ width = 100%, height = 10, cornerRadius = 5, fill = #E6EBF1,
            View [ height = 10, cornerRadius = 5, fill = #2E6FE0, width = { parent.width * app.t } ]
            ],
        row: View [
            layout: SimpleLayout [ axis = x, spacing = 10, align = center ],
            Button [ label = "Run", primary = true, onClick() { app.sweep.start() } ],
            Button [ label = { app.sweep.paused ? "Resume" : "Pause" },
                onClick() { app.sweep.paused = !app.sweep.paused } ],
            Text [ text = { app.sweep.arrived ? "done" : app.sweep.running ? Math.round(app.t * 100) + "%" : "ready" } ]
            ]
        ]
    ]
```

`start()` runs it; or set `started` to a condition, and it runs when the condition becomes
true. `paused` stops and resumes it where it is. Leave out `from`, and it starts from the
attribute's current value. An animator has the same `running` and `arrived` facts as a spring.

**Spring or animator.** A value that should reach a place, and may be sent somewhere else on
the way, is a spring. A value that should advance over a known time is an animator.

## States

A [`State`](declare-docs:State) is a set of a view's own attributes, and children, that apply
while a condition holds and revert when it stops holding.
[Program structure](declare-docs:guide:structure@a-view-in-each-of-the-user-s-places)
introduces states; here is one in the setting of motion:

```declare
App [ width = 360, height = 240, fill = black, textColor = whitesmoke,
    open: boolean = false,
    onClick() { open = !open },
    card: View [ x = 30, y = 30, width = 300, height = 70, cornerRadius = 10, fill = midnightblue,
        Text [ x = 20, y = 20, fontWeight = bold, text = "Summary" ],
        big: State [ applied = { open }, height = 180, fill = steelblue,
            Text [ x = 20, y = 50, width = 260, textColor = gainsboro, wrap = true,
                text = "The height, the color and this line apply together" ]
            ]
        ]
    ]
```

While `open` is true, the height, the fill and the extra [`Text`](declare-docs:Text) apply
together; when it is false, they all revert. Nothing has to undo them. Several states can hold
at once, and where two set the same attribute, the one declared later wins. A state sets only
its own view's attributes: `bg.opacity = 0.5` inside one is a compile error.

A state does not move: it switches at once. To make the change move, have a spring read the
same condition. In the card above, `Spring [ attribute = height, to = { open ? 180 : 70 } ]` in
place of the state's `height` makes the card grow instead of jumping.

## Coming and going

A view comes and goes when the program decides: `visible` becomes true or false, `exists`
builds it or takes it down, a State that holds it applies or lifts, or its record arrives in a
list or leaves. By default the change is immediate. To animate it, the view names an animation
for each direction:

```declare
App [ width = 360, height = 170, fill = white, textColor = white,
    showNote: boolean = true,
    Button [ x = 20, y = 16, label = "Show or hide", textColor = black, onClick() { app.showNote = !app.showNote } ],
    note: View [ x = 20, y = 66, width = 220, height = 80, cornerRadius = 12, fill = #2E6FE0,
        visible = { app.showNote },
        enterAnimation = presence, exitAnimation = presence,
        t: number = 0,
        presence: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 350, bounce = 0 ],
        opacity = { this.t },
        Text [ x = 16, y = 30, text = "Here I am" ]
        ]
    ]
```

A view that comes and goes this way is always in one of three states:

| State | On screen | Usable |
|---|---|---|
| **Present** | yes | yes: presses, focus, a screen reader |
| **Leaving** | yes | no |
| **Gone** | no | no |

**Coming in.** When the view appears, it is Present at once and usable from the first frame,
and its [`enterAnimation`](declare-docs:View.enterAnimation) plays from its start: here `t`
climbs from 0 and the note fades in. The start is the value the attribute is declared with
(`t: number = 0`). An entrance that would start where it ends moves nothing, and the compiler
says so.

**Leaving.** When the program removes the view, it is Leaving: still drawn, but no longer part
of the interface. Presses go through it, focus moves off it, and a screen reader no longer
finds it. It keeps showing what it showed, including the record of a row whose record has gone.
Its [`exiting`](declare-docs:View.exiting) fact is true, which is how the animation knows which
way to go: `to = { exiting ? 0 : 1 }`. Its `visible` already reads false, as the program
asked, so `note.visible = !note.visible` pressed again brings it back. When the
[`exitAnimation`](declare-docs:View.exitAnimation) comes to rest, the view goes. If the program
brings it back first, it is Present again as the same view, and the animation turns round.

**The look is yours.** The animation moves one value, and constraints turn the value into a
look. Here `t` is how much the note is there, read as opacity. It could as well be read as a
rise, a blur or a size. The way out can differ from the way in: with `to = { exiting ? 2 : 1 }`
and the position reading `t`, the view leaves toward the other side.

**Spring or animator, and which ways.** Either can be named: a spring turns round smoothly
when interrupted, and an animator plays an exact duration and curve. Most views name the same
animation for both directions. Name only an `exitAnimation`, and the view appears at once and
animates out; name only an `enterAnimation`, and it animates in and goes at once. An exit made
of several animations names them all, `exitAnimation = [fade, drop]`, and the view waits for
the last.

**Choosing each time.** Written in `{ }`, either name can choose its animation as the view
comes or goes, or `null` for none: `exitAnimation = { docked ? null : shrink }` lets a window
go at once into a dock and shrink away otherwise.

**Every way a view comes and goes.** The same two names work for `visible`, `exists`, a State's
children, a list's records, and a view whose [`identityKey`](declare-docs:View.identityKey)
changes. A new key makes a new view, so the old message leaves as the next one arrives. A
leaving row keeps its place in its list until it has gone. Nothing enters when the program
starts, nor when a source's first data fills a list; records the program adds itself enter
like any others.

## Under the finger

**A finger holds the spring.** A strip the person drags is often also moved by a button or a
key, and that motion is a spring. While the finger drags, `hold(v)` puts the spring's value
where the finger has it, and the spring waits. When the drag ends, the spring carries on
toward its target at the speed the finger was moving, so a throw keeps going instead of
stopping dead. The drag event also says where a throw would come to rest
(`e.predictedDeltaX`), so letting go can pick the card the throw was heading for:

```declare
App [ width = 360, height = 140, fill = white,
    card: number = 0,                       // the card in view
    offset: number = 0,                     // how far the strip is moved
    slide: Spring [ attribute = offset, to = { app.card * 360 }, duration = 400, bounce = 0 ],
    strip: View [ y = 20, width = 1080, height = 100, x = { -app.offset },
        grab: number = 0,
        onDragStart(e: PointerEvent) { grab = app.offset },
        onDrag(e: PointerEvent) { app.slide.hold(grab - e.deltaX) },
        onDragEnd(e: DragEndEvent) { app.card = Math.max(0, Math.min(2, Math.round((grab - e.predictedDeltaX) / 360))) },
        View [ x = 20, width = 320, height = 100, cornerRadius = 12, fill = #2E6FE0 ],
        View [ x = 380, width = 320, height = 100, cornerRadius = 12, fill = #12A594 ],
        View [ x = 740, width = 320, height = 100, cornerRadius = 12, fill = #E0802E ]
        ]
    ]
```

Drag the strip part way and let go slowly: it settles on the nearest card. Throw it, and it
lands on the card the throw was heading for, at the finger's speed. The target stays a formula
of `card`, so anything else that changes the card moves the strip the same way. Writing
`offset` directly from the drag would not do: the spring would pull the strip back toward its
target while the finger moves it.

**A throw with no target.** Some things are thrown with nowhere in particular to land: a map
flung across the screen, a puck flicked. A [`Momentum`](declare-docs:Momentum) carries the
value on from the finger's speed and slows it as a scroll slows, to rest where the speed runs
out, which is where `predictedDeltaX` said. With `min` and `max`, it springs back from the
edges:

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

## A value that arrives with data

A number sprung toward a value from a `DataSource` starts at its declared value, so when the
data arrives it would count up from zero, showing a change the reader never saw happen. Call
[`arrive()`](declare-docs:Spring.method.arrive) where the data arrives: the next target is
taken at once, and every change after it moves as usual:

```declare-fragment
stock: number = { app.inventory.value?.count ?? 0 },   // the count from the data
shown: number = 0,                                     // the count on screen
counter: Spring [ attribute = shown, to = { app.stock } ],
inventory: DataSource [ url = "/api/inventory", autoFetch = true, onLoad() { app.counter.arrive() } ]
```

The count appears when the program opens, and moves when a later delivery changes it.

> **From SwiftUI:** `withAnimation` animates the changes made inside its block. A `Spring`
> here is declared on the attribute itself, and any change to its target, from anywhere, moves
> it. A `.transition` is a view's `enterAnimation` and `exitAnimation`, and what it does with
> their value.
> **From React:** what `AnimatePresence` does is `exitAnimation`: the view stays until its
> animation has come to rest, a list's rows as much as a single view. A row's identity is its
> record, or its `identityKey` where a new value should make a new view. Motion's variants are
> constraints reading one value.

---

**What you can now do:** move a value toward a target with a spring and over a set time with
an animator, apply and revert a set of attributes with a state and make the change move,
animate views in and out, show something once a motion has arrived, and let a finger hold and
throw a value.

[Next: **Animated arrangements** →](declare-docs:guide:animated-arrangements)
