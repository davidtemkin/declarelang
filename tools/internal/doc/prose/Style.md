The look of a run of text that has no view of its own: words inside rich text, which a
`<span class>` in the content wears, and text a drawing paints or measures. A style is a
class that extends `Style` and sets the fields it changes; a field it leaves out is the
run's own. An instance goes in the tree — on the rich text, or on a view above it, usually
the App — so a style reads the theme where it is and follows its modes:

```declare
class Keyword extends Style [ textColor = @theme.colorAccent, fontWeight = bold ]

App [ width = 380, height = 90, fill = white,
    keyword: Keyword [ ],
    HTMLText [ x = 20, y = 30, fontSize = 15,
        html = "<span class='Keyword'>class</span> Board [ ]" ]
    ]
```

**How a span finds it.** A `<span class='Keyword'>` wears the nearest style in reach of its
rich text named `Keyword` — by the instance's name, or its class's. A rich text's own
`textStyles` come first; a style on the rich text or on a part of the app overrides one placed
higher. A span that finds none renders as plain text.

**In a drawing.** `measureText(words, app.keyword)` and `d.fillText(words, x, y, app.keyword)`
take an instance, as they take an inline record with `Text`'s attribute names. A style holds
exactly what it sets: anything left out is the plain default there, never an inherited value,
so a measurement means the same wherever it is taken.

The fields are `Text`'s, with `Text`'s types: `fontFamily`, `fontSize`, `fontWeight`, `italic`,
`letterSpacing`, `lineHeight`, `textColor`, `textFill`, `textStroke`, `textShadow`,
`textTransform`, `smallCaps`, `numeralStyle`, `numeralWidth`, `slashedZero`, `underline` and
`strike`. Each is unset (null) until the style sets it.

## fontFamily
The face, a family string, a `Font`, or a list to fall back through. Unset, the run's own.

## fontSize
The size. Unset, the run's own.

## fontWeight
The weight. Unset, the run's own.

## italic
Slanted. Unset, the run's own.

## letterSpacing
Extra space between letters. Unset, the run's own.

## lineHeight
The line's height as a multiple of the size. Unset, the run's own.

## textColor
The color of the letters. Unset, the run's own.

## textFill
A gradient or color filling the letters, over `textColor`. Unset, none.

## textStroke
An outline along the letters. Unset, none.

## textShadow
A shadow behind the letters. Unset, none.

## textTransform
Capitals: `uppercase`, `lowercase`, `capitalizeWords` or `none`. Unset, the run's own.

## smallCaps
Small capitals. Unset, the run's own.

## numeralStyle
Digits that sit on the line (`lining`) or rise and fall with the text (`oldstyle`).

## numeralWidth
Digits of one width (`tabular`), so columns of figures line up, or each its own (`proportional`).

## slashedZero
A zero with a slash through it.

## underline
A line under the run.

## strike
A line through the run.
