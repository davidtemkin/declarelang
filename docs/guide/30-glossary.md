<!-- nav: Glossary -->
<!-- part: Appendix -->

# Glossary

Declare gives ordinary words specific meanings, and uses one word per idea. This page is
that list: the term, what it means, and where the guide teaches it. When two words seem to
name the same thing, the one here is the one the platform means.

## The model

- **constraint** — an attribute value written in `{ }`: an expression the runtime
  re-evaluates when, and only when, something it reads changes, and keeps true from then
  on. The word for every `{ }` value. → [Constraints](declare-docs:guide:constraints)
- **relationship** — the plain-English gloss for a constraint: "a standing relationship
  the runtime keeps true." Not a separate mechanism.
- **derive** — the verb for writing a constraint: a value *derives from* what it reads.
- **binding** — reserved for data: **data binding** is pointing views at data with
  [`datapath`](declare-docs:Node.datapath) and `:path`; **two-way binding** is `<->`, a control's value
  and a place — a record's field or an attribute — kept together: shorthand for
  `value = { place }` with a `commit` that writes the place.
  A one-way `{ }` is a constraint, not a binding. → [Data](declare-docs:guide:data)
- **attribute** — a named value on a node, set (`width = 300`) or declared
  (`count: number = 0`). **Declared** attributes are how state enters a program.
- **formula** — a declared attribute whose default is a `{ }`: it reads as the expression
  until something assigns it, and an assignment replaces it. Contrast a *set* constraint
  (`width = { … }`), which refuses a direct write. → [Constraints](declare-docs:guide:constraints)
- **fact** — a value the runtime writes and a program only reads: [`hovered`](declare-docs:View.hovered), [`scrollY`](declare-docs:View.scrollY),
  [`contentWidth`](declare-docs:View.contentWidth), `loaded`, `arrived`. Assigning one is a compile error.
- **settle** — how the platform catches up with a change. While a handler runs, the program's
  own values are current; when it returns, the platform's part — views made from data, layout,
  sizes — is done at once, as one step run to completion. It runs in rounds — what an
  `afterSettle` step or an `onChange` assigns is settled in the next — and nothing paints until
  the last. → [Constraints](declare-docs:guide:constraints)
- **provided value** — a value an ancestor makes available to its subtree, read with
  `@name`. The text face and `theme` work this way, and so can your own
  declared attributes. → [Paint and themes](declare-docs:guide:paint-and-themes)
- **text face** — the five provided text attributes: [`fontFamily`](declare-docs:Text.fontFamily), [`fontSize`](declare-docs:Text.fontSize),
  [`fontWeight`](declare-docs:Text.fontWeight), [`textColor`](declare-docs:Text.textColor), [`letterSpacing`](declare-docs:Text.letterSpacing). Distinct from a **[`FontFace`](declare-docs:FontFace)**, one file of a
  [`Font`](declare-docs:Font).
- **theme** — how an app looks, and how that changes for dark mode, touch or a person's
  settings: an instance of a class extending [`Theme`](declare-docs:Theme), provided by the App and
  read with `@theme`. A **preset** is one of the library's ([`SanFrancisco`](declare-docs:SanFrancisco),
  which every App has unless it sets another, [`Cupertino`](declare-docs:Cupertino),
  [`MountainView`](declare-docs:MountainView), [`Redmond`](declare-docs:Redmond)).
  → [Paint and themes](declare-docs:guide:paint-and-themes)
- **token** — one of a theme's attributes, such as `colorSurface`. One that every control shares is
  a **role**. → [Theme settings](declare-docs:guide:theme-settings)
- **mode** — a State in a theme, applied while one of its inputs has a certain value: dark, touch,
  more contrast, less motion.
- **style** — a class extending [`Style`](declare-docs:Style): the look of words with no view of their
  own, which a run of prose wears by name and a drawing paints with. → [Text and fonts](declare-docs:guide:text)

## The tree

- **class** — what a capitalized tag names: [`View`](declare-docs:View), [`Button`](declare-docs:Button), your own, defined with
  `class Name [ … ]`, a view, or `class Name extends Base [ … ]`; one that extends [`Node`](declare-docs:Node) has no view. → [Program structure](declare-docs:guide:structure)
- **instance** — one use of a class: a tag with a `[ ]` body, such as `Button [ … ]`.
- **control** — an interactive view with a value and a place in the keyboard focus
  order; the library's controls, and any class extending [`Control`](declare-docs:Control). → [Controls](declare-docs:guide:controls)
- **member** — anything declared inside `[ ]`: an attribute set or declared, a method, a
  handler, a child.
- **item** — one entry of a [`Table`](declare-docs:Table)'s collection, and what its selection holds: the
  record behind a replicated row, or the row itself when written by hand.
- **class with no view** — a class that extends [`Node`](declare-docs:Node): logic that paints nothing. A
  dataset class is the special case that holds data. It may stand on a record of its own with a `datapath`. → [Program structure](declare-docs:guide:structure@when-a-class-earns-its-place)
- **dataset class** — a class that extends [`Dataset`](declare-docs:Dataset) or [`DataSource`](declare-docs:DataSource): the data itself, with its
  derivations and rules as members; views bind to it directly. → [Data](declare-docs:guide:data@deriving-summaries-methods-and-a-typed-result)
- **non-visual child** — a child with no pixels that lives and dies with its node: a
  [`Dataset`](declare-docs:Dataset), [`DataSource`](declare-docs:DataSource), [`Spring`](declare-docs:Spring), [`Animator`](declare-docs:Animator), [`Time`](declare-docs:Time), [`KeyListener`](declare-docs:KeyListener), a stream, a
  class with no view.
- **classroot** — the instance of the class being defined, reachable from any depth inside
  its body.
- **use site** — where a class is instantiated. It configures the instance through
  attributes and content, never by redeclaring its named children.
- **retire** — a view's presence ending: its record leaves the data or it is discarded,
  and `onRetire` fires once. A virtualized row scrolling out of view does not retire.
- **island** — a leaf view whose interior is foreign ([`Island`](declare-docs:Island)): [`DOMIsland`](declare-docs:DOMIsland) holds web content,
  [`AppIsland`](declare-docs:AppIsland) holds another Declare program; whatever an island holds is its **tenant**. Values cross by name —
  [`provides`](declare-docs:Island.provides) / `hostProvided` down, [`exposes`](declare-docs:App.exposes) / `exposed` up — and messages cross with
  [`post`](declare-docs:Island.method.post) / [`postToHost`](declare-docs:App.method.postToHost) / `onHostMessage`. → [Embedding](declare-docs:guide:embedding)
- **inline view** — a real view placed in rich text by a tag naming one of the program's
  view classes. → [Text and fonts](declare-docs:guide:text)

## Data

- **dataset** — a node holding data, as JSON: embedded, derived (`contents = { … }`), or
  fetched (`DataSource`). Its `value` is read-only; it changes through [`set`](declare-docs:Dataset.method.set), [`insert`](declare-docs:Dataset.method.insert),
  [`removeAt`](declare-docs:Dataset.method.removeAt) and [`move`](declare-docs:Dataset.method.move).
- **cursor / datapath** — the place in a dataset a node and its descendants read relative
  to, set by `datapath`. Any node may have one.
- **record** — the datum at a cursor.
- **`:path`** — a read of a field of the record, relative to the cursor (`:title`,
  `:owner.name`). In a handler, `:field = v` writes it. `:@` is the record itself, and
  `[( expr )]` a key computed by TypeScript (`:@[(field)]`).
- **replication** — one instance per record, produced by a `datapath` ending in `[]`. The
  replacement for generating views from code. Only views replicate.
- **identity** — which instance belongs to which record: the record's `id` by convention,
  `identityKey = :field` otherwise.
- **rowIndex** — a replicated instance's index in the array it presents, kept by the
  runtime; `-1` on a view no replication made.
- **derived dataset** — a dataset whose data is a constraint over other data: the view
  model. The records it selects are its source's, and a row writes them as it would
  anywhere; what it makes is read-only, so a record it decorates is wrapped, not copied.
- **classFor** — on a replicated view, the class each record is built as, read from the
  record: records that are different things are different classes. → [Collections](declare-docs:guide:collections@records-of-different-kinds)
- **schema** — a top-level `schema Name [ … ]`: the shape of data a program relies on, a
  real type, checked by the compiler where it can see and by the runtime at every
  boundary. → [Typed data](declare-docs:guide:schemas)
- **edit** — what a person is doing to a control's value, from the first change until they
  stop (leave it, release it, press Return or Escape): while it is open the control shows
  their change, whatever your value does. [`admit`](declare-docs:ValueControl.method.admit) may refuse or tidy each
  change; [`commit`](declare-docs:ValueControl.method.commit) puts it into your state, after each change or, with
  [`commitOn`](declare-docs:ValueControl.commitOn) `"end"`, once.
- **stream** — [`EventStream`](declare-docs:EventStream) or [`Socket`](declare-docs:Socket): a source of messages over a live connection,
  connected while `active` is true.
- **virtualize** — build only the instances near the viewport and leave the rest logical.
  → [Large collections](declare-docs:guide:collections)

## Space and motion

- **layout** — the attribute that arranges a view's children; a [`Layout`](declare-docs:Layout) subclass. What a
  layout places, the child does not declare. → [Size, position and layout](declare-docs:guide:layout)
- **content box** — a view's box less its own [`padding`](declare-docs:View.padding): what `x = 0`, `100%` and
  `x = center` are measured in. `{ parent.width }` names the parent's own box instead.
- **padding** — an attribute of the view, not of its layout: the inset between the box and
  the room its children live in. One value or four, clockwise from the top.
- **one-geometry rule** — painting, clicking, layout and sizing all see the same
  transformed box, so a scaled or rotated view is the same size to every reader.
- **scroll behavior** — what a view does while its pane scrolls: [`scrollBehavior`](declare-docs:View.scrollBehavior), `follows`, `ignores`, `Scroll.stays(edge)` or `Scroll.changes([ … ])`, run by the platform as it scrolls. → [Scrolling](declare-docs:guide:scrolling)
- **pane** — a view whose [`scrolls`](declare-docs:View.scrolls) axis carries its content. An [`App`](declare-docs:App)'s pane is
  the page, seen through the window. → [Scrolling](declare-docs:guide:scrolling)
- **Spring** — drives an attribute toward a live target with physics; interruptible by
  construction. **Animator** — drives an attribute from one value to another over a time.
  → [Motion](declare-docs:guide:motion)
- **arrived / running** — the facts a spring or animator keeps: in flight, and landed on
  its own at its destination.
- **enter and exit animations** — the view's own animations it comes and goes with; while the exit
  plays, the view is **leaving**: drawn, but no longer part of the interface.
  → [Motion](declare-docs:guide:motion@coming-and-going)
- **State** — a named bundle of attribute overrides applied while a condition holds and
  reverted exactly when it lifts.
- **change event** — `onChange` with [`trackChanges`](declare-docs:Node.trackChanges): the rare handler for acting once when
  a value crosses into a new state. → [Time and change events](declare-docs:guide:time)
- **afterDelay** — `afterDelay(ms, fn)`: run `fn` once, later, never in the frame that
  asked. The wait belongs to the node whose handler asked and goes when it goes; the
  handle's `cancel()` drops it sooner. A repeating call is a `Time` with a period
  (`tick = 5000`). → [Time and change events](declare-docs:guide:time)

## Input

- **raw and resolved** — the two pointer layers. Raw handlers (`onPointerDown`, `…Move`,
  `…Up`, the touch family, `onWheel`) report what the pointer did, for manipulation.
  Resolved handlers (`onClick`, `onDoubleClick`, `onHold`) report what the user meant, for
  commands. → [Pointer and keyboard](declare-docs:guide:pointer-and-keyboard)
- **capture** — a press that began on a view stays that view's until release.
- **claim** — what declaring a handler takes from the browser on a touch screen: exactly
  the gesture that handler needs. → [Touch and gestures](declare-docs:guide:touch)
- **hovered / pressed** — the pointer is over a view, or down on it; on a control, both
  false while `disabled`, and [`pressed`](declare-docs:View.pressed) true for a keyboard press too.
- **focus-visible** — focused, with the focus arrived by keyboard; what a focus ring shows
  for.
- **light-dismiss** — an overlay closes on a press outside it; whether that press then
  reaches what it landed on depends on the kind (a menu swallows it, a popover passes it
  on). **Dismiss first, deliver second.** → [Menus, dialogs and overlays](declare-docs:guide:overlays@dismissal-by-kind)
- **opener** — the view a menu was opened for; read it in `items` so one menu serves many
  places.

## Location

- **location** — where the user is, `app.location`: its `address` (the app's slice of the URL,
  its shareable coordinates), its `waypoint`, and how they got there (`reachedBy`).
  → [URLs, links and history](declare-docs:guide:urls)
- **address** — the shareable part of where the user is: the URL after its `#`.
- **waypoint** — the address's twin that the Back button retraces and the URL never shows.
- **history** — where the user has been, `app.history`: Back and Forward of the app's own.
- **the stranger test** — would you hand this value to a stranger? Yes: the [`address`](declare-docs:Location.address). No, but
  Back should undo it: the [`waypoint`](declare-docs:Location.waypoint). Neither: an ordinary attribute.
- **anchor** — a named place inside a destination (`anchor = "story"`, or a heading in
  rendered prose), linked as `#story` and carried in the URL as `@story`.
- **arrival** — a navigation landing: the reference resolved to the view it names, once
  that view exists. A **traversal** is the same landing reached by Back or Forward.

## The toolchain

- **checker** — the compile-time type checker that runs on every `{ }` body, every
  compile.
- **declare-verify** — the six-rung check: parse, resolve, typecheck, boot, behavior,
  pixels. → [Running and checking](declare-docs:guide:run-and-check)
- **declarec** — the packager: one program into a self-contained static folder.
  → [Packaging for production](declare-docs:guide:packaging)
- **the crawl** — the build booting the program headlessly at every location to emit the
  document crawlers read.
- **renderer / host** — a renderer paints a program (DOM, canvas, and, experimentally, WebGPU
  and native layers); a host runs it (the browser, the Mac app). → [Renderers and hosts](declare-docs:guide:renderers)
