A run of text, sized by native browser metrics when you don't give it a width or
height — so a bare `Text [ text = "hi" ]` is exactly as wide and tall as its glyphs.
Its **face** lives with `Text`: `textColor`, `fontSize`, `fontFamily`, `fontWeight`,
and `letterSpacing` each **default to a provided value** — `fontFamily =
(@fontFamily ?? "sans-serif")` and its kin — so a bare run inherits its
region's style, and setting one on a container **provides** it to every `Text`
beneath. That is why restyling a region's text means setting those on the container:
the container provides the value, each run reads it. (A `View` carries none of them:
a container draws no glyphs, it only **provides** the value the runs beneath read.)
`fontWeight` takes the nine keywords (`thin` … `black`, plus `normal`/`bold`)
or a number 1–1000 — the same line, since the keywords are CSS's names for the
hundreds — so a variable font's `wght` axis is reachable at any point:
`fontWeight = 350`. `fontFamily` takes a family string, a `Font` object, or a list of
them — a list holding a font is written in a `{ }`: `fontFamily = { [app.brand,
"sans-serif"] }`.

```declare
View [ textColor = royalblue, fontSize = 15,
    Text [ text = "inherits the panel's style" ]
    ]
```

A `Text` is **one uniform run** — it cannot bold a single word. For inline emphasis
inside a label ("FEAT: **the rest bold**"), reach for `HTMLText`: it flows styled
runs in one wrapped line at label scale (`html = "FEAT: <b>the rest bold</b>"`),
and `textStyles` can carry a bigger, differently-faced, or gradient word. `Markdown` is the same machinery at
document scale.

## lineHeight
Leading, as a **multiplier of `fontSize`** — the same convention as
`RichText.lineHeight`: each line advances `round(fontSize × lineHeight)` pixels.
`0` (the default) keeps the font's natural line box, so a single-line label is
untouched. A declared line that differs from the face's own box splits the difference
evenly above and below the line: at `lineHeight = 1` a tall face's glyphs stay centered in
a box exactly `fontSize` tall, and `baseline` moves with them. Wrapped height, `contentHeight`, and the `y = center` ink band all
follow the declared leading, on every renderer and in the measurer alike —
`lineHeight = 1.5` on a wrapped paragraph is the measured-prose-density knob.

## text
The string to display. Literal, or a `{ }` constraint that recomputes as its
dependencies change — `text = { classroot.label }` re-renders the moment `label` does,
with no subscription to wire.

## wrap
Whether a width-bounded run wraps to multiple lines (default `true`). Set `wrap = false`
to force a single line that overflows instead. Wrapping is reactive: narrow the
bounding width and the run re-flows in the same frame. Pairs with `textAlign`.

## wrapWidth
Where a run with no width of its own wraps (default `0`: it stays one line). The run
wraps at this width and is then as wide as its widest line, so a chat bubble is as wide
as a short message and, for a long one, as wide as its longest line up to this width:
`Text [ wrapWidth = 280, text = :body ]`. A width given the run wins; this is the line
length for the run that sizes itself.

## maxLines
A line limit (default `0`, no limit). The run keeps at most this many lines — wrapped
lines and hard newlines alike — and the last line kept ends in an ellipsis that fits
within the width. The height derive, `contentHeight` and every renderer honor it, so a
clamped preview measures exactly as tall as it draws.

## truncated
`true` when `maxLines` cut something short: lines dropped past the limit, or a last line
ending in an ellipsis because it is wider than the box (one line that does not wrap, or a
word too long to wrap). Read-only and reactive: the fact a "Show more" reads,
`more: Text [ visible = { app.summary.truncated }, … ]`, or a label reads to show itself
whole in a tooltip.

## textAlign
Horizontal alignment of wrapped lines within the run's width — `start` (the default),
`center` or `end`, which follow the run's [`direction`](declare-docs:View.direction): a
right-to-left paragraph starts at the right. `left` and `right` are the page's own sides,
whatever the direction. Only meaningful once the run has a width to align within.

## italic
Renders the glyphs italic (default `false`) — the one slanted-style toggle, separate
from `fontWeight`.

## textFill
Fills the **glyphs** with a gradient (or solid `Fill`), like the box `fill` but for the
letters; overrides `textColor` when set. `textFill = { Gradient.linear("90deg", 0xFFFFFF, 0x88AAFF) }`.

## textShadow
A drop shadow on the glyphs — the same `Shadow(dx, dy, blur, color)` value as the box
`shadow` attribute, applied to the text instead of the box.

## textStroke
Strokes the glyph **edges** in `Stroke(width, color)` — the box `stroke` value, traced
along the letters instead: outlined letters, **not** a box around the run. The stroke rides *under* the fill, so a filled letter shows a thin ring
and a `textColor`-less one reads hollow. Per-`Text`, **not** a provided value — set it
here, or in a `Style` that a `<span class>` wears. In a `[ ]` literal the color
is `#RRGGBB`; inside a `{ }` body it is `0xRRGGBB`.
```declare
App [ fill = #1E293B,
    Text [ x = 20, y = 20, fontSize = 28, textColor = white, fontWeight = bold, textStroke = Stroke(1, #C0392B), text = "ringed" ]
    ]
```

## textTransform
Reshapes the painted glyphs — `uppercase`, `lowercase`, `capitalizeWords`, `none` — **without
changing `text`**: selection, find-in-page and `$data` see the original string, exactly
like CSS `text-transform`. The measurer shapes the transformed glyphs, so an `uppercase`
run still fits its width and wraps correctly on every renderer.

## smallCaps
Renders lowercase letters as small capitals — **synthesized from the current font**, not a
separate face, so it composes with any `fontFamily`/`fontWeight`. Measured with the caps,
so widths agree across DOM, canvas and native.

## numeralStyle
The **shape** of the digits, when the face carries more than one set: `lining` sit on the
baseline at cap height (the modern default in most faces); `oldstyle` have ascenders and
descenders and sit in running prose like lowercase letters. `normal` — the default — is
whatever the face does by itself, which differs by face: Baskerville is lining, Hoefler
Text is oldstyle. A face with only one set ignores this, silently and correctly.

## numeralWidth
The **advance** of the digits: `tabular` gives every digit the same width, so figures line
up in a column and a counter does not jitter as it counts; `proportional` lets each digit
take its natural width, which reads better in prose. `normal` is the face's own default —
and both values are worth saying, because faces differ on which one that is (Helvetica is
tabular by default, the system font proportional).

## slashedZero
A slash through the zero, where the face has one — for serial numbers, codes and anywhere
`0` and `O` must not be confused.

## underline
A rule under the baseline. A **decoration**, drawn in the text color and independent of
`textFill` — a gradient-filled word still underlines in its base color. (Rich-text links
underline via `RichText.linkUnderline`; this is the plain per-`Text` attribute.)

## strike
A rule through the x-height — a struck run. Same decoration contract as `underline`.


## ascent
The effective font's **ascent** above the baseline (the font bounding box — a property
of the font, not of this run's characters), in px at the effective size. Read-only and
**reactive**: it re-derives when the effective font changes, a provider
re-rooting above included. Measured from the rendering engine, never read from font
tables — the tables are unreachable for system fonts and carry three competing metric
sets; what you get is what this engine actually renders. `ascent + descent` is the
natural line box.

## descent
The effective font's **descent** below the baseline — `ascent`'s partner, same
measured-and-reactive contract.

## capHeight
The **capital ink band** above the baseline (probed from "H") — the band a *label* centers
on, which is not what `y = center` does: that centers the box, leading ink a hair low. The
metric `TextLabel` reads to sit its letterforms optically centered. Read-only, reactive, measured.

## xHeight
The **lowercase ink band** above the baseline (probed from "x"). Read-only, reactive,
measured.

## baseline
The y of the **first baseline** inside this view — the fact cross-font, cross-size
baseline alignment needs: `y = { title.y + title.baseline - this.baseline }` sits two
different runs on one line, no hand arithmetic. The DOM and canvas renderers place the first line's
baseline at the font ascent; a declared `lineHeight` changes the stride between lines,
never where the first baseline sits. Read-only, reactive.

## textColor
The color of the glyphs. Like the rest of the face it defaults to the nearest
**provided** value, so setting it on a container recolors every run beneath; where nothing
provides one, it is the theme's `colorText`. `textFill` takes a gradient where a flat color
is not enough.

## fontSize
The size of the run: the region's, where a container sets one, else the theme's size for the
run's `textRole` (13 for body text in the house look, 17 on touch, growing with the person's
text size). It is also the unit the
rest of the face is expressed against: `lineHeight` multiplies it, and a font's natural
line box is derived from it.

## fontFamily
The face this run renders in: a family string, a `Font` object, or a list of
them to fall back through. Defaults to the provided value, so a container's choice reaches
every run below; where nothing provides one, the theme's: its `typeSystemFamily` for a title or
heading and inside a control, menu, dialog or window title (and in any view that sets
`systemText = true` for the text below it); its `typeCaptionFamily` for a caption;
else its `typeFamily`. Each of the first two is `typeFamily` unless the theme sets it. A list
holding a `Font` is a value, so it is written in a `{ }`.

## fontWeight
The weight of the run — one of the nine keywords, or a number from 1 to 1000,
which is the same line since the keywords are the hundreds' names. A variable font's
weight axis is therefore reachable at any point. Defaults to the provided value, else the
theme's weight for the run's `textRole`.

## textRole
Which kind of text this is — `body` (the default), `title`, `heading`, `label` or `caption` —
for the theme's type: where no container provides a face, the run takes the role's size and
weight from the theme (`typeHeadingSize`, `typeHeadingWeight`), so it follows the theme, the
device and the person's text size with nothing written. Small roles grow faster with a larger
text size than large ones, as Apple's do. `Text [ textRole = caption, text = "Prices include tax." ]`.

## letterSpacing
Tracking, in the run's own units, added between characters. Negative
tightens. Defaults to the provided value, and it is part of what `measureText` must be
told about when measuring a run that should match this one.

## selectable
Whether this run's text can be selected by the reader. It is a **provided**
value as much as an attribute: setting it on a container opts a whole subtree in, and a leaf
declares it so one run can opt back out. A caption you never want dragged over sets it
false; a code block sets it true on the container above it.
