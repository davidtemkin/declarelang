<!-- nav: Your own views -->
<!-- part: Building -->

# Your own views and drawing

Everything you have used so far — [`Button`](declare-docs:Button), [`Slider`](declare-docs:Slider), [`Table`](declare-docs:Table), [`Menu`](declare-docs:Menu) — is written in
Declare, in `library/`, in the language you have been reading. No library class name
appears anywhere in the compiler or the runtime; the compiler cannot tell a library
class from yours, because it never asks. This chapter is what it takes to build a
piece that behaves like the ones you were given: a control that answers the keyboard, a
mark that draws itself, an arrangement nobody wrote for you.

> **The library is ordinary Declare that happens to ship in the box. Your classes are
> its equals.**

## View or Control

One question decides the base class: **does it have a value the user changes, and a
place in the keyboard focus order?**

- **A plain class** (no `extends`, so a `View`) — structure: a card, a badge, a panel.
  Most of what you write.
- **`extends Control`** — a control: it takes focus, answers Space and Enter, and has
  interaction states that respect `disabled`.
- **`extends ValueControl`** — a control with a value the person changes: a count, a
  rating, a choice. It is a `Control` that also takes `commit`, `<->`, `admit` and a form's
  checks, as every library control with a value does.

A member that is the class's own machinery rather than something a user of it sets or
reads — where a drag started, a counter, a marker another class checks — is named with a
leading underscore: `_x0`, `_gen`. The library names its machinery this way, which keeps
it off a class's page in `declare-help` and out of the way of any name of yours; in your
own classes the underscore tells the next reader what to leave alone.

## What `extends Control` gives you

Hover and press states that behave on touch, a disabled state that suppresses both,
focus, keyboard activation: [`Control`](declare-docs:Control) owns all of it, so a class of yours starts from the
same floor `Button` does.

```declare
class Counter extends ValueControl [ width = 96, height = 28, cornerRadius = 7,
    accessibilityLabel = "Count",
    value: number = 0,
    step:  number = 1,
    fieldValue = { value },

    commit(v: number) { value = v },
    press() { edit(value + step) },

    fill = { pressed ? @theme.colorControlPressed : hovered ? @theme.colorControlHovered : @theme.colorControl },
    t: Text [ x = center, y = center, fontSize = 13, textColor = { @theme.colorText },
        text = { "" + classroot.shown } ]
    ]


App [ width = 320, height = 130,
    n: number = 0,
    col: View [ x = 20, y = 20,
        layout: SimpleLayout [ axis = y, spacing = 12 ],
        Counter [ value <-> app.n ],
        Text [ textColor = { @theme.colorText }, text = { `count: ${app.n}` } ]
        ]
    ]
```

Click it, then press Tab and Space. You wrote no key handling, no focus management and no
hover tracking, and the focus ring that travels to it was declared by nobody.

- **[`hovered`](declare-docs:View.hovered) and [`pressed`](declare-docs:View.pressed)** answer under the control's policy: both false while
  it is `disabled`, and `pressed` true for a keyboard press too. Style from them, and a disabled control never lights up.
- **`press()`** is the one activation path: Space, Enter and a click all land there.
  Override `press()` to say what activating your control does; override `onClick` only
  when a click should mean something else.
- **Focus**: the control is a tab stop, a click focuses it, and the app's focus ring finds it.
  Override `focusShape()` to ring only part of it, as a [`Radio`](declare-docs:Radio) rings its dot.
- **The theme**: a control reads the app's theme the way any view does,
  `@theme.colorControl`. Read tokens rather than literal colors, and the view follows
  any app's theme and dark mode.

A method you declare in a subclass replaces the base's method of the same name, handlers
included. To keep the base's behavior as well, call it — `super.press()` — before your
work, after it, or only on some paths:

```declare
class Counter extends ValueControl [ width = 96, height = 28, accessibilityLabel = "Count",
    value: number = 0,
    fieldValue = { value },
    commit(v: number) { value = v },
    press() { edit(value + 1) },
    Text [ x = center, y = center, text = { "" + classroot.value } ]
    ]

class BoundedCounter extends Counter [ max: number = 5,
    press() { if (value < max) super.press() }
    ]

App [ width = 320, height = 60,
    BoundedCounter [ x = 20, y = 16, fill = { @theme.colorControl } ]
    ]
```

Methods and attributes are what a subclass refines; the base's children are not. A
subclass cannot declare a child the base already has — the compiler refuses it — so
when a subclass needs a child to look or behave differently, the base exposes that as
an attribute the child reads (a color, a label, a size) or as a method to override.

## Classes that take content

Some classes own all of their children. Others are handed their children by the use
site — a figure with a caption, a panel with whatever goes in it. An instance may carry
anonymous children, and they arrive as the class's children, arranged by the class's
layout:

```declare
class Figure [ width = 100%, height = { contentHeight },
    layout: SimpleLayout [ axis = y, spacing = 8 ]
    ]

App [ width = 340, height = 220, fill = white, textColor = black,
    col: View [ x = 20, y = 20, width = 300,
        layout: SimpleLayout [ axis = y, spacing = 16 ],
        Figure [
            View [ width = 100%, height = 60, cornerRadius = 6, fill = #DCE6F0 ],
            Text [ width = 100%, fontSize = 13, text = "the caption sits under the picture" ]
            ],
        Figure [
            View [ width = 100%, height = 40, cornerRadius = 6, fill = #E7E0F0 ],
            Text [ width = 100%, fontSize = 13, text = "the next one is the same class" ]
            ]
        ]
    ]
```

`height = { contentHeight }` is what makes it work: the class cannot know what it will
be handed, so it measures. (A view with no height set does the same thing on its own;
the explicit form says it out loud.)

Configuration goes the other way. A use site does **not** reach into a class's own
named children: writing `Figure [ Text [ … ] ]` adds a *new* child, and redeclaring a
child the class already names is an error. What a class exposes is attributes, and
its children read them.

> **A class owns its members. A use site speaks to it through attributes and content.**

## A part whose class is chosen by a value

Usually a child's class is written where the child is: `Text [ … ]`, `TaskRow [ … ]`. Sometimes
the class depends on a value instead: a setting, the app's state, or a class that an app using
yours supplies. `classFor` gives one named child its class from a value:

```declare
class PanelBody [ width = 200, height = 40, fill = #EEF1F5, label: string = "Notes",
    Text [ x = 8, y = center, text = { parent.label } ] ]
class ChecklistBody extends PanelBody [ fill = #E6F4EA, label = "Checklist" ]

class Panel [ width = 220, height = 90,
    bodyClass: string = "PanelBody",
    title: Text [ text = "Panel", fontWeight = semibold ],
    body: PanelBody [ y = 28, classFor = { parent.bodyClass } ]
]

App [ width = 480, height = 120,
    Panel [ x = 20, y = 20 ],
    Panel [ x = 250, y = 20, bodyClass = "ChecklistBody" ]
]
```

The class written on the child's line, `PanelBody`, is the class the child is guaranteed to be.
`classFor` gives that class or a subclass of it; everything else on the line, `y` here, applies
to whichever is built. Code elsewhere can rely on what `PanelBody` declares, and nothing more.
Inside the `{ }`, a class's name written bare (`ChecklistBody`) is checked: it must exist and
extend the class on the line. A name held in a value (`bodyClass`) is a string, checked when the
app runs.

**When the value changes, the child is built again** as the new class. Its own state goes with
the old one: text typed into it, its scroll position, anything it set on itself. What it reads
from the app or its parent stays, because the new one reads the same values. If the value names
the class already built, nothing happens; if it names nothing, the class on the line is built.

**The `{ }` runs before the child exists**, so it reads what is around it: `parent` (the panel
here), `app`, a record.

**Several classes, chosen by a key,** read best as a method:

```declare-fragment
stageFor(mode: string) -> string {
    switch (mode) {
        case "timetable": return "TimetableStage"
        case "map": return "MapStage"
        default: return "Stage"
    }
},
stage: Stage [ width = 100%, height = 100%, classFor = { app.stageFor(app.mode) } ]
```

When to use which:

- If a part is either shown or not, use `exists = { … }`: the part is one class, built or not.
- If a part is always there but should be one of several classes, use `classFor`.
- If a part stays the same class and only its look changes (colors, size, text), set those
  attributes, or use a `State`. Don't switch classes for that: `classFor` builds the part again
  from scratch, losing what was typed into it or where it was scrolled.

The same attribute chooses each row's class in a list whose records are different things; see
[Collections](declare-docs:guide:collections).

## A wrapper around content

A class is often a wrapper — a panel with a title and padding, a card with a header and a row
of actions — whose content each subclass or use site supplies. The children
a subclass writes are appended to the instance, beside the base's own; the wrapper says where
they belong instead with [`defaultPlacement`](declare-docs:View.defaultPlacement), naming one of
its own children:

```declare-fragment
class Panel [ width = 300, fill = white, cornerRadius = 16, defaultPlacement = body,
    title: Text [ x = 16, y = 12, fontSize = 18, text = { classroot.heading } ],
    heading: string = "",
    body: View [ y = 44, width = 100%, padding = [0, 16, 16, 16],
        layout: SimpleLayout [ axis = y, spacing = 10 ] ]
    ]
class DetailPanel extends Panel [ heading = "Order",
    figs: Text [ fontSize = 30, text = "$128.40" ],
    acts: Button [ label = "Cancel order" ]
    ]
```

`figs` and `acts` go into `body`, after anything `body` declares, in order — and so do the
children written where a `DetailPanel [ … ]` is used. The base's own children (`title`,
`body`) never move. A placed child's `parent` is the child it went into (so `parent.width` is
the padded width); it is still reachable by name from the class that wrote it
(`classroot.figs`). A subclass may name its own `defaultPlacement` for the classes and use
sites after it.

## Delivering a control's value

`press()` above calls `edit()`; it does **not** write `value`. That is
[the value pattern](declare-docs:guide:controls@the-value-pattern) from the other side. The
control says what the person did — `edit(value + step)` — and `ValueControl` does the rest:
it asks `admit`, shows the result, and calls `commit`. The class's own `commit` keeps the
value; the use site's `value <-> app.n` replaces it with one that writes `app.n`, and the
new count comes back down through the binding. Had `press` written `value` directly, it
would have been assigning to a constrained attribute, and the runtime would have refused it.

> **A control reports what the person did; it never stores on behalf of its owner.**

Written that way, a control works both standalone and owned by the app, with no branch —
which is why every library control does it. The rest of the contract comes with the base:

- **`fieldValue`** says which attribute is the value — what a form judges and `required`
  checks.
- **Draw from `shown`**, not from the value: `shown` is the person's edit while one is open,
  the value otherwise.
- **An edit that takes time** — a drag, a press-and-hold — opens with `beginEdit()`, reports
  each step with `edit(v)`, and closes with `endEdit()`. Until it closes, what your `commit`
  does to the value isn't shown, so a thumb follows the finger even when `commit` rounds.
  `commitOn = "end"` then commits once, at `endEdit()`.

A text field of your own — a code editor, a field that looks like nothing in the library —
is a `ValueControl` with a [`NativeText`](declare-docs:NativeText) child: the child makes the
view a native editable field, with the platform's caret, selection, input methods, undo and
autofill, and puts each change to the view's `admit` and `commit`. `TextInput` is written
that way, in `library/textinput.declare`.

## Custom drawing

Boxes, rounding, strokes and shadows cover most of an interface. For the rest — a gauge
arc, a sparkline, a mark no font will give you — a view defines a **[`draw`](declare-docs:View.method.draw)** method and
paints itself:

```declare
App [ width = 340, height = 200, fill = white, textColor = black,
    level: number = 62,

    gauge: View [ x = 20, y = 16, width = 160, height = 92,
        draw(d: DrawContext) {
            const frac = app.level / 100
            d.lineWidth = 12
            d.lineCap = "round"
            d.strokeStyle = 0xD6DCE2
            d.beginPath()
            d.arc(80, 84, 62, Math.PI, Math.PI * 2, false)
            d.stroke()
            d.strokeStyle = frac > 0.8 ? 0xC23528 : 0x2E6FE0
            d.beginPath()
            d.arc(80, 84, 62, Math.PI, Math.PI * (1 + frac), false)
            d.stroke()
            }
        ],

    pct: Text [ x = 20, y = 74, width = 160, textAlign = center, fontSize = 22, fontWeight = bold,
        text = { "" + Math.round(app.level) + "%" } ],

    Slider [ x = 20, y = 130, width = 300, value = { app.level },
        commit(v: number) { app.level = v } ]
    ]
```

Drag the slider. The arc follows and turns red past 80%, and you wrote no redraw call,
because:

> **`draw` is an ordinary method, and a constraint calls it. It re-runs when what it read
> changes — never per frame.**

`View` holds a constraint of its own that runs your `draw` through a recorder, so the
body's read of `app.level` is a dependency exactly as it would be in your own `{ }`.
Sitting still, the gauge costs nothing. What it records is a list of plain drawing
operations that every renderer replays, so a drawing is not tied to a canvas: the same
view paints the same on every renderer, the DOM's, the canvas's, the GPU renderer's and the
native Mac host's.

- **It pairs with attributes.** The gauge still has a position and size, lays out, and
  takes clicks. Draw the part that is genuinely a shape; leave the box to attributes.
- **`d` is shaped like Canvas2D** — `fillStyle`, `strokeStyle`, `lineWidth`, `beginPath`,
  `moveTo`, `arc`, `bezierCurveTo`, [`fill`](declare-docs:View.fill), [`stroke`](declare-docs:View.stroke), the transforms. `d.w` and `d.h` are
  the view's size; reading one is what makes the drawing re-record on resize. `fillStyle` and
  `strokeStyle` take a color, a `Gradient` value as `fill` does (`Gradient.linear("90deg", a, b)`,
  laid over the view's box), or one built with `createLinearGradient`. The `DrawContext` type in
  the reference lists the whole surface.
- **Never animate a drawing's size.** A drawing that reads its size re-records and
  reallocates its backing store every frame an animated size changes. Animate position,
  opacity or color freely.
- **Measure.** Drawing is cached, but a large drawn surface repainting every frame is where
  a smooth app slows down; check the frame rate.

**A chart: a view for each shape a person presses.** Drawing suits a chart as well as any
picture. What a view adds is everything about being pressed: the walk finds the one under the
finger (hit testing), and it brings hover, a tooltip, keyboard focus and a name a screen reader
says. So a bar, a point a person can pick or a slice of a pie is worth making a view, laid over
the drawing, rather than finding it by comparing a press's coordinates with the data
([Finding what is under the pointer](declare-docs:guide:pointer-and-keyboard@finding-what-is-under-the-pointer)).
Here the gridlines are drawn and the bars are views:

```declare
class Bar extends Control [ width = 56, cornerRadius = 4,
    x = { 24 + rowIndex * 96 },
    height = { :out / 700 * parent.height },
    y = { parent.height - height },
    fill = { app.picked == :id ? 0x2E6FE0 : (hovered ? 0x6C9BEA : 0x9DBBEF) },
    accessibilityLabel = { :id + ", $" + :out },
    tooltipLabel = { "$" + :out + " out in " + :id },
    press() { app.picked = :id } ]

App [ width = 360, height = 220, fill = white, textColor = black, picked: string = "",
    months: Dataset { { "rows": [ { "id": "Sep", "out": 420 }, { "id": "Oct", "out": 610 }, { "id": "Nov", "out": 380 } ] } },
    chart: View [ x = 20, y = 20, width = 320, height = 150, datapath = { app.months.value },
        draw(d: DrawContext) {
            d.strokeStyle = 0xE3E7EC
            d.lineWidth = 1
            for (let i = 0; i <= 4; i++) { d.beginPath(); d.moveTo(0, i * d.h / 4); d.lineTo(d.w, i * d.h / 4); d.stroke() }
            },
        Bar [ datapath = :rows[] ] ],
    Text [ x = 20, y = 186, text = { app.picked == "" ? "Press a month" : "Showing " + app.picked } ]
    ]
```

Each bar is a `Control`, so it is a Tab stop, Space presses it, and a screen reader hears
"Oct, $610, button". Its geometry is a constraint on its record and the chart's size, so a
resize or a new month needs no redraw code. A position read *along* a drawing is a different
thing: a line chart scrubbed by the pointer maps the pointer's `x` to the period under it.

**Pictures in a drawing.** A bitmap comes in through an [`Image`](declare-docs:Image) view, which owns the
loading and the `loaded` fact: `d.drawImage(pic, x, y, w, h)` takes the view (in any of
Canvas2D's argument shapes) and draws nothing until the bitmap arrives. Reading
`pic.loaded` is what re-records the drawing when it does. A hidden
`Image [ visible = false, source = … ]` is the usual holder.

**Text in a drawing.** `d.fillText` and `d.strokeText` take a style after the position — a
[`Style`](declare-docs:Style) instance ([Text and fonts](declare-docs:guide:text@reusing-a-text-style)) or an inline record with
[`Text`](declare-docs:Text)'s attribute names — and `measureText` measures with the same style,
so a drawing can size a run before painting it:

```declare
class Caption extends Style [ fontSize = 13, smallCaps = true, letterSpacing = 0.5, textColor = #1B2733 ]

App [ width = 240, height = 80, fill = white,
    caption: Caption [ ],
    plate: View [ x = 20, y = 20, width = 200, height = 40,
        draw(d: DrawContext) {
            const m = measureText("Plate 4", app.caption)
            d.fillStyle = 0xE7EBF1
            d.fillRect((d.w - m.width) / 2 - 8, 0, m.width + 16, d.h)
            d.fillText("Plate 4", (d.w - m.width) / 2, (d.h - m.height) / 2 + m.baseline, app.caption)
            }
        ]
    ]
```

A style holds exactly what you write: anything left out is the plain default, never an
inherited value, so a measurement means the same wherever it is taken. When a drawn run
should match the text around it, ask for the face in force with
`providedTextStyle(overrides?)`.

Drawn text is pixels: a screen reader never hears it, and `find()`, a test's locator and the
page's search never find it. Draw words that only decorate; put words a person reads — a
label, a heading, a column's letter, a number — in `Text` views, or name the drawing
itself with an `accessibilityLabel` and a role ([Accessibility](declare-docs:guide:accessibility)).
A composite — a sheet, a board, a grid — needs its structure in roles as well: a `grid` of
`row`s holding `columnHeader`s, `rowHeader`s and `cell`s
([Your own controls](declare-docs:guide:accessibility@your-own-controls)).

## A control of your own, start to finish

A control's look is yours to choose. What makes it a control is the contract it keeps, and
none of that contract is visual. Here is a rotary knob, written whole: drawn, dragged,
turned by the keyboard, read out by a screen reader, and kept by its owner.

```declare
class Knob extends ValueControl [ width = 72, height = 72, cornerRadius = 36, claim = y,
    value: number = 0,
    fieldValue = { value },
    min: number = 0,
    max: number = 100,
    step: number = 1,
    commit(v: number) { value = v },

    // what a screen reader is told: a slider, its value and its range
    accessibilityRole = slider,
    accessibilityValue = { shown },
    accessibilityMin = { min },
    accessibilityMax = { max },
    accessibilityStep = { step },

    // the adjust gesture and the arrow keys both arrive here
    accessibilityIncrement() { edit(snap(shown + step)) },
    accessibilityDecrement() { edit(snap(shown - step)) },
    snap(v: number) -> number {
        const q = Math.round((v - min) / step) * step + min
        return Math.max(min, Math.min(max, q))
        },

    // a drag is one edit, from press to release; dragging up turns it up
    dragging: boolean = false,
    _v0: number = 0,
    onPointerDown() {
        super.onPointerDown()
        if (disabled) return
        dragging = true
        _v0 = shown
        beginEdit()
        },
    onDrag(e: PointerEvent) { if (dragging) edit(snap(_v0 - e.deltaY / 150 * (max - min))) },
    onPointerUp() { if (dragging) { dragging = false; endEdit() } },

    draw(d: DrawContext) {
        const frac = (shown - min) / ((max - min) || 1)
        const start = Math.PI * 0.75, sweep = Math.PI * 1.5, turned = start + sweep * frac
        d.lineWidth = 6
        d.lineCap = "round"
        d.strokeStyle = @theme.colorLine
        d.beginPath()
        d.arc(36, 36, 28, start, start + sweep, false)
        d.stroke()
        d.strokeStyle = @theme.colorAccent
        d.beginPath()
        d.arc(36, 36, 28, start, turned, false)
        d.stroke()
        d.fillStyle = @theme.colorText
        d.beginPath()
        d.arc(36 + Math.cos(turned) * 16, 36 + Math.sin(turned) * 16, 4, 0, Math.PI * 2, false)
        d.fill()
        },
    opacity = { disabled ? @theme.opacityDisabled : 1 }
    ]

App [ width = 320, height = 160,
    volume: number = 40,
    row: View [ x = 20, y = 20,
        layout: SimpleLayout [ axis = x, spacing = 20, align = center ],
        Field [ label = "Volume", stacked = true, Knob [ value <-> app.volume ] ],
        Text [ textColor = { @theme.colorText }, text = { `volume: ${app.volume}` } ]
        ]
    ]
```

Taken a part at a time:

- **The value.** `value`, `fieldValue` and `commit` are the
  [delivery contract](#delivering-a-controls-value): the knob reports turns with `edit`, and
  the use site's `value <-> app.volume` decides where they land.
- **The drawing** reads `shown`, so the arc follows the finger while a drag is open. Its
  colors come from the theme, so the knob fits any app that themes it.
- **The drag** is one edit from press to release: `beginEdit()` on the press, `edit` on
  each `onDrag`, `endEdit()` on the release. The override of `onPointerDown` calls `super` first,
  which is what gives the knob focus when it is pressed. `claim = y` keeps a vertical drag
  on the knob instead of scrolling the page under it.
- **The role.** `accessibilityRole = slider` tells a screen reader what the knob is, and a
  slider is announced with its value and range, so it names those. The adjust gesture calls
  `accessibilityIncrement()` and `accessibilityDecrement()`, and `Control` sends the arrow
  keys to the same two methods, so the keyboard comes free. A role says what a control
  *does*, never how it looks: a knob, a dial and a fader are all sliders.
- **The name** comes from the `Field` around it: the caption "Volume" labels the knob for a
  screen reader as it does for the eye.

A choice among several of your own — tiles, chips, cards — is the same idea with the
choosing done for you: each is a `ChoiceItem`, drawn as you like, in a `ChoiceControl`
([Controls](declare-docs:guide:controls@choosing-one-of-many)).

The library's controls are written the same way, in `library/`, with nothing a class of
yours can't use. [Your own controls](declare-docs:guide:accessibility@your-own-controls)
covers the roles and what each one asks you to name.

## Icons

Small single-color marks are **drawn, not typed**. Font glyphs may be missing, render
differently per platform, and are the wrong shapes — a `✓` sits on the baseline and reads
like a square-root sign. [`Icon`](declare-docs:Icon) is the base for drawn marks, and the set that ships
(chevrons, checks, close, plus and minus, the light/dark/auto triad) is written this way.
Use an icon wherever a symbol stands for something to press or a state to see; an arrow in a
sentence is punctuation, and stays text. For a keyboard shortcut, [`KeyLabel`](declare-docs:KeyLabel)
shows the keys as the person's own keyboard spells them, and [`KeyIcon`](declare-docs:KeyIcon)
is the drawn Return, Escape, Delete or Tab it uses.
Author in a **16×16 box**:

```declare
class BoltIcon extends Icon [
    draw(d: DrawContext) {
        d.scale(unit, unit)
        d.strokeStyle = ink
        d.lineWidth = weight / unit
        d.lineCap = "round"
        d.lineJoin = "round"
        d.beginPath()
        d.moveTo(9.5, 1.5)
        d.lineTo(4.5, 8.5)
        d.lineTo(8, 8.5)
        d.lineTo(6.5, 14.5)
        d.lineTo(11.5, 7.5)
        d.lineTo(8, 7.5)
        d.closePath()
        d.stroke()
        }
    ]


App [ width = 320, height = 120, fill = white, textColor = black,
    row: View [ x = 20, y = 24,
        layout: SimpleLayout [ axis = x, spacing = 18 ],
        BoltIcon [ y = center, iconSize = 16 ],
        BoltIcon [ y = center, iconSize = 24 ],
        BoltIcon [ y = center, iconSize = 44 ]
        ]
    ]
```

One path, three sizes. [`unit`](declare-docs:Icon.unit) scales the 16-box to the requested size, and dividing the
stroke by `unit` keeps its weight constant in real pixels, so the three look like one
family. `ink` follows the provided text color, so an icon beside a muted label goes muted
on its own; where no text color is provided it falls back to black, so state `ink` when
you are not sure.

A control names its icons by class: `Button [ iconLeft = "PlusIcon" ]`, and `iconRight`
for the trailing slot. The library's marks include `ChevronIcon`, `ArrowIcon`, `CheckIcon`,
`CloseIcon`, `PlusIcon`, `MinusIcon` and `MagnifierIcon`, the glass a search field shows. Any icon class works, your own included, and a subclass that sets
an attribute is the way to give a control a variant of a library mark:

```declare
class BackChevron extends ChevronIcon [ dir = "left" ]

App [ width = 320, height = 80, fill = { @theme.colorBackground },
    Button [ x = 20, y = 20, label = "Albums", iconLeft = "BackChevron" ]
    ]
```

The library has the everyday marks, each a class that takes its size and color from where it sits:

`CutIcon`, `CopyIcon`, `PasteIcon`, `EditIcon`, `DeleteIcon`, `ShareIcon`, `SettingsIcon`,
`UndoIcon`, `RedoIcon`, `SaveIcon`, `FolderIcon`, `FileIcon`, `DownloadIcon`, `UploadIcon`,
`PrintIcon`, `LinkIcon`, `ImageIcon`, `MailIcon`, `PhoneIcon`, `CalendarIcon`, `ClockIcon`,
`PersonIcon`, `PeopleIcon`, `HomeIcon`, `StarIcon`, `HeartIcon`, `BellIcon`, `LockIcon`,
`EyeIcon`, `EyeOffIcon`, `InfoIcon`, `WarningIcon`, `HelpIcon`, `FilterIcon`, `SortIcon`,
`MoreIcon`, `MenuIcon`, `RefreshIcon`, `PlayIcon`, `PauseIcon`, `PlaceIcon`, `TagIcon`,
`SignOutIcon`, `ExternalIcon`.

A control shows one by name: `Button [ label = "Share", iconLeft = "ShareIcon" ]`, a menu item's
`icon: "CopyIcon"`, or a text field's `iconLeft = "MailIcon"`. Where only data names a class, keep
it in the build with `use [ ShareIcon ]`. A theme may draw the whole set in its own hand: under
Redmond they are Fluent's and under Mountain View Material's. To have one of those sets under any
theme, use `FluentIcon [ glyph = "share" ]` or `MaterialIcon [ glyph = "share" ]`. Their names are
the library's, so a class of your own needs another.

## Writing a layout

[`SimpleLayout`](declare-docs:SimpleLayout), [`WrappingLayout`](declare-docs:WrappingLayout) and [`ResponsiveLayout`](declare-docs:ResponsiveLayout) are [`Layout`](declare-docs:Layout) subclasses, each
essentially one method. The method is `place()`: return one box per child the layout
manages, and the runtime positions them.

```declare
class DiagonalLayout extends Layout [
    step: number = 16,
    place() {
        let i = 0
        return this.laid().map((c) => {
            const box = ({ x: i * this.step, y: i * this.step })
            if (c.visible) i = i + 1
            return box
            })
        }
    ]


App [ width = 340, height = 170, fill = white,
    deck: View [ x = 20, y = 20,
        layout: DiagonalLayout [ step = 20 ],
        View [ width = 140, height = 44, cornerRadius = 8, fill = steelblue ],
        View [ width = 140, height = 44, cornerRadius = 8, fill = cadetblue ],
        View [ width = 140, height = 44, cornerRadius = 8, fill = slategray ]
        ]
    ]
```

`laid()` is the children this layout is responsible for, and the boxes line up with it by
index. A box names only the attributes the layout owns — `{ x, y }` here, so sizes stay
the children's — and `this.contentExtent("width")` is the room to divide, the view's size
less its padding. Note the one permission a layout has that a constraint does not: **a
layout may aggregate over its children** — total their widths, find the longest row —
because arranging children is its job. The runtime runs `place()` again whenever anything
it read changes — the children, their sizes, the room, the layout's own attributes — so a
layout attribute bound to a fact, or moved by a spring, re-arranges as it changes.

A box can carry a size as well as a place. When what changes is **where the room goes** — a
panel beside the main view on a wide screen, a strip under it on a narrow one — the layout
divides the room it has, and neither child states a size or a place:

```declare
class SplitLayout extends Layout [
    wide: boolean = true,
    side: number = 160,
    strip: number = 56,
    place() {
        const w = this.contentExtent("width")
        const h = this.contentExtent("height")
        const s = this.side, t = this.strip
        return this.laid().map((c, i) => this.wide
            ? (i == 0 ? ({ x: 0, y: 0, w: w - s, h: h }) : ({ x: w - s, y: 0, w: s, h: h }))
            : (i == 0 ? ({ x: 0, y: 0, w: w, h: h - t }) : ({ x: 0, y: h - t, w: w, h: t })))
        }
    ]

App [ width = 520, height = 200, fill = white, textColor = black,
    frame: View [ width = 100%, height = 100%,
        layout: SplitLayout [ wide = { app.width >= 480 } ],
        main: View [ fill = whitesmoke, Text [ x = center, y = center, text = "main" ] ],
        aside: View [ fill = gainsboro, Text [ x = center, y = center, text = "aside" ] ]
        ]
    ]
```

Written without it, each child carries the division itself — `width = { app.wide ? … : … }`,
`y = { app.wide ? … : … }` — worked out again in each: a layout done by hand. A box may name
`x`, `y`, `w`, `h`; `vis: false`, which hides that child; and
`stretch: { w, h }`, a size that applies only where the child's content would otherwise
decide it.

A layout of your own reads the same facts the library's do — each child's natural size
(`contentWidth`, `contentHeight`), its range, whether it flexes or shrinks — and a `w` or `h`
in a box sizes that child within its range ([Sizes](declare-docs:guide:layout@a-list-that-fills-and-scrolls)). For an arrangement that glides between two
layouts, give it `glides = true`
([Animated arrangements](declare-docs:guide:animated-arrangements@layouts-that-glide)).

## Runtime services

A view of your own sometimes needs something only the runtime can do. This is the short list:

| you need | the call |
|---|---|
| paint above your siblings | `this.raise()` |
| a view's position in the app's coordinates | `v.rootOrigin()` |
| move keyboard focus, or save and restore it | [`Focus.focus(v)`](declare-docs:Focus.method.focus) · [`Focus.getFocus()`](declare-docs:Focus.method.getFocus) |
| answer keys, nearest the focus first | [`keyBindings`](declare-docs:View.keyBindings), each key a method of yours |
| build structure that genuinely cannot be declared | `parent.createView("Name", props)` · `v.discard()` |
| decide what Tab reaches inside a container | override [`tabOrder()`](declare-docs:View.method.tabOrder), compose [`tabDefault()`](declare-docs:View.method.tabDefault) |

Something that opens over the interface needs none of it: extend the library's
[`Floating`](declare-docs:Floating), or the kind of overlay you mean, and its layer, its focus and
its closing come with it ([Your own overlay](declare-docs:guide:overlays@your-own-overlay)).

[`createView`](declare-docs:View.method.createView) is for the rare structure that has no data to
drive it; a collection comes from replication, which reconciles, keys and removes for you. A view you create is yours
to [`discard()`](declare-docs:View.method.discard). A
built-in or library class you only ever name as a string needs `use [ Name ]` at the top level:
without it the name is refused, on a development page as in a production build, which carries
only the classes a program uses. A class the program itself declares needs nothing.

---

The proof is readable: open `library/`. [`Checkbox`](declare-docs:Checkbox) is under eighty lines of code,
`SimpleLayout` is its one `place()` method over three attributes, and nothing in either is a
move you cannot make.

**What you can now do:** build a control on equal terms with the library's, extend a
class and still reach its base, draw what attributes cannot say, author crisp icons,
write a layout, and ask the runtime for what only it can do.

[Next: **Menus, dialogs and overlays** →](declare-docs:guide:overlays)
