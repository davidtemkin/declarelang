<!-- nav: Images, video, audio -->
<!-- part: Building -->

# Images, video and audio

[`Image`](declare-docs:Image), [`Video`](declare-docs:Video) and [`Audio`](declare-docs:Audio) are ordinary views whose loading and playback are reactive
state. There are no load callbacks: a picture reports `loaded` and `failed` as facts you
derive from, and a clip plays while a condition you state is true. The one call is for a
sound that answers an event, which plays each time the event happens.

> **Media is state. You declare when a clip plays; you read whether a picture has
> arrived.**

## Images

Set `source` to a URL and the image loads in the background. Left unsized, it takes the
bitmap's natural size when the bytes arrive; give it a size and `fit` decides how
the picture fills it:

```declare
App [ width = 340, height = 170, fill = white, textColor = #51606C, fontSize = 12,
    row: View [ x = 20, y = 20,
        layout: SimpleLayout [ axis = x, spacing = 20 ],
        pic: View [ width = 130, height = 130, fill = #E9EFF4, cornerRadius = 8, clip = true,
            logo: Image [ width = 130, height = 130, source = "../resources/logo.png", fit = contain ]
            ],
        Text [ width = 150,
            text = { app.row.pic.logo.loaded
                ? "loaded · " + app.row.pic.logo.naturalWidth + " × " + app.row.pic.logo.naturalHeight
                : app.row.pic.logo.failed ? "could not load" : "loading…" } ]
        ]
    ]
```

- `fit`: `none` (natural size), `contain` (the whole picture, letterboxed),
  `cover` (fill the box and crop — the photo-in-a-card value), or `width`, `height`,
  `both` to stretch.
- [`alignX`](declare-docs:Image.alignX) / [`alignY`](declare-docs:Image.alignY) choose which part a `contain` or `cover` keeps.
- `tint` colors a single-color bitmap — one icon asset, many colors.
- [`imageRendering`](declare-docs:View.imageRendering)` = pixelated` keeps pixel art sharp when it is shown larger: set it on
  the view that holds the scene, `screen: View [ scale = 3, imageRendering = pixelated ]`, and every
  image and drawing inside follows.
- `loaded`, `failed`, [`naturalWidth`](declare-docs:Image.naturalWidth) and [`naturalHeight`](declare-docs:Image.naturalHeight) are read-only facts. A
  placeholder is a constraint: `spinner: View [ visible = { !pic.loaded } ]`.
- `loaded` says a picture is showing, not that the current `source`'s has arrived. Given a
  new `source`, an image keeps the picture it has, and `loaded` stays true, until the new one
  lands; if that load fails, `failed` turns true and the old picture stays. So a change in
  `loaded` is no news of a new picture: work that belongs to one picture keys off `source`,
  and reads `failed` first.

`source` is an attribute like any other, so an image driven by data is a constraint:
`source = { iconFor(:code) }`. A small script function computing the path beats a class
wrapped around one image.

## Where a file is

A path is relative to the app's folder: the folder of the file that declares the `App`.
`source = "shots/cal.webp"` and `DataSource [ url = "data/events.json" ]` name files in the
same place, in every source file of the app, on the dev server, in a package and in the Mac
app. `../` reaches outside the folder, as the examples on this page do for the pictures the
documentation shares, and a full address is used as written.

A path is a string, and no string means anything because of how it starts: `"./x.png"` is
`x.png` in the app's folder, as it is in any relative address.

A component that more than one app includes keeps its pictures beside its own source file,
and names them with a call, [`ResourcePath(path, true)`](declare-docs:type:ResourcePath):
the path is relative to the folder of the source file the call is written in.

```declare-fragment
class Badge [
    kind: string = "star",
    star: Image [ source = ResourcePath("badge/star.png", true) ],
    Image [ source = { ResourcePath("badge/" + classroot.kind + ".png", true) } ]
    ]
```

That is `shared/badge.declare`, with `star.png` and `moon.png` in `shared/badge/` beside it.
Whichever app includes `badge.declare` gets the same two files, and a build of that app
carries them. The call works wherever it is written: as a bare value, in `{ }`, in a face's
`source` list and inside `url(…)`, in a State's override, in a method or a handler, in a
`script { }` block's function. Script loaded from a file (`script [ "charts.js" ]`) is
usually another project's code, used as it is, so it is handed the path by the Declare code
that uses it: `{ charts.load(ResourcePath("data/shapes.json", true)) }` in the class beside it. What it returns is an ordinary path, a string like any other,
so records hold names (`{ "file": "robin.jpg" }`) and the view names the folder
(`source = { ResourcePath("plates/" + :file, true) }`). The second argument may be any
boolean; `false`, or leaving it out, gives the path itself, and a full address is returned as
written.

An attribute that names a file has the type `ResourcePath`: `source`, a `DataSource`'s
`url`, an island's `program`, `link`, a face's `source`. A class declares one of its own the
same way, and a call written where the class is used is in the user's file, so it names the
user's folder:

```declare-fragment
class ToolButton [ icon: ResourcePath = ResourcePath("icons/save.png", true),     // beside this class's file
    Image [ source = { classroot.icon } ]
    ]

ToolButton [ icon = "art/print.png" ]       // where it is used: the app's own art/print.png
```

An app's own code never needs the call: its files are in its folder, and a plain path names
them. The compiler warns when a file outside the app's folder gives a path attribute a plain
path, since that path names a different file in each app that includes it, and when a
`ResourcePath(…, true)` call names a file that is not there.

## Video and audio

`Video` and `Audio` share one transport, and it is attributes:

- [`playing`](declare-docs:Media.playing) — whether the clip runs. Constrain it to a fact about the world rather than
  setting it from a handler, and the clip does the right thing on its own:
  `playing = { onScreen && app.pageVisible }` stops decoding a video the moment it
  scrolls away or its tab is hidden, and starts it again when it returns.
- [`position`](declare-docs:Media.position) (seconds, assignable to seek), `duration`, `ended`, [`buffering`](declare-docs:Media.buffering), `loaded`,
  `failed` — the facts a player's chrome is built from. A progress bar is a width:
  `width = { parent.width * (clip.position / clip.duration) }`.
- [`source`](declare-docs:Media.source) — re-pointing it stops the clip that was playing and loads the new one;
  discarding the view stops it for good.
- [`volume`](declare-docs:Media.volume), [`muted`](declare-docs:Media.muted), [`loop`](declare-docs:Media.loop), [`playbackRate`](declare-docs:Media.playbackRate).

```declare-fragment
clip: Video [ source = "tour.mp4", width = 320, height = 180, fit = both, loop = true,
    playing = { onScreen && app.pageVisible } ]
```

`Video` is muted by default, because browsers refuse audible autoplay and an unmuted
default would silently never start; unmute it only where a person asked for sound.
`Audio` is not muted, since sound is its only product. There is no poster attribute: a
poster is an `Image` shown while `!clip.loaded`.

`Audio` draws nothing, so where you declare it is a statement of ownership: put it inside
the panel whose sound it is, and it goes away with the panel.

```declare
App [ width = 320, height = 90, textColor = #172530,
    blip: Audio [ source = "../resources/blip.wav" ],
    row: View [ x = 20, y = 20,
        layout: SimpleLayout [ axis = x, spacing = 12, align = center ],
        Button [ label = { app.blip.playing ? "Playing…" : "Play" }, primary = true,
            onClick() { app.blip.play() }
            ],
        Text [ fontSize = 13, textColor = #6A7883,
            text = { app.blip.ended ? "ended" : app.blip.playing ? "playing" : "a short tone" } ]
        ]
    ]
```

## Sounds that answer events

Some sounds answer a moment rather than a state: a click, a shot, a footstep. Each time
the moment comes the sound plays from its start, however far the last one got, and that
is a call: [`play()`](declare-docs:Media.method.play), as the button above makes. `playing = true` goes on from where the
playhead is; `play()` starts over.

A streamed sound starts when enough of it has arrived, and plays one thing at a time.
For a short sound that has to start on the frame it is asked for, and may sound again
before it has finished, set [`inMemory`](declare-docs:Audio.inMemory): the sound is decoded once and held whole,
and each `play()` is a voice of its own, so two shots a moment apart are two shots. A
steady sound, an engine or a hum, loops in memory with `playing` as a constraint.

```declare-fragment
shot: Audio [ source = "sounds/fire.wav", inMemory = true ],
engine: Audio [ source = "sounds/engine.wav", inMemory = true, loop = true, playing = { ship.thrusting } ],
ship: Ship [ trackChanges = ["shots"], onChange() { app.shot.play() } ]
```

A sound held in memory costs its whole length there, so a track that runs for minutes stays
streamed.

## A scrubber

A clip loads its metadata as soon as it has a `source`, so `duration` and `loaded`
arrive before anything plays, and a `playing = true` set before then is honoured when
they do. While it plays, the clip writes `position` back about four times a second.
That is enough for a time readout, but a bar moving in quarter-second steps looks
broken, so a smooth playhead is the program's own number. A frame `Time` advances it
by `dt` and takes the clip's word whenever the two disagree: a clip still loading, a
stall, a seek.

Seeking is an assignment to `position`; the clip's own write-backs are not seeks, so they
never stutter it. A track the person drags seeks on the press (`onPointerDown`, to the
point pressed) and on each `onDrag`, from `e.x` in its own coordinates.

When only one clip may play at a time, nothing has to stop the others: an id on the App
names the one playing, and each clip's `playing = { app.playing == clipId }` is a
comparison against it. Pressing play on another changes the id, and the one that was
playing goes quiet because its condition stopped holding. Give the frame `Time`
`exists = { … }` on the same condition, and a list of a hundred clips runs one clock.

---

**What you can now do:** show pictures that fit their boxes and report their own
loading, and play video and sound under conditions you state instead of calls you make.

[Next: **Data** →](declare-docs:guide:data)
