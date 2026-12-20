An async-loaded bitmap. Set `source` to a URL; the image loads in the background and,
unless you constrain its size, adopts its natural pixel dimensions once loaded (so
`width`/`height` left unset "pop" to the real size on load — constrain them if you need
a stable box before the bytes arrive).

```declare
Image [ source = { weatherIcon(:code) }, width = 52, height = 52 ]
```

## source
The picture's file (`ResourcePath`): a path relative to the app's folder
(`"shots/cal.webp"`), or a full address. In a source file other apps include,
`ResourcePath("badge/star.png", true)` names a file from that file's own folder, so the file
travels with the source that names it. Literal or a `{ }` constraint — derive it from data
and the picture follows: `source = { "plates/" + :file }` swaps the bitmap whenever
`:file` changes. A stateless helper in a `script { }` beats wrapping a class around one
computed path.

## fit
How the bitmap fills a box whose size differs from the image's natural size. The axis
stretches distort by design: `none` (default — natural size, no scaling), `width`,
`height`, or `both` (`fit = both` scales the picture to the box on both axes).
The **aspect-preserving fits** never distort: `contain` scales the whole picture into
the box and letterboxes the remainder; `cover` fills the box completely and crops the
overflow — the photograph-in-a-card value, and with `width = 100%` the responsive
hero. Both center the bitmap.

## alignX
Where a `contain` or `cover` fit sits in the box on the horizontal axis — `start`,
`center` (the default), or `end`. `contain` letterboxes on one axis and `cover` crops on
one; this says which end the picture keeps (CSS `object-position`, as a token).

## alignY
The vertical twin of `alignX`: `alignY = start` hangs a lanyard from the top of a box
taller than its picture.

## tint
A **color multiplied over the bitmap's alpha** — the result is the tint color wherever
the bitmap is opaque, nothing where it is transparent (template-image rendering). The
one-mask-asset, many-colors idiom: ship a single alpha-mask glyph and color it per use,
`tint = { provided("theme").accent }`, instead of pre-recoloring assets. `null` (the default) is
the untouched bitmap. A `Color`, so any color form works, and a `{ }` body makes it
state.

## naturalWidth
The bitmap's intrinsic width in pixels — `0` until `loaded`, then the file's own
dimension. **Read-only.** With `naturalHeight`, the aspect-true layout fact:
`height = { pic.width * pic.naturalHeight / Math.max(1, pic.naturalWidth) }` keeps a
width-driven image at its photographed proportions.

## naturalHeight
The bitmap's intrinsic height in pixels — `0` until `loaded`. **Read-only**; see
`naturalWidth` for the aspect-ratio idiom.

## loaded
The bitmap has landed — the reactive fact a placeholder derives from
(`spinner: View [ visible = { !pic.loaded } ]`). **Read-only** — computed by the load,
a compile error to assign. One honest edge: re-pointing `source` does not reset it —
the surface keeps the previous bitmap (and `loaded` stays true) until the replacement
arrives; a superseded in-flight load is discarded. Under headless extraction there is
no image loader, so `loaded` honestly stays false. A failure is `failed`'s fact, not
this one's absence.

## failed
The **current** source's load failed — the broken-thumbnail fact, for deriving a fallback:
`placeholder: Text [ visible = { pic.failed }, text = "No image" ]`. **Read-only.** Reset whenever a new
load starts (a `source` change), so it always speaks about the present address; a
failure keeps whatever bitmap was already showing (`loaded` stays true if one had
landed). There is no error *message* — the platform's image loader does not say why —
so the fact is boolean by honesty, not austerity.
