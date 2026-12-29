<!-- nav: Data -->
<!-- part: Building -->

# Data

In most stacks, data arrives as *events*: a fetch resolves, a callback fires, you copy
values into state and schedule an update. Declare treats data as a **place**. You point
part of the tree at a place in a dataset, and that part of the tree derives from it —
and keeps deriving from it when the data changes. Nothing is copied, so nothing goes
stale.

> **Point the tree at the data. Repeated structure comes from data, not from a loop.
> Edits are writes to the data.**

This chapter covers where data lives, how views read and repeat over it, how handlers
write it, how a class stands on a record, how a dataset carries its own logic, how data
arrives from a server or a stream, how it is kept on the device, and how text fields edit it. [Typed data](declare-docs:guide:schemas) adds the
schemas that make the compiler check all of it.

## Datasets, cursors and paths

A [`Dataset`](declare-docs:Dataset) holds data, as JSON, in the tree. A view's [`datapath`](declare-docs:Node.datapath) attribute points it
at a place in that data — its **cursor** — and every descendant reads fields
relative to it with a `:path`. A path ending in `[]` **replicates** its view: one
instance per record.

```declare
App [ width = 300, height = 150, fill = midnightblue, textColor = gainsboro,
    people: Dataset {
        { "rows": [ { "id": 1, "name": "Ada", "score": 92 },
                    { "id": 2, "name": "Grace", "score": 87 },
                    { "id": 3, "name": "Alan", "score": 74 } ] }
        },
    list: View [ x = 20, y = 20, datapath = { app.people.value },
        layout: SimpleLayout [ axis = y, spacing = 8 ],
        View [ datapath = :rows[],
            layout: SimpleLayout [ axis = x, spacing = 12 ],
            Text [ width = 120, text = :name ],
            Text [ text = :score ]
            ]
        ]
    ]
```

The inner view is written once, against an abstract record, and instantiated per row.
Add a record to the data and a row appears; delete one and its row leaves. There is no
`.map()`, no loop to maintain, no list view — replication is simply what a path
that matches many does. Replicated rows are anonymous; you reach them through their
data, not by name.

Rows are matched to records by the record's **`id`** field, with nothing declared. Sort
the data and the rows *move* rather than being rebuilt, and any state a row holds
travels with its record. When identity lives under another name, `identityKey = :field` on the
replicated view says which.

When code needs the row that shows one record, to focus it or bring it into view, it looks
among the replicating parent's children for the row whose own member says so: a row class
that declares `id: string = { :id ?? "" }`, found by that member and cast to its class. In a
virtualized list only the rows near the screen are built, so the one asked for may not exist
yet.

A view that isn't replicated points at a *place*, not a record. `datapath = :rows[0]`,
or `datapath = { app.newest }`, shows whatever is there now: insert a record at the
front and the view shows the new one. A replicated row presents its record, and moves
with it.

**A datapath points into declared data, never at a value computed in `{ }`.** A filtered
array, an object put together from several records, a reply a service sent back with an
error: none of them is in a dataset, and a `datapath` on one is refused when it runs.
Records a program computes are a derived dataset, a
[`Dataset`](declare-docs:Dataset.contents) whose `contents` is the computation, and views
point into that and write through it. A computed value that isn't records to show
in rows is read where it is used, `text = { classroot.summary.total }`, with no
datapath at all.

> **From React:** this retires `rows.map((r) => <Row key={r.id}/>)`. Identity is the
> data's, not a render hint you remember to pass, and never an array index.

A `:path` reaches through structure the way you would expect: `:owner.name` reads a
nested field, `:images[0]` an element, `:images[-1]` the last one. Paths also support
slices and wildcards (`:rows[1:4]`, `:rows[*].label`) and quoted names for keys with
dashes; the reference page for `:path` lists them. A `:path` works inside a `{ }` too —
`text = { :done ? "✓ " + :title : :title }` — and a non-visual child such as a
[`Spring`](declare-docs:Spring) or a [`DataSource`](declare-docs:DataSource) reads the cursor of the view it belongs to.

## Writing a record

A handler or method writes a field of the record its view is attached to with the same
spelling it reads it by:

```declare
App [ width = 320, height = 170, fill = white, textColor = #172530,
    todo: Dataset { { "items": [ { "id": 1, "title": "Water the plants", "done": false, "stars": 0 },
                                 { "id": 2, "title": "Call the bank", "done": true, "stars": 2 } ] } },
    left: number = { app.todo.value.items.filter((t) => !t.done).length },
    col: View [ x = 20, y = 20, width = 280, datapath = { app.todo.value },
        layout: SimpleLayout [ axis = y, spacing = 8 ],
        Text [ fontWeight = semibold, text = { app.left + " left to do" } ],
        View [ datapath = :items[], width = 100%, height = 30,
            layout: SimpleLayout [ axis = x, spacing = 10, align = center ],
            Checkbox [ checked = :done, accessibilityLabel = :title, commit(v: boolean) { :done = v } ],
            Text [ width = 150, text = :title ],
            Button [ label = { "★ " + :stars }, height = 26, onClick() { :stars += 1 } ]
            ]
        ]
    ]
```

`:done = v` writes the `done` field of *this row's* record — the row does not need to
know where in the list it sits. `:stars += 1` reads and writes the same field. The
write lands in the dataset, so everything reading that data follows in the same step:
the count at the top, the checkbox, any other screen showing the same record. The value
pattern of [Controls](declare-docs:guide:controls@the-value-pattern) applies unchanged: the checkbox shows
`:done` and hands the person's change to `commit`, which writes it — or, said once,
`checked <-> :done`.

A write names one place — a field, a nested field, or a non-negative index. Changes to
the *shape* of a collection go through the dataset's verbs:

- `d.set(path, value)` writes one place; `d.set([], value)` replaces all of it;
- `d.insert(path, index, value)` and `d.removeAt(path, index)` add and remove elements,
  and `d.set("/rows/-", value)` appends;
- `d.move(path, from, to)` reorders, and the rows move with their records.

The path names the array and the index a place in it: `app.tasks.removeAt("/items", 2)`.
The index is the source array's. A row shown through a filtered or sorted dataset has a
`rowIndex` in *that* list, so to remove the record a row shows, find it in the source —
`app.tasks.value.items.indexOf(:@)`, `:@` being the row's own record — rather than passing
the row's own index.

A path is a list of segments (`["rows", 0, "name"]`) or a pointer string
(`"/rows/0/name"`). A dataset's `value` is read-only — data changes through these verbs,
never by assigning `value`.

### The record itself, and a field chosen at run time

A `:path` names a field of the record under the cursor. **`:@` names the record itself**
— JSONPath's "current node". The common case is a list of plain values, where the
record *is* the value and there is no field to name:

```declare
App [ width = 300, height = 60, fill = white, textColor = #172530,
    d: Dataset { { "tags": ["design", "draft", "urgent"] } },
    row: View [ x = 20, y = 20, datapath = { app.d.value },
        layout: SimpleLayout [ axis = x, spacing = 8 ],
        Text [ datapath = :tags[], text = :@ ]
        ]
    ]
```

When the records are objects, `:@` is the object — rarely needed for reading, since
`:title` reads a field, but it is how a row hands its whole record to a method:
`onClick() { app.open(:@) }`. Under a schema the record is typed, so a row can hold it as
one — `rec: Task = { :@ }` — and pass it on, instead of looking it up again by id.

**`[( … )]` is a key computed by an expression.** Inside `[ ]` a path takes JSONPath's
selectors — `[0]`, `['name']`, `[1:3]`; inside `[( )]` it takes an expression, and the
field (or index) is whatever the expression gives. It is for the field you do not know when
you write the code — a grid cell whose column names the field it shows:

```declare-fragment
Text [ text = { "" + :@[(classroot.field)] } ],                // the field this column shows
TextInput [ value <-> { :@[(classroot.field)] } ]              // and edits it, both ways
```

It works anywhere in a path — `:rows[(app.pick)].title` is the title of the record
`pick` indexes — and follows the expression as well as the data: change `pick` and the
read follows. Like any `:path`, both forms are read in a `{ }` and written in a handler:
`:@[(f)] = v` writes one field, and `:@ = r` replaces the record.

## A Node class on a record

A class with no view ([Program structure](declare-docs:guide:structure@when-a-class-earns-its-place)) can stand on a
record of its own. Give it a `datapath`, and its declarations derive from the record
and its methods write back to it — with no view involved:

```declare
class TaskModel extends Node [
    title: string = { "" + :title },
    overdue: boolean = { :due < app.today },
    finish() { :done = true }
    ]

App [ width = 340, height = 150, fill = white, textColor = #172530,
    today: number = 5,
    pick: number = 0,
    d: Dataset { { "tasks": [ { "id": 1, "title": "File the report", "due": 3, "done": false },
                              { "id": 2, "title": "Plan the offsite", "due": 9, "done": false } ] } },
    sel: TaskModel [ datapath = { app.d.value.tasks[app.pick] } ],
    col: View [ x = 20, y = 20,
        layout: SimpleLayout [ axis = y, spacing = 10 ],
        Text [ fontWeight = semibold,
            text = { app.sel.title + (app.sel.overdue ? " — overdue" : "") } ],
        row: View [ layout: SimpleLayout [ axis = x, spacing = 8 ],
            Button [ label = "Next task", onClick() { app.pick = (app.pick + 1) % 2 } ],
            Button [ label = "Finish", primary = true, onClick() { app.sel.finish() } ]
            ],
        Text [ textColor = slategray,
            text = { app.d.value.tasks.filter((t) => t.done).length + " finished" } ]
        ]
    ]
```

`sel` is a `TaskModel` pointed at whichever task `pick` names. `title` and `overdue` are
constraints on the record; `finish()` writes `:done`. Change `pick` and the whole model
moves to the other record. Views read the model; the model reads and writes the data.
A model that owns the rules for a kind of record — what "overdue" means, what finishing
does — keeps those rules in one place instead of scattered across the views that show
it.

(A class like this stands on *one* record. Replicating it over a collection, the way rows
replicate, is not supported; only views replicate.)

### Deriving summaries: methods, and a typed result

Most apps also compute things *from* the whole collection — a category's total, a
running balance, the largest item. They are **methods**, on the App while there are a few
of them; when the logic of one dataset's records grows into a thing in its own right, the
dataset becomes a class that extends `Dataset`, carrying its derivations, its queries and
the few writes that are more than a field
([Program structure](declare-docs:guide:structure@where-things-go)). The compiler reads
through a method, so what a constraint depends on is known and `explain` can show it; through a `script` function it
traces nothing, so a constraint depends only on the arguments it passes. Give a result a
`schema` and it arrives typed, with no casts:

```declare
schema Expense [ id: number, category: string, amount: number ]
schema Totals [ count: number, amount: number ]

class Ledger extends Dataset [ schema = [ rows[]: Expense ],
    food: Dataset [ schema = Totals, contents = { classroot.totalFor("food") } ],
    totalFor(category: string) -> Totals {
        const rows = this.value.rows.filter((e) => e.category == category)
        return ({ count: rows.length, amount: rows.reduce((n, e) => n + e.amount, 0) })
        },
    add(category: string, amount: number) {
        this.set(["rows", "-"], ({ id: this.value.rows.length + 1, category: category, amount: amount }))
        }
    ]

App [ width = 320, height = 110, fill = white, textColor = #172530,
    ledger: Ledger [ ] { { "rows": [ { "id": 1, "category": "food", "amount": 12 }, { "id": 2, "category": "travel", "amount": 45 } ] } },
    col: View [ x = 20, y = 20,
        layout: SimpleLayout [ axis = y, spacing = 10 ],
        Text [ text = { app.ledger.food.value.count + " food expenses, $" + app.ledger.food.value.amount } ],
        Button [ label = "Add a $20 lunch", onClick() { app.ledger.add("food", 20) } ]
        ]
    ]
```

`app.ledger` *is* the expenses: a view binds to it directly (`datapath = { app.ledger.value }`)
and a row writes its own expense as it would in any dataset. `food` is a derived dataset
declared on it: its contents are whatever `totalFor("food")` returns, re-derived when the
expenses change, and its `schema` makes `app.ledger.food.value.count` a `number` to every
body. A dataset class holds members that paint nothing — a derived dataset, a `Time` — and
never views. [Data in a whole app](declare-docs:guide:data@data-in-a-whole-app), below,
binds views to a dataset class and its derived dataset together.

## Where data comes from

A **`Dataset`** holds embedded or computed data. Its literal body is strict JSON —
quoted keys, no trailing commas. A derived dataset computes its data with
`contents = { … }` and recomputes when what it reads changes.

Views bind to every kind the same way, and write them the same way: data fetched from a
server, a working copy or excerpt of it (the page of records on screen), a derived
dataset, or data the app creates for itself. An app that only manages its own data writes
it directly — there is no server to imitate and nothing to buffer.

A **`DataSource`** is a dataset whose data arrives over HTTP, and its lifecycle is
reactive state:

```declare-fragment
weather: DataSource [ url = { `/data/weather/${app.zip}.json` }, autoFetch = true ],

splash: View [ visible = { !app.weather.loaded } ],       // nothing has arrived yet
report: View [ visible = { app.weather.loaded } ],        // stays up while a refresh runs
spinner: View [ visible = { app.weather.loading } ],      // a request is in flight
notice: Text [ visible = { app.weather.failed },
    text = { app.weather.failure == "offline" ? "You’re offline." : "The forecast didn’t load." } ]
```

What a person reads is the program’s own words, chosen by [`failure`](declare-docs:DataSource.failure): why the request failed, as one of a closed set. [`error`](declare-docs:DataSource.error) is the platform’s account for a developer, and in a production build it is a code with its values (`declare-help` turns it back into the sentence), never words to show.

`loaded` is about the *value*: true from the first arrival until [`clear()`](declare-docs:DataSource.method.clear) empties the
source, and still true while a refresh runs. [`loading`](declare-docs:DataSource.loading) and `failed` are about the
*request*. The two are independent — `loaded && loading` is a refresh, the old data
showing and the new on its way. When a request fails, `value` keeps the last good
data, `error` says why, and [`statusCode`](declare-docs:DataSource.statusCode) and [`errorBody`](declare-docs:DataSource.errorBody) carry what the server said.

**Loading is explicit.** A `DataSource` does not fetch because it was declared. Call
[`fetch()`](declare-docs:DataSource.method.fetch) — in `onInit`, or on a user action — or set `autoFetch = true` when the address
*is* the reactive thing, so a change of `url` means "load it". [`method`](declare-docs:DataSource.method), [`body`](declare-docs:DataSource.body) and
[`headers`](declare-docs:DataSource.headers) are ordinary attributes, so an authenticated request is declarative: a header
whose value is empty is not sent, which makes `Authorization: app.token != "" ? "Bearer
" + app.token : ""` the whole "only when signed in" story. `format = "text"` delivers the
bytes as one string — how a Markdown file becomes an app's material directly.

**Screens derive from data state.** There is no `isLoading` flag to set and no navigation
code that shows the report when the fetch returns. The zip changes, the URL re-derives,
the source fetches, and the screens follow. The fetch-then-set-state choreography is
deleted, not abstracted.

**Logic about one feed belongs on it.** A dataset with rules of its own becomes a class
that extends `Dataset`, as `Ledger` did above; one whose data arrives from a server becomes
a class that extends `DataSource`, carrying its address, its queries over what arrived, and
whatever its arrival must do. The App holds an instance, which views read and bind to
exactly as to any dataset — its records, its queries, and its derived datasets
([Program structure](declare-docs:guide:structure@where-things-go) sketches one).

## Talking to a server

Sending is a `DataSource` too. A write is a source whose `method` is not GET: it has a
`url`, a `body` and `headers` like any other, a handler calls its `fetch()`, and the
screen derives from its `loading` and `failed` exactly as it does for a read. Here a list
is read from one source and new items are posted through a second:

```declare-fragment
draft: string = "",
tasks: DataSource [ url = "/api/tasks" ],
create: DataSource [ url = "/api/tasks", method = "POST",
    body = { { title: app.draft, done: false } },
    onLoad() { app.draft = ""; app.tasks.fetch() }
    ],
TextInput [ width = 220, value <-> app.draft ],
Button [ label = { app.create.loading ? "Saving…" : "Add" },
    disabled = { app.create.loading || app.draft == "" },
    onClick() { app.create.fetch() }
    ],
Text [ visible = { app.create.failed }, text = { "Not saved: " + (app.create.failure == "offline" ? "you’re offline." : "try again.") } ]
```

Four facts make this work without choreography:

- **`fetch()` sends what the source says now.** A handler that changes what the request is
  built from and then calls `fetch()` sends the new request, never the old one: a request's
  address and body are your program's values, current when they're read. That is how an
  update or a delete addresses one record (below).
- **`onLoad()` is what follows the reply.** It runs once the response has landed in the
  source's `value`. Refetch the list there, as above, or merge the reply into your own
  data. A `body` that is an object is sent as JSON.
- **`fetch()` never throws.** A refusal lands in `failed` and `error` and runs `onError()`, with the status in
  `statusCode` and whatever the server said in `errorBody` — its JSON parsed, if it sent
  JSON, so a validation message can be shown next to the field it names. Declare the
  refusal's shape with [`errorSchema`](declare-docs:DataSource.errorSchema), as `schema`
  declares the value's, and `errorBody` is typed as it, read with no cast. The reply's
  headers are in [`responseHeaders`](declare-docs:DataSource.responseHeaders), refusals' included — a paging link, a rate limit's
  `retry-after`. `fetch()` does return a promise, but the flags and `onLoad` are the
  idiom; a later `fetch()` on the same source supersedes an earlier one, and `clear()`
  stops one in flight. Superseding stops a read, whose reply no longer matters. A write that
  was already sent is not stopped: the server may still carry it out, but its reply never
  arrives. So writes that must go one after another, each edit saved as it is made, send the
  next from `onLoad`, or wait while `loading`; no queue of your own is needed.
- **A failure says why, and whether a write went through.** [`failure`](declare-docs:DataSource.failure) is one of a closed
  set: `rejected` (the server said no), `networkError`, `offline`, `timedOut`, `serverError`,
  `unreadable` (the server said yes, but its reply couldn't be read), `unsent`. After
  `rejected` nothing was done; after `unreadable` it was; after the rest a write's outcome is
  unknown, so a program checks before sending it again. A request that goes silent for
  [`timeout`](declare-docs:DataSource.timeout) seconds (60) is given up.
- **A source's value is the server's.** Each successful `fetch()` replaces it. When the
  user edits what was loaded and the source fetches again — on a timer, a changing `url`,
  `autoFetch` — copy it into a `Dataset` in `onLoad` and edit that — the working copy — so a
  refresh does not overwrite work in progress. A source that loads once and is kept
  current by the app (a `Socket` writing into it, say) has nothing to overwrite, and its
  own value can be edited directly.

**Writing to one record** takes an attribute that says which record, and a source whose `url`
reads it:

```declare-fragment
target: string = "",                     // the record the next write is aimed at
finish: DataSource [ url = { "/api/tasks/" + app.target }, method = "PATCH",
    body = { { done: true } },
    onLoad() { app.tasks.fetch() }
    ],
remove: DataSource [ url = { "/api/tasks/" + app.target }, method = "DELETE",
    onLoad() { app.tasks.fetch() }
    ],
```

A row aims and sends in one handler — `onClick() { app.target = :id; app.remove.fetch() }`
— and because the request is built from current values, it carries this row's id.

**Bytes.** `format = "bytes"` reads a reply as raw bytes, a `Uint8Array` in `value` — a
level file, a recording's samples, anything the program reads itself. (Pictures, sounds and
video are not this: `Image`, `Audio` and `Video` load their own.)

**Several sources, one screen.** A screen that needs two sources derives from both:
`ready: boolean = { app.people.loaded && app.rooms.loaded }`. There is no join to write
and no order to wait in.

**Refreshing on a schedule** is a [`Time`](declare-docs:Time) with a period in milliseconds,
calling the source ([Time](declare-docs:guide:time@tick-the-resolution)):

```declare-fragment
poll: Time [ tick = 30000, running = { app.tasks.loaded }, onTick() { app.tasks.fetch() } ]
```

A refresh keeps `loaded` true and the old data showing until the new data lands, so
nothing flashes.

**Reacting once to a failure** — logging it, moving focus, sending the next write of a
queue — is `onError()` on the source, `onLoad()`'s mirror: it runs once each time a fetch
fails, after `failed`, `error` and `statusCode` are set, so what follows a reply has a handler
for each outcome. Showing the failure is not that case; a constraint on `failed` does it.

The host's `fetch` is not available in a `{ }` body; the compiler names `DataSource`
instead. A request a `DataSource` genuinely cannot express belongs in a `script` module
([Program structure](declare-docs:guide:structure@what-script-is-for)).

## Streams

Some data arrives while you watch: a job reporting its progress, prices ticking, a log
following itself. [`EventStream`](declare-docs:EventStream) (server-sent events) and [`Socket`](declare-docs:Socket) (a WebSocket, plus
[`send()`](declare-docs:Socket.method.send)) are sources for that; both extend the abstract [`Stream`](declare-docs:Stream):

```declare-fragment
output: string = "",
progress: EventStream [ url = { `/api/jobs/${app.jobId}/events` },
    active = { app.jobId != "" },
    onMessage(e: StreamMessage) { app.output = app.output + e.data }
    ],
out: Text [ width = 100%, text = { app.output } ]
```

There is no `connect()` and no cleanup. A stream is connected exactly while `active` is
true and `url` is not empty; a new URL closes and reopens; a removed node takes its
connection with it. Messages are strings and nothing accumulates unless a handler writes
it somewhere; [`last`](declare-docs:Stream.last) holds the most recent message, so `text = { feed.last }` is a
complete ticker. [`status`](declare-docs:Stream.status) reports the connection (`"connecting"`, `"open"`, `"retrying"`,
`"failed"`, `"closed"`), and `retry = 2` re-dials after a loss the platform will not
repair — two seconds at first, longer after each failure in a row, never after a refusal.
[`connectTimeout`](declare-docs:Stream.connectTimeout) and [`idleTimeout`](declare-docs:Stream.idleTimeout) give up a connection that never opens, or that has
gone silent. A stream that labels its events
(most AI APIs do) must list them: `listenTo = ["delta", "done"]`.

A stream can also be the reply to a request — an AI model's answer, arriving as it is
written. Declare the request as a `DataSource` does, with [`method`](declare-docs:EventStream.method), `body` and
`headers`; the stream sends it once, reads the reply as it comes, and closes when the
reply ends:

```declare-fragment
answer: string = "",
reply: EventStream [ url = "/api/chat", method = "POST", active = { app.asked != "" },
    body = { { prompt: app.asked } }, headers = { { Authorization: "Bearer " + app.token } },
    listenTo = ["delta"],
    onMessage(e: StreamMessage) { if (e.type == "delta") app.answer = app.answer + e.data }
    ]
```

To keep streamed records, parse each message in the handler and write it into a dataset;
everything downstream follows.

## Data kept on the device

Give a dataset a [`storage`](declare-docs:Dataset.storage), and what it holds is still there the next time the program opens:

```declare
schema Entry [ id: string, note: string, amount: number ]

App [ width = 360, height = 220, padding = 20,
    book: Dataset [ schema = [ entries[]: Entry ], storage: LocalStorage [ storageKey = "budget" ] ] {
        { "entries": [ { "id": "first", "note": "Coffee", "amount": 4 } ] }
        },
    layout: SimpleLayout [ axis = y, spacing = 10 ],
    Button [ label = "Start over", onClick() { app.book.storage.reset() } ],
    View [ datapath = { app.book.value }, layout: SimpleLayout [ axis = y, spacing = 8 ],
        TextInput [ datapath = :entries[], width = 240, accessibilityLabel = "Note", value <-> :note ]
        ]
    ]
```

The literal data is what the program starts with the first time. After that the dataset starts with
what it last held, in the first frame, so there is no loading state to show. Views bind to it and
write it as they do any dataset. A change is saved shortly after it is made, and there is nothing to
call. [`reset()`](declare-docs:DeviceStorage.method.reset) deletes what is kept and puts the starting data back.

**Where it is kept.** On this device: nothing is sent anywhere. It is not encrypted, so don't keep
passwords or tokens in it.

- *In a browser*, that browser keeps it for your site. A site has about 5 MB in all, which the
  programs published under one address share. The person can clear it, and Safari deletes it after
  seven days of Safari use in which they don't interact with the site.
- *In a Mac app*, it is kept with the app's own data, and neither limit applies.

**The key.** [`storageKey`](declare-docs:DeviceStorage.storageKey) is the name the data is kept under. It belongs to the program's
folder, so programs in different folders can use the same name, and a program shown in an
`AppIsland` has the data it has when it runs alone. A different key is different data: when the key
changes, the dataset takes what is kept under the new one, or its starting data. With an empty key
it holds its starting data, and nothing is kept. So data that belongs to whoever is signed in needs
one line:

```declare-fragment
storage: LocalStorage [ storageKey = { app.user ? "budget/" + app.user : "" } ]
```

A change is kept under the key that was in force when it was made. To sign someone out, change the
key and nothing else: emptying the dataset first would empty what they had saved.

**Records with an `id`.** When every record in a top-level list has an `id` of its own, each is saved
separately, and editing one writes only that one, however long the list is. When an `id` is missing or
repeated, the list is saved as one thing, and the console says which record is the cause. Make an
`id` that no other window will make too: a number counted up from the last is the same in both.

**Several windows.** Every window and tab with the program open shares the data, and a change in one
appears in the others. When two change the same record, the later change stands. A value each window
has for itself, such as the page it shows, belongs on the App, not in a stored dataset.

**When it doesn't work.** A storage tells of a failure as a `DataSource` does: [`failed`](declare-docs:DeviceStorage.failed), with
[`failure`](declare-docs:DeviceStorage.failure) saying why (`full`, `blocked`, `unreadable`), and `onError()`. The program goes on,
and the next change tries again.

```declare-fragment
Text [ visible = { app.book.storage.failed }, text = "Changes aren’t being kept on this device." ]
```

**When the program changes.** What is kept may be older than the program. A top-level field missing
from it takes its starting value. If it no longer matches the `schema`, it is set aside, the dataset
has its starting data, `failure` is `unreadable`, and saving goes on. So a field added to records
that people already have is an optional one: `category?: string`.

**A server's last answer.** A `DataSource` is a dataset, and takes a `storage` too:

```declare-fragment
weather: DataSource [ url = { `/data/${app.zip}.json` }, autoFetch = true,
    storage: LocalStorage [ storageKey = "weather" ] ]
```

The next time the program opens, the last answer shows at once, `loaded`, and a new one replaces it
when it arrives. If the request fails the old answer stays. An answer is kept with its `url` and
shown only for that one. Nothing is sent to the server: a change made here lasts until the next
answer. `onLoad()` runs when an answer arrives, not for the one that was kept, and `clear()`
deletes what is kept.

**A few settings** are a small dataset of their own:

```declare
App [ width = 300, height = 160, padding = 20,
    settings: Dataset [ storage: LocalStorage [ storageKey = "settings" ] ] {
        { "appearance": "light", "sound": true }
        },
    theme: SanFrancisco [ appearance = { app.settings.value.appearance } ],
    layout: SimpleLayout [ axis = y, spacing = 12 ],
    View [ datapath = { app.settings.value },
        layout: SimpleLayout [ axis = y, spacing = 12 ],
        Checkbox [ label = "Sound", checked <-> :sound ],
        Button [ label = "Dark", onClick() { app.settings.set("/appearance", "dark") } ]
        ]
    ]
```

Write to the dataset, not to an attribute worked out from it. With
`sound: boolean = { app.settings.value.sound }` on the App, assigning to `app.sound` changes that
attribute alone, and nothing is saved.

## Files

The person's own files come in two ways. `FilePicker.pick` opens the file dialog — call it
from a press, as a browser allows a dialog only then — and resolves to the files chosen:
`FilePicker.pick({ accept: ["image/*"], multiple: true })`, or `{ folder: true }` for a whole
folder. And a view that declares [`onFilesDrop`](declare-docs:View.event.filesDrop) takes files dragged onto it — the view under
the drag, as with a press — with `onFilesOver` and `onFilesOut` to light it while they are
over it.

Either way a file is a [record](declare-docs:type:File) — `name`, `size`, `type`, `modified`, its `path` within a
chosen or dropped folder (a folder arrives as every file in it), and a `url`. The url is how
it is used, through what this chapter already has: an `Image` shows it, a `DataSource` reads
it, and a `DataSource` body that holds it uploads it, sent as a form:

```declare-fragment
chosen: File[] = [],
well: View [ width = 300, height = 160, onFilesDrop(e: FilesDropEvent) { app.chosen = e.files } ],
upload: DataSource [ url = "/api/photos", method = "POST",
    body = { { album: app.album, photo: app.chosen[0] } } ],
Button [ label = "Upload", disabled = { app.chosen.length == 0 }, onClick() { app.upload.fetch() } ]
```

Nothing is sent until the program sends it, so it can show what arrived, let the person
choose, read a file first (`url = { f.url }, format = "text"`), and upload a subset in its
own order — one request per file, chained in `onLoad`, or a list of files in one field.

`FilePicker.save(contents, { name: "rows.csv" })` goes the other way: it hands the person a file
the program made, its text or a `Blob`'s bytes. A browser downloads it; the Mac shows its save
panel, opening in Downloads. It resolves to whether the file was saved.

## Editing text, and forms

A field edits a record directly, both ways, with `<->` —
[`TextInput [ value <-> :name ]`](declare-docs:TextInput), as `Checkbox [ checked <-> :done ]`
does for a flag. Type and the record follows; change the record and the field follows.

**What is on screen is the person's; what is committed is yours.** While the person types,
the field shows their text, whatever the record does, and the record gets each change as
`commit` makes it. That is what lets a field hold text the data can't: a quantity kept as a
number is shown converted and parsed back, and text that isn't a number yet — `""`, `"-"`
— stays on screen without reaching the record:

```declare-fragment
TextInput [ accessibilityLabel = "Quantity", value = { String(:qty) },
    admit(t: string) -> string | null { return /^[0-9]*$/.test(t) ? t : null },
    commit(t: string) { if (t != "") :qty = Number(t) } ]
```

`admit` keeps anything but digits from appearing; `commit` writes only a number. When the
person leaves, the field shows the record again.

**When the record hears it** is [`commitOn`](declare-docs:ValueControl.commitOn): `"each"` (every
change, the default) or `"end"` — once, when the person leaves the field or presses Return,
and not at all if they press Escape.

When *nothing* should be written until the person says so — a whole record edited and then
saved or cancelled — point the form at a **working copy** — a plain
`draft: Dataset { { } }`, filled when editing starts with
`app.draft.set([], structuredClone(app.record.value))` — let every control write to it, and
copy it across when it is saved. The copy is what makes it a draft: a derived dataset would
hold the record itself, and its writes would land at once. Values can just as well live on
the App or on a model class of their own, as computed defaults that follow
something else until the person types (as in [A form in a sheet](declare-docs:guide:data@a-form-in-a-sheet), below).

### A form

What a field may hold is said **on the field**: `required` (`true`, or the message to say),
and `validate(v)`, a method that returns `""` when the value is fine and otherwise the
sentence that says what is wrong. A [`Form`](declare-docs:Form) gathers the fields inside it — there is
nothing to register — and sends them. The normal case sends to a service: the form's
`source` is the `DataSource` that writes, its `body` built from wherever the values live.

```declare-fragment
email: string = "",
password: string = "",
session: DataSource [ url = "/api/session", method = "POST",
    body = { { email: app.email, password: app.password } },
    onLoad() { app.signedIn() } ],

signIn: Form [ source = { app.session },
    layout: SimpleLayout [ axis = y, spacing = 14 ],
    Field [ label = "Email", stacked = true,
        TextInput [ width = 280, name = "email", purpose = email, required = "Enter your email address.",
            value <-> app.email,
            validate(v: string) -> string { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? "" : "Enter an email address like name@example.com." } ] ],
    Field [ label = "Password", stacked = true,
        TextInput [ width = 280, name = "password", purpose = password, required = "Enter your password.",
            value <-> app.password ] ],
    Text [ visible = { parent.error != "" }, text = { parent.error } ],
    Button [ label = { parent.pending ? "Signing in…" : "Sign in" }, primary = true,
        onClick() { parent.submit() } ]
    ]
```

There is no flag to keep and no handler for failure:

- **A field says what is wrong once it has been left**, and from then on at every edit, so the
  message goes the moment the value is right. Nothing is marked wrong while it is first typed,
  and judging never stops a change — refusing one is `admit`'s.
- **[`submit()`](declare-docs:Form.method.submit) judges every field at once** — the ones the person
  never reached and the ones autofill filled included — so every problem shows together,
  each under its own field, and the focus goes to the first. Nothing is sent while anything
  is wrong, and nothing twice while `pending`.
- **The service's refusal lands on the field it names.** A reply such as
  `{ "field": "email", "message": "That address already has an account." }` puts the
  sentence under the email field until the email changes; one that names no field
  (`{ "message": "This account is locked." }`) becomes the form's `error`. Lists of errors
  and the common standard shapes are read the same way, matched to each field's `name`; the
  [`Form`](declare-docs:Form) reference lists them.
- **A rule may read other values.** A confirmation field whose rule is
  `validate(v: string) -> string { return v == app.password ? "" : "The passwords don't match." }`
  judges again when the password changes. A rule that belongs to no one field is the form's
  own `validate()`.

[`Field`](declare-docs:Field) puts the label beside or above its control and the control's `error` under it.
Any control that holds a value is a field: a `Checkbox`, `Switch`, `RadioGroup`, `Segmented`,
`Combobox`, `DatePicker`, `Slider` or `Stepper` takes `name`, `required` and `validate` the same way, and a
control of your own does by extending [`ValueControl`](declare-docs:ValueControl).

### A form with no service

A form that saves locally says what sending is: [`send()`](declare-docs:Form.method.send) runs when
`submit()` finds nothing wrong. A check only the program can make — a name already taken —
is said on the field with `refuse`, and holds until the value changes:

```declare
App [ width = 380, height = 220, fill = white, textColor = black,
    names: Dataset { { "rows": [ { "name": "Ada" } ] } },
    draft: string = "",
    add: Form [ x = 20, y = 20, width = 340,
        layout: SimpleLayout [ axis = y, spacing = 12 ],
        Field [ label = "Name", stacked = true,
            entry: TextInput [ width = 240, name = "name", required = "Enter a name.",
                value <-> app.draft ] ],
        Button [ label = "Add", primary = true, onClick() { parent.submit() } ],
        send() {
            const taken = (app.names.value?.rows ?? []).some((r) => r.name == app.draft.trim())
            if (taken) { refuse([({ name: "name", message: "That name is taken." })]); return }
            app.names.set("/rows/-", ({ name: app.draft.trim() }))
            app.draft = ""
            }
        ],
    Text [ x = 20, y = 160, text = { (app.names.value?.rows ?? []).map((r) => r.name).join(", ") } ]
    ]
```

Try "Ada": the refusal appears under the field, exactly where a service's would. Slow work
in `send()` sets `pending` itself while it runs.

### Errors shown your own way

The form and its fields hold facts, not a look; `Field` is one way to show them. Each field
has `problem` — what is wrong **now**, whatever has been judged — beside `error`, the default
rule (`problem` once judged). The form has `problems` (every field's, in reading order),
`error`, `submitted` and `valid`. One message in a place of your choosing is
`text = { app.signIn.problems[0]?.message ?? app.signIn.error }`; a summary at the top
replicates over `problems` and overrides [`showProblems()`](declare-docs:Form.method.showProblems)
to take the focus there.

### A form in a sheet

A form that opens for each new thing (a sheet that creates a page, a dialog that adds an
entry) is its own view class, in a sheet that **exists only while it is open**: `exists = { app.adding }`
builds the sheet with its form, and discards both once the sheet has left the screen
([Open as state](declare-docs:guide:overlays@open-as-state)). Its fields are its own
attributes, so every opening starts from its defaults, with nothing to reset. A sheet is a
boundary for forms: the `Form` goes inside it. While the form sends through its source, the
sheet's own ways of closing — Escape, a press outside, a swipe — wait for the answer, which
would otherwise land nowhere; the program's own `close()` doesn't wait.

A value the form suggests until the person sets it is a **computed default**: the
address below follows the title, character by character, until the person writes an
address of their own; their write replaces the formula, and from then on it is theirs.
No flag says whether it was edited. The field binds it like any value, `value <-> classroot.slug`.

```declare
// the page being written: built when the sheet opens and gone when it closes,
// so every opening starts empty, with the address suggested again
class NewPage extends Form [ width = 300,
    title: string = "",
    // the address follows the title until the person writes one
    slug: string = { classroot.title.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") },
    layout: SimpleLayout [ axis = y, spacing = 10 ],
    TextInput [ width = 300, placeholder = "Title", name = "title", required = "Give the page a title.",
        accessibilityLabel = "Title", value <-> classroot.title ],
    TextInput [ width = 300, placeholder = "Address", name = "slug",
        accessibilityLabel = "Address", value <-> classroot.slug ],
    Button [ label = "Create", primary = true, onClick() { classroot.submit() } ],
    send() { app.create(this) }
    ]

App [ width = 400, height = 300, fill = white, textColor = black,
    pages: Dataset { { "rows": [ { "title": "About", "slug": "about" } ] } },
    adding: boolean = false,
    create(p: NewPage) {
        if ((app.pages.value?.rows ?? []).some((r) => r.slug == p.slug)) { p.refuse([({ name: "slug", message: "A page already has that address." })]); return }
        app.pages.set("/rows/-", ({ title: p.title, slug: p.slug }))
        app.adding = false
        },
    col: View [ x = 20, y = 20, layout: SimpleLayout [ axis = y, spacing = 10 ],
        Button [ label = "New page", onClick() { app.adding = true } ],
        Text [ text = { (app.pages.value?.rows ?? []).map((r) => "/" + r.slug).join("  ") } ] ],
    sheet: Sheet [ accessibilityLabel = "New page", exists = { app.adding }, visible = true,
        commit(open: boolean) { app.adding = open },
        NewPage [ ]
        ]
    ]
```

The refusal lands where the person is looking — under the address — and the sheet stays
open; a form that saves to a service does the same with its `source`.

## Words in more than one language

The words an app shows are data too. Keep them in a Dataset, one record of strings per language,
and look each one up by key through the App's `language`:

```declare
App [ width = 340, height = 110,
    language = "en",
    strings: Dataset { {
        "en": { "greeting": "Good morning", "switch": "Français" },
        "fr": { "greeting": "Bonjour", "switch": "English" }
    } },
    say(key: string) -> string { return app.strings.value[app.language]?.[key] ?? key },
    hello: Text [ x = 20, y = 20, text = { app.say("greeting") } ],
    Button [ x = 20, y = 56, label = { app.say("switch") },
        onClick() { app.language = app.language == "en" ? "fr" : "en" } ]
]
```

Switching `language` changes every word in one update, because each `text` reads the Dataset
through `say`. The App's `language` is the one to use: it also sets the direction text runs, so in a
right-to-left language each line starts from the right and `textAlign`'s `start` and `end` follow
it. Layouts are not mirrored on their own: a row that reads asks for it with
`reversed = { @direction == "rightToLeft" }` on its `SimpleLayout` or `WrappingLayout`, and a row
of geometry, such as a chart's time axis, says nothing and stays as it is.

A key with no entry in the current language shows the key itself, which makes a missing
translation easy to spot. With more than a few words, load the strings from a file the app
ships with ([Files](declare-docs:guide:data@files)) rather than writing them inline. Keep the
words apart from the theme: a theme changes how the app looks, and a language what it says, and
an app may want any look in any language.

## Data in a whole app

Here is the pattern that carries real applications, and the one the calendar runs at
scale: **keep the raw data flat and typed, derive the view model from it, and make every
edit a write to the raw data.** A task board — click a card to move it along, add cards
at the bottom:

```declare
schema Task [ id: number, col: 0 | 1 | 2, t: string ]

class Board extends Dataset [ schema = [ cards[]: Task ],
    lanes: Dataset [ contents = { classroot.byColumn() } ],
    byColumn() {
        const cards = this.value?.cards ?? []
        return { lanes: ["To do", "Doing", "Done"].map((n, i) => ({ name: n, cards: cards.filter((c) => c.col == i) })) }
        },
    add(t: string) {
        const cards = this.value?.cards ?? []
        this.set("/cards/-", ({ id: cards.reduce((m, c) => Math.max(m, c.id), 0) + 1, col: 0, t: t }))
        }
    ]


class BCard extends Control [ width = 100%, height = 30, cornerRadius = 10,
    fill = { pressed ? 0x3E5C66 : hovered ? 0x36525B : 0x2F4F4F },
    press() { :col = Math.min(:col + 1, 2) },
    TextLabel [ x = 10, fontSize = 12, wrap = false, textColor = whitesmoke, text = :t ]
    ]


class Lane [ width = 130,
    layout: SimpleLayout [ axis = y, spacing = 8 ],
    name: Text [ fontSize = 12, fontWeight = bold, textColor = lightslategray, text = :name ],
    BCard [ datapath = :cards[] ]
    ]


App [ width = 470, height = 250, fill = black, textColor = whitesmoke,
    board: Board [ ] {
        { "cards": [ { "id": 1, "col": 0, "t": "Outline the guide" },
                     { "id": 2, "col": 0, "t": "Fix the rail" },
                     { "id": 3, "col": 1, "t": "Draft a chapter" },
                     { "id": 4, "col": 2, "t": "Set up the sandbox" } ] }
        },

    lanes: View [ x = 20, y = 20, datapath = { app.board.lanes.value },
        layout: SimpleLayout [ axis = x, spacing = 10 ],
        Lane [ datapath = :lanes[] ]
        ],
    entryRow: View [ x = 20, y = { app.height - 50 },
        layout: SimpleLayout [ axis = x, spacing = 8 ],
        entry: TextInput [ width = 250, height = 40, padding = 10, cornerRadius = 10,
            fill = darkslategray, placeholder = "Add a task" ],
        Button [ label = "Add", primary = true,
            onClick() {
                if (parent.entry.value == "") return
                app.board.add(parent.entry.value)
                parent.entry.value = ""
                }
            ]
        ]
    ]
```

Read it top to bottom. `Board` is the dataset, and its records are the truth: a flat
list, each card knowing only its column number, typed by a schema that holds every write
that follows ([Typed data](declare-docs:guide:schemas)). The dataset carries its own
logic: `lanes`, a **derived dataset** whose `contents = { classroot.byColumn() }`
recomputes when anything `byColumn` reads changes (the compiler reads through the
method), and `add`, the one write that is more than a field. The App holds an instance
and the views. Lanes and cards replicate over `app.board.lanes.value`; a view that
wanted the flat list would bind to `app.board.value` the same way. Both user actions are
one write each, and the dataset never touches a view.

Note where the card's click writes: `:col = …`, on the card itself, although the
card is attached to the *derived* lanes. `byColumn` groups the cards — it does not copy
them — so `lanes` holds the board's own records, and writing one writes the board. The
lanes re-derive from that write and the card moves to its new column. **A derived
dataset that selects records — filter, sort, group — holds its source's records, and a
row writes its record as it would anywhere.** Nothing in between is needed to make that
happen: no attribute that mirrors the data or counts its changes so the lanes notice.
Whatever a `{ }` reads, it follows.

What a derived dataset *makes* is its own, and read-only: the column objects here, a copy
(`{ ...c }`), a summary. A write to one is refused, with an error saying to write the
source, because the next recompute would replace it. Records taken from an attribute
rather than a dataset count as made: the derived dataset holds copies of them, and never
writes the objects the attribute holds. So what a row needs beyond its
record comes one of four ways:

- **Computed in the row**, when it follows from the record alone: a label, a color —
  a constraint on the row.
- **`rowIndex`**, when it is the row's position: stripes, ranks, "3 of 12"
  ([Large collections](declare-docs:guide:collections@row-position-rowindex)).
- **Provided from above**, when it is the list's own geometry or setting — a column
  width every row shares. Declare it on the list (`colW: number = { this.width / 7 }`) and
  read `@colW` in the row ([Paint and themes](declare-docs:guide:paint-and-themes@provided-values)),
  rather than reaching up with a long `app.…` path.
- **A wrapper**, when it depends on the other records, like a lane that avoids
  overlapping events. Wrap the record, don't copy it:

```declare-fragment
lanes() -> array { return app.laneOf(raw.value.events).map((e, n) => ({ ev: e, lane: n })) },
laid: Dataset [ contents = { { blocks: app.lanes() } } ],

Block [ datapath = :blocks[], x = { :lane * 80 },
    t: Text [ datapath = :ev, text = :title ]    // :ev is raw's own record — edits land there
    ]
```

The wrapper is made, so `:lane` is read-only; the record inside it is still the source's.

That division — typed raw truth, a derived model, edits as writes — is the deepest habit
this chapter can leave you with. In the calendar it is what makes navigation three
assignments.

---

**What you can now do:** point views at data and repeat over it, write records from
handlers, stand a model on a record, derive screens from a source's lifecycle, follow a
stream, edit records in place and build forms with validation and drafts, and structure an
app as truth, derivation and writes.

[Next: **Typed data: schemas** →](declare-docs:guide:schemas)
