The abstract base every layout strategy **extends** — never used directly
(`layout: Layout [ ]` names no arrangement and is a pointed error). A strategy
**is** its `place()`: pure geometry from the strategy's own attributes and its
view's box, one box per managed child. The standard library's strategies are
ordinary Declare classes over this base — `SimpleLayout`, `WrappingLayout`,
`ResponsiveLayout` — and yours is written the same way:

```declare
class Rail extends Layout [
    gap: number = 8,

    place() {
        let x = 0
        return this.laid().map((c) => {
            const box = ({ x })
            if (c.visible) x = x + c.width + this.gap
            return box
            })
        }
    ]


App [
    layout: Rail [ gap = 12 ],
    View [ width = 40, height = 40, fill = tomato ],
    View [ width = 60, height = 40, fill = royalblue ],
    View [ width = 30, height = 40, fill = seagreen ]
    ]
```

**`place()`** is the whole contract — no time, no side effects. `this.laid()`
answers the managed children (the view's children minus any with
`ignoreLayout = true`, and any that never paints, such as an `Audio`), in child order — **replicated instances included**: a
layout composes with datapath replication, arranging one box per record's
instance exactly as it would hand-written children, and re-placing as records
come and go. And the boxes it returns land as the children's ordinary
`x`/`y`/`width`/`height` — readable by any handler or constraint, hit-tested by
`viewAt`, like geometry from any other source. Return one box per laid child,
aligned by index — a plain object naming any of `x`, `y`, `w`, `h`, `vis`, `stretch`.
The boxes' shape declares ownership: carry exactly the attributes the strategy
manages, uniformly across children — a `{ x }` box owns each child's
horizontal position and nothing else, so sizes, fills, and the cross axis
stay the children's own (a child centers itself across a row with the
ordinary `y = center`) — until the strategy's `align` claims the cross axis,
when its boxes carry that attribute too and own it the same way. Invisible children keep their place in the array (skip
them inside `place()`), so a re-shown child needs no special case. Read the
room to divide through `contentExtent` — the arranged view's **content box**,
its extent less its own `View.padding` — and a strategy that answers its own
view's size (as `ResponsiveLayout` does) participates in the same reactive pass.

**Padding is not a layout's business.** The content box belongs to the view
(`View.padding`): `x = 0` in a box you return means the view's *content*
origin, exactly as it does for a child that places itself, so an arrangement
written before padding existed honors it by doing nothing at all. Divide
`contentExtent(size)`, never `this.view.width`, and the inset costs you
nothing to respect.

Assign a strategy to a view's `layout` attribute as a member (`layout: Rail [ gap
= 12 ]`). The runtime re-runs `place()` whenever anything it read changes —
the child set, their sizes, your knobs — and claims exactly the attributes the
returned boxes name, restoring any authored value when the layout detaches or
stops naming them (one attribute, one owner: arranging a child whose `x` is
already bound is a pointed error, not a silent fight).

**Replication composes.** A layout is not only for children you write out by
hand: views stamped by a `datapath` are ordinary members of `laid()`, so a
data-driven list under a layout is arranged exactly like hand-written
siblings — the count may change with every reconcile, and the next pass
simply arranges the new set. A `Dataset` shapes the records; the layout owns
the geometry; neither needs to know the other exists.

For animated reflow, set `glides = true` on any layout, your own included.

## glides
Glide the children to their new places when the arrangement changes discretely: a child
arriving, leaving or moving in the order, or the layout's own state changing. A change that is
itself moving (a sprung size, the room as a window resizes) is followed directly, frame by
frame, so the layout never trails it. Geometry only: a child's `visible` stays its own, and a
child that arrives is placed where it belongs and comes in through its `enterAnimation`, if
it names one. Every layout takes it, the library's and your own:
`layout: WrappingLayout [ spacing = 12, glides = true ]`. Under reduced motion it places at
once.

## duration
How long a glide takes, in milliseconds (300 by default).

## place()
**The method a strategy is.** Declare it in your subclass and the runtime calls it
whenever anything it read changes: return one box per child of `laid()`, aligned by index,
computed from your own attributes, the children's sizes, and the room `contentExtent(size)`
reports. Nothing else — no time, no side effects, no writing a child's attributes by hand.
**Nothing it gives a child may depend on itself**: a width it gives can't be computed from
that width, nor a position from that position, directly or through anything else it reads.
A column may give a child its width and then place the next child by the height that width
produced.

**A box says only what you decide.** Give it `x`, `y`, `w`, `h`, or any subset, and the
attributes you name are the attributes this strategy owns for that child: a box of `{ y }` alone
positions a stack and leaves every width to the children, which is how a child sizes itself
inside an arrangement. What you omit stays the author's.

**A child states facts; read them.** Its natural size (`contentWidth`, `contentHeight`),
its range (`minWidth`, `maxWidth`, `minHeight`, `maxHeight`), whether it `flexes` (and by
what weight) and whether it `shrinks` are ordinary attributes of the child, there for your
`place()` as they are for the library's. A size you give in `w` or `h` is kept within the
child's range by the runtime, so a strategy of your own honors ranges without code.

**`stretch` fills only what the content decides.** `stretch: { h: 80 }` in a box makes
that child 80 tall **only if its content would otherwise decide its height**; a child that
states a height keeps it, and nothing is refused. It is how a row of your own fills
itself: stretch to `viewExtent("height")` unless `sizedByChildren("height")` (the row's
own height, a scrolling pane held to the page), else to the tallest child. Measure the tallest by each
child's content (`contentHeight`), never its height, or the line holds itself up once the
tallest shrinks. A view sized from its children is as large as what its layout placed,
stretched children included.

**Say how long the run is, when you size a child along it.** A view's content size is
what it holds with nothing in it giving way, and when your `place()` shrinks or flexes
children, only it knows that length: return `{ boxes, contentWidth: n }` (`contentHeight`
along a column) instead of the bare boxes, and `n` is the view's content size on that axis,
its padding added by the runtime. Work `n` out from what the children bring, before the room
is applied (each child you size at its own content size, or its minimum if it flexes), never
from the boxes the room has just made: a parent sizing this view from its content would
otherwise be reading its own answer. An arrangement chosen by the width it is given (a plan
per width, columns cut from it) has no content width: return `contentWidth: null`, and a
rule that reads it is refused, since the view would be measuring what it arranges. A
`place()` that returns its bare boxes leaves the content size to what it draws.

The base takes your boxes from there and installs them as claims, so `place()` never
mentions ownership — and never mentions padding either, since the coordinates it returns
are already the view's content coordinates.

## sizedByContent()
Whether `child`'s size on `"width"` or `"height"` is decided by its content: it states no
size of its own (a literal, a constraint or a percent, in its class or where it is used),
or this layout's `stretch` is what gives it one. What a `stretch` in a box fills; a
`place()` that measures a line from the children it stretches asks it, and counts those
children by their content instead.

## laid()
The children this layout manages, in order — **the one definition of what a strategy is
responsible for**, and the list your `place()` must return boxes for, aligned by index.
Invisible children are included so a skipped child still gets the place it would occupy;
that is what makes re-showing one need no special case. Replicated children are included
too: a `datapath` stamp is an ordinary child here, so a custom layout arranges a
data-driven list with no extra wiring.

**This is the method a custom layout is written against.** A `Layout` subclass overriding
`place()` is the sanctioned extension point, and `laid()` is how it reaches the children —
notably, a layout strategy *may* aggregate over them, which constraints may not. The other
half is the room the view gives it, `this.contentExtent("width")` — the arranged view's
extent less its padding — because **a layout answers to the view it is attached to, never to
the window**, which is what makes nested responsive layouts compose.

```declare-fragment
place() {
    let pos = 0
    return this.laid().map((c) => {
        const box = ({ y: pos })
        if (c.visible) pos = pos + c.height + this.spacing
        return box
        })
    }
```

## refuseBaseline()
For a strategy that aligns by `baseline`: the laid child `refuseBaseline(child)` names
declares none. The arrangement never waits on it — place the child at the line's start
and call this — and the kernel speaks the refusal **once per child, at the close of the
settle, and only if the child is attached and still declares none then**: a flow
(`Markdown`, `HTMLText`) claims its baseline when it renders, which can be a moment after
a parent's first pass, and a `null` seen mid-flight may be a claim still on its way. The
checker refuses the same shapes before anything runs wherever the tree is static; this
holds the line for a bound `align` and for children created at run time. The message
names the child's class and the rewrite (declare `baseline: number = { … }`, or align by
`start | center | end`).

## refuseStackBaseline()
`align = baseline` on a **stack** — a y-axis `SimpleLayout`, whose cross axis is x — has no
line to sit on. A strategy calls this once from `place()` and falls back to `start`; the
kernel reports it once per layout. The checker refuses the literal form outright.

## contentExtent()
**The room this arrangement has**, and what a `place()` divides: the arranged view's
**content box** on `size` — its extent less its own `View.padding` on that axis, never
below 0. The number is the view's, not this layout's; a layout simply arranges inside the
room it is given. **Read this, not `this.view.width`** — a strategy that reads the view's
own extent wraps, shares or spaces at the wrong number the moment anyone pads that view,
and one that reads `contentExtent` honors it for free. It is the plain measurement: unlike
`viewExtent` it does not ask whether the view derives that extent from these very children,
so an *alignment band* wants `viewExtent` (which is the content box too). A `place()` in a
`.declare` class calls it directly: `this.contentExtent("width")`.

## viewExtent()
The **band an alignment places children in**: the arranged view's own content extent on
`size` (`"width"` or `"height"`) — or **0 when that extent is measured from the very children this
strategy lays**, where reading it would close the one-pass discipline's forbidden cycle.
Fold it in with `Math.max(line, this.viewExtent(size))` to center or end-align: on a view
that sizes itself from its children the answer is 0 and the line stands (and the two agree
anyway — an aligned run's extent *is* its widest child); on a view that was told its size
the band is the box the author drew, which is what `align = center` has always meant. To
stretch, the band replaces the line on a view that has a size of its own — ask
`sizedByChildren(size)`, since a band of 0 can be either — so a child larger than the view
is held to it. The read is tracked, so a
parent that resizes re-places its aligned children.

## sizedByChildren()
Whether the arranged view's extent on `"width"` or `"height"` is measured from the very
children this layout places: it states no size on that axis, or the size it states reads
them (`width = { this.contentWidth + 16 }`). There `viewExtent` answers 0 and the line
stands. A view given its size — a literal, a percent, a `{ }` that reads no laid child,
another layout's allocation — answers false, even while that size is 0: a column 100% of a
window not yet measured, or a drawer closed to nothing, still has a band, and it is 0.
