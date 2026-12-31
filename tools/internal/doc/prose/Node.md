The plain object-graph atom — a **non-visual** node you subclass, with
`class X extends Node [ … ]`, for logic that paints nothing: the rules
for a kind of record, a service, shared state with rules to keep, machinery several views
drive. It lives in the tree as a named member, shares the reactive core and the
`classroot`/`app` reach, and fires `init` — but it paints nothing. Data itself is not
wrapped in one: records live in a `Dataset` that views bind to, and when those records have logic
of their own, the dataset is a class that extends `Dataset` — the special case of a class
with no view that holds data.

```declare
class Die extends Node [ sides: number = 6, last: number = 0, rolls: number = 0,
    roll() { last = 1 + Math.floor(Math.random() * sides); rolls = rolls + 1 },
    reset() { last = 0; rolls = 0 }
    ]
```

A view then holds one as a named member (`die: Die [ ]`) and reads/drives it
reactively. A Node may also stand on a **record** with a `datapath` of its own: its `:path`
reads and `:field = v` writes resolve against that record, so a class owns the rules for a
kind of data with no view involved. A class with no `extends` is a view, so a class of
this kind always says `extends Node`.

## datapath
The data cursor: the place in a dataset this node and its descendants read and write
relative to. Written as a `:path` (extending the inherited cursor), a `{ }` expression
yielding a place (`datapath = { app.d.value.tasks[app.pick] }`), or null. A place, not a
value: the expression reaches into a dataset as it stands, so a record copied into an
attribute, or one the code built, is not one — for records you compute, derive a `Dataset`
(`contents = { … }`) and point into it. The nearest
ancestor-or-self cursor wins, so a Node class with its own `datapath` stands on that
record, and views inside it read the same one. A `:path` ending in `[]` replicates — and
only a view replicates; on any other node that form is a compile error naming the
single-record spelling.

## onInit
Fires once when the node has finished constructing and its subtree exists — the place for
setup that needs the built tree. Every node gets it, **faceless subclasses included** — the
init walk visits non-View children too. Answered by `onInit()`.

What it can count on:

- **It runs once for each instance**, and `onRetire` once for each it ran for. A row of a list, a
  view that `exists` again, or one made by `createView` is each an instance of its own.
- **Everything the instance was given is set**: the values written where it is used, and those
  passed to `createView`.
- **Its parent is there, and everything inside it.**
- **Every value it reads is current**, constraints included.
- **It runs before the view is first drawn**, so a starting value it sets is the first one seen.
- **Children before their parent, siblings in the order they are written, a list's rows in the
  list's order**, among everything made together.

A starting value that can be written as a default or a constraint needs no `onInit`: use it to
start something (`this.docs.fetch()`), to seed a value once (`x = homeX`), or to build what
only a program can decide on (`createView`).

## trackChanges
The values this node reports changes to: `trackChanges = [ "loaded", "kind" ]`. Each name
must be one of the node's own reactive values — an attribute it declares, a fact it carries
(`scrollY`, `loaded`, `hovered`), or an attribute bound to data. The checker refuses a stranger
in a written list, and the runtime refuses one in a computed list when the node arms. To
hear a record's field, declare an attribute over the path (`kind: string = { :kind }`) and
name that — there is one door. Nothing else is tracked, so a node that names nothing costs
nothing.

## onChange
Fires when the settle's constraints have come to rest, in each round of the settle in which
one or more tracked values ended different from what the handler was last told: after every
constraint has re-run and every reader already holds the new value. One call per round
carries all of them, so a node whose two subjects move together acts once. Answered by
`onChange(e: ChangeEvent)`, where `e.changed` holds one `ValueChange` per value — its `name`,
its `previousValue` (what the handler was last told), and its `currentValue` (what the node
holds now; reading the attribute directly gives the same thing). Silent at boot: first values
are not changes, and setup belongs in `onInit` or, for the whole tree, the App's `onReady`. A
handler's assignments are settled in the next round, and every change that causes is
delivered too; a handler doesn't assign a value it tracks (refused at compile time), and a
settle whose handlers keep it going for 100 rounds is stopped, naming them.

This is not how an input reports its edits: a field, like every control with a value, hands the person's change to
`commit(v)`, or straight back to its place with `value <-> …`. This event is about a value
the *program* holds.

**Use it only for a genuine state change** — something happened and the program must act
once: record that the terms were read when the reader reaches their end, open a pane when the data
lands, start a fetch when a selection changes. It is not for following a value, which is a
constraint, nor for moving one, which is a Spring, and it is not meant for use in
conjunction with animation.

## $data()
Reads the datum at a path **relative to the nearest cursor** — this node's own, or the
nearest ancestor's — the compiled form every
`:path` lowers to, callable by hand. `$data("")` is the whole record at the cursor, which
is what a replicated row calls to hand its own record to a method. Reach for the `:path`
spelling in ordinary code; reach for this when the path is computed, or when you need the
record itself rather than a field of it.

```declare-fragment
item() -> object { return this.datapath != null ? this.$data("") : this }
```

## $cell()
The compiled form of a write to a record field: a handler's `:done = v` lowers to
`this.$cell(["done"]).value = v`, and `:n += 1` reads and writes through the same place.
The write lands through the dataset's `set`, relative to the nearest cursor, exactly where
the matching read resolves. Write `:field = v`; this is what the compiler emits, not a call
to make by hand.

## afterDelay()
Runs `fn` once, `ms` milliseconds from now — never in the frame that asked, so
`afterDelay(0, fn)` is the next frame. The wait belongs to the node whose handler asked:
discarding that node cancels it, and the returned handle's `cancel()` drops it sooner.
Handlers and methods only. Rarely the tool: a value that should change when something
happens is a constraint on that something, a repeating call is a `Time` member
(`tick = 5000`), and motion is a Spring or an Animator.

## afterSettle()
Runs `fn` exactly once, at the close of the current settle — the handler's writes applied,
views real, placed and sized, nothing painted yet, so what it writes lands in the same frame
as the change itself. The step belongs to the node that asked. Reach for a constraint first;
`afterSettle` is for work that is irreducibly a reading of the new geometry (aiming a camera
at a view your write just caused to exist), never for waiting.

## providedTextStyle()
The `TextStyle` in force where this node is — the provided text face (`textColor`,
`fontSize`, `fontFamily`, `fontWeight`, `letterSpacing`), each falling to the default a
`Text` would, with `overrides` replacing any of them. Hand it to `measureText` or a
drawing's `fillText` to measure or paint a run the way a `Text` here would render it.
