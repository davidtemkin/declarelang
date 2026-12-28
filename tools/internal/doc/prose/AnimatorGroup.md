Coordinates several `Animator`s as a unit, running them `sequential` (one after another,
the default) or `simultaneous` (all at once). Its own `to` / `from` / `duration` / `easing`
/ `attribute` / `relative` / `repeat` are a **default cascade** — a member that omits one
inherits the group's — so shared timing is written once, on the group.

A group can also animate several views. Its members can move views other than the group's
own (`target`). Springs run in turn like other members, and the run lasts until they stop.
While the group runs, the rules that set the attributes its members animate are paused, and
they resume together when the run ends, not partway through. Used as a view's
`enterAnimation` or `exitAnimation`, a group runs when the view is shown or hidden, starting
after the update that showed it. The library's `MatchedFlight` is a group of this kind, and a program
can write its own the same way. A `Keep` member sets an attribute of any type to a fixed value
for the run, for example to draw a view above every clip or to hide the view a flight
replaces.

```declare
App [ fill = #F6F8FA, textColor = #6A7883, fontSize = 13,
    card: View [ x = 20, y = 30, width = 220, height = 70, cornerRadius = 10, fill = #2E6FE0, opacity = 0,
        Text [ x = 14, y = 24, textColor = white, text = "fade in, then slide up" ],
        // one group, two steps in sequence: opacity first, then the y — shared duration, written once
        enter: AnimatorGroup [ process = sequential, duration = 350, started = true,
            Animator [ attribute = opacity, to = 1 ],
            Animator [ attribute = y, to = 20 ]
            ]
        ],
    Text [ x = 20, y = 112, text = "click to replay" ],
    onClick() { card.opacity = 0; card.y = 30; card.enter.start() }
    ]
```

## target
The node its members move, for members that do not set their own. Without it, they move the
group's view. If it is empty (`target = { app.tile }` when there is no tile), the members
move nothing.

## process
How the members run — `sequential` (each starts when the previous finishes) or
`simultaneous` (all together). The one control unique to a group.

## attribute
A default target attribute cascaded to any member that omits its own (see `Animator.attribute`).

## to
The default destination, inherited by members that omit `to`.

## from
The default start value, inherited by members that omit `from`.

## duration
The default run time (ms), inherited by members that omit `duration` — the usual way to
give a whole group one tempo.

## easing
The default easing curve for members that omit `easing`.

## relative
The default offset-vs-absolute mode for members that omit `relative`.

## repeat
The default repeat count for members that omit `repeat`.

## started
The request to run the whole group, as an Animator's `started`: true starts it, false stops it,
and `start()`/`stop()` write it. A member's own `started` is ignored — the group drives it.

## paused
Freeze/resume the group without resetting.

## onStart
Fires once when the group begins — after its members are sequenced, not per member.

## onStop
Fires once when the **last** member finishes, so it means the whole group is done — the
place to chain the next thing.

## onRepeat
Fires at each loop of a repeating group (the outer group's repeat, not a member's).

## start()
Runs the whole group (sequencing or paralleling its members per `process`), and sets
`started = true` (unless a constraint owns it).

## stop()
Halts the group and all its members in place, and sets `started = false` (unless a
constraint owns it). Members keep their current values; nothing rewinds.

## running
**Read-only.** True while any member of the group is in flight — the group's own
physical sense, across however many settles the journey takes. Read it to disable a
control mid-motion, or to hold a request until the arrangement stops moving. A settle
is not the unit here: motion is many small settles, and this stays true through all of
them.

## arrived
**Read-only.** True when every member has reached its destination — the pair to
`running`, and the one to read when the interesting moment is the **end** of a motion
rather than the change that caused it. A group that is stopped partway never arrives:
`stop()` halts it where it is, and `arrived` stays false until a run finishes on its own.
