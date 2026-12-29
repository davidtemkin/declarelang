Keeps what a `Dataset` holds on this device, so it is there at the next visit. Written as the
dataset's `storage`, with the name to keep the data under:

```declare
App [ padding = 20,
    book: Dataset [ storage: LocalStorage [ storageKey = "budget" ] ] {
        { "entries": [ { "id": "first", "note": "Coffee" } ] }
        },
    layout: SimpleLayout [ axis = y, spacing = 10 ],
    View [ datapath = { app.book.value }, layout: SimpleLayout [ axis = y, spacing = 8 ],
        TextInput [ datapath = :entries[], width = 240, accessibilityLabel = "Note", value <-> :note ]
        ]
    ]
```

The literal data is what a first visit starts with. After that the dataset has what it last held, in
the first frame, so there is no loading state. There is nothing to call: a change is kept shortly
after it is made. In a list whose records each have an `id` of their own, an edit writes only its
record.

In a browser this is the browser's `localStorage`: about 5 MB for a whole site, not encrypted, cleared
when the person clears it, and deleted by Safari after seven days of use without an interaction with
the site. What must last belongs on a server.
[Data kept on the device](declare-docs:guide:data@data-kept-on-the-device) has the rest: several
windows, a server's last answer, and a program that changes.
