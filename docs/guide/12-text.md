<!-- nav: Text and fonts -->
<!-- part: Building -->

# Text and fonts

Text comes in two kinds. A [`Text`](declare-docs:Text) is one run in one style — a label, a heading, a number.
[`Markdown`](declare-docs:Markdown) and [`HTMLText`](declare-docs:HTMLText) are flowing, structured prose — headings, paragraphs, lists,
links — parsed from a string. Both read the text face their container provides
([Paint and themes](declare-docs:guide:paint-and-themes@provided-values)), and both render identically
on every renderer (the GPU renderer, which carries its own faces, draws a system face with
the nearest of them).

> **A `Text` is one run. Structured prose is rich text. A look reused across views is a
> class; a look for words inside prose is a named style.**

## Text

A `Text` with no size is exactly as wide and tall as its glyphs. Give it a width and it
wraps (`wrap = true` is the default), aligned by [`textAlign`](declare-docs:Text.textAlign). Give it a
[`wrapWidth`](declare-docs:Text.wrapWidth) instead and it wraps there and is as wide as its widest
line, which is a chat bubble: as wide as "ok", or as its longest line up to that width. [`maxLines`](declare-docs:Text.maxLines) limits it and
ends the last line with an ellipsis, and the read-only [`truncated`](declare-docs:Text.truncated) says whether anything
was cut — what a "Show more" link reads. [`lineHeight`](declare-docs:Text.lineHeight) sets leading as a multiple of the
font size. `selectable = true` lets the reader select it; set on a container, it applies
to everything below. Words a line must not part — a figure and its unit, "12 kg" — are
joined by a no-break space (`"12\u00A0kg"`), in a `Text` and in rich text alike; the line
breaks at the space before them instead.

**Making a line fit.** A text's size never follows its room by itself. To make a line fill a width, such as a large
figure across its column, measure it at one size and scale from there:
`measureText` gives a run's width in a style, with the measurer a
`Text` uses.

```declare
App [ width = 320, height = 130, fill = white,
    amount: string = "12,480 km",
    room: View [ x = 20, y = 16, width = 280, height = 60, clip = true,
        Text [ x = end, wrap = false, text = { app.amount },
            fontSize = { Math.max(24, Math.min(48,
                48 * parent.width / measureText(app.amount, providedTextStyle({ fontSize: 48 })).width)) } ]
        ],
    Button [ x = 20, y = 86, label = "Longer", onClick() { app.amount = app.amount + " + 9,120 km" } ]
    ]
```

The size stays between 24 and 48. A line too long even at 24 runs out of its room: `x = end` with
`wrap = false` holds the text's end at the right edge, so what the clip cuts is the start. To keep
the start and cut the end with an ellipsis, use [`maxLines = 1`](declare-docs:Text.maxLines).

**Numbers, money and dates** are formatted by the host's `Intl`, which a `{ }` and a
script function call like any other global: `new Intl.NumberFormat("en-US", { style:
"currency", currency: "USD" }).format(1234.5)` is "$1,234.50", `(1234.5).toLocaleString("en-US")`
is "1,234.5", and `Intl.DateTimeFormat` writes weekdays and months in the language it is
given. Name the locale, and a `timeZone` for a date, so the same value reads the same for
every reader.

A `Text` cannot bold one word; that is what rich text is for (below).

**Labels in controls: [`TextLabel`](declare-docs:TextLabel).** `y = center` centers a view's box, and for a `Text`
that is the box of the font, whose leading is uneven — the words look a hair low. A
label inside a button, chip or row wants its *letters* centered instead. That is what
the library's `TextLabel` is: a `Text` whose `y` centers its capital letters in its
parent's height. Use `TextLabel` inside controls and rows; use `Text` for flowing copy
and inside layouts that place `y` themselves.

## Text treatments

Beyond color and size, each run can carry per-run paint, set on the `Text` itself:

- [`textFill`](declare-docs:Text.textFill) fills the glyphs with a gradient (or a color), overriding [`textColor`](declare-docs:Text.textColor).
- [`textShadow`](declare-docs:Text.textShadow) drops a [`Shadow(dx, dy, blur, color)`](declare-docs:type:Shadow) under the letters.
- [`textStroke`](declare-docs:Text.textStroke) strokes the glyph edges with `Stroke(width, color)` — outlined letters, not
  a box.
- [`italic`](declare-docs:Text.italic), [`underline`](declare-docs:Text.underline), [`strike`](declare-docs:Text.strike).
- [`smallCaps`](declare-docs:Text.smallCaps), and [`textTransform`](declare-docs:Text.textTransform) (`uppercase`, `lowercase`, `capitalizeWords`), which change
  what is drawn without changing the string, so selection and find-in-page still see what
  you wrote.
- [`numeralStyle`](declare-docs:Text.numeralStyle) (`lining`, `oldstyle`) and [`numeralWidth`](declare-docs:Text.numeralWidth) (`tabular`, `proportional`) choose
  the figures a font offers — `tabular` keeps a counting number from jittering.

```declare
App [ width = 320, height = 84, fill = #0B141B,
    Text [ x = 20, y = 24, fontSize = 34, textColor = #0B141B, fontWeight = bold,
        textStroke = Stroke(1.5, #F0C36B), text = "OUTLINED" ]
    ]
```

Unlike the text face, treatments are not provided down the tree: they live on the run.

## Fonts

A typeface is an object in the tree, like an [`Image`](declare-docs:Image). Create it where it belongs —
usually on the App, so it lives as long as the program — and use it wherever a font
family goes:

```declare-fragment
App [ fontFamily = { [brand, "Helvetica", "sans-serif"] },
    brand: Font [
        FontFace [ source = "brand-400.woff2" ],
        FontFace [ source = "brand-700.woff2", weight = bold ],
        FontFace [ source = "brand-400i.woff2", italic = true ]
        ],
    serif: Font [ FontFace [ source = "serif-var.woff2", weight = range(200, 900) ] ],
    ui: Font [ family = "Helvetica Neue" ]
    ]
```

A [`Font`](declare-docs:Font) owns its [`FontFace`](declare-docs:FontFace) children, one file each. [`source`](declare-docs:FontFace.source) is a path or address, an installed face
(`local("Work Sans")`), or a list tried in order; `weight` is a name, a number from 1 to
1000, or `range(lo, hi)` for a variable font. A `Font` with no faces is a **system
font**: it names a [`family`](declare-docs:Font.family) the machine already has, and there is nothing to load.
[`fontFamily`](declare-docs:Text.fontFamily) takes a font, a family string, or a list tried in order; a list that holds a
font object is written in `{ }`.

Font services such as Google Fonts split one face into several files by script, each covering a
`unicode-range` (`latin`, `latin-ext`, `cyrillic`, …). A `FontFace` takes one file, so take the
file for the characters your text uses: for English and most Western European text that is the
`latin` file. The `latin-ext` file alone has no plain ASCII letters, and text falls back to
another face.

Because a font is a value, switching fonts is an assignment:

```declare
App [ width = 360, height = 110, fill = white, textColor = black,
    serif: Font [ family = "Georgia" ],
    sans: Font [ family = "Helvetica" ],
    reading: Font = { app.serif },
    onClick() { app.reading = app.reading == app.serif ? app.sans : app.serif },
    Text [ x = 20, y = 20, width = 320, fontSize = 20, fontFamily = { app.reading },
        text = "Click to switch the face; the run re-measures." ]
    ]
```

**A font loads when text reaches it.** A family list is tried in order, and a font's
faces are fetched only when nothing before it is on the machine: put the platform's
own face first and a web font after it, and a device that has the first never
downloads the second. A font no text reaches costs nothing.

**With no `fontFamily`,** text is set in the theme's face, `typeFamily`: in Declare's own themes, the
system's interface font. Set `fontFamily` on the App for a face of your own, or `typeFamily` in a
[theme class](declare-docs:guide:paint-and-themes@a-theme-of-your-own), which the controls follow too. Text in a
drawing takes only the style it is given ([Your own views](declare-docs:guide:your-own-views)).

**The same face everywhere** comes down to one of two things. A **family nearly every
system has** costs nothing, but "nearly" is the word: the Microsoft core families — Arial,
Verdana, Georgia — are the same face on Apple systems and Windows, and on Android the name
resolves to Android's own face, so the text still reads but its metrics — and its line
breaks — differ.

A **web font** is the same everywhere, and it is a download: every face is a file, often
tens of kilobytes. Put the families that already look right ahead of it, and only the
devices that lack them pay for it.

**While a font loads,** the font decides what waiting is worth. [`wait`](declare-docs:Font.wait) (milliseconds,
default 500) is how long text about to change to this font keeps its current look — at
startup, how long the first paint waits. [`late`](declare-docs:Font.late) decides what the font arriving after that
does: `swap` (the default) changes to it once; `keep` leaves the fallback for the rest of
the run. A font reports `loaded` and `failed` as facts, for the rare design that depends
on them. A font inside a view unloads its faces when the view goes away.

> **From CSS:** no `@font-face` rules, no `document.fonts.ready`, no loading classes.
> `wait` and `late` cover what `font-display` does, with a time you choose.

## Rich text: Markdown and HTMLText

Once content has structure — headings, paragraphs, lists, code, links — use rich text.
`Markdown` and `HTMLText` parse their source into the same flowing, wrapped views; they
differ only in the format they read.

```declare
App [ width = 380, height = 210, fill = white,
    note: Markdown [ x = 20, y = 16, width = 340, lineHeight = 1.35,
        text = """
            ## Rich text, from a string

            Headings, **bold**, `code`, and lists arrive as *structure* —
            not as a pile of styled `Text` views:

            - one source string
            - one view
            """
        ]
    ]
```

**The width you give is the line length.** Give none and the text wraps at its
[`wrapWidth`](declare-docs:RichText.wrapWidth), a 640 px reading measure unless you set one, then takes the width of its widest line — so a short line of rich text
is as wide as its words, and centers or sits in a row the way a `Text` does. A document
holding a list, a table, a quote or code keeps the full measure.

A document can be your app's material directly: fetch a `.md` file with
[`DataSource [ url = "notes.md", format = "text" ]`](declare-docs:DataSource) and bind its value to `text`
([Data](declare-docs:guide:data@where-data-comes-from)). `text` is an ordinary attribute, so Markdown streaming
in piece by piece renders as it arrives.

The body follows the provided text face, and its colors follow the theme: body and
headings in the `textColor` a container provides (else the theme's `colorText`), links in its
`colorLink`, quotes and rules in `colorTextMuted` and `colorLine` — so a document goes dark with the app
and needs nothing said. Headings, links and code also have their own tokens
([`headingColor`](declare-docs:RichText.headingColor), [`headingWeight`](declare-docs:RichText.headingWeight), [`linkColor`](declare-docs:RichText.linkColor), [`codeColor`](declare-docs:RichText.codeColor), [`codeFamily`](declare-docs:RichText.codeFamily)), and
`lineHeight`, [`bodyColor`](declare-docs:RichText.bodyColor), [`fontScale`](declare-docs:RichText.fontScale) (a reader-facing type zoom) and [`richTextLayout`](declare-docs:RichText.richTextLayout) (a
comfortable line length per block type) tune the flow.

**Links are raised, not followed.** A link in rich text calls `onLink(href)`, because
whether it scrolls, moves the app to another address or leaves the site is the app's decision.
Left unhandled, it navigates:

```declare-fragment
doc: Markdown [ text = { app.article.value || "" },
    onLink(href: string) {
        if (href.startsWith("#")) app.location.address = href.slice(1)
        else app.openURL(href)
        }
    ]
```

`HTMLText` reads HTML against a fixed list of text tags. [`unsupported`](declare-docs:HTMLText.unsupported) decides what
anything else does: `"strip"` (the default) keeps the text and drops the tag; `"error"`
throws. So loaded content is never silently mangled, and never runs.

## Reusing a text style

For a whole **view**, a reusable look is a subclass — the language you already have:

```declare-fragment
class Hero extends Text [ fontSize = 40, textFill = { Gradient.linear("90deg", 0x4C8DFF, 0x37E0C8) } ]
```

For words **inside prose**, there is no view to subclass. A **style** names the look: a class
extending [`Style`](declare-docs:Style) that sets the text fields it changes, with an instance in
the tree where the rich text is, or above it. A `<span class='Name'>` in the content wears the
nearest style in reach named so, or of that class:

```declare
class Hero extends Text [ fontSize = 40, textFill = { Gradient.linear("90deg", 0x4C8DFF, 0x37E0C8) } ]
class Keyword extends Style [ textColor = @theme.colorAccent, fontWeight = bold ]

App [ width = 380, height = 130, fill = white,
    keyword: Keyword [ ],
    Hero [ x = 20, y = 16, text = "Big, gradient-filled" ],
    HTMLText [ x = 20, y = 84, fontSize = 15, bodyColor = 0x33424E,
        html = "<span class='Keyword'>class</span> Board [ ]" ]
    ]
```

Because the style is in the tree, it reads the theme where it is, and follows its modes: the
keyword above is the accent, light or dark. One placed on a rich text, or on a part of the app,
applies there and overrides one placed higher. A field the style leaves out is the run's own.
For a one-off, a [`textStyles`](declare-docs:RichText.textStyles) map on the rich text names
styles as records in a `{ }`, and comes first:

```declare-fragment
HTMLText [ html = "<span class='Keyword'>class</span> Board [ ]",
    textStyles = { { Keyword: { textColor: @theme.colorError, fontWeight: "bold" } } } ]
```

`textStyles` is provided like the text face, so a palette set high reaches every rich
text below.

Content you did not write — loaded HTML, Markdown — marks its words with tags, not classes.
[`tagStyles`](declare-docs:RichText.tagStyles) says which of your styles each element wears,
so `tagStyles = { { strong: "Figure" } }` sets every `<b>` and `**…**` in `Figure`.

## Views inside text

Prose sometimes carries small pieces of interface — a status chip, an avatar, a keycap.
Inside rich text, **a self-closing tag that `tagViews` maps to one of your view classes
builds one real view of that class**, placed in the line as a box the words wrap around:

```declare
class Chip [
    label: string = "",
    height = 19, width = { this.t.width + 18 }, cornerRadius = 9, fill = #DDF4E4,
    t: TextLabel [ x = 9, fontSize = 12, textColor = #1A5B2E, text = { classroot.label } ]
    ]

App [ width = 380, height = 96, fill = white,
    HTMLText [ x = 20, y = 20, width = 340, fontSize = 15, bodyColor = 0x33424E,
        tagViews = { { Chip: Chip } },
        html = "Filed under <Chip label='docs'/> and <Chip label='runtime'/> this morning." ]
    ]
```

The map names, for each tag the content may write, the class it builds. A tag it doesn't
name stays what it was, and with no map no tag is a view, so content you didn't write
builds only what you listed. Like `tagStyles`, the map is inherited: set it once on the App
and every rich text below reads it. Both formats read these tags. The tag's attributes are
the class's attributes, converted
by each attribute's declared type (`count='3'` is a number in a `number` attribute); the
flow places the view, so `x` and `y` are refused. The view is real — it has state,
handlers and motion — and when the content changes, a tag still present keeps its view.
Markup carries no expressions: build the content string in a `{ }`, wrap every
interpolated value in `escapeHtml`, or put an identity in the tag and let the class derive
the rest. The [`RichText`](declare-docs:RichText) reference entry has the complete rules.

---

**What you can now do:** set runs of text and labels, load and switch fonts, render
structured prose from a string or a file, reuse a look as a class or a named style, and
put real views in the middle of a sentence.

[Next: **Images, video and audio** →](declare-docs:guide:media)
