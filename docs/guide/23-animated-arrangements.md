<!-- nav: Animated arrangements -->
<!-- part: Motion -->

# Animated arrangements

[Motion](declare-docs:guide:motion) moved one value at a time. This chapter moves whole
arrangements: a month view that becomes a week, a list that reorders, a tile that opens into a
page. The method is the one from that chapter, applied more widely. Spring a few values, and
compute every position and size from them. Because the positions and sizes are constraints,
they stay correct at every frame of the motion, so each frame in between is a real layout, and
a change of target during the motion turns the whole arrangement round.

## Sprung scalars driving a layout

This is the calendar's change from a month to a week, reduced to twenty-one cells and two
sprung values: `r0`, the row the view starts at, and `nr`, how many rows it shows. Click a
cell to zoom its row into a week; click again to go back to the month. Click during the
motion to see it turn round:

```declare
class Cell [ cornerRadius = 10, fill = darkslategray, clip = true,
    x = { :col * app.colW + 2 },
    y = { (:row - app.r0) * app.rowH + 2 },
    width = { app.colW - 4 },
    height = { app.rowH - 4 },
    onClick() { app.pick(:row) },
    n: Text [ x = 10, y = 5, fontSize = 12, textColor = gainsboro, text = :n ]
    ]


App [ width = 420, height = 240, fill = black,
    mode: string = "month",
    anchorRow: number = 0,

    r0To: number = { app.mode == "week" ? app.anchorRow : 0 },
    nrTo: number = { app.mode == "week" ? 1 : 3 },
    r0: number = 0,
    nr: number = 3,
    Spring [ attribute = r0, to = { app.r0To }, duration = 500, bounce = 0.15 ],
    Spring [ attribute = nr, to = { app.nrTo }, duration = 500, bounce = 0.15 ],

    colW: number = { (app.width - 32) / 7 },
    rowH: number = { (app.height - 32) / app.nr },

    pick(r: number) { if (this.mode == "month") { this.anchorRow = r; this.mode = "week" } else this.mode = "month" },
    cells() {
        const out = []
        for (let i = 0; i < 21; i++) out.push({ n: i + 1, col: i % 7, row: Math.floor(i / 7) })
        return { cells: out }
        },
    grid: Dataset [ contents = { app.cells() } ],

    board: View [ x = 20, y = 20, width = { app.width - 40 }, height = { app.height - 40 }, clip = true,
        datapath = { grid.value },
        Cell [ datapath = :cells[], identityKey = :n ]
        ]
    ]
```

Changing the view is one assignment: `pick` sets `mode`. The springs' targets, `r0To` and
`nrTo`, are computed from the mode; the springs move `r0` and `nr` toward them; and every
cell's `y` and `height` read `r0` and `nr`. So as the two values move, all twenty-one cells
move with them: the chosen row grows to fill the board while the others slide out past its
clip.

The calendar app works the same way, with four sprung values instead of two (it moves columns
too), forty-two cells, and events whose shape follows the size of their row.

## Deriving appearance from the scalars

The same values can decide how things look, not only where they are. The calendar does not
keep a flag saying whether it shows a week. It computes a number from 0 to 1 from the sprung
row height, and everything that differs between the two views (the hour gutter, the shape of
an event) reads that number. Those differences then change gradually with the motion instead of
switching at one moment. Before declaring an `isExpanded: boolean` beside a spring, check
whether the motion's value already says what you need.

## Layouts that glide

The cells above are placed by their own constraints, which suits geometry that is a formula.
When the arrangement is a layout, such as a list that reorders, a grid that filters, or a row
that becomes a column, set `glides = true` on the layout. Any layout takes it, the library's
and your own ([Your own views](declare-docs:guide:your-own-views@writing-a-layout)). When what
it places changes in a step (a child arrives, leaves or moves in the order, or the layout's
own state changes), every child glides from where it is to where `place()` now puts it, over
`duration` milliseconds:

```declare
class RowOrStack extends Layout [
    stacked: boolean = false,
    place() {
        const W = this.contentExtent("width"), kids = this.laid(), n = kids.length
        const cw = Math.floor((W - 8 * (n - 1)) / n)
        return kids.map((c, i) => this.stacked
            ? ({ x: 0, y: i * 48, w: W, h: 40 })
            : ({ x: i * (cw + 8), y: 0, w: cw, h: 40 }))
        }
    ]


App [ width = 440, height = 200, fill = white, textColor = white, fontSize = 14,
    flip() { box.layout.stacked = !box.layout.stacked },
    Button [ x = 20, y = 12, label = "Flip", textColor = black, onClick() { app.flip() } ],
    box: View [ x = 20, y = 60, width = 400, height = 140,
        layout: RowOrStack [ glides = true, duration = 450 ],
        View [ fill = 0x2E6FE0, cornerRadius = 8, TextLabel [ x = 10, text = "one" ] ],
        View [ fill = 0x12A594, cornerRadius = 8, TextLabel [ x = 10, text = "two" ] ],
        View [ fill = 0x8F6F28, cornerRadius = 8, TextLabel [ x = 10, text = "three" ] ]
        ]
    ]
```

Click Flip, and click again during the glide: the children turn toward the new arrangement from
where they are. A change that is itself moving is followed frame by frame instead of glided:
a child whose height is sprung pushes its neighbors as it grows, and a window being resized
re-places the children at once. A glide moves only positions and sizes. A child that arrives is
placed where it belongs and comes in through its own `enterAnimation`; a child whose record
leaves keeps its place while its `exitAnimation` plays, and then the others close up. When the
person asks for reduced motion, a gliding layout places its children at once.

## A holder and the view inside it

Scale and rotation take up room: a view at `scale = 0.5` occupies half the space, for painting,
for pressing and for its layout ([Layout](declare-docs:guide:layout@scale-and-rotation)). So a
row that tilts as it is thrown, or a tile that grows under the pointer, moves the layout around
it. When the motion should leave the layout alone, use two views: a **holder** that the layout
places, which stays still and keeps the room, and a view **inside** it that moves, tilts and
scales:

```declare-fragment
View [ datapath = :items[], width = 100%, height = 48,                // the holder, laid out
    shift: number = 0,
    inner: View [ width = 100%, height = 100%, x = { parent.shift },  // inside it, thrown
        rotation = { parent.shift / 40 }, pivotX = { this.width / 2 }, pivotY = 24 ] ]
```

The same split keeps a row's place in a list while the row is dragged, and gives a staggered
entrance its rows' places before they arrive.

## Flying between places

Some changes show one thing in two places: a tile that opens into a page, an underline that
moves to the tab you picked, a thumbnail that becomes the whole picture. Give the two views the
same [`matchKey`](declare-docs:View.matchKey), and give the one that comes and goes a
[`MatchedFlight`](declare-docs:MatchedFlight) as its animation both ways:

```declare
App [ width = 360, height = 260, fill = #EEF1F5,
    open: boolean = false,
    tile: View [ x = 20, y = 180, width = 60, height = 60, cornerRadius = 14, fill = #2E6FE0,
        matchKey = "card", onClick() { app.open = true } ],
    big: View [ x = 80, y = 20, width = 220, height = 150, cornerRadius = 18, fill = #2E6FE0,
        matchKey = "card", visible = { app.open }, onClick() { app.open = false },
        enterAnimation = fly, exitAnimation = fly,
        fly: MatchedFlight [ ] ]
    ]
```

Press the tile: the card grows out of it. Press the card: it shrinks back into the tile. While
it flies it is drawn above every clip, and the tile is hidden until it lands. `duration` and
`bounce` set how it moves.

**When something else moves with it**, such as a page fading in behind the picture, the page
needs a value to follow. Give the page its own animation instead. Any view inside it with a
`matchKey` flies along that animation, from where its match is:

```declare
App [ width = 400, height = 260, fill = #EEF1F5,
    open: boolean = false,
    tile: View [ x = 20, y = 20, width = 64, height = 64, cornerRadius = 14, fill = #2E6FE0,
        matchKey = "card", onClick() { app.open = true } ],
    page: View [ width = 100%, height = 100%, visible = { app.open },
        enterAnimation = presence, exitAnimation = presence,
        t: number = 0,
        presence: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 500, bounce = 0.15 ],
        View [ width = 100%, height = 100%, fill = white, opacity = { parent.t } ],
        big: View [ x = 20, y = 20, width = 360, height = 150, cornerRadius = 18, fill = #2E6FE0,
            matchKey = "card", onClick() { app.open = false } ]
        ]
    ]
```

The flight follows `t`, and so does the white behind the card, so the two move in step.

**A page for whichever one was chosen** takes its record with `datapath`, and reads it with `:` inside.
A view that is leaving keeps the record it showed, so the page still has its picture and its words on
the way out, though nothing is chosen any more:

```declare
App [ width = 400, height = 260, fill = #EEF1F5,
    openId: string = "",
    cards: Dataset { { "all": [ { "id": "sea", "name": "Sea", "color": "#2E6FE0" }, { "id": "moss", "name": "Moss", "color": "#12A594" } ] } },
    tiles: View [ x = 20, y = 180, datapath = { app.cards.value }, layout: SimpleLayout [ axis = x, spacing = 12 ],
        View [ datapath = :all[], width = 60, height = 60, cornerRadius = 14, fill = { :color },
            matchKey = { "card:" + :id }, onClick() { app.openId = :id } ]
        ],
    page: View [ width = 100%, height = 100%, visible = { app.openId != "" },
        datapath = { app.cards.value.all.find((c) => c.id == app.openId) },
        enterAnimation = presence, exitAnimation = presence,
        t: number = 0,
        presence: Spring [ attribute = t, to = { exiting ? 0 : 1 }, duration = 500, bounce = 0 ],
        View [ width = 100%, height = 100%, fill = white, opacity = { parent.t } ],
        View [ x = 20, y = 20, width = 360, height = 140, cornerRadius = 18, fill = { :color },
            matchKey = { "card:" + :id }, onClick() { app.openId = "" } ],
        Text [ x = 24, y = 174, opacity = { parent.t }, text = :name ]
        ]
    ]
```

Copying the choice into an attribute in `onChange`, to hold it while the page leaves, comes too late:
it is set just after `visible`, and the flight has already looked for its match.

## Animations that move several views

Most motion is one value with other attributes computed from it. Some motion is a sequence
across several views instead: a dim background darkens, then a card rises, then its title
appears. That is an [`AnimatorGroup`](declare-docs:AnimatorGroup) of ordinary springs and
animators, each with a [`target`](declare-docs:Animator.target), the view it moves:

```declare
App [ width = 360, height = 300, fill = #EEF1F5,
    open: boolean = false,
    Button [ x = 20, y = 20, label = "Open", onClick() { app.open = !app.open } ],
    sheet: View [ width = 100%, height = 100%, visible = { app.open },
        enterAnimation = arrive, exitAnimation = leave,
        scrim: View [ width = 100%, height = 100%, fill = #000000, opacity = 0 ],
        card: View [ x = 20, y = 300, width = 320, height = 180, cornerRadius = 16, fill = white,
            title: Text [ x = 20, y = 20, opacity = 0, text = "One animation, three views" ] ],
        // showing: the dim background, then the card, then its title
        arrive: AnimatorGroup [ process = sequential, duration = 300,
            Spring [ target = { app.sheet.scrim }, attribute = opacity, to = 0.4 ],
            Spring [ target = { app.sheet.card }, attribute = y, to = 100, bounce = 0.15 ],
            Spring [ target = { app.sheet.card.title }, attribute = opacity, to = 1 ] ],
        // hiding: the same three in reverse order
        leave: AnimatorGroup [ process = sequential, duration = 250,
            Spring [ target = { app.sheet.card.title }, attribute = opacity, to = 0 ],
            Spring [ target = { app.sheet.card }, attribute = y, to = 300 ],
            Spring [ target = { app.sheet.scrim }, attribute = opacity, to = 0 ] ] ]
    ]
```

(A sheet or a dialog in an app is the library's, which brings its own motion; this is a scene of
your own.) With `process = sequential`, each member starts when the one before it stops; with
`simultaneous`, they start together. While a group runs, the constraints that would set the
attributes it animates wait, and they resume when the whole run ends. A
[`Keep`](declare-docs:Keep) in a group holds an attribute of any type at a value while the run
lasts, such as a view drawn above every clip or a button disabled. The reference pages for
`AnimatorGroup`, `Animator.target` and `Keep` have the details.

The library's [`MatchedFlight`](declare-docs:MatchedFlight), above, is such a group: about
thirty lines, written with the forms in this section, and a good one to read before writing
your own. Its companion [`ZoomedDetail`](declare-docs:ZoomedDetail) opens a
detail out of the item it belongs to, the way iOS opens an album from its tile: the detail is
laid out once at full size and scaled, so its text and controls do not reflow during the
motion, and a drag from its left edge shrinks it back.

## Designing the motion

The mechanism is a few declarations. The design is where the work is:

- **Choose what stays.** Decide what the person should see persist through the change. In
  the calendar it is the frame around the cells: the same cells, seen closer. The sprung
  values are that decision, written as numbers.
- **Compute everything from one source.** If two constraints state the same fact
  independently, they can disagree during the motion. Keep one value and have everything else
  read it.
- **Look at the middle.** You declare where a motion starts and ends, but people see the frames
  in between. Every frame is a real layout, so you can stop a motion halfway and check it.

## Recipes

Each of these is running in the motion sampler (`apps/motion`), one card each, with its code
beside it: the card's title follows each line, and its class is in `apps/motion/pages/`.

**Coming and going**

- Fade a view in and out: a spring on `t`, `to = { exiting ? 0 : 1 }`, read as opacity. *Sampler: Fade in and out.*
- Slide, grow or blur in: read the same `t` as `x`, `scale` or a blur. *Sampler: Slide, grow, blur.*
- Leave the other way: `to = { exiting ? 2 : 1 }`. *Sampler: In one way, out another.*
- Replace one view with the next: `identityKey` on the changing value. *Sampler: Crossfade.*
- A number whose digits roll: `RollingNumber`. *Sampler: A number that rolls.*
- The library's overlays: `open()`, `close()`, `toast.say(…)`. *Sampler: Dialogs and sheets; A toast.*

**Flying between places**

- A tile that opens into a picture: a shared `matchKey` and a `MatchedFlight`; into a page that moves with it, the page's own animation. *Sampler: Tile to page, and back.*
- An underline built only in the chosen tab, with a `matchKey`. *Sampler: An underline that moves.*
- A picture that opens full size, pans and zooms, and is thrown down to close. *Sampler: A lightbox.*

**Layouts that move**

- A card that opens in place: spring its height. *Sampler: A card that opens in place.*
- Rows that open a gap and close up: `height = { 46 * t }`. *Sampler: Rows arrive and leave.*
- A list that reorders: `glides = true`. *Sampler: A list that reorders.*
- Drag to reorder: the sampler's `ReorderableList` with `ReorderRow`s (a part of the sampler, in `apps/motion/components`, not the library); a `ReorderHandle` in a row lifts it as soon as it is dragged. *Sampler: Drag to reorder.*
- A grid that filters, with leavers shrinking away. *Sampler: A grid that filters.*
- A layout of your own whose `place()` reads its state. *Sampler: Grid to list; Masonry that reflows.*
- Panes that slide open: `Accordion`. *Sampler: Accordion.*

**Gestures**

- Drag and spring back: `hold()` the springs. *Sampler: Drag, and spring back.*
- Throw and coast: `Momentum`. *Sampler: Throw it, and it coasts.*
- Swipe a row away: decide by `predictedDeltaX`, remove the record. *Sampler: Swipe to dismiss.*
- Swipe to show actions: the sampler's `SwipeRow` (in `apps/motion/components`). *Sampler: Swipe actions.*
- Cards thrown aside, tilting as they go. *Sampler: Thrown cards.*
- Pages and a sheet that rest where a throw implies: `Carousel`, `Sheet [ detents ]`. *Sampler: Carousel; A sheet with detents.*
- Pull past the top to refresh: hold a spring with resistance, `raw * 120 / (raw + 120)`. *Sampler: Pull to refresh.*
- Pinch to zoom, throw to pan: `onPinch`, a held spring, `Momentum`s. *Sampler: Pan and zoom.*

**Sequences**

- Rows that enter one after another: `Easing.stagger`. *Sampler: A staggered entrance.*
- Steps from one progress value: `Easing.at` windows. *Sampler: Steps in sequence.*
- Keyframes: `Easing.keyframes`. *Sampler: Keyframes.*
- Phases stepped on by `afterDelay`. *Sampler: Phases.*
- A placeholder, then the content. *Sampler: Loading, then content.*
- Repeating motion: `repeat = { Infinity }`. *Sampler: Loops.*
- A press that dips and pops. *Sampler: Press and pop.*

**Scrolling** ([Scrolling](declare-docs:guide:scrolling@what-a-view-does-while-its-pane-scrolls) explains `scrollBehavior`)

- A header that folds up as the page scrolls. *Sampler: A header that collapses.*
- A picture that scrolls at half speed. *Sampler: Parallax.*
- A bar that fills as the reader goes down. *Sampler: A reading-progress bar.*
- A reveal that plays once when it comes into view. *Sampler: Reveal on scroll.*
- Cards and covers keyed to their trip through the pane: `Scroll.passage`. *Sampler: Cards that rise with the scroll; Covers that grow at the middle.*
- Section headings that stay at the top: `Scroll.stays("top")`. *Sampler: Headers that stick.*
- A row of cards that rests on a card: `scrollSnap = children`. *Sampler: A shelf that snaps.*

**Details**

- Lift under the pointer, dip while pressed: springs reading `hovered` and `pressed`. *Sampler: Lift on hover, dip on press.*
- A path that draws itself, a shape that turns into another: `draw()` reading a sprung value. *Sampler: A line that draws itself; A shape that becomes another.*
- Letters that arrive one by one. *Sampler: Letters in sequence.*
- A card that turns over: `rotateY` under a `perspective`. *Sampler: A card that turns over.*
- A highlight that slides between choices: `Segmented`. *Sampler: A segmented control.*
- Reduced motion: read `@theme.reduceMotion`; keep the fade, drop the travel. *Sampler: Reduced motion.*

The sampler's last group, **Mobile patterns**, puts these motions together as an app uses
them: a phone's own patterns, such as a mail list with swipe actions, a photo library and
sheets at several heights, each a class in its own folder in `apps/motion/demos/`. They are
drawn in iOS's style; Android has the same patterns, or close relatives of them.

---

**What you can now do:** move a whole arrangement from a few sprung values, let a layout glide
its children, keep a moving view from disturbing its layout, fly one thing between two places,
run a sequence across several views, and find a working example of each common motion.

[Next: **Renderers and hosts** →](declare-docs:guide:renderers)
