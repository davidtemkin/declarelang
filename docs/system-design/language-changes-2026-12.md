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
