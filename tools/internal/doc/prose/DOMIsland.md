Web content inside your program — a map widget, a video player, a code editor, a chart
library, a page from another site. On the outside it is a view like any other: it has a box,
sits in a layout, and moves, resizes and hides with constraints and springs. Its inside is
web content that Declare does not draw or know about.

`source` names the content: a page, or a module and the function in it that builds the
content into the box.

```declare-fragment
help: DOMIsland [ width = 480, height = 320, source = "https://example.com/help.html" ]
player: DOMIsland [ width = 480, height = 320, source = "player.js#mountPlayer" ]
```

The boundary is an island's (`Island`): `provides` down, `exposed()` up, `post()` and
`onPost` both ways. A module reaches it through one handle, the second argument its
function is called with: `provides()`, `hostProvided(name)`, `watchProvided(name, cb)`,
`expose(name, value)`, `post(topic, payload)` and `onPost(cb)`. A page is shown as it is;
content that talks to the program is a module (one that frames a page, if that is what it
shows).

## source
What the island shows. A module — a `.js` or `.mjs` file, with the function to call after
`#` (`"player.js#mountPlayer"`; `default` when none) — whose function is called once with
the island's box and its handle: an empty element the size of the island, which follows the
island wherever it goes. If the function returns a function, that is called when the content
goes, because `source` changed or the island closed. Or a page, shown in a frame filling the
box. A relative source is a path in the app's folder, as an image's is. `""` (the default)
shows nothing of the island's own.

## slot
The name a web page embedding your program finds this island's box by — the box carries it
as `data-declare-slot` — to fill it with content of its own. Give an island a slot and no
`source` when that page supplies what it shows; it stays empty wherever no page embeds the
program. The box's handle is `box.__declareIsland`.
