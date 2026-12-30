The base of every visual thing in Declare — a rectangular **box** with a position, a
size, and decoration (fill, corner radius, border, shadow). Everything you see
descends from `View`: `Text`, `Image`, and every class of yours that names no other base. A plain
`View` is a colored box; give it children and it becomes a container.

Its geometry is set two ways that read the same: literal (`width = 200`) or a reactive
`{ }` constraint the runtime keeps true (`width = { parent.width }`). Children nest
inside the brackets, so the source shape mirrors the visual shape; *how* they are
arranged is the `layout` attribute, not the container's type.

```declare
View [ width = 200, height = 120, fill = white, cornerRadius = 8,
    Text [ text = "hello", x = 12, y = 12 ]
    ]
```

Every attribute below can be asked about in a **running** program:
`window.__declare.explain(path, attr)` returns the live value *and* its provenance
(the owning constraint, its source, its reads); `__declare.help()` lists the calls.
See `docs/operational/introspection.md`.

**Text styling is not here.** The font, color, weight, and `theme` a region of text
renders with are **provided values**, not `View` attributes — they live on the text leaves
(`Text`, `RichText`, `TextInput`), each the region's value or else the theme's.
A `View` draws no glyphs, so it carries none of them; writing `fontFamily`, `textColor`, or
`theme` on a container **provides** the value, and the nearest descendant leaf **reads** it
(nearest-wins, live). See `Text`/`RichText` for the attributes and `@` for the mechanism. The geometry and paint attributes below are the ones a `View` actually owns.

## width
The box's width, in **pixels** (`Length`). Left unset, a view is as wide as its content —
the run a `Text` lays out, the bitmap an `Image` shows, and the boxes of its visible
children (padding included); a view with nothing in it is `0`. Otherwise set a constant,
`100%` (the parent's content box), or a `{ }` constraint. Set it live and children
constrained to it reflow in the same frame; there is no re-layout call. To size to content
with a limit, constrain it: `width = { Math.min(contentWidth, 480) }`.

## height
The box's height in pixels (`Length`), mirroring `width`: left unset, a view is as tall as
its content. A `Text` left unsized takes its natural measured height, so you usually set
`height` only to fix a size, to clip, or to limit growth.

## padding
**The view's content box** — the inset between this box and the room its children live in.
One number insets all four sides; four are `[top, right, bottom, left]`, clockwise from the
top, the one-or-four house pattern `cornerRadius` and `stroke` share. A negative number is
clamped to 0. This is the attribute a fixed inset wants — not a wrapper view, and not the
layout.

**A padded view has an *inside*, and `x = 0` / `y = 0` mean that inside's origin — for
every child.** One a layout arranged, one that placed itself at `x = center`, one with
`ignoreLayout = true`: they all start at the content origin, because a position in this
view is *by definition* measured from the content box. There is no CSS-style split where
an absolutely-positioned child escapes the inset. A layout is not involved — it simply
arranges within the room it is given (`Layout.contentExtent`), so a view with no `layout:`
at all is padded just the same, a `place()` you write yourself honors the inset without
naming it, and **replacing a `layout:` member does not replace the padding** (`padding = 0`
is what takes it away).

**`100%` means the content box; `{ parent.width }` still means the parent's box.** A
percent — and `x = center` and `x = end` with it — resolves against the room you are given,
so `width = 100%` in a `padding = 16` card is the card's width less 32, and a centered child
is centered between the insets. `{ parent.width }` is the deliberate escape hatch — the
parent's literal width, padding and all — and an edge-to-edge child inside a padded box is
that paired with a negative `x`: `x = -16, width = { parent.width }`, the divider that runs
wall to wall across a card. The asymmetry is the point: "the room I am given" and "the
parent's own width" are different questions, and the spelling says which one you asked.

**Paint does not move.** `fill`, `stroke`, `cornerRadius` and `draw()` are all this view's
own box, so a card's background still covers its padding and a border still runs around the
outside of it — nothing about the inset changes what the view looks like, only where its
children begin. The inset lives in this view's own coordinate space, so it scales and
rotates with the box like any other geometry. Hit-testing walks the same content box a
layout places into, so a press finds a child exactly where it is drawn.

**Both insets count toward size.** A view with an unset width or height grows by the pair on
that axis, so a padded panel sizing to `contentHeight` reserves the room under its last
child as well as above its first. A *scrolling* view's extent includes them on all four
sides too: a padded pane stops a full inset past its last child rather than flush
against it.

```declare
App [ fill = white, textColor = black,
    card: View [ x = 20, y = 20, width = 260, fill = whitesmoke, cornerRadius = 10,
        padding = 16,
        layout: SimpleLayout [ axis = y, spacing = 8 ],
        Text [ fontWeight = semibold, text = "Storage" ],
        Text [ textColor = slategray, text = "39.2 GB of 128 GB used" ]
        ]
    ]
```

## fill
What paints the box: a solid `Color` or a `Gradient.linear(…)` — the one attribute, subsuming a
plain background color. `null` (the default) paints **nothing** — an unfilled box is
invisible but still lays out and still catches clicks. In a `[ ]` literal a color is
`#RRGGBB`; inside a `{ }` body it is `0xRRGGBB` (the one place the spelling differs).

```declare
App [
    View [ x = 20, y = 20, width = 260, height = 80, cornerRadius = 8, fill = { Gradient.linear("90deg", 0x1E2A36, 0x0B141B) } ]
    ]
```


## cornerRadius
Rounds the **painted** box (default `0`, square). One number rounds all four corners;
four — `[topLeft, topRight, bottomRight, bottomLeft]`, clockwise from the top-left as
CSS orders them — round each on its own, and a corner given `0` stays square:
`cornerRadius = [0, 8, 0, 8]` rounds only the top-right and bottom-left, `[8, 8, 0, 0]`
is a tab that joins the pane below it. **One value, or four clockwise, is the house
pattern** for anything said per corner or per side: `stroke` and `padding`
read exactly the same way, each list starting at its own first edge — the top for those
two, the top-left corner for this one, because corners are what it names. A list of any
other length is a mistake, never a shorthand. Radii that would overlap along an edge shrink
together, so a radius past half the box is a pill, never a fold. It shapes fill, border,
and shadow — but not hit-testing or clipping: the box stays a rectangle for layout and
clicks. To clip children to the rounded shape, set `clip = true` as well. A `Spring` on
this attribute animates the number form.

## stroke
A border drawn **inside** the box (`Stroke(width, color)`), so it never enlarges the
layout rectangle — the box stays the one geometry fact. `null` by default. Unlike
CSS's `border`, a bordered view and an unbordered one occupy the same space. It is the
view's own paint, so its children paint over it: a child that covers the edge covers the
stroke, and a border meant to sit over content is a child declared after it.

One `Stroke(…)` borders all four sides; **four border them one at a time** — `[top,
right, bottom, left]`, clockwise from the top, the same one-or-four shape as
`cornerRadius`, with `null` in a side's place leaving that side bare. A single rule
under a row is `[ null, null, Stroke(1, #DBE1E9), null ]`; a pair of rails is the top
and bottom entries filled and the sides `null`. Widths may differ per side. Where the
box is rounded a side's band **follows the corner arc and tapers into it** rather than
mitring against its neighbour, so adjacent sides overlap along the curve instead of
meeting on a diagonal seam — the reason the form is written for rules and rails rather
than for a decorative border.
```declare
App [ fill = white,
    row: View [ x = 0, y = 20, width = 200, height = 44, fill = whitesmoke,
        stroke = [ Stroke(1, #DBE1E9), null, Stroke(1, #DBE1E9), null ] ]
    ]
```

## shadow
A drop shadow on the box (`Shadow(dx, dy, blur, color)`), the CSS box-shadow shape
minus spread. `null` by default. The same value shadows glyphs as `Text.textShadow`,
and the painted **alpha** of any subtree inside a `visualFilter` list — one `Shadow(…)`, three
sites, one look (its `blur` is the box-shadow radius everywhere).

## visualFilter
The view's own painted subtree, filtered as a **group** — children included — before
`opacity` and `blendMode` land. One function or a bare list:
`visualFilter = VisualFilter.blur(3)`, `visualFilter = [VisualFilter.blur(2), VisualFilter.brightness(0.8)]`, `visualFilter = { [VisualFilter.blur(k), VisualFilter.saturate(1.4)] }`.
The functions are `VisualFilter.blur(radius)`, `VisualFilter.brightness(k)`, `VisualFilter.contrast(k)`, `VisualFilter.saturate(k)`,
`VisualFilter.grayscale(k)`, `VisualFilter.invert(k)`, `VisualFilter.sepia(k)`, `VisualFilter.hueRotate(deg)`, `VisualFilter.colorize(color)` — the group's
alpha in one color, what `Image.tint` is sugar for — and `Shadow(dx, dy, blur, color)`, which
here shadows the painted **alpha** (a badge with a transparent background casts its own
outline) where the box `shadow` attribute casts the rectangle. Lengths are **view units** and
scale with the view's transform; the output may bleed past the box (a blur's 3σ, a shadow's
reach) and layout ignores the bleed. A filtered view isolates blending and backdrops inside
it. Paint only, never input — a blurred button is still its box. `null` (the default) is none.
The same vocabulary, sampled **beneath** the view, is `backdrop`.

## outsidePress
**Internal.** What a press **aimed past** this view does while it is shown — the router's side of
`Floating.pressPolicy`, read before the press is delivered. `none` (the default) for every ordinary view.
`dismiss`: the view hears `onOutsidePress` and the press goes no further (a menu).
`dismissAndDeliver`: it hears `onOutsidePress` and the press goes on to what was pressed (a
popover). `block`: the press goes nowhere and the view stays (a dialog). `ignore`: the press
goes on as if the view were not there (a toast). Open overlays are walked top first: one
that lets the press go on hands it to the next one down. The library's overlays set this for
you.

## scrollBelow
**Internal.** The router's side of `Floating.scrollPolicy` — what a scroll aimed past this view does while it is shown: `none`
(the default), `block` (nothing behind it scrolls), `allow`, or `dismiss` (it hears
`onOutsidePress` and the scroll goes on). An overlay's other policy, beside `outsidePress`.

## paintsIn
Where the view **paints** when that is not where it is declared: a view reference, `null`
(the default) for its parent. The view stays in its declared place for everything it reads,
owns and is discarded with; it draws, and is hit, inside the view named here — above that
view's own children, later arrivals above earlier ones — with its `x`/`y` in that view's
coordinates. Its declared parent's layout and auto-size leave it out. Because it is an ordinary
attribute, moving between layers is a constraint:
`paintsIn = { minimized ? app.dock.parked : null }`. The expert move, for programs built of
layers — a desktop's windows and dock, a palette above documents.

## mask
A soft alpha mask over the view's painted (clipped) subtree, applied before `opacity`:
a gradient's **alpha** over the box — `mask = Gradient.linear("180deg",
#00000000, #000000FF)` fades the top out; `Gradient.radial(…)` vignettes — or a **stencil**,
another view whose painted alpha, placed by its own `x`/`y` inside this box, is the mask:
`mask = { stencil }` with `stencil: Image [ visible = false, … ]` as a child is the idiom.
A masked view isolates. Paint only. `null` (the default) is none. On the DOM renderer a
stencil must be an `Image` or a view with `draw()` (its alpha is what CSS `mask-image`
can take); the canvas and Mac renderers take any view.

## opacity
Whole-view alpha, `0`…`1` (default `1`). Applies to the view **and its subtree** as a
group, so a fading panel fades its contents with it. It is not inherited by descendants —
its effect already composes down the render tree, so a per-descendant copy would apply it twice.

## ignoreLayout
Opt this child out of its parent's `layout` — the arrangement skips it and it owns
its own position on both axes (the decoration/overlay case: a badge floating over
a laid list). Its size still counts toward the parent's auto-extent.

## flexes
Take a share of the room the parent's layout leaves along its flow. In a column the
layout sets this child's height to that share, in a row its width; the children that
do not flex keep their own sizes, and the flexing ones divide what is left. It is how a
page outline is written: a header, a toolbar, a body with `flexes = true` that takes the
rest, a footer. `true` is a weight of 1; a number weights the share, so `flexes = 2`
beside `flexes = 1` takes two thirds. A share stays within the child's range
(`minWidth`, `maxWidth`, and the heights), and what one cannot take the others share.
Across the flow it is aligned like any other child — a search field that takes a
toolbar's spare width still centres on the row. A `Spacer` is an empty view that
flexes. `SimpleLayout` and `ResponsiveLayout` honor it, and in a `WrappingLayout` a
flexing child takes the rest of the row it lands on; a layout that does not divide a
run ignores it.

## shrinks
Keep the size this child's content gives it along the parent's flow, and give some of
it up when the run is too long for the room: the children that shrink give way in
proportion to their size, down to their `minWidth` (`minHeight` in a column). A
toolbar's title that is whole when there is room and cut short when there is not.
The size its content gives it is its content with nothing in it giving way: a title that
shrinks and holds a name that shrinks is the name's whole width (and the title's padding)
until the run is short, and then both give way.
The layout sizes this child along the flow, so it does not state that size; bound it
with `maxWidth` instead. `SimpleLayout`, `WrappingLayout` and `ResponsiveLayout`
honor it.

## minWidth
The smallest width a layout gives this child: a flexing share, a stretch, a shrink.
`0` (the default) is no limit. On an `App` it is the floor of the size its host gives:
below it the app holds its size and the page pans, instead of reflowing into a shape that
does not work. A field that flexes in a row keeps `minWidth = 120`
however narrow the row gets; in a `WrappingLayout` a flexing child with a minimum is a
cell that goes to a new row when its minimum no longer fits. It bounds what a layout
gives, not a size the child states or takes from its content.

## maxWidth
The largest width a layout gives this child; `0` (the default) is no limit. A flexing
share that would pass it holds there, and the other flexing children share the rest.

## minHeight
The smallest height a layout gives this child; `0` (the default) is no limit.

## maxHeight
The largest height a layout gives this child; `0` (the default) is no limit — a
stretched child stays within it.

## ignoreClip
Opt this child out of its parent's `clip`: outside the parent's frame it still
paints *and* still hits — frame chrome that straddles the frame (a window's
resize halo; a badge poking out of a clipped card). Parent-scoped — an ancestor's
clip above still applies — and the child is exempt from the parent's auto-extent
(frame geometry derives *from* the bounds, so it cannot also define them).

## visible
Whether the view renders and participates in layout-that-skips-invisibles (default
`true`). A `false` view is fully inert — no paint, no hit-testing — but still
constructed, so toggling it is cheap and keeps its state.

## buildWhenShown
Builds what the view holds the first time it is shown, rather than when the program starts
(default `false`). The view itself is made as any view is, with its own values; what it holds,
its children and members at any depth, waits. Until then nothing in it runs (no `onInit`, no
clock, no fetch), and it measures empty, 0 × 0. The first time it and every view above it are
visible, what it holds is built in that frame, before anything is drawn, and the view's own
`onInit` runs after it; from then on it stays built, hidden or not.

It is for parts of a program a person may never open: the pages of a site, the screens of an
app, the chapters of a document. Each one built when it is first shown, the program starts as
fast as the part it opens on, and the first visit to each costs what building it costs.

Nothing outside what it holds may name what it holds, since that does not exist until it is
shown: `app.faq.answer.text` is refused (`DECLARE2011`). Keep what others read outside it, on the
App or in a dataset, and let the inside read that. The view's own formulas wait too: while it
has not been shown, one runs the first time something reads its attribute, or else when the view
is first shown. `visible` is the exception, since it says when that is. A formula that reads what
the view holds, such as `height = { this.answer.height + 20 }`, runs once that is built, the first
time the view is shown; until then that attribute has its default value. Reading the view's own
attributes is free; its methods and handlers may reach inside, since a call of one of its methods
builds it first. It is a word, `true` or `false`, never a `{ }` (`DECLARE2010`).

A headless run and static extraction build everything, so a crawler reads the same content
either way.

## clip
Clips the subtree to a shape. `clip = true` clips to the view's **own box**
(reactively on width/height) — the common case; a `ClipPath` value clips to an arbitrary
path. `null`/unset (default) draws children unclipped, even outside the box. Kept
explicit (not implied by `cornerRadius`) so clipping is pay-per-use.

## tooltipLabel
The tooltip text — the layer system's floor (one attribute at the use site): a non-empty
`tooltipLabel` makes this view hover-interactive, and after the theme's delay the auto-provided
`Tooltip` singleton shows the text beside it. Placement, delay, and size are theme data
(`tooltipPlacement` below | above | pointer, `tooltipDelay`, `tooltipFontSize`) — so Cupertino
tips appear near the cursor after ~1s at 11px (the Cupertino help tag), Redmond's above the
control (WinUI), Mountain View's below at ~500ms (M3) — always flipped and clamped inside
the app. Moving between tip-carrying controls while a tip is up retargets instantly; a
press dismisses. Look comes from `tooltipFill` / `tooltipTextColor` / `tooltipStrokeColor`. `""` (the
default) = no tip.

## ignoreScroll
The third member of the opt-out family (`ignoreLayout` — the parent arranges everyone
but me; `ignoreClip` — the parent clips everyone but me): **the scroll carries everyone
but me.** The child stands still while its parent scrolls — still in the window when the
parent is the App, still in the pane when the parent `scrolls` — and
contributes nothing to the scroll range. It opts out of its **own parent's** scroll: a
view nested deeper, under a parent that does not scroll, moves with that parent (the boot
check names it — make it a child of the App, shown with its screen's condition). The
fixed header and the pinned toolbar are this one attribute. A child pinned against an edge
of the pane is chrome the platform reads: a view brought into view by focus (Tab) lands clear of it, as CSS's scroll-padding would
have it, with nothing declared (a link's arrival clears chrome by `App.revealInset`).

Pinned or not, a child paints and takes presses in the order it is declared, in a pane as
under the App: a pinned backdrop declared before the rows is under them, a pinned bar
declared after them is over them.

`scrollBehavior = ignores` stands a view still in the same way and, standing still while
content scrolls past, paints it above its siblings; `ignoreScroll = true` paints it in the
order it is declared, as `Scroll.ignores({ onTop: false })` does.

## scrollBehavior
What the view does while its pane scrolls. The platform runs it as it scrolls, so the view
never trails the scroll, as a view placed from `scrollY` does. A value of type `Scroll`:

- **`follows`** (the default): the scroll carries it with the content.
- **`ignores`**: it stands still in its pane while the content scrolls under it, a bar or a
  toolbar. It stands against its own parent's scroll, so it is a child of the App (for the
  page) or of a pane.
- **`{ Scroll.stays(edge, { within, inset }) }`**: it moves with the content until it reaches
  `edge` of the pane (`"top"`, `"bottom"`, `"left"`, `"right"`), stays there while its section
  passes, and leaves with the section's end. The section is `within`, else the nearest
  ancestor that lays out its children. Its `x` and `y` stay where its layout put it; only
  where it is drawn follows the scroll. `inset` keeps it that far from the edge.
- **`{ Scroll.changes(entries, { of, over }) }`**: the scroll changes it. Each entry pairs a
  position, `scrollY` or `scrollX` (or `"end"`), or `progress` with `over`, with values for
  `x`, `y`, `scale`, `scaleX`, `scaleY`, `rotation` and `opacity`. Between entries each blends
  in a straight line, or along an `easing` named on the entry it moves toward; past the ends,
  values hold. While it is the view's behavior the change sets the attributes it names,
  overriding the view's own values as a State override does; `title.y` reads where the
  title is, from the last reported scroll. `over: Scroll.passage(v)` keys the entries to `v`'s
  trip through its pane, `progress` 0 as it appears to 1 as it is gone; `over` also takes two
  scroll positions. `of` names another pane. A change can't move, scale or turn a view a
  layout places, nor one whose parent takes its size from its content; each is refused with
  the fix: move a view inside it.

A view that ignores the scroll or stays paints above its siblings: it stands still while
they scroll past. `onTop: false` (`Scroll.ignores({ onTop: false })`) paints it in the order
it is declared instead, for a backdrop the content scrolls over.

```declare-fragment
heading: View [ width = 100%, height = 36, scrollBehavior = { Scroll.stays("top") }, Text [ text = :name ] ]
```

## scrolls
Which **axes** of interior overflow this view scrolls — `none` (the default), `y`, `x`,
or `both`. One class overrides that default: an **`App` scrolls `y` by default**, and its
pane is the page itself (see `App`). A scrolling view clips to its box; overflow along a declared axis becomes its
scroll range (live `scrollY`/`scrollX`), and overflow along any other axis is simply outside
its box. The value is a token **string** in a `{ }` body — compare explicitly
(`scrolls == "y"`), never truthily: `"none"` is a truthy string. Chrome that stays put is a **sibling** of the pane, or a child with `scrollBehavior = ignores`.

**A pane takes the pointer.** Declaring an axis says this view answers drags and wheels
over its box, so it is an input participant whether or not it declares a handler, and content
declared *behind* it is not reachable through it — a press on its empty area does not fall
through to whatever sits underneath. Something that must stay clickable belongs in front of
the pane (later in the body), or outside it.

Both backends present the same model; only the overscroll *feel* differs, where the
platform can do better. On DOM the OS owns the scroll — overlay scrollbar, momentum, and
rubber-band overscroll *contained* to this pane, so it bounces on its own edges and never
chains to the page, and sibling panes overscroll independently. On canvas the runtime
manages the offset (clip+translate+wheel), as a single element must.

## scrollY
**A fact, not a settable attribute.** The current vertical scroll offset in pixels of a `scrolls` view —
the **platform writes it** as the user scrolls (and as a glide moves), reported from time to
time; **read it** to decide things or for how a view looks: `opacity = { 1 - app.scrollY / 200 }`.
A view that moves with the scroll is a `scrollBehavior`, which the platform runs as it scrolls;
one placed from `scrollY` trails it.
Nothing may set it: an assignment and an `Animator [ attribute = scrollY ]` are both
compile errors, each naming the verb. To move the pane, **call `scrollTo(y)`** — a
request the platform clamps to the real range and holds for a pane that cannot take it
yet; add a glide (`scrollTo(y, { duration, easing })`) for the platform's own motion. A
starting offset is declared with `scrollStartY`. The offset is sampled once per settle,
like the pointer: your view of it may trail the pixels by a frame, and the pixels never
wait on you. To reveal a particular view, `scrollIntoView()` on the target already does
the walk.

## scrollStartY
The vertical offset a `scrolls` view **starts at** — applied once, at first layout, the
declared twin of a `scrollTo(y)` on arrival (`scrollStartX` for the other axis). The
`scrollY` fact then reports where the platform actually put it. A test fixture that must
be shot mid-scroll declares this rather than gesturing.

## userScrolling
**A fact, not a settable attribute.** True while the **user** is scrolling this pane: from
its first movement until the finger has lifted or the scrollbar thumb has been let go, and any
momentum afterwards has come to rest. A finger resting on the pane partway through is still
scrolling. A glide your program asked for is not the user's scroll and leaves it false.
While it is true, your `scrollTo`, `scrollBy` and `scrollIntoView` requests wait, and run
when it turns false (only the latest counts). Read it in a constraint to keep a heavy effect
cheap mid-gesture, rather than acting on its edges. Written by the platform's scroll process;
never assigned.

## pullY
**A fact, not a settable attribute.** How far a finger is pulling this pane past its top, in
pixels, while it is: 0 otherwise, and back to 0 the moment the finger lifts. It is the same on
every browser. Where the browser bounces a pane past its edge (Safari on a phone), it is how far
the bounce has carried the content; where it doesn't (Chrome, Android, the canvas renderer's
own scrolling aside), it is the finger's travel past the top, with the same resistance a bounce
has. Pulling down to refresh, or to put a page away, reads it: how far reads the value, and the
release is its drop to 0, whose `previousValue` says how far the pull went.

```declare-fragment
list: View [ scrolls = y,
    trackChanges = ["pullY"],
    onChange(e: ChangeEvent) { if (pullY == 0 && (e.changed[0].previousValue as number) > 70) app.refresh() },
    spinner: View [ height = { Math.min(60, parent.pullY) }, … ] ]
```

## hideScrollbars
A scrolling view that draws no scrollbars, across or down (default `false`). It scrolls as before, by
finger, wheel and trackpad; only the bars are gone. For a sideways strip people swipe through,
such as a row of filter chips or cards, which phone apps show without a bar:

```declare-fragment
chips: View [ width = 100%, height = 44, scrolls = x, hideScrollbars = true,
    layout: SimpleLayout [ axis = x, spacing = 8 ] ]
```

Leave the bars on a pane people read down through: it tells them how long it is and where they
are. (The page itself keeps the browser's own bar; a Mac host keeps its own bars too.)

## scrollAnchor
How this pane keeps the reader's place as content changes size. **`content`** (the
default) keeps the view at the top edge of the visible area where it is: when something above
it grows or shrinks — an image loading, earlier rows arriving — the offset moves by the
same amount, before anything is drawn, so nothing on screen moves. A pane at its very start
stays at its start. **`end`** is for a pane read from the bottom (a terminal, a build's output): at
the end it stays at the end as content grows or shrinks, and away from the end it keeps the
reader's place like `content`; it opens at its end, and `scrollTo(Infinity)` counts as being
there while it travels. **`none`** does nothing, for content meant to move under the reader.
On a view that doesn't scroll, `none` keeps the panes around it from holding on to it: for a mark
that moves about over the content (the focus ring is one), which would take the page with it.
A virtualized list keeps its place the same way, its rows' estimated heights included.

## defaultPlacement
Written on a **class**: names one of the class's own children (at any depth), and the children
its subclasses and use sites write go **into** that child, after the child's own, instead of
beside it. `class Panel [ defaultPlacement = body, body: View [ … ] ]` — a `DetailPanel`
extending it, and a `Panel [ … ]` use site, fill `body`. The class's own children are never
placed. A placed child's `parent` is the child it went into; it is still reachable by name
from the class or use site that wrote it. A `layout:` written with the placed children goes
with them and arranges them there, in place of that child's own; the class's own children keep
the layout the class gives them.

## layout
How this view arranges its children — a reactive `Layout` attribute, not a child and
not the container's type. Defaults to none (absolute `x`/`y`). Assigning a different
layout swaps the arrangement; a layout with `glides = true` glides children to their new
places instead of snapping: `layout: SimpleLayout [ axis = y, spacing = 10 ]`.
Set `layout = null` for explicit none.

## theme
The theme in force here: an instance of a `Theme` class, provided to everything below.
Unset, a view takes the nearest one set above it; the App's is the program's theme
(`SanFrancisco` unless the program gives another). Write one in place to theme a region,
`theme: Paper [ appearance = "dark" ]`, or give one held elsewhere, `theme = { app.night }`.
Read it in a `{ }` body as `@theme`.

## childViews
This view's child views, as a live collection — reading it re-runs when the child **set**
changes. It carries set membership only, not the children's own attributes: `.length` is
live, but `.map(c => c.width)` would wire half of what it reads, so aggregation over a node
collection is refused rather than answered wrongly.

**On a virtualized block it answers with the instances that exist** — a subset of the
records, and it changes as you scroll. That is a fact about the block, not a trap: check
`virtualized` on this same container and you know which kind of answer you are holding
(the flag is declared on the replicated child, but read on the container — see
`virtualized`). The list also includes instances the recycler has parked
(`visible = false`), because they are children.

**For a count of the collection, count the data.** The records are complete by definition;
the instances never claimed to be.

```declare-fragment
count: number = { (app.d.value.rows).length }
```

If you want the window with its logical indices — an accessibility traversal, a diagnostic
— that is kernel API (`blocksOf`, `realized()`, `materializationInfo`).

## identityKey
The value that says which thing a view stands for.

**On a replicated view**, each record's identity, when that is not its `id` field: a field
(`identityKey = :sku`) or an expression of the record's fields
(`identityKey = { :last + "," + :first }`), read from the record alone, since it matches
records to instances before an instance exists. Replication matches instances to records so
a sort, a filter or an edit moves the instances it already has rather than rebuilding them,
and whatever an instance holds travels with its record. By convention a record's `id` field
is its identity, with nothing declared; records with neither are matched as the same object,
or by content where a recompute made fresh ones.

**On a single view**, any value: `identityKey = { app.status }`. A new value is a new view:
the old one goes (through its `exitAnimation`, if it names one, still showing
what it showed) and a fresh one is built and comes in. It is a view replicated over one
record, the place it stands in, whose identity is the value. Use it where a change means a
different thing rather than the same thing changed: the next message in place of the last,
a page about another record, a picture that should not linger while the next one loads.

```declare-fragment
Row [ datapath = :items[], identityKey = :sku ]
status: Text [ text = { app.status }, identityKey = { app.status }, opacity = 0,
    enterAnimation = presence, exitAnimation = presence,
    presence: Spring [ attribute = opacity, to = { exiting ? 0 : 1 } ] ]
```

## virtualize
Virtualize this replicated collection: build the instances near the viewport and leave the
rest logical, reconstructed indistinguishably as you scroll. **Replication metadata** — it
belongs on the node whose `datapath` matches many, beside that path, and it means nothing
anywhere else (a node that replicates nothing has no collection to describe, and the checker
says so).

**A boolean, off by default.** Full materialization keeps `childViews` whole and browser
find-in-page working over every record, and below the size where construction hurts it is
simply faster; above it, this is the one word that changes. There is no automatic mode and
no count to tune: what full materialization costs is construction, which depends on how
rich a row is rather than how many there are.

Like any boolean it takes a `{ }`, and the policy is read inside the replication match — so a
collection can start fully materialized and virtualize when it grows, engaging and
disengaging as the answer changes. What you never write is everything *around* the word: no
row heights, no scroll container, no keys, no overscan tuning, no memoization.

Virtualization needs a scrolling ancestor (`scrolls = y`, or `both`) and — if the block's
parent runs a layout — that layout must stack on `y`. A wrapping gallery, a horizontal strip,
a scatter of pins: those fully materialize instead, deliberately, with an inspectable reason.
Read `virtualized` on the container to see whether it engaged.

```declare-fragment
Row [ datapath = :rows[], virtualize = true ]
```

## classFor
The class this element is built as, chosen by a value. Two uses: on a list's rows, each
record's class (the records of one collection are different things — a paragraph, an image, a
heading); on one child, the class a value names — a setting, the app's state, or a class an
app using yours supplies — built again as the new class when the value changes.

The class written at the use site is the **base**: the default, and the type the rest of
the line is checked against. The body reads the record and names that class or one of its
subclasses, and the checker holds it to exactly that. It reads only the record — its choice
is the record's own — so a record whose kind changes gets a new instance of the new class in
place of the old one.

```declare-fragment
Block [ datapath = :blocks[],
    classFor = { :kind == "image" ? ImageBlock : :kind == "heading" ? HeadingBlock : TextBlock } ]
```

With more kinds than a condition reads well, a function in `script { }` chooses, called with
the fields it needs, and answers the class's name: `classFor = { blockClass(:kind) }`, with
`function blockClass(kind: string): string { switch (kind) { … } }`. A member of the program
cannot choose — the choice stays the record's.

**On one child**, the body reads what is around it, as any body does — `parent`, `app` —
and answers the class written on the line or a subclass of it, or the name of one as a string:

```declare-fragment
body: PanelBody [ y = 32, classFor = { parent.bodyClass } ]
```

Everything else on the line applies to whichever class is built, and the child's name reaches
the one built now. When the answer changes the child is built again: its own state (text typed
into it, its scroll position) goes with the old one; what it reads from the app stays. An
answer that names nothing builds the class on the line.

A class per kind is for rows that *are* different things. A row that varies by what state it
is *in* — selected or not, saved or draft — keeps one class and a
[`State`](declare-docs:State) for each variation; a state's children exist only while it
applies. The two nest: a class per kind, with states inside.

## firstVisibleRow
**Read-only** fact, on a view whose children are replicated: the logical index of the first
record any part of which is in view in the nearest pane — the message a chat's date chip
names, the start of "rows 40–58". `-1` when none is. It is the list's, not a row's: a virtualized
list hands a recycled row another record without the row changing anything of its own, so a
row cannot tell you it moved; this can. Read it as `:rows[list.firstVisibleRow]`, never by
having rows report themselves.

## lastVisibleRow
**Read-only** fact: the logical index of the last record any part of which is in view — a row cut
by the bottom edge counts, one that only touches it does not. `-1` when none is.

## rowIndex
**Read-only** fact: this instance's index in the array its replication presents. It is 0
for the first record and follows the record as others arrive, leave or reorder, so a
constraint reading it re-runs when the place changes. For a nested list it is the index
within the group's own array; under `virtualize` it is the logical index, never a window
attribute. A view that no replication made reads `-1`.

```declare-fragment
Row [ datapath = :rows[], fill = { rowIndex % 2 == 0 ? 0xFFFFFF : 0xF4F4F4 } ]
```

Stripes, ranks and "3 of 12" read it; records need no position fields.

## virtualized
Whether **this view's replicated content** is virtualized right now — a content intrinsic,
like `contentWidth` and `contentHeight`, and read-only. `false` unless this view is the
container of a virtualized block, which is every view in a program that never asks for
virtualization.

**Read it on the container, not the template.** `virtualize` is declared on the replicated
child — beside its `datapath = :rows[]`, where `identityKey` lives too — but the block belongs to
the *parent* that holds the instances, so the parent is what answers. A row instance reports
`false`, and that is the honest answer: an instance has no replicated content of its own. In
ordinary speech the list is virtualized, not the row.

```declare-fragment
list: View [ datapath = { app.d.value },                  // ← ask this one
    Row [ datapath = :rows[], virtualize = true ]         // ← declared here
    ]
```

It is **tracked**, so a constraint reading it follows a block engaging or disengaging —
which can happen mid-run, since the policy accepts a `{ }`. And it is what makes
`childViews` legible on a virtualized block: the list is a subset, and this is how you know.

## contentWidth
**Read-only** intrinsic: the width of this view's visible children's bounding box —
the auto-extent, surfaced. A constraint may read it (`width = { Math.min(contentWidth, 480) }`)
to size to content with a cap; assigning it is a compile error.

Its other use is a class that takes content. A class whose instances receive children
from the use site sizes itself to what it was handed with `width = { contentWidth }` — the
children are not the class's own, so nothing else knows their extent.

## contentHeight
**Read-only** intrinsic mirroring `contentWidth` on the vertical axis — the measured
extent of the subtree, for sizing a container to its content, including content the use
site supplied (`height = { contentHeight }` on a class that takes children). It includes the
view's own padding, so `height = { contentHeight }` is the whole height, not the room inside it.


## draw()
Custom drawing: define `draw(d: DrawContext) { … }` on any view, and it paints into its box with
the Canvas2D vocabulary (`d.fillStyle`, `d.beginPath()`, `d.arc(…)`, `d.fill()` — the
`DrawContext` interface, on the Types page). It is **an ordinary method**, overridable like any
other; what makes it paint is who calls it. `View` holds a standing constraint of its own,
`drawing = { record(draw) }`, which runs your method through a recorder when the view
attaches and again whenever something the body read changes — a read of `hovered` or a
data field redraws, nothing else does, and nothing runs per frame. That is the same rule
every method has when a constraint calls it; `draw` is only unusual in that the constraint
is View's rather than yours. A view with no `draw` carries no drawing machinery at all.
Reach for it for graphs, iconography, and treatments the tree cannot style; measure frame
rate as drawn surfaces grow large or change every frame. Bitmaps come in through an
`Image` view: `d.drawImage(pic, …)` takes the view (Canvas2D's three argument shapes),
paints nothing until `pic.loaded`, and that read is what re-records the drawing when the
bitmap arrives — a hidden `Image [ visible = false, source = … ]` is the holder idiom. `d.drawSlices(pic, slice, x, y, w, h)`
draws it nine-slice into a box, as `Image.slice` does: corners at their own size, the rest
stretched, which is how a theme piece skins a control from a bitmap.
**A drawing is not clipped to its box** (`clip = true` on the view clips it), and its text
is Canvas2D's: `fillText(s, x, y)` puts `y` on the baseline and never wraps.

```declare-fragment
gauge: View [ width = 80, height = 80,
    level: number = 0.6,
    draw(d: DrawContext) { d.strokeStyle = 0x2E6FE0; d.lineWidth = 6
                    d.beginPath(); d.arc(40, 40, 32, -Math.PI / 2, -Math.PI / 2 + level * 2 * Math.PI); d.stroke() }
    ]
```

## bounds()
This view's **transformed box in the parent's coordinates** — the bounding box of its
own box, scaled then rotated about the pivot. The footprint: what a layout packs and
what the parent's auto-size measures, and the exterior twin of the local
`width`/`height` (which never change under transform — they are the view's interior
coordinate space). Identity when `scale = 1` and `rotation = 0`. Every read is live, so
a constraint like `width = { this.chip.bounds().width + 20 }` follows a springing
scale.

## footprint()
`bounds()` minus the position: the same transformed box **relative to this view's own
origin** — `x`/`y` are the lead offsets the transform introduces (0 untransformed),
`width`/`height` the footprint extents. It never reads the view's `x`/`y`, which is why
a layout's `place()` consumes this form: a strategy must never read the attributes it
writes. A view tipped in 3D (`rotateX`, `rotateY`, `translateZ`) is measured as if the
vanishing point sat at its own pivot — the exact projection depends on where the view
lands in its parent and on the parent's size, which the layout is deciding — so an
auto-sized reel of flipping digits sizes without a cycle; the hit walk uses the exact
projection. Reach for `bounds()` everywhere else.

## rootBounds()
This view's transformed box in **root-content space** — every ancestor's position,
scale, rotation, and scroll composed (the hit walk's own math). A one-shot query for
handlers, deliberately not a reactive fact: absolute geometry depends on every
ancestor, and a live attribute would re-derive on each scrolled pixel. For the reactive
question — "am I visible?" — read `onScreen` or `visibleRect` instead.

## rootTransform()
The composed similarity from this view's box to root space — `{x, y, scale,
rotation}`: a point `(px, py)` in the view lands at `x + scale·(px·cos r − py·sin r)`,
`y + scale·(px·sin r + py·cos r)`, with `rotation` in radians. The method tier's exact transform; the visibility facts are its coarse, at-rest
companions.

## transformTo()
The composed similarity from this view's box to the **visible box** of another view —
`{x, y, scale, rotation}`, in the same form as `rootTransform()`. The visible box is what
`other` shows, so its own scroll is subtracted: for a scrolling pane it is the pane's box, not
its content, and for the App it is the window. On a scrolled page, `transformTo(app)` differs
from `rootTransform()` by the page's scroll: its `y` is less by `app.scrollY` (and its `x`
by `app.scrollX`). The two may be in different programs: the walk
goes on from a hosted program's root through the island that hosts it, so a program in a
desktop window can place a view of its own against one of the host's (what a `Menu` does
when it opens in the window's layer). A one-shot query, like `rootTransform()`.

## onScreen
Is this view **on screen** — inside the viewport, not scrolled away, not in a hidden
subtree? A coarse reactive fact that flips at threshold crossings, so a constraint
re-derives only when the answer changes: the gate for ambient work
(`running = { classroot.onScreen && app.pageVisible }`) and for load culling. Fed
lazily at the first read — a program that never reads it pays nothing — and measured at
that read, so it is right from the start: a view off screen at boot reads `false` at once,
and a latch on it (reveal on first sight) fires for a view already in view. On the DOM the
feed sees the whole page, so an embedded app's box scrolled off its **host** page
reads `false` too. Read-only.

## rootRect
Where the view is, in the app's coordinates: `{ x, y, width, height }`, live. They are the
App's content coordinates, where a child of the App would stand to cover the view, so the
page's own scroll is part of them; a pane that scrolls inside the App moves them. It follows
layouts, that scrolling, motion and the scales of everything above it, so a constraint that
reads it moves with the view: a flight on a path of the program's own. For where the view is
in the window, take the page's scroll off: `rootRect.y - app.scrollY`. The reactive form of
`rootOrigin()`. Measured from the first read; a program that never reads it pays nothing.
Read-only.

```declare-fragment
flyer: View [ x = { app.tile.rootRect.x + (app.page.rootRect.x - app.tile.rootRect.x) * app.t } ]
```

## enterAnimation
The view's own animation that plays when it appears: built by `exists`, shown by `visible`,
brought in by a State, a record arriving or a new `identityKey`. It plays from its start (the
value its attribute is declared with: declare it where the view comes from, `t: number = 0`;
one that starts where it ends is refused, since the view would come in without moving), so
the view visibly comes in. The view is usable at once, while it plays; an entrance only
changes how it looks. Name one of the view's own springs or animators, written bare
(`enterAnimation = presence`), or a list of them (`[fade, rise]`); or choose in a `{ }` each
time, `null` for none (`{ app.opened ? presence : null }`), and with none the view is simply
there. Nothing enters at launch, nor as the data a source loads first fills a list (first
records the program writes itself do enter), nor as a long list builds rows while scrolling.

```declare-fragment
note: View [ visible = { app.showNote }, enterAnimation = presence, exitAnimation = presence,
    t: number = 0,
    presence: Spring [ attribute = t, to = { exiting ? 0 : 1 } ],
    opacity = { this.t } ]
```

## exitAnimation
The view's own animation it leaves with. When the program removes the view (by `visible`,
`exists`, a State lifting, its record leaving its list, a new `identityKey`), the view doesn't
go at once: it is **leaving**, still drawn but no longer part of the interface. Presses pass
through it, focus moves off it, a screen reader no longer finds it, and it keeps showing what
it showed. `exiting` is true, so the animation's target reads it to know which way to run.
When the animation is at rest the view goes; two seconds at most. Wanted back first, it
returns as the same view and the animation turns round. Name one of the view's own springs,
animators or animator groups, written bare, or a list of them: the view waits for all; or
choose in a `{ }` as it goes, `null` for none (`{ docked ? null : shrink }`), and with none it
simply goes. Most views name the same animation as their `enterAnimation`.

While a view is leaving, its `visible` reads false, as the program asked, and `exiting` says it is
still on screen: `v.visible = !v.visible` pressed again brings it back, and `visible || exiting` is
true until it has gone. An `exists` that becomes true again brings back the same view, not a fresh one.

What is inside a leaving view goes with it, whatever exit it names of its own. Inside means
painted inside: a view with a `paintsIn` layer of its own, as an open popover has, carries itself
out, unless that layer is leaving too.

It makes no difference how `visible` is given: by a formula, a State, or `note.visible = false` in
a handler. A view given its `exitAnimation` only at run time (in `createView`'s props) is hidden at
once.

A view keeps showing the record it showed, a computed `datapath` included, though what it was
computed from is gone in the same step (a page whose `datapath = { app.bird }` goes as `bird`
becomes null). Its `matchKey` keeps running: a view coming in may fly from it while it goes.
A row keeps showing its own record. What it reads from elsewhere is held from the moment its
record has left; a value that changes in the same step as the record leaves (a search term
that also filters the row out) it shows as changed.

## exiting
True while the view is leaving: the program removed it, and its `exitAnimation` is running.
An animation reads it to know which way to go, `to = { exiting ? 0 : 1 }`, and the way out
may be a different place from the way in. `visible` already reads false by then; a value that
should last until the view has gone reads `visible || exiting`. Read-only.

## matchKey
Views whose `matchKey`s are equal, and not empty, show the same thing: a tile and the page it
opens, a thumbnail and its picture full size. When one of them comes or goes through an
enter or exit animation (its own, or one of a view it is inside), it **flies** from where the
other is: its own place holds still, empty, while it travels in the app's own layer above
every clip, its box moved between the other's live rectangle and its own place by the
animation's progress; the other is hidden until it lands. No flight when the other is not on
screen, when more than one is, or when the person asks for reduced motion: it simply comes
or goes. Keys are compared across the program, so a part prefixes its own:
`matchKey = { "coin:" + :id }`. A key is not an `id`: an id names one view, a key one thing
shown in several.

```declare-fragment
pic: Image [ source = :thumb, matchKey = { "photo:" + :id } ]          // the tile
big: Image [ source = :image, matchKey = { "photo:" + :id } ]          // the page, which enters with an animation
```


## matchCopy
On a view with a `matchKey`: it comes and goes as a **copy** of the view it flies from or to,
which stays shown through the flight instead of being hidden until it lands. A photo added
to an album flies to the Albums tab while it stays in its grid: `Flyer [ matchKey = { "photo:" +
:id }, matchCopy = true, enterAnimation = fly, … ]`. `false` (the default): the one thing moves
from one place to the other.

## counterpart()
The one other visible view with this view's `matchKey`, for example the tile a page was opened
from. `null` if there is none, or more than one. Transitions use it to find where a view
animates from and back to; the library's `MatchedFlight` reads it when its run starts.

## matched()
This view or the view inside it whose `matchKey` is `key`, or `null` if there is none. It finds
one view in a list by key without searching the list. The library's `MatchedFlight` uses it: given a
`key`, it flies the view inside its own view with that key, from the view outside with the same
key (its `counterpart()`).

## pinchDevices
Which devices' pinch the view's `onPinch` takes: `all` (the default), `touch` or `trackpad`.
One handler serves both: a trackpad's pinch arrives as the same `onPinchStart`, `onPinch`
(a cumulative `scale`, a `center` at the pointer) and `onPinchEnd` that two fingers make, so a
zoom is written once. A mouse's ctrl+wheel counts as `trackpad`, as the browser reports it
alike, and it is how many mouse users zoom the page: a view that takes it takes that zoom
while the pointer is over it. Narrow it when the product wants the pinch on one kind of
device only: `pinchDevices = touch` zooms a photo under fingers and leaves a desktop reader's
page zoom alone. What a trackpad says differs: no rotation outside Safari, and its pinch ends
a moment after the fingers stop rather than as they lift.

## scrollSnap
Where a scroll comes to rest: `none` (the default), `page` (whole pages, the pane's own
size apart), `children` (a child's start edge at the pane's start), or `centers` (a child's
center at the pane's center, as a picker's wheel or a carousel rests). On the web the
browser's own snapping does it; on the canvas and the Mac the coast is scaled to land on the
nearest point, so a throw keeps its shape and ends exactly there.

```declare-fragment
shelf: View [ scrolls = x, scrollSnap = children, layout: SimpleLayout [ axis = x, spacing = 12 ], … ]
```

## visibleRect
What of this view is visible, **in its own coordinates** — `{x, y, width, height}`,
all zeros when nothing shows. Updates **at rest** (when motion settles and scrolling
quiets), never per frame of a glide — a tile or rung decision wants the flight's end.
Cull margins are your arithmetic on the truth, not a platform knob. Read-only.

## apparentScale
The composed scale from this view's units to **device pixels** — ancestor scales ×
devicePixelRatio. The raster-rung fact: an image pyramid picks its tier from it, a
drawn view its backing density, with no reimplemented transform math and no host
globals. Exact under Declare's own transforms (rotation does not participate); under
a non-similar host transform it is the largest axis ratio — the rasterization
convention. Same at-rest delivery as `visibleRect`. Read-only.

**The phase these facts have — and the one they don't.** All three answer *what is*,
at arrival: a camera flight lands, then a fact-bound tier re-derives, once. They never
answer *what will be* — the platform cannot know where a spring is headed, but **your
app can**, because the camera's target is your own attribute. A prefetch keyed on the
destination (`tierFor(cardH * app.camTarget)`) fires at departure and overlaps the
glide; a tier keyed on `apparentScale` asks on arrival and may land soft, then
sharpen. Those are opposite ends of the same flight, both legitimate: departure-phase
policy is written against your target state, arrival-phase truth against these facts,
and the two compose.

## onClick
Fires when the pointer presses **and** releases on the same view (a true click, not a
stray press) — answered by an `onClick()` handler. The primary interaction event;
`pointerDown`/`pointerUp`/`pointerMove` are there when you need the raw phases. The
handler may take the event, `onClick(e: PointerEvent)`: `e.x`/`e.y` is where the click
landed in this view's coordinates (`e.rootX`/`e.rootY` in root space) — so a chart that
picks the nearest point reads it here, with no position kept from `onPointerDown`.

```declare
App [
    View [ x = 20, y = 20, width = 120, height = 40, cornerRadius = 10, fill = gainsboro,
        onClick() { fill = 0x4169E1 },
        TextLabel [ x = 12, fontSize = 13, text = "click me" ]
        ]
    ]
```

## x
The horizontal offset within the parent's content box, in pixels — `center` and `end`
place the view centered or flush against the far edge. **What a parent's `layout` places,
the child does not declare**: under a row (which places `x`), setting `x` in any spelling is
a compile error naming what to use instead, and a handler writing it while the layout
arranges the child is refused. Use `x` for free-form placement, a `layout` for arrangement,
and `ignoreLayout = true` for a child that must stand apart from its parent's layout.

## y
The vertical offset within the parent's content box — the twin of `x`, with the same
ownership rule: a layout that places `y` (a stack, or a row with `align`) owns it.

## focusable
`true` makes the view a keyboard **tab stop**. Traversal order is the view tree — there is
no numeric tabindex; override `tabOrder()` to reorder within a container. `quiet` makes it a
place the program can put focus (`Focus.focus`) that Tab never lands on: a screen's heading
after the screen changes, a summary of a form's problems. A screen reader reads it, no ring
shows, and Tab goes on from it to the next stop. Inside `{ }` the word is a string:
`focusable = { editing ? "quiet" : true }`.

## restoresFocusTo
Where focus goes when the view that had it, somewhere inside this one, is hidden or
removed: a view that can hold focus then, or `null` (the default). The nearest container
that answers wins, so an inner one overrides an outer one; a list or grid (a `focusScope`
of `stop`) that answers nothing takes focus itself, at its entry. When nothing answers,
focus is cleared and the next Tab starts from where it was. On an overlay it is read as the
overlay closes; `null` there gives focus back to what had it when it opened. It can be a
constraint, read at that moment, so it can depend on what just happened. Focus the program
moves itself meanwhile wins. Focus that goes back this way shows the keyboard ring only if
the focus that was lost showed it: a field edited after a click and closed with Return gives
its list focus without a ring.

```declare-fragment
confirm: Dialog [ restoresFocusTo = { app.deleted ? app.listHeading : null } ]
```

## focusScope
What Tab does at this view's edge. `none` (the default): the view's stops are its
parent's, Tab walks straight through. `stop`: the view is **one** Tab stop and the arrows
move among its members (Right and Down forward, Left and Up back, wrapping; Home and End to
the ends) — a radio group, a segmented control, a row of chips. The arrows follow the
members' order, not where they sit, so in a grid where Up means the row above, the view
binds the arrows itself (`keyBindings`) and moves focus with `Focus.focus`: the movement is
the view's own default, after its bindings, so a binding of its own comes first, and one
that returns `false` hands the key on to the movement. Tab lands on the
member the view names with a `focusEntry() -> View?` method of its own — the selected
segment, the checked radio: a member inside it that can take focus, where null passes —
else the one that last had focus, else the view itself when it takes focus, else its first stop. `capture`: Tab walks into the view
and through its stops (an entry form). `region`: one stop from outside, entered with Enter,
and inside it Tab wraps and never leaves — a window, a pane; F6 and Shift-F6 move between
regions. `modal`: Tab wraps inside and never leaves; a dialog is one. Every scope remembers
what last had focus inside it.

## keyBindings
The keys this view answers, as records: `{ key, command }`, and optionally `label`, `group`,
`args`, `when`, `enabled`, `repeat` and `everywhere` — `label` and `group` are what the
hold-⌘ panel shows. A key walks from the focused view outward —
the view, then each container, out to the App — and the first binding that matches takes it:
the nearest one wins, so a focused slider's arrows come before an App's. `command` names a
method of this view; it gets `args` first, then the key event, and returning `false` hands
the key on to the next binding out. Every class layer's table is read, nearest first — a use
site's, then its class's, then each superclass's — so declaring `keyBindings` adds keys to a
class's own and never takes them away; a record with `command: null` removes one, and the
key walks on.

`key` is spelled the Windows way, `"Ctrl+S"`, `"Ctrl+Shift+Z"`, `"Alt+ArrowLeft"`,
`"Enter"`, `"Escape"`, `"Tab"`, `"Space"`: on a Mac, Ctrl is ⌘ and Alt is ⌥, and `MacCtrl`
is its Control key. The Mac's glyphs are accepted too (`"⌘S"`). `code` matches a physical
key instead, whatever the layout (`{ code: "KeyW", command: "forward" }`), and `"Escape Tab"`
is a sequence. `when` names a method that says whether the binding is there at all; `enabled`
(`false`, or such a method) keeps it but takes the key and does nothing; `repeat: false`
takes a held key's repeats without running; `everywhere: true` lets an App's binding reach
past an open sheet or dialog, which otherwise holds the page's keys back. `command: "native"`
gives the key to the platform: a text field's typing is its editor's this way.

```declare-fragment
editor: View [ focusable = true,
    keyBindings = { [ ({ key: "Ctrl+B", command: "bold", label: "Bold" }),
        ({ key: "Escape", command: "clearAndPass" }) ] },
    bold() { app.bolded = !app.bolded },
    clearAndPass() { app.query = ""; return false } ]
```

## takesAllKeys
This view's `onKeyDown` means every key — a game, a terminal — and hands none on to
`super.onKeyDown(e)`. Saying so is what quiets the warning an `onKeyDown` without `super`
draws. Keys with Ctrl, Alt or a function key still reach the bindings first.

## accessibilityRole
What this view **is** to a screen reader and to every platform's accessibility API — a word,
written once, fixed for the view's life (a `{ }` role is a compile error). It is also a
**contract the compiler checks**: a role reads certain facts and calls certain methods, and a
class that declares it must set them — `slider` needs `accessibilityValue`, `accessibilityMin`,
`accessibilityMax` and the two step methods, and the error names whichever is missing. Any
class meets a role the same way the library's do; there is no list of special classes. `none`
is transparent: the view contributes nothing, and its children are read as its parent's. The
library's controls already declare theirs, so a `Button` or a `Slider` needs nothing more.

On a web page a role is the ARIA role of the same name, with these exceptions: `toggle` is a
`button` with `aria-pressed`, `progress` is `progressbar`, `image` is `img`, `cell` is
`gridcell`, and `textField` is the field's own editable (`textbox`). The facts become their
ARIA states — `accessibilityLabel` the name (`aria-label`), `accessibilityHint` the
description, `accessibilityChecked`, `Pressed`, `Selected` and `Expanded` the matching
`aria-` states, `accessibilityValue`, `Min`, `Max` and `ValueText` the `aria-value…` ones —
`accessibilityHidden` is `aria-hidden`, and a `disabled` control is `aria-disabled`. A test that finds views by role and name finds
them by these.

## accessibilityLabel
The **accessible name** — what a screen reader calls the view. Not the visible `label` a
control shows: an icon button shows nothing and is still named "Close". A button, link, tab,
checkbox or menu item with no accessible name takes one from the text inside it, so
`Button [ label = "Send" ]` needs nothing; set this where nothing visible says what the view
is — a switch, a slider, a drawn control, an icon.

## accessibilityHint
A longer description, read after the name and value — what pressing it does, when the name
alone does not say. Leave it empty rather than repeating the name.

## accessibilityHidden
Whether a screen reader skips this view and all it holds, while it is still seen —
decoration that the words around it already say: an icon beside a word that says the same
thing, a divider drawn in characters. It names nothing either: a button holding a hidden
shortcut glyph is named by its words alone. Not for a control, or a view that holds one —
the keyboard still reaches it, and there it says nothing (the compiler warns); to take a
control away, hide it or disable it. To hide a view from everyone, `visible = false`.

## accessibilityError
What is wrong with this view's value, said with it — "Use at least three letters." — and
empty when nothing is. While it says something the view reads as invalid, and the words are
read after its name. A `TextInput` passes its own `error` here, so a field that validates
needs nothing more; set it yourself on a control of your own that holds a value.

## accessibilityRequired
Whether a value is needed here before the person can go on. Said with the view's name;
whether the value is *right* is `accessibilityError`'s to say.

## accessibilityLive
Whether changes to what this view shows are announced as they happen, without the focus
moving: `polite` waits for a pause, `assertive` interrupts. A status line, a count of results.
A `status` role is polite without saying so.

## accessibilityValue
The value a `slider` or `progress` role reports, in the view's own units — usually bound to
the class's own fact (`accessibilityValue = { position }`). `null` on a progress bar is
indeterminate: busy, with no amount.

## accessibilityMin
The low end of the range `accessibilityValue` moves in.

## accessibilityMax
The high end of the range `accessibilityValue` moves in.

## accessibilityStep
How far one increment moves the value; `Control`'s default step methods use it (a tenth of
the range when unset).

## accessibilityValueText
The value as it should be **spoken**, when the number alone would mislead — "0:12 of 1:05",
"Medium", "3 stars". Read instead of the number.

## accessibilityChecked
Whether a `checkbox`, `switch`, `radio` or checkable `menuItem` is checked — bound to the
control's own `checked` (or what plays that part), never written by hand. `null` is a
checkbox's mixed state.

## accessibilityPressed
Whether a `toggle` — a button that stays down — is pressed.

## accessibilitySelected
Whether this `tab`, `row`, `cell`, `listItem`, `option` or `treeItem` is the selected one.

## accessibilitySort
Which way the column a `columnHeader` heads is sorted: `"none"` (the default),
`"ascending"` or `"descending"`. A screen reader says it with the header's name.

## accessibilityCurrent
Where the person is, among views of the same kind: `"page"` for the link or button of the
page shown now (a navigation's, a breadcrumb's last), `"step"` in a sequence, `"location"`
on a map or a diagram, `"date"` or `"time"` in a calendar, and `"item"` for the current one
of anything else. `"none"` by default. A screen reader says "current page" with the name,
so a nav that marks where you are by color alone is read the same way it is seen.

```declare-fragment
Button [ label = "Pricing", accessibilityCurrent = { app.page == "pricing" ? "page" : "none" } ]
```

## accessibilityMultiselectable
Whether more than one item of this `listbox`, `grid` or `tree` can be selected at once.
`false` by default; a `Table` or `DataGrid` that `selects = "multi"` sets it.

## accessibilityActiveItem
The item inside this composite the keyboard is on, while the focus stays on the
composite itself: a menu's highlighted row, a list's active row, the suggestion a
combobox's field has arrowed to. A screen reader announces it as the keys move, as if it
had the focus (on the web, `aria-activedescendant`). `null`, the default, names none. The
library's `Menu`, `Table`, `DataGrid` and `Combobox` set it; a composite of your own that
keeps the focus while arrows move a highlight sets it the same way:
`accessibilityActiveItem = { activeRow }`.

## accessibilityExpanded
Whether what this view opens is open — an accordion pane, a menu, a list it drops — so a
screen reader says expanded or collapsed. Unset (null) on a view that opens nothing; the
library's controls set it where they drop a menu.

## accessibilityLevel
A `heading`'s level, 1 to 6 — the outline a screen reader's heading navigation walks. A
`treeItem`'s depth, 1 at the top.

## accessibilityPosInSet
This item's place among its siblings, from 1 — "2 of 3". Null takes the place its
replication gives it, which is right for a flat list; a tree's rows, replicated flat, say
where they stand among their own siblings.

## accessibilitySetSize
How many siblings this item is among — the "of 3". Null takes the count its replication
gives.

## onPointerDown
The pointer pressed on the view — the raw press phase. Prefer `click` (press **and**
release on the same view) for a command, and the drag events for a drag; this is for what
must happen at the press itself, such as a thumb jumping to the point pressed.

## onPointerUp
The pointer released. While a press is captured (it began on this view) `pointerUp` still
fires **here even if the release lands off the box**. `canceled` is true when the press was
taken back: the platform took the finger to scroll, or a drag that an ancestor owns took the
press over.

## onPointerMove
Every move of the pointer over the view, **hovering included** — and, during a press that
began over it, every move until release, even outside the box. It goes to the nearest view
up from the one under the pointer that declares it, so a child that takes clicks does not
starve a surface that tracks the pointer; `e.down` says whether a press is under way. It
claims nothing: a drag is `onDragStart`/`onDrag`/`onDragEnd`. Like every pointer event it
carries the point both ways: `x`/`y` in this view's own coordinates (its own units, whatever
scale an ancestor applies), and `rootX`/`rootY` in **root** coordinates — the app's own
space, the one `viewAt` takes. For the pointer's position as a value anywhere on the page,
read `app.pointerX`/`pointerY` instead.

## onDragStart
A press has become a drag: one that wandered past the click threshold, or — on a view that
takes no clicks (`onClick`, `onDoubleClick`, `onHold`, a `link`) — at the press itself. A press
is a click or a drag, never both. It goes to the **nearest view that declares a drag
event**, the pressed view or an ancestor, so a press on a control inside a draggable card
is the control's while it stays put and the card's drag once it wanders. `e.x`/`e.y` are
the press point. **Declaring any drag event is the claim:** on a touch screen a finger
moving on the view drags it instead of scrolling what it sits in — with `onHold` too, only
after a hold; `claim = x | y` keeps the other axis scrolling.

## onDrag
Every move of a drag until release, captured — even outside the box. `deltaX`/`deltaY` are
the pointer's travel since the press in the parent's coordinates, scroll included, so
`x = startX + e.deltaX` keeps the item under the pointer; near the edge of a scrolling pane
the pane moves and `onDrag` keeps arriving.

## onDragEnd
The drag is over: released, or **`canceled`** — Escape, the window losing focus, or the
system interrupting the gesture. Commit on it only when `canceled` is false, and put things
back when it is true. Exactly one `onDragEnd` follows every `onDragStart`.

## onPointerOver
The pointer entered the view — the hover-in moment. For styling, read the `hovered` fact in
a constraint instead (`fill = { hovered ? … : … }`); `hovered` is read-only and kept true by
the runtime. Handle this event only for something that must happen at the moment of
entry.

## onPointerOut
The pointer left the view — the hover-out moment; it also fires when a press is abandoned
off the box. **Over and out belong to the topmost view under the pointer:** moving onto a
child is leaving its parent, so the parent hears `onPointerOut` there. For hover over a
whole region, read `hovered`, which stays true while the pointer is over the view's
children. `hovered` and `pressed` are facts the runtime clears on its own; there is
nothing to reset here.

## onHold
A press held in place for half a second — the tap-hold, equally available to a mouse.
It goes to the **nearest view that declares it**, the pressed view or an ancestor, so a
hold anywhere on a card reaches the card even over a child that takes a tap of its own;
the release then does not also tap that child.
**A hold takes the press**, as a long press does on a phone: its release does not also
click the view held, nor the child the press began on. A hold that decides not to act
hands the press on by returning `false`, and the release clicks as it would have:
`onHold(e: PointerEvent) { if (selecting) return false; app.preview(this) }`. The raw
stream goes on either way, so a hold can open a menu, start a pick-up, or be handed on. Declared **alongside the drag handlers** it changes who owns a touch
finger: the drag's claim engages *at the hold* instead of at touchdown, so a quick
swipe still scrolls the surface underneath and a held finger picks the thing up — the
hold-to-drag idiom for draggables on scrolling surfaces.

## onDoubleClick
The **resolved** pair: a second click on this same view inside the double-click interval
(and, on touch, within a few pixels of the first tap). The desktop rule holds — a third
click starts a fresh cycle, so triple is a double plus a single, not two doubles.

The first click arrives at once, as the platforms deliver it; on a view that declares
`onDoubleClick`, the second arrives as `doubleClick` alone, not as a second `click`. So the single
click's action should be one the double builds on — select on one click, open on two — as a
file list does.

## onTouchStart
The **raw** multi-finger stream, and the layer below the recognized gestures: a finger
landed. `e.touches` is every live finger, `e.changed` the ones this event is about, all in
root coordinates — a gesture engine wants one fixed coordinate space. Reach for it when no recognized gesture fits — two-finger gestures
are `onPinch*`, a tap is `onClick`, a drag is the claim family — because the raw stream
means doing the finger arithmetic yourself.

Declaring any of the touch family **claims** from the browser exactly what that handler
needs to fire, and nothing more.

## onTouchMove
A finger moved. Same payload shape: every live finger, and the ones that moved.

## onTouchEnd
A finger lifted. `e.touches` is what remains down, so the last finger's lift is the one
that leaves it empty.

## onTouchCancel
The system took a finger away — a call arrived, the browser reclaimed the gesture, the
finger left the surface. It is not a lift: nothing was completed, and a gesture in
progress should be abandoned rather than finished. Pair it with `onTouchEnd` in any
handler that holds state across a touch.

## onContextMenu
The platform's context gesture — a right-click, or a two-finger tap on a trackpad —
carrying the point in this view's coordinates. Like `onHold` it goes to the nearest view
that declares it, the pressed view or an ancestor. Declaring it **suppresses the browser's own
menu**, and exactly where it is declared: elsewhere on the page the native menu still
opens. A touch long-press does not arrive here; that is `onHold`, which is the gate touch
context rides.

## onWheel
The wheel turned over the view — mouse wheel, trackpad scroll, or trackpad pinch, which
arrives on the same stream with `e.pinch` true (a ctrl+wheel zoom reports identically).
The event carries the point in this view's coordinates plus `deltaX`/`deltaY`. Declaring
it **claims the wheel** over this view and its subtree — the browser stops scrolling or
zooming the page with it — except over a nested `scrolls` pane, which keeps its own
wheel. A view whose `claim` is `x` or `y` claims that axis only, as it does a drag: a
scroll mostly along the other goes on to the page (a chart that pans sideways leaves a
vertical wheel scrolling past it), and a pinch is the view's. ⌘ +/− dispatches no event
and stays out of reach.

## onPinchStart
Two fingers landed over this view's subtree — the **recognized** two-finger gesture,
so you never do the finger arithmetic (that is what the raw `onTouch*` family is for).
Declaring any of the pinch family **claims the two-finger gesture** from the browser
over this subtree; single-finger pan stays the enclosing regime's — the same
narrowing `claim = x` performs for drags. The event carries `scale` (`1` at the
start) and `center`, the midpoint of the two fingers in root space. A pinch nearly
always drives `scale`/`rotation` of a sub-surface, which is why they ship together.

## onPinch
The fingers moved: `e.scale` is **cumulative** — the spread now over the spread at
`pinchStart` — and `e.center` tracks the midpoint in root space. Typical use:
`onPinch(e) { zoom = anchor * e.scale }`, anchoring on the value at `pinchStart`
rather than integrating deltas.

## onPinchEnd
Either finger lifted (or the browser reclaimed the gesture); `e.scale` is the final
cumulative scale. Latch your anchor here for the next pinch.

## onFocus
The view gained keyboard focus (it is `focusable` and was tabbed or clicked to). Drive a
focus ring off it.

## onBlur
The view lost keyboard focus — the partner of `focus`.

## onOutsidePress
A press — or a scroll — was aimed past this view while its policy (an overlay's
`pressPolicy`, `scrollPolicy`) asked to hear it: the cue for an overlay to close.

## onKeyDown
A key was pressed while the view holds focus; the event carries the key, Tab included. Its
base body is the walk: the key goes on to this view's `keyBindings`, then each container's,
out to the App and the standard table, where Tab moves focus. Take the keys you want and
hand the rest to `super.onKeyDown(e)` — a key you neither take nor hand on stops here, Tab
too. A key with Ctrl, Alt or a function key reaches the bindings first and arrives here only
when none takes it, so a forgotten `super` can't swallow Ctrl+S. For a key that should work
wherever focus is, bind it on the App (`keyBindings`); a `KeyListener` member hears every raw key.

## onKeyUp
A key was released while the view holds focus — the partner of `keyDown`.

## onFilesDrop
Files dropped on the view — from the desktop, a Finder or Explorer window, another app.
`e.files` is each `File`: its `name`, `size`, `type`, `modified`, its `path` within a
dropped folder (a dropped folder is every file in it, at any depth; a file dropped on its
own has none), and a `url` that reads it — an `Image`'s `source`, a `DataSource`'s `url` —
or, in a `DataSource` body, uploads it. Declaring it is what makes the view take drops: a
drag goes to the deepest view under it that declares `onFilesDrop`, or that view's nearest
ancestor that does, by the same hit test a press uses; anywhere else in the program a drop
is refused. Nothing uploads until the program sends it.

```declare-fragment
photos: File[] = [],
well: View [ width = 300, height = 200, fill = { app.hot ? 0xddeeff : 0xffffff },
    onFilesOver(e: FilesOverEvent) { app.hot = true },
    onFilesOut() { app.hot = false },
    onFilesDrop(e: FilesDropEvent) { app.hot = false; app.photos = e.files }
    ]
```

## onFilesOver
Files are being dragged over the view (it declares `onFilesDrop`): `e.count` of them — 0
when the browser does not say — at `e.x`, `e.y` in the view's own coordinates. Fires as
the drag moves; the place to light a drop target.

## onFilesOut
The drag left the view, or ended — the partner of `filesOver`, and the place to put the
light out.

## onClipboardCopy
⌘C, or Edit ▸ Copy, while this view or one inside it has focus (the nearest view declaring
it takes it; with nothing focused, the App). `e.put(text)` puts plain text, which every app
reads; `e.put(type, data)` puts another representation of the same thing, by MIME type —
`"text/html"` for formatting, a type of the program's own for itself. A copy that puts
nothing is left to the platform. A focused text field keeps the command for itself.

## onClipboardCut
⌘X, or Edit ▸ Cut — `onClipboardCopy`'s partner, taken the same way: put the representations, then
remove what was cut.

## onClipboardPaste
⌘V, or Edit ▸ Paste, taken as `onClipboardCopy` is. The event holds what the clipboard offers:
`e.types`, the MIME types on it; `e.get(type)`, one of them (null when absent); `e.text`, the
plain text ("" when none); and `e.files`, pasted files and images as file records. Read the
best representation the view understands. There is no other way to read the clipboard:
pasting is the person's act.

## scrollIntoView()
Scrolls this view into the visible region of its nearest `scrolls` ancestor (or the page),
aligning its top to the viewport top — the imperative partner of the declarative jump-index
pattern. `"nearest"` scrolls the least distance that shows it, and not at all when it is
already in sight; `smooth` glides there. `inset` is room left above it for fixed chrome at the
top of the pane (the `scroll-margin-top` of the web): the view lands that far below the
top, and `"nearest"` counts a view under that band as hidden. It leaves no room below — to bring
what sits under the view into sight with it, reveal the view that holds both. A no-op if
nothing above it scrolls.

## scrollRowIntoView()
On a view that presents a list (its child replicates over records): brings the record at
`index` into view in the nearest scroller, whether its row is built or not — under `virtualize`
a record far from the screen has no row, and the list knows where it lies all the same. `align`,
`smooth` and `inset` are `scrollIntoView`'s: `"nearest"` (the default) moves the least distance
that shows it, and not at all when it is in view whole; `"start"` puts it at the top; `inset` is
room left above it for something pinned there, such as a table's header. Asked from a handler, it
acts once the handler's writes have settled, so a handler can add a record and show it in one
go; asked while the person scrolls, it waits for the scroll to end. An index outside the list
does nothing. A row is asked of its list by its index or its record, never by its view: a list
that windows hands a row one record and then another. A view that presents two lists has a row at
each index in each: the first list's is meant; by record, `scrollItemIntoView` is exact. These are
calls for a handler or a method; a formula reads `rowIndex`, `firstVisibleRow` and `lastVisibleRow`.

## scrollItemIntoView()
On a view that presents a list: brings `item` into view, as `scrollRowIntoView` does its index.
`item` is the record itself, as the list holds it (or the value, in a list of numbers or
strings); one the list does not present does nothing.

## rowOfItem()
On a view that presents a list: the index at which it presents `item` — the record itself, as
the list holds it, or the value, in a list of numbers or strings — or `-1` when it presents no
such item. With `scrollRowIntoView`, it takes a program from "this record", the answer of a find,
to showing it.

## rowOfView()
On a view that presents a list: the index of its row that holds `view` — the row itself, or
anything in it: a button pressed in a row, the field the focus is in — or `-1` when `view` is in
none of its rows. A row's own `rowIndex` answers for the row; this answers for whatever is inside
one, asked of the list, so a list inside a row of another is never mistaken for it. Read the
record as `:items[list.rowOfView(v)]`.

## scrollTo()
Ask **this pane** to go to offset `y` — a **request, not an assignment**: the platform
clamps it to the real scroll range, and a pane that cannot take it yet (hidden, or not yet
laid out) holds the request and applies it the moment it can — so `scrollTo(0)` before
showing a pane simply works. A request past the end of content still to arrive waits
for it: the pane goes as far as it can now and follows the content as it grows, until it
reaches `y` — unless the reader scrolls, or another request comes first. **`scrollTo(Infinity)` means the far end** — "scroll to the
bottom" with no magic number; the clamp resolves it against the range the pane has when it
can finally take it. The `scrollY` fact follows the platform's answer. Call it on the
`scrolls` view itself; to reveal a particular *view*, `scrollIntoView()` on the target
finds the pane for you. A no-op before the view is attached.

**Both axes, or the other one.** `scrollTo({ x, y })` makes one request for both axes of a
`scrolls = both` view, with the same optional glide: `scrollTo({ x: 0, y: 0 })` returns a
large picture to its corner. Leave out an axis to keep it where it is. For the horizontal
axis alone, `scrollToX(x)`.

**The user may be scrolling the same pane.** Scrolling is a process the platform owns, driven
by a hand that does not pause for the program, so a request can arrive mid-gesture and lose —
overridden by momentum, or worse, fighting it. Two habits keep the two from contending. Ask
because something *changed by this much* rather than because the offset is near some value:
a reader who is following the end of a list wants the new content, and a reader who scrolled
up wants to be left alone, and only the first is expressible as growth. And read `userScrolling`
before asking, so a request waits for a hand that is still moving. What does not work is
re-asserting a position every frame; the gesture will win, and the program will spend the
whole gesture losing.

**With a glide** — `scrollTo(y, { duration, easing })` — the request moves the pane over
`duration` milliseconds on the platform's own motion: the browser's smooth scroll, the
native host's tween, the canvas runtime's loop. `easing` names a Declare curve
(`"cubicOut"`, the default; any family token) where the provider can honor one. This is
not an Animator: no Animator semantics, no driven attribute — the pane glides, `scrollY` reports
as it goes, and a **gesture cancels it** (the user always wins). A request that arrives
while a gesture or its momentum owns the pane is dropped.

## scrollToX()
The horizontal twin of `scrollTo()` — the same clamped, held request against `scrollX`,
for a `scrolls = x` (or `both`) view, with the same optional glide. One difference: a
request past the end stops at the end the content has when it is made, rather than waiting
for more.

## scrollBy()
A **relative** request — `scrollBy(dx, dy)`, or `scrollBy(dx, dy, { duration, easing })`
— measured from the current facts: `scrollBy(0, -pane.height)` pages up. The same
clamp, hold and glide contract as `scrollTo()`/`scrollToX()`, on both axes at once.

## rootOrigin()
This view's origin in **root space** (the root's content coordinates — the same space
`viewAt` takes and drag events carry), computed by the one scroll-aware walk the pointer
itself is routed by: translate per level, minus every intermediate pane's offset, the
root's own scroll back at the boundary. The anchor primitive for overlays — a menu opening
at a pointer, a popover dropping under a control — so they land where the view is *seen*,
at any scroll. Hand-accumulating ancestor `x`/`y` is scroll-blind; call this instead.

## scale
A uniform transform — the view's subtree renders scaled about its pivot, and **every
reader agrees on the one geometry**: paint, hit-testing, `rootOrigin`, the parent's
auto-size, and layouts all compose the same transform, so a `scale = 0.5` child really
occupies half its room (the fractal idiom) — where CSS makes transform paint-only and
lets layout disagree with what you see. The view's **own** `width`/`height` stay local
(its interior world is untouched — that is what makes scale mean "the same world,
smaller"); the parent packs the transformed **footprint** (`bounds()`). Pair with
`pivotX`/`pivotY` to choose the center; `1` is unscaled; spring it for zoom effects.

## minScale
The smallest `scale` this view takes: a scale written or computed below it is held here, as
`minWidth` holds a width. How the scale changes — a pinch, buttons — is the program's; this
says only how far it may go. `null`, the default, is no bound. See `maxScale`.

## maxScale
The largest `scale` this view takes: a scale written or computed above it is held here. It
also tells the checking tools how large what is inside can become — a control is judged at
the size it reaches at `maxScale`, against the 24-point minimum for a finger's target ([Touch](declare-docs:guide:touch)).
`null`, the default, is no bound.

## scaleX
Per-axis scale, multiplied with the uniform `scale` — `scaleY = 0.2` squashes a card to a
sliver without changing its width (the frame of a flip). Same pivot, same one-geometry
rule: paint, the hit walk's inverse, `rootTransform()` and the footprint share one matrix.
`1` is unscaled.

## scaleY
The vertical twin of `scaleX`.

## skewX
A shear in **degrees**: `skewX = 20` slants the view's vertical edges by 20°, about the
pivot, composing with scale and rotation in one matrix. `0` is unsheared.

## skewY
The vertical twin of `skewX`.

## rotateX
A rotation about the view's **horizontal axis**, in degrees, about the pivot — the third
dimension, seen through the parent's `perspective`. A card tipped
away foreshortens; past 90° its back shows (`backface`). Hit-testing unprojects, so
`hovered`, `pressed` and `viewAt` name the view where it is drawn. `0` is flat.

## rotateY
A rotation about the view's **vertical axis**, in degrees — the twin of `rotateX`.

## translateZ
A push along the view's own depth axis, in px — toward the viewer while the view is
unrotated, and turned with it by `rotateX`/`rotateY`, so a face of a cube moves out along
its own normal (CSS's `rotateY(…) translateZ(…)`). Under the parent's `perspective` the
view grows as it comes closer. `0` is in the plane.

## perspective
Sets this view as the **eye** for its children's `rotateX`/`rotateY`/`translateZ`: the
distance, in px, from the viewer to the plane, with the vanishing point at this box's
center — CSS's model (`perspective: 700px`). `0` (the default) projects orthographically,
so a rotated child simply foreshortens.

## backface
`visible` (the default) or `hidden`: whether a view turned past 90° about X or Y still
shows (and hits) from behind.

## pivotX
The horizontal center of `scale` and `rotation`, in the view's own coordinates. Defaults
to the origin; set both `pivotX`/`pivotY` to transform about the middle rather than the
top-left.

## pivotY
The vertical pivot — the twin of `pivotX`.

## centerX
Where this view's center is across, in its own coordinates — the point `x = center`
and a column's `align = center` put on the middle of the room. Unset, it is the middle of
the box, `width / 2`. A view whose visual middle is elsewhere says where: a play mark whose
weight sits left of its box's middle, nudged right. Read it like any fact:
`x = { parent.width / 2 - centerX }` is what `center` does.

## centerY
The vertical twin of `centerX`: what `y = center` and a row's `align = center` put on the
middle. Unset, `height / 2`. A `TextLabel`'s is the middle of its capitals, so a label
looks centered however it is centered.

## rotation
Rotation in **degrees**, clockwise, about the same (`pivotX`, `pivotY`) pivot `scale`
uses — and the same one-geometry rule: hit-testing follows the *visible* geometry
through the inverse transform (`hovered`, `pressed`, and `viewAt` all agree with what
you see), and layout and auto-size reserve the rotated frame's bounding box
(`bounds()`), so a rotated card takes the room it visibly covers. Composes with `scale`
in one documented order — scale, then rotate, about the shared pivot. `0` (the default)
is unrotated; spring it for turn effects.

## backdrop
The **frost** — `VisualFilter.frost(radius)` or `VisualFilter.frost(radius, saturation)`; `null` (the default) =
none. What has already painted beneath this view is sampled within the view's **own
painted shape** (its box, rounded by `cornerRadius`, or its `clip` shape), blurred by
`radius`, saturation-scaled, and the view's own `fill` then paints **over** the frosted
sample — a translucent wash over a blurred backdrop, which is how every platform's
material works. Content moving beneath re-frosts; that is the point. Samples reach the
same isolating ancestor `blendMode` does, and like `blendMode` it is paint only — input never
changes. `saturation` defaults to `1`; frosted materials read best around `1.4`–`1.8`.

```declare
App [ fill = #F6F8FA,
    art: View [ x = 10, y = 10, width = 220, height = 120, cornerRadius = 8, fill = { Gradient.linear("90deg", 0xC93B47, 0x2E6FE0) } ],
    panel: View [ x = 70, y = 40, width = 240, height = 70, backdrop = VisualFilter.frost(20), fill = #F9F9FBDB, cornerRadius = 12,
        Text [ x = 14, y = 24, text = "frosted over the art behind it" ]
        ]
    ]
```

## blendMode
The **compositing operator** this view lands with against what has already painted
beneath it — `normal` (the default), or one of the W3C blend modes in camelCase
(`multiply`, `screen`, `overlay`, `darken`, `lighten`, `colorDodge`, `colorBurn`,
`hardLight`, `softLight`, `difference`, `exclusion`, `hue`, `saturation`, `color`,
`luminosity`, `plusLighter`). Declaration order — the z-order you already have — is
the blending order, and blending reaches down to the nearest **isolating** ancestor:
the `App` root, an `opacity < 1` group, a scrolling view's content, an island
boundary. A plain container is transparent to blending, so a `multiply` chip inside
nested layout Views blends against the card under them — which is what you meant.
A blending view blends **as a unit**, children included; compositing is paint, never
input — hit-testing and focus are unchanged. A token string in a `{ }` body, like
`scrolls` — so a blend can be state: `blendMode = { active ? "multiply" : "normal" }`.

## imageRendering
How what is painted inside this view — its **images and drawings**, and everything inside
it — looks when it is shown larger or smaller. `smooth` (the default) blends neighbouring
pixels: right for photographs and for an ordinary interface under a zoom. `pixelated`
shows **every pixel as a solid block**, so pixel art stays sharp: a bitmap's pixels, and a
drawing's at one pixel to each unit of the view. Set it once on the view that holds the
scene; its whole subtree follows, as it follows that view's `scale`.

```declare
App [ width = 300, height = 140, fill = black,
    screen: View [ x = 20, y = 20, scale = 4, imageRendering = pixelated,
        // a ten-pixel mark, drawn at one pixel per unit and shown in sharp 4×4 blocks
        mark: View [ width = 10, height = 6,
            draw(d: DrawContext) { d.fillStyle = "#ffcc00"; d.fillRect(0, 0, 10, 1); d.fillRect(4, 1, 2, 5) } ]
        ]
    ]
```

When the scale — together with the display's own pixel ratio — comes to a whole number of
screen pixels, as at 2× or 3×, the blocks are all the same size. Otherwise they alternate
between the two nearest sizes (at 2.5× on an ordinary display, two pixels and three in
turn): uneven, but still sharp, never blurred — choose a whole-number scale for even
blocks. A smooth curve drawn inside a pixelated view comes out in blocks too; that is the
point. Paint only: hit testing, layout and focus are unchanged.

## scrollX
**A fact, not a settable attribute.** The live horizontal offset of a `scrolls = x` (or `both`) view,
mirrored from the platform's scroll — `scrollY`'s twin, with the same enforcement: the
platform owns it, and an assignment or an Animator aimed at it is a compile error.
**`scrollToX(x)` is the verb** — a clamped, held request, with an optional glide
(`scrollToX(x, { duration: 260, easing: "cubicOut" })` is how the desktop's Files strip
slides a fresh column into view). `scrollStartX` declares a starting offset. Read it for
a paging strip's position or scroll-driven effects.

## anchor
Names this view as a **reveal target** for a location's `@name` suffix
(`#guide/04-structure@intro` scrolls to the view with `anchor = "intro"`).
The anchor namespace is named views (this attribute) plus heading slugs inside
rendered rich text, so a heading needs nothing from you. Resolution prefers views over
slugs, preorder-first.

## claim
The axis a declared drag claims (`claim = x | y | both`, default `both`): `x` keeps
vertical pan with the enclosing scroll regime while the drag owns horizontal — a grid
column's header drag or edge-resize on touch. Scopes an existing drag declaration
(a drag event) or a declared `onWheel` — a wheel mostly along the other axis goes on to
the pane outside; a pinch stays the view's. It never creates either. The guide's
Gestures chapter has the arbitration.

## onRetire
The departure hook — fires once when this view's **presence** ends (its record leaves the
replicated match, or the subtree is discarded), children before parents, with everything
still alive. The exact symmetric of `onInit`'s membership rule: a windowed row's
dematerialization is **not** a departure and never fires it.

## hovered
True while the pointer is over this view — read-only, maintained by the same hit walk that
routes presses, so it agrees with what a click would reach. Read it in a constraint rather
than tracking enter/leave by hand: `fill = { hovered ? @theme.colorControl : null }`. A finger
does not hover, so something revealed on hover needs another way in on touch: `visible = {
hovered || app.lastPointerType == "touch" }` shows it to the finger that cannot hover.

## focused
True while this view holds keyboard focus — read-only, kept by the focus service, so a
constraint reading it re-derives when focus arrives or leaves:
`stroke = { focused ? Stroke(2, @theme.colorAccent) : null }`. It is the same on a
control, a text field and any `focusable` view. Move focus with `Focus.focus(v)`; ask which
view has it with `Focus.getFocus()`, also a tracked read. For the keyboard ring you need
neither — the app's `FocusRing` shows focus for you.

## containsFocus
**Read-only.** True while focus is on this view or on anything inside it, a hosted program's
included — a panel that lights while you work in it, a grid that shows its active cell while
the keyboard is anywhere in it: `stroke = { containsFocus ? Stroke(1, @theme.colorAccent) : null }`.
Re-derives when focus arrives inside or leaves.

## pressed
True while the pointer is down *and* this view was on the chain captured at pointer-down —
read-only. It stays true if the finger slides off and comes back, which is what makes a
button feel like a button; `hovered` alone flickers. The pair is the whole of press
styling: `fill = { pressed ? @theme.colorLine : hovered ? @theme.colorControl : null }`.

## cursor
The pointer cursor shown over this view: one of CSS's cursors, which every platform maps
from, in camelCase (`colResize`, `ewResize`, `grab`, `pointer`, `text`, `notAllowed`); `inherit`,
the default, is the view above's. This is how a resize edge or a drag handle announces itself
before anything is pressed. A view with no handler of its own shows its cursor too, and its
presses pass to the view beneath (a resize edge laid over a window frame); a view with
`pointerEvents = none` never shows its own.

## direction
The direction this view's text runs, a provided value given to everything it holds:
`leftToRight`, `rightToLeft`, or `auto` (from the first strong letter of the text). Unset, it is
the nearest one set above, and with none set, the direction of the program's `language`: an App
whose `language` is Arabic, Hebrew or Persian reads right to left. `@direction` reads it. Set it once on the App, or on the part of the page in
another script, and its Text and fields follow: a right-to-left paragraph is laid out from
the right — its lines start there unless its `textAlign` says otherwise — its punctuation
falls where a reader of that language expects it, and a `TextInput` types from the right.
Letters shape and mixed runs order themselves whatever the direction; this sets the
paragraph's own. Layouts are not mirrored on their own, since most rows are geometry, not
reading; a row that reads asks for it on its layout, `reversed = { @direction == "rightToLeft" }`.

```declare-fragment
App [ direction = rightToLeft,
    Text [ width = 100%, text = "مرحبا بالعالم، هذا نص عربي." ] ]
```

## pointerEvents
Whether this view **and everything inside it** take pointer events: `none` or `auto`.
Unset, a view follows the nearest view above it that sets one, and takes pointer events
when none does.
`none` is for decoration over live content — a highlight rectangle, a full-viewport chrome
overlay — so presses reach what is beneath it, and for a part of the interface switched off
for the pointer: a pane faded out, a section dimmed while something else is under way. Every
view inside it passes presses through too, a control's own insides included (a field in a
`Combobox`, the segments of a `Segmented`), and hover, press and the cursor go with them.

`auto` switches a part back on inside a `none`: that view and what it holds take
presses again, as they would anywhere else. That is what lets a chrome overlay hold a real
panel (the Inspector's own window is exactly that), or a strip that lets presses through
hold one button that takes them.

```declare-fragment
dock: View [ width = { app.width }, height = 76, pointerEvents = none,
    add: Control [ x = end, width = 56, height = 56, pointerEvents = auto, press() { app.adding = true } ] ]
```

The pointer is one of three ways into a view. The keyboard reaches a control until it is
`disabled`, which a container passes to every control inside it; a screen reader passes
over what `accessibilityHidden` covers.

## viewAt()
The tree answers **what is under a root-space point** — the deepest visible view,
by the same scroll-aware, clip-aware, transform-aware walk that routes the pointer
itself, so what a handler computes and what a press would hit can never disagree.
This is the language's hit-testing: never measure geometry by hand, ask.
Its defining use is **drag and drop** — the dragger asks, one reactive attribute fans
out, every target derives:

```declare-fragment
// on the dragger
onDrag(e: PointerEvent) { app.dropTarget = app.viewAt(e.rootX, e.rootY) },
onDragEnd(e: DragEndEvent) { if (!e.canceled && app.dropTarget != null) app.dropTarget.accept(this) },
// on each target — no handlers, just a fact of its own
under: boolean = { app.dropTarget == this }
```

The answer is the *deepest* view; when the dragger needs "the card, not its
label," walk `.parent` up until it is one — a class name is a value in a body, so
`while (t != null && !(t instanceof Tile)) t = t.parent`, and past the loop `t` is a
`Tile`. Coordinates are root-space — exactly what `onDrag`/`onDragEnd` carry as `rootX`/`rootY`.
Because the walk is the honest one, the **drag ghost counts**: pass it as the third
argument — `app.viewAt(e.rootX, e.rootY, app.ghost)` — and the walk goes past it and
everything in it, its labels included. (`pointerEvents = none` takes one view out,
not its children.) A sizeless container around a pointer-following ghost
auto-extends *with* the pointer, so it becomes an invisible box over the very targets
being dragged onto — pass the container; `explainHit(x, y)` names what really takes
the press. The full pattern is the
guide's Interaction chapter ("Finding what is under the pointer").

## containsPoint()
One view's own membership test — `v.containsPoint(x, y)` asks whether the
root-space point lands in `v`, by the same honest walk `viewAt` runs (clip
shapes, scale, rotation, scroll and `pointerEvents` all count). Reach for it
when you already hold the candidate; reach for `viewAt` when you are asking
the whole tree.

## raise()
Moves this view to the **top of its parent's children**, so it paints over its siblings —
stacking is declaration order, and this is the runtime verb for changing it. **The
primitive every overlay needs**: a menu, a popover, or a dialog raises itself on open so
it is not occluded by whatever was declared after it. Pass a sibling to be raised *below*
that view instead, which is how chrome stays above content while staying under an even
higher layer.

```declare-fragment
onPointerDown() { this.raise() }        // click-to-front, e.g. a window in a desktop
```

## $setData()
Writes a value at a path relative to this view's cursor — the runtime half of a text
field's `<->` edit. In your own code, write a record field with `:field = v` in a handler
or method — or `:@[(key)] = v` when the field is chosen at run time: it lands in the same place, through the dataset's `set`, and wakes exactly the
constraints that read the changed region.

## createView()
Instantiates a class **by tag name** into this view — the receiver is the parent, and
with it the new instance's scope and data anchor. Returns the created view, a full
citizen: constraints installed, `onInit` fired, and the parent's arrangement and auto-size
take it in on arrival. The imperative door, for structure that genuinely cannot be
declared; reach for replication over a datapath first — it reconciles, keys, and tears
down for you.

**The build drops classes nothing statically references**, so a class you only
ever name as a *string* needs `use [ Name ]` at the top level to survive. That is the one
non-obvious requirement, and forgetting it fails at runtime, not compile time. The
returned view is yours: `discard()` it when done.

```declare-fragment
use [ Menu ]
…
onInit() { this.list = app.createView("Menu", ({ })) }
```

The library builds its own overlays exactly this way — a `Menu` cannot declare a `Menu`
child without recursing, so the cascade is created by name at first use (parented to the
`app` root plane, which is why the receiver there is `app` itself).

## contentBox()
The room inside this view on one axis: its `width` or `height` less both of its
`padding` insets on that axis, never below 0. It is what `100%` and every other percent
resolves against, and what a layout divides (`Layout.contentExtent` is this, read through
the view it arranges). A class that spans its parent's content reads it from the parent —
`parent.contentBox("width")` — where `{ parent.width }` would answer the parent's whole box.

## discard()
Tears a view down for good, in one verb: unlinks it from its parent, retires its whole
subtree (constraints unwired, surfaces dropped, `onRetire` fired while everything is
still alive), and re-packs what it leaves behind — the parent's arrangement closes the
gap and its auto-size shrinks. **The pair of `createView`** — a view you built
imperatively is yours to destroy, while a replicated instance is the runtime's and
leaves when its record does.

## tabOrder()
The members keyboard traversal descends into from this view. **Override it to gate
traversal** — a closed `Accordion` pane returns none, which is what stops Tab from
reaching content the user cannot see, since a closed pane is clip-occluded rather than
hidden. Compose with `tabDefault()` rather than rebuilding the list. The list may also
name views further down, in the order Tab should take them — a toolbar's search field,
then the list below it, then the toolbar's other buttons — and Tab enters each as it would
on its own.

**It is the reading order too.** A screen reader reads this view's children in the order
the list puts them, so Tab and reading never disagree — the bar declared last so it paints
over the page, and put first here, is read first. Only the view's own children are
reordered for reading, and leaving one out of the list keeps it out of Tab, not out of
what is read: `visible` and `exists` decide that.

```declare-fragment
tabOrder() { return open ? this.tabDefault() : [] }
```

## tabDefault()
The default traversal list — visible children in source order. **The thing a `tabOrder()`
override calls** when it wants the ordinary answer under a condition of its own.

## onKeyDown()
The base body of every view's key handler: the walk — this view's `keyBindings`, then each
container's, then the standard table. Built into every view's table: a `focusScope = stop`
moves among its members with the arrows (Home and End to the ends), after its own
bindings and its members'; a pane scrolls by its keys until it reaches its edge. **The thing an `onKeyDown`
override hands keys to** when it does not take them:

```declare-fragment
onKeyDown(e: KeyEvent) { if (e.key == "ArrowRight") this.expand(); else super.onKeyDown(e) }
```

## scrollStartX
The horizontal offset a `scrolls` view **starts at** — applied once, at
first layout, the declared twin of a `scrollTo` on arrival and the other axis of
`scrollStartY`. The `scrollX` fact then reports where the platform actually put it. A
test fixture that must be shot mid-scroll declares this rather than gesturing.

## link
Makes this view a **link**: one reference string, the same one an authored
Markdown href carries. `"#why"` names a destination or an anchor in this app, an absolute
URL leaves it. The view realizes a real `<a href>`, so ⌘-click, copy-link and the build's
crawler all work, and every literal reference to a name — a destination a `shows`
declares, or an `anchor` — is checked at build against the registry: a typo is a compile
error naming the real names. A reference with a `/` in it (`"#article/intro"`) is a location
the program parses itself, which no registry names; the build's crawl checks those. `link = ""` is not a link at all, which is
how a row turns its own linkage off. A data-driven reference (`link = { :to }`) is checked
when the crawl evaluates it.

## replace
Beside a `link`, **overwrites** the current history entry instead of pushing a
new one. For fine-grained movement inside one place — a deck's arrows, a wizard's steps —
where every step pushing an entry would bury the Back button under motion the reader does
not think of as navigation.

## shows
Declares that this view **manifests a location**: when the app's location names
this string, the view is shown, and the visibility comes with it — there is no second
`visible` to keep in step. It is also what puts the name in the compiler's registry, so a
link to it is checked at build and the crawler knows to visit it. Two views may declare the
same name and choose between themselves on a condition, which is how a signed-out reader
gets the sign-in screen at the same address.
