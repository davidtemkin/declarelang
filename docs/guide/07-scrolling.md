<!-- nav: Scrolling -->
<!-- part: Building -->

# Scrolling

Scrolling looks like several features — a page that scrolls, panes that scroll inside
it, chrome that stays put — but it is one model, and it starts from who does it:

> **Scrolling is the platform's.** It moves a pane on its own time — the user's hand,
> momentum, a glide — and the program never sets where a pane is. It reads the facts the
> platform writes (`scrollY`, `userScrolling`) and makes requests the platform carries out
> when it can (`scrollTo`, `scrollIntoView`): clamped to the content, held until the pane can
> take them, waiting while the user scrolls.

The rest of this chapter is that sentence worked out. The second idea is where scrolling
happens:

> **Every view that scrolls is a pane, the App included, and content scrolls only where it outgrows
> its room.** A layout that fits its window never scrolls; choosing how an app scrolls is
> choosing whose content may outgrow its room.

The App's pane is the host's own scroll — in a browser, the page — and only it gets what the
host does for a page: on a phone the browser's bars collapse as it scrolls, giving the content
the whole screen, and a person's pinch zooms it, the browser's own zoom. So a column of content
scrolls with the App, and what must stay on screen opts out. A region that scrolls on its own,
a list beside a document or a map that pans, is a pane inside the App, with room given to it.
Both are good designs; they answer different layouts.

## The page scroll

An [`App`](declare-docs:App) fills its window. When its content is taller than the window, the page itself
scrolls, and [`app.scrollY`](declare-docs:App.scrollY) reports where it is — the same fact every pane reports.
An app whose content fits, like the calendar, simply has nothing to scroll: a "fixed
window" is not a mode you declare, it is scrolling with nothing to do. `scrolls = none` on the
App says something else, that overflow is cut off and the page does not bounce.

Every pane, the App included, **keeps to its own box**. Overflow along a scrolling
axis becomes scroll range; overflow along any other axis is outside the box — not drawn,
not reachable, contributing nothing. That is why nothing can hand the page a sideways
scrollbar by accident.

## Scrolling panes

Any view can scroll its own content: [`scrolls`](declare-docs:View.scrolls) is an axis — `y`, `x`, or `both`
(`none` is a view's default; an App's is `y`).

```declare-fragment
log: View [ width = 100%, height = 320, scrolls = y,
    rows: View [ layout: SimpleLayout [ axis = y ] ]
    ]
```

**A pane needs room it is given** on the axis it scrolls: a stated height, a share of a
layout's room (`flexes`), a stretch. One whose height comes from its content is as tall as
what it holds, so it has nothing to scroll; it grows, and the page scrolls instead. The
program's check at boot names such a pane.

A finger or wheel on the pane scrolls the pane; elsewhere it scrolls the page. The
nearest pane wins, with native momentum and its own edge bounce, and panes nest to
any depth. Back and Forward return each pane, like the page, to where the user left it,
with no code of yours. Inside a `{ }` body the axis is a string, so compare it explicitly
(`scrolls == "y"`); `"none"` is a truthy string.

**A pane takes the pointer over its whole box**, whether or not it declares a
handler, because answering drags and wheels is what scrolling is. So a scrolling pane
laid over other content hides that content from clicks as well as from the eye.
Anything that must stay clickable goes in front of the pane — later in the body — or
outside it.

## What a view does while its pane scrolls

A view in a pane moves with the content when the pane scrolls: the scroll carries it. Its
[`scrollBehavior`](declare-docs:View.scrollBehavior) says when it should do something
else. The platform runs what it says as it scrolls, so the view never trails the scroll:

| `scrollBehavior` | The view |
|---|---|
| `follows` | moves with the content. The default. |
| `ignores` | stands still in its pane while the content scrolls under it: a bar, a toolbar. |
| `{ Scroll.stays("top") }` | moves with the content until it reaches the pane's top edge, stays there while its section passes, and leaves with the section's end: a heading. |
| `{ Scroll.changes([ … ]) }` | is changed by the scroll: a title that shrinks, a picture that drifts, a card that rises. |

These are the values of the type [`Scroll`](declare-docs:type:Scroll): outside braces `follows`
and `ignores` are written bare; inside braces, `Scroll.follows` and `Scroll.ignores()`.

Why not place such a view from [`scrollY`](declare-docs:View.scrollY)? The platform reports
where a pane is from time to time as it moves, about once a frame at most, and a
constraint reading `scrollY` runs after each report. That is fine for deciding something,
or for how a view looks: a color or a shadow a frame late can't be seen. But a view
*placed* from `scrollY` is a frame or more behind the content it should move with, and
the eye sees it jitter. Moving with the scroll is the platform's job, so the program
describes it, here, and the platform does it.

**Stacking.** Views paint in the order they are declared, except that **a view that
ignores the scroll or stays at an edge paints above its siblings.** It stands still while
they scroll past, so it belongs over them. So a bar or a heading is declared where it
belongs, first: it takes its place in the layout, it is first for Tab and for a screen
reader, and it still paints over what scrolls beneath it. A view held still *behind* the
content, a backdrop the page scrolls over, says so:
`{ Scroll.ignores({ onTop: false }) }` paints in declared order, so a backdrop is declared
first.

A view has one scroll behavior. Where a design wants two, they are two views, one inside
the other: a bar that ignores the scroll, with a background inside it that the scroll
changes. A view's children go where it goes.

### Standing still: `ignores`

A header that must not scroll away:

```declare-fragment
App [ layout: SimpleLayout [ axis = y ],
    bar: View [ scrollBehavior = ignores, width = 100%, height = 56, fill = #10202C ],
    column: View [ width = { Math.min(680, app.width - 48) }, x = center,
        layout: SimpleLayout [ axis = y, spacing = 24 ]
        ]
    ]
```

The bar is the first view in the page's layout, so the layout gives it its room and the
column starts below it. It stands still while the page scrolls, and paints over the column
as it passes beneath. It stands against its own parent's scroll, so a view that ignores
the scroll is a child of the App (for the page) or of a pane: one declared deeper, inside
a screen that does not scroll, moves with that screen, and the boot check names it.

**A bar at the window's foot** sits outside the layout, placed with `y = end`:

```declare-fragment
App [ edges = cover,
    bar: View [ scrollBehavior = ignores, ignoreLayout = true, y = end, width = 100%, height = 64,
        Button [ x = 16, y = 10, width = { parent.width - 32 }, label = "Pay" ] ]
    ]
```

The browser itself holds it against the window's bottom edge, so it stays put while a
phone's browser shows and hides its own bars and while the page bounces past its end. A
position written from `app.hostHeight` follows those a frame late, and the bar jumps.

A phone's on-screen keyboard covers the window's foot while it is up, and
[`app.keyboardHeight`](declare-docs:App.keyboardHeight) says by how much: `0` with none, and
always on a desktop. A bar there lifts what it holds by it (as bottom padding), or steps aside
while someone types.

A bar standing against an edge also tells the keyboard where the pane's view really
starts. When Tab moves to a control the pane has to bring into view, it scrolls the
control clear of the bar, not under it, and a control scrolled under the bar takes its
focus ring under with it. Nothing is declared for this: such a bar counts when it stands
against an edge, takes the pointer, and covers less than half the pane.

A view may extend past a non-scrolling edge; it is simply not drawn there. On a
scrolling axis, though, past-the-edge *is* scroll range. So a panel that slides over
a scrolling page from its edge is held in a window-sized layer that ignores the scroll:

```declare-fragment
overlay: View [ scrollBehavior = ignores, ignoreLayout = true, width = { app.hostWidth }, height = { app.hostHeight },
    detail: View [ width = 360, height = { parent.height }, visible = { app.open },
        enterAnimation = slide, exitAnimation = slide,
        away: number = 360,                     // how far past the edge it is
        x = { parent.width - 360 + away },
        slide: Spring [ attribute = away, to = { exiting ? 360 : 0 } ]
        ]
    ]
```

The page sees one window-sized layer; the panel sliding in and out of it adds no scroll
range. Closed, the panel is hidden, so Tab and a screen reader pass it by; it is the
[`Spring`](declare-docs:Spring) it names that carries it in and out
([Motion](declare-docs:guide:motion@coming-and-going)). The spring drives `away`, a number of
the panel's own, rather than `x`: a spring owns the attribute it moves, so that attribute
carries no constraint, while `x` stays one and keeps the panel against the edge as the window
resizes. (A panel that asks for something and is put away again is a
[`Sheet`](declare-docs:Sheet), which does all of this:
[Menus, dialogs and overlays](declare-docs:guide:overlays@sheets).)

([`ignoreScroll`](declare-docs:View.ignoreScroll)` = true` stands a view still in the same
way, painted in the order it is declared, as `Scroll.ignores({ onTop: false })` does.)

### Staying within a section: `Scroll.stays`

`Scroll.stays(edge)` keeps a view at one edge of its pane (`"top"`, `"bottom"`, `"left"` or
`"right"`) while its **section** crosses that edge. The section is the nearest ancestor that
lays out its children: in a list of sections, the section the heading belongs to.

```declare-fragment
class Section [ width = 100%, layout: SimpleLayout [ axis = y ],
    heading: View [ width = 100%, height = 36, fill = @theme.colorSurface,
        scrollBehavior = { Scroll.stays("top") },
        Text [ x = 14, y = center, text = :name ] ],
    Row [ datapath = :rows[] ] ]
```

1. Until its section reaches the pane's top edge, the heading scrolls with the content.
2. While the section passes under that edge, the heading stays at it, and the section's
   rows slide by beneath it.
3. When the section's end arrives at the edge, the heading goes with it, pushed off as the
   next section's heading arrives.

It never leaves its section's box. `{ inset: 56 }` keeps it 56 px from the edge, below a
bar that ignores the scroll; `{ within: v }` names another section, any view that contains
it. The heading is an ordinary first child of its section: the layout gives it its room,
and it reads first. Its `x` and `y` stay where the layout put it; only where it is drawn
follows the scroll, as scrolling never changes a view's `y`, so staying never changes the
section's size.

In a list written as one long run of rows, with headings as a kind of row, every
heading's section is the whole list: the headings stay one on top of another, each new one
covering the last. For headings that push each other off, give each group its own view.

### Changed by the scroll: `Scroll.changes`

`Scroll.changes` takes a list of entries. Each pairs a scroll position with values for some
of the view's attributes:

```declare-fragment
title: Text [ x = 18, text = "Almanac", fontSize = 30,
    scrollBehavior = { Scroll.changes([ { scrollY: 0,   y: 40, scale: 1 },
                                        { scrollY: 120, y: 6,  scale: 0.58 } ]) } ]
```

Where the pane's `scrollY` is 0, the title's `y` is 40 and its `scale` 1; where it is 120,
they are 6 and 0.58. Between entries each value moves in a straight line, or along an
easing named on the entry it moves toward (`easing: Easing.cubicOut`); past the first or
last entry, values hold. The values follow the scroll position wherever it is: the scroll
never has to land on an entry. Entries are listed in increasing order and keyed by
`scrollY`, for the nearest pane that scrolls down (the App's page included), or by
`scrollX`; `"end"` is the end of the scroll, and stays the end as content grows. `{ of: v }`
names another pane.

A change sets `x`, `y`, `scale`, `scaleX`, `scaleY`, `rotation` and `opacity`: where a view
is drawn, and how strongly. Everything else about how a view looks, its color, shadow or
blur, comes from an ordinary constraint reading `scrollY`, with no visible lag. While a
change is the view's scroll behavior it sets the attributes it names, overriding the view's
own values for them as a [`State`](declare-docs:State) override does; when it is not, the
view's own values apply. So for someone who asks for less motion:

```declare-fragment
title: Text [ y = 40, scale = 1,
    scrollBehavior = { @theme.reduceMotion ? Scroll.follows : Scroll.changes([ … ]) } ]
```

**A view's trip through its pane.** [`Scroll.passage(v)`](declare-docs:type:Scroll) describes the
stretch of the scroll during which `v` crosses its pane, from its leading edge entering to
its trailing edge leaving. Given as `over`, it makes the entries' key `progress`, 0 to 1
across that trip:

```declare-fragment
class Entry [ width = 100%, height = 64,           // laid out in the list
    card: View [ width = 100%, height = 56,
        scrollBehavior = { Scroll.changes([ { progress: 0, opacity: 0, y: 26 }, { progress: 0.2, opacity: 1, y: 0 } ],
            { over: Scroll.passage(parent) }) } ] ]
```

**Changing a view in a layout.** A layout decides the place of the views it lays out, so a
change can't move, scale or turn one of them: move a view inside it, filling it, as `card`
is inside `Entry` above. The layout keeps the outer view in place and the scroll moves the
inner one. For the same reason the moving view's parent has a size of its own, not one
from its content. Both are refused with the fix. Opacity is free: a change that only fades
a view works on any view.

### Views that depend on a moving one

The values a scroll behavior sets are the program's: `title.y` reads where the title is,
from the scroll position the platform last reported. Anything may depend on them, and what
depends on them follows that report, a frame or more behind the screen. Deciding something
from them shows no lag. *Placing* another view from them does: a badge at
`y = { title.y + 4 }` trails the title and shakes against it while the page scrolls. Put
the two in one view and let that view carry the movement; a view's children go where it
goes. A heading that stays keeps its layout `y`, so a view placed from it goes inside it.

## Moving a pane

[`scrollY`](declare-docs:View.scrollY) and [`scrollX`](declare-docs:View.scrollX) are **facts**: the platform writes them as the user scrolls, and
you read them — a header that fades as the page scrolls is
`opacity = { 1 - app.scrollY / 200 }`. Assigning one is a compile error. To move a
pane, ask:

- `pane.scrollTo(y)` — go to an offset; [`scrollTo(Infinity)`](declare-docs:View.method.scrollTo) means the far end.
  Add a glide with `scrollTo(y, { duration: 300 })`.
- `pane.scrollToX(x)` — the same for the horizontal axis.
- `pane.scrollTo({ x, y })` — one request for both axes, with the same optional glide.
- `pane.scrollBy(dx, dy)` — move relative to where it is.
- `view.scrollIntoView()` — bring a view into its nearest pane's visible area.
- `scrollStartY = …` — where a pane starts, applied once.

A request goes as far as the content reaches, and a pane that cannot take one yet (hidden,
not laid out) holds it until it can. A request past the end of content still to arrive —
`pane.scrollTo(2400)` while the rows load — waits for it: the pane goes as far as it can
now and follows the content as it grows, until it reaches the offset asked for. The reader
scrolling, or another request, lets it go. (This is the vertical axis; a horizontal
request stops at the end the content has when it is made.)

## Keeping the reader's place

Content changes size while people read it. An image finishes loading and takes
its real height, a row expands to show its details, earlier entries load in above.
If nothing compensated, each of those would move the text the reader is looking at.

So a pane compensates. Before anything in it changes size, it notes which view
sits at the top edge of its visible area, and how far below that edge the view
starts. After the change, it adjusts its own `scrollY` so that the same view starts
the same distance below the top edge. It does this before the next frame is drawn,
so the reader never sees the content move and come back. Nothing on screen moves.

What that means, case by case:

| What changed | What the reader sees | What happens to `scrollY` |
|---|---|---|
| Something **above** the visible area grew or shrank (an image loaded, earlier rows were inserted) | nothing moves | changes by the same amount |
| Something **on screen** grew (the row being read expanded) | the text at the top stays put; what's below it moves down | unchanged |
| Something **below** the visible area changed | nothing moves | unchanged |
| The pane is **at its very start** (`scrollY` is 0) and something above the old first view appears | the new content comes into view at the top | stays 0 |

The last row is deliberate. A pane at its start shows its beginning, and while a page
is still loading, its beginning is where things arrive: a heading image, a banner. If
the pane held on to the text instead, it would scroll away from the page's top as it
loaded.

This is [`scrollAnchor`](declare-docs:View.scrollAnchor), and its default value,
`content`, is everything above. The view that stays put is the one crossing the top
edge. Inside a long view the pane looks for the smallest view that crosses the
edge, so in a long post it's the paragraph being read that stays put, not the top of
the post.

`scrollAnchor = none` turns it off, for a pane whose contents are meant to move under
the reader, such as a list the reader is reordering by hand.

A [virtualized](declare-docs:guide:collections@virtualization) list works the same
way. Rows that haven't been built yet stand in with an estimated height. When a row
above the reader is built and turns out taller or shorter than its estimate, that's
a size change above the visible area, the first row of the table, and nothing on
screen moves.

## Following the end

A terminal, a build's output or an event log is read from the bottom. When a line is
appended, a reader who is at the bottom wants to see it, and a reader who has scrolled
back to something from an hour ago wants to stay there. Set `scrollAnchor = end`:

```declare-fragment
log: View [ scrolls = y, height = 100%, scrollAnchor = end,
    lines: View [ width = 100%, layout: SimpleLayout [ axis = y ],
        Line [ datapath = :entries[], virtualize = true ]
        ]
    ]
```

- **When the pane is scrolled to the bottom** (within a few pixels), it stays at the
  bottom as content grows or shrinks: a new entry comes into view, and so does the
  full height of the last entry when it expands.
- **When the reader has scrolled up**, the pane keeps their place as described above,
  and new entries arrive below, out of sight. To tell the reader something is there,
  use a constraint:
  `newBelow: boolean = { log.contentHeight - log.scrollY - log.height > 48 }`.
- **A pane with `scrollAnchor = end` opens at the bottom.**
- **The top is just history here.** In a pane read from the bottom, the "very start"
  row of the table doesn't apply: when earlier entries load in above a reader at the
  top, the reader's place is kept like anywhere else.

To take the reader to the bottom, ask for it: `log.scrollTo(Infinity, { duration: 250 })`.
The pane takes a moment to get there, and entries may arrive in that moment. A pane
that isn't at the bottom yet would normally treat them as arriving below a reader who
has scrolled up, and stop following. Because the pane knows this movement is your
request and that it's heading for the bottom, it keeps following, and it arrives at
the true bottom.

## Scrolling while the user scrolls

Scrolling is something the platform does, and the user's hand is part of it. The
fact [`userScrolling`](declare-docs:View.userScrolling) reports it: it becomes true when the
pane starts moving, and becomes false only when the user's scroll is completely
over. That means the finger has lifted or the scrollbar thumb has been let go,
and any momentum afterwards has come to rest. A finger resting on the pane partway
through a scroll, not moving, is still scrolling.

**Your requests wait for the user.** A `scrollTo`, `scrollBy` or `scrollIntoView`
made while the user is scrolling isn't carried out straight away. It's kept, and
carried out when `userScrolling` becomes false. If you make another request in the
meantime, it replaces the one waiting. Your own glides don't make requests wait: a
new request replaces a glide in flight.

**Keeping the reader's place doesn't wait,** because it isn't a request. The content
under the reader has moved, so putting it back is what the reader expects, mid-scroll
included.

In a browser, a finger's scroll is the one exception: the browser moves the pane itself,
and an offset written while the finger drives it would stop its momentum. So while a finger
is scrolling a pane in a browser, a change above the reader is not corrected; when the
scroll is over, the pane simply takes the reader's place as it now is. The reader sees one
shift, never a jump back. A wheel, a trackpad or the scrollbar is corrected at once, and so
is everything in the Mac app and on canvas, where Declare moves the pane itself.

What never works is doing this yourself: reading `scrollY` when something changes and
writing a new position back with `scrollTo`. That runs a settle late, it can't tell
a new entry from a row whose estimated height was corrected, and it argues with
the hand holding the pane. If you find yourself writing it, set `scrollAnchor`.

## Dragging to an edge

When something being dragged — a card, a row being reordered — reaches the edge of a
pane it sits in, the pane scrolls to reveal more, faster the deeper the pointer goes
into the edge — once the drag has travelled toward that edge, so a drag that starts near one
and moves along it scrolls nothing. You write nothing: while the pointer rests there, your
`onDrag` hears the move again every frame at the same root point, so its local `x`/`y` follow
the content, its `deltaX`/`deltaY` grow by what scrolled
and the dragged thing (or a `viewAt` drop test) keeps up. It stops when the pointer leaves
the edge, the pane reaches its end, or the press ends. This scrolling is not the user's
scroll: `userScrolling` stays false, and the dragged view is never the one kept still.

While it is dragged, a view counts toward the size of what holds it from where it was
picked up, not from where the hand has taken it, so the range ends at the real content: a
card dragged past the last row reaches the end and the scrolling stops there, and a box
sized by the card it holds does not collapse when the card is lifted. Where the release puts
it counts from then on.

Which gesture a draggable thing on a scrolling surface gets — and how press-and-hold
lets a quick swipe still scroll — is [Touch and gestures](declare-docs:guide:touch@dragging-on-a-scrolling-surface).

---

**What you can now do:** decide where scrolling lives (the page, a pane, both), keep
chrome on screen with [`scrollBehavior`](declare-docs:View.scrollBehavior), let a pane keep the
reader's place or follow the bottom with [`scrollAnchor`](declare-docs:View.scrollAnchor),
move a pane by request without fighting the person scrolling it, and let a drag reveal
more by reaching an edge.

[Next: **Controls** →](declare-docs:guide:controls)
