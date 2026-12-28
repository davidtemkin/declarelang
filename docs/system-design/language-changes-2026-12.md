# Changes to the base language, December 2026 — for review

What changed in what a program means or does, with the reason for each. Bug fixes that restore
documented behaviour are listed where a program could have depended on the fault.

## A rule that is taken down takes its error with it

`reactive.ts` (`disposeEngineRule`, `Constraint.dispose`). A view leaving through `exists` may run
its formulas once more, on the values it is leaving because of, before the settle's close takes it
down: a Text under `exists = { app.rec != null }` reads `app.rec.title` with `rec` already null. The
throw was reported, and `settle()` threw. An error is a rule's last run's (2026-12-18), and a rule
taken down in the settle it threw in has none: it is not reported.

Not changed: when a State applies. It applies at the settle's close, on settled values, and that
is what keeps a view from being built on half-settled values or discarded by a gate that lands
false for a moment within a settle. Applying a gated State as its gate lands was built on
2026-12-19 (approved that day) and taken out the same day: an independent review showed a view
arriving through `exists` built on values from before the change (its first formulas threw, its
`onInit` read stale values), a gate reading a size that passes through an intermediate value
discarding a text field with what was typed in it, and a State's base value lost when its gate was
run for a handler's read. A formula in a leaving view that does not throw but gives a value its
attribute cannot use (a color that is not one) is never painted: the view is gone before the host
write.

## Files and paths: the app folder, `ResourcePath(path, true)`, a tenant's own folder

How a program names files, as built on 2026-12-19 (DT's design).

**The rules.**

1. A path is a string, relative to the APP FOLDER, the folder of the file that declares the App,
   wherever it is written: in any source file of the app, written out, built from parts or read
   from data. `../` reaches outside; a full address is used as written. No string means anything
   because of how it starts: `./x` is `x`, as in any relative address. Unchanged, and now true of
   every path: an `EventStream`'s and a `Socket`'s `url`, and the address `openURL` and
   `openWindow` are given, resolved against the page before.
2. `ResourcePath` is an attribute type: `string` with a mark, in `ResourcePath[]` and
   `ResourcePath?` too. Marked: `source` on `Image`, `Video`, `Audio`, `DOMIsland` and `FontFace`;
   `DataSource.url`; `AppIsland.program`; `link`. A class marks an attribute of its own. A plain
   string is a valid `ResourcePath`, and an app's own code writes nothing else.
3. `ResourcePath(path, relativeToFile = false)` is a function. With `true`, the path is relative
   to the folder of the SOURCE FILE THE CALL IS WRITTEN IN, and the answer is an ordinary string:
   the path that names that file from the app folder (a library path in a library file). With
   `false`, or one argument, it is `path`. A full, root-relative or `data:` address is returned as
   written. It works wherever it is written: a bare value (`source = ResourcePath("badge/star.png",
   true)`), a `{ }`, a FontFace's `source` list and inside `url(…)`, a State's override and a State
   class's own body, a method or handler, a `script { }` block's function, a declaration's default.
   Not in a script FILE (`script [ "charts.js" ]`): that is normally another project's
   JavaScript, used unmodified, and the compiler does not read it for this. Such script is
   handed the path by the Declare code that uses it
   (`{ charts.load(ResourcePath("data/shapes.json", true)) }`).
   Where a class is used, a call is in the user's file. The second argument may be any boolean.
4. Nothing is an error but a bare call whose arguments are not literals (a bare value is a
   literal; a computed path is a `{ }` value). Two warnings: a plain path in a `ResourcePath`
   value in a source file outside the app folder (`DECLARE4046`); a call that names no file (`DECLARE4048`, where the compile's host can see
   files — the dev server, `declarec`, `verify` — and not for a `url` or a `link`, which may name
   an endpoint or a routed page).
5. A program in an `AppIsland` is written as if it ran alone: its paths, data included, resolve in
   its own program's folder on every host and at every depth. A host hands it a file with
   `island.islandPath(path)`: a path as the host writes it, returned as the tenant must write it —
   the path from the tenant's folder, or the file's whole address when no folder holds both.
6. `include` and `script [ "file" ]` are relative to the file that names them. Unchanged.
7. A build collects what the `ResourcePath(…, true)` calls name: a quoted path its file, a computed
   one the folder its leading literal names (and, for `"icon-" + kind`, the files of that folder
   whose names begin so). This reading decides what a build carries, never what a program means.
8. `FontFace.src` is `FontFace.source`.

**The `./` prefix, built and replaced the same day.** The first form of rule 3, built on
2026-12-19, was a prefix: a path that started with `./`, in the value of a `ResourcePath`
attribute, was relative to the source file it was written in, and the compiler rewrote it. It
was replaced that day by the function, for two reasons. A string must not mean something
because of how it starts: with the prefix, `"./x.png"` was one file as an attribute's value and
another once it had passed through a variable. And the prefix reached only a value written in an
attribute: a path built in a method or a script function could not use it. The cost of the
function falls where the need is: of 331 path values in the repository's apps and library, 5
name a file beside a shared source file.

**How.** `compiler/src/paths.ts` and `compile.ts`. The merged program text has a table from each
position to its source file, which gives the folder for a call written there: nothing in the
app's own file, the path from the app folder in a shared file, `declare-library:` and the path
within the library in a library file. A bare call is a literal, and becomes its string before
the check (`lowerBarePathCalls`). A call in a `{ }`, a method or a script block is completed
after the typecheck, by inserting the folder as a third argument the program never writes
(`ResourcePath(p, rel, "<folder>")`), so a program is checked against the two it wrote; the
runtime's function (`asset-base.ts` `ResourcePath`) joins them when `rel` is true. A script
file's blocks are passed over: no scan, no completion, no warning (completing them was built
on 2026-12-19 and taken out the same day — a script file is foreign code, and the compiler
does not edit it). A two-argument call that was never completed — from a script file, or under
another name — throws, saying where the call works and that foreign script is handed the path. Which files are
the library's is the compile host's to say (`IncludeHost.libraryRoot`), in place of the two
tests on `/library/` in a file's name that disagreed. A dev server whose mounts put two folders
at addresses other than their places on disk passes the mounts (`CompileOptions.served`), and
the folder supplied is the path between the addresses.

`runtime/src/asset-base.ts` is the one place a path becomes an address (`resolvePath`): a
picture, a clip, a face, an island's module, a link, `openURL`, a `DataSource`'s and a stream's
`url`, on the DOM, canvas, the GPU worker and the Mac host. Each app has one folder
(`setAppBase`), where data had one and assets another; a library path is joined to where the
host has the library (`provideLibraryBase`: beside the platform's modules on the dev server and
a static site, inside the application on the Mac, `library/` in a package, whose file map
answers for the parts it carries). `classes/island.ts` `tenantBaseOf` is the one rule for a
tenant's folder — the address of the program the island names, resolved as a path of the app
that names it — used by the web host, a package's entry, the GPU worker and the Mac host, which
each worked it out for themselves before (a package and the Mac host resolved an island inside
a tenant from the page's folder; they now resolve it from the tenant's).

**What it replaces.** A tenant's data resolved in its host's folder, so a tenant that read its
own file asked its host where it lived: `app.hostProvided("base", "")` in Calendar, Tracker,
Market Map, Birds and the docs, and a `base` the desktop provided each window. Those are gone.
The desktop handed the source viewer `desktop.declare`, a path of the desktop's that the viewer
fetched as data; it now hands over `island.islandPath("desktop.declare")`. The site's shared
font file wrote `"../homepage/fonts/…"`, right only from a sibling folder; it writes
`ResourcePath("fonts/…", true)`.

**Choices the design left open.**

- A bare call takes literals only (a quoted path, `true` or `false`), as every bare value does.
- A call is found by its name. A body that binds `ResourcePath` itself (a parameter, a local) is
  calling its own function, and is left alone (the whole body or script block is: the test is by
  name, not by scope); a call reached under another name (`const f = ResourcePath`) is not
  completed, and throws when given `true` — the one run-time error. A script cannot take the name
  at its top level: it is every body's already.
- A call already carrying three arguments is left as it is (text compiled once before).
- The plain-path warning reads the quoted value, or the literal a `{ }` value is or begins with
  (the whole body, a branch of `? :`, either side of `||` or `??`, the leftmost operand of `+`, an
  item of a list); a call's own argument is not such a literal. `"./x.png"` is a plain path.
- The missing-file report for a call outside an attribute's value (a method, a script) accepts a
  file of that name with `.declare` added: there the path may be an island's program.
- A folder's name between the app and a shared file is written with its escapes where a character
  means something else in a path (`#`, `?`, `%`, a quote, `$`, `\`).
- A stream's `url` (`EventStream`, `Socket`) is not a `ResourcePath`. A `ResourcePath` names a file
  a build can carry beside the source file that names it, and a `DataSource` can be such a file (a
  JSON file on disk); a stream cannot — nothing on disk answers as one.
- `islandPath` on one site always answers a path (a site's root is a folder both are in); for
  `file:` addresses it answers a whole address when the two share no top-level folder.
- An in-browser compile (a static site, the Mac host) does not report a missing file: it would
  cost a request per path.
- The library path's spelling, `declare-library:`, is the runtime's and the compiler's own. A
  library path read back from an attribute is that spelling on every host.

**Not done here.** `ship [ islands ]` is still needed for a computed island name. Markdown and
`HTMLText` links are plain paths, and data cannot name a file relative to the data file. The
style tree's `assetRewrites` and a theme's `ship [ files ]` are that tree's to remove.

**For the next release's notes.** `FontFace.src` leaves the public surface, so the release that
carries this needs the entry below under `## Breaking changes` (RELEASING.md), which is what
`npx declare-changes` reads to tell a program written for an earlier release. Until then the
compiler says it: a `FontFace` written with `src` is refused with "a face's file is its
'source'".

````markdown
### `FontFace.src` → `FontFace.source`
A face's file is named as a picture's is, and its path follows the same rule: relative to the
app's folder; `ResourcePath(path, true)` names a file beside the source file it is written in.

Find: `/\bFontFace\s*\[[^\]]*?\bsrc\s*=/` · `/^\s*src\s*=\s*(?:"|\[|url\(|local\()/`

```declare-fragment
brand: Font [ FontFace [ src = "brand-400.woff2" ], FontFace [ src = "brand-700.woff2", weight = bold ] ]
```

```declare-fragment
brand: Font [ FontFace [ source = "brand-400.woff2" ], FontFace [ source = "brand-700.woff2", weight = bold ] ]
```

Docs: [Text and fonts](declare-docs:guide:text) · [`FontFace.source`](declare-docs:FontFace.source)

Watch for: a tenant's data now resolves in the tenant's own folder. A program hosted in an `AppIsland` that read its own file through a value its host provided (`app.hostProvided("base", "") + "data.json"`) names the file plainly (`"data.json"`), and a host that handed its tenant one of its own paths hands over `island.islandPath(path)`.
````

## From the style tree (themes and sizing)

Changes to the language and the runtime's semantics made in the style round (built in the
`declare-style` tree, ruled 2026-12-14). The design and its reasons are
[style.md Part V](style.md#part-v--themes-as-classes-sizing-and-pieces-ruled-2026-12-14); this
file lists what changes for a program, with the `declare-changes` entry that rewrites it.

| Change | Before | After | declare-changes |
|---|---|---|---|
| Reading a provided value | `provided("name")`, `provided("name", d)` | `@name`, `@name ?? d` | rewrites each read |
| A node's own declared value | `provided()` skipped the node's own declared names | `@name` reads the node's own value, except in the definition of `name` | none; one library class relied on the skip (`ValueControl`, which provides "no form" to its parts and reads the form above for itself) and now provides a record holding the value above, read in its own definition |
| Themes | `theme Name [ tokens ]` records; `SanFranciscoDark` and its kin | `class Name extends SanFrancisco [ … ]`; an instance in the tree; `appearance = "dark"` | rewrites the declaration; flags each `theme = { Record }` to become an instance |
| Theme tokens | `accent`, `surface`, `text`, … | `colorAccent`, `colorSurface`, `colorText`, … (the grammar in Part V) | renames each read |
| Spreading a theme | `{ ...provided("theme"), accent: x }` | `@theme.adjusted({ colorAccent: x })` | rewrites |
| Styles | `style Name [ … ]` | `class Name extends Style [ … ]`, instanced where the rich text is | rewrites the declaration; flags the instance |
| Text roles | sizes written as literals | `Text.textRole`; the face stays a local override | none |
| Default text face | `fontSize` 16, `fontFamily` `sans-serif` when nothing provides | the theme's body role: 13 and the system face | none; visible in programs that set no face |
| Reading direction | `direction` values `ltr`, `rtl` | `leftToRight`, `rightToLeft`; a provided value, defaulting from `language` | renames |
| `SimpleLayout.reversed` | — | new | — |
| `app.systemLanguages`, `app.windowActive`, `PointerEvent.pointerType` | — | new facts | — |
| `cursor` | an untyped CSS string (`"ew-resize"`) | an enum in camelCase (`ewResize`) | renames |
| `pointerEvents` | an untyped string | an enum, `none` and `auto`, written bare | drops the quotes |
| `fontWeight` | `normal` and `regular` | `regular` | renames `normal` |
| `textTransform` | `capitalize` | `capitalizeWords` | renames |
| `TextInput.purpose` | `tel` | `phone` | renames |
| Touch-target check | 44 × 44 | WCAG 2.5.8: 24 × 24, or room | — |
| Color attributes | a value written to an attribute *named* `fill`, `textColor`, `textFill` or `tint` became a color on every class; a program's own `tint: string` was refused (2026-11-18) | each built-in color attribute is a color on its own class (View's `fill`, Image's `tint`, RichText's heading, link, body and code colors…), and conversion follows the declared type; a program's own `tint: string` keeps its string | none |
| Component setting names | `field…`, `grid…`, `tab…`, `trackFill`, `chevronStyle`, `choiceLabelGap`, `listSelectionStyle`, `dragShadow`, `calendar…` | each begins with the class it styles: `textInput…`, `table…`, `tabBar…`, `sliderTrack…`, `disclosureMarkStyle`, `checkboxLabelGap`, `rowSelectionStyle` (no one class), `shadowDrag`, `monthCalendar…`; piece classes `FieldDropButton…` → `ComboboxDropButton…` | renames |
| `Window` | — | `minimizable`, `zoomable`, `escapeCloses`, `resizeOutset`, `titleBarAccessory`, `zoomed`, `active`; `bringForward()`, `minimize()`, `zoom()`, `moveTo()`, `resizeTo()`, `resizeBy()` | flags a subclass that declared one of these names |

**Colors by type, not by name (2026-12-18).** This reverses the 2026-11-18 ruling in
`language-changes-2026-11.md`, which kept the runtime's list of color *names* and refused a
non-color declaration of one, and set aside "letting the declared type win" as making the name mean
two things. The fault was the list, not the program: a name is only a color because some class
declares it one, so deciding by name across every class turned a program's own `tint: string` into
numbers, and the list had also missed RichText's colors. Now each class says which of its
attributes are colors, the way a program's own `Color` attributes already did, and nothing means two
things on any one class.
| `SearchField` and its settings | `searchFieldStroke = null` meant the control edge; no glyph | `searchFieldStroke` defaults to the control edge and `null` means no outline; `searchFieldFocusedStroke` (the accent edge by default, `null` for none); `searchFieldIconPlacement` (`start`, `end`, `none`) and `searchFieldIconColor`; the library's `MagnifierIcon`. Cupertino leads with the glass, and on touch draws iOS's borderless gray capsule | flags a theme that sets `searchFieldStroke = null` (it now removes the outline) |

### adjusted(): a theme where its value lands (2026-12-19, revised 2026-12-20)

`theme.adjusted(changes)` computes a description of a change: the theme it starts from and the
changes. It makes nothing itself. The copy is made where that value lands: a view's
`theme = { @theme.adjusted({ … }) }`, or an attribute declared with a Theme type
(`reader: Theme = { app.look.adjusted({ textSize: app.readerSize }) }`). The copy is made once for
that view and name, follows the theme it starts from and the changes, and is discarded with the view.
It may be one branch of `? :` or the left of `??`. The compiler refuses it anywhere else: in a method
or handler, in an attribute not typed Theme, or with anything read off its result in the same
expression (`.x`, `?.x`, `[…]`, a second `.adjusted`). A handler that reads a Theme-typed attribute
right after writing what its formula reads gets the copy as it last landed. Approved by DT: it stays
a Theme method, constraint-only, with no general version.

### An optional type takes its type's literals (2026-12-20)

A declaration whose type may be none (`Color?`, `string?`, `Shadow?`, an enum's `?`) now takes the
literals its type takes: `buttonStrokeColor: Color? = #C6C6C8` and, in a subclass,
`buttonStrokeColor = #C6C6C8`. Before, only `{ }` values and `null` were accepted for an optional
type. Needed by the theme classes, whose optional tokens a subclass sets as literals. A widening:
nothing that compiled before is refused or changes.

### A color by its declared type, not its name (2026-12-20)

Text written at run time to an attribute (from data: `"#336699"`, `"royalblue"`) is turned into a
color only where the attribute is declared a color: a built-in one (`fill`, `textColor`, `tint`,
`linkColor` and every other, each declared on its own class) or a program's `Color` attribute. The
runtime no longer keeps a list of four names (`fill`, `textColor`, `textFill`, `tint`) that were
colors on every class, and the compiler no longer refuses a program's own attribute with one of
those names declared as something else: `class Avatar [ tint: string ]` holds a string. That refusal
existed only because the runtime converted by name, which handed such an attribute numbers (Pagemap
functional run 1). A widening: nothing that compiled before is refused or changes. Approved by DT.

### `@name` has the type of what it can find (2026-12-19)

`@name` was untyped (`any`) for every name but `theme`, and `@theme` was typed as every theme
class in the program combined, so a setting only one class has (`@theme.inkOn` in the Cadence
eval) compiled everywhere and failed at run time. Now an `@name` read has the type of the value it
can find by searching upward from where it is written, as the read does at run time: the nearest
ancestor that sets `name`, and the type of the value set there. In a class's body the search goes
on from each place the class is used, and the read's type covers all of them. A setting that
derives from the value above (`theme = { @theme.adjusted(…) }`) passes the search on. Where
nothing sets it, the declared type: an attribute's, or for the built-in provided values, the
schema's `PROVIDED_TYPES` (`theme: Theme`). So in an app whose theme is a `Brand`, `@theme` is a
`Brand` and its own settings are checked; under a region that sets a plain `SanFrancisco`, a read of
a `Brand`-only setting is an error. `adjusted()` is declared `(changes: Partial<this>) -> this`, a
method return type of the object's own class, so an adjusted region keeps the class. Approved by
DT. Run over 331 bundled, platform, docs and eval programs: no new errors once the viewer's
`reader` was declared `ViewerTheme`.

### A theme written in place, and `theme` as an ordinary setting (2026-12-19)

`theme: Paper [ … ]` on the App (or any view) sets the theme, the way `layout: SimpleLayout [ … ]`
sets a layout. Before, it compiled and was silently ignored. It is lowered at compile time onto the
existing provision mechanism: the member, and the setting `theme = { this.theme }` beside it
(compile.ts, written into the emitted source as the `shows` lowering writes its gate). An App that
sets no theme is given `defaultTheme: SanFrancisco [ ]` and `theme = { this.defaultTheme }` the same
way. The runtime has no theme-specific code left: the name-based `defaultTheme` fallback in
provide.ts is removed, and a theme is resolved like every other provided value. `theme`'s type is
declared in the schema (`PROVIDED_TYPES`, beside `BUILTIN_PROVIDED`); a provided value that holds
an object may be set from the member of its name (check.ts), and `this.theme` in that setting reads
the member, not itself (dep-extract.ts). A misspelled setting on a library preset keeps its themed
message (the near miss, or "a theme class of your own"). The two-step form (`paper: Paper [ … ]`,
`theme = { app.paper }`) is for an app that switches among several themes. The guide, the language
reference and Todo use the direct form. Approved by DT. Also: a class a list's `classFor` names
counts as used there when `@name` reads are typed.

### `classFor` on a single child (2026-12-19)

`classFor` now works on one named child as well as on a list's rows: `body: PanelBody [ classFor
= { parent.bodyClass } ]` builds the child as the class the value names (the class on the line or
a subclass), and builds it again when the value changes; the child's name reaches the instance
built now, and the line's other attributes apply to whichever class is built. On one child the body
reads what is around it (`parent`, `app`); on a list it still reads only the record. The class may be
named bare in the `{ }` (checked) or held in a value as a string. Built in the runtime
(replicate.ts `startOne`, a rule on the parent); `DataGrid`'s heading no longer wraps its record in
a one-record Dataset to get there. An addition: nothing that worked before changes. A rename to
`ofClass` was decided and then reversed the same day (DT): the name stays `classFor` in both uses.

# Made in declare-anim, not yet in main

These arrive with declare-anim's merge. (The touch rule went to main on 12-19 in an amended form; declare-anim's earlier address rules were superseded by the files-and-paths entry above.)

## `Location.animatedByBrowser`

`location.ts` (`arriveAs` takes it, `arrivingAnimated`), `classes/location.ts`,
`engine/page-location.ts` (`onPop`), `schema.ts`, `Location.md`, `teach.ts`. A new read-only fact:
whether the browser animated the move to the entry the user is on, with a transition of its own —
true after Safari's swipe back or forward (`PopStateEvent.hasUAVisualTransition`), false after a
link, an address, or Back and Forward by a button or `app.history`. It is written with
`reachedBy`, in the same step, and speaks of this one move, not of where the user has been. A
program that animates its own Back reads it so as not to show the move twice:
`duration = { app.location.animatedByBrowser ? 0 : 280 }`. The Mac host and the GPU shell never
set it.

Why: on an iPhone, Safari's swipe back slid the page, then the motion app's stack slid back again.
Named after review (DT, 2026-12-18): first `browserAnimated` (reads as a setting), then
`alreadyShown` (reads as "the user has seen this place"). Tests: `history`, `locations`, `unit`;
checked in Chrome with the flag forced (the stack is at its target at once; a plain Back slides).

## A trackpad's pinch is a pinch

`trackpad-pinch.ts`, `dom-backend.ts` (`claimInput`), `engine/input.ts` (`wantsTrackpadPinch`),
`View.pinchDevices`; guide 10-touch, `PanZoom`, `look-touch.test`. A view that declares `onPinch`
hears a trackpad's pinch there, as one gesture with a cumulative `scale` and a `center`, unless
its `pinchDevices` is `touch`; the pinch's wheel events then do not also reach its `onWheel`. A
view without `onPinch`, or with `pinchDevices = touch`, hears the pinch on the wheel stream as
`onWheel` with `e.pinch`, as before. This is the rule two fingers already keep — a pinch takes its
press, and no `onPointerMove` follows until every finger lifts — applied to the other device: a
resolved gesture takes the raw stream it was resolved from. A mouse's Ctrl+wheel counts as a
trackpad (the browser reports them alike), so a view that takes the pinch takes that zoom while
the pointer is over it; `pinchDevices = touch` leaves it to the page.

Why: one handler zooms for every device, as UIKit's, AppKit's (magnify), Android's and Flutter's
recognizers do. The change was built in the anim work (R10); approved as a rule 2026-12-18, after
which PanZoom's `onWheel` lost its now-unreachable pinch branch and the guide stopped telling
programs to handle both. Awaiting DT's manual pass across devices. Tests: `look-touch` (both
ways), `gesture`, `pinch-list`, `motion`.

## A Spring shorter than a frame lands at once

`classes/spring.ts`, `Spring.md`. A `duration` under a frame (0 included) took a 1 ms floor and,
stepped at 1/120 s, ran away to infinity. Now the attribute takes the target at once, and the
reference says so. A bug fix that defines the edge: `duration = { fast ? 0 : 280 }` is a way to
jump.

## SwipeRow and the reorderable list left the library

`library/swiperow.declare`, `library/reorderablelist.declare` → `apps/motion/components/`;
`library/autoincludes.json`, the docs tool's class list, guide 23's two recipes, `motion.test`;
the theme token `swipeActionStyle` is gone (round actions are SwipeRow's own `round`). They were
added in the anim work and never reviewed for the library, and they sit in the theme zone the
style work is rebuilding; they come back, if at all, through their own review.
