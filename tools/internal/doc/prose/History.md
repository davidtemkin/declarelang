**Where the user has been**: the App's `history` member, `app.history`. The browser's Back
and Forward move through it already; `back()` and `forward()` let the program offer its
own, and `canGoBack` and `canGoForward` say whether they would do anything. Both stay
within this app's own entries: Back from the app's first entry does nothing, rather than
leaving the app. Each entry is an `app.location` — an address and a waypoint — and Back
restores it, with `app.location.reachedBy` saying so.

```declare
App [ width = 400, height = 140, fill = whitesmoke,
    back: Button [ x = 20, y = 20, label = "‹ Back", disabled = { !app.history.canGoBack },
        press() { app.history.back() } ],
    next: Button [ x = 120, y = 20, label = "Next page",
        press() { app.location.address = "p" + (Number(app.location.address.slice(1)) + 1) } ],
    Text [ x = 20, y = 80, text = { "at " + (app.location.address == "" ? "the start" : app.location.address) } ]
    ]
```

## canGoBack
Whether `back()` would move: an entry of this app's own lies behind the one the user is
on. False on a host that gives the program no moves of its own. Read-only.

## canGoForward
Whether `forward()` would move: the user went back, and has not since moved somewhere new.
Read-only.

## back()
Goes back one entry, as the browser's Back does, when `canGoBack`; otherwise nothing.

## forward()
Goes forward one entry, as the browser's Forward does, when `canGoForward`; otherwise
nothing.
