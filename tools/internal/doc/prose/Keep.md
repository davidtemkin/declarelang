A member of an `AnimatorGroup` that sets an attribute of any type to `value` while the group
runs, and restores the previous value when the run ends. Springs and animators change values
over time; a Keep sets one value and holds it. Typical uses: drawing a flying view above every
clip (`paintsIn`), hiding the view a flight replaces (`opacity`), or disabling controls during
an animation. It takes effect at its turn, like any member, and holds until the run ends.

```declare
App [ width = 360, height = 160, fill = #F6F8FA, textColor = #24303B, fontSize = 13,
    card: View [ x = 20, y = 20, width = 120, height = 72, cornerRadius = 12, fill = #2E6FE0,
        onClick() { nudge.start() },
        nudge: AnimatorGroup [ process = simultaneous,
            Keep [ attribute = fill, value = { 0xFF7F50 } ],
            Animator [ attribute = x, from = 20, to = 200, duration = 900 ] ]
        ],
    Text [ x = 20, y = 112, text = "Press the card: it is coral while it moves." ]
    ]
```

## value
The value the attribute is set to while the group runs. If it is a `{ }` expression, the
attribute follows it as it changes.
