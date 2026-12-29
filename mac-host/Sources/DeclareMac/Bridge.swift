// Bridge — the JavaScriptCore host: the runtime's world, furnished.
//
// docs/system-design/native-host.md §4: the seam carries FINAL GEOMETRY down
// and events up, and nothing is read back on the hot path. This file owns the
// JS context, installs `__declareMacHost` (the primitives mac-env.js builds a
// browser-shaped world from), evaluates the two scripts, and drives the frame
// pump. Everything visual belongs to LayerTree.

import AppKit
import JavaScriptCore
import DeclareKernel
import CoreText

final class Bridge {
    /// Created ON the runtime thread (see THE RUNTIME THREAD) — its JSC timers
    /// bind to that thread's run loop, and the main thread never takes the
    /// JS lock.
    private(set) var ctx: JSContext!
    private(set) var tree: LayerTree!
    lazy var media = MediaEngine(bridge: self)
    lazy var clips = ClipEngine(bridge: self)
    private weak var view: DeclareView?
    /// The window this runtime renders into — whose control channel hears its loads.
    weak var program: ProgramWindow?
    private var timers: [Int: Timer] = [:]
    /// The frame request, readable at the tick from ANY thread: the runtime
    /// asks for its next animation frame from its own thread, and a request
    /// that only landed on main by an async hop could miss the very next
    /// tick (measured: 5% of frames doubled to 16 ms in a tight rAF loop).
    /// The flag is set under a lock at once; the hop below only un-pauses.
    private var _frameRequested = false
    private let frameLock = NSLock()
    private var frameRequested: Bool {
        get { frameLock.lock(); defer { frameLock.unlock() }; return _frameRequested }
        set { frameLock.lock(); _frameRequested = newValue; frameLock.unlock() }
    }
    private var caLink: CADisplayLink?
    /// DECLARE_MAINTRACE (dev): main's ticks and commit applies since `statsreset`, for telling
    /// whether a refresh main missed was spent applying the runtime's commits (`maintrace`).
    static let mainTrace = Env.vars["DECLARE_MAINTRACE"] != nil
    /// A main tick: its vsync, its period, when the callback ran, when its scroll step ended,
    /// and whether a scroll is live or moved (s, CACurrentMediaTime's clock).
    struct MainTick { var vsync, period, entry, stepEnd: Double; var live, moved: Bool }
    var mainTicks: [MainTick] = []
    /// Commit applies on main: start, end (s), and how many commits each held.
    var mainApplies: [(start: Double, end: Double, n: Int)] = []
    private var images: [Int: CGImage] = [:]
    private let imagesLock = NSLock()
    /// A drawing finished on the runtime thread (`drawRaster`): its recording
    /// decoded once, and the bitmap when the render server cannot take it as
    /// layers. Taken by main when its DRAW op is applied — each exactly once.
    struct FinishedDrawing {
        let list: Recording
        let bitmap: (image: CGImage, geom: (x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat, scale: CGFloat))?
    }
    private var drawings: [Int: FinishedDrawing] = [:]
    private var nextDrawing = 1
    private let drawingsLock = NSLock()
    /// What making drawings cost, for the stats window (under drawingsLock):
    /// how many, the time, and per view the time and the pixels.
    private var drawStats = (n: 0, ms: 0.0, msByNode: [Int: Double](), pxByNode: [Int: Double]())
    private var pathCache: [String: CGPath] = [:]
    private let pathLock = NSLock()

    // ── THE RUNTIME THREAD (2026-09-10) ─────────────────────────────────────
    //
    // The runtime's JSContext lives on its own thread; the main thread owns
    // AppKit, the layer tree and the scroll process — the split a browser
    // makes between its page thread and its compositor. Every Swift → JS call
    // is an ASYNC post (`call`), so the main thread never waits on the
    // runtime: a 30 ms settle no longer stalls a wheel, a glide, a bar drag, a
    // pointer's tracking. Every JS → Swift primitive is one of three shapes —
    // thread-safe (CoreText, CGPath, disk), an async hop to main (UI, media,
    // the frame request), or a SYNC hop to main only where the runtime needs
    // the answer (`richLayout`: TextKit is main-only) — which is deadlock-free
    // exactly because the main thread never blocks on this thread. THE RULE:
    // nothing on main ever waits for the runtime — creating it included; a
    // value from JS (eval, bench) comes back by a callback.
    //
    // WHY A REAL THREAD WITH A RUN LOOP, not a dispatch queue: JavaScriptCore
    // binds its own timers (GC activity, the incremental sweeper) to the run
    // loop of the thread that CREATED the VM, and those timers take the JS
    // lock when they fire. A context created on main deadlocked — measured on
    // the homepage: main in JSRunLoopTimer waiting for the lock, the runtime
    // holding it inside a callback and waiting on main for richLayout. So the
    // context is created HERE, and this thread runs a real CFRunLoop for JSC's
    // timers and ours; a GCD queue could not host that (its threads are
    // recycled, and a run loop nobody runs never fires).
    private final class RuntimeThread: Thread {
        let ready = DispatchSemaphore(value: 0)
        private(set) var loop: CFRunLoop!
        /// The same loop as a RunLoop, for the runtime's display link.
        private(set) var runLoop: RunLoop!
        /// This thread's mach port, for its CPU time (`Bridge.threadCPU`).
        private(set) var port: thread_act_t = 0
        override func main() {
            port = mach_thread_self()
            loop = CFRunLoopGetCurrent()
            runLoop = RunLoop.current
            // a port keeps the loop alive with nothing else scheduled
            RunLoop.current.add(Port(), forMode: .common)
            ready.signal()
            while !isCancelled { RunLoop.current.run(mode: .default, before: .distantFuture) }
        }
    }
    private let runtimeThread: RuntimeThread = {
        let t = RuntimeThread()
        t.name = "com.davidtemkin.declare.runtime"
        // A browser page's script runs on a main thread with an 8 MB stack; a secondary
        // thread's default is 512 KB, and JavaScriptCore's stack limit is set from it. The
        // same program has to find the same room here.
        t.stackSize = 8 << 20
        t.qualityOfService = .userInteractive
        t.start()
        t.ready.wait()
        return t
    }()
    var onRuntimeThread: Bool { Thread.current === runtimeThread }
    /// Which files this window's program may read.
    let files = FileAccess()
    /// Run on the runtime thread — now if already there, else posted in order.
    ///
    /// Posted through `perform(_:on:with:)`, a mach-port run-loop source:
    /// `CFRunLoopPerformBlock` + `CFRunLoopWakeUp` can DROP a wake that lands
    /// while the loop is between two `run` calls, and the block then waits for
    /// whatever next wakes the loop — measured on weather's city expand as
    /// 75–90 ms commit gaps with both threads idle.
    func onRuntime(_ f: @escaping () -> Void) {
        if onRuntimeThread { f(); return }
        Bridge.poster.perform(#selector(RuntimePoster.run(_:)), on: runtimeThread, with: PostedBlock(f), waitUntilDone: false)
    }
    private final class PostedBlock: NSObject { let f: () -> Void; init(_ f: @escaping () -> Void) { self.f = f } }
    private final class RuntimePoster: NSObject { @objc func run(_ b: PostedBlock) { b.f() } }
    private static let poster = RuntimePoster()
    /// LIVE RESIZE: the one BOUNDED wait main makes for the runtime after init
    /// (WebKit's own move — the UI process waits briefly for the web process
    /// after a resize so the frame and its content land together). Returns
    /// once a commit newer than `serial` has been applied, or after `timeout`.
    /// Deadlock-free: the wait RUNS the main run loop, so the runtime's
    /// main.sync hop (richLayout) and the commit's own main.async hop both
    /// execute inside it; a slow settle simply lets the frame show early.
    func waitForCommit(after serial: Int, timeout: TimeInterval) {
        let deadline = Date().addingTimeInterval(timeout)
        while commitCount <= serial, Date() < deadline {
            RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.002))
        }
    }

    /// AppKit facts the runtime asks for synchronously, cached on main so the
    /// runtime thread never touches a window: the backing scale and the theme.
    var cachedScale: CGFloat = 2
    var cachedAppearance = "light"
    // commit-pipeline instrumentation (benchmarks)
    /// Where the process's CPU goes, by layer (`stats` LAYERS line): each thread's CPU time
    /// (mach thread_info), the process's (getrusage), and the runtime thread's calls into
    /// the host that are not JavaScript — text measuring and decoding commits. Those two are
    /// timed per call, so only in a host launched with DECLARE_METER (tools/internal/gpu/costs.mjs).
    static let meter = Env.vars["DECLARE_METER"] != nil
    /// DECLARE_STATS_AFTER: seconds after boot before commits are recorded (`stats`). Read
    /// once: an environment read per commit, on main, is measurable.
    static let statsAfter = Double(Env.vars["DECLARE_STATS_AFTER"] ?? "0") ?? 0
    static func threadCPU(_ port: thread_act_t) -> Double {
        var info = thread_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info_data_t>.size / MemoryLayout<integer_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { thread_info(port, thread_flavor_t(THREAD_BASIC_INFO), $0, &count) }
        }
        guard kr == KERN_SUCCESS else { return 0 }
        return Double(info.user_time.seconds + info.system_time.seconds) * 1000
            + Double(info.user_time.microseconds + info.system_time.microseconds) / 1000
    }
    static func processCPU() -> Double {
        var u = rusage()
        getrusage(RUSAGE_SELF, &u)
        return Double(u.ru_utime.tv_sec + u.ru_stime.tv_sec) * 1000 + Double(u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1000
    }
    private let mainPort: thread_act_t = pthread_mach_thread_np(pthread_self())
    private var cpuAtReset = (runtime: 0.0, main: 0.0, process: 0.0)
    private var measureMs = 0.0, measureN = 0, decodeMs = 0.0
    var commitCount = 0
    var commitMsTotal = 0.0
    var commitMsMax = 0.0
    var commitBytes = 0
    /// Per-commit durations and the gaps between them — the honest measure of
    /// smoothness under a real gesture (a hitch is a long gap, not a long mean).
    var commitDurations: [Double] = []
    var commitGaps: [Double] = []
    /// Did each commit make the frame it was made for? A commit that finishes
    /// after its display-link tick's target time is shown a frame (or more) later.
    /// Times on the display link's own clock (CACurrentMediaTime).
    var madeFrame = 0
    var missedFrame = 0
    var missedByMs: [Double] = []
    var lastCommitAt: CFAbsoluteTime = 0
    /// Gaps between commits that actually carried geometry.
    var geomGaps: [Double] = []
    var lastGeomCommitAt: CFAbsoluteTime = 0
    /// The WHOLE resize path, not just the commit: __declareResize +
    /// __declareSettle (the runtime re-laying out) and then the pump that
    /// carries the ops down. All on the main thread, all in one gesture.
    var resizeN = 0
    var resizeMs = 0.0, resizeJsMs = 0.0, resizeSettleMs = 0.0, resizePumpMs = 0.0, resizeMaxMs = 0.0
    var linkTicks = 0
    var pumps = 0
    var firstCommitAt: CFAbsoluteTime = 0
    let startedAt = CFAbsoluteTimeGetCurrent()
    var onTitle: ((String) -> Void)?
    /// A ⌘ chord posted to the walk first (DeclareView.performKeyEquivalent)
    /// has been answered: `taken` false = nothing in the program took it, so
    /// the host's own menu may (key-bindings.md).
    var onKeyAnswer: ((Int, Bool) -> Void)?
    /// The Inspector's open state, pushed from JS when it changes.
    var onInspector: ((Bool) -> Void)?
    var onBootFailed: ((String) -> Void)?
    /// `app.openURL(url)` / `app.openWindow(url)` — the program asking to go
    /// somewhere. `newWindow` distinguishes the two verbs.
    var onNavigate: ((String, Bool) -> Void)?
    /// The runtime's history mirror (mac-boot wireMacHistory): the app's
    /// (location, waypoint) pair changed in a settle — (loc, step, verb, the
    /// id of the entry the app is now on). The window keeps the trail; the
    /// program keeps what it knows about each entry under that id (where the
    /// user was scrolled — mac-boot, runtime scroll-places).
    var onHistoryEntry: ((String, String, String, String) -> Void)?
    /// Make the CURRENT trail entry agree with the app — after a boot or a
    /// traversal (the web's square-by-replace): (loc, step, id).
    var onHistorySquare: ((String, String, String) -> Void)?
    /// The program's own Back or Forward (`app.history.back()` / `forward()`):
    /// -1 or 1. The window moves its trail as its arrows do.
    var onHistoryMove: ((Int) -> Void)?

    /// Tell the program whether its own Back and Forward would move: whether the
    /// trail's neighbour that way is a stop of this same program
    /// (`app.history.canGoBack` / `canGoForward`).
    func historyCan(back: Bool, forward: Bool) {
        onRuntime { [weak self] in
            self?.ctx.evaluateScript("globalThis.__declareHistoryCan && __declareHistoryCan(\(back), \(forward))")
        }
    }

    /// Drive the live program to a history entry — the popstate direction. The
    /// runtime restores the step directly, the address through `follow` (so
    /// the app's onFollow hook applies — pass, redirect, veto), lands where the
    /// user was on that entry (its id), then squares the entry back through
    /// historySquare.
    func travel(loc: String, step: String, id: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [loc, step, id]),
              let args = String(data: data, encoding: .utf8) else { return }
        onRuntime { [weak self] in
            self?.ctx.evaluateScript("globalThis.__declareTravel && __declareTravel.apply(null, \(args))")
        }
    }
    /// Fired ONCE per `boot()`, when the program first puts something on screen
    /// or gives up trying. "The window is no longer starting" — which is what
    /// ends the dock bounce and releases the deferred activation.
    var onReady: (() -> Void)?
    private var bootPending = false
    private func settleBoot() {
        guard bootPending else { return }
        bootPending = false
        onReady?()
    }
    /// A BOOT TIMELINE, on `DECLARE_BOOTLOG=1`. Startup is a ladder — evaluate
    /// the runtime, maybe fetch and evaluate a 5.9MB compiler, fetch the
    /// library, compile, instantiate, commit — and a single "2.4s" says nothing
    /// about which rung costs what. Every mark is elapsed-since-process-start,
    /// so the log reads as a timeline rather than a set of durations to add up.
    static let bootLog = Env.vars["DECLARE_BOOTLOG"] != nil
    func mark(_ label: String, _ detail: String = "") {
        guard Bridge.bootLog else { return }
        NSLog("[boot] %7.0fms  %@ %@", (CFAbsoluteTimeGetCurrent() - startedAt) * 1000, label, detail)
    }

    /// The last load or compile failure, kept whether or not it was ever shown.
    /// Under the control channel nothing is shown (see `showError`), so this is
    /// how a harness learns that a program failed rather than merely rendered
    /// nothing — read it with `lasterror`.
    private(set) var lastError: String?

    /// The ONE network session, deliberately cache-LESS. URLSession's own disk
    /// cache is not merely redundant here, it is wrong: fetch() already refuses
    /// it (`.reloadIgnoringLocalCacheData`, see the note there) because a cached
    /// body once outlived the file it came from, and the compile cache
    /// (CompileService) owns freshness, checking every source by its hash. Leaving the shared session in place for
    /// images meant the OS cache filled up anyway — and under TWO identities,
    /// since Foundation keys it by executable name when the bare binary runs and
    /// by bundle id when the .app does (~/Library/Caches/DeclareMac and
    /// …/com.davidtemkin.declare.host, a megabyte each). One cache, ours.
    static let net: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()

    init(view: DeclareView) {
        self.view = view
        self.tree = LayerTree(bridge: self, view: view)
        cachedAppearance = Bridge.appearance()
        // CREATING THE RUNTIME IS POSTED, NOT WAITED FOR. It was the one place main
        // waited on this thread — context creation and the platform scripts —
        // and on a cold launch (the first after a build: nothing cached, files
        // cold) that wait ran long enough to beachball a window already on
        // screen. Nothing on main reads the context: every use is posted, and
        // this thread runs posts in order, so whatever main sends next (the boot,
        // the first frame request) simply queues behind this.
        onRuntime { [self] in
            ctx = JSContext()
            ctx.exceptionHandler = { _, e in
                NSLog("[Declare] JS exception: %@", e?.toString() ?? "?")
                if let stack = e?.objectForKeyedSubscript("stack")?.toString() { NSLog("[Declare]   %@", stack) }
            }
            mark("ctx created")
            // THE KERNEL (docs/system-design/kernel.md, Phase D): the C kernel in
            // this binary, installed as `__declareNativeKernel` before the runtime
            // loads — the runtime binds it; it carries no other.
            declare_kernel_install(ctx.jsGlobalContextRef)
            install()
            loadScripts()
            mark("runtime scripts evaluated")
        }
        startDisplayLink()
    }

    // ── the host primitive surface ──────────────────────────────────────────

    private func install() {
        let host = JSValue(newObjectIn: ctx)!

        host.setObject({ (level: String, msg: String) in
            NSLog("[Declare:%@] %@", level, msg)
        } as @convention(block) (String, String) -> Void, forKeyedSubscript: "log")

        // performance.now() must be MONOTONIC and share the display link's time
        // base: animation start times are captured from this clock and compared
        // against the frame timestamp below. An epoch clock (Date) is neither —
        // it can step under NTP, and it cannot be compared with a frame's
        // presentation time at all.
        host.setObject({ () -> Double in
            CACurrentMediaTime() * 1000
        } as @convention(block) () -> Double, forKeyedSubscript: "now")

        // declare-profile --mac records from the first settle, as in a browser: the
        // runtime reads this before it loads (mac-env.js → __declareProfileAtBoot)
        host.setObject(Env.vars["DECLARE_PROFILE_AT_BOOT"] != nil, forKeyedSubscript: "profileAtBoot")

        // A commit: the ops as JSON, and the GEOM ops as records of six numbers (mac-backend.ts
        // emitGeom) when the runtime sends them that way — the bulk of a moving frame, kept
        // out of JSON on both sides.
        let enqueue: (String, [Double]) -> Void = { [weak self] json, geoms in
            guard let self else { return }
            // the JSON is decoded HERE, on the runtime thread; the layer tree
            // applies the decoded ops on main, in order, one hop later
            let d0 = Bridge.meter ? CFAbsoluteTimeGetCurrent() : 0
            let ops = LayerTree.decode(json)
            if Bridge.meter { self.decodeMs += (CFAbsoluteTimeGetCurrent() - d0) * 1000 }
            let bytes = json.utf8.count
            let head = self.statsTracing ? String(json.prefix(180)) : ""
            // the target of the runtime tick that produced these ops
            let due = self.runtimeTick.target
            let apply: () -> Void = { [weak self] in
            guard let self else { return }
            let t0 = CFAbsoluteTimeGetCurrent()
            // the host's tick follows what the runtime shows (frost, scroll facts)
            self.wantHostTick()
            if self.statsTracing, self.firstCommits.count < 4 { self.firstCommits.append(head) }
            Watchdog.shared.during("layer commit (\(ops.count) ops)") { self.tree.apply(ops: ops, geoms: geoms) }
            let dt = (CFAbsoluteTimeGetCurrent() - t0) * 1000
            if due > 0 {
                let late = (CACurrentMediaTime() - due) * 1000
                if late > 0 { self.missedFrame += 1; if self.missedByMs.count < 4000 { self.missedByMs.append(late) } } else { self.madeFrame += 1 }
            }
            self.commitCount += 1
            self.commitMsTotal += dt
            self.commitMsMax = max(self.commitMsMax, dt)
            self.commitBytes += bytes
            // Only record once boot has settled: boot flushes directly (mounting
            // islands, rich-text heights) and would otherwise dominate the
            // percentiles for a gesture that happens seconds later.
            let recording = (t0 - self.startedAt) > Bridge.statsAfter
            if recording, self.commitDurations.count < 4000 {
                self.commitDurations.append(dt)
                if self.lastCommitAt > 0 { self.commitGaps.append((t0 - self.lastCommitAt) * 1000) }
            }
            // A gap between MOTION commits is the honest smoothness measure. A
            // gap after a bookkeeping-only commit (a visibility toggle before the
            // gesture has moved anything) is not a dropped frame — nothing needed
            // drawing. Counting those reported a "regression" that was only two
            // VISIBLE ops coalescing into one frame instead of two.
            if self.tree.sawGeom {
                if self.lastGeomCommitAt > 0 {
                    self.geomGaps.append((t0 - self.lastGeomCommitAt) * 1000)
                }
                self.lastGeomCommitAt = CFAbsoluteTimeGetCurrent()
            }
            self.lastCommitAt = CFAbsoluteTimeGetCurrent()
            if self.firstCommitAt == 0 { self.firstCommitAt = CFAbsoluteTimeGetCurrent(); self.mark("FIRST COMMIT") }
            self.settleBoot()                      // something is on screen now
            ControlChannel.reporting(for: self.program)?.noteCommitted()   // a rig waiting on this load hears `ok`
            }
            self.commitLock.lock()
            self.waiting.append(apply)
            let schedule = !self.drainScheduled
            self.drainScheduled = true
            self.commitLock.unlock()
            if schedule { DispatchQueue.main.async { [weak self] in self?.drainCommits() } }
        }
        host.setObject({ (json: String) in enqueue(json, []) } as @convention(block) (String) -> Void, forKeyedSubscript: "commit")
        host.setObject({ (json: String, geoms: JSValue, n: Int) in
            // copied out of the typed array in place, on the runtime thread
            let g = Self.withTypedArray(geoms, kJSTypedArrayTypeFloat64Array, as: Double.self, { Array($0.prefix(n * 6)) }) ?? []
            enqueue(json, g)
        } as @convention(block) (String, JSValue, Int) -> Void, forKeyedSubscript: "commitGeom")

        host.setObject({ [weak self] (text: String, font: String, ls: Double) -> [Double] in
            guard Bridge.meter else { return TextEngine.measure(text: text, font: font, letterSpacing: ls, scale: self?.cachedScale ?? 2) }
            let m0 = CFAbsoluteTimeGetCurrent()
            let r = TextEngine.measure(text: text, font: font, letterSpacing: ls, scale: self?.cachedScale ?? 2)
            if let self { self.measureMs += (CFAbsoluteTimeGetCurrent() - m0) * 1000; self.measureN += 1 }
            return r
        } as @convention(block) (String, String, Double) -> [Double], forKeyedSubscript: "measure")

        host.setObject({ [weak self] (handle: Int) -> [Double] in
            guard let img = self?.image(handle) else { return [0, 0] }
            return [Double(img.width), Double(img.height)]
        } as @convention(block) (Int) -> [Double], forKeyedSubscript: "imageSize")

        // A DRAWING IS FINISHED HERE, on the runtime thread — the Declare side
        // of the line, as a canvas is drawn on the page's thread in a browser.
        // A recording the render server can take as layers answers 0 and main
        // describes it (LayerDescribe); anything else is replayed into a bitmap
        // now and answered by handle, which its DRAW op carries to main. Main
        // only shows pictures: a slow drawing slows the settle, never the app.
        // The recording crosses ONCE, as its binary form (mac-backend.ts encodeRecording):
        // the typed arrays are read in place through JavaScriptCore's C API and
        // decoded here, and the DRAW op carries only the handle this returns —
        // positive when a bitmap was made, negative when main will describe the
        // recording as layers, 0 when there was nothing to make.
        host.setObject({ [weak self] (id: Int, nums: JSValue, at: JSValue, strs: JSValue,
                                      bx: Double, by: Double, bw: Double, bh: Double, density: Double, pixelated: Double) -> Double in
            guard let self else { return 0 }
            let t0 = CFAbsoluteTimeGetCurrent()
            // copied out once (two memcpys): the recording is read here, and later
            // on main when it is described, long after this call has returned
            guard let q = Self.withTypedArray(nums, kJSTypedArrayTypeFloat64Array, as: Double.self, { Array($0) }),
                  let a = Self.withTypedArray(at, kJSTypedArrayTypeUint32Array, as: UInt32.self, { Array($0) })
            else { return 0 }
            let list = Recording(nums: q, at: a, strs: (strs.toArray() as? [String]) ?? [],
                                 bx: CGFloat(bx), by: CGFloat(by), bw: CGFloat(bw), bh: CGFloat(bh))
            var bitmap: (image: CGImage, geom: (x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat, scale: CGFloat))?
            // a pixelated drawing (`scaling`) is always a bitmap — at one pixel
            // per unit, the density it arrives with — never described as layers
            if pixelated != 0 || !(LayerTree.layersOn && LayerDescribe.describable(list, scale: self.cachedScale)) {
                guard let made = DrawReplay.bitmap(list, density: CGFloat(density), bridge: self) else { return 0 }
                bitmap = made
                if let dumpId = Env.vars["DECLARE_DUMP_DRAW"], Int(dumpId) == id {
                    let url = URL(fileURLWithPath: ControlChannel.scratchDir + "/draw-\(id).png")
                    if let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) {
                        CGImageDestinationAddImage(dest, made.image, nil); CGImageDestinationFinalize(dest)
                        NSLog("[draw] dumped id=%d to %@", id, url.path)
                    }
                }
            }
            let ms = (CFAbsoluteTimeGetCurrent() - t0) * 1000
            self.drawingsLock.lock(); defer { self.drawingsLock.unlock() }
            if let b = bitmap {
                self.drawStats.n += 1
                self.drawStats.ms += ms
                self.drawStats.msByNode[id, default: 0] += ms
                self.drawStats.pxByNode[id, default: 0] += Double(b.image.width * b.image.height)
            }
            let h = self.nextDrawing
            self.nextDrawing += 1
            self.drawings[h] = FinishedDrawing(list: list, bitmap: bitmap)
            return Double(bitmap != nil ? h : -h)
        } as @convention(block) (Int, JSValue, JSValue, JSValue, Double, Double, Double, Double, Double, Double) -> Double,
           forKeyedSubscript: "drawRaster")

        // Timers — run-loop timers on the RUNTIME thread's loop (this block
        // runs there), so a fire lands in JS with no hop.
        host.setObject({ [weak self] (id: Int, ms: Int, repeats: Int) in
            guard let self else { return }
            let t = Timer(timeInterval: Double(ms) / 1000.0, repeats: repeats == 1) { [weak self] _ in
                guard let self else { return }
                if repeats != 1 { self.timers.removeValue(forKey: id) }
                self.call("__declareTimerFire", [id])
                self.needsFrame()
            }
            RunLoop.current.add(t, forMode: .common)
            self.timers[id]?.invalidate()
            self.timers[id] = t
        } as @convention(block) (Int, Int, Int) -> Void, forKeyedSubscript: "timer")

        host.setObject({ [weak self] (id: Int) in
            self?.timers.removeValue(forKey: id)?.invalidate()
        } as @convention(block) (Int) -> Void, forKeyedSubscript: "clearTimer")

        host.setObject({ [weak self] in self?.needsFrame() } as @convention(block) () -> Void,
                       forKeyedSubscript: "needFrame")

        host.setObject({ [weak self] () -> Double in
            Double(self?.cachedScale ?? 2)
        } as @convention(block) () -> Double, forKeyedSubscript: "scale")

        host.setObject({ [weak self] () -> String in
            self?.cachedAppearance ?? "light"
        } as @convention(block) () -> String, forKeyedSubscript: "appearance")

        // The person: their languages, their display settings (Person.swift).
        host.setObject({ Person.languages } as @convention(block) () -> [String], forKeyedSubscript: "languages")
        host.setObject({ Person.prefers } as @convention(block) () -> String, forKeyedSubscript: "prefers")

        // NAVIGATION, from the program to the window (mac-boot navTick). The
        // program says WHERE; the host decides what a window is — which is the
        // whole point of the channel, and why `newWindow` is the host's word and
        // not the program's.
        host.setObject({ [weak self] (url: String, newWindow: Bool) in
            DispatchQueue.main.async { self?.onNavigate?(url, newWindow) }
        } as @convention(block) (String, Bool) -> Void, forKeyedSubscript: "navigate")

        host.setObject({ [weak self] (title: String) in
            DispatchQueue.main.async { self?.onTitle?(title) }
        } as @convention(block) (String) -> Void, forKeyedSubscript: "setTitle")

        // A key the host posted with an id (a ⌘ chord, the walk first): did the
        // program take it? Answered after the fact — the host never waits on the
        // runtime, which itself waits on main for rich-text layout.
        host.setObject({ [weak self] (id: Int, taken: Bool) in
            DispatchQueue.main.async { self?.onKeyAnswer?(id, taken) }
        } as @convention(block) (Int, Bool) -> Void, forKeyedSubscript: "keyAnswer")

        // HISTORY, from the program to the window — the pair mirror's two
        // outward verbs (see onHistoryEntry / onHistorySquare).
        host.setObject({ [weak self] (loc: String, step: String, verb: String, id: String) in
            DispatchQueue.main.async { self?.onHistoryEntry?(loc, step, verb, id) }
        } as @convention(block) (String, String, String, String) -> Void, forKeyedSubscript: "historyEntry")

        host.setObject({ [weak self] (loc: String, step: String, id: String) in
            DispatchQueue.main.async { self?.onHistorySquare?(loc, step, id) }
        } as @convention(block) (String, String, String) -> Void, forKeyedSubscript: "historySquare")

        host.setObject({ [weak self] (dir: Int) in
            DispatchQueue.main.async { self?.onHistoryMove?(dir) }
        } as @convention(block) (Int) -> Void, forKeyedSubscript: "historyMove")

        // PAGE ISLANDS (WebIsland): the runtime's link to each DOMIsland's web view —
        // what a view shows ("" takes it down), and the link's messages to the page
        // (mac-boot.js linkPage).
        host.setObject({ [weak self] (id: Int, json: String) in
            DispatchQueue.main.async {
                self?.tree?.mountWeb(id, json)
            }
        } as @convention(block) (Int, String) -> Void, forKeyedSubscript: "webMount")
        host.setObject({ [weak self] (id: Int, json: String) in
            DispatchQueue.main.async {
                self?.tree?.webMessage(id, json)
            }
        } as @convention(block) (Int, String) -> Void, forKeyedSubscript: "webSend")

        // The Inspector opened or closed. PUSHED from JS rather than polled:
        // mounting is async (compile, then mount), so the titlebar control read
        // `false` if it asked immediately after asking for the toggle — and
        // polling every frame would mean a Swift→JS call per frame to serve a
        // button that changes twice a session.
        host.setObject({ [weak self] (open: Bool) in
            DispatchQueue.main.async { self?.onInspector?(open) }
        } as @convention(block) (Bool) -> Void, forKeyedSubscript: "inspectorState")

        // A load is beginning (browser/mac-boot.js `__declareBoot`): retire the
        // previous verdict. Every in-process navigation comes through here,
        // including a rig's own `eval __declareBoot(…)`, which is why the
        // announcement lives in the JS rather than in whichever Swift called it.
        host.setObject({ [weak self] (url: String) in
            DispatchQueue.main.async {
                if !url.contains("library/platform-apps/error/") { ControlChannel.reporting(for: self?.program)?.clearLoadFailure() }
            }
        } as @convention(block) (String) -> Void, forKeyedSubscript: "loadStarting")

        host.setObject({ [weak self] (msg: String) in
            DispatchQueue.main.async {
                self?.lastError = msg
                // Publish it where a harness sees it without having to ask
                // (Control.swift's sidecar): an automated caller is shown
                // nothing, so this is the only signal it gets.
                ControlChannel.reporting(for: self?.program)?.noteLoadFailure(msg)
                // settleBoot FIRST: it is what puts the window on screen, and
                // `onBootFailed` runs a modal for a person — which would otherwise
                // sit over an invisible window and block the run loop before it
                // could appear.
                self?.settleBoot()          // gave up — still no longer "starting"
                self?.onBootFailed?(msg)
            }
        } as @convention(block) (String) -> Void, forKeyedSubscript: "bootFailed")

        host.setObject({ (u: String) in
            External.open(u)
        } as @convention(block) (String) -> Void, forKeyedSubscript: "openExternal")

        // Networking: URLSession is the whole stack (TLS, cookies, cache). The
        // env's fetch (mac-env.js) drives these two; the reply comes back as
        // __declareFetchHead / __declareFetchChunk / __declareFetchEnd.
        host.setObject({ [weak self] (id: Int, method: String, urlStr: String, headersJSON: String, bodyB64: String) in
            self?.fetchStart(id: id, method: method, urlStr: urlStr, headersJSON: headersJSON, bodyB64: bodyB64)
        } as @convention(block) (Int, String, String, String, String) -> Void, forKeyedSubscript: "fetchStart")
        host.setObject({ (id: Int) in
            NetStream.shared.cancel(id: id)
        } as @convention(block) (Int) -> Void, forKeyedSubscript: "fetchCancel")

        // Files.pick: the open panel, as a sheet on this window; answered with
        // the chosen files' records (Files.swift) on __declareFilesPicked
        host.setObject({ [weak self] (id: Int, optionsJSON: String) in
            DispatchQueue.main.async {
                FileRecords.pick(optionsJSON: optionsJSON, in: self?.view?.window) { urls in
                    DispatchQueue.global(qos: .userInitiated).async {
                        let records = FileRecords.of(urls)
                        self?.files.choose(records)
                        self?.call("__declareFilesPicked", [id, FileRecords.json(records)])
                        self?.needsFrame()
                    }
                }
            }
        } as @convention(block) (Int, String) -> Void, forKeyedSubscript: "pickFiles")

        // FilePicker.save: the save panel, as a sheet on this window, opening in
        // Downloads; answered on __declareFileSaved with whether it was saved
        host.setObject({ [weak self] (id: Int, optionsJSON: String, base64: String) in
            DispatchQueue.main.async {
                FileRecords.save(optionsJSON: optionsJSON, base64: base64, in: self?.view?.window) { ok in
                    self?.call("__declareFileSaved", [id, ok])
                    self?.needsFrame()
                }
            }
        } as @convention(block) (Int, String, String) -> Void, forKeyedSubscript: "saveFile")

        // Clipboard.copy: the representations written to the general pasteboard
        // (Clipboard.swift) — on main, where AppKit wants it
        host.setObject({ (json: String) in
            DispatchQueue.main.async { Clipboard.write(json: json) }
        } as @convention(block) (String) -> Void, forKeyedSubscript: "clipboardWrite")

        // LocalStorage: what a program keeps on this Mac (Storage.swift), answered at once
        host.setObject({ (op: String, name: String, text: String) -> [Any] in
            Storage.shared.ask(op, name, text)
        } as @convention(block) (String, String, String) -> [Any], forKeyedSubscript: "storage")

        // app.fullScreen written by the program: the window enters or leaves full
        // screen, if it is not there already (on main). The window's delegate says
        // when it has (ProgramWindow → __declareFullScreen), so the fact follows the
        // window either way, the window's own control included.
        host.setObject({ [weak self] (on: Bool) in
            DispatchQueue.main.async {
                guard let w = self?.program?.window else { return }
                if w.styleMask.contains(.fullScreen) != on { w.toggleFullScreen(nil) }
            }
        } as @convention(block) (Bool) -> Void, forKeyedSubscript: "setFullScreen")

        // app.unsavedChanges: the window's edited mark (the dot in its close
        // button), which ProgramWindow reads to ask before the window closes
        host.setObject({ [weak self] (on: Bool) in
            DispatchQueue.main.async { self?.program?.window.isDocumentEdited = on }
        } as @convention(block) (Bool) -> Void, forKeyedSubscript: "setUnsaved")

        // WebSocket (the env's WebSocket class): URLSessionWebSocketTask does
        // the protocol — the HTTP upgrade handshake, framing, ping/pong, the
        // closing handshake; the reply comes back as __declareWsOpen /
        // __declareWsMessage / __declareWsClose.
        host.setObject({ [weak self] (id: Int, urlStr: String, protocolsJSON: String) in
            guard let self else { return }
            SocketHub.shared.open(id: id, urlStr: urlStr, protocolsJSON: protocolsJSON, bridge: self)
        } as @convention(block) (Int, String, String) -> Void, forKeyedSubscript: "wsOpen")
        host.setObject({ (id: Int, payload: String, binary: Bool) in
            SocketHub.shared.send(id: id, payload: payload, binary: binary)
        } as @convention(block) (Int, String, Bool) -> Void, forKeyedSubscript: "wsSend")
        host.setObject({ (id: Int, code: Int, reason: String) in
            SocketHub.shared.close(id: id, code: code, reason: reason)
        } as @convention(block) (Int, Int, String) -> Void, forKeyedSubscript: "wsClose")

        host.setObject({ [weak self] (handle: Int, urlStr: String) in
            self?.loadImage(handle: handle, urlStr: urlStr)
        } as @convention(block) (Int, String) -> Void, forKeyedSubscript: "loadImage")

        // Web faces (FontRegistry). The env's FontFace shim drives these, so the
        // runtime's own Font loading (font.ts) runs here unchanged and first paint
        // waits for the bytes exactly as it does on the web.
        host.setObject({ [weak self] (handle: Int, urlStr: String, family: String, weight: String, italic: Bool) in
            self?.loadFont(handle: handle, urlStr: urlStr, family: family, weight: weight, italic: italic)
        } as @convention(block) (Int, String, String, String, Bool) -> Void, forKeyedSubscript: "loadFont")
        host.setObject({ (family: String, name: String, weight: String, italic: Bool) -> Bool in
            FontRegistry.registerLocal(family: family, name: name, weight: weight, italic: italic)
        } as @convention(block) (String, String, String, Bool) -> Bool, forKeyedSubscript: "registerLocalFont")
        host.setObject({ FontRegistry.clear() } as @convention(block) () -> Void,
                       forKeyedSubscript: "clearFonts")
        // One family withdrawn (the env's document.fonts.delete): a Font retired,
        // or a source replaced — font.ts removes a generation's faces as a unit.
        host.setObject({ [weak self] (family: String) in
            FontRegistry.remove(family: family)
            self?.needsFrame()
        } as @convention(block) (String) -> Void, forKeyedSubscript: "unloadFont")

        // Media (Media.swift): the env's media-element shim by handle. Audio is
        // a bare AVPlayer; a Video node additionally binds an AVPlayerLayer via
        // op MEDIA, so frames never cross the bridge.
        // (AVFoundation + its KVO belong to main; the verbs hop, in order.)
        host.setObject({ [weak self] (id: Int, _: String) in DispatchQueue.main.async { self?.media.create(id) } }
            as @convention(block) (Int, String) -> Void, forKeyedSubscript: "mediaCreate")
        host.setObject({ [weak self] (id: Int, url: String) in DispatchQueue.main.async { self?.media.load(id, self?.files.mayRead(url) == true ? url : "") } }
            as @convention(block) (Int, String) -> Void, forKeyedSubscript: "mediaLoad")
        host.setObject({ [weak self] (id: Int) in DispatchQueue.main.async { self?.media.play(id) } }
            as @convention(block) (Int) -> Void, forKeyedSubscript: "mediaPlay")
        host.setObject({ [weak self] (id: Int) in DispatchQueue.main.async { self?.media.pause(id) } }
            as @convention(block) (Int) -> Void, forKeyedSubscript: "mediaPause")
        host.setObject({ [weak self] (id: Int, t: Double) in DispatchQueue.main.async { self?.media.seek(id, t) } }
            as @convention(block) (Int, Double) -> Void, forKeyedSubscript: "mediaSeek")
        host.setObject({ [weak self] (id: Int, key: String, v: Double) in DispatchQueue.main.async { self?.media.set(id, key, v) } }
            as @convention(block) (Int, String, Double) -> Void, forKeyedSubscript: "mediaSet")

        // In-memory sounds (Clips.swift): the env's __declareClipHost by handle — clips decoded
        // once, a mixer per Audio, a player per voice. On main, in order, like the media verbs.
        host.setObject({ [weak self] (id: Int, url: String) in DispatchQueue.main.async { self?.clips.decode(id, self?.files.mayRead(url) == true ? url : "") } }
            as @convention(block) (Int, String) -> Void, forKeyedSubscript: "clipDecode")
        host.setObject({ [weak self] (id: Int) in DispatchQueue.main.async { self?.clips.sink(id) } }
            as @convention(block) (Int) -> Void, forKeyedSubscript: "clipSink")
        host.setObject({ [weak self] (id: Int, v: Double) in DispatchQueue.main.async { self?.clips.setVolume(id, v) } }
            as @convention(block) (Int, Double) -> Void, forKeyedSubscript: "clipVolume")
        host.setObject({ [weak self] (id: Int) in DispatchQueue.main.async { self?.clips.releaseSink(id) } }
            as @convention(block) (Int) -> Void, forKeyedSubscript: "clipRelease")
        host.setObject({ [weak self] (id: Int, sink: Int, clip: Int, offset: Double, loop: Bool, rate: Double) in
            DispatchQueue.main.async { self?.clips.start(id, sink: sink, clip: clip, offset: offset, loop: loop, rate: rate) }
        } as @convention(block) (Int, Int, Int, Double, Bool, Double) -> Void, forKeyedSubscript: "clipStart")
        host.setObject({ [weak self] (id: Int) in DispatchQueue.main.async { self?.clips.stop(id) } }
            as @convention(block) (Int) -> Void, forKeyedSubscript: "clipStop")
        host.setObject({ [weak self] (id: Int, on: Bool) in DispatchQueue.main.async { self?.clips.setLoop(id, on) } }
            as @convention(block) (Int, Bool) -> Void, forKeyedSubscript: "clipLoop")
        host.setObject({ [weak self] (id: Int, r: Double) in DispatchQueue.main.async { self?.clips.setRate(id, r) } }
            as @convention(block) (Int, Double) -> Void, forKeyedSubscript: "clipRate")

        // Shape-clip hit testing: Core Graphics owns the path, so it answers.
        host.setObject({ [weak self] (d: String, x: Double, y: Double) -> Bool in
            guard let self, let p = self.path(for: d) else { return true }
            return p.contains(CGPoint(x: x, y: y), using: .winding)
        } as @convention(block) (String, Double, Double) -> Bool, forKeyedSubscript: "pathHit")

        // Rich text: laid out by AppKit NOW (the flow's height is a fact the
        // settle needs), returning the height the runtime sizes the view to.
        // TextKit is main-only, and the settle needs the height NOW: the one
        // synchronous hop to main — safe because main never waits on the
        // runtime (see THE RUNTIME THREAD above).
        host.setObject({ [weak self] (id: Int, blocksJson: String, selectable: Bool, width: Double) -> [Any] in
            guard let self else { return [0, -1, 0, ""] }
            let work = { () -> [Any] in _ = self.tree.richLayout(id: id, blocksJson: blocksJson, selectable: selectable, width: CGFloat(width)); return self.tree.richFacts(id: id) }
            return Thread.isMainThread ? work() : DispatchQueue.main.sync(execute: work)
        } as @convention(block) (Int, String, Bool, Double) -> [Any], forKeyedSubscript: "richLayout")
        // The same flow at another width, and what a flow says of itself now (RichOverlay.facts).
        host.setObject({ [weak self] (id: Int, width: Double) -> [Any] in
            guard let self else { return [0, -1, 0, ""] }
            let work = { self.tree.richWidth(id: id, width: CGFloat(width)) }
            return Thread.isMainThread ? work() : DispatchQueue.main.sync(execute: work)
        } as @convention(block) (Int, Double) -> [Any], forKeyedSubscript: "richWidth")
        host.setObject({ [weak self] (id: Int) -> [Any] in
            guard let self else { return [0, -1, 0, ""] }
            let work = { self.tree.richFacts(id: id) }
            return Thread.isMainThread ? work() : DispatchQueue.main.sync(execute: work)
        } as @convention(block) (Int) -> [Any], forKeyedSubscript: "richFacts")
        host.setObject({ [weak self] (id: Int, slug: String) -> Double in
            guard let self else { return -1 }
            let work = { self.tree.richAnchor(id: id, slug: slug) }
            return Thread.isMainThread ? work() : DispatchQueue.main.sync(execute: work)
        } as @convention(block) (Int, String) -> Double, forKeyedSubscript: "richAnchor")

        // The flow's LINE CLAMP (RichText.maxLines). Same synchronous hop as the
        // layout above and for the same reason: the clamped height is a fact this
        // settle needs, since the stack below the flow is placed from it.
        host.setObject({ [weak self] (id: Int, lines: Int) -> [Any] in
            guard let self else { return [-1, -1, 0, ""] }
            let work = { () -> [Any] in self.tree.richClamp(id: id, lines: lines) < 0 ? [-1, -1, 0, ""] : self.tree.richFacts(id: id) }
            return Thread.isMainThread ? work() : DispatchQueue.main.sync(execute: work)
        } as @convention(block) (Int, Int) -> [Any], forKeyedSubscript: "richClamp")

        // What a screen reader is given (Accessibility.swift): the program's tree, and what it says.
        host.setObject({ [weak self] (json: String) in DispatchQueue.main.async { self?.view?.ax.took(json) } }
            as @convention(block) (String) -> Void, forKeyedSubscript: "semantics")
        host.setObject({ [weak self] (text: String, now: Bool) in DispatchQueue.main.async { self?.view?.ax.announce(text, now: now) } }
            as @convention(block) (String, Bool) -> Void, forKeyedSubscript: "announce")

        // SIZES, off this thread too: the Viewer's Sizes tab, for a program as the compile
        // cache holds it (CompileService.sizesReport) — "" when it does not compile.
        host.setObject({ [weak self] (id: Int, url: String, source: String, originDir: String, distro: String) in
            guard let self else { return }
            CompileService.shared.sizesReport(url: url, source: source, originDir: originDir, distro: distro, files: self.files) { [weak self] json in
                self?.onRuntime { self?.call("__declareSizesDone", [id, json]) }
            }
        } as @convention(block) (Int, String, String, String, String) -> Void, forKeyedSubscript: "sizes")

        // COMPILE, off this thread (CompileService). The runtime hands over a
        // source string and hears back the program, as JSON; everything between —
        // the cache, the second JSContext, the include walk — happens on
        // another thread, so the window stays live throughout.
        host.setObject({ [weak self] (id: Int, url: String, source: String, originDir: String, distro: String) in
            guard let self else { return }
            CompileService.shared.compile(url: url, source: source, originDir: originDir, distro: distro, files: self.files) { [weak self] r in
                self?.onRuntime {
                    guard let self else { return }
                    self.mark("compile \(r.origin)", String(format: "%.0fms  %@", r.ms, (url as NSString).lastPathComponent))
                    self.call("__declareCompileDone",
                              [id, r.ok, r.program, r.report, r.origin, r.ms])
                    self.needsFrame()
                }
            }
        } as @convention(block) (Int, String, String, String, String) -> Void, forKeyedSubscript: "compile")

        // The client-compile tier loads the compiler INTO this same context.
        host.setObject({ [weak self] (src: String, url: String) in
            let t0 = CFAbsoluteTimeGetCurrent()
            self?.ctx.evaluateScript(src, withSourceURL: URL(string: url))
            self?.mark("H.evaluate", String(format: "%d KB in %.0fms  %@", src.utf8.count / 1024,
                                            (CFAbsoluteTimeGetCurrent() - t0) * 1000,
                                            (url as NSString).lastPathComponent))
        } as @convention(block) (String, String) -> Void, forKeyedSubscript: "evaluate")

        // WHERE THE PLATFORM IS — the compiler and the library, as a base to
        // resolve against. Always this app's own Resources: the platform is
        // chosen at BUILD time and there is no second answer at run time.
        host.setObject(Self.platformBase(), forKeyedSubscript: "platform")

        ctx.setObject(host, forKeyedSubscript: "__declareMacHost" as NSString)
    }

    /// The theme the program is rendering in — "dark" or "light".
    ///
    /// DECLARE_APPEARANCE pins the answer. A comparison against the DOM is only
    /// a measurement if both sides are in the same theme, and the native host
    /// otherwise follows whatever the machine is set to while headless Chrome
    /// defaults to light — which reads as a huge, entirely spurious divergence.
    ///
    /// ⚠ TRUSTING THE HARNESS TO SET IT IS NOT ENOUGH, which is why this is a
    /// shared function and not a closure. `gate.mjs` drives an app it did not
    /// launch, so it cannot set the variable — and on 2026-08-17, run against a
    /// host on a machine that had gone dark, it reported calendar 99.98%
    /// differing and desktop 33.27% as REGRESSIONS, deterministic across runs
    /// and unmoved by stashing the working tree. Two entirely false failures
    /// that read exactly like a broken renderer. So the window PUBLISHES this
    /// (`publishGeometry`) and the web side matches it, rather than both sides
    /// assuming they agree.
    static func appearance() -> String {
        if let forced = Env.vars["DECLARE_APPEARANCE"] {
            return forced == "dark" ? "dark" : "light"
        }
        return NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? "dark" : "light"
    }

    static func hash(_ s: String) -> String {
        var h: UInt64 = 1469598103934665603
        for b in s.utf8 { h = (h ^ UInt64(b)) &* 1099511628211 }
        return String(h, radix: 36)
    }

    // ── scripts ─────────────────────────────────────────────────────────────

    private func loadScripts() {
        if Env.vars["DECLARE_RINGTEST"] != nil {
            // The halo's ring: outer rect one way, inner rounded rect the other,
            // kept by the nonzero rule. Probe a band point and a hole point.
            let g = 6.0, n = 3.0, r = 2.0, w = 100.0, h = 100.0
            let i = g + n, x1 = w - i, y1 = h - i
            let d = "M0 0 H\(w) V\(h) H0 Z"
                + " M\(i) \(i + r) V\(y1 - r) A\(r) \(r) 0 0 0 \(i + r) \(y1)"
                + " H\(x1 - r) A\(r) \(r) 0 0 0 \(x1) \(y1 - r)"
                + " V\(i + r) A\(r) \(r) 0 0 0 \(x1 - r) \(i)"
                + " H\(i + r) A\(r) \(r) 0 0 0 \(i) \(i + r) Z"
            if let path = self.path(for: d) {
                for (label, pt) in [("band-left", CGPoint(x: 4, y: 50)),
                                    ("band-right", CGPoint(x: 96, y: 50)),
                                    ("hole-centre", CGPoint(x: 50, y: 50)),
                                    ("just-inside-hole", CGPoint(x: 12, y: 50))] {
                    NSLog("[ring] %@ (%.0f,%.0f) winding=%d evenodd=%d", label, pt.x, pt.y,
                          path.contains(pt, using: .winding) ? 1 : 0,
                          path.contains(pt, using: .evenOdd) ? 1 : 0)
                }
                NSLog("[ring] bbox=%@", NSStringFromRect(path.boundingBox))
            } else { NSLog("[ring] PATH FAILED TO PARSE") }
        }
        if let spec = Env.vars["DECLARE_MEASURE"] {
            for font in spec.split(separator: ";") {
                let m = TextEngine.measure(text: "[  ]", font: String(font), letterSpacing: 0, scale: 2)
                NSLog("[measure] %@ -> width=%.2f ascent=%.2f descent=%.2f actualAsc=%.2f actualDesc=%.2f",
                      String(font), m[0], m[1], m[2], m[3], m[4])
            }
        }
        for name in ["mac-env.js", "declare-mac.js"] {
            guard let url = Self.resource(name), let src = try? String(contentsOf: url, encoding: .utf8) else {
                NSLog("[Declare] missing script: %@", name); continue
            }
            ctx.evaluateScript(src, withSourceURL: url)
            if name == "mac-env.js", Env.vars["DECLARE_DEBUG_HIT"] != nil {
                ctx.evaluateScript("globalThis.__declareHitDebug = true")
            }
            // DECLARE_KERNEL=js — the JavaScript kernel in place of the native one,
            // to debug the kernel itself (breakpoints in its settle); asked before
            // the runtime loads, since it chooses its kernel as it boots
            if name == "mac-env.js", Env.vars["DECLARE_KERNEL"] == "js" {
                ctx.evaluateScript("globalThis.__declareKernelJS = true")
            }
        }
    }

    /// The host's own scripts (mac-env.js, declare-mac.js), from this app.
    ///
    /// ONE SOURCE, and it is the bundle. There used to be a tree fallback and a
    /// DECLARE_ROOT override in front of it, which meant "which runtime is this
    /// app running?" had three possible answers resolved at launch. Both
    /// recorded misdiagnoses on this host are that ambiguity: 2026-08-01, a
    /// diagnosis made against a bundle when the tree was meant; 2026-08-17, a
    /// fix written, built, and then debugged for a full cycle against an app
    /// still running the previous runtime. The platform is now chosen when the
    /// app is BUILT — bundle.sh cannot bake a stale one — so there is nothing
    /// left for a run-time switch to disambiguate.
    static func resource(_ name: String) -> URL? {
        Bundle.main.url(forResource: name, withExtension: nil)
    }

    /// The BAKED platform — `Contents/Resources/`, laid out like the tree
    /// (`bundles/…`, `library/…`) — as a `file://` base with a trailing slash.
    ///
    /// This is what makes the app independent of a Declare tree: the compiler
    /// and the library resolve against it exactly as they resolved against a
    /// distro, because the shape is the same and every reader was already a URL
    /// join over a fetch host that speaks `file:`.
    ///
    /// THERE IS NO SECOND ANSWER. This used to return "" for a tree-elected or
    /// unbaked app, and every caller carried a fallback to a Declare tree found
    /// on disk — which is how an app could run its own runtime against some
    /// other tree's compiler. The platform is chosen when the app is BUILT
    /// (bundle.sh bakes it and refuses to bake a stale one), so an app that
    /// reaches here without one is not a dev convenience, it is broken.
    static func platformBase() -> String {
        guard let res = Bundle.main.resourceURL else { return "" }
        let s = res.absoluteString
        return s.hasSuffix("/") ? s : s + "/"
    }

    /// Refuse to run half a platform. Every file bundle.sh bakes is required at
    /// launch, because the alternative is what this host used to do: start
    /// anyway, fall back to whatever tree it could find, and fail later as
    /// "unknown class 'Button'" or "no distro: cannot load the compiler" —
    /// symptoms that name the program, never the broken app.
    static func assertPlatform() {
        if Packaged.isPackaged { return }        // (its program is inside it; it has no compiler or library to miss)
        guard let res = Bundle.main.resourceURL else { return }
        let need = ["declare-mac.js", "mac-env.js", "bundles/declare-compiler-mac.js",
                    "library/autoincludes.json", "library/platform-apps/inspector/inspector.declare",
                    "library/platform-apps/viewer/viewer.declare"]
        let missing = need.filter {
            !FileManager.default.fileExists(atPath: res.appendingPathComponent($0).path)
        }
        guard !missing.isEmpty else { return }
        NSLog("[Declare] ✗ this app's baked platform is incomplete (%@). "
              + "It was not assembled by mac-host/bundle.sh, or the bundle was modified.",
              missing.joined(separator: ", "))
    }

    // ── frame pump ──────────────────────────────────────────────────────────

    /// The frame clock. CADisplayLink fires ON THE MAIN THREAD in step with the
    /// display; CVDisplayLink fires on its own thread and must hop over via
    /// DispatchQueue.main.async, where ticks PILE UP behind a busy main thread
    /// and then run back-to-back — measured as commits ~5.5ms apart on an
    /// 8.3ms display, which is exactly what uneven motion looks like.
    ///
    /// The runtime's frames have a clock of their own: a second CADisplayLink on the view's
    /// display, on the runtime thread's run loop (`onRuntimeFrame`), so a frame starts on time
    /// however busy main is applying the last one, and what it changed goes to main as soon as
    /// it is done. Main's link (`onFrame`) is the host's: its scroll process, frost, the scroll
    /// facts — first in every refresh, never behind the runtime's work.
    private func startDisplayLink() {
        guard let v = view else { return }
        // DECLARE_NO_DISPLAY=1: no display link at all, as under a locked screen — every frame
        // comes from the stand-in clock (a test of it)
        if Env.vars["DECLARE_NO_DISPLAY"] == "1" { return }
        let link = v.displayLink(target: self, selector: #selector(onFrame))
        link.add(to: .main, forMode: .common)
        caLink = link
        let rt = v.displayLink(target: self, selector: #selector(onRuntimeFrame))
        rt.isPaused = true
        runtimeLink = rt
        let loop = runtimeThread.runLoop!
        onRuntime { rt.add(to: loop, forMode: .common) }
    }
    /// The runtime's frame clock (runtime thread), its last tick, and its quiet ticks in a row.
    private var runtimeLink: CADisplayLink?
    private var runtimeTick: (at: CFTimeInterval, target: CFTimeInterval, period: CFTimeInterval) = (0, 0, 0)
    private var runtimeIdle = 0

    /// The runtime's tick (runtime thread): its frame, when one was asked for. The clock pauses
    /// after three quiet ticks, as main's does, and a request (`needsFrame`) resumes it.
    @objc private func onRuntimeFrame(_ link: CADisplayLink) {
        runtimeTicked(at: link.timestamp, target: link.targetTimestamp, link: link)
    }
    /// The runtime's tick, from its display link or, with the display stopped, the stand-in clock
    /// (`link` nil: nothing to pause).
    private func runtimeTicked(at timestamp: CFTimeInterval, target targetTimestamp: CFTimeInterval, link: CADisplayLink?) {
        frameLock.lock(); runtimeTickedAt = CACurrentMediaTime(); if link != nil { displayStopped = false }; frameLock.unlock()
        guard frameRequested else {
            runtimeIdle += 1
            if runtimeIdle >= 3, let link { runtimeIdle = 0; link.isPaused = true; if frameRequested { link.isPaused = false } }
            return
        }
        runtimeIdle = 0
        runtimeTick = (timestamp, targetTimestamp, max(0.001, targetTimestamp - timestamp))
        // MAIN'S PACE. A frame starts only while none of this thread's commits waits for main (one
        // may be being applied: the runtime makes the next while main shows this one). Main
        // behind, the frame waits, and main starts it once it has caught up (drainCommits) —
        // frames made faster than main can show them only queue, each shown later than the last.
        commitLock.lock()
        let behind = !waiting.isEmpty
        if behind { frameHeld = true }
        commitLock.unlock()
        if behind { return }
        frameRequested = false
        // animation is sampled at the time the frame will be SHOWN (the browser's rAF argument)
        runFrame(targetTimestamp * 1000)
    }
    /// A frame the runtime's tick held back while main was behind (under `commitLock`).
    private var frameHeld = false

    /// The frame the runtime's tick held back, now that main has caught up (runtime thread): aimed
    /// at the next refresh.
    private func runHeldFrame() {
        guard frameRequested else { return }
        frameRequested = false
        let now = CACurrentMediaTime(), last = runtimeTick, p = last.period > 0 ? last.period : 1.0 / 120
        let target = last.target + max(0, ceil((now - last.target) / p)) * p
        runtimeTick = (now, target, p)
        runFrame(target * 1000)
    }

    /// A runtime frame (runtime thread): its rAF callbacks, then what it changed sent to main at
    /// once (`__declareFrameEnd`), to be shown at the next refresh.
    private func runFrame(_ t: Double) {
        guard let fn = ctx.objectForKeyedSubscript("__declareFrame"), !fn.isUndefined else { return }
        frameLock.lock(); pumps += 1; frameLock.unlock()
        fn.call(withArguments: [t])
        if let end = ctx.objectForKeyedSubscript("__declareFrameEnd"), !end.isUndefined { end.call(withArguments: []) }
    }

    /// The runtime's commits not yet applied, and whether main has a drain of them coming
    /// (under `commitLock`).
    private var waiting: [() -> Void] = []
    private var drainScheduled = false
    private let commitLock = NSLock()

    /// Apply every commit that has arrived, in order, inside one Core Animation transaction (main):
    /// all of each is applied, but the window is rendered once, at the newest of them — a commit
    /// that arrived while main was busy is not drawn on its own, only the state after it.
    /// (The layer tree's own transactions nest inside this one and send nothing until it commits.)
    private func drainCommits() {
        commitLock.lock()
        let batch = waiting
        waiting.removeAll()
        drainScheduled = false
        let held = frameHeld
        frameHeld = false
        commitLock.unlock()
        // main has taken everything waiting: a frame the runtime held for it starts now
        if held { onRuntime { [weak self] in self?.runHeldFrame() } }
        guard !batch.isEmpty else { return }
        let a0 = Bridge.mainTrace ? CACurrentMediaTime() : 0
        defer { if Bridge.mainTrace, mainApplies.count < 40000 { mainApplies.append((a0, CACurrentMediaTime(), batch.count)) } }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for apply in batch { apply() }
        let on = tree.statsOn
        let ct0 = on ? CFAbsoluteTimeGetCurrent() : 0, cc0 = on ? clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) : 0
        CATransaction.commit()
        if on {
            tree.caCommitMsTotal += (CFAbsoluteTimeGetCurrent() - ct0) * 1000
            tree.caCommitCpuMsTotal += Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - cc0) / 1_000_000
            coalesced += batch.count - 1
        }
    }
    /// Commits applied in a transaction with a newer one, so never rendered on their own (`stats`).
    private var coalesced = 0

    /// Per-display-frame trace for the first moments of a gesture: (tick,
    /// ms since reset, did it commit, ops bytes). A gap in the commit column is
    /// the whole question — a frame where the model produced nothing.
    var tickLog: [(Int, Double, Bool, Int)] = []

    @objc private func onFrame(_ link: CADisplayLink) {
        hostTicked(at: link.timestamp, target: link.targetTimestamp, link: link)
    }
    /// The host's tick (main), from its display link or, with the display stopped, the stand-in
    /// clock (`link` nil: nothing to pause).
    private func hostTicked(at timestamp: CFTimeInterval, target targetTimestamp: CFTimeInterval, link: CADisplayLink?) {
        hostTickedAt = CACurrentMediaTime()
        if link != nil { frameLock.lock(); displayStopped = false; frameLock.unlock() }
        Watchdog.shared.set("frame")
        defer { Watchdog.shared.set("untagged") }
        linkTicks += 1
        let before = commitCount
        let beforeBytes = commitBytes
        defer {
            if statsTracing, tickLog.count < 24 {
                tickLog.append((linkTicks, (CFAbsoluteTimeGetCurrent() - statsStart) * 1000,
                                commitCount > before, commitBytes - beforeBytes))
            }
        }
        // The timestamp handed to the runtime is when this frame will be SHOWN,
        // not when the callback happened to run. Animation is a function of
        // time, so sampling it at jittery callback times produces uneven motion
        // even when every frame is presented perfectly on cadence — the browser
        // gets this right by construction (rAF's argument is the frame time),
        // and we were passing the wall clock.
        frameTime = targetTimestamp * 1000
        let entry = Bridge.mainTrace ? CACurrentMediaTime() : 0
        // The host's scroll process runs FIRST in the frame — glides advance,
        // batched wheel deltas commit — then reports its facts to the runtime
        // (scrolling.md). The runtime's own frame runs on its own tick
        // (onRuntimeFrame).
        hostWanted = false
        var scrollLive = false
        if let t = tree {
            let moves = t.moveMs.count
            scrollLive = t.tickScroll(now: targetTimestamp)
            if Bridge.mainTrace, mainTicks.count < 40000 {
                mainTicks.append(MainTick(vsync: timestamp, period: max(0.001, targetTimestamp - timestamp), entry: entry,
                                          stepEnd: CACurrentMediaTime(), live: scrollLive, moved: t.moveMs.count > moves))
            }
            // a frost whose page changed under it (LayerTree.frostSoon), unless the scroll step
            // has just sampled it
            t.flushFrostSoon()
            t.flushScrollFacts()
        }
        if scrollLive { hostWanted = true }    // a glide in flight books the next tick itself
        // PAUSE ONLY AFTER A FEW IDLE TICKS. What wants this tick (an event, a
        // commit applied, a glide)
        // asks again by the next; pausing the moment nothing is asked would lose
        // that race on every frame of an animation. Three quiet ticks (~25 ms),
        // then pause, keeps the idle-zero contract below.
        if hostWanted { idleTicks = 0 } else { idleTicks += 1 }
        if idleTicks < 3 { return }
        idleTicks = 0
        // Nobody asked for the next frame: stop the clock. A link left running
        // wakes the process at every refresh forever — measured at idle as the
        // ONLY thing the host does, ~250 context switches a second of QuartzCore
        // servicing a callback with nothing to do. Pausing here costs nothing
        // on the wake side: every source of work funnels through needsFrame()
        // or wantHostTick(), which resume the link, and a resumed link fires at
        // the next vsync — exactly when a never-paused link would have fired.
        if !hostWanted { link?.isPaused = true }
    }
    private var frameTime: Double = 0
    private var idleTicks = 0
    /// Something wants the host's next tick (main).
    private var hostWanted = false

    /// Ask for a frame without forcing one now — the clock picks it up at the
    /// next refresh, which is what keeps motion vsync-aligned. From the runtime
    /// (its next animation frame) that is the runtime's clock alone; from
    /// anywhere else (an event, a timer, a completion) the host's tick too, for
    /// what the host does with it (a wheel's scroll).
    func needsFrame() {
        frameRequested = true                   // visible to the next tick, whichever thread asks
        if onRuntimeThread {
            runtimeLink?.isPaused = false
            // a clock that has not ticked lately may be a stopped display: main checks (standIn)
            frameLock.lock(); let quiet = displayStopped || CACurrentMediaTime() - runtimeTickedAt > Bridge.standInAfter; frameLock.unlock()
            if quiet { DispatchQueue.main.async { [weak self] in self?.armStandIn() } }
            return
        }
        guard Thread.isMainThread else { DispatchQueue.main.async { [weak self] in self?.needsFrame() }; return }
        wantHostTick()
        onRuntime { [weak self] in self?.runtimeLink?.isPaused = false }
    }
    /// The host's next tick is wanted (main): a commit applied, an event.
    func wantHostTick() {
        hostWanted = true
        caLink?.isPaused = false
        armStandIn()
    }

    // ── the stand-in clock ──────────────────────────────────────────────────
    //
    // CADisplayLink follows the display: a display that sleeps or locks stops it, and with it
    // every frame — glides never arrive, motion never settles, and a test run under a locked
    // screen waits for frames that do not come. When a tick has been asked for and a clock has
    // not delivered one for `standInAfter`, this ticks in its place at 60 Hz, until the link is
    // back or nothing is asked. It is armed only by a request, so an idle host has no timer.

    /// How long a wanted clock may stay silent before the stand-in ticks for it.
    static let standInAfter: CFTimeInterval = 0.1
    /// When each clock last ticked: main's (main) and the runtime's (under `frameLock`).
    private var hostTickedAt: CFTimeInterval = 0
    private var runtimeTickedAt: CFTimeInterval = 0
    /// A check is due (main).
    private var standInArmed = false
    /// The stand-in has had to tick, and no display link has since (under `frameLock`): the
    /// display is stopped, so a request is met at the next frame rather than after a silence.
    private var displayStopped = false
    /// The stand-in's ticks since `statsreset` (under `frameLock`). Timings taken across them
    /// are not the display's — no refresh paced the frames and nothing was shown — so `stats`
    /// refuses to report them (Control.swift), and a measurement is never quietly one of these.
    private var standInTicks = 0
    var standInTicksSinceReset: Int { frameLock.lock(); defer { frameLock.unlock() }; return standInTicks }

    /// Check the clocks once, `standInAfter` from now (main).
    private func armStandIn() {
        guard !standInArmed else { return }
        standInArmed = true
        frameLock.lock(); let stopped = displayStopped; frameLock.unlock()
        DispatchQueue.main.asyncAfter(deadline: .now() + (stopped ? 1.0 / 60 : Bridge.standInAfter)) { [weak self] in self?.standInCheck() }
    }
    /// Tick for a wanted clock that has been silent, and look again a frame later while one is (main).
    private func standInCheck() {
        standInArmed = false
        let now = CACurrentMediaTime(), next = now + 1.0 / 60
        frameLock.lock(); let stopped = displayStopped; frameLock.unlock()
        // a stopped display is silent by definition; otherwise a clock is silent past `standInAfter`
        let silence = stopped ? 0 : Bridge.standInAfter
        var again = false, ticked = false
        if hostWanted, caLink.map({ !$0.isPaused }) ?? true, now - hostTickedAt > silence {
            frameLock.lock(); standInTicks += 1; frameLock.unlock()
            hostTicked(at: now, target: next, link: nil)
            again = hostWanted; ticked = true
        }
        frameLock.lock(); let runtimeSilent = now - runtimeTickedAt > silence; frameLock.unlock()
        if frameRequested, runtimeSilent {
            frameLock.lock(); standInTicks += 1; frameLock.unlock()
            ticked = true
            onRuntime { [weak self] in self?.runtimeTicked(at: now, target: next, link: nil) }
            again = true
        }
        if ticked { frameLock.lock(); displayStopped = true; frameLock.unlock() }
        guard again else { return }
        standInArmed = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0 / 60) { [weak self] in self?.standInCheck() }
    }

    // ── gesture statistics ──────────────────────────────────────────────────
    //
    // Smoothness is not a screenshot question. What matters is the COST of each
    // committed frame and the GAP between commits: a gesture is smooth when
    // every commit fits the display's budget and the gaps land on the refresh
    // cadence. These reset/report around one gesture so a sweep can be measured
    // on its own rather than averaged over the session.

    func resetStats() {
        commitCount = 0; commitMsTotal = 0; commitMsMax = 0; commitBytes = 0
        commitDurations.removeAll(); commitGaps.removeAll()
        madeFrame = 0; missedFrame = 0; missedByMs.removeAll()
        lastCommitAt = 0; linkTicks = 0; frameLock.lock(); pumps = 0; standInTicks = 0; frameLock.unlock(); coalesced = 0
        mainTicks.removeAll(); mainApplies.removeAll(); tree.moveMs = []; tree.moveGaps = []
        geomGaps.removeAll(); lastGeomCommitAt = 0
        tickLog.removeAll(); firstCommits.removeAll(); statsTracing = true
        resizeN = 0; resizeMs = 0; resizeJsMs = 0; resizeSettleMs = 0; resizePumpMs = 0; resizeMaxMs = 0
        tree.opHist.removeAll(); tree.rasterCount = 0; tree.drawNodes.removeAll(); tree.drawShowMsTotal = 0; tree.overlayMsTotal = 0; tree.opMs.removeAll(); tree.caCommitMsTotal = 0; tree.caCommitCpuMsTotal = 0; tree.richLayoutCount = 0; tree.richLayoutMs = 0; tree.richLayoutBytes = 0; tree.richParseMs = 0; RichOverlay.RichStats.reset()
        drawingsLock.lock(); drawStats = (0, 0, [:], [:]); drawingsLock.unlock()
        tree.describedN = 0; tree.rasterizedN = 0
        TextLayer.drawCount = 0; TextLayer.drawMs = 0; TextLayer.buildCount = 0; TextLayer.statsOn = true
        RichOverlay.redrawCount = 0; RichOverlay.redrawMP = 0; RichOverlay.redrawMs = 0; RichOverlay.statsOn = true; tree.statsOn = true
        measureMs = 0; measureN = 0; decodeMs = 0
        cpuAtReset = (Bridge.threadCPU(runtimeThread.port), Bridge.threadCPU(mainPort), Bridge.processCPU())
        statsStart = CFAbsoluteTimeGetCurrent()
    }
    private var statsStart: CFAbsoluteTime = 0
    var statsTracing = false
    var firstCommits: [String] = []

    func statsReport() -> String {
        let elapsed = max(0.0001, CFAbsoluteTimeGetCurrent() - statsStart)
        func pct(_ xs: [Double], _ p: Double) -> Double {
            guard !xs.isEmpty else { return 0 }
            let s = xs.sorted()
            return s[min(s.count - 1, max(0, Int(p * Double(s.count - 1))))]
        }
        let d = commitDurations, g = commitGaps
        let budget = 1000.0 / max(1.0, Double(view?.window?.screen?.maximumFramesPerSecond ?? 60))
        return String(format:
            "commits=%d over %.2fs (%.1f/s)  linkTicks=%d (%.1f Hz)  pumps=%d  coalesced=%d\n" +
            "  commit ms  p50=%.2f p95=%.2f max=%.2f  avgBytes=%d\n" +
            "  gap ms     p50=%.2f p95=%.2f max=%.2f  (display budget %.2f) over=%d",
            commitCount, elapsed, Double(commitCount) / elapsed,
            linkTicks, Double(linkTicks) / elapsed, pumps, coalesced,
            pct(d, 0.5), pct(d, 0.95), d.max() ?? 0, commitCount > 0 ? commitBytes / commitCount : 0,
            pct(g, 0.5), pct(g, 0.95), g.max() ?? 0,
            budget, g.filter { $0 > budget * 1.5 }.count)
          + String(format: "\n  PRESENT made=%d missed=%d  missedBy ms p50=%.2f max=%.2f", madeFrame, missedFrame, pct(missedByMs, 0.5), missedByMs.max() ?? 0)
          + String(format: "\n  MOTION gap ms p50=%.2f p95=%.2f max=%.2f  over=%d  (n=%d)",
                    pct(geomGaps, 0.5), pct(geomGaps, 0.95), geomGaps.max() ?? 0,
                    geomGaps.filter { $0 > budget * 1.5 }.count, geomGaps.count)
          + String(format: "\n  SCROLL frames n=%d  ms p50=%.2f p99=%.2f max=%.2f  gap ms p50=%.2f p95=%.2f max=%.2f  over=%d",
                    tree.moveMs.count, pct(tree.moveMs, 0.5), pct(tree.moveMs, 0.99), tree.moveMs.max() ?? 0,
                    pct(tree.moveGaps, 0.5), pct(tree.moveGaps, 0.95), tree.moveGaps.max() ?? 0,
                    tree.moveGaps.filter { $0 > budget * 1.5 }.count)
          + String(format: "\n  RESIZE path n=%d  total=%.1fms  avg=%.2f max=%.2f   of which __declareResize=%.1fms  __declareSettle=%.1fms  pump+apply=%.1fms",
                   resizeN, resizeMs, resizeN > 0 ? resizeMs / Double(resizeN) : 0, resizeMaxMs,
                   resizeJsMs, resizeSettleMs, resizePumpMs)
          + "\n  first commits:\n    " + firstCommits.joined(separator: "\n    ")
          + "\n  ticks: " + tickLog.map { "\($0.0)@\(Int($0.1))ms\($0.2 ? "✓\($0.3)b" : "·")" }.joined(separator: " ")
          + "  worstGapAtCommit=" + (g.firstIndex(where: { $0 > budget * 1.5 }).map { String($0 + 1) } ?? "-") + "/\(commitCount)"
          + String(format: "\n  drawings shown=%d  showMs total=%.1f (%.0f%% of commit) overlayMs total=%.1f (%.0f%% of commit)   ops: ", tree.rasterCount, tree.drawShowMsTotal, commitMsTotal > 0 ? 100 * tree.drawShowMsTotal / commitMsTotal : 0, tree.overlayMsTotal, commitMsTotal > 0 ? 100 * tree.overlayMsTotal / commitMsTotal : 0) + opNames()
          + String(format: "\n  CATransaction.commit total=%.0fms (%.0f%% of commit)  of which CPU=%.0fms, WAITING=%.0fms",
                   tree.caCommitMsTotal, commitMsTotal > 0 ? 100 * tree.caCommitMsTotal / commitMsTotal : 0,
                   tree.caCommitCpuMsTotal, max(0, tree.caCommitMsTotal - tree.caCommitCpuMsTotal))
          + String(format: "\n  TextLayer.draw n=%d total=%.0fms (%.0f%% of commit) lineBuilds=%d", TextLayer.drawCount, TextLayer.drawMs, commitMsTotal > 0 ? 100 * TextLayer.drawMs / commitMsTotal : 0, TextLayer.buildCount)
          + String(format: "\n  RichOverlay.redraw n=%d %.1f Mpx %.0fms", RichOverlay.redrawCount, RichOverlay.redrawMP, RichOverlay.redrawMs)
          + String(format: "\n  richLayout n=%d %.0fms %.0f KB", tree.richLayoutCount, tree.richLayoutMs, Double(tree.richLayoutBytes) / 1024)
          // What the host is RETAINING, not what it spent: every rich flow that
          // has ever been on screen holds a full CGImage of its band, and
          // nothing ever released one.
          + { () -> String in
              var n = 0, bytes = 0
              tree.forEachNode { node in
                  if let r = node.rich { let b = r.bitmapBytes; if b > 0 { n += 1; bytes += b } }
              }
              return String(format: "\n  rich bitmaps HELD: n=%d  %.1f MB", n, Double(bytes) / 1_048_576)
          }()
          // A width change genuinely needs only the LAYOUT. parse+build is what
          // the JS→Swift boundary costs on top, and is re-done from scratch.
          + String(format: "\n    parse=%.0fms  build=%.0fms (n=%d)  layout=%.0fms",
                   tree.richParseMs, RichOverlay.RichStats.buildMs, RichOverlay.RichStats.buildN,
                   RichOverlay.RichStats.ensureMs)
          + String(format: "\n  LAYERS cpu ms runtime=%.1f main=%.1f process=%.1f  measure=%.1f (n=%d) decode=%.1f apply=%.1f caCommitCpu=%.1f",
                   Bridge.threadCPU(runtimeThread.port) - cpuAtReset.runtime, Bridge.threadCPU(mainPort) - cpuAtReset.main,
                   Bridge.processCPU() - cpuAtReset.process, measureMs, measureN, decodeMs, commitMsTotal, tree.caCommitCpuMsTotal)
          + "\n  opMs: " + tree.opMs.sorted { $0.value > $1.value }.prefix(6).map { String(format: "%@=%.0fms", opName($0.key), $0.value) }.joined(separator: " ")
          + "\n  redrawn: " + drawnNames()
          // WHOSE raster, and how many pixels of it. "888 rasters" is not a
          // plan until you know whether it is one huge surface forty times or
          // eight hundred cheap ones — the two want opposite fixes.
          + drawReport()
    }

    /// What making drawings cost on the runtime thread (drawRaster), by view.
    private func drawReport() -> String {
        drawingsLock.lock(); let d = drawStats; drawingsLock.unlock()
        return String(format: "\n  rasters (runtime thread)=%d  rasterMs total=%.1f avg=%.2f", d.n, d.ms, d.n > 0 ? d.ms / Double(d.n) : 0)
          + "\n  rasterMs by node: " + d.msByNode.sorted { $0.value > $1.value }.prefix(8).map {
                let box = tree.node($0.key)?.box ?? .zero
                let mp = (d.pxByNode[$0.key] ?? 0) / 1_000_000
                return String(format: "#%d=%.0fms/%.1fMpx[%dx%d]", $0.key, $0.value, mp, Int(box.width), Int(box.height))
            }.joined(separator: " ")
          + String(format: "\n    LAYERS: described=%d  rasterized=%d", tree.describedN, tree.rasterizedN)
          + String(format: "\n    (top node is %.0f%% of all raster time; %d nodes rastered)",
                   d.ms > 0 ? 100 * (d.msByNode.values.max() ?? 0) / d.ms : 0, d.msByNode.count)
    }

    /// The views that re-rastered, most first, with their box — so a per-frame
    /// DRAW can be attributed to an actual view rather than guessed at.
    private func drawnNames() -> String {
        tree.drawNodes.sorted { $0.value > $1.value }.prefix(6).map {
            let box = tree.node($0.key)?.box ?? .zero
            return "#\($0.key)x\($0.value) [\(Int(box.width))x\(Int(box.height))]"
        }.joined(separator: " ")
    }

    func opName(_ k: Int) -> String {
        let names = [1: "CREATE", 2: "DESTROY", 3: "INSERT", 4: "ROOT",
                     5: "GEOM", 6: "FILL", 7: "GRADIENT", 8: "RADIUS", 9: "STROKE", 10: "SHADOW",
                     11: "VISIBLE", 12: "OPACITY", 13: "SCALE", 14: "CLIP", 15: "BOXCLIP",
                     16: "TEXT", 17: "TEXTSTYLE", 18: "DRAW", 19: "IMAGE", 20: "STRETCH",
                     21: "SCROLL", 22: "SCROLLPOS", 23: "CURSOR", 26: "RICH", 28: "EMBED"]
        return names[k] ?? "op\(k)"
    }

    private func opNames() -> String {
        let names = [1: "CREATE", 2: "DESTROY", 3: "INSERT", 4: "ROOT",
                     5: "GEOM", 6: "FILL", 7: "GRADIENT", 8: "RADIUS", 9: "STROKE", 10: "SHADOW",
                     11: "VISIBLE", 12: "OPACITY", 13: "SCALE", 14: "CLIP", 15: "BOXCLIP",
                     16: "TEXT", 17: "TEXTSTYLE", 18: "DRAW", 19: "IMAGE", 20: "STRETCH",
                     21: "SCROLL", 22: "SCROLLPOS", 23: "CURSOR", 28: "EMBED"]
        return tree.opHist.sorted { $0.value > $1.value }.prefix(8)
            .map { "\(names[$0.key] ?? "op\($0.key)")=\($0.value)" }.joined(separator: " ")
    }

    /// A frame now (main), outside the runtime's clock (boot, a live-resize step): on the
    /// runtime's thread, its rAF callbacks and then what they changed.
    func pump() {
        guard frameRequested else { return }
        frameRequested = false
        let t = frameTime > 0 ? frameTime : CACurrentMediaTime() * 1000
        onRuntime { [weak self] in self?.runFrame(t) }
    }

    /// Call into the runtime — an ASYNC post to its thread, in order (see THE
    /// RUNTIME THREAD). Nothing comes back; a value wants `evaluate(_:then:)`.
    func call(_ name: String, _ args: [Any]) {
        onRuntime { [weak self] in
            guard let self, let fn = self.ctx.objectForKeyedSubscript(name), !fn.isUndefined else { return }
            fn.call(withArguments: args)
        }
    }

    /// What `ask` heard: the runtime's string, its null, or nothing in time.
    enum Answer { case text(String), null, late }
    /// Ask the runtime a question and WAIT for the answer, bounded — the one
    /// other bounded wait main makes (beside `waitForCommit`): a field's `admit`,
    /// asked before AppKit applies a change, so a refused change never appears
    /// (editing-values.md §7). Deadlock-free by the bound: a runtime that is busy,
    /// or itself waiting on main, answers `.late`, and the caller lets the change
    /// land for the runtime to judge after. A late answer is dropped.
    func ask(_ name: String, _ args: [Any], timeout: TimeInterval) -> Answer {
        final class Box { var answer: Answer = .late }
        let box = Box(), done = DispatchSemaphore(value: 0)
        let run = { [weak self] in
            defer { done.signal() }
            guard let self, let fn = self.ctx.objectForKeyedSubscript(name), !fn.isUndefined,
                  let v = fn.call(withArguments: args) else { return }
            box.answer = v.isNull || v.isUndefined ? .null : .text(v.toString() ?? "")
        }
        if onRuntimeThread { run(); return box.answer }
        onRuntime(run)
        return done.wait(timeout: .now() + timeout) == .success ? box.answer : .late
    }

    /// Evaluate a script on the runtime thread and hand the result back — the
    /// control channel's `eval`. The callback runs on the runtime thread.
    func evaluate(_ src: String, then: @escaping (String) -> Void) {
        onRuntime { [weak self] in
            guard let self else { then("(no bridge)"); return }
            guard let v = self.ctx.evaluateScript(src) else { then("(no value)"); return }
            if let ex = self.ctx.exception { self.ctx.exception = nil; then("EXCEPTION: \(ex)"); return }
            then(v.isUndefined ? "undefined" : (v.toString() ?? "(unprintable)"))
        }
    }

    func boot(url: String) { files.opened(url); bootPending = true; call("__declareBoot", [url]); pump() }

    /// Run the shared engine bench plus our own pipeline measurements and write
    /// a JSON report. Nothing here touches the renderer's hot path in normal use.
    func runBenchmarks(to path: String) {
        // the JS parts must run on the runtime thread; the stats it reads are
        // main's and a diagnostic may read them racily
        onRuntime { [weak self] in self?.runBenchmarksNow(to: path) }
    }
    private func runBenchmarksNow(to path: String) {
        var report: [String: Any] = [:]
        report["engine"] = "JavaScriptCore"
        // 1. the shared engine bench (identical source in every host)
        if let u = Self.resource("bench-core.js"), let src = try? String(contentsOf: u, encoding: .utf8) {
            let t0 = CFAbsoluteTimeGetCurrent()
            let v = ctx.evaluateScript(src, withSourceURL: u)
            report["engineBenchWallMs"] = (CFAbsoluteTimeGetCurrent() - t0) * 1000
            if let d = v?.toDictionary() as? [String: Any] { report["engine_bench"] = d }
        }
        // 2. does this process actually JIT? (an entitlement + platform answer)
        report["jitEnabled"] = Self.jitAvailable()
        // 3. our pipeline
        if let s = ctx.objectForKeyedSubscript("__declareBench")?.call(withArguments: [])?.toString(),
           let d = try? JSONSerialization.jsonObject(with: Data(s.utf8)) as? [String: Any] {
            report["pipeline"] = d
        }
        report["commits"] = ["count": commitCount,
                             "avgMs": commitCount > 0 ? commitMsTotal / Double(commitCount) : 0,
                             "maxMs": commitMsMax,
                             "avgBytes": commitCount > 0 ? commitBytes / commitCount : 0]
        report["firstPaintMs"] = firstCommitAt > 0 ? (firstCommitAt - startedAt) * 1000 : -1
        func pct(_ a: [Double], _ q: Double) -> Double {
            guard !a.isEmpty else { return 0 }
            let s = a.sorted(); return s[min(s.count - 1, Int(Double(s.count) * q))]
        }
        let elapsed = CFAbsoluteTimeGetCurrent() - startedAt
        report["linkHz"] = Double(linkTicks) / elapsed
        report["pumps"] = pumps
        report["frames"] = ["commits": commitDurations.count,
                            "commitP50": pct(commitDurations, 0.5), "commitP95": pct(commitDurations, 0.95),
                            "commitMax": commitDurations.max() ?? 0,
                            "gapP50": pct(commitGaps, 0.5), "gapP95": pct(commitGaps, 0.95),
                            "gapMax": commitGaps.max() ?? 0]
        report["layers"] = tree.layerCount()
        report["rssMB"] = Self.residentMB()
        report["textCacheProbe"] = Self.timeIt { _ = TextEngine.measure(text: "The quick brown fox jumps",
            font: "400 13px system-ui", letterSpacing: 0, scale: 2) }
        report["textMeasureColdMs"] = Self.timeIt {
            for i in 0..<2000 { _ = TextEngine.measure(text: "sample text \(i)", font: "400 13px system-ui", letterSpacing: 0, scale: 2) }
        }
        if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: URL(fileURLWithPath: path))
        }
        NSLog("[bench] written to %@", path)
    }

    static func timeIt(_ body: () -> Void) -> Double {
        let t = CFAbsoluteTimeGetCurrent(); body(); return (CFAbsoluteTimeGetCurrent() - t) * 1000
    }

    /// Whether this process may map JIT pages at all.
    ///
    /// ⚠ THIS PROBE LIES ABOUT THE ONE CASE IT EXISTS TO CATCH. A hardened-runtime
    /// binary signed WITHOUT `com.apple.security.cs.allow-jit` still gets a
    /// successful MAP_JIT mapping, and JavaScriptCore still refuses to compile —
    /// which is exactly how an interpreter-only app shipped for weeks reporting
    /// `jitEnabled: true` in every benchmark file. Kept because it answers a
    /// different, real question (iOS, where a third-party engine never JITs);
    /// use `jit` below for "is this engine compiling".
    static func jitAvailable() -> Bool {
        let size = 4096
        let p = mmap(nil, size, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANON | MAP_JIT, -1, 0)
        if p == MAP_FAILED { return false }
        munmap(p, size)
        return true
    }

    // ── the JIT assertion ───────────────────────────────────────────────────
    //
    // The entitlement was absent for weeks and nothing said so: `bundle.sh`
    // passed a path that did not exist, codesign failed into `2>/dev/null ||`,
    // and the fallback signed without it. Every app built the documented way ran
    // an interpreter — 44x slower — while every probe we had said it was fine.
    //
    // So the check is a BENCHMARK, the only thing that can tell the two apart,
    // and it runs at startup rather than living in a benchmark script nobody
    // runs. bundle.sh now also verifies the signature it just produced, so this
    // is the second of two gates: one on the build, one on the running app.

    /// Iterations for the probe.
    private static let jitProbeIterations = 3_000_000
    /// Anything slower than this is not a compiled loop.
    ///
    /// CALIBRATED, not guessed — `DECLARE_JITPROBE=1` times six loop shapes, and
    /// the same app signed both ways gave (JIT → no entitlement):
    ///
    ///     imul       0.95ms →  87.21ms   92x     ← the probe
    ///     closure    1.85ms →  75.90ms   41x
    ///     int|0      1.36ms →  26.17ms   19x
    ///     megamorph  8.47ms → 124.54ms   15x
    ///     props      5.28ms →  58.95ms   11x
    ///     float      6.19ms →  37.58ms    6x
    ///
    /// The shape matters far more than the count: a plain `(s+i*3)|0` loop
    /// separates the two populations by only 19x and put the interpreter at
    /// 26ms, which a first attempt at this check waved through under a 30ms
    /// budget. `Math.imul` is the widest gap AND the cheapest healthy answer, so
    /// the budget below sits ~10x above a JIT run and ~9x below an interpreted
    /// one. Neither a loaded machine nor a slower Mac can cross that: both
    /// populations scale together.
    private static let jitProbeBudgetMs = 10.0

    struct JITStatus {
        let compiling: Bool
        let ms: Double
        var line: String {
            String(format: "%@  (%d-iteration probe in %.1fms, budget %.0fms; mmap(MAP_JIT)=%@)",
                   compiling ? "JIT: compiling" : "JIT: INTERPRETING",
                   jitProbeIterations, ms, jitProbeBudgetMs, jitAvailable() ? "ok" : "denied")
        }
    }

    /// Measured once, on first ask. A `static let` is lazy and its initialiser
    /// runs exactly once even under contention, which is the whole requirement.
    static let jit: JITStatus = {
        let c = JSContext()!
        // A tight integer loop: the thing a baseline JIT compiles and an
        // interpreter grinds through. Defined once and CALLED twice — a fresh
        // `evaluateScript` each time would re-parse and never let the tiers
        // warm, which measures the parser instead of the engine.
        c.evaluateScript("globalThis.__jitProbe = function (n) { var s = 0; for (var i = 0; i < n; i++) { s = (s + Math.imul(i, 2654435761)) | 0; } return s; }")
        guard let fn = c.objectForKeyedSubscript("__jitProbe"), !fn.isUndefined else {
            return JITStatus(compiling: false, ms: -1)
        }
        _ = fn.call(withArguments: [200_000])            // warm the tiers
        // BEST OF THREE. A JIT run is ~1ms, so a single sample is at the mercy
        // of one scheduling hiccup during launch; the minimum is the honest
        // "how fast can this engine run this loop". Costs ~3ms when healthy.
        var ms = Double.infinity
        for _ in 0..<3 {
            let t0 = CFAbsoluteTimeGetCurrent()
            _ = fn.call(withArguments: [jitProbeIterations])
            ms = min(ms, (CFAbsoluteTimeGetCurrent() - t0) * 1000)
        }
        return JITStatus(compiling: ms < jitProbeBudgetMs, ms: ms)
    }()

    /// Calibration aid (`DECLARE_JITPROBE=1`): time several candidate loop
    /// shapes, so the probe's threshold can be set from measurement on both a
    /// JIT-signed and an entitlement-less build rather than from a guess.
    static func jitProbeCalibration() {
        let bodies: [(String, String)] = [
            ("int|0",      "function(n){var s=0;for(var i=0;i<n;i++){s=(s+i*3)|0;}return s;}"),
            ("imul",       "function(n){var s=0;for(var i=0;i<n;i++){s=(s+Math.imul(i,2654435761))|0;}return s;}"),
            ("float",      "function(n){var s=0.5;for(var i=0;i<n;i++){s=s*1.0000001+i*0.5;}return s;}"),
            ("closure",    "function(n){var f=function(a,b){return a+b*3;};var s=0;for(var i=0;i<n;i++){s=(s+f(i,i))|0;}return s;}"),
            ("props",      "function(n){var o={x:1,y:2,w:3,h:4};var s=0;for(var i=0;i<n;i++){o.y=o.x+i;s=(s+o.y+o.w)|0;}return s;}"),
            ("megamorph",  "function(n){var a=[{k:1,g:function(){return this.k;}},{k:2,q:0,g:function(){return this.k;}},{k:3,q:0,r:0,g:function(){return this.k;}},{k:4,q:0,r:0,t:0,g:function(){return this.k;}}];var s=0;for(var i=0;i<n;i++){s=(s+a[i&3].g())|0;}return s;}"),
        ]
        let c = JSContext()!
        for (name, src) in bodies {
            c.evaluateScript("globalThis.__p = \(src)")
            guard let fn = c.objectForKeyedSubscript("__p"), !fn.isUndefined else { continue }
            _ = fn.call(withArguments: [200_000])
            var best = Double.infinity
            for _ in 0..<3 {
                let t0 = CFAbsoluteTimeGetCurrent()
                _ = fn.call(withArguments: [jitProbeIterations])
                best = min(best, (CFAbsoluteTimeGetCurrent() - t0) * 1000)
            }
            NSLog("[jitprobe] %-10@ %8.2fms  (%d iterations, best of 3)", name, best, jitProbeIterations)
        }
    }

    /// Run the assertion and say so. Loud on failure, one quiet line on success
    /// (so the log can be used to prove the check ran at all).
    static func assertJIT() {
        if Env.vars["DECLARE_JITPROBE"] != nil { jitProbeCalibration() }
        let s = jit
        if s.compiling { NSLog("[Declare] %@", s.line); return }
        NSLog("""
              [Declare] ⚠︎ JAVASCRIPTCORE IS RUNNING ITS INTERPRETER. %@
                  Everything JS — compiling, layout, every settle — is ~40x slower.
                  Cause: this binary is signed with the hardened runtime but WITHOUT
                  com.apple.security.cs.allow-jit. Check with:
                    codesign -d --entitlements - "%@"
                  Fix by rebuilding: bash mac-host/bundle.sh
              """, s.line, Bundle.main.bundlePath)
    }

    static func residentMB() -> Double {
        var info = mach_task_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
            }
        }
        return kr == KERN_SUCCESS ? Double(info.resident_size) / 1_048_576 : -1
    }

    // ── networking + images ─────────────────────────────────────────────────

    /// fetch(), as the web has it (mac-env.js builds Response and the rest on
    /// this): the request goes out with its headers and its bytes (base64 over
    /// the bridge); the reply comes back as its head — status and every header
    /// — then its body chunk by chunk as it arrives, then its end, so a reply
    /// can be read whole or as a stream; NetStream.cancel stops it.
    private func fetchStart(id: Int, method: String, urlStr: String, headersJSON: String, bodyB64: String) {
        guard let url = URL(string: urlStr) else {
            call("__declareFetchEnd", [id, "not a url: \(urlStr)"]); return
        }
        if url.isFileURL {
            let r0 = CFAbsoluteTimeGetCurrent()
            let data = files.mayRead(url) ? try? Data(contentsOf: url) : nil
            let readMs = (CFAbsoluteTimeGetCurrent() - r0) * 1000
            onRuntime { [weak self] in
                guard let self else { return }
                self.mark("file \(data != nil ? 200 : 404)", String(format: "%4d KB read %.0fms  %@",
                                                                   (data?.count ?? 0) / 1024, readMs,
                                                                   (urlStr as NSString).lastPathComponent))
                self.call("__declareFetchHead", [id, data != nil ? 200 : 404, "{}"])
                if let data, !data.isEmpty { self.call("__declareFetchChunk", [id, data.base64EncodedString()]) }
                self.call("__declareFetchEnd", [id, ""])
                self.needsFrame()
            }
            return
        }
        var req = URLRequest(url: url)
        // NEVER the URL cache. The compile cache (CompileService) checks each
        // source it was built from by its hash, so a second cache at this level
        // can only disagree with it — and did: URLSession's disk cache once
        // handed boot a stale body while every fresh probe of the same URL
        // answered current. One cache, owned where freshness is checked.
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.httpMethod = method
        if let d = headersJSON.data(using: .utf8),
           let h = (try? JSONSerialization.jsonObject(with: d)) as? [String: String] {
            for (k, v) in h { req.setValue(v, forHTTPHeaderField: k) }
        }
        if !bodyB64.isEmpty { req.httpBody = Data(base64Encoded: bodyB64) }
        NetStream.shared.start(req, id: id, bridge: self)
    }

    /// One web face: fetch the bytes, hand them to FontRegistry, answer the
    /// waiting promise. `ok = false` means the env should try the next source
    /// in the CSS chain, and if there is none, the runtime warns and the app
    /// renders in a fallback — type is the one asset whose absence has a
    /// fallback built into every text stack (boot.ts says the same).
    private func loadFont(handle: Int, urlStr: String, family: String, weight: String, italic: Bool) {
        let finish: (Bool) -> Void = { [weak self] ok in
            guard let self else { return }
            if !ok { NSLog("[font] %@ (%@) did not load from %@", family, weight, urlStr) }
            self.call("__declareFontDone", [handle, ok])
            self.needsFrame()
        }
        guard let url = URL(string: urlStr), url.scheme != nil else {
            NSLog("[font] unresolvable src: %@", urlStr); finish(false); return
        }
        let land: (Data?) -> Void = { data in
            guard let data else { finish(false); return }
            finish(FontRegistry.register(family: family, weight: weight, italic: italic, data: data))
        }
        if url.isFileURL { land(files.mayRead(url) ? try? Data(contentsOf: url) : nil); return }
        Self.net.dataTask(with: url) { data, _, _ in land(data) }.resume()
    }

    private func loadImage(handle: Int, urlStr: String) {
        let finish: (CGImage?) -> Void = { [weak self] img in
            guard let self else { return }
            if let img {
                self.imagesLock.lock(); self.images[handle] = img; self.imagesLock.unlock()
                DispatchQueue.main.async { [weak self] in self?.tree.imageLoaded(handle: handle, image: img) }
            }
            self.call("__declareImageDone", [handle, img?.width ?? 0, img?.height ?? 0, img != nil])
            self.needsFrame()
        }
        // ONE FETCH AND ONE DECODE PER URL. A view that comes and goes — a card
        // re-made on every step of a carousel — asks for the same bitmap again,
        // and without this the host re-fetched AND re-decoded it every time: 26
        // loads of 7 files in one short session of the All Access mirror,
        // measured 2026-09-13. A browser answers the second ask from its cache.
        // (asked before the pictures every window shares: another window's program may have been let read it)
        guard files.mayRead(urlStr) else { finish(nil); return }
        Self.decodedLock.lock()
        let hit = Self.decoded[urlStr]
        Self.decodedLock.unlock()
        if let hit { finish(hit); return }
        NSLog("[image] load %d <- %@", handle, urlStr)
        guard let url = URL(string: urlStr), url.scheme != nil else {
            NSLog("[image] unresolvable src: %@", urlStr)
            finish(nil); return
        }
        let landed: (CGImage?) -> Void = { img in
            if let img { Self.remember(urlStr, img) }
            finish(img)
        }
        if url.isFileURL {
            landed(Self.decode(try? Data(contentsOf: url))); return
        }
        Self.net.dataTask(with: url) { data, _, _ in landed(Self.decode(data)) }.resume()
    }

    /// Decode ONCE, into real pixels.
    ///
    /// `CGImageSourceCreateImageAtIndex` returns a LAZY image: it holds the
    /// compressed bytes and decodes on demand — and Core Animation's demand is
    /// EVERY COMMIT. Measured 2026-09-13 with `sample(1)` on the All Access
    /// mirror: 2957 of the 3004 samples inside `CA::Transaction::commit` sat in
    /// `PNGReadPlugin::decodeImageImp`, under
    /// `CA::Layer::prepare_contents → CA::Render::prepare_image`. The host was
    /// re-running the PNG decoder for six badge bitmaps on every frame, which
    /// put the window at 11 fps where Chrome held 57 on the same machine with
    /// the same files — the image size looked like the cause and was only the
    /// multiplier.
    ///
    /// Drawing the image once into a bitmap context makes the pixels resident,
    /// which is what a browser's decode cache does. The cost moves to load time,
    /// off the main thread (this runs on the URLSession callback or the file
    /// read), and the commit gets a plain texture upload.
    ///
    /// A decoded 12-megapixel image is ~48 MB resident, so the obvious follow-on
    /// is a size-aware decode — `kCGImageSourceThumbnailMaxPixelSize` at the
    /// layer's real on-screen size, re-decoded when it grows — which is also
    /// what browsers do. Not done here: it changes fidelity under scale, and the
    /// defect this fixes is per-frame work, not memory.
    /// url → its decoded image, so a re-made view pays nothing. Capped by COUNT,
    /// which is crude: a decoded 12-megapixel image is ~48 MB, so this holds real
    /// memory, and the size-aware decode named in `LayerTree.displayImage` is the
    /// proper answer to both that and this.
    private static var decoded: [String: CGImage] = [:]
    private static var decodedOrder: [String] = []
    private static let decodedLock = NSLock()
    static func remember(_ url: String, _ img: CGImage) {
        decodedLock.lock()
        if decoded[url] == nil {
            decoded[url] = img
            decodedOrder.append(url)
            while decodedOrder.count > 16, let oldest = decodedOrder.first {
                decoded.removeValue(forKey: oldest); decodedOrder.removeFirst()
            }
        }
        decodedLock.unlock()
    }

    static func decode(_ data: Data?) -> CGImage? {
        guard let data, let src = CGImageSourceCreateWithData(data as CFData, nil),
              let lazy = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
        return forceDecoded(lazy) ?? lazy
    }

    /// One draw into an sRGB bitmap, so the returned image owns its pixels.
    /// Premultiplied-first, little-endian is Core Animation's own layout, so the
    /// upload needs no conversion pass either.
    private static func forceDecoded(_ img: CGImage) -> CGImage? {
        let w = img.width, h = img.height
        guard w > 0, h > 0, let cs = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: cs,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue
                                      | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return nil }
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage()
    }

    func image(_ handle: Int) -> CGImage? { imagesLock.lock(); defer { imagesLock.unlock() }; return images[handle] }
    /// A finished drawing, for its DRAW op (main). Taken, not read: each
    /// handle belongs to one op.
    func takeDrawing(_ handle: Int) -> FinishedDrawing? {
        drawingsLock.lock(); defer { drawingsLock.unlock() }
        return drawings.removeValue(forKey: handle)
    }

    /// A typed array's elements, read in place (no copy) for the length of
    /// `body`; nil when `v` is not a typed array of `kind`.
    static func withTypedArray<T, R>(_ v: JSValue, _ kind: JSTypedArrayType, as: T.Type,
                                     _ body: (UnsafeBufferPointer<T>) -> R) -> R? {
        guard let ctx = v.context?.jsGlobalContextRef, let ref = v.jsValueRef else { return nil }
        var exc: JSValueRef?
        guard JSValueGetTypedArrayType(ctx, ref, &exc) == kind, let obj = JSValueToObject(ctx, ref, &exc) else { return nil }
        let count = JSObjectGetTypedArrayLength(ctx, obj, &exc)
        guard count > 0 else { return body(UnsafeBufferPointer(start: nil, count: 0)) }
        guard let p = JSObjectGetTypedArrayBytesPtr(ctx, obj, &exc) else { return nil }
        return body(UnsafeBufferPointer(start: p.assumingMemoryBound(to: T.self), count: count))
    }

    // ── SVG path data → CGPath (clips, and draw()'s Path2D ops) ─────────────

    func path(for d: String) -> CGPath? {
        pathLock.lock(); defer { pathLock.unlock() }
        if let c = pathCache[d] { return c }
        guard let p = SVGPath.parse(d) else { return nil }
        if pathCache.count > 256 { pathCache.removeAll() }
        pathCache[d] = p
        return p
    }
}


/// The streaming half of fetch(): one session whose delegate hands each reply
/// to the runtime as it arrives — head, chunks, end — and lets a request be
/// cancelled by the id the env gave it. Cache-less, like Bridge.net (the
/// compile cache owns freshness).
final class NetStream: NSObject, URLSessionDataDelegate {
    static let shared = NetStream()
    private let lock = NSLock()
    private var byTask: [Int: (id: Int, bridge: Bridge, t0: CFAbsoluteTime, bytes: Int)] = [:]
    private var byId: [Int: URLSessionDataTask] = [:]
    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c, delegate: self, delegateQueue: nil)
    }()

    func start(_ req: URLRequest, id: Int, bridge: Bridge) {
        let task = session.dataTask(with: req)
        lock.lock()
        byTask[task.taskIdentifier] = (id, bridge, CFAbsoluteTimeGetCurrent(), 0)
        byId[id] = task
        lock.unlock()
        task.resume()
    }

    func cancel(id: Int) {
        lock.lock()
        let task = byId.removeValue(forKey: id)
        if let task { byTask.removeValue(forKey: task.taskIdentifier) }
        lock.unlock()
        task?.cancel()
    }

    private func entry(_ task: URLSessionTask) -> (id: Int, bridge: Bridge, t0: CFAbsoluteTime, bytes: Int)? {
        lock.lock(); defer { lock.unlock() }
        return byTask[task.taskIdentifier]
    }

    /// A web address may send the request on to another, never to anything that is not the web's.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        let web = ["http", "https"].contains(request.url?.scheme?.lowercased() ?? "")
        completionHandler(web ? request : nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        if let e = entry(dataTask) {
            let http = response as? HTTPURLResponse
            var headers: [String: String] = [:]
            for (k, v) in http?.allHeaderFields ?? [:] { headers["\(k)".lowercased()] = "\(v)" }
            let json = (try? JSONSerialization.data(withJSONObject: headers)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            e.bridge.call("__declareFetchHead", [e.id, http?.statusCode ?? 200, json])
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        let e = byTask[dataTask.taskIdentifier]
        if let e { byTask[dataTask.taskIdentifier] = (e.id, e.bridge, e.t0, e.bytes + data.count) }
        lock.unlock()
        guard let e else { return }
        e.bridge.call("__declareFetchChunk", [e.id, data.base64EncodedString()])
        e.bridge.needsFrame()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let e = byTask.removeValue(forKey: task.taskIdentifier)
        if let e { byId.removeValue(forKey: e.id) }
        lock.unlock()
        guard let e else { return }
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? -1
        let ms = (CFAbsoluteTimeGetCurrent() - e.t0) * 1000
        let url = task.originalRequest?.url?.absoluteString ?? ""
        e.bridge.onRuntime {
            e.bridge.mark("fetch \(status)", String(format: "%4d KB in %.0fms  %@", e.bytes / 1024, ms, url))
        }
        e.bridge.call("__declareFetchEnd", [e.id, error?.localizedDescription ?? ""])
        e.bridge.needsFrame()
    }
}


/// WebSocket over URLSessionWebSocketTask, which speaks the whole protocol: the
/// HTTP upgrade handshake (`Upgrade: websocket`, the key and its accept), the
/// frames, ping/pong and the closing handshake. One socket per id the env
/// gave it; text frames cross as strings, binary as base64.
final class SocketHub: NSObject, URLSessionWebSocketDelegate {
    static let shared = SocketHub()
    private let lock = NSLock()
    private var byId: [Int: (task: URLSessionWebSocketTask, bridge: Bridge)] = [:]
    private var idOf: [Int: Int] = [:]                 // taskIdentifier → id
    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.urlCache = nil
        return URLSession(configuration: c, delegate: self, delegateQueue: nil)
    }()

    func open(id: Int, urlStr: String, protocolsJSON: String, bridge: Bridge) {
        guard let url = URL(string: urlStr) else {
            bridge.call("__declareWsClose", [id, 1006, "not a url: \(urlStr)", false]); return
        }
        let protocols = (protocolsJSON.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String]) ?? []
        // no subprotocols: the plain task — an empty list sends an empty
        // Sec-WebSocket-Protocol header, which a server refuses
        let task = protocols.isEmpty ? session.webSocketTask(with: url) : session.webSocketTask(with: url, protocols: protocols)
        lock.lock()
        byId[id] = (task, bridge)
        idOf[task.taskIdentifier] = id
        lock.unlock()
        task.resume()
        receive(id: id, task: task, bridge: bridge)
    }

    private func receive(id: Int, task: URLSessionWebSocketTask, bridge: Bridge) {
        task.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let message):
                switch message {
                case .string(let s): bridge.call("__declareWsMessage", [id, s, false])
                case .data(let d): bridge.call("__declareWsMessage", [id, d.base64EncodedString(), true])
                @unknown default: break
                }
                bridge.needsFrame()
                self.receive(id: id, task: task, bridge: bridge)
            case .failure(let error):
                // a receive fails once the socket is down; report it unless the
                // close was already reported (the delegate's didCloseWith). A
                // close frame from the server leaves its code and reason on the
                // task, and is a clean close, not a failure.
                if self.forget(id: id) {
                    if task.closeCode != .invalid {
                        let text = task.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                        bridge.call("__declareWsClose", [id, task.closeCode.rawValue, text, true])
                    } else {
                        bridge.call("__declareWsClose", [id, 1006, error.localizedDescription, false])
                    }
                    bridge.needsFrame()
                }
            }
        }
    }

    /// Drop the id; true if it was still open (so its close is not yet reported).
    private func forget(id: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let e = byId.removeValue(forKey: id) else { return false }
        idOf.removeValue(forKey: e.task.taskIdentifier)
        return true
    }

    private func entry(_ task: URLSessionTask) -> (id: Int, bridge: Bridge)? {
        lock.lock(); defer { lock.unlock() }
        guard let id = idOf[task.taskIdentifier], let e = byId[id] else { return nil }
        return (id, e.bridge)
    }

    func send(id: Int, payload: String, binary: Bool) {
        lock.lock(); let e = byId[id]; lock.unlock()
        guard let e else { return }
        let message: URLSessionWebSocketTask.Message = binary ? .data(Data(base64Encoded: payload) ?? Data()) : .string(payload)
        e.task.send(message) { [weak self] error in
            if let error, self?.forget(id: id) == true {
                e.bridge.call("__declareWsClose", [id, 1006, error.localizedDescription, false])
                e.bridge.needsFrame()
            }
        }
    }

    func close(id: Int, code: Int, reason: String) {
        lock.lock(); let e = byId[id]; lock.unlock()
        guard let e else { return }
        let c = URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure
        e.task.cancel(with: c, reason: reason.isEmpty ? nil : reason.data(using: .utf8))
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard let e = entry(webSocketTask) else { return }
        e.bridge.call("__declareWsOpen", [e.id, `protocol` ?? ""])
        e.bridge.needsFrame()
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        guard let e = entry(webSocketTask), forget(id: e.id) else { return }
        let text = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        e.bridge.call("__declareWsClose", [e.id, closeCode.rawValue, text, true])
        e.bridge.needsFrame()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        // the upgrade itself refused, or the connection lost before a close frame
        guard let e = entry(task), forget(id: e.id) else { return }
        e.bridge.call("__declareWsClose", [e.id, 1006, error?.localizedDescription ?? "the connection closed", false])
        e.bridge.needsFrame()
    }
}
