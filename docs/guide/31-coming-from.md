<!-- nav: Other frameworks -->
<!-- part: Appendix -->

# Coming from other frameworks

You already know how to build interfaces somewhere else. That knowledge is worth
something here: you know what a card is, what a disclosure feels like, when a list
wants to virtualize. What does not carry over is the *machinery* — and the fastest way
to write bad Declare is to reach for the machinery you have and translate it
mechanically.

So this appendix is a phrasebook, not a mapping. Each row names something from another
stack and says what to write here for the same purpose. Read the right-hand column as the
whole answer: it is not "the Declare equivalent of X", it is what you write instead, and
in several rows the honest answer is *nothing* — the problem it solves does not
arise. Where a row names something, the reference has it in full
(`npx declare-help <name>`), and the chapter it belongs to teaches it
properly.

One thing holds under every table. A `{ }` value is a **constraint**: the runtime
re-evaluates it when, and only when, something it reads changes, and keeps it true from
then on. A handler assigns the facts that changed, and every constraint that reads them follows. There
is no render pass to schedule, opt out of, or memoize around, and that single fact is
what dissolves most of the left-hand columns below.
→ [Constraints](declare-docs:guide:constraints)

## React

| there | in Declare |
|---|---|
| `useState` | a declared attribute, on the node it belongs to: `count: number = 0` |
| `useMemo`, derived state | a `{ }` constraint: `total = { count * price }` — no dependency array, and no staleness to reason about |
| controlled input (`value` + `onChange`) | `value = { app.title }` with `commit(v: string) { app.title = v }` — the field shows what your state says, and typing reaches it through `commit`; said once, `value <-> app.title`. Unlike React, the field keeps showing what the person types while they type, even when your state rounds or rejects it |
| `useContext` / a provider | `@name`; *providing* is just holding the value on an ancestor |
| `items.map(…)` | `datapath = :items[]` on the node — one instance per record, reconciled for you |
| `key={…}` | the record's `id`, by default and with nothing declared; `identityKey = :field` when identity lives under another name |
| `cond && <Thing/>` | `visible = { cond }` — the view stays constructed and keeps its state; it just paints and hit-tests nothing. To build it only while `cond` holds, `exists = { cond }` |
| `useRef` | there are no refs: a named member **is** the handle. `box: View [ … ]`, then `box.width` from anywhere in scope |
| `useEffect` | usually nothing — propagation is the constraint graph's job. `onReady` for the first settle, `afterSettle(…)` for work that must *read* geometry your write just created, `onRetire` for teardown |
| a flex container | `layout: SimpleLayout [ axis = y, spacing = 10 ]` — an attribute of the container, not a wrapper |
| `padding: 16` | `padding = 16` on the view itself — no wrapper, no style object, and a child's `width = 100%` is the room *inside* it |
| `useMediaQuery`, a breakpoint hook | a [`ResponsiveLayout`](declare-docs:ResponsiveLayout) plan: `{ from: 600, flow: "row", share: { … } }` |
| `framer-motion`, a CSS transition | [`Spring [ attribute = x, to = { … } ]`](declare-docs:Spring) to follow a moving target, [`Animator`](declare-docs:Animator) for a timed run, [`State`](declare-docs:State) for a bundle that snaps on and off together |
| `AnimatePresence`, `layoutId` | [`enterAnimation`](declare-docs:View.enterAnimation) and [`exitAnimation`](declare-docs:View.exitAnimation) on the view; the same [`matchKey`](declare-docs:View.matchKey) on two views |
| styled-components, Tailwind classes | attributes on the view — [`fill`](declare-docs:View.fill), [`cornerRadius`](declare-docs:View.cornerRadius), [`stroke`](declare-docs:View.stroke), [`shadow`](declare-docs:View.shadow), [`opacity`](declare-docs:View.opacity) — with shared values in a `theme` read by `@theme` |

```declare-fragment
count: number = 0,
total: number = { count * 4 },
onClick() { count = count + 1 }
```

**The structural difference: there is no rebuild-and-diff.** React's model is that you
describe the whole UI as a function of state, run it again on every change, and let a
diff find what moved. Declare never runs your tree again. The compiler reads each `{ }`
body — *through* the methods it calls — and extracts its dependencies statically, so the
runtime knows which values feed which expressions before the program starts and
re-evaluates exactly those. That is why there is no `useMemo`, no dependency array, no
`React.memo`, and no "why did this re-render": nothing re-renders, so nothing has to be
prevented from re-rendering.

The consequence worth internalizing is where your state lives. Because a descendant reads
an ancestor by name (`app.count`, `parent.width`, `classroot.label`), there is no props
plumbing and no reason to lift state — declare it where it belongs and read it where you
need it. A provided value, read with `@name`, is for values a whole subtree should inherit
without being asked for, which is a narrower job than React context usually ends up doing.

## HTML and CSS

| there | in Declare |
|---|---|
| `<div>` | [`View [ … ]`](declare-docs:View) — a box with a `fill`, or nothing at all |
| a stylesheet rule, a class name | none: every visual value is an attribute on the view it affects. A repeated look is a **class** in Declare's sense — subclass `View` and set the attributes once |
| a CSS custom property | a `theme` token, read with `@theme.colorAccent` |
| `display: flex` | `layout: SimpleLayout [ axis = x, spacing = 12 ]` |
| `flex-wrap` | [`WrappingLayout`](declare-docs:WrappingLayout) |
| `flex: 1`, `flex-grow` | [`flexes = true`](declare-docs:View.flexes) on the child, or a weight: `flexes = 2` |
| `flex: 1; min-height: 0; overflow: auto` — a pane that fills what is left and scrolls | `flexes = true, scrolls = y` on the pane, and `align = stretch` on its parent's layout |
| `flex-shrink` with an ellipsis | [`shrinks = true`](declare-docs:View.shrinks) with `maxLines = 1` — the child keeps its own width until the row runs short |
| `align-items: stretch` | `align = stretch` on the layout — every child its content sizes fills the row across (the tallest child, on a row its children size) |
| `min-width`, `max-width` on a flex item | [`minWidth`](declare-docs:View.minWidth), `maxWidth` — they bound what a layout gives the child |
| `padding` | [`padding`](declare-docs:View.padding) on the view — it gives the view a **content box**, and every child's `x = 0` is that box's origin, arranged or absolutely placed alike |
| `box-sizing` | there is no second model: `width` is always the outer box, and `padding` and `stroke` are always inside it — `border-box`, with nothing to set |
| `width: 100%` | `width = 100%` — a percent of the parent's **content box**, as in CSS, so it already stops inside the parent's padding. `{ parent.width }` is the escape hatch that means the parent's literal box |
| `margin` | the parent's own `padding`, the layout's `spacing`, or the child's own `x`/`y` |
| `position: absolute` | the default — a view sits at its `x`/`y` in its parent unless a [`layout`](declare-docs:View.layout) is arranging it |
| `position: fixed` | [`scrollBehavior = ignores`](declare-docs:View.scrollBehavior) |
| `position: sticky` | `scrollBehavior = { Scroll.stays("top") }` |
| `z-index` | source order: a later sibling draws above an earlier one |
| `@media (min-width: …)` | a `ResponsiveLayout` plan, `{ from: 600, … }`; `share: 0` drops a child at a width |
| `:hover`, `:active` | the [`hovered`](declare-docs:View.hovered) and [`pressed`](declare-docs:View.pressed) facts, read in a constraint: `fill = { pressed ? … : hovered ? … : null }` |
| `transition`, `@keyframes` | `Spring` and `Animator` |
| `overflow: auto` | `scrolls = y` (an [`App`](declare-docs:App) already scrolls `y`) |
| `border` | `Stroke(width, color)` — drawn **inside** the box, so it never changes the layout rectangle |
| `border-radius`, `box-shadow` | `cornerRadius`, `Shadow(dx, dy, blur, color)` |
| a card/button from a CSS framework | the library's own classes, and [`Card`](declare-docs:Card) for the card case |

```declare-fragment
row: View [ width = 100%, height = 44, fill = { hovered ? 0xEEF2F6 : null },

    layout: SimpleLayout [ axis = x, spacing = 12 ]
    ]
```

**The structural difference: there is no cascade and no stylesheet.** Nothing at a
distance sets a value on a view; the value is written on the view, or inherited by the one
explicit mechanism — a provided value, read with `@`, which the text face and the theme use. Specificity,
selector order, `!important` and "which rule won" have no analogue, because there is only
ever one place a value comes from.

The second surprise is the default. HTML's default is flow layout, and absolute placement
is the thing you opt into; here it is exactly the other way round. A view with no `layout`
places its children at their own `x`/`y` — that is the base case, and it is right for a
diagram, an overlay, a badge on a corner. Arranging is a *job*, done by a [`Layout`](declare-docs:Layout) you
attach to the container. So give the container a layout, and let it place its children;
a child that must stay put inside one says `ignoreLayout = true`.
→ [Size, position and layout](declare-docs:guide:layout)

## SwiftUI

| there | in Declare |
|---|---|
| `@State` | a declared attribute: `expanded: boolean = false` |
| a computed `var body` value | a `{ }` constraint on the attribute itself |
| `@Binding` | usually just a constraint reading the owner (`checked = { app.muted }`) plus a `commit` override; `<->` when the change goes back to the same place it reads |
| `@Environment`, `@EnvironmentObject` | `@name` |
| `@AppStorage` | a small `Dataset` with a [`storage`](declare-docs:guide:data@data-kept-on-the-device), holding the settings |
| `ForEach` | `datapath = :items[]` |
| `if` inside a `ViewBuilder` | `exists = { … }` builds the view while the condition holds; `visible = { … }` keeps it built and hides it; a `State` holds a subtree with the changes that go with it |
| `@FocusState`, a view identity you hold onto | a named member; [`Focus`](declare-docs:Focus) for keyboard focus |
| `onAppear` / `onDisappear` | `onReady` (App, first settle), `onRetire` (a view's presence ending) |
| `VStack` / `HStack` | `layout: SimpleLayout [ axis = y ]` / `[ axis = x ]`, with `spacing` and `align` |
| `Spacer()` | [`Spacer [ ]`](declare-docs:Spacer) — same idea, same name |
| `.padding(16)` | `padding = 16` on the view — an attribute, not a wrapper, so there is no before-or-after-`.background()` to get right: the fill covers the inset either way |
| `.frame(maxWidth: .infinity)` | `width = 100%` — the parent's content box, so inside a padded parent it already stops at the inset |
| size classes, `GeometryReader` | read the geometry directly (`parent.width`, [`contentHeight`](declare-docs:View.contentHeight)) — it is always available, no reader view required; `ResponsiveLayout` for whole arrangement changes |
| `withAnimation`, `.animation(…)` | `Spring` on the attribute that moves; one spring per motion, with everything else constrained to its value |
| `.transition(…)`, `matchedGeometryEffect` | [`enterAnimation`](declare-docs:View.enterAnimation) and [`exitAnimation`](declare-docs:View.exitAnimation) on the view; the same [`matchKey`](declare-docs:View.matchKey) on two views |
| a chain of `.foregroundColor(…).background(…)` | the attributes themselves: [`textColor`](declare-docs:Text.textColor), `fill`, `cornerRadius`, `stroke`, `shadow` |

```declare-fragment
card: View [ width = 220, cornerRadius = 8, fill = #FFFFFF, shadow = Shadow(0, 1, 3, #00000022),

    title: Text [ x = 12, y = 10, fontWeight = medium, text = "Card" ]
    ]
```

**The structural difference: attributes, not modifier chains.** A view's configuration is
a set of named attributes, not a pipeline — so there is no order to get right, no wondering
whether `.padding()` goes before or after `.background()`, and no wrapper view
materializing between the one you wrote and the one you meant. Everything you set stays
visible in the header line of the thing it describes.

The second difference is that **layouts are classes, and you are expected to write
them.** SwiftUI gives you a fixed vocabulary of stacks and grids and pushes the unusual
case into `GeometryReader` arithmetic. Here `layout` is a reactive attribute holding a
`Layout` instance; the library ships [`SimpleLayout`](declare-docs:SimpleLayout), `WrappingLayout` and
`ResponsiveLayout`, and when an arrangement is genuinely yours you subclass `Layout` and
override `place()` — the same seam every library layout is built on. Reaching for a
`Layout` subclass is normal practice, not an escape hatch.
→ [Your own views and drawing](declare-docs:guide:your-own-views)

## Jetpack Compose

| there | in Declare |
|---|---|
| `remember { mutableStateOf(0) }` | a declared attribute: `count: number = 0` — no remember, no key, and no scope it can fall out of |
| `derivedStateOf` | a `{ }` constraint: `total = { count * price }` |
| `rememberSaveable`, `DataStore` | a `Dataset` with a [`storage`](declare-docs:guide:data@data-kept-on-the-device) keeps what must outlive the process |
| `CompositionLocal`, `CompositionLocalProvider` | `@name` — and *providing* is holding the value on an ancestor, not wrapping the subtree in anything |
| `Modifier.padding(16.dp)` | `padding = 16` on the view — one attribute, so a padding "before" and a padding "after" `background` are the same thing: the fill is always the full box |
| `Modifier.fillMaxWidth()` | `width = 100%` — the parent's content box, the inset already taken off |
| `Column` / `Row` | `layout: SimpleLayout [ axis = y ]` / `[ axis = x ]` on the container |
| `Box` | a plain `View` — children at their own `x`/`y` is the base case, with no layout attached |
| `Modifier.weight(1f)` | [`flexes = true`](declare-docs:View.flexes) — a share of the room the row leaves; `flexes = 2` takes twice the share, and [`minWidth`](declare-docs:View.minWidth)/`maxWidth` keep it within a range |
| `LazyColumn` / `LazyRow` | `datapath = :items[]` on the node, plus [`virtualize`](declare-docs:View.virtualize) when the collection is large |
| `items(list, key = { it.id })` | the record's `id`, with nothing declared; `identityKey = :field` to name another |
| `Modifier.clickable { }` | an `onClick()` handler on the view itself |
| `animateFloatAsState`, `animateDpAsState` | `Spring [ attribute = x, to = { … } ]` — it follows a live target and sleeps at rest |
| `AnimatedVisibility` | `visible = { … }` with an [`enterAnimation`](declare-docs:View.enterAnimation) and an [`exitAnimation`](declare-docs:View.exitAnimation) naming the view's own `Spring` or `Animator`; the view stays on screen until its exit has come to rest |
| `updateTransition`, `Animatable` | `Animator` — a timed `from`→`to` run on an `easing` curve |
| `LaunchedEffect(key)` | usually a constraint. `onReady` for the first settle; `onChange` with `trackChanges = [ … ]` when a change is genuinely an event the program must act on |
| `DisposableEffect` | `onRetire` |
| `MaterialTheme`, `MaterialTheme.colorScheme` | a theme (`class Brand extends MountainView [ … ]`) set as an ancestor's `theme`, read anywhere below with `@theme` |
| `Modifier.background(…)`, `.clip(…)` | `fill`, `cornerRadius`, [`clip`](declare-docs:View.clip) — named attributes on the view, set in any order |
| `BoxWithConstraints` | `parent.width` and friends, read directly in any `{ }` |
| recomposition, `@Stable`, `@Immutable`, skipping | there is none — no recomposition scope, no stability to annotate, and nothing to skip |

```declare-fragment
panel: View [ width = 100%, fill = { @theme.colorSurface },
    padding = 16,

    layout: SimpleLayout [ axis = y, spacing = 8 ]
    ]
```

**The structural difference: there is no recomposition.** Compose's unit of work is a
composable function, re-invoked when the state it read changes, with the runtime skipping
subtrees whose inputs it can prove stable. Declare's unit is the **attribute**. The
compiler extracts each `{ }` body's dependencies statically — through the methods it
calls — so the runtime re-evaluates one attribute, not a function body, and never calls your
tree again. That removes the whole apparatus around recomposition: no `remember` to keep
a value across invocations (nothing is re-invoked), no positional memoization to reason
about, no stability annotations, no "why did this recompose".

The second difference is that `Modifier` has no counterpart. A chain is a pipeline, so its
order is semantic and a padding before a background means something different from a
padding after it; here `padding`, `fill` and `cornerRadius` are named attributes on the view,
and setting them has no order at all. What a shared `Modifier` is for — one look, applied
in many places — is a subclass that sets those attributes once, or a `theme` token that
several views read. → [Paint and themes](declare-docs:guide:paint-and-themes)

## Svelte

| there | in Declare |
|---|---|
| `let count = 0` and assignment, or `$state(0)` | a declared attribute: `count: number = 0`. Every attribute is reactive already, so there is no rune to opt a value into and no distinction between a plain local and a reactive one |
| `$derived(…)`, or a `$:` reactive assignment | a `{ }` constraint: `total = { count * price }` |
| `$:` as a *statement* | usually nothing at all — see below |
| `$effect` | `onChange` with `trackChanges = [ … ]` when a change is an event the program must act on; `afterSettle(…)` when the work is irreducibly a reading of new geometry |
| `$props()`, `export let` | the attributes the class declares; the instance site sets them by name |
| `bind:this`, a component reference | the child's own name — there are no refs. An attribute typed by a class (`panel: Menu? = null`) holds an instance |
| a `writable` store, `$store` | an attribute on the `App` or any common ancestor, read by its path (`app.count`); a [`Dataset`](declare-docs:Dataset) when the shared thing is a JSON collection |
| `setContext` / `getContext` | `@name` |
| `{#each items as item (item.id)}` | `datapath = :items[]` on the node — one instance per record, keyed by `id`, or `identityKey = :field` |
| `{#if …}` | `exists = { … }`; or `visible = { … }`, where the subtree stays constructed and keeps its state |
| `{#await promise}` | a [`DataSource`](declare-docs:DataSource) and its own facts: `loaded`, [`loading`](declare-docs:DataSource.loading), `failed` |
| `bind:value` | `<->`, on any control with a value: [`TextInput [ value <-> app.title ]`](declare-docs:TextInput), `Checkbox [ checked <-> :done ]`; when the change needs work first, `value = { … }` with a `commit(v)` that does it |
| `on:click` | an `onClick()` handler on the view. Nothing bubbles and there is no dispatcher: a child tells its owner by calling a method on it |
| `transition:fade`, `in:` / `out:` | [`enterAnimation`](declare-docs:View.enterAnimation) and [`exitAnimation`](declare-docs:View.exitAnimation), naming the view's own `Spring` or `Animator`; the view stays on screen until its exit has come to rest |
| `animate:flip` | `glides = true` on the layout |
| `class:` and `style:` directives | the attributes themselves — `fill`, `textColor`, `cornerRadius`, `opacity` |
| `use:action` | no equivalent: there is no element to attach to, and `{ }` bodies never touch the DOM. [`DOMIsland`](declare-docs:DOMIsland) is the door when foreign content is genuinely the point |
| a snippet, `<slot>` | children written inside the instance's own `[ ]`; a class-typed attribute when a subtree is handed over by name |
| `<svelte:window bind:innerWidth>` | `app.width`, read directly |

```declare-fragment
query: string = "",
matches: number = { app.rows.value.filter((r) => r.name.includes(query)).length }
```

**The structural difference: Svelte compiles to DOM updates, Declare compiles to a
graph.** The premise is shared — a compiler that knows your dependencies, and no virtual
DOM — and it is the reason this is the shortest jump on the list. What differs is the
output. Svelte's compiler works out which nodes a variable touches and emits imperative
statements that poke them; the dependency knowledge is spent at build time and is gone by
the time the program runs. Declare's compiler extracts, from each `{ }` body and *through*
the methods it calls, the set of values it reads, and hands that graph to the runtime as
data the running program holds.

That is what makes a running Declare program answerable. Ask it why an attribute holds its
value and it tells you — `__declare.explain("app.dock.calendar", "width")` returns the
expression, every read-path it was wired to, and their live values — because the wiring is
still there to inspect rather than having been compiled away into assignments. The
Inspector is the same answer with a face.
→ [Running and checking](declare-docs:guide:run-and-check)

The second difference is smaller to state and larger in practice: **a constraint is a
value, not a statement.** `$:` is a block that *runs*, in an order, possibly more than
once, possibly with side effects; `width = { parent.width - 40 }` says what `width`
equals, for the life of the program. So there is no execution order to hold in your head,
no question of what else a re-run touched, and exactly one answer to "who set this" — a
set attribute is owned by its constraint, and a direct assignment to it is refused rather than quietly
winning. → [Constraints](declare-docs:guide:constraints)

## Vue

| there | in Declare |
|---|---|
| `ref()`, `reactive()`, `data()` | a declared attribute: `count: number = 0`. There is no `.value` to unwrap and no deep-vs-shallow question |
| `computed` | a `{ }` constraint |
| `v-model` | `<->`, on any control with a value: `TextInput [ value <-> app.title ]`, `Checkbox [ checked <-> app.muted ]`, `Slider [ value <-> :volume ]`; `v-model.lazy` is `commitOn = "end"`; a conversion is `value = { … }` with a `commit(v)` that converts back |
| `provide` / `inject` | `@name` and, to provide, simply setting the value on an ancestor |
| `v-for` | `datapath = :items[]` |
| `:key` | the record's `id`; `identityKey = :field` to name a different one |
| `v-if` / `v-show` | `exists = { … }` / `visible = { … }` |
| template `ref` | the child's own name |
| `watch`, `watchEffect` | a constraint, in almost every case. `afterSettle(…)` when the work is irreducibly a reading of new geometry |
| flex/grid wrapper | `layout: SimpleLayout [ … ]`, `WrappingLayout`, or your own `Layout` subclass |
| padding utility | `padding` on the view — an attribute, not a class name or a wrapper element |
| a media query in `<style>` | a `ResponsiveLayout` plan |
| `<Transition>`, `<TransitionGroup>` | [`enterAnimation`](declare-docs:View.enterAnimation) and [`exitAnimation`](declare-docs:View.exitAnimation) on the view, a list's rows included; `glides = true` on the layout moves the rest |
| scoped CSS | attributes on the view; `theme` for shared tokens |

**The structural difference: there is no template/script/style split.** One file, one
tree, two brackets — `[ ]` holds structure, `{ }` holds a TypeScript expression — and a
class's markup, its state, its methods and its look are all members of the same class
body. There is also no directive vocabulary to learn: `v-if`, `v-for` and `v-model` are
not special syntax here, they are ordinary attributes (`exists`, [`datapath`](declare-docs:Node.datapath)) and one
operator (`<->`).

And reactivity is not a wrapper you opt a value into. Every attribute is reactive
already, so "did I forget to make this reactive?" is not a question the language lets you
ask. → [Notation](declare-docs:guide:notation)

## Flutter

| there | in Declare |
|---|---|
| `StatefulWidget` + `setState` | a declared attribute and a plain assignment in a handler: `onClick() { count = count + 1 }` |
| `StatelessWidget` | there is no distinction — every view's kind is a `class`, and holding state costs nothing |
| a `build()` method | there is none: the tree is written once, in `[ ]`, and its values change |
| `ValueListenableBuilder`, a derived value | a `{ }` constraint |
| `TextEditingController` | `value <-> app.title` (or `value = { … }` with a `commit` that writes your state); `text` reads what is on screen, `select()` and `selectionStart`/`selectionEnd` the selection; an input formatter is `admit` |
| `InheritedWidget`, Provider | `@name` |
| `ListView.builder` | `datapath = :items[]`, plus `virtualize` when the collection is large |
| `Visibility` / a conditional in `build` | `visible = { … }` / `exists = { … }` |
| a `GlobalKey` to reach a widget | the child's name |
| `initState` / `dispose` | `onReady`, `onRetire` |
| `Column` / `Row` | `layout: SimpleLayout [ axis = y ]` / `[ axis = x ]` on the container |
| `Padding(…)` as a wrapper | `padding` on the view — a value, not a node in the tree, and the view's own `fill` still covers it |
| `LayoutBuilder`, `MediaQuery` | `parent.width` and friends read directly; `ResponsiveLayout` for a plan per width |
| `AnimationController`, `AnimatedBuilder` | `Spring` (follows a live target, sleeps at rest) or `Animator` (timed `from`→`to`, with an `easing` curve) |
| `AnimatedSwitcher`, `Hero` | [`enterAnimation`](declare-docs:View.enterAnimation) and [`exitAnimation`](declare-docs:View.exitAnimation) on the view; the same [`matchKey`](declare-docs:View.matchKey) on two views |
| `BoxDecoration`, `ThemeData` | attributes on the view; a theme class for the settings, `@theme` to read them |

**The structural difference: nothing is rebuilt, so nothing is a wrapper.** A Flutter tree
is a description that gets re-created; here a view is a long-lived object whose attributes
change under it. That removes the entire habit of wrapping — `Padding` inside `Center`
inside `Container` inside `Column` — because arrangement, insets, alignment, clipping and
decoration are all attributes of the view they describe. A five-deep wrapper stack in
Flutter is usually one `View` here with five attributes set on it.

It also removes `const` constructors, keys-for-performance, and the question of where to
put a rebuild boundary. Identity is structural: a written child is that child for the life
of the program, and a replicated one is identified by its record. → [Program structure](declare-docs:guide:structure)

The sharpest contrast is the layout model itself. Flutter sizes a tree in one pass —
constraints down, sizes up, parent positions — so a child cannot see the width it is
about to be given, and reading anything else about the tree means a `LayoutBuilder` or an
`InheritedWidget`. Here geometry is a set of ordinary reactive attributes: `parent.width`,
`contentHeight`, a sibling's `x` are readable from any `{ }`, at any depth, in either
direction, and the runtime settles the arithmetic. Sizing to content is a constraint
(`width = { Math.min(contentWidth, 480) }`), not a widget you wrap in.
→ [Size, position and layout](declare-docs:guide:layout)

## QML

| there | in Declare |
|---|---|
| `property int count: 0` | a declared attribute: `count: number = 0` |
| `width: parent.width - 40` | `width = { parent.width - 40 }` — the same idea, in brackets rather than after a colon |
| `id: root`, and reaching another item by its id | member names: a bare name resolves outward through the enclosing brackets, and `this`, `parent`, `classroot` and `app` say it explicitly |
| `Row` / `Column` / `Grid` | `layout: SimpleLayout [ axis = x ]`, `WrappingLayout`, or a `Layout` subclass |
| `anchors.fill: parent` | `width = 100%, height = 100%`; anchors have no counterpart — position is arithmetic in `x`/`y`, or a layout's job. The percent is of the parent's *content* box, so a padded parent is honored |
| `padding` on a [`Control`](declare-docs:Control), `anchors.margins` | `padding` on **any** view — every view has a content box, not only a styled control |
| `Repeater`, `ListView` + a model | `datapath = :items[]`, plus `virtualize` when the collection is large |
| `states` + `PropertyChanges` | `State` — a named bundle of overrides that snaps on and off together |
| `transitions`, `Behavior on x` | `Spring` to follow a live target, `Animator` for a timed run on an `easing` curve |
| `signal` + `onClicked`, `Connections` | the view's own events, answered by `on…` methods. There are no custom signals and nothing bubbles: a child tells its owner by calling a method |
| a context property, a QML singleton | `@name`, or an attribute on the `App` |
| `Loader` | `exists = { … }`, or `classFor` where a value names the class. [`createView(…)`](declare-docs:View.method.createView) with `use [ Name ]` when structure genuinely has to be built at runtime |
| `Qt.binding(…)` to restore a broken binding | nothing to restore: a set attribute is owned by its constraint for the life of the program, and a direct assignment to it is refused rather than silently replacing the binding |

**What is the same:** a dedicated language for a tree of objects, each with named
properties; a value written as an expression over other properties and kept true; states
and transitions as declared things rather than code; and one file that holds structure,
behavior and look together. A Qt developer reads a Declare program on sight.

**What is not.** Dependency extraction happens at **compile time**, not by watching
property reads as a binding runs, so a `{ }` body may only read things the compiler can
name — the rules are few and the checker states them — and there is no `Qt.binding`,
because a constraint is never a value you assign. There is no imperative engine embedded in
the same way either: a value `{ }` is one TypeScript expression, a handler's `{ }` holds
statements that assign attributes, neither touches the DOM, and plain code lives in a
top-level `script` block wholly outside the reactive system. And a layout is not an item in the tree with children of its own — `layout` is a
reactive attribute of the container holding a `Layout` instance, which is a class you may
subclass when the library's do not arrange what you mean.
→ [Motion](declare-docs:guide:motion)

## Reflexes from any stack

Some habits are not tied to one framework. Each works in Declare, and each quietly costs
what the language is for.

| the habit | what it is for | in Declare |
|---|---|---|
| state as a pile of variables on the root | somewhere to keep it | records in a **dataset** where their scope is, the logic of those records on the dataset's class, other logic with no view in a class that extends **`Node`** ([Data](declare-docs:guide:data)) |
| a loop that creates views | a list | a path that matches many: `Row [ datapath = :items[] ]` |
| hand-set `x`/`y` for a row or a column | arrangement | a **layout** ([Size, position and layout](declare-docs:guide:layout)) |
| a width worked out by subtracting the siblings | the rest of a row | `flexes = true` on the child that takes it |
| a height read off the tallest sibling | equal heights | `align = stretch` on the row's layout |
| a clickable plain view as a button | a command | a library control, or a class extending `Control` ([Controls](declare-docs:guide:controls)) |
| copying data into state when it arrives | showing fetched data | point views at the `DataSource`; screens derive from `loaded` |
| an "is loading" flag you set | a spinner | `visible = { source.loading }` |
| a counter bumped to force something to recompute | a stale value | read the value the computation actually depends on |

**Waiting.** A Declare program never checks whether something has happened yet.
Every loop or timer that watches the program is waiting for something specific; depend on
that instead:

| the wait | what it is waiting for | in Declare |
|---|---|---|
| poll until a fetch lands | the data | a constraint on `source.loaded`, or `onLoad` |
| wait, then read a view's size | layout | `afterSettle(…)` from the handler that made the change ([Constraints](declare-docs:guide:constraints)) |
| wait for the app to be ready | the first settle | the App's `onReady` |
| wait for a navigation to land | the destination view | `onArrive` ([URLs, links and history](declare-docs:guide:urls)) |
| poll a value until it changes | the value | a constraint on it |
| act once when a condition flips | the crossing | [`trackChanges`](declare-docs:Node.trackChanges) + `onChange` ([Time and change events](declare-docs:guide:time)) |
| tick to move something toward a target | the target | a `Spring` |
| tick to advance a progress or a cursor | time | an `Animator` |
| show the time or a countdown | the clock | a [`Time`](declare-docs:Time) fact such as `clock.minute` |
| tick to step a simulation | the previous value | `Time [ tick = frame ]` with `onTick(dt)` |
| refresh or poll a server on a schedule | a period | `Time [ tick = 30000 ]` with `onTick` calling the source's [`fetch()`](declare-docs:DataSource.method.fetch) |
| debounce input, dismiss a notice later | a timing rule | `afterDelay(ms, fn)` — owned by its node, cancelled with it ([Time and change events](declare-docs:guide:time)) |

## Beyond the tables

These tables are deliberately shallow. They exist to get you from "I know what I want" to
"I know what it is called", and no further — every row has a chapter behind it, and the
reference answers the exact form:

```bash
npx declare-help ResponsiveLayout.plan
npx declare-help padding          # it answers the absences too
```

If you catch yourself building something that has no row here, that is usually a good
sign. If the shape you are reaching for feels like it is fighting the language, compare it
with the whole-app picture in [Core concepts](declare-docs:guide:what-declare-is).
