Another Declare program running inside a box: give it a `program` and it mounts that program
as its own child app — its own reactive graph, input router, and stage — sized to this
view's box. There is no coordinate sync: the program fills the box, so your width/height
constraints size it like any view.

The program is written as if it ran alone: every path it writes, its data included,
resolves in its own folder, whichever program hosts it and however deep. It needs nothing
from its host to find its own files.

The boundary is an island's (`Island`): list names in `provides = ["dark", "subject"]`, and
the program reads each with `app.hostProvided("dark", false)`; the program lists names in its
App's `exposes = ["docH"]`, and you read them with `island.exposed("docH", 0)`. Both are
reactive, per settle, with no handshake to write. `post(topic, payload)` and
`onPost(m: IslandMessage)` carry the verbs; the program's side is `onHostMessage` and
`app.postToHost`. `childName` is the program's own `appName`, reflected back up, so a host
can title itself by what it shows.

For a host that runs a program the person browses — a documentation reader in a window — two
more cross on their own, with nothing named on either side. **Where it is**: `address` is
the program's address (its `location.address`), both ways — set it to start the program at a place or send it to
one, and read it to follow where the program has gone; `departedPlace` and `place` carry
where the person had scrolled, for back and forward. **Where it wants to go**: the program's
`openURL(to)` and `openWindow(to)` come to the island as `onNavigate(n: IslandNavigation)`
when the island declares it, so the host decides what a link leading out of it means — a
desktop opens a window. Without it, the page navigates. A host that only shows a program uses
none of this.

**Its overlays.** The program's menus, popovers and dialogs open in the nearest overlay layer
up the chain — the `Window` the island sits in, or any view above it that provides
`overlays`, in this program or a host further up — so they hang past the island's edge and
turn and scale with the program as it is shown. With no such layer above, they stay inside
the box. `containOverlays = true` keeps them inside the box always.

The window frame, activation, and titling belong to the caller — a desktop window adds an
`onPointerDown` that raises itself and reads `childName` for its title; the homepage and the
viewer just size the box. This class is only the embedding.

**The keyboard goes where focus is.** The program inside hears keys while focus is on the
island or on one of its own views, and the host hears none then. Make the island `focusable`
and focus it on a press (`onPointerDown() { Focus.focus(this) }`) to hand the program the
keyboard; focusing an island whose program already holds focus leaves that focus where it is.

## program
What to run: the program's path without its `.declare`, written like any path in a program
— relative to the app's folder (`"player"` is `player.declare` in it, and
`"../calendar/calendar"` reaches the real app — **no copy of the source, ever**), or, in a
source file other apps include, `ResourcePath("demos/tile", true)` for a program beside that file — or the
reserved `"__raw__"` live-edit channel, where the running program is the host app's
`liveSource` and recompiles as it changes. **`""` detaches the island** and nothing mounts,
which is how a closed panel stops paying for its program — and what bounds the recursion when
a program embeds a view of itself.

The program runs in the host's runtime, as its own app. Where its compiled program comes
from is the host's arrangement: on the distro, a prewarmed artifact or a compile; in a
**production build**, an artifact `declarec` made ahead of time — for every island whose
`program` is a literal, and for every name the program declares in its
`ship [ islands = [ "name", … ] ]` when the value is computed. A build carries no compiler
unless the program declares `ship [ compiler = true ]`, so an island naming a program the
build did not produce reports that, with the fix, rather than mounting nothing.

## islandPath()
`island.islandPath(path)` takes a path as this app writes it and returns that file's path as
the program in the island must write it. The two programs have different folders, so a path
that names a file here names another file there. When this app hands the program one of its
own files, it hands over what this returns:

```declare-fragment
viewer: AppIsland [ program = "../viewer/viewer",
    provides = ["subject"],
    subject: string = { this.islandPath("notes.md") }    // "../desk/notes.md", from the viewer's folder
    ]
```

The answer is the path from the program's folder to the file. Where no folder holds both
— the file is on another site, or, in the Mac app, the program is inside the application
and the file is in a person's own folder — it is the file's whole address, which the
program uses as written. It follows `program`: a constraint that calls it re-derives when
the island names another program. An island that names no program answers the file's own
address.

## containOverlays
Keeps the program's overlays — its menus, popovers, dialogs — inside the island's box, where
they would otherwise open in the nearest overlay layer above it (its window's) and hang past
the box. For a host that shows programs as self-contained tiles. `false` by default.

## address
Where the program is: its own `location.address`, carried both ways. Set it before the program
mounts and the program starts there, as a page starts at its URL's fragment; set it
later and the program follows it (its `onFollowLink` applies). The program's own
navigation is reflected back here, so a host can show where it is, keep it, or walk
it back — Back and Forward across an island are the host's to give. Assign it from a
handler or `onInit`: a constraint here would own a value the program also writes.

## departedPlace
Where in the program the person was when it last left an address — how far its
scrolling panes, and the island's own box, were scrolled — as an opaque value. A
host that keeps a history of where the program has been (back and forward on a
window) stores it with the address being left, and hands it back as `place`.
Written by the platform; nothing to set.

## place
Set it, together with `address`, to return the program to a place it left: once
the move has settled and the content can hold it, each pane and the island's box
scroll back to where `departedPlace` said they were. The user's first scroll
cancels a landing still in progress. Read back, it is `""` again once taken.

## childName
**Read-only.** The name the program reports up — its own `appName`, reflected per settle,
so a hosting window can title itself by what it is showing (the viewer names its window by
the open file). `""` until the program is up; the program changes it by changing its
`appName`.

## onNavigate
The program asked to go somewhere — its `openURL(to)` or `openWindow(to)`, the
links that leave it. Declare `onNavigate(n: IslandNavigation)` and the host decides what
such a link means (a desktop opens the program in a window); without it, the page
navigates. Declaring it is the claim, as for any input handler. `n.to` is the address
made absolute; `n.program` the Declare program it names — its `.declare` path without
the extension, a directory taken as its same-named program — or `""` when it names
none; `n.address` the place after its `#`; `n.newWindow` whether it asked for a window
of its own. The program inside changes nothing: it calls `openURL` as it would running
alone. Set `program` and `address` to open the named program at that place.
