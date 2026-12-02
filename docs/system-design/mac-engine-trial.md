# The GPU engine on the Mac host — tried, measured, dropped

**Status: closed, 2026-11-01. The Mac host does not use the GPU engine, in any role.** This
note records how that conclusion was reached, so the question is not reopened without new
facts. The engine (`gpu/engine`, Rust, wgpu and Vello) remains the browser's `render=gpu`
renderer. The Mac host composites with Core Animation and paints drawings with Core Graphics
([native-host.md](native-host.md)).

The code of the trial was archived on 2026-11-01 and deleted on 2026-12-02 ("the engine in
mac isn't a go — too big a gap to make it work"). What remains is this record.

---

## 1. Why it was tried

- **One engine, shared literally.** The engine's host (`gpu/engine/src/host/`: the tree the
  ops build, the paint walk, damage, scrolling, frames) was built to be what the Mac host
  would share — as a library, not a rewrite (DT, 2026-10-20).
- **Chrome's costs would vanish on Metal.** In the browser, part of the GPU renderer's cost is
  Chrome's WebGPU path (about 2 ms of GPU-process CPU a frame). Natively, only the engine's
  own CPU and GPU work would remain.
- **WindowServer.** On a scene of 1,000 boxes, WindowServer ran about 20% for Chrome and about
  45% for the Mac host: the host hands WindowServer a thousand layers, Chrome one finished
  surface. One engine-drawn surface promised to close that gap.
- **Planes need it per plane.** Native views (a field being edited, a web view) must sit
  between Declare's layers, so a whole window drawn by one engine was ruled out: it would
  have to be the engine drawing each plane (DT, 2026-10-28; asked to "test and validate
  engine-drawn planes within the larger planes / CA architecture", 2026-10-29).

## 2. What was built and measured

All on one M2 Max. Covered windows understate WindowServer; the numbers that decided things
are the frontmost runs with display capture (§3).

**A. The whole window drawn by the engine** (host mode, `GpuHost`: three IOSurfaces shown as
one layer), as a stand-in for one plane. Frontmost, display capture, two rounds, 2026-10-29:

| scenario | host CPU, CA → engine | WindowServer, CA → engine | net, and on screen |
|---|---|---|---|
| boxes-motion | 39 → 51% | 67 → 60% | +5%; both 118 fps |
| stargate-attract | 58 → 68% | 46 → 41% | +5%; tick to screen 8.3 → 16.7 ms |
| calendar-mode-zoom | 23 → 42% | about level | 7–17% of frames late; p95 8.8 → 17.2 ms |
| docs-scroll | 11 → 18% | 47 → 49% | +8–10% |
| desktop-window-drag | 6 → 55% | 46 → 54% | about double |

**B. Engine planes** (`Host::plane_break`, `Engine::use_plane`): each frame split at native
views, each plane drawn into its own surface, the real NSTextField and WKWebView stacked
between. Correct in the cases tested. Host CPU, covered windows, CA planes → engine planes:

| scenario | CA planes | engine planes |
|---|---|---|
| planes-motion | 3–10% | 26–35% |
| desktop-window-drag | 3–13% | 50–59% |
| fields-scroll | 4–10% | 16–40% |
| webs-scroll | 15–22% | 37–42% |
| twoway-hue | 9–11% | 31–39% |

Features lost under engine planes: frost over native views, rounded clipping of native views,
the "painted over" hit test, a scrollbar after a scroll, and splitting at natives inside 3D or
filtered subtrees.

**C. The engine painting `draw()` content inside Core Animation layers**, against Core
Graphics. This one looked like a win: tempest's runtime thread about 0.5 s against 1.45 s,
host CPU 37–44% against 79–85%, frame-run p99 6 against 47 ms; weather 8–16% cheaper; the
rest level. Then memory was measured (process footprint):

| program | engine | Core Graphics |
|---|---|---|
| calendar | 308 MB | 134 MB |
| tracker | 354 MB | 172 MB |
| desktop | 857 MB | 472 MB |
| tempest | 1,059 MB (one spike to 2.06 GB) | 185 MB |

**D. A run of stacked drawings as one surface** (2026-10-31), the narrow case where the engine
might still pay. On the DOM it gained nothing and cost memory; on the Mac the cost to go after
turned out to be the glows' CPU blur, not the drawings' count
([adaptive-draw-cache.md](adaptive-draw-cache.md) §5, §8).

## 3. Measurements that misled, and were corrected

- **WindowServer 89% → 46%** (2026-10-28) was an artifact of window capture
  (ScreenCaptureKit), which makes WindowServer render the window a second time. Frontmost,
  with display capture: 67 → 60%. Window capture also showed 42 fps where 118 were made.
- **Recording itself** added 26–81% to WindowServer CPU and swung frames on screen between 80
  and 120; an earlier "86 fps with planes" was this.
- **Covered windows** understate WindowServer: every run before 2026-10-29 was covered. A
  `raise` verb and `--noraise` were added.
- Frames made outside the display tick were at first unmarked, and the engine's frames went
  uncounted in scroll scenarios until the markers were fixed.

## 4. The walls

1. **No WindowServer payoff for much more host CPU.** WindowServer saved about 5–8 points;
   the host spent 10–50 more. A window drag shows it plainly: Core Animation moves one layer
   (about 6%), the engine repaints the whole surface (55%).
2. **The main thread waited for the GPU.** `paint()` blocked on every frame (`dg_wait`); under
   engine planes about 69% of main's commit time was spent blocked there.
3. **Latency.** About one extra frame in stargate and the calendar.
4. **Double painting.** Under motion the engine painted twice a refresh (`sharpen`).
5. **Full-window copies.** Each present copied a window per plane; each plane held three
   window-sized surfaces, about 49 MB a plane at 2560×1600.
6. **Fixed memory.** GPU memory rose from 1.3 MB to 168 MB at the first drawing: Vello's
   buffers are 165 MB, sized for its large-scene benchmark. Above that: the quad painter's
   sprite texture and glyph atlas (80 MB), the texture pool (up to 192 MB), kept layers
   (80–99 MB).
7. **Unpredictable GPU churn.** Over 25 s of tempest the engine allocated 41.5 GB of picture
   textures, about 1.6 GB/s, because glow and blur layers come in sizes the pool (at most four
   a size) does not hold. DT, 2026-10-31: each path involving the engine had run into one or
   more roadblocks, and a "glow" optimization can't be the answer when a Declare program can
   use any number of unpredictable, potentially resource-explosive effects.

## 5. The decision

- 2026-10-29: DT proposed stopping — he had looked for any kind of win and could not see one.
- 2026-10-31: on the Mac, no engine; Core Animation layers and CPU-rendered drawings. The
  engine is what supports `render=gpu` in the browser.
- 2026-11-01: the engine stripped from the Mac build (the `DECLARE_GPU` build option, 19
  conditional blocks, the engine switches and control verbs, `GpuHost` and the C bridge),
  and the code archived. The engine-free app: 8.7 MB, gate 28/28, shell 11/11.
- 2026-11-27: restated — no means was found by which the engine could make Declare programs
  run faster on the Mac host.
- 2026-12-02: the archive deleted.

## 6. What the trial left behind

**In the Mac host:**
- Frame-stage timing: `framemarks` (tick, input, made, flush, apply, applied), the display
  capture tool and its markers.
- The finding that the runtime held every frame for one refresh (about 8 ms) before main saw
  it. That led to the runtime running its frame on its own display link and sending its
  changes as the frame ends — validated on 2026-11-27 and now the only path.
- Planes, and the native field work, built on Core Animation.

**For the browser's GPU renderer**, where the engine stays:
- The glow and blur churn (wall 7) is the engine's own, so it applies to `render=gpu` too.
- Vello's 165 MB lands in the browser's GPU process.
- A retained compositor makes rigid motion nearly free; an engine that redraws can win only
  where content changes inside views.
- Unported: during the trial the engine gained a reduced-size blur for wide drop shadows
  (blurred at about 6 texels of σ and read back bilinearly), texture size classes (steps to
  1024, then four to an octave) so that textures whose size varies frame to frame are reused,
  and filter chains in one compute pass. They were part of the Mac work and were not carried
  into the browser engine; the churn in wall 7 is what they were aimed at.

## Sources

The session transcript of 2026-10-27 to 2026-12-02 (the measurements, and DT's words); the
GPU handoff ([`tools/internal/gpu/HANDOFF.md`](../../tools/internal/gpu/HANDOFF.md)); the
benchmark notes ([`tools/internal/gpu/BENCHMARKS.md`](../../tools/internal/gpu/BENCHMARKS.md));
[adaptive-draw-cache.md](adaptive-draw-cache.md); [native-host.md](native-host.md).
