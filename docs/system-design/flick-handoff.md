# Flick hand-off — a finger's speed, carried into the motion that follows

**Status: PROPOSAL for review (2026-12-06; Momentum and `duration`/`bounce` designed the same day). Nothing here is built.** It answers a request
that has come up more than once: from agents designing in Declare under designer personas,
and from the Coins app's Pager (`~/Code/Coins/pager.declare`, the Coins field report §4.16).
The request, reduced: *a person flicks something; hand the motion off to a spring.*

## 1. The need

A finger drags something and lets go while it is still moving. What follows should start at
the finger's speed: a sheet thrown to its detent or away, a card swiped off, a drawer thrown
shut, a carousel's page, a slider's thumb, a reordered row dropped into place, a coin flying
home. Without that, every throw stops dead for a frame and then starts again, which is the
first thing a person notices about a gesture that is not native.

It is not one control's problem. Today each place that wants it does it again, or cannot:

- **Carousel** smooths the pointer's speed itself (`_v`, library/carousel.declare) to choose
  a page, then hands its spring nothing: the spring starts from rest.
- **The runtime's scrolling** estimates release velocity from iOS recordings, with its own
  momentum (runtime/src/scroll-physics.ts). Nothing outside scrolling can use it.
- **Drag events** carry travel (`deltaX`, `deltaY`) but no speed (drag.md R4).
- **Spring** keeps its velocity private (`vel`, runtime/src/spring.ts), so nothing can start
  it moving. animation.md deferred Spring as "additive surface later, if a real consumer needs
  velocity-continuous retargeting"; Spring has since been added, and this is that consumer.
- **Pager** (Coins) works around all of it with a closed-form spring driven by a `Time`.

## 2. How other frameworks do it

- **UIKit** (iOS 7–10): `UIView.animate(…usingSpringWithDamping:initialSpringVelocity:)`,
  `UISpringTimingParameters(dampingRatio:initialVelocity:)`. The velocity is *relative*: the
  finger's speed divided by the distance left to travel. A short trip gets a huge value; a
  zero-length one divides by zero. Widely regarded as a trap.
- **SwiftUI** (iOS 17): `Spring(duration:bounce:)`, with velocity in the value's own units per
  second. Retargeting a running animation carries its velocity into the new one
  automatically. A drag reports `velocity` and `predictedEndTranslation`; the usual pattern is
  to pick the target from the prediction and write it in `withAnimation(.spring)`.
- **Apple's design guidance** (WWDC 2018, *Designing Fluid Interfaces*): never stop dead at
  release; start the spring at the gesture's speed; let anything in flight be caught again.
  Projection: distance ≈ v/1000 · r/(1−r), with the scroll deceleration rate r = 0.998 per ms.
- **Framer Motion**: every animated value tracks its own velocity from its recent changes. A
  drag moves the value; on release the spring starts from that measured velocity. The program
  writes no hand-off at all. `velocity` can also be given explicitly. For a throw with no
  target it has `inertia`: an exponential decay from the velocity, `min`/`max` bounds that hand
  over to a spring at an edge, and `modifyTarget`, which snaps the natural resting point to a
  chosen one and lands there exactly.
- **react-spring**: springs carry velocity across retargets; `config.velocity` sets it.
- **Android**: `SpringAnimation.setStartVelocity(px/s)` (absolute units), and a separate
  `FlingAnimation` that decelerates with no target, by a `friction`, between min and max values.
- **UIScrollView**: the coast every iOS user knows: `decelerationRate` `.normal` (0.998 per ms)
  or `.fast` (0.99), and `targetContentOffset` in `scrollViewWillEndDragging`, which lets the
  program move where the coast will stop: the same idea as Framer's `modifyTarget`.

What to take from them:

1. **Velocity is state, like position.** Every framework lets a spring start moving, and the
   good ones keep the speed through a retarget.
2. **Absolute units:** the value's units per second. UIKit's relative velocity is the one
   design that was widely copied and then abandoned (SwiftUI does not use it).
3. **The best hand-off is automatic** (Framer, SwiftUI): the value knows how fast it was
   moving, and the spring takes that speed when it begins.
4. **Choosing the target is separate**, and belongs to the control: project where the throw
   would end, take the nearest page, detent or slot.

Declare is already shaped for the automatic version: a Spring reads its slot as its position
(spring.ts), and a dragged view writes that slot on every move.

## 3. Proposal

### 3.1 Drag events carry the finger's speed, and where a throw would end

On `onDrag` and `onDragEnd`:

- **`velocityX`, `velocityY`**: the pointer's speed in the owner's parent's units per second
  (the frame `deltaX`/`deltaY` are measured in), from the estimator scrolling already uses
  (scroll-physics.ts: the last 100 ms of samples, its duration scaling, its floor and cap).
- **`projectedX`, `projectedY`**: where the travel would end if the throw coasted: `deltaX +
  velocityX / k`, with the momentum constant scrolling uses (k ≈ 2.0/s). That is the same
  coast as scrolling, and the same as Apple's projection (0.998 per ms is k ≈ 2.0/s).

A target is then one line in any handler: `page = round(-(offset0 + e.projectedX) / width)`,
the detent nearest `startY + e.projectedY`. Carousel's `_v`, and Pager's own tracking, go away.

### 3.2 Spring starts at the speed it is handed

- **`velocity`**, a public attribute in the slot's units per second: what the spring is moving
  at now. Readable always; writable, and then the next integration starts from it, exactly as
  the slot is the spring's position (a program can already write the slot to start it from
  elsewhere). A write while the spring rests wakes it.
- **Automatic hand-off.** While the spring is not driving its slot, it notes the slot's last
  few writes (the drag moving it). When it wakes, if the slot was written at least twice in the
  last 100 ms, it starts at that measured speed. A single write (a jump, a program placing it)
  carries no speed, so a teleport never becomes a fling. The drag-then-release case needs no
  code: the finger writes `offset`, release changes `to`, and the spring continues at the
  finger's speed.
- **Retargets keep the speed**, as they do now in flight (the integrator keeps `vel`); stated,
  and tested.
- `arrive()` still lands with no speed; `running` and `arrived` are unchanged, and already say
  whether it is at rest.

Units are the slot's: pixels for a position, 1/s for an opacity or a scale.

### 3.3 Coasting with no target: `Momentum`

A throw with nowhere in particular to land glides and slows to a stop: a map or a canvas
thrown, a long list with no paging, a dial spun, a puck flicked. Scrolling does this already,
privately (scroll-physics.ts). This makes it a member of the animation family beside the
other two:

| | moves its slot | ends |
|---|---|---|
| `Animator` | from `from` to `to`, over a `duration` | at `to`, on time |
| `Spring` | toward `to`, live | at `to`, at rest |
| **`Momentum`** | from its `velocity`, slowing | where the speed runs out |

**The motion.** v(t) = v₀·e^(−k·t), so the slot travels x(t) = x₀ + (v₀/k)(1 − e^(−k·t)) and
comes to rest at x₀ + v₀/k. With scrolling's constant (k ≈ 2.0/s, Apple's 0.998 per ms), a
throw coasts exactly as far as a scroll would, and as far as a drag event's `projectedX` said
it would (3.1).

**Its attributes:**

- `attribute`: the slot it drives, as for Animator and Spring.
- `velocity`: its speed now, in the slot's units per second. Writing it starts the coast. Like
  Spring (3.2), it takes the speed of a slot that was being moved (a drag) when it wakes, so a
  released drag coasts with no code; `start()` wakes it.
- `friction`: k, per second. Default: scrolling's. `"normal"` and `"fast"` name scrolling's two
  rates (Apple's `.normal` and `.fast` deceleration); a number is k itself.
- `min`, `max`: bounds. A coast that reaches one hands over to a spring that carries it back to
  the bound at the speed it arrived with: the rubber band at an edge, as scrolling does. The
  spring is set by Momentum's `duration` and `bounce` (3.5).
- `snap`: where it may come to rest. A list of resting points, or a function of the natural
  resting point (x₀ + v₀/k) that answers the one to use. With it, the coast keeps its shape but
  is scaled to land exactly on the chosen point: no overshoot, no second motion. This is the
  "project, then choose" of 3.1 done by the motion itself: a carousel's pages, a picker's rows,
  a map's tiles at a zoom.
- `rest`: read-only, where it will come to rest (after `snap`). A map can start loading the
  tiles there while it is still moving.
- `running`, `arrived`, as for the others. A write to the slot while it runs (a finger catching
  it) stops it, as a write stops a Spring that is not its own.

**In two dimensions**, two Momentums, one per axis, with one `friction`: an exponential decay
shared by both axes keeps the throw's direction, so a diagonal throw stays diagonal.

```declare
canvas: View [ x = 0, y = 0,
    x0: number = 0, y0: number = 0,
    onDragStart() { this.x0 = this.x; this.y0 = this.y },
    onDrag(e: DragEvent) { this.x = this.x0 + e.deltaX; this.y = this.y0 + e.deltaY },
    onDragEnd() { this.glideX.start(); this.glideY.start() },
    glideX: Momentum [ attribute = x, min = { -this.width + app.width }, max = 0 ],
    glideY: Momentum [ attribute = y, min = { -this.height + app.height }, max = 0 ] ]
```

The drag wrote `x` and `y`; each Momentum takes the speed its slot was moving at and coasts,
and springs back if it runs past an edge.

### 3.4 What it changes in the library

- **Carousel**: release projects (`e.projectedX`) to a page; its spring takes the finger's speed
  with no code. Pager's page-specific ideas (`animated`, `spacing`, `keep`, a public `moving`,
  arrow keys, trackpad swipes, off-screen pages hidden from Tab and screen readers) come into
  Carousel; Pager's own spring and `Time` do not.
- **Sheet** and anything with detents or a dismiss gesture: the same, against detents or a
  threshold on `projectedY`.
- **Slider**, **Switch**: a thrown thumb settles from the finger's speed.

### 3.5 Spring by `duration` and `bounce`

SwiftUI moved to `Spring(duration:bounce:)` because designers think in how long a motion takes
and how much it bounces, not in stiffness, damping and mass. The two describe one physics:

- mass 1;
- stiffness = (2π / duration)², with the duration in seconds here;
- damping = 4π·(1 − bounce) / duration for bounce ≥ 0 (0: critically damped, no overshoot;
  toward 1: more bounce), and 4π / (duration·(1 + bounce)) for bounce < 0 (overdamped: slower
  into rest).

`duration` is the perceptual duration (SwiftUI's term; the classic name is *response*): the
time of the main swing, not the time to come fully to rest, which a spring never does exactly.
It is in milliseconds, as Animator's `duration` is, and means the same thing to a reader — how
long the motion takes — exactly for an Animator, as felt for a Spring. (SwiftUI's is in seconds;
Declare keeps one unit for one name.) `bounce` runs from −1 to 1; 0 is no overshoot. Their
defaults restate today's Spring default (gently underdamped), so no existing spring changes.

**Ruled (DT, 2026-12-06): `duration` and `bounce` replace the physical constants.** They cover
every spring (three constants state two quantities: scaling all three by one factor gives the
same motion, so mass adds nothing), the conversion is exact, and two ways of saying one thing is
surface a reader can pick wrongly. What the old form was still good for is met without it:

- numbers from tools that speak physics (Framer, Figma's prototyping, react-spring, Android): the
  compiler refuses `stiffness`, `damping` and `mass` with the equivalent `duration` and `bounce`
  in its message (`stiffness 300, damping 20` → `duration = 363, bounce = 0.42`), and the docs
  give the conversion;
- existing programs: the migration is mechanical and exact, and the release note's `Find:` lets
  `declare-changes` list every use.

Momentum's edge spring (3.3) takes the same two. The defaults restate today's Spring default.

## 4. The language change, recorded

New: `velocityX`, `velocityY`, `projectedX`, `projectedY` on drag events; `velocity`,
`duration` and `bounce` on `Spring`, replacing `stiffness`, `damping` and `mass` (3.5); the `Momentum` animator (`velocity`, `friction`, `min`,
`max`, `snap`, `rest`, and its edge spring's constants). Changed: a Spring woken after its slot
was being moved starts at that speed. The
change in behavior is the point (a released drag continues instead of stopping); a program
that writes a slot once and retargets sees none. Existing springs at rest, and `arrive()`, are
unchanged.

## 5. How it is tested

- A drag released at a known speed: `velocityX` matches it, `projectedX` is travel + v/k.
- A Spring whose slot a drag moved: its first frames continue at the drag's speed (no frame at
  rest); a single write then a retarget starts from rest; a written `velocity` starts there.
- A retarget in flight keeps the speed.
- Under the stepped test clock, a `drive` gesture's moves advance the program's clock, so a
  test's flick has a speed without waiting between moves (the trap the Coins agent hit).
- Carousel: a flick continues into the settle with no overshoot of the page.

## 6. For decision

1. Automatic hand-off (3.2) as well as `velocity`, or the explicit property only? (Momentum
   follows whichever is chosen.)
2. The names: `velocity` (not `initialVelocity`: it is state, not a start parameter),
   `velocityX`/`projectedX` on drag events, `Momentum` (alternatives: `Coast`, Framer's
   `Inertia`, Android's `Fling`), `friction`, `snap`, `rest`.
3. The coast constant: scrolling's (k ≈ 2.0/s), so a throw, a scroll and a projection all agree.
4. ~~`duration`/`bounce` as the taught form~~ — ruled: they replace the physical constants (3.5).
5. The order of building: drag velocity and projection, then Spring's `velocity` and hand-off,
   then Momentum, then `duration`/`bounce`, then Carousel taking Pager's ideas on top.
