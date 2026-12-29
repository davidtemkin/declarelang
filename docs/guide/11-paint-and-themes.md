<!-- nav: Paint and themes -->
<!-- part: Building -->

# Paint and themes

How a view looks is set with attributes, the same way as its size and position. A color, a
border or a shadow is a value like `width`, and a constraint can compute it.

This chapter starts with painting a single view. It then shows how a value can apply to a whole
region of the interface, and how themes use that to style an entire app. The theme sections go in
steps, from changing nothing at all to a design of your own with controls of your own, and most apps
stop early: [How far to go](declare-docs:guide:paint-and-themes@how-far-to-go) says where. Every
theme setting, grouped, is listed in [Theme settings](declare-docs:guide:theme-settings).

## Painting a view

A view's appearance comes from a few attributes:

```declare
App [ width = 320, height = 170, fill = whitesmoke, textColor = #172530,
    card: View [ x = 30, y = 30, width = 260, padding = 20, cornerRadius = 12,
        fill = white,
        stroke = { Stroke(1, 0xD6DCE2) },
        shadow = { Shadow(0, 10, 20, 0x00000033) },
        layout: SimpleLayout [ axis = y, spacing = 8 ],
        Text [ fontSize = 16, fontWeight = bold, text = "Painting" ],
        Text [ textColor = slategray, text = "fill · stroke · shadow · radius" ]
        ]
    ]
```

- [`fill`](declare-docs:View.fill) paints the view's box with a color or a gradient. The default,
  `null`, paints nothing. The box still takes up room and still receives clicks.
- [`cornerRadius`](declare-docs:View.cornerRadius) rounds the corners. Give one number for all four,
  or a list `[topLeft, topRight, bottomRight, bottomLeft]`. A tab joined to the pane below it is
  `[8, 8, 0, 0]`.
- [`stroke`](declare-docs:View.stroke) draws a border inside the box, so it never changes the layout.
  Write `Stroke(width, color)`, or a list of four, `[top, right, bottom, left]`, with `null` for a side
  that has no border. A line under a row is `[null, null, Stroke(1, #DBE1E9), null]`.
- [`shadow`](declare-docs:View.shadow) is `Shadow(dx, dy, blur, color)`, drawn outside the box.
- [`opacity`](declare-docs:View.opacity) fades the view and everything inside it.
- `visible = false` hides the view. It stops drawing and stops receiving input, but it stays built.
- `clip = true` cuts off any child that extends past the box.

Each kind of value is made with its type: `Stroke(…)`, `Shadow(…)`, `Gradient.linear(…)`,
`VisualFilter.blur(…)`. You write them the same way as a plain value or inside `{ }`.

A color can be written `#4169E1` or as a CSS name such as `royalblue`. Inside `{ }`, write it as a
string, `"#4169E1"` or `"royalblue"`, or as a number, `0x4169E1`. The functions on `Color` work with
colors:

| Function | What it gives |
|---|---|
| `Color.withAlpha(c, 0.4)` | `c` at 40% opacity |
| `Color.mix(a, b, t)` | a color between `a` and `b`; `t` is how far toward `b` |
| `Color.lighter(c, 0.1)`, `Color.darker(c, 0.1)` | `c` made lighter or darker |
| `Color.contrast(a, b)` | the contrast ratio between two colors, as the accessibility guidelines measure it |
| `Color.from(s)` | the color a string names, or `null` if it names none |
| `Color.hex(c)` | the color as text, `"#RRGGBB"` |

A color with transparency is stored in its own format. Use these functions to compute with colors,
and not bit operations.

Views can also be filtered, blended and masked. Each of these is an attribute as well:

```declare-fragment
card: View [ visualFilter = { [VisualFilter.blur(d * 1.15), VisualFilter.brightness(1 - d * 0.13)] } ],  // filter the view and its children
glass: View [ backdrop = VisualFilter.frost(20, 1.4), fill = #F9F9FBDB ],             // blur what lies behind it
chip: View [ blendMode = multiply ],                                     // blend with what is already drawn
fade: Image [ mask = Gradient.linear("180deg", #00000000, #000000FF) ],         // fade out along a gradient
glow: View [ fill = Gradient.radial(0.5, 0.38, 0.3, #FFFFFF60, #FFFFFF00) ],
dial: View [ fill = Gradient.conic(0.5, 0.5, 0, #FF5A36, #FFD23F, #FF5A36) ]
```

`visualFilter` takes one `VisualFilter` or a list of them. The filters are `blur`, `brightness`,
`contrast`, `saturate`, `grayscale`, `invert`, `sepia`, `hueRotate`, `colorize`, and a `Shadow`.
They apply to the view and its children together. [`backdrop`](declare-docs:View.backdrop) applies the
same filters to whatever is behind the view, inside the view's shape. Menus and sheets use it for
their frosted look. [`blendMode`](declare-docs:View.blendMode) sets how the view's pixels combine with
those beneath it. None of these affect clicks or focus. The [`View`](declare-docs:View) reference has
the details.

## Provided values

Some values apply to a region of the interface, not to a single view. Examples are the size of text
in a sidebar, how compact a panel is, or the look of the whole app. A view can **provide** such a
value, and every view inside it can read it with **`@`**.

Text is the first example. The text attributes
[`textColor`](declare-docs:Text.textColor), [`fontSize`](declare-docs:Text.fontSize),
[`fontFamily`](declare-docs:Text.fontFamily), [`fontWeight`](declare-docs:Text.fontWeight) and
[`letterSpacing`](declare-docs:Text.letterSpacing) are provided values. Set one on a container, and
every [`Text`](declare-docs:Text) inside uses it, unless a view closer to the text sets its own:

```declare
App [ width = 320, height = 130, fill = white,
    fontFamily = ["Helvetica Neue", "sans-serif"], fontSize = 15, textColor = #172530,
    col: View [ x = 20, y = 20,
        layout: SimpleLayout [ axis = y, spacing = 6 ],
        Text [ fontWeight = bold, text = "Rain or Shine?" ],
        Text [ text = "94110" ],
        Text [ textColor = royalblue, text = "this one sets its own color" ]
        ]
    ]
```

If you know CSS, this resembles inheritance. There are no selectors and no specificity rules. A view
reads the value from the nearest view above it that provides one, and the value stays live: change it,
and every view that reads it updates.

You can provide a value of your own. Declare it as an attribute on a container, and read it below as
`@name`:

```declare
class Row [ width = 100%, height = { 16 + 12 * @density }, cornerRadius = 6, fill = white,
    label: string = "",
    Text [ x = 12, y = center, text = { classroot.label } ]
    ]

App [ width = 340, height = 170, fill = #F0F3F6, fontSize = 13, textColor = #172530,
    density: number = 2,
    onClick() { density = density == 2 ? 1 : 2 },
    list: View [ x = 20, y = 20, width = 300,
        layout: SimpleLayout [ axis = y, spacing = 6 ],
        Row [ label = "each row reads @density" ],
        Row [ label = "the App declares it: click to change it" ],
        Row [ label = "fontSize 13 is provided the same way" ]
        ]
    ]
```

`@density` reads the value that applies where it is written. That is the view's own value if the
view provides one, and otherwise the nearest one above it. `@` can stand alone as a value
(`fill = @theme.colorSurface`) or appear inside `{ }` with other code. The `@` makes it clear that the
value comes from outside the view.

A provided value can be defined in terms of the value above it. `fontSize = { @fontSize * 1.25 }` on a
heading makes its text a quarter larger than the text around it. Because a value cannot read itself,
`@fontSize` here reads the value from above.

**When nothing provides the value.** Anything the App provides always has a value. That includes the
theme, and any value you declare on the App, like `density` above. A value declared on some other
view might not be there: a `Row` could be used outside the panel that declares `density`. The compiler
then asks you to say what to use instead, with TypeScript's `??`:
`height = { 16 + 12 * (@density ?? 2) }`.

## How far to go

Styling an app is a ladder. Each step below is complete on its own, and each section says when you
can stop.

| Step | You want | Section |
|---|---|---|
| 0 | the app to look right with no styling at all | [The theme every app has](declare-docs:guide:paint-and-themes@the-theme-every-app-has) |
| 1 | a platform's look, light or dark, sized for a pointer or a finger | [Choosing a preset](declare-docs:guide:paint-and-themes@choosing-a-preset), [Desktop and touch](declare-docs:guide:paint-and-themes@desktop-and-touch), [Dark mode](declare-docs:guide:paint-and-themes@dark-mode) |
| 2 | your brand color | [Your brand color](declare-docs:guide:paint-and-themes@your-brand-color) |
| 3 | your own surfaces, text colors, corners and type | [A theme of your own](declare-docs:guide:paint-and-themes@a-theme-of-your-own) |
| 4 | values your design has that no setting covers | [Settings of your own](declare-docs:guide:paint-and-themes@settings-of-your-own) |
| 5 | your design in dark mode and on touch | [Modes](declare-docs:guide:paint-and-themes@modes) |
| 6 | the library's controls shaped differently | [Restyling the library's controls](declare-docs:guide:paint-and-themes@restyling-the-library-s-controls) |
| 7 | part of the app different from the rest | [A theme for part of the app](declare-docs:guide:paint-and-themes@a-theme-for-part-of-the-app) |
| 8 | a control of your own that every theme can style | [Your own controls](declare-docs:guide:paint-and-themes@your-own-controls) |
| 9 | a control's parts drawn your own way, or from images | [Drawing a control's parts](declare-docs:guide:paint-and-themes@drawing-a-control-s-parts) |

Two rules hold at every step. Take every color, size and shadow from the theme rather than writing
it into a view. And before adding a setting of your own, look for the theme's setting that already
means it: [Theme settings](declare-docs:guide:theme-settings) lists
them all.

Three of the bundled apps are worked examples. **Tracker** (`apps/tracker`) is the usual case: it
keeps `SanFrancisco`, sets the two roles it colors its own way (`colorSuccess`, `colorError`), and
adds settings only for what is its own, the colors of an issue's status and priority. **Todo**
(`apps/todo`) is a look of its own: its `Paper` theme sets the surfaces, text, lines, control and
status roles, gives each a dark value in a State, and adds settings for its lists' and tags' colors.
**Cadence** (`apps/cadence`) is one training log shipped as thirteen brands, each a class extending a
common `Brand` and switched while the app runs; the brands differ in type, shapes, drawn charts
and words as well as color.

## The theme every app has

A **theme** holds everything about how an app looks apart from its structure: colors, text sizes and
weights, spacing, control sizes, corner radii, shadows and motion. It also holds how those values
change for dark mode, for a touch screen, and for people who use larger text.

Every app has a theme before you write anything about one. The App provides an instance of
[`SanFrancisco`](declare-docs:SanFrancisco), Declare's own look, as `theme`. The library's controls
read it. This app sets nothing about its appearance:

```declare
App [ width = 360, height = 150,
    col: View [ x = 20, y = 20, width = 320, layout: SimpleLayout [ axis = y, spacing = 10 ],
        TextInput [ width = 100%, placeholder = "Name", accessibilityLabel = "Name" ],
        Checkbox [ label = "Send me updates", checked = true ],
        row: View [ layout: SimpleLayout [ axis = x, spacing = 8 ],
            Button [ label = "Cancel" ], Button [ label = "Sign up", primary = true ] ]
        ]
    ]
```

Without any further code, this app already does the following:

- The window is painted in the theme's background color. (A program inside another page leaves its
  background to that page, so many of the examples here, which are, set
  `fill = @theme.colorBackground` themselves.)
- On a phone, or in a window narrower than 600 points, controls, rows and text grow to touch sizes.
- When the person asks for more contrast or less motion, the theme applies those settings.

Two system settings are not followed unless you ask. The app stays light when the computer is set
to dark mode, and its text stays the same size when the person sets a larger text size. That way
the app looks the same on every machine, and you decide when to support each one. Each takes one
line, shown in [Dark mode](declare-docs:guide:paint-and-themes@dark-mode) and
[Text size](declare-docs:guide:paint-and-themes@text-size) below.

**Reading the theme in your own views.** A view reads a value from the theme with `@theme`. The
theme's attributes are called **tokens**:

```declare
App [ width = 320, height = 120, fill = @theme.colorBackground,
    card: View [ x = 20, y = 20, width = 280, padding = 16, cornerRadius = @theme.radiusL, fill = @theme.colorSurface,
        layout: SimpleLayout [ axis = y, spacing = 4 ],
        Text [ textRole = heading, text = "Billing" ],
        Text [ textColor = @theme.colorTextMuted, text = "Your plan renews on March 3." ]
        ]
    ]
```

A handful of tokens cover most of what a view of your own needs:

| Token | Use it for |
|---|---|
| `colorBackground` | the window behind everything |
| `colorSurface` | cards, panels, fields |
| `colorText`, `colorTextMuted` | text, and secondary text |
| `colorLine` | dividers and hairlines |
| `colorAccent` | anything that should carry the brand color |
| `radiusM`, `spaceM` | a corner and a gap of the theme's usual size |
| `sizeControlHeight` | a view that sits in a row with controls |

The compiler checks token names. `@theme.colorSurfce` is an error, and the message names the correct
token. It also knows which theme class can be in force where the read is: if your app's theme is a
class of your own, `@theme` reads its tokens too, checked; inside a part of the app that sets a
different theme, only that theme's tokens are. A view that reads a token updates when that token
changes, and only then.
`npx declare-help Theme` lists every token with a description.

**Text.** A `Text` takes its size, weight, font and color from the theme. It says what kind of text it
is with [`textRole`](declare-docs:Text.textRole): `body` (the default), `title`, `heading`, `label` or
`caption`. Each role has its own size and weight in the theme, and each follows the app's text size
and the device. Set a text attribute on a container only for a region that should look different,
such as white text on a dark card.

## Choosing a preset

Declare includes four themes for current platforms:

| Theme | Look |
|---|---|
| `SanFrancisco` | Declare's own look, and the default |
| `Cupertino` | Apple's platforms: macOS with a pointer, iOS on touch |
| `Redmond` | Windows 11 |
| `MountainView` | Material Design |

To use one, write an instance of it as the App's `theme`, the way `layout:` takes a layout:

```declare
App [ width = 360, height = 90, fill = @theme.colorBackground,
    theme: Cupertino [ ],
    row: View [ x = 20, y = 24, layout: SimpleLayout [ axis = x, spacing = 8 ],
        Button [ label = "Cancel" ], Button [ label = "Save", primary = true ],
        Switch [ checked = true, accessibilityLabel = "Wi-Fi" ] ]
    ]
```

The theme is an instance, so you can set its inputs, such as its accent color or its appearance,
where you create it. The sections below use that.

Each of the four presets has a light and a dark rendition, works with a pointer and on touch, and
scales with text size. They also share the same set of tokens and the same rules for modes, so anything
in this chapter works with all four.

The library also has three historical themes: `Cupertino1984` (the original Macintosh),
`Cupertino2000` (Mac OS X 10.0) and `Redmond2001` (Windows XP). They reproduce one fixed appearance
each, as those systems had. They have no dark mode and no other accent colors.

**Which to start from.** The normal case is `SanFrancisco`, customized: your brand color, then your
surfaces and type, as the sections below show. Any of the four current presets is just as complete
and just as open to customization, so start from `Cupertino`, `Redmond` or `MountainView` when you
want that platform's look. The themes other than `SanFrancisco` were also built to make sure the
theme system and the library's controls are flexible enough for real, diverse designs, from a current
platform's to a 1984 one's. The three historical themes in particular show how far a theme can go
within Declare, and are worth reading as worked examples of deep customization: their source is in
`library/themes`.

## Desktop and touch

Every theme sizes its controls for a pointer or for a finger. The theme decides with its `touch`
input, which is true when either of these holds:

- the app is narrower than the theme's `compactWidth`, 600 points by default, as a phone is;
- the device is built for touch (`app.touchFirst`): a phone or a tablet, an iPad with a keyboard
  included.

While `touch` is true, the theme's touch mode applies: controls grow from 30 to 34 points at the
regular size, rows in lists, menus and grids to 44, and body text to 17. Every library control
follows, with no code of yours.

A layout of your own can follow the same decision by reading it. On a computer the buttons below sit
in a row; on a phone they stack:

```declare
App [ width = 640, height = 140, fill = @theme.colorBackground,
    bar: View [ x = 20, y = 20, width = 320,
        layout: SimpleLayout [ axis = { @theme.touch ? "y" : "x" }, spacing = 8 ],
        Button [ label = "Archive" ], Button [ label = "Delete" ] ]
    ]
```

To decide it yourself, set the input on the theme where you create it: `touch = true` sizes for a
finger everywhere, `touch = false` never does, and `compactWidth = 500` moves the point at which a
narrow window counts as a phone.

```declare-fragment
look: SanFrancisco [ touch = { app.touchFirst } ]      // the device decides; the window's width does not
```

## Dark mode

An app is light unless you set its theme's `appearance`. This is deliberate. A good dark rendition is
designed, and you should look at it before you ship it. To follow the system setting, set
`appearance` from `app.systemDark`:

```declare
App [ width = 320, height = 110, fill = @theme.colorBackground,
    theme: SanFrancisco [ appearance = { app.systemDark ? "dark" : "light" } ],
    Text [ x = 20, y = 20, text = "light or dark, as the system is" ]
    ]
```

To let the reader choose, keep a setting of your own that starts by following the system, and use an
[`AppearanceSwitch`](declare-docs:AppearanceSwitch):

```declare-fragment
App [ themeMode: string = "auto",
    isDark: boolean = { app.themeMode == "auto" ? app.systemDark : app.themeMode == "dark" },
    theme: SanFrancisco [ appearance = { app.isDark ? "dark" : "light" } ],
    AppearanceSwitch [ dark = { app.isDark },
        commit(v: boolean) { app.themeMode = v ? "dark" : "light" } ]
    ]
```

The presets have a dark rendition already. A theme of your own gets one in two steps: give the dark
values of the colors you set in a State of your theme class (see
[A dark design of your own](declare-docs:guide:paint-and-themes@modes)), and set `appearance` as above.
Whatever your State leaves out takes the preset's dark value, and the library's controls follow both.

## Your brand color

The most common change to a theme is its accent color. Set the preset's `accent`:

```declare
App [ width = 380, height = 90, fill = @theme.colorBackground,
    theme: Cupertino [ accent = teal ],
    row: View [ x = 20, y = 24, layout: SimpleLayout [ axis = x, spacing = 8 ],
        Button [ label = "Cancel" ], Button [ label = "Save", primary = true ],
        Checkbox [ label = "Remember", checked = true ] ]
    ]
```

Everything that uses the accent changes with it: the primary button, its hover and pressed colors,
selected rows, check boxes, the focus ring and links. Each preset derives those colors from the
accent the way its platform does, and keeps the colors its platform does not take from the accent,
such as the green of an Apple switch. With the preset's own accent, every color is the platform's
exact value. With another accent, the colors that the platform bases on the accent are computed from
yours, and the other colors stay as designed.

In dark mode a theme uses `accentDark`, which defaults to the same color as `accent`. Set it when your
brand has a lighter or brighter version for dark backgrounds:

```declare-fragment
look: SanFrancisco [ accent = sienna, accentDark = coral ]
```

Set `accent`, and do not set `colorAccent`. The theme's modes set `colorAccent` from `accent` and
`accentDark`, so a value you give `colorAccent` directly would be replaced in dark mode.

Two presets work slightly differently. In `MountainView`, the accent is the seed color that Material
Design builds its whole palette from, in light and dark, so `accentDark` has no effect. `Cupertino`
also offers `macAccent`, one of the eight accent colors in the Mac's settings, by name
(`macAccent = "purple"`). Each brings the exact colors Apple uses for it in light and dark mode.

## Text size

Two values decide how large text is:

- `textScale` is the person's text size. It is 1 unless your app follows the text size set on the
  person's system.
- `textSize` is the app's own text size. It is 1 unless you set it, and it multiplies `textScale`. A
  reader that offers its own size switch sets `textSize`.

To follow the system setting, set `textScale` on the theme from `app.accessibilitySettings`, with the
largest size you have checked your app at:

```declare-fragment
look: SanFrancisco [ textScale = { Math.min(app.accessibilitySettings.textScale, 1.35) } ]
```

The app then updates when the person changes the setting. A larger limit is fine once your layouts
hold up at that size.

Every text role grows with both values. So do the lengths that hold text, such as control heights, row
heights and the width of a dialog. Here a [`TextSizeSwitch`](declare-docs:TextSizeSwitch) sets the
text size of one region:

```declare
App [ width = 380, height = 180, fill = @theme.colorBackground, readerSize: number = 1,
    TextSizeSwitch [ x = 20, y = 16, value = { app.readerSize },
        commit(v: object) { app.readerSize = v as number } ],
    page: View [ x = 20, y = 64, width = 340,
        theme = { @theme.adjusted({ textSize: app.readerSize }) },
        layout: SimpleLayout [ axis = y, spacing = 6 ],
        Text [ textRole = heading, text = "Chapter one" ],
        Text [ width = 100%, wrap = true, text = "Every size in this region follows the switch, on top of the person's own text size." ]
        ]
    ]
```

The `theme` line gives the region its own copy of the theme. The next section explains how that
works.

A view of your own that holds text can follow the text size too. The theme has two methods for it.
`@theme.scaledFont(15)` returns a font size that starts at 15, and `@theme.scaledLength(24)` returns a
length that starts at 24. Both return their argument at the default sizes.

## A theme for part of the app

A view can give the views inside it a changed copy of the theme. Here the toolbar's controls are
small, and the rest of the app is unchanged:

```declare
App [ width = 380, height = 110, fill = @theme.colorBackground,
    col: View [ x = 20, y = 16, layout: SimpleLayout [ axis = y, spacing = 12 ],
        toolbar: View [ theme = { @theme.adjusted({ controlSize: "small" }) },
            layout: SimpleLayout [ axis = x, spacing = 6 ],
            Button [ label = "Bold" ], Button [ label = "Italic" ], Button [ label = "Link" ] ],
        actions: View [ layout: SimpleLayout [ axis = x, spacing = 8 ],
            Button [ label = "Cancel" ], Button [ label = "Save", primary = true ] ]
        ]
    ]
```

In a view's own `theme`, `@theme` reads the theme from above. `adjusted()` returns a copy of that
theme with the tokens you name changed. Tokens that are derived from them are computed again, so here
every size in the toolbar that depends on `controlSize` changes. The copy keeps following the theme
above it: if the app switches to dark mode, so does the toolbar. The keys you pass must be tokens the
theme has.

What you name is what this part of the app gets, in dark mode and in every other mode. A value worked
out from the theme follows the modes, because the theme does: `@theme.typeBodySize * 1.5` is always
half as large again as the text around it, and `Color.mix(@theme.colorSurface, @theme.colorAccent, 0.1)`
is a light tint in light mode and a dark one in dark mode. A fixed value stays as it is. If you fix a
background, dark mode still changes the color of the text on it, so work the background out from the
theme, or name the text color too.

The copy belongs to the view. It is made once and discarded with the view.

`adjusted()` also works in an attribute's value, when several parts of the app share one adjusted
theme. The copy then belongs to the object the attribute is on:

```declare
App [
    readerSize: number = 1.2,
    reader: Theme = { @theme.adjusted({ textSize: app.readerSize }) },

    notes: View [ theme = { app.reader }, Text [ text = "Notes" ] ],
    preview: View [ y = 30, theme = { app.reader }, Text [ text = "Preview" ] ]
]
```

Both views use the same copy, and both follow `readerSize` when it changes. `adjusted()` is called
in a value like these, not in a method or a handler.

## A theme of your own

When you change more than a color or two, make a theme class. Extend a preset and set only what is
different:

```declare
class Acme extends SanFrancisco [
    accent = sienna,      // the brand color: everything based on the accent follows it
    radiusM = 4            // squarer corners, wherever a control reads radiusM
    ]

App [ width = 360, height = 120, fill = @theme.colorBackground,
    theme: Acme [ ],
    row: View [ x = 20, y = 20, layout: SimpleLayout [ axis = x, spacing = 8 ],
        Button [ label = "Save", primary = true ],
        Button [ label = "Cancel" ],
        Checkbox [ label = "Remember", checked = true ]
        ]
    ]
```

Most tokens are derived from a few others. The base theme computes them with constraints, the same as
any attribute:

```declare-fragment
colorAccentHovered: Color = { Color.mix(colorAccent, 0x000000, 0.08) },
colorControlSelected: Color = { Color.mix(colorSurface, colorAccent, 0.22) },
```

So you set the values that are real design decisions, such as the brand color, the body text size and
the corner radius, and the rest follow, in every mode.

**Set the theme's roles; don't make parallel ones.** Every library control reads the role tokens,
and so do the modes and the presets. A brand's background belongs in `colorBackground`, its card
color in `colorSurface`, its hover shade in `colorControlHovered`. A setting of your own with the
same meaning (`cardColor`, `hover`) restyles only the views that read it, misses the library's
controls, and is left behind by dark mode. The roles, by what they govern:

| Group | Roles | Set them when |
|---|---|---|
| Surfaces | `colorBackground`, `colorSurface`, `colorSurfaceRaised`, `colorScrim` | your brand has its own ground and card colors |
| Text | `colorText`, `colorTextMuted`, `colorTextFaint`, `colorLink`, `colorTextInverse` | its text is not the preset's near-black |
| Lines | `colorLine`, `colorControlStroke` | its dividers or control edges differ |
| Controls | `colorControl`, `colorControlHovered`, `colorControlPressed`, `colorControlSelected`, `colorTrack` | its controls rest, hover or select in other colors |
| Status | `colorError`, `colorSuccess`, `colorWarning` | its status colors differ from the platform's |
| Accent | `accent`, `accentDark` (the input; read as `colorAccent`), `colorAccentText` (text and icons on an accent fill) | always, if it has a brand color |
| Type | `typeFamily`, `typeBodySize`, `typeBodyWeight`, `typeHeadingSize`, `typeHeadingWeight`… | it has its own typeface or scale |
| Shape | `radiusS`, `radiusM`, `radiusL`, `spaceS`, `spaceM`, `spaceL` | its corners or spacing differ |
| Depth | `shadowLow`, `shadowMid`, `shadowHigh`: three steps of elevation, for anything raised — a card or handle, something lifted, a menu or dialog | its shadows differ from the preset's |
| Motion | `motionGentleDuration`, `motionSnappyDuration`… | it moves faster or slower |

Most apps set a few from the first rows and stop.
[Theme settings](declare-docs:guide:theme-settings) has every token with
what it governs. Inside a theme class, tokens refer to each other
by name, without `@theme`, because they are attributes of the same object.

Change a theme's tokens in one of three ways: in a class that extends it, with `adjusted()` for part
of the app, or through its inputs, such as `accent`, `appearance` and `textSize`. Do not assign a token
in an event handler. An assignment replaces the token's constraint, in every mode.

## Settings of your own

A design often has a value no role covers: the color of a wordmark, the floor an editor's page sits
on, a chip's fill. A theme class can declare new tokens for those. Give each one a type and a default
that is derived from existing tokens, so it fits light and dark mode without more work:

```declare
class Acme extends SanFrancisco [
    accent = sienna,
    chipFill: Color = { Color.mix(colorSurface, colorAccent, 0.15) },
    chipTextColor: Color = { colorAccent }
    ]

class Chip [ label: string = "", height = { @theme.scaledLength(24) }, width = { this.t.width + 20 },
    cornerRadius = { height / 2 }, fill = @theme.chipFill,
    t: Text [ x = 10, y = center, textRole = label, textColor = @theme.chipTextColor, text = { classroot.label } ]
    ]

App [ width = 300, height = 70, fill = @theme.colorBackground,
    theme: Acme [ ],
    row: View [ x = 20, y = 20, layout: SimpleLayout [ axis = x, spacing = 8 ],
        Chip [ label = "Draft" ], Chip [ label = "Shared" ] ]
    ]
```

`@theme.chipFill` is checked like any other token. A new token has a default derived from the existing
ones, so adding it does not change anything that already exists.

Before adding one, check that no role already means it. `chrome: Color = #FBFAF8` beside a
`colorSurface` of the same value, or `danger` beside `colorError`, are two names for one decision:
the library's controls read the role, and the two drift apart the first time one of them changes.

**How tokens are named.** There are no groups of tokens. The name carries the grouping, in a fixed
order:

- A **role** token is shared by all controls. Its name is the family, then the element, then the
  property and the state: `colorAccentHovered`, `typeBodySize`, `radiusM`.
- A **component** token belongs to one control. Its name is the control, then the part, then the
  state, and it ends with the property: `menuHighlightFill`, `switchTrackOnFill`,
  `buttonFacePressedTextColor`.

| Family | Examples |
|---|---|
| `color` | `colorSurface`, `colorText`, `colorAccent`, `colorAccentHovered`, `colorError` |
| `type` | `typeBodySize`, `typeBodyWeight`, `typeHeadingSize`, `typeCaptionSize` |
| `size` | `sizeControlHeight`, `sizeRowHeight` |
| `space`, `radius`, `shadow` | `spaceM`, `radiusL`, `shadowHigh` |
| `motion`, `focus` | `motionSnappyDuration`, `focusRingColor` |
| a component | `buttonCornerRadius`, `menuRowHeight`, `menuHighlightFill` |

The last word of a component token says what kind of value it is, and comes from a fixed list: `Fill`
for an area, `TextColor` for text, `StrokeColor` for an edge, `Color` for a mark such as a check, then
`CornerRadius`, `Height`, `Padding`, `FontSize` and so on. A choice between two or more ways of drawing
something ends in `Style` and is a set of named options, such as `sliderThumbStyle = "bar"`. The
[`Theme`](declare-docs:Theme) reference has the full list.

## Methods on a theme

A theme class is a class, so it can have methods, and a view reaches them through `@theme` like
any setting. That makes a theme the home for anything that should change with the look, not only
values: how a number is written, a sentence in the app's voice, or how a mark is drawn.

```declare
class Ledger extends SanFrancisco [
    accent = #1F6F5C,
    money(n: number) -> string { return "$" + n.toFixed(2) },
    drawUnderline(d: DrawContext, w: number, h: number) {
        d.fillStyle = this.colorAccent
        d.fillRect(0, h - 3, w, 3)
    }
]

App [ width = 300, height = 90, theme: Ledger [ ], fill = @theme.colorBackground,
    total: Text [ x = 20, y = 20, text = { @theme.money(1234.5) } ],
    View [ x = 20, y = 52, width = 120, height = 12,
        draw(d: DrawContext) { @theme.drawUnderline(d, this.width, this.height) } ]
]
```

The view that calls `drawUnderline` doesn't know how it draws; another theme can draw it its own
way, and the view needn't change. Inside a theme's method, `this` is the theme, so it reads the
theme's own settings (`this.colorAccent`), as they are in the current mode.

## Switching themes while the app runs

An app with more than one look keeps one instance of each theme class, and sets `theme` to the
one in force. Changing which one restyles the whole app in one update:

```declare
class Day extends SanFrancisco [ accent = #2E6FE0, greeting: string = "Good morning" ]
class Night extends Day [ appearance = "dark", accent = #F2A900, greeting = "Good evening" ]

App [ width = 320, height = 110,
    day: Day [ ], night: Night [ ],
    evening: boolean = false,
    theme = { app.evening ? app.night : app.day },
    fill = @theme.colorBackground,
    Text [ x = 20, y = 20, text = { @theme.greeting } ],
    Button [ x = 20, y = 56, label = "Switch", onClick() { app.evening = !app.evening } ]
]
```

Each instance keeps its own settings while it isn't shown, so switching back finds it as it was.
`adjusted()` regions and modes follow the theme in force.

A view can read only what every theme it might be shown under has. Here `@theme.greeting`
checks, because `Night` extends `Day`, which declares it. A setting only one of the themes
declares is a compile error, since the other theme would have nothing to give. Declare a setting
the themes share on the class they have in common, with a default, and let each set its own
value.

## Modes

A theme reads a few **inputs**. The base theme fills most of them in from the device, the person's
settings and the app:

| Input | Values | Where it comes from |
|---|---|---|
| `appearance` | `"light"`, `"dark"` | your app; light unless you set it |
| `touch` | `true`, `false` | true when the app is narrower than `compactWidth` (600) or the device is touch-first |
| `textScale` | 1 unless set | the person's text size setting, when your app follows it |
| `textSize` | 1 unless set | your app |
| `contrast` | `"standard"`, `"more"` | the person's contrast setting |
| `reduceMotion` | `true`, `false` | the person's motion setting |
| `controlSize` | `"small"`, `"regular"`, `"large"` | your app, usually for part of it with `adjusted()` |

A **mode** is a [`State`](declare-docs:State) in the theme. It applies while an input has a certain
value, and it sets the tokens that differ in that mode. The base theme has three:

- `dark` applies while `appearance` is `"dark"`.
- `moreContrast` applies while `contrast` is `"more"`.
- `lessMotion` applies while `reduceMotion` is true. The theme's motion settings become 0, so the
  library's controls change at once.

Sizes need no mode: the base works each out from `touch` where it is set, as
`typeBodySize = { scaledFont(touch ? 17 : 13) }`. With `touch` true, controls are a little taller (34
points instead of 30 at the regular size), rows in lists, menus and grids are 44 points, and body text
is 17. A size your theme sets is its size everywhere, and one that should differ on touch says so
the same way.

Every theme has these modes, because every theme extends the base. The four presets add their own,
named after themselves: `cupertinoDark`, `cupertinoTouch` and so on. Modes combine without extra code.
Dark mode on a phone at a large text size is three States applied together.

**A dark design of your own.** A theme class can have its own modes. Declare a State with a new name.
Because it is declared after the base theme's States, it takes priority where they set the same token,
and the base's values still apply for every token it does not set:

```declare-fragment
class Acme extends SanFrancisco [
    accent = sienna, colorBackground = linen,
    acmeDark: State [ applied = { appearance == "dark" }, accentDark = coral, colorBackground = #1C1917 ]
    ]
```

Here `colorBackground = linen` on the class applies in light mode only. The base theme's `dark` State
also sets `colorBackground`, and a State takes priority over a value written on the class. So a value
that a mode should change goes in a State of your own, as `acmeDark` does. The compiler warns
(DECLARE4051) when a value you write on a theme class is overridden by one of the base theme's modes
and your class has no mode that sets it.

A design with no dark rendition can say so: `appearance = "light"` on the theme class keeps it light
whatever the system is set to, and the dark-mode warnings no longer apply to it.

## Restyling the library's controls

Each library control reads, besides the roles, a few tokens of its own: `buttonCornerRadius`,
`buttonPaddingX`, `menuRowHeight`, `menuHighlightFill`, `switchTrackOnFill` and so on. Their defaults
come from the roles, so most themes never set them. Set one in your theme class to reshape that
control everywhere:

```declare
class Rounded extends SanFrancisco [ buttonCornerRadius = 999, textInputCornerRadius = 999 ]

App [ width = 360, height = 100, fill = @theme.colorBackground,
    theme: Rounded [ ],
    row: View [ x = 20, y = 24, layout: SimpleLayout [ axis = x, spacing = 8 ],
        TextInput [ width = 160, placeholder = "Search", accessibilityLabel = "Search" ],
        Button [ label = "Go", primary = true ] ]
    ]
```

A control's tokens begin with its name, so
[Theme settings](declare-docs:guide:theme-settings) lists them together,
control by control.

## Your own controls

A control you write follows every theme when it:

- reads every color, size, corner radius, font size and shadow from `@theme`, using the most specific
  token that exists;
- takes its hovered, pressed, selected and disabled appearance from role tokens such as
  `colorControlHovered` and `opacityDisabled`, and does not mix its own;
- uses `@theme.sizeControlHeight` as its height when it sits in a row with other controls, so it lines
  up with them;
- does not check the device or the mode itself. The theme's tokens already have the right values for
  both.

Build it on [`Control`](declare-docs:Control), or [`ValueControl`](declare-docs:ValueControl) for one
that edits a value, rather than on a plain `View`: the keyboard, focus, the pressed and hovered
states and what a screen reader says come with it.

If the library's `Button` has no token for something you want to change, write a subclass of `Button`
that reads a token you declare in your theme class.

**A control with settings of its own.** A control that others will use with any theme, such as a
chart in a package, cannot add tokens to every theme. It brings its own small class of settings
instead, provided like the theme and read with `@`. Each default comes from the theme's roles, so the
control follows every preset and mode until an app says otherwise:

```declare
class ChartLook extends Node [ barFill: Color = { @theme.colorAccent }, gridStrokeColor: Color = { @theme.colorLine } ]

class Bars [ values: number[] = [], height = 80, width = 200,
    stroke = { [null, null, Stroke(1, @chartLook.gridStrokeColor), null] },
    draw(d: DrawContext) {
        d.fillStyle = @chartLook.barFill
        values.forEach((v, i) => d.fillRect(i * 26, d.h - v * 8, 20, v * 8))
        }
    ]

App [ width = 260, height = 120, fill = @theme.colorBackground,
    chartLook: ChartLook = { app.look }, look: ChartLook [ barFill = { @theme.colorSuccess } ],
    Bars [ x = 30, y = 20, values = { [3, 7, 5, 9] } ]
    ]
```

The app provides `chartLook`, as it provides `theme`, and sets what it wants different, here the
bars' color. Its names begin with the control's, as the library's component tokens do.

## Drawing a control's parts

Tokens change values. A few controls also have small parts that are drawn, such as the mark in a check
box. A theme can replace these drawings. A token ending in `Piece` names a class that draws the part,
and the control builds that class in place of its own drawing:

```declare
class StarMark extends CheckMark [
    draw(d: DrawContext) {
        const cx = d.w / 2, cy = d.h / 2 + 1, outer = d.w / 2, inner = outer * 0.45
        d.beginPath()
        for (let i = 0; i < 10; i++) {
            const r = i % 2 == 0 ? outer : inner, a = -Math.PI / 2 + i * Math.PI / 5
            d.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a))
            }
        d.closePath()
        if (on) { d.fillStyle = @theme.colorAccent; d.fill() }
        d.strokeStyle = on ? @theme.colorAccent : @theme.colorTextMuted
        d.lineWidth = 1.5
        d.stroke()
        }
    ]
class Starred extends SanFrancisco [ checkboxMarkPiece = "StarMark" ]
use [ StarMark ]

App [ width = 380, height = { app.col.height + 40 }, fill = @theme.colorBackground, theme: Starred [ ],
    col: View [ x = 20, y = 20, layout: SimpleLayout [ axis = y, spacing = 8 ],
        Checkbox [ label = "Starred", checked = true ], Checkbox [ label = "Not starred" ] ]
    ]
```

The check boxes keep their behavior: click one to change it. Only the drawing is the theme's. The
theme names the class as a string, so `use [ StarMark ]` tells the build to keep it.

The parts a theme can replace include the check box mark (`checkboxMarkPiece`), the radio button mark
(`radioMarkPiece`), a button's face (`buttonFacePiece`), a slider's thumb (`sliderThumbPiece`), a
window's controls and title bar (`windowControlsPiece`, `windowTitleBarPiece`), a dialog's icon and
frame (`dialogIconPiece`, `dialogFramePiece`) and the scroll bars (`scrollBarPiece`).

Each part has a base class that your drawing extends: `CheckMark`, `RadioMark`, `ButtonFace`,
`SliderThumb`, `SegmentFace`, `TrackPiece`, `SplitterGrip`, `ComboboxDropButton`, `SpinButton`,
`DisclosureMark`, `WindowControls`, `WindowTitleBar`, `WindowFrame`, `DialogIcon`, `DialogFrame` or
`ScrollBar`. Its attributes are the states the control sets, such as `on` and `down` for a check box,
or `isDefault` for a button. The control keeps its behavior, size, focus and accessibility. The piece
only draws, and does not receive presses. The scroll bar is the one exception: it handles presses by
asking its pane to scroll.

A control builds a piece only when the theme names one, and builds it again when a different theme
takes effect.

**A part drawn from an image.** A piece's drawing can paint a bitmap: give the piece an
[`Image`](declare-docs:Image) that is not shown, and paint it with `d.drawImage`, whole or a part of it:

```declare-fragment
class BrassMark extends CheckMark [
    art: Image [ source = "parts/brass-check.png", visible = false ],
    draw(d: DrawContext) { d.drawImage(classroot.art, 0, on ? 16 : 0, 16, 16, 0, 0, d.w, d.h) }   // two states, one image
    ]
```

The image ships with the program like any other file it names.

**A part that stretches.** A bitmap of a button or a field has to fit any width. Cut it into nine
parts with `slice` and it stretches without distorting: the corners keep their size, the edges
stretch along their length, and the middle fills. The value is the four cuts in the image's own
pixels, measured in from its edges (one number for all four, or `[top, right, bottom, left]`, as
`padding` takes them). On an `Image` view it is an attribute; in a drawing, `d.drawSlices`:

```declare-fragment
class BrassFace extends ButtonFace [
    art: Image [ source = "parts/brass-button.png", visible = false ],
    draw(d: DrawContext) { d.drawSlices(classroot.art, [10, 18, 10, 18], 0, 0, d.w, d.h) }
    ]
```

**A theme as a folder.** A theme with pieces and images can be a folder named after its class, which
an app includes. Its includes are relative to its own file, and it names its own fonts and pictures
with [`ResourcePath(path, true)`](declare-docs:type:ResourcePath), relative to the file the call is
written in, so the folder keeps them. The library's own themes are made this way: `themes/redmond2001`
holds `redmond2001.declare` (the settings), `pieces.declare` (what the theme draws) and `fonts`.

## Finding where a value comes from

A token's value can depend on the preset, on several modes and on other tokens. To see how a value was
produced, ask the running program. From the command line, `declare-look` with `--why` prints the chain:

```text
$ npx declare-look app.declare --why app.theme.colorAccent
app.theme.colorAccent = #007AFF
  set by the State app.theme.cupertinoDark (library/themes/cupertino/cupertino.declare:285): accentDark
  beneath it, the State app.theme.dark (library/themes/theme.declare:576): accentDark
  without the States: accent (library/themes/cupertino/cupertino.declare:161)
    app.theme.accentDark = #007AFF
      apple(1, accent) (library/themes/cupertino/cupertino.declare:160)
```

Each line says what sets the value and where, and the indented lines do the same for the values it
reads. A view's attribute works the same way. For a button named `save`, `--why app.save.fill` follows
its fill to the theme tokens it reads. In the browser, `__declare.explain(path, attribute)` returns the same
information, and the Inspector shows it when you click a value.

To see every token at once, `npx declare-help Theme` lists them with their descriptions. The sampler
app's Theme page shows every token of each preset in every mode, side by side.


---

**What you can now do:** paint views and apply filters, provide values to a region and read them with
`@`, use the theme every app has, choose a preset, size for a pointer or a finger, turn on dark mode, set a
brand color, let the reader change the text size, change the theme for part of an app, make a theme
class that sets the roles and has modes and settings of its own, restyle the library's controls, build
a control that every theme can style, replace a control's drawn parts with drawings or images, and find
where any value comes from.

[Next: **Text and fonts** →](declare-docs:guide:text)
