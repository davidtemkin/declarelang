# Flick hand-off — a finger's speed, carried into the motion that follows

**Status: PROPOSAL for review (2026-12-06). Nothing here is built.** It answers a request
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
  writes no hand-off at all. `velocity` can also be given explicitly.
- **react-spring**: springs carry velocity across retargets; `config.velocity` sets it.
- **Android**: `SpringAnimation.setStartVelocity(px/s)` (absolute units), and a separate
  `FlingAnimation` that decelerates with no target.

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

### 3.3 Open: coasting with no target

A throw with nowhere to land — a map or canvas thrown, something that should glide and slow —
wants momentum without a spring: v(t) = v₀·e^(−k·t), scrolling's model. A `Momentum` animator
(a slot, a `velocity`, the same k; perhaps bounds that hand over to a spring at an edge, as
scrolling's rubber band does) would cover it. It is a new primitive where 3.1 and 3.2 only fill
gaps in existing ones, so it is listed for a decision, not proposed as part of this.

### 3.4 What it changes in the library

- **Carousel**: release projects (`e.projectedX`) to a page; its spring takes the finger's speed
  with no code. Pager's page-specific ideas (`animated`, `spacing`, `keep`, a public `moving`,
  arrow keys, trackpad swipes, off-screen pages hidden from Tab and screen readers) come into
  Carousel; Pager's own spring and `Time` do not.
- **Sheet** and anything with detents or a dismiss gesture: the same, against detents or a
  threshold on `projectedY`.
- **Slider**, **Switch**: a thrown thumb settles from the finger's speed.

## 4. The language change, recorded

New: `velocityX`, `velocityY`, `projectedX`, `projectedY` on drag events; `velocity` on
`Spring`. Changed: a Spring woken after its slot was being moved starts at that speed. The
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

1. Automatic hand-off (3.2) as well as `velocity`, or the explicit property only?
2. The names: `velocity` (not `initialVelocity`: it is the spring's state, not a start
   parameter), `velocityX`/`projectedX` on drag events.
3. The coast constant: scrolling's (k ≈ 2.0/s), so a throw and a scroll travel alike.
4. Momentum (3.3): now, later, or not.
5. Separately: whether Spring should also take `duration` and `bounce`, as SwiftUI moved to;
   designers think in those, not stiffness, damping and mass.
