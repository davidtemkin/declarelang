The stacking idiom: siblings placed one after another along
`axis`, in child order, `spacing` apart (negative overlaps). The cross axis
and all sizes stay the children's own — a child centers itself across a row
with the ordinary `y = center`. Invisible children are skipped and their
space reclaimed; a skipped child still gets the place it would occupy, so
re-showing it needs no special case. A child with `flexes = true` takes a
share of the run's slack along the axis: a list that fills the room between a
header and a footer, or an empty `Spacer` (between two groups it pushes them
apart; one on each side centers the run).

**How a run shares its room.** Every child keeps its own size along the axis,
except the ones that flex or shrink. If the run is too long for the view, the
children with `shrinks = true` give way, in proportion to their size, down to
their `minWidth` (`minHeight` in a column). If room is left, the children that
flex share it by weight (`flexes = 2` takes twice what `true` takes), each
within its range. A run that only shrinks needs a view with a size of its own;
sized from these children, it is never short.

The whole strategy is one pure `place()` — one box per laid child, aligned by index —
which a subclass may override, calling `super.place()` for the stacking boxes.

**Padding is the view's** (`View.padding`), and this stack obeys it without
knowing it exists: it arranges inside the room the view gives it, so a run
placed at `0` starts at the content origin, the cross-axis band `align` works
in is the room *between* the insets, and a view that sizes itself from the
stack grows by both. The inset reaches **every** child, on both axes,
`align = none` included — a child placing its own `x = 0` sits on the content
edge, not the view's, because the content box is the parent's and not this
arrangement's.

```declare
col: View [ x = 20, y = 20,
    layout: SimpleLayout [ axis = y, spacing = 8 ],
    View [ width = 160, height = 24, cornerRadius = 6, fill = steelblue ],
    View [ width = 120, height = 24, cornerRadius = 6, fill = cadetblue ],
    View [ width = 190, height = 24, cornerRadius = 6, fill = slategray ]
    ]
```

## axis
Which way children stack: `y` (the default) or `x`. **A bare literal, not a string** —
`axis = x`, and note that `x` here is the axis token, not the position attribute.

## spacing
The gap between adjacent children. **Negative overlaps them**, which is how a stack of
cards or avatars is built.

## align
The **cross axis** — `y` on a row, `x` on a stack. `none` (the default) leaves it to the
children, who place themselves with the ordinary `y = center`. `start | center | end`
aligns every child within the **band**: the view's own cross **content** extent — so a
column `width = 260` centres a `width = { parent.width - 32 }` child at 16, with the slack
split evenly, and a column at least so wide, `width = { Math.max(104, this.contentWidth) }`,
centres its children in all of that width. A view with no cross size of its own is as wide as its
widest child, the **line**, and they align within that. A child wider than the band starts where
the band does, so it never hangs out both sides.
`stretch` makes every child its content sizes fill the band across the flow, within
each child's range: on a view with a cross size of its own, that size — a row of panes
as tall as the row, a scrolling pane held to the page whatever it holds; on a view sized
by these children, the line — the row as tall as its tallest child, a menu's items as
wide as its widest. A child that states its own size keeps it (an avatar of 32 beside
bubbles that stretch). The line is counted from each child's content, so it shrinks
again when the tallest one does.
`baseline` — a row only — sits every child on one
baseline: a `Text` reports its own, and a composite **declares** which part carries it
(`baseline: number = { cap.y + cap.baseline }`); a laid child that declares none is
refused by name, at the child, and the checker says so before anything runs. A
flexing child is aligned like any other (a `Spacer` declares a baseline of 0, so a
baseline row takes it as it is). A row of figures and words that must wrap when the view
is narrow is a `WrappingLayout [ align = baseline ]`, which keeps each line on its own
baseline. A bare literal.

## reversed
The run from its **far end** (default `false`): the first child at the end edge — the right
of a row, the bottom of a column — and the rest back toward the start, each child's place
mirrored. On a view with a flow size of its own the run is mirrored within that size less its
padding, so a reversed row of fixed width starts at its right edge; on a view sized by these
children it is mirrored within the run itself. Alignment across the flow is unchanged.
Nothing reverses by default: a row whose order should read right to left asks for it from the
direction in force, `reversed = { @direction == "rightToLeft" }`, which a right-to-left language
gives with nothing set; it may also be a literal, and it may change at run time.

## place()
The whole strategy: one box per laid child, positioned along the axis in child order.
**Every size stays the children's own, except along the axis for a child that flexes
or shrinks, and the cross axis stays theirs unless `align` says otherwise** — then the
boxes carry that attribute too, and own it; under `stretch` a box carries a `stretch`
size, which fills only a child its content sizes. Override it in a subclass
for custom geometry; a `Layout`'s `place()` **may** aggregate over children, which is the
one place that is allowed.
