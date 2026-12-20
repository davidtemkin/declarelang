# The language forms

Every form the grammar accepts — a keyword, a delimiter, an operator, a member shape —
one page each. This file is the registry: a `## slug` section per form, in a fixed anatomy
the extractor parses and the docs app renders, and the help tool answers from.

Fields, in order: `name` (how the form is displayed), `group` (its index section),
`short` (a rail label, when the name is long), `family`, `spec` (the declare.md section), `terms` (what a reader might ask the help tool),
`syntax` (the grammar lines, indented), `usage` (demo ids under apps/docs/demos/, comma
separated). Then the lead — one or two paragraphs. `### rules` lists what the compiler
enforces: each `- ` rule carries `> says:` the checker's own sentence, quoted verbatim, and
`> probe:` a one-line program that provokes it (the gate compiles the probe and checks the
sentence, so a page quotes exactly what the compiler says). `### related`
lists forms (by slug), classes, and guide chapters (`NN-slug · Title`).

Not forms, and not here: `afterSettle` (a method of every node — the Node page),
`onReady` (App's `ready` event — the App page), `draw()` (a method with a reserved name a
view may define — the View page). The settle itself is a concept the guide teaches. And
`<-` is not a form: a runtime service is an ordinary member
(`KeyListener [ onKeyUp(e) { … } ]`), and the parser recognizes `<-` only to name that spelling.

## app

name: App [ … ]
group: Structure
family: root
spec: §4 Composition
terms: App, root instance, the root, program root, one root
syntax:
    App [ members ]
usage: form-app

A program is one tree, and `App [ … ]` is its root — one per program. With `width` and
`height` unset it fills its host, which is the common case: the page, the window, the
island it is mounted in. Everything else nests inside its brackets, and `app` (lower case)
names the running instance from any depth — which makes it the place for the few values
the whole app shares, such as the current selection or a mode.

Any instance may declare its own members, the App included — attributes, methods,
handlers, children — with no class at all; the compiler synthesizes an anonymous subclass.
The top-level forms (`class`, `include`, `use`, `script`, `style`, `theme`, `schema`,
`ship`, `defaultFlags`) may come before or after it, in any order. Records belong in a `Dataset`, and state
that is a thing in its own right in a model class (a class with no `extends`) — the App is
not meant to hold every value.

### rules

- One root, one program. A second `App [ … ]` is not a second window; it is a syntax error at the point the first program ended.
  > says: expected end of input, got 'App'
  > probe: App [ ]\nApp [ ]
- A program without a root is not a program — a file of classes alone has nothing to run.
  > says: expected a class name, got 'eof'
  > probe: class A [ ]
- `classroot` has no meaning on the App: it names the root of a *class* you define. From the App, reach values by a bare name, `this`, or `app`.
  > says: 'classroot' is the root of a class you define — valid only inside a class body. This code is in the App, not a class. Reach values here by a bare name, 'this', or 'app'.
  > probe: App [ w: number = { classroot.width } ]

### related

forms: instance, class, scope
classes: App
guide: 02-notation · Notation, 04-structure · Program structure

## instance

name: Type [ … ]
short: instance
group: Structure
family: delimiter
spec: §2 Two delimiters
terms: [ ], brackets, square brackets, instance, instantiate, component instance, members
syntax:
    Type [ members ]
    name: Type [ members ]
usage: form-instance

Square brackets hold a node's members — attributes, declarations, methods, handlers,
children — and the nesting of brackets *is* the tree. Naming a type with a bracketed body
instantiates it: `Text [ text = "OK" ]` is a Text, `bg: View [ … ]` a View reachable as `bg`.
Every member inside is one of the five shapes (set, declare, child, method, handler),
separated by commas.

An instance is a full node in its own right: it may declare new attributes and methods
without a class, because the compiler synthesizes an anonymous subclass for it. Name a
`class` when you instantiate it more than once or need to name its type — or when a long
instance declaration makes its parent hard to read, so pulling it out (possibly into its
own file) keeps the program's structure visible.

### rules

- A type must exist: a built-in, a library class, or a class this program declares or includes.
  > says: unknown class 'Widget'
  > probe: App [ Widget [ ] ]
- Members are separated by commas; the compiler names the spot when one is missing. A trailing comma before `]` is legal, and the formatter removes it.
  > says: members are separated by commas — add ',' before 'height'
  > probe: App [ width = 10 height = 10 ]
- Members share one namespace: a child cannot take an attribute's name, and two children cannot share one.
  > says: App.width is an attribute — a child may not take an attribute's name
  > probe: App [ width: View [ ] ]
- A second child with the same name is refused, and the message says where the first is.
  > says: App.a: 'a' is already a child (first at line 1, col 7) — members share one namespace
  > probe: App [ a: View [ ], a: View [ ] ]

### related

forms: constraint, child, class, app
classes: View, Node
guide: 02-notation · Notation, 04-structure · Program structure

## class

name: class
group: Structure
family: declaration
spec: §4 Composition
terms: class, declare a class, define a component, component definition
syntax:
    class Name [ members ]                    // a view
    class Name extends Base [ members ]       // any other base
usage: form-class, form-classroot

This is the one way to define a class. Everything inside the
brackets is a **member**: `name = value` sets an attribute the base already has,
`name: Type = value` declares a new one, `name: Type [ … ]` is a named child, `name() { … }`
a method, `onThing() { … }` a handler for an event the node fires. Instantiate the class by
naming it with a `[ ]` body, as many times as you like; each instance may set any attribute
and add members of its own.

A class is not a file and not a module. It is a top-level declaration, and a program is one
tree of them — `include` merges another file's classes into the same program, and there is
nothing to export. Any instance may declare members with no class at all, because the
compiler synthesizes an anonymous subclass. Name a class when you instantiate it more than
once or need to name its type, or when pulling a long instance out keeps its parent readable.

With no `extends`, the base is `View`: a class that draws. A class with no view names its
base: `extends Node`, or `extends Dataset` for a document.

### rules

- A class extends a library class or one declared in this program — declared anywhere in it, later in the file included. Omit `extends` and the base is `View`.
  > says: unknown base 'Widget' — a class extends a library class or one declared in this program
  > probe: class Chip extends Widget [ ]\nApp [ Chip [ ] ]
- A class may not contain itself, directly or through another class: the tree it describes would never finish.
  > says: class Chip contains itself — a class may not appear inside its own body (directly or through another class)
  > probe: class Chip [ Chip [ ] ]\nApp [ Chip [ ] ]
- One name, one class. A second declaration of the same name is refused, and so is a class named like a built-in.
  > says: there is already a class named 'Chip'
  > probe: class Chip [ ]\nclass Chip [ ]\nApp [ Chip [ ] ]
- `children` is a structural member of every View and cannot be a class's own member.
  > says: 'children' is the node's own child list — a child cannot take its name; choose another
  > probe: class Chip [ children: View [ ] ]\nApp [ Chip [ ] ]
- A bare `name = value` sets an attribute the base has; an attribute the base does not have must be **declared**, with a type — `name: Type = value`.
  > says: Chip has no attribute 'labl'
  > probe: class Chip [ labl = "x" ]\nApp [ Chip [ ] ]
- A class is instantiated where its base fits: a `layout:` member takes a Layout, a view's place a View.
  > says: App.layout expects a Layout — 'Model' is not one
  > probe: class Model extends Node [ ]\nApp [ layout: Model [ ] ]

### related

forms: extends, scope, instance, include, use
classes: View, Node, App
guide: 04-structure · Program structure, 17-your-own-views · Your own views and drawing

## extends

name: extends
group: Structure
family: keyword
spec: §4 Composition
terms: extends, subclass, inherit, base class, inheritance
syntax:
    class Name extends Base [ … ]
usage: form-extends

Single inheritance from another class — a library class or one of your own. The
subclass sees every attribute, child, method, and event of the base. Re-stating an
attribute with `name = value` **overrides** its default; re-stating a method replaces it;
and a base's named child is reached by name, not redeclared. Omit `extends` altogether and
the base is `Node` — a model class with no box.

`extends` is not a top-level form in its own right: it is part of a `class` declaration.
The base may be declared later in the file, or in an included one. Any concrete built-in is
a base — `View`, `Node`, `Layout` and `TweenLayout`, `Dataset`, `Spring`, `KeyListener`, `State` and
the rest — as is any class descending from one; only the abstract bases (`Stream`, `Media`)
are refused.

### rules

- The base must be a class: a built-in or a declared one.
  > says: unknown base 'Widget' — a class extends a library class or one declared in this program
  > probe: class Chip extends Widget [ ]\nApp [ Chip [ ] ]
- Any built-in class is a base — View, Layout, Node, Dataset, Spring, KeyListener, State alike; only an abstract base (Stream, Media, Keyboard), which no runtime class implements, is refused.
  > says: 'Stream' is an abstract base — it names no class to construct; extend one of its concrete members (EventStream, Socket)
  > probe: class S extends Stream [ ]\nApp [ ]
- A subclass may not take a built-in's name.
  > says: 'View' is a built-in class — a class of the program can't take its name
  > probe: class View [ ]\nApp [ ]

### related

forms: class, set, method
classes: View, Node, Layout, Control
guide: 04-structure · Program structure, 17-your-own-views · Your own views and drawing

## inlineview

name: <Class/>
short: inline view
group: Structure
family: content
spec: §9 Style
terms: inline view, inline views, view in text, view in a sentence, view in prose, chip in text, widget in text, component in markdown, inline-block, tag in content
syntax:
    tagViews = { { Chip: Chip, Issue: Issue } }  // which tags are views, and of which class
    HTMLText [ html = "Filed under <Chip label='docs'/> today." ]
    Markdown [ text = "Fixed by <Issue id='142'/>." ]
    <Chip key='a' label='docs'/>                 // key: this view's identity across a content change
usage: form-inlineview

Inside rich-text content, a **self-closing tag that `tagViews` maps to one of your view
classes** is one real view of that class, placed in the flowing line as an atomic box the
words wrap around. The map — tag as the content writes it, to the class it builds — is
inherited like `tagStyles`, so it is usually set once on the App, and it is the whole gate,
in both formats (`HTMLText`'s `html` and `Markdown`'s `text`): a tag it does not name keeps
the meaning it already had — the HTML whitelist, an autolink, a literal `<` — and with no map
no tag is a view. A `<span class>` stays a style, never a view.

The tag's attributes are the class's, each converted from its string by the attribute's
**declared** type, exactly as a source literal is: `id='142'` is the number in a `number`
attribute, `tint='#DDF4E4'` a `Color`, `align='center'` an enum member, `width='50%'` a percent of
the width the text flows in, a bare `open` is `true`. The tag **is the use site**, so an
attribute takes use-site precedence over what the class body sets for that attribute — a literal
or a `{ }` constraint — and only the winner installs; an attribute the tag does not mention keeps
the class's own behaviour. `x`/`y` are refused — the flow places the view, as a layout places
its children — and an unknown attribute, a value that will not convert, a read-only attribute, or
a percent on an attribute with no axis goes to the class's `unsupported` policy. The view owns
its `width`/`height` while the flow owns its `x`/`y`, it never splits
across a line, a taller one grows its line, a size change re-flows the text, and it reads the
surrounding run's text face as provided values. Content is reactive: a tag still present keeps
its view and its state, with only changed attributes rewritten (a tag that gains or loses an
attribute is built again, since what it claims is settled at build), and `key='…'` fixes that
identity when the order moves. Markup carries no expressions, so a live value is either
concatenated into the content (with `escapeHtml` around every interpolated value) or derived
inside the class from an identity the content names.

### rules

- Placement belongs to the flow, so a tag may not set `x` or `y`.
  > says: the text flow places an inline view — 'x' is not yours to set here
  > probe: class Chip [ width = 10, height = 10 ]\nApp [ tagViews = { { Chip: Chip } }, HTMLText [ unsupported = error, html = "a <Chip x='4'/> b" ] ]
- A tag names attributes the class actually has; anything else goes to `unsupported`.
  > says: Chip has no attribute 'nope'
  > probe: class Chip [ width = 10, height = 10 ]\nApp [ tagViews = { { Chip: Chip } }, HTMLText [ unsupported = error, html = "a <Chip nope='1'/> b" ] ]
- An inline view is self-closing: a tag with content between it and a closing tag is not one.
  > says: is an inline view, and an inline view must be self-closing
  > probe: class Chip [ width = 10, height = 10 ]\nApp [ tagViews = { { Chip: Chip } }, HTMLText [ unsupported = error, html = "a <Chip>hi</Chip> b" ] ]
- A percent needs an axis to resolve against, so it belongs on a width or a height.
  > says: no axis to resolve a percent against
  > probe: class Chip [ pad: Length = 4, width = 10, height = 10 ]\nApp [ tagViews = { { Chip: Chip } }, HTMLText [ unsupported = error, html = "a <Chip pad='50%'/> b" ] ]
- A read-only attribute is computed from its declaration, so no tag may set it.
  > says: is read-only
  > probe: class Chip [ width = 10, height = 10 ]\nApp [ tagViews = { { Chip: Chip } }, HTMLText [ unsupported = error, html = "a <Chip hovered='true'/> b" ] ]

### related

forms: instance, class, style
classes: RichText, HTMLText, Markdown
guide: 12-text · Text and fonts

## set

name: name = value
group: Members
family: member
spec: §3 Members and scope
terms: set an attribute, assignment, attribute value, equals, bare value
syntax:
    name = literal
    name = { expression }
    name = :path
usage: form-set

Sets an attribute the class already has. The right-hand side is one of three things,
and the spelling says which: a **bare literal** (a number, a percent, a color, a string, a
keyword — set once), a **`{ }` constraint** (TypeScript that stays true), or a **`:path`**
read from bound data. A bare `[ … ]` list fills an array-typed attribute.

One family of names may be set on a node that does not declare them: the built-in
**provided values** — the text face (`fontSize`, `fontFamily`, `fontWeight`, `textColor`,
`letterSpacing`), `theme`, `iconSize`, and the rich-text attributes. Setting one on a container
*provides* it to every descendant that reads it (see `provided`).

A set attribute with a `{ }` is **owned by its constraint**: the runtime keeps it current, and a direct
write to it is refused with a message naming the fix — derived state is never assigned;
change its inputs. In a handler, `name = value` is the setter: the write lands when the
handler returns, together with every other write it made, in one settle.

### rules

- The attribute must exist on the class — to introduce a new one, declare it with a type.
  > says: App has no attribute 'widht' — did you mean 'width'?
  > probe: App [ widht = 10 ]
- A bare value must be of the attribute's kind; the message names the vocabulary it takes.
  > says: App.width expects a Length (a number of pixels, a percent like 50%, or the position literals center | end on x/y), got the string "ten"
  > probe: App [ width = "ten" ]
- A `script { }` constant is not a bare literal — reach it through braces.
  > says: got 'W' — write { W } to read it in a constraint
  > probe: script { const W = 10 }\nApp [ width = W ]
- A list belongs to an array-typed attribute; a scalar one refuses it.
  > says: got the list […, …]
  > probe: App [ width = [1, 2] ]

### related

forms: declare, constraint, datapath, literals
classes: View
guide: 02-notation · Notation, 03-constraints · Constraints

## declare

name: name: Type = value
group: Members
family: member
spec: §3 Members and scope
terms: declare an attribute, new attribute, reactive attribute, colon type, typed attribute
syntax:
    name: Type = value
    name: Type                                 // no default: undefined until written
    rows: Row[] = []
    panel: Menu? = null                         // a class — the attribute holds an instance
usage: form-declare

Declares a new reactive attribute — the way state enters a program. The type is a
TypeScript type, the same vocabulary a signature uses: TypeScript's built-ins (`number`,
`string`, `Map<string, Row>`), Declare's own (`Color`, `Length`, `Radius`), a class, a
declared schema, a literal union (`"open" | "closed"`), an array, a tuple, or a function
type. The default is a bare literal or a `{ }` expression.

A declaration's `{ }` default is only a **formula**: reading it inlines the
expression, and an assignment simply replaces it — the right tool for a value you may take
over later, which is how `TextInput.initial` differs from its read-only `text = { … }` twin.
Compare `set`: a set attribute is owned by its `{ }` and refuses assignment.

### rules

- A declaration carries a type; the colon is not optional.
  > says: expected a type or class name, got '='
  > probe: App [ other: = 1 ]
- The type must be one the program can name; the message says where types come from.
  > says: unknown type 'Widget' in 'Widget?' — a declared type is TypeScript's
  > probe: App [ x2: Widget? = null ]
- An attribute the class already has is set, not declared again.
  > says: App already has an attribute 'width' — a declaration introduces a new one; write 'width = …' to set the existing one
  > probe: App [ width: number = 10 ]
- A built-in read-only intrinsic (`hovered`, `pressed`, `dark`, …) is computed for you and cannot be shadowed by a declaration.
  > says: 'hovered' is a built-in read-only intrinsic of App — it is computed for you; choose another name for your derived value
  > probe: App [ hovered: boolean = false ]

### related

forms: set, constraint, schema, method
classes: View, TextInput
guide: 03-constraints · Constraints, 04-structure · Program structure

## child

name: name: Type [ … ]
group: Members
family: member
spec: §3 Members and scope
terms: child, named child, anonymous child, nested view, subview
syntax:
    name: Type [ members ]
    Type [ members ]                           // anonymous
usage: form-child

A child is a member that is itself an instance. Named, it is reachable from its siblings and
its class as `name`; anonymous, it is placed and painted but never addressed. Children paint
in declaration order — later siblings on top; there is no z-index — and a parent with a
`layout:` member arranges them, while one without positions them by their own `x`/`y`.

A child is also how anything that is not a view joins the tree: a `Dataset`, a `Spring`, a
`KeyListener` or `Focus` service, a stream. A source of events is a child, so it lives and dies with
the node that declares it; there is nothing to subscribe to and nothing to unregister.

### rules

- A child may not take an attribute's name — members share one namespace.
  > says: App.width is an attribute — a child may not take an attribute's name
  > probe: App [ width: View [ ] ]
- Two children cannot share a name.
  > says: App.a: 'a' is already a child (first at line 1, col 7) — members share one namespace
  > probe: App [ a: View [ ], a: View [ ] ]
- A child cannot be named after a reserved word.
  > says: 'this' is a reserved word (language §3: this, parent, classroot, app) — a child cannot take its name
  > probe: App [ this: View [ ] ]

### related

forms: instance, scope, declare
classes: View, SimpleLayout, Dataset
guide: 04-structure · Program structure, 06-layout · Size, position and layout

## method

name: name(a: T) -> R { … }
group: Members
family: member
spec: §3 Members and scope
terms: method, function member, call, define a method, method signature
syntax:
    name() { statements }
    name(v: number, c: Menu?) -> string { statements }
usage: form-method

A method is a typed signature, name first, and a statement body. Every parameter carries a
written type — a primitive, a class, an event payload, a function type
(`f: (id: string) -> void`), or an array of one; a `?` after the type says the value may be
absent, and the body must check. Omit `-> R` for a method that returns nothing.

A method runs when called; an attribute stays true. A computed *value* is therefore not a
method but a declaration with a `{ }` default. A constraint that calls a method stays live
through it: every read inside the method is a wired dependency, rebased onto what you passed
— which is the difference between a method and a `script { }` function, whose body the
compiler never reads.

### rules

- Parameters are typed; a bare name has no type.
  > says: parameter 'a' has no type — a signature is typed name-first: 'f(a: number)'
  > probe: App [ f(a) { } ]
- An attribute's value is one expression; statements live in methods.
  > says: an attribute value is one expression, not statements; move the logic into a method and call it (e.g. { classroot.compute() })
  > probe: App [ width = { const w = 10; w } ]

### related

forms: handler, arrow, constraint, script
classes: View, Control
guide: 03-constraints · Constraints, 09-pointer-and-keyboard · Pointer and keyboard

## handler

name: onEvent(e: Payload) { … }
short: onEvent(e) { … }
group: Members
family: member
spec: §3 Members and scope
terms: handler, event handler, onClick, on event, events
syntax:
    onClick() { statements }
    onPointerMove(e: PointerEvent) { statements }
usage: form-handler

A handler is a method named `on` + an event this node fires — `onClick`, `onPointerMove`,
`onInit`, `onKeyDown` — and it is a method in every respect: a subclass's `onInit` replaces
its base's, and reaches it with `super.onInit()` when it wants the base's to run. The payload, when there is one, is typed by the event, and the
compiler names the type when you write the wrong one. Handlers only assign attributes; every
constraint that reads those attributes follows, which is the whole update model. The `on`
prefix is a convention: a method so named that answers no event of its node is an ordinary
method, and the compiler warns, naming the handler when the name is one slip from it.

Nothing bubbles. A handler runs on the node that declares it, for events that node fires;
a parent that wants a child's click declares the handler on the child (or the child calls
up through `parent` or `classroot`). Events from outside the tree come through a member you
declare — a `KeyListener [ onKeyUp(e: KeyEvent) { … } ]` gives a node app-wide keyboard handling.

### rules

- The pointer's handlers are `onPointer…`, one for a mouse and a fingertip alike.
  > says: 'onMouseDown' is 'onPointerDown' here
  > probe: App [ onMouseDown(e: PointerEvent) { } ]
- The payload's type is the event's.
  > says: 'onClick' receives a PointerEvent — write 'onClick(e: PointerEvent)', not 'string'
  > probe: App [ onClick(e: string) { } ]

### related

forms: method, super, set, child
classes: View, KeyListener, Control
guide: 09-pointer-and-keyboard · Pointer and keyboard

## super

name: super.name(…)
group: Members
family: member
spec: §3 Members and scope
terms: super, base method, call the base, override, overriding a method, parent class method, inherited method
syntax:
    name(v: T) { super.name(v) }
    fetch() { log = log + "fetching"; super.fetch() }
usage: form-super

A method a subclass declares replaces the base's method of the same name, handlers included.
`super.name(args)` calls the one it replaced: the nearest method of that name beneath the
body in the `extends` chain. It is an ordinary call, so the body decides where it goes —
before its own work, after it, in the middle, conditionally, or not at all — and passes
whatever arguments it likes. Inside the base's method, `this` is still the instance, so the
base's own calls reach the subclass's overrides, as in any class language. A built-in's own
runtime methods are replaced and reached the same way: `class Fetcher extends DataSource [
fetch() { …; super.fetch() } ]` wraps the DataSource's fetch rather than rewriting it, and the
runtime's own calls to `fetch()` land on the override.

A use site that overrides a class's method (`Stepper [ commit(v: number) { … } ]`) reaches the
class's with `super` the same way. A constraint that calls a method stays live through
`super` too: the base body's reads are wired like the override's.

### rules

- `super` reaches a method up the chain: one written in this program or the library, or the built-in's own runtime method.
  > says: super.go(): no class beneath B extends A declares go()
  > probe: class A [ ]\nclass B extends A [ go() { super.go() } ]\nApp [ B [ ] ]
- A built-in fires its events; a handler has no base body to call.
  > says: no class beneath App declares onInit()
  > probe: App [ onInit() { super.onInit() } ]
- `super` is a call, not a value.
  > says: super is a call up the class chain — write super.name(…)
  > probe: class A [ f() { } ]\nclass B extends A [ f() { const g = super.f } ]\nApp [ B [ ] ]
- A `{ }` value has no base method to reach.
  > says: super is for a method body
  > probe: class A [ f() -> number { return 1 } ]\nclass B extends A [ w: number = { super.f() } ]\nApp [ B [ ] ]

### related

forms: method, handler, extends, class
classes: View, Control
guide: 17-your-own-views · Your own views and drawing

## arrow

name: ->
group: Members
family: operator
spec: §3 Members and scope
terms: ->, return type, method return, arrow in a signature, function type
syntax:
    name(a: T) -> R { … }
    f: (id: string) -> void                   // a function type, in a parameter or a declaration
usage: form-arrow

The return-type marker in a signature, and the arrow of a function type. `quant(v: number)
-> number { … }` returns a number; omit it for a method that returns nothing. In a type
position, `(a: T) -> R` is a function type — a parameter that takes a callback, or a
declared attribute holding one.

It is not a lambda arrow and not a binding operator: inside a `{ }` body or a `script`
block, `=>` is ordinary TypeScript. The language's other arrow, `<->`, is the two-way
binding operator on a text field's value.

### rules

- Parameters in a function type are typed like a method's.
  > says: parameter 'a' has no type — a signature is typed name-first: 'f(a: number)'
  > probe: App [ f(a) { } ]

### related

forms: method, twoway
classes: View
guide: 03-constraints · Constraints

## constraint

name: { … }
group: Values
family: delimiter
spec: §5 Constraints
terms: { }, braces, curly braces, constraint, expression, binding, live value, TypeScript in brackets
syntax:
    name = { expression }
    name: Type = { expression }
usage: form-constraint, form-constraint-deps

Braces hold TypeScript, and as an attribute's value the expression is a **constraint** —
re-evaluated when, and only when, something it reads changes, and kept true from then on. `width = {
parent.width - 40 }` stays true through every resize; nothing subscribes, diffs, or
re-renders. Dependencies are extracted statically by the compiler, which reads *through* the
methods you call — a script function is the one opaque call.

Inside the braces you are in plain TypeScript at full expression strength: ternaries,
template literals, array chains, closures, casts. The bare-value vocabulary stops at the
brace — a color is a string or a number, `"navy"` or `0x000080`, never a bare `navy`; a size
is computed from the parent, not written as a percent. A `:path` may appear inside a body, which is how anything conditional over
replicated data is written.

### rules

- No percentages in braces: read the parent and scale.
  > says: there are no percentages: read the parent and scale, so 100% is { parent.width * 1 }
  > probe: App [ width = { 100% } ]
- No bare `#hex` in braces: a color in TypeScript is a string or a number.
  > says: inside { } a color is a string or a number: write "#336699" (or 0x336699), not a bare #336699
  > probe: App [ fill = { #336699 } ]
- No bare color names in braces either; the message gives the quoted name.
  > says: 'navy' is a named color — inside { } a color is a string or a number: write "navy" (or 0x000080).
  > probe: App [ fill = { navy } ]
- A body is one expression; statements belong in a method.
  > says: an attribute value is one expression, not statements; move the logic into a method and call it (e.g. { classroot.compute() })
  > probe: App [ width = { const w = 10; w } ]
- An attribute may not derive from itself — that is a cycle by construction; derive from a base.
  > says: 'width' reads itself — a { } cannot depend on the attribute it defines; name the base it derives from instead
  > probe: App [ width = { width + 1 } ]
- A bare name must resolve: a member up the enclosing brackets, a parameter, or one of the few globals a body may use.
  > says: cannot resolve 'nothingHere' — not a member of t: Text → App, a parameter, or one of the globals a body may use (Math, JSON, Date, URL, console, …)
  > probe: App [ t: Text [ text = { nothingHere } ] ]
- A constraint cannot notice a script `let` change; hold changing state in an attribute.
  > says: 'n' is mutable state in a script { } block — nothing can notice a module variable change; hold the value in a reactive attribute (declare it on the app) and read that instead
  > probe: script { let n = 1 }\nApp [ w: number = { n } ]
- A script call is opaque: pass values, never a node.
  > says: a script call is opaque: this constraint depends on the VALUES it passes, and a node reference never changes
  > probe: script { function f(v: any) { return 1 } }\nApp [ w: number = { f(this) } ]

### related

forms: set, declare, datapath, script, literals
classes: View, Spring
guide: 03-constraints · Constraints, 02-notation · Notation

## datapath

name: :path
group: Values
family: operator
spec: §7 Data
terms: :path, datapath, colon path, data read, replication, [] suffix, bound data, :@, the record itself, computed key, whole record
syntax:
    text = :title                              // a read, relative to the nearest datapath
    View [ datapath = :rows[], … ]             // [] replicates: one instance per record
    text = { :on ? :title : "—" }              // a read inside a body
    commit(v: boolean) { :done = v }           // a write, in a handler or method
    Text [ datapath = :tags[], text = :@ ]     // :@ — the record itself
    text = { "" + :@[(classroot.field)] }      // [( … )] — a key computed by TypeScript
usage: form-datapath, form-datapath-select

A colon-prefixed path reads from bound data, relative to the nearest enclosing `datapath`.
`datapath` selects a place in a dataset; descendants read fields relative to it; and a path
ending in `[]` **replicates** its node — one instance per record, reconciled by the record's
`id`. This is what replaces `items.map(…)`: a collection of children comes from data, never
from code in the tree.

Between the root and the `[]`, a path may select in the JSONPath subset — `[0]`, `[-1]`,
`[1:4]`, `[*]`, `['quoted key']`. A `:path` in a value is a read. In a handler or method,
`:field = v` (and `+=`, `++`) writes that field of the record the node is attached to,
through the dataset's `set` — a field, a nested field or a non-negative index; a slice,
wildcard or `[]` is refused, and so is an assignment inside a `{ }` value. A text field's
`<->` is the other write, with a draft and validation.

`:@` is the record itself — JSONPath's current node — for a record that is a plain value
(a string in a list of tags) or to hand a whole record to a method. `[( expr )]` is a key
computed by TypeScript, anywhere in a path: `:@[(field)]` reads the field `field` names,
`:rows[(i)].title` the title of the record `i` indexes, and both follow the expression as
well as the data. Plain `[ ]` stays JSONPath; the parentheses mark the computed form, which
needs braces — `text = { :@[(k)] }`. Both are written like any path: `:@[(k)] = v`, and
`:@ = r` replaces the record. Without a schema a path is dynamic: an unresolved read yields
`null` and the bound attribute falls back to its default; with one, every path is checked at
compile time.

### rules

- A computed key is TypeScript, so its path is written in braces.
  > says: a computed key [( … )] is TypeScript, so its path is written in braces
  > probe: App [ d: Dataset { { "r": { "a": 1 } } }, v: View [ datapath = { app.d.value.r }, Text [ text = :@[(k)] ] ] ]
- `[]` replicates and may appear only at the end of a path.
  > says: expected a member name, got '.'
  > probe: App [ d: Dataset { { "rows": [] } }, datapath = { d.value }, View [ datapath = :rows[].x ] ]
- A dataset's literal body is strict JSON — quoted keys, no trailing commas.
  > says: the Dataset body is not valid JSON
  > probe: App [ d: Dataset { { "rows": [1,], } } ]
- A dataset needs data: a literal body, or a derived `contents`.
  > says: a Dataset needs data — a literal JSON body ('d: Dataset { … }'; one the program fills itself starts from its shape's empty form, such as '{ "rows": [] }') or a derived 'contents = { … }'
  > probe: App [ d: Dataset [ ] ]
- A literal is not a place: a cursor points into declared data. Declare the records in a Dataset and point at its `.value`.
  > says: a datapath is a place in declared data, and a literal is in none
  > probe: App [ v: View [ datapath = { { a: 1 } }, Text [ text = :a ] ] ]

### related

forms: twoway, constraint, schema, set
classes: Dataset, DataSource, View
guide: 14-data · Data, 16-collections · Large collections

## identityKey

name: identityKey
group: Values
family: attribute
spec: §7 Data
terms: identityKey, identityKey =, record identity, identity, reconcile, reconciliation, trackBy, track by
syntax:
    View [ datapath = :people[], identityKey = :email ]
usage: form-identity-key

Replication reuses an instance across sorts, filters and edits when it can tell which
record is which. By convention that is the record's `id` field, with nothing declared.
When a collection's identity lives under another name, `identityKey = :field` on the replicated
node names it — a single `:path`, read per record. It is replication metadata, so it is
legal only beside a many-path `datapath`.

### rules

- Only a node that replicates can carry an `identityKey`.
  > says: 'identityKey' is replication metadata — it belongs on a node whose datapath matches many
  > probe: App [ d: Dataset { { "rows": [ { "id": "a" } ] } }, v: View [ datapath = { d.value }, identityKey = :id ] ]
- An `identityKey` is one `:path` to the identity field, never a literal or a many-path.
  > says: identityKey = :field names each record's identity field
  > probe: App [ d: Dataset { { "rows": [ { "id": "a" } ] } }, datapath = { d.value }, View [ datapath = :rows[], identityKey = "id" ] ]

### related

forms: datapath, schema
classes: Dataset, View
guide: 14-data · Data, 16-collections · Large collections

## twoway

name: <->
group: Values
family: operator
spec: §7 Data
terms: <->, two way, two-way binding, bidirectional, double arrow, bind both ways, v-model, bind:value, isPresented
syntax:
    TextInput [ value <-> :title ]
    Checkbox [ checked <-> app.muted ]
    Sheet [ shown <-> app.editing ]                           // an overlay open while the state says
    TextInput [ value <-> { :@[(classroot.field)] } ]       // a field chosen by name
usage: form-twoway

A control's value and a place, kept together: shorthand, lowered at parse, for the pair
`value = { place }` plus `commit(v) { place = v }` — the control shows the place, and the
person's change is written back to it. It works on any class that hands a change back
through `commit(v)`, on whichever attribute that is: `checked` on a checkbox, `value` on a
field, a slider or a `Segmented`, `open` on a `Disclosure`, `selection` on a `Table`, `shown`
on an overlay. While the person is editing, a control shows their change, as with the pair
written out.

The right side is a **place**: a `:path`, resolved against the nearest enclosing `datapath`;
`{ :@[(name)] }` for a field chosen by name; or an attribute, `app.muted` or `classroot.size`.
When the change needs work before it lands — a conversion, a clamp, a save — write the pair
yourself, with that work in `commit`.

### rules

- The right side is a place, not a value.
  > says: binds a PLACE
  > probe: App [ TextInput [ accessibilityLabel = "T", value <-> 3 ] ]
- In braces, only a field chosen by name.
  > says: takes only a field chosen by name
  > probe: App [ s: string = "", TextInput [ accessibilityLabel = "T", value <-> { app.s } ] ]
- There must be data to edit: a `datapath` above the control.
  > says: has no data to edit
  > probe: App [ TextInput [ accessibilityLabel = "T", value <-> :title ] ]
- One place decides where the change goes: the shorthand, or a `commit` of your own.
  > says: already says where the person's change goes
  > probe: App [ s: string = "", TextInput [ accessibilityLabel = "T", value <-> app.s, commit(v: string) { app.s = v } ] ]
- It binds what a class hands back through `commit(v)`, and nothing else.
  > says: has no commit
  > probe: App [ d: Dataset { { "w": 3 } }, View [ datapath = { app.d.value }, width <-> :w ] ]
- It binds the attribute the class hands back — a control's value, an overlay's `shown`.
  > says: TextInput's value is 'value'
  > probe: App [ p: string = "", TextInput [ accessibilityLabel = "T", placeholder <-> app.p ] ]
- The place holds what the control shows: the shorthand converts nothing.
  > says: the shorthand converts nothing
  > probe: App [ n: number = 1, TextInput [ accessibilityLabel = "T", value <-> app.n ] ]

### related

forms: datapath, set
classes: ValueControl, TextInput, Checkbox, Dataset
guide: 08-controls · Controls, 14-data · Data

## constructors

name: Stroke(…) · Shadow(…) · Gradient.linear(…) · VisualFilter.frost(…)
short: builders
group: Values
family: value
spec: §9 Style
terms: Stroke, Shadow, Gradient, Gradient.linear, Gradient.stop, VisualFilter, frost, builder, builders, value constructor, constructor call
syntax:
    fill = Gradient.linear(#F8F8F8, #D8D8D8)   // bare: colors in the bare vocabulary
    fill = { Gradient.linear("180deg", 0xF8F8F8, 0xD8D8D8) }
    stroke = Stroke(1, #B0B0B0)                // drawn inside the box
    stroke = [ Stroke(1, #B0B0B0), null, Stroke(1, #B0B0B0), null ]   // per side, top first
    shadow = Shadow(0, 4, 12, #00000033)       // dx, dy, blur, color
    backdrop = VisualFilter.frost(26, 1.5)     // blur, saturate
usage: form-constructors

The builders make the composite values decoration attributes take, each on its type: a
`Stroke`, a `Shadow`, a gradient (`Gradient.linear`, `.radial`, `.conic`, and `Gradient.stop`
for a stop), a filter or a frosted backdrop (`VisualFilter.blur`, `VisualFilter.frost`, …).
They are the only call forms a bare value admits, and each has one shape — the message names
it when the call is wrong. Inside a `{ }` the same calls are ordinary, with colors written as
numbers. A stroke is drawn **inside** the box, so it never enlarges the layout; a shadow
is cast outside it, escaping any clip, as a CSS box-shadow does. A `stroke` attribute also takes
**four** of them — `[top, right, bottom, left]`, clockwise from the top, `null` for a bare
side — which is the one-or-four shape `cornerRadius` and `padding` share. All three take
either form from a `{ }` constraint as readily as from a literal, which is how a border in a
theme token is written: `stroke = { [ Stroke(1, provided("theme").line), null,
Stroke(1, provided("theme").line), null ] }` rules a row top and bottom.

### rules

- A fill takes a color, a gradient, or null; an unknown call is not a fill.
  > says: got 'plaid(…)' (not a fill builder)
  > probe: App [ fill = plaid(1) ]
- Each builder has one arity; a short call is refused with the shape.
  > says: App.stroke expects a Stroke on all four sides (Stroke(width, color), drawn inside the box), four of them — [top, right, bottom, left] clockwise from the top, null for a bare side — or null for no border at all, got 'Stroke(…)'
  > probe: App [ stroke = Stroke(1) ]

### related

forms: literals, set, constraint
classes: View
guide: 11-paint-and-themes · Paint and themes

## literals

name: 12 · 50% · center · navy · #336699 · "text" · true
short: literals
group: Values
family: value
spec: §2 Two delimiters
terms: literal, literals, bare value, percent, named color, hex color, string literal, keyword literal, enum token
syntax:
    width = 240                                // a number
    width = 100%                               // a percent, of the parent
    x = center                                 // a position literal, on x/y
    fill = navy                                // a named color
    fill = #336699                             // a hex color; #RRGGBBAA carries alpha
    text = "one line"                          // a string ends at its line
    text = """
        several lines
        """                                    // a block string
    axis = y                                   // an enum token
usage: form-literals

The bare-value vocabulary the compiler owns: numbers, percents, the position literals
`center` and `end`, colors by name or hex, strings, booleans, `null`, and the enum tokens
each attribute names. A bare literal is the value itself, set once. Inside `{ }` none of this
exists — there you are in TypeScript, where a color is `"#336699"` or `0x336699` and a size is
arithmetic on the parent.

A `"…"` string ends at its line; long text is a `"""` block. An 8-digit `0x` literal is an
alpha color, never a number — which is why `#RRGGBBAA` and `0xRRGGBBAA` mean the same thing
and a Length refuses it.

### rules

- An enum attribute takes one of its tokens; the message lists them.
  > says: SimpleLayout.axis expects a LayoutAxis (one of x | y), got 'z'
  > probe: App [ v: View [ layout: SimpleLayout [ axis = z ] ] ]
- An 8-digit 0x is an alpha color, not a number.
  > says: an 8-digit 0x is an alpha color, not a number — write a number in decimal
  > probe: App [ width = 0x11223344 ]
- A quoted string ends at its line.
  > says: a quoted string ends at its line — for multi-line text use a """…""" block, or \n for a literal newline
  > probe: App [ t: Text [ text = "a\nb" ] ]

### related

forms: set, constraint, constructors
classes: View, Text
guide: 02-notation · Notation, 11-paint-and-themes · Paint and themes

## scope

name: this · parent · classroot · app
short: scope nouns
group: Scope
family: noun
spec: §3 Members and scope
terms: this, parent, classroot, app, scope noun, scope nouns, nouns, root, children, reserved names
syntax:
    this.width                                 // the node the code is written on
    parent.width                               // its parent
    classroot.label                            // the instance of the class being defined
    app.theme                                  // the running application
usage: form-scope

A bare name resolves outward through the enclosing brackets, innermost first — the brackets
are the scope exactly as they are the tree — and the compiler rewrites the read to an
explicit path at compile time. Four reserved words say it explicitly: **`this`**, the node
the code is written on; **`parent`**; **`classroot`**, the instance of the class being
defined, from any depth inside it; and **`app`**, the running application, from anywhere.

Built-ins never resolve outward: every view carries `width`, so a bare `width` is always
*this* node's. `classroot` is legal only inside a `class` body. One structural member every
View carries, `children`, is reserved as well.

### rules

- `classroot` names the root of a class you define; it has no meaning on the App.
  > says: 'classroot' is the root of a class you define — valid only inside a class body. This code is in the App, not a class. Reach values here by a bare name, 'this', or 'app'.
  > probe: App [ t: Text [ text = { classroot.name } ] ]
- A reserved word cannot name a child.
  > says: 'app' is a reserved word (language §3: this, parent, classroot, app) — a child cannot take its name
  > probe: App [ app: View [ ] ]
- A reserved word cannot be declared.
  > says: 'parent' is a reserved word (language §3: this, parent, classroot, app) — it cannot be declared
  > probe: App [ parent: number = 1 ]
- A bare name must resolve up the enclosing brackets.
  > says: cannot resolve 'nothingHere' — not a member of t: Text → App
  > probe: App [ t: Text [ text = { nothingHere } ] ]

### related

forms: class, constraint, child
classes: App, View, Node
guide: 04-structure · Program structure

## include

name: include
group: Top level
family: declaration
spec: §4 Composition
terms: include, include another file, split a program, multiple files, import a file
syntax:
    include [ "path.declare" ]
    include [ "a.declare", "b.declare" ]
usage: form-include

Merges another file's **top-level declarations** — its classes, scripts, styles, themes,
schemas — into this program, once, however many times it is named. It is not a
module system: there are no exports, no namespacing, and no root instance comes across.
Everything merges into one program, and a class in an included file may extend one declared
here.

The path resolves relative to the including file. The standard library needs no include —
its classes are auto-included by name — but a library file may be included explicitly,
as the library's own files include each other.

### rules

- The file must exist, relative to the including one.
  > says: cannot find include "nope.declare"
  > probe: include [ "nope.declare" ]\nApp [ ]
- A path is a quoted string.
  > says: an include path is a quoted string
  > probe: include [ nope ]\nApp [ ]

### related

forms: class, use, script
classes: App
guide: 04-structure · Program structure, 05-run-and-check · Running and checking a program

## use

name: use
group: Top level
family: declaration
spec: §4 Composition
terms: use, use directive, keep a component, tree shaking, constructed by name, createView
syntax:
    use [ Name, Other ]
usage: form-use

Keeps classes the production build would otherwise drop. The build tree-shakes anything
no tag instantiates; a class your code constructs **by name** at runtime —
`app.createView("Badge")`, an icon named by a string in a control's `iconLeft` — is mentioned
nowhere in the tree, so it would be removed. `use` says it is still needed.

The symptom without it is a class that works in dev, where everything is present, and
is missing from the built app. A menu's `kind` or `icon` record field, an `IconHost`'s
`kind`, and every `createView` call are the places to look.

### rules

- An entry names a built-in or a declared or included class.
  > says: use [ Nope ]: unknown class 'Nope' — a use entry names a built-in or a declared/included class
  > probe: use [ Nope ]\nApp [ ]

### related

forms: class, include
classes: IconHost, Menu, View
guide: 17-your-own-views · Your own views and drawing

## ship

name: ship
group: Top level
family: declaration
spec: §4 Composition
terms: ship, ship block, package, production build, self-contained, islands, files, compiler at run time, inspector in production, declarec
syntax:
    ship [ islands = ["name", "../../other/other"] ]
    ship [ files = ["../../docs/model.json", "app.declare"] ]
    ship [ compiler = true, inspector = true ]
usage: form-ship

States what a **self-contained package** of this program must carry beyond what its source
names. A production build (`declarec`) reads the block; the dev server and the static site,
which carry every source and a compiler, read none of it. Each member is a fact about the
program, never a build option:

- `islands` — the programs an `AppIsland` may mount when its `program` is *computed*
  (`program = { app.current }`), spelled as `program` spells them. Each is compiled ahead and
  shipped beside the app with everything it would carry alone — its data, its own islands,
  its own `ship` block — once, however many hosts name it. A literal `program = "name"`
  needs no entry.
- `files` — what the program reads that no literal names, or that lives outside its folder:
  a docs model two levels up, its own source for a viewer. Each is copied into the package and
  served from there; the program's paths are untouched. A `.declare` source ships with its
  highlighted reader form too, so a viewer in the package reads it as on the site. A literal `url = "data.json"` beside
  the program needs no entry.
- `compiler = true` — the program compiles source at run time (live editing, programs typed
  in). The package carries the compiler and the library's source; otherwise it carries
  neither, and an island naming an unbuilt program is a reported error.
- `inspector = true` — the program answers questions about itself in production: the
  Inspector (compiled ahead), the `__declare` bridge, source positions, and error prose all
  ship. It does not imply the compiler.

The block may appear before or after the root, and an included class may carry its own —
a help panel that reads the docs model says so where it lives — and the program's merged
block is the union.

### rules

- A member is one of the four.
  > says: ship has no member 'island' — islands, files, compiler, or inspector
  > probe: ship [ island = [ "x" ] ]\nApp [ ]
- `islands` and `files` are lists of quoted paths.
  > says: ship's islands is a list of quoted paths
  > probe: ship [ islands = "x" ]\nApp [ ]
- An entry is a name in quotes, never bare.
  > says: a ship files entry is a path in quotes, relative to the program
  > probe: ship [ files = [ model ] ]\nApp [ ]
- `compiler` and `inspector` are true or false.
  > says: ship's compiler is true or false
  > probe: ship [ compiler = yes ]\nApp [ ]
- Each member is named once.
  > says: ship names 'compiler' twice
  > probe: ship [ compiler = true, compiler = false ]\nApp [ ]

### related

forms: use, include
classes: AppIsland, DataSource
guide: 25-embedding · Embedding, 26-packaging · Packaging for production

## defaultFlags

name: defaultFlags
group: Top level
family: declaration
spec: §4 Composition
terms: defaultFlags, flags, default flags, renderer, canvas, kernel, crawler, render
syntax:
    defaultFlags [ render = canvas ]
    defaultFlags [ kernel = js, crawler = true ]
usage: none

The program's own defaults for the platform's flags, the same ones a request names in its
URL (`?render=canvas`) and `declarec` takes (`--render=canvas`), with the same values. A flag the request
or the command names wins; one it leaves out, the program's block decides; one neither names
takes the platform's default.

- `render` — `dom`, `canvas` or, experimentally, `gpu`: the renderer a browser runs the program on. A program whose
  screen is all drawing, redrawn every frame — a game — can run smoother as one canvas.
- `kernel` — `wasm` or `js`: the reactive kernel a production build carries.
- `crawler` — `true` or `false`: whether a production build, or a run page on the dev server,
  embeds the program's crawled content for readers that don't run it.
- `accessibility` — `true` or `false`: whether the program carries its accessibility layer —
  what screen readers are given, the accessibility warnings, reduced motion. A game drawn
  every frame, with nothing a screen reader could use, sets it false and pays nothing for it.

The block is read before the program runs, so it says nothing about how the program behaves,
and the program runs the same whichever values a host uses. A program running as another's
`AppIsland` takes the outer program's renderer and kernel, and the Mac host runs its own.

A program has at most one block. It may sit in any of the program's files, before or after
the root.

### rules

- A member is one of the platform's flags.
  > says: defaultFlags has no member 'density' — render, crawler, kernel, accessibility, lint, devices
  > probe: defaultFlags [ density = 1 ]\nApp [ ]
- A value is one of its member's words.
  > says: defaultFlags' render is dom, canvas or gpu
  > probe: defaultFlags [ render = mac ]\nApp [ ]
- Each member is named once.
  > says: defaultFlags names 'render' twice
  > probe: defaultFlags [ render = dom, render = canvas ]\nApp [ ]
- A program has one block.
  > says: a program has one defaultFlags block, and this is a second
  > probe: defaultFlags [ render = dom ]\ndefaultFlags [ kernel = js ]\nApp [ ]

### related

forms: ship
classes: AppIsland
guide: 24-renderers · Renderers and hosts, 26-packaging · Packaging for production

## declareVersion

name: declareVersion
group: Top level
family: declaration
spec: §4 Composition
terms: declareVersion, version, release, written for, migrate, migration, declare-changes
syntax:
    declareVersion [ "0.6.0" ]
usage: none

The release of Declare a file was written for. No program needs it: `npx declare-changes
--done` writes it, first in the file, once a program has been moved to a release, so the next
release's list of changes starts from there. The main file's line is the program's.

The compiler reads it. A program written for a release newer than the compiler is an error; one
written for an older release compiles, with a one-line note naming `npx declare-changes`. A
release is compared as far as it is written: `"0.6"` is current under any 0.6 release. Three
parts or more name one release exactly: `"0.6.4"` is older than `0.6.4.1`, a step after it.

### rules

- The release is written in quotes.
  > says: declareVersion names a release in quotes
  > probe: declareVersion [ 0.6 ]\nApp [ ]
- A file says it once.
  > says: a file says once which release it was written for
  > probe: declareVersion [ "0.6" ]\ndeclareVersion [ "0.6" ]\nApp [ ]

### related

forms: include, defaultFlags
guide: 04-structure · Program structure

## script

name: script
group: Top level
family: declaration
spec: §4 Composition
terms: script, script block, typescript block, helper function, plain typescript, import
syntax:
    script { … }                               // inline TypeScript
    script [ "file.ts" ]                       // the same, from a file
usage: form-script

A top-level block of plain TypeScript, wholly outside the reactive system: pure
functions of their arguments (date arithmetic, formatting, parsing), stateful helpers,
whole libraries. A program may hold any number of blocks,
inline and files mixed; they share one scope in source order. A file is written
module-style (`export` allowed); an inline block refuses `export`, since its top-level names
are already visible to every `{ }`. A block may `import` ES modules — a relative file, or an
npm package by bare specifier — bundled at compile by a Node host (the dev server, `declarec`,
`verify`); the in-browser compile refuses imports by name.

A constraint may call into script, **opaquely**: it depends on the values it passes, never on
what the function does inside. So pass values, not nodes, and hold state that changes in an
attribute — nothing notices a script `let` change. This is where arithmetic, formatting, and imported
JavaScript live, so the tree stays about the tree.

What does **not** belong here is anything the program's look or model depends on. A
color, a font list or a size used in more than one place is a theme token read with
`provided("theme")`, a `style`, or an attribute — a script constant cannot be themed,
switched for dark mode, or read by `explain`. A derivation over the app's data — an
order's total, a running balance — is a **method** on the node that holds the data. The compiler
reads through a method, so its dependencies are known and `explain` can show them; it
cannot see inside a script function, and its results arrive untyped.

### rules

- `export` has no meaning in an inline block.
  > says: 'export' has no meaning in a script { } block — drop the keyword; a top-level name here is already visible to every { } in the program
  > probe: script { export const x = 1 }\nApp [ ]
- A script `let` is not reactive state; a constraint reading it is refused.
  > says: 'n' is mutable state in a script { } block — nothing can notice a module variable change
  > probe: script { let n = 1 }\nApp [ w: number = { n } ]
- A body may not write a script variable — each body holds a copy, so the write lands nowhere.
  > says: 'n' is a script { } variable — a { } body holds a copy of it, so a write lands nowhere (and throws at runtime). State that changes is an attribute
  > probe: script { let n = 1 }\nApp [ onClick() { n = 2 } ]
- A script constant is not a bare literal; reach it through braces.
  > says: got 'W' — write { W } to read it in a constraint
  > probe: script { const W = 10 }\nApp [ width = W ]

### related

forms: constraint, method, include
classes: App
guide: 03-constraints · Constraints, 04-structure · Program structure

## font

name: font
group: Top level
family: declaration
spec: §9 Style
terms: font, declare a font, web font, font family, typeface, font face
syntax:
    brand: Font [ FontFace [ source = "brand-400.woff2" ], FontFace [ source = "brand-700.woff2", weight = bold ] ]
    ui: Font [ family = "Helvetica Neue" ]
    fontFamily = { [app.brand, "sans-serif"] }
usage: form-font

A typeface is an **object in the tree**, not a top-level declaration: a `Font` with `FontFace`
children, usually on the App, or a `Font [ family = "…" ]` with no faces for a system font.
A family attribute holds it — `fontFamily = { app.brand }`, or a list in a `{ }`,
`{ [app.brand, "sans-serif"] }` — so switching fonts is an assignment. `loaded` and
`failed` are the font's facts; `wait` and `late` say what loading is worth. A FontFace's
`weight` is a keyword, a number 1–1000, or `range(lo, hi)` for a variable font file. See
the `Font` and `FontFace` classes.

### rules

- `font Name [ … ]` is not a top-level declaration — a font is an object in the tree.
  > says: 'font Body [ … ]' is not a top-level declaration — a font is an object in the tree
  > probe: font Body [ family = "Helvetica" ]\nApp [ ]
- A font name where a family goes is not a family — name the object in a `{ }`.
  > says: 'Nope' is not a family — a font is an object in the tree
  > probe: App [ fontFamily = [Nope, "system-ui"] ]
- A FontFace weight is a keyword, a whole number 1–1000, or range(lo, hi) with lo < hi.
  > says: a numeric weight is a whole number 1–1000, not 1200
  > probe: App [ f: Font [ FontFace [ source = "f.woff2", weight = 1200 ] ] ]
- A FontFace lives inside a Font, and a Font holds FontFace children only.
  > says: a FontFace belongs inside a Font
  > probe: App [ FontFace [ source = "x.woff2" ] ]

### related

forms: style, theme
classes: Font, FontFace, Text
guide: 12-text · Text and fonts, 11-paint-and-themes · Paint and themes

## style

name: style
group: Top level
family: declaration
spec: §9 Style
terms: style, style block, named style, reusable style, style bundle, span class, styled run
syntax:
    style Keyword [ textColor = #C678DD, fontWeight = bold ]
    HTMLText [ html = "<span class='Keyword'>class</span>" ]     // a run wears the bundle by name
    d.fillText("class", 0, 20, Keyword)                          // so does a drawn run
usage: form-style

A named **record of text attributes** — the style of a run of text that has no view of its
own. `<span class='Keyword'>` inside `HTMLText` or `Markdown` wears it, and a drawing's
`d.fillText` / `d.strokeText` and `measureText` take it. Its name is a value in any `{ }`,
typed by the fields it sets (`Keyword.textColor`).

Like a theme record, a bundle holds **literal values only**: it has no place in the tree, so
nothing in it can depend on where it is used. A look that should follow something — the
theme, dark mode — is written where it is used: a `textStyles = { … }` map on the rich text,
or a spread in a drawing, `{ ...Keyword, textColor: provided("theme").accent }`. Top-level
declared names are capitalized by convention.

For whole views there is no bundle: reuse a look by **subclassing** (`class Tile [ … ]`,
or `class Tile extends Card [ … ]`), and provide values downward with `theme` and the face attributes.

### rules

- A bundle sets text attributes; a name `Text` does not declare is refused.
  > says: style Keyword sets 'frob', which Text does not declare
  > probe: style Keyword [ frob = 1 ]\nApp [ ]
- A bundle holds attribute sets only — no children, methods, or declarations.
  > says: style Keyword: a bundle has no children — attribute sets only
  > probe: style Keyword [ View [ ] ]\nApp [ ]
- A bundle's fields are literal values — a `{ }` field is written where it is used instead.
  > says: style Keyword.textColor: a style holds literal values only
  > probe: style Keyword [ textColor = { provided("theme").accent } ]\nApp [ ]
- Its name shares one namespace with classes, themes, and fonts.
  > says: there is already a class, theme, style, or font named 'Keyword'
  > probe: style Keyword [ textColor = #336699 ]\nclass Keyword [ ]\nApp [ ]

### related

forms: theme, provided, font
classes: HTMLText, Markdown
guide: 12-text · Text and fonts, 11-paint-and-themes · Paint and themes

## theme

name: theme
group: Top level
family: declaration
spec: §9 Style
terms: theme, tokens, design tokens, theming, skin, reskin, dark mode, preset, token record
syntax:
    theme Brand [ accent = #CC3333, surface = #FFF7F5 ]     // a named token record
    App [ theme = Brand ]                                    // PROVIDE it — a plain set, no keyword
    fill = { provided("theme").surface }                     // READ a token anywhere below
    theme = { { ...provided("theme"), accent: 0xCC3333 } }   // a descendant provides a modified one
usage: form-theme

A theme is a **named record of tokens** — colours, sizes, decorations — declared at the top
level like a class or a schema. Token names are free; values are plain literals, value
constructors, or lists of them. The library ships presets in scope by name (`SanFrancisco`, `Cupertino`,
`MountainView`, `Redmond`, each with a `…Dark` companion), and `theme Brand [ … ]` declares
your own.

Providing and reading are the two halves of **provided values**. `theme = Brand` on the App
provides the record to the whole tree — a plain set, no keyword. `provided("theme").accent`
reads a token from the nearest provider; the standard library reads it *for* you (a `Button`
styles off `provided("theme")` inside `Control`), so an app that only sets `theme` never
writes the read. Because `theme` is an ordinary reactive value, dark mode is one expression
— `theme = { app.systemDark ? BrandDark : Brand }` — and a subtree re-skins partially by providing
a spread copy lower down. The library reads specific token names, so build a theme from a
preset rather than an empty record.

### rules

- A theme named at a use site must be a preset or one the program declares.
  > says: no theme named 'Nope' — declared themes:
  > probe: App [ theme = Nope ]
- A token record holds tokens only — no children, methods, or declarations.
  > says: theme T: a token record has no children
  > probe: theme T [ View [ ] ]\nApp [ ]
- A token is a plain value, a value constructor, or a list of them — never a datapath.
  > says: theme T.accent: a token is a number, string, boolean, color, a value constructor (gradient/stroke/shadow/frost), or a list of them — got the datapath :x
  > probe: theme T [ accent = :x ]\nApp [ ]
- Its name shares one namespace with classes, styles, and fonts.
  > says: there is already a class, theme, style, or font named 'T'
  > probe: theme T [ accent = #336699 ]\nclass T [ ]\nApp [ ]

### related

forms: provided, style, set
classes: Control, App
guide: 11-paint-and-themes · Paint and themes

## provided

name: provided("name")
short: provided()
group: Values
family: read
spec: §9 Style
terms: provided, provided value, provided values, provide, provision, context, inherited value, ancestor value, cascade
syntax:
    provided("name")                           // the nearest ancestor's value under name
    provided("name", default)                  // … or the default when no ancestor provides one
    density: number = 2                        // PROVIDE: declare a typed value on an ancestor
    fontSize = 13                              // a built-in provided name is set bare on any container
usage: form-provided

The one explicit **up-the-tree read**: `provided("name")` is the value the nearest ancestor
makes available under that name — bare in `[ ]` like `Stroke(…)`, or a call in `{ }`.
*Providing* is just holding a value: declare a typed attribute on an ancestor
(`density: number = 2`) and every descendant may read it; the built-in provided names —
the text face, `theme`, `iconSize`, the rich-text attributes — need no declaration at all, so
`fontSize = 13` on a container provides it to every `Text` beneath. A value set locally
always outranks a provided one.

It is explicit on purpose: the read reaches past this node, and a non-local dependency is
worth showing. You rarely write it — `Text` and the library widgets read the face and theme
values for you; you write it where your own code wants a value from above. A read that
finds no provider falls to its default, else fails at boot naming the value.

### rules

- A read with no provider and no default fails at boot, naming the value.
  > says: provided("nothing"): no ancestor provides 'nothing', and this read declares no default
  > probe: App [ Text [ text = { "" + provided("nothing") } ] ]
- A provision is a value or a { }, never a datapath.
  > says: App.fontSize = :x: a provided value is a plain value or a { }, not a datapath
  > probe: App [ fontSize = :x ]
- A provided value of your own is introduced with a type; a bare unknown name is a typo, not a provision.
  > says: App has no attribute 'accent'
  > probe: App [ accent = #CC3333 ]

### related

forms: theme, declare, set, scope
classes: Text, Control, Icon
guide: 11-paint-and-themes · Paint and themes, 17-your-own-views · Your own views and drawing

## schema

name: schema
group: Top level
family: declaration
spec: §7 Data
terms: schema, declare a schema, data shape, typed data, record type, schema declaration
syntax:
    schema Task [ id: string, done: boolean, status: "open" | "closed", note?: string ]
    d: DataSource [ url = "tasks.json", schema = [ tasks[]: Task ] ]
    sel: Task? = null                           // the name in any type position
usage: form-schema

A named data shape, declared at the top level like a class, and a **type** in the one type
system: use the name in any type position — a declared attribute, a parameter, a return, a
field of another schema — and declare a dataset's document with it. The dataset's `.value`
is then typed, so a misspelled field dies at compile time; the runtime enforces the same
declaration at every boundary — arrival, the literal body, and the mutation verbs — so
malformed data yields `.failed` rather than `undefined` three steps downstream.

Field markers: `[]` for an array, `?` for optional. Field types are `string`, `number`,
`boolean`, `Color` (a number, or the `"#RRGGBB"` string data carries), `any`, a literal union of strings or numbers, another schema's name, or a nested
`[ … ]`. Extra keys always pass — a schema declares what the program relies on, not
everything the document carries.

### rules

- A field's type is one of the shape vocabulary; an unknown name is refused with the list.
  > says: 'a: Widget' names no schema — declared schemas: T (a field's type is string | number | boolean | any, a schema name, a literal union, or a nested [ … ])
  > probe: schema T [ a: Widget ]\nApp [ ]
- One schema per name.
  > says: schema 'T' is declared twice
  > probe: schema T [ a: string ]\nschema T [ b: string ]\nApp [ ]
- A field carries a type after its markers.
  > says: expected a shape field's type — string | number | boolean | any, a schema name, a literal union, or a nested [ … ], got ']'
  > probe: schema T [ a?: ]\nApp [ ]

### related

forms: datapath, declare, twoway
classes: Dataset, DataSource
guide: 15-schemas · Typed data: schemas, 14-data · Data
