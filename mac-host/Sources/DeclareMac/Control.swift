// A control channel for driving the app under test.
//
// WHY NOT SYNTHETIC CGEvents: posting them moves the real cursor and hands the
// events to whatever window is frontmost. That makes tests both invasive (the
// machine becomes unusable while they run) and unreliable — a run of these
// tests silently went to Terminal and to Messages, which read as "hover is
// broken" and "the app ignores clicks" when nothing of the sort was true.
//
// Injecting at the same seam the AppKit view uses (`__declarePointer` and
// friends) costs one thing: it does not exercise NSEvent delivery, tracking
// areas or the responder chain. Those have had real bugs, so a handful of
// checks still want real events. Everything above that seam — hit resolution,
// layout, painting, scrolling — is exercised exactly as in normal use.
//
// Protocol: write newline-separated commands to the channel's `.in` file; replies
// appear in its `.out`. The channel is open only when the app is started with
// DECLARE_CONTROL, and the rig that starts it names the file (DECLARE_CTL_PIPE,
// in the rig's own tree); the app itself knows no tree. Commands:
//   move X Y · down X Y · up X Y · click X Y · scroll X Y DY
//   key NAME [cmd|shift|ctrl|alt ...]
//   trace X Y   (narrate the hit walk)      flows   (dump rich flows)
//   geom        (window id and content box) ping
//   occlusion ignore|honor  (keep a COVERED window rendering, for off-focus shots)
//   attach NAME [input] · detach · automation   (the session the title bar shows —
//     Automation.swift; `input` lets a person's input through, for a rig that
//     posts real events itself)
//   lane NAME [url]   (a new window with a channel of its own beside this one —
//     …NAME.in / .out / .err; see LANES below. mac-host/channel.mjs is a client)

import AppKit
import CoreImage
import ImageIO

final class ControlChannel {
    /// Started by a rig: the channel is open, and the app writes the files a rig
    /// reads. Started any other way, it writes none of them.
    static let driven = Env.vars["DECLARE_CONTROL"] != nil
    /// The file the rig names (`DECLARE_CTL_PIPE`), else one a measurement build
    /// stamped (`DeclareCtlPipe` in Info.plist), else one in this person's own
    /// temporary folder, which no other account can open.
    static let mainPath: String = Env.vars["DECLARE_CTL_PIPE"]
        ?? (Bundle.main.infoDictionary?["DeclareCtlPipe"] as? String) ?? NSTemporaryDirectory() + "declare-ctl/ctl.in"
    /// The folder the channel lives in: where the rigs' other files from this
    /// host go too (`declare-geom.txt`, draw and frost dumps).
    static var scratchDir: String { (mainPath as NSString).deletingLastPathComponent }
    let inPath: String
    private var outPath: String { inPath.hasSuffix(".in") ? String(inPath.dropLast(3)) + ".out" : inPath + ".out" }
    private var timer: Timer?
    private var activity: NSObjectProtocol?
    /// A `liveresize` still stepping. A later size command cancels it: its steps
    /// run on a main-thread timer that falls behind whenever main is busy, and a
    /// step landing after a `resize` put the window back to that step's size —
    /// a one-frame jump, and a window left at the wrong size.
    private var liveResize: Timer?
    /// The channel outlives any one window, so it addresses the FRONT one at
    /// the moment a command arrives rather than holding a program hostage.
    /// A rig that opens a second window talks to the second window, which is
    /// what "the app" means from the outside.
    private let target: () -> ProgramWindow?
    private var bridge: Bridge! { target()?.bridge }
    private var view: DeclareView? { target()?.view }

    /// The session this channel's commands run under and its windows show.
    let automation: Automation
    /// This channel's name when it is a LANE (below); nil for the main channel.
    let lane: String?

    /// The host's channel, which addresses the front window. Set at launch.
    static weak var main: ControlChannel?

    init(target: @escaping () -> ProgramWindow?) {
        self.target = target
        self.inPath = Self.mainPath
        self.automation = Automation.shared
        self.lane = nil
    }

    // ── LANES: one window, one channel ───────────────────────────────────────
    // The main channel addresses whichever window is front, so it drives one
    // program at a time and one automation session. A rig that runs several
    // programs at once — a test suite spreading its programs over windows —
    // asks the main channel for a LANE: `lane NAME [url]` opens a new window
    // with its own channel beside the main one (…NAME.in / .out / .err), and
    // everything about that window goes through it: its commands, its load
    // verdict (`waitload`, the error sidecar), its automation session and its
    // title-bar label. Two lanes share nothing but the app, so their clients
    // never read each other's replies. Closing the window ends the lane.
    init(lane name: String, window: ProgramWindow) {
        self.target = { [weak window] in window }
        let base = Self.mainPath.hasSuffix(".in") ? String(Self.mainPath.dropLast(3)) : Self.mainPath
        self.inPath = base + "." + name + ".in"
        self.automation = Automation()
        self.lane = name
        automation.register(window)
    }

    /// The channel that reports on `w`'s loads: its lane's, else the main one.
    static func reporting(for w: ProgramWindow?) -> ControlChannel? { w?.lane ?? main }

    /// Stop listening (a lane whose window closed). The reply file stays: the
    /// `closewindow` that ended the lane is answered there, and its client has
    /// yet to read it.
    func stop() {
        timer?.invalidate()
        timer = nil
        if let a = activity { ProcessInfo.processInfo.endActivity(a); activity = nil }
        for p in [inPath, errPath, inPath + ".take"] { try? FileManager.default.removeItem(atPath: p) }
    }

    // ── THE FAILURE SIDECAR ────────────────────────────────────────────────
    //
    // A load that fails is a thing on SCREEN: the error page comes up, a person
    // sees it, and an automated caller sees a perfectly healthy control channel
    // answering every command. It cost a measurement round — the rig drove a
    // host that had never loaded its program, and one that had loaded the ERROR
    // PAGE instead (which is itself a Declare program, so "is an app mounted?"
    // said yes). `lasterror` always carried the message, but only a caller who
    // thought to ask ever saw it, and the callers who most need it are exactly
    // the ones that did not think to.
    //
    // So the state is published OUT OF BAND, in a file beside the pipe: present
    // means the last load attempt failed, and its contents are the message.
    // Out of band rather than in the replies because the replies are parsed —
    // `windows` counts its own lines, `newwindow` answers `ok windows=N`, the
    // gate reads `layers=N` — and a prefix or an extra line would break every
    // one of those readers to fix a problem none of them have.
    private var errPath: String { (inPath.hasSuffix(".in") ? String(inPath.dropLast(3)) : inPath) + ".err" }
    /// A load or compile failed: publish it. Called whether or not anything was
    /// shown, so a headless or automated host reports the same as a visible one.
    func noteLoadFailure(_ msg: String) {
        outstanding = msg
        try? msg.write(toFile: errPath, atomically: true, encoding: .utf8)
        settleLoad("error")
    }

    // ── `waitload`: the verdict, the moment there is one ─────────────────────
    // A rig used to learn that a load had finished by sleeping and then asking
    // what was on screen — seconds per program, and an error page left up the
    // whole time. The host knows the moment either way: a load becomes
    // `loading` on its attempt, `ok` on its first commit, `error` when it fails
    // (and the error page's own commit does not undo that).
    private(set) var loadState = "loading"   // nothing has loaded yet
    private var loadWaiters: [() -> Void] = []
    /// The program committed its first frame since its load began.
    func noteCommitted() { if loadState == "loading" { settleLoad("ok") } }
    private func settleLoad(_ s: String) {
        loadState = s
        let w = loadWaiters
        loadWaiters = []
        for f in w { f() }
    }
    fileprivate var loadVerdict: String { loadState == "error" ? "error: " + (outstanding ?? "") : loadState }
    /// The failure standing over this host right now, or nil. Held in memory as
    /// well as on disk so the refusal below costs nothing per command.
    private(set) var outstanding: String?
    /// A new load has begun: the previous verdict no longer describes the host.
    /// Cleared on the ATTEMPT rather than on success, because the success
    /// signal a caller could use — a commit — is one the error page produces
    /// too, and clearing on that would report a failed load as healthy.
    func clearLoadFailure() {
        outstanding = nil
        try? FileManager.default.removeItem(atPath: errPath)
        loadState = "loading"
    }

    /// Verbs that still answer while a load is outstanding: the ones ABOUT the
    /// host rather than about a program, and `eval` — which is how a caller
    /// navigates AWAY from a failure. Blocking that would make the state
    /// unrecoverable through the channel that reports it.
    private static let whileFailed: Set<String> = [
        "ping", "lasterror", "windows", "newwindow", "closewindow", "activate",
        "menukey", "jit", "compilecache", "occlusion", "eval", "platform", "waitload", "waiting",
    ]

    func start() {
        // A harness drives this host from outside, often with its window behind
        // others: App Nap would throttle a background app's timers — this poll
        // among them — to seconds, and the harness reads that as a dead host.
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
            reason: "driven through the control channel")
        try? FileManager.default.createDirectory(atPath: Self.scratchDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard Self.isPrivate(Self.scratchDir) else {
            NSLog("[control] NOT listening: %@ can be written by another account on this Mac, and whoever writes there drives this app", Self.scratchDir)
            return
        }
        // (a command left by an earlier run goes. Not replaced with an empty file: the first poll would take
        // that for one being written, and wait half a second for the rest, before anything is on screen)
        try? FileManager.default.removeItem(atPath: inPath)
        let t = Timer(timeInterval: 0.03, repeats: true) { [weak self] _ in self?.poll(); self?.automation.tick() }
        RunLoop.main.add(t, forMode: .common)
        timer = t
        NSLog("[control] listening on %@", inPath)
    }

    /// A command is a file in this folder, and `eval` runs what it is given: so the folder is this
    /// person's own, and nobody else may write in it.
    private static func isPrivate(_ folder: String) -> Bool {
        var s = stat()
        return lstat(folder, &s) == 0 && (s.st_mode & S_IFMT) == S_IFDIR && s.st_uid == getuid() && s.st_mode & (S_IWGRP | S_IWOTH) == 0
    }

    /// Why a timing verb answers nothing when the stand-in clock paced frames since `statsreset`
    /// (Bridge.swift, the stand-in clock); nil when the display's clock did, or the host was
    /// launched with DECLARE_STANDIN_OK=1 for a reader that wants only the counts.
    static func standInRefusal(_ ticks: Int) -> String? {
        guard ticks > 0, Env.vars["DECLARE_STANDIN_OK"] != "1" else { return nil }
        return "error: no measurement — the display's clock did not run since statsreset (the stand-in clock ticked \(ticks) times: "
            + "a locked or sleeping screen, or DECLARE_NO_DISPLAY). Wake and unlock the screen and measure again."
    }

    private func poll() {
        // ATOMIC TAKE. The old shape — read the inbox, THEN overwrite it empty —
        // had a window between the two where a client's write was silently
        // erased: the command never ran, no reply was ever written, and the
        // client could not tell it lost one. Measured 2026-08-01: two of three
        // `key Tab` probes in a row vanished while the host was healthy, which
        // surfaced as a "focus doesn't advance" bug and cost a day of chasing
        // the wrong layer. rename(2) is atomic on the same volume, so the race
        // is structural now, not probabilistic: a concurrent write either lands
        // before the rename (and is taken whole) or recreates the inbox after
        // (and is taken next tick). Nothing is ever overwritten unread.
        let takePath = inPath + ".take"
        guard FileManager.default.fileExists(atPath: inPath) else { return }
        try? FileManager.default.removeItem(atPath: takePath)
        guard (try? FileManager.default.moveItem(atPath: inPath, toPath: takePath)) != nil else { return }
        defer { try? FileManager.default.removeItem(atPath: takePath) }
        // …but a client CREATES the inbox and then writes it, and a take between the two finds it
        // empty. What it writes next still goes into the file taken (its descriptor follows the
        // rename), so wait for it: dropped, the command never ran and its client waited out its
        // time against a healthy host ("did not answer", oftenest on a busy machine, 2026-12-24).
        var raw = ""
        for _ in 0..<400 {
            raw = (try? String(contentsOfFile: takePath, encoding: .utf8)) ?? ""
            if raw.hasSuffix("\n") { break }
            usleep(1000)
        }
        guard !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        var out: [String] = []
        var deferred = false
        for line in raw.split(separator: "\n") {
            let cmd = line.trimmingCharacters(in: .whitespaces)
            guard !cmd.isEmpty else { continue }
            if let r = run(cmd) { out.append(r) } else { deferred = true }   // nil: the verb replies itself, later
        }
        if !deferred { reply(out) }
    }

    /// Write the reply file — from any thread (a verb answered on the runtime
    /// thread writes it from there).
    private func reply(_ lines: [String]) {
        try? (lines.joined(separator: "\n") + "\n").write(toFile: outPath, atomically: true, encoding: .utf8)
    }

    private func run(_ cmd: String) -> String? {
        let a = cmd.split(separator: " ").map(String.init)
        guard let verb = a.first else { return "empty" }
        // THE AUTOMATION SESSION (Automation.swift): named by `attach`, ended by
        // `detach` or silence; an acting command with none attached starts an
        // anonymous one. A person may have stopped it — then acting is refused.
        switch verb {
        case "attach":
            guard a.count > 1 else { return "usage: attach NAME [input]" }
            automation.attach(name: a[1], allowInput: a.dropFirst(2).contains("input"), target: target())
            return "ok " + automation.describe()
        case "detach":
            automation.detach()
            return "ok"
        case "automation":
            return automation.describe()
        case "sound":
            // `sound [on|off]` — whether the host is heard (HostSound: off under automation)
            if a.count > 1 { HostSound.muted = a[1] != "on" }
            return "sound=\(HostSound.muted ? "off" : "on")"
        default:
            let appLevel = lane == nil && ["windows", "newwindow", "closewindow", "lane"].contains(verb)
            if let refusal = automation.note(words: a, target: target(), appLevel: appLevel) { return refusal }
        }
        // Almost every verb below reaches through `bridge`/`view` into a window.
        // With none open there is nothing to address, and answering plainly
        // beats trapping on an implicit unwrap inside a test run. The few verbs
        // that are ABOUT windows rather than about a program still work.
        let windowless = ["ping", "windows", "newwindow", "closewindow", "menukey", "activate", "jit",
                          "compilecache", "occlusion", "waitload", "downloaded", "waiting"]
        guard target() != nil || windowless.contains(verb) else { return "no window" }
        // A LOAD FAILED AND NOTHING HAS LOADED SINCE. Every verb below this line
        // answers ABOUT A PROGRAM, and the program on screen is the error page —
        // so a geometry, a hit walk or a click would answer truthfully about the
        // wrong thing, which is the worst kind of answer a harness can get. The
        // sidecar (above) lets a caller notice without asking; this makes the
        // caller who never asks fail LOUDLY at the point of use instead of
        // collecting plausible numbers about an error page.
        if let e = outstanding, !Self.whileFailed.contains(verb) {
            return "!! load failed: " + e
        }
        func num(_ i: Int) -> Double { i < a.count ? (Double(a[i]) ?? 0) : 0 }

        switch verb {
        case "ping":
            return "ok"
        case "waitload":
            // `waitload [seconds]` — answers when the current load has an
            // outcome: `ok` (it committed a frame), `error: <message>`, or
            // `timeout` (default 20s). At once when there already is one.
            if loadState != "loading" { return loadVerdict }
            let limit = a.count > 1 ? (Double(a[1]) ?? 20) : 20
            var answered = false
            loadWaiters.append { [weak self] in
                guard !answered else { return }
                answered = true
                self?.reply([self?.loadVerdict ?? "loading"])
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + limit) { [weak self] in
                guard !answered else { return }
                answered = true
                self?.reply(["timeout"])
            }
            return nil
        case "jit":
            // Is JavaScriptCore compiling? The measured answer, so a test can
            // assert it — the entitlement went missing for weeks precisely
            // because nothing outside a benchmark could tell.
            return Bridge.jit.line
        case "compilecache":
            // `compilecache` reports; `compilecache clear` empties it. A cache
            // you cannot inspect or drop is one you end up mistrusting, and a
            // stale-compile hunt should start by ruling this out in one command.
            if a.count > 1, a[1] == "clear" {
                CompileService.shared.clearCache()
                return "cleared"
            }
            return CompileService.shared.cacheReport()
        case "geom":
            let b = view?.bounds ?? .zero
            return "content \(Int(b.width))x\(Int(b.height))"
                 + " layers=\(bridge.tree?.layerCount() ?? -1)"
                 + " subviews=\(view?.subviews.count ?? -1)"
        case "occlusion":
            // `occlusion ignore` keeps a COVERED window painting (so `shot` can
            // capture it at full WindowServer fidelity without it being front);
            // `occlusion honor` restores the normal idle-when-hidden behaviour.
            // Bare `occlusion` reports the current state.
            if a.count > 1 {
                Launch.ignoreOcclusion = (a[1] == "ignore" || a[1] == "off")
                target()?.pushVisibility()   // un-idle a now-covered window at once
            }
            return "occlusion " + (Launch.ignoreOcclusion ? "ignored — renders while covered" : "honored")
        case "raise":
            // the window in front of every other app's, without activating the app or taking key
            // focus: a benchmark's window on show, as a window just opened in the background is
            guard let w = target()?.window else { return "no window" }
            w.orderFrontRegardless()
            return "ok"
        case "minimize":
            // minimize on|off — the window into the Dock and back, as its yellow button does
            guard let w = target()?.window else { return "no window" }
            if a.count > 1 && a[1] == "off" { w.deminiaturize(nil) } else { w.miniaturize(nil) }
            return "ok"
        case "hideapp":
            // hideapp on|off — the whole app hidden (⌘H) and shown again, without activating it
            if a.count > 1 && a[1] == "off" { NSApp.unhideWithoutActivation() } else { NSApp.hide(nil) }
            return "ok"
        case "move", "down", "up":
            let type = verb == "move" ? "pointermove" : verb == "down" ? "pointerdown" : "pointerup"
            if verb == "down" { buttons = 1 } else if verb == "up" { buttons = 0 }
            send(type, num(1), num(2))
            return "ok"
        case "click":
            send("pointermove", num(1), num(2))
            buttons = 1; send("pointerdown", num(1), num(2))
            buttons = 0; send("pointerup", num(1), num(2))
            // a link in a document's text is the host's to follow, as a real press's is (DeclareView.mouseUp)
            if let (flow, at) = bridge.tree?.richFlow(atModel: CGPoint(x: num(1), y: num(2))), let href = flow.link(at: at) {
                bridge.call("__declareRichLink", [flow.flowId, href])
            }
            return "ok"
        case "scroll":
            // Through the WHEEL entry, claims first — the injected scroll
            // stands in for a user wheel, so it must behave like one
            // (an `onWheel` view hears it before any scroller). Optional
            // fifth arg: pinch (the ctrl+wheel / magnify flag).
            // The same entry the view's scrollWheel takes (LayerTree.wheel): a
            // legacy wheel — no phases, so the stream ends when it goes quiet.
            bridge.tree?.wheel(atModel: CGPoint(x: num(1), y: num(2)), dx: CGFloat(num(4)), dy: CGFloat(num(3)),
                               pinch: num(5) != 0, phase: [], momentum: [])
            return "ok"
        case "key":
            let name = a.count > 1 ? a[1] : ""
            var mods = 0
            for m in a.dropFirst(2) {
                switch m {
                case "shift": mods |= 1
                case "cmd", "meta": mods |= 2
                case "ctrl": mods |= 4
                case "alt", "option": mods |= 8
                default: break
                }
            }
            bridge.call("__declareKey", ["keydown", name, mods, 0])
            bridge.call("__declareKey", ["keyup", name, mods, 0])
            bridge.needsFrame()
            return "ok"
        case "nativekey":
            // `nativekey down|up|flags|equiv <keyCode> [chars] [flags-hex]` — a real
            // NSEvent handed to the view's own keyDown / keyUp / flagsChanged,
            // so the host's reading of a keystroke (its key and code tables,
            // modifier sides) is tested as the keyboard drives it, without the
            // app having to be frontmost. `flags` carries the raw modifier
            // flags, device side bits included (0x20102 = left Shift down).
            guard a.count > 2, let v = view, let k = UInt16(a[2]) else {
                return "usage: nativekey down|up|flags|equiv <keyCode> [chars] [flags-hex]"
            }
            let type: NSEvent.EventType = a[1] == "up" ? .keyUp : a[1] == "flags" ? .flagsChanged : .keyDown
            let ch = a.count > 3 ? (a[3] == "space" ? " " : a[3]) : ""
            let flags = NSEvent.ModifierFlags(rawValue: a.count > 4 ? UInt(a[4], radix: 16) ?? 0 : 0)
            guard let e = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags,
                                           timestamp: ProcessInfo.processInfo.systemUptime,
                                           windowNumber: v.window?.windowNumber ?? 0, context: nil,
                                           characters: type == .flagsChanged ? "" : ch,
                                           charactersIgnoringModifiers: type == .flagsChanged ? "" : ch,
                                           isARepeat: false, keyCode: k)
            else { return "bad event" }
            switch type {
            case .keyUp: v.keyUp(with: e)
            case .flagsChanged: v.flagsChanged(with: e)
            default:
                // `nativekey equiv …`: the path AppKit takes for a key
                // equivalent — the window's views first, then the main menu,
                // then keyDown — so the walk-first ⌘ path is tested as a
                // keyboard drives it, without the app frontmost
                if a[1] == "equiv" {
                    if v.window?.performKeyEquivalent(with: e) == true { return "ok: view" }
                    if NSApp.mainMenu?.performKeyEquivalent(with: e) == true { return "ok: menu" }
                }
                v.keyDown(with: e)
            }
            return "ok"
        case "nativeclick":
            // `nativeclick X Y` (model space) — a real mouse-down handed to the
            // view's own mouseDown, its mouse-up queued behind it, so a press on a
            // native field (or its idle picture) runs AppKit's path without the
            // pointer moving or the app coming forward.
            guard let v = view, let w = v.window else { return "no window" }
            let loc = v.convert(NSPoint(x: num(1), y: v.bounds.height - num(2)), to: nil)
            func ev(_ t: NSEvent.EventType) -> NSEvent? {
                NSEvent.mouseEvent(with: t, location: loc, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                   windowNumber: w.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)
            }
            guard let down = ev(.leftMouseDown), let up = ev(.leftMouseUp) else { return "bad event" }
            NSApp.postEvent(up, atStart: false)
            v.mouseDown(with: down)
            return "ok responder \(w.firstResponder.map { String(describing: type(of: $0)) } ?? "nil")"
        case "webeval":
            // `webeval <nodeId> <js…>` — run script in an island's page (WebIsland) and
            // answer with its result: press a tenant's button, read its state.
            guard a.count > 2, let t = bridge.tree, let w = t.node(Int(num(1)))?.web else { return "no web island \(a.count > 1 ? a[1] : "")" }
            let src = a[2...].joined(separator: " ")
            let sem = DispatchSemaphore(value: 0)
            var out = "(no answer)"
            w.web.evaluateJavaScript(src) { v, e in
                out = e.map { "ERROR \($0.localizedDescription)" } ?? String(describing: v ?? "undefined")
                sem.signal()
            }
            let until = Date().addingTimeInterval(5)
            while sem.wait(timeout: .now()) == .timedOut && Date() < until { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
            return out
        case "webislands":
            guard let t = bridge.tree else { return "no tree" }
            var lines: [String] = []
            for (n, r) in t.overlays() {
                guard let w = n.web else { continue }
                var parts: [String] = ["#\(n.id)", "rect=\(NSStringFromRect(r))", "container=\(NSStringFromRect(w.container.frame))",
                                       "hidden=\(w.container.isHidden)", "web=\(NSStringFromRect(w.web.frame))"]
                let visible: Bool = w.web.window?.occlusionState.contains(.visible) ?? false
                parts.append("windowVisible=\(visible)")
                parts.append("mask=\(w.container.layer?.mask.map { NSStringFromRect($0.frame) } ?? "none") key=\(n.nativeClipKey.prefix(6).map { Int($0) })")
                parts.append("snapshots=\(w.snapshotsTaken) changed=\(w.snapshotsChanged) ms=\(Int(w.snapshotMs)) sampled=\(w.sampled)")
                lines.append(parts.joined(separator: " "))
            }
            // "none" when there are none, so the reply is never empty
            return lines.isEmpty ? "none" : lines.joined(separator: "\n")
        case "editables":
            // every native field: its node, whether it shows (or is drawn idle), where
            guard let t = bridge.tree else { return "no tree" }
            let eds = t.overlays().compactMap { (n, r) -> String? in
                guard let e = n.editable else { return nil }
                return "#\(n.id) active=\(e.active) idleHidden=\(e.idleLayer.isHidden) rect=\(NSStringFromRect(r)) text=\(e.nativeText.debugDescription)"
                    + (e.nativeSelection.map { " sel=\($0.location)+\($0.length)" } ?? "")
                    + (e.editorGeometry.map { " " + $0 } ?? "") + " " + e.pictureGeometry
            }
            return eds.isEmpty ? "none" : eds.joined(separator: "\n")
        case "trace":
            bridge.call("__declareTraceHit", [num(1), num(2)])
            return "ok (see the log)"
        case "who":
            // who X Y — every CONTENT-BEARING layer whose frame covers this model
            // point, with its effective visibility computed by walking superlayers.
            // CALayer.hitTest is useless here: it answers for transparent layers
            // too, so the topmost veil always wins. This reports only layers that
            // could actually be the pixels: contents set, or a background color.
            guard let t = bridge.tree, let v = view, let hostL = v.layer else { return "no tree" }
            let mx = num(1), my = num(2)
            let pt = CGPoint(x: mx, y: v.bounds.height - my)
            var lines: [String] = []
            func visitAll(_ l: CALayer, _ path: (CALayer) -> String?) {
                var stack: [CALayer] = [l]
                while let cur = stack.popLast() {
                    if let tag = path(cur) { lines.append(tag) }
                    for sub in cur.sublayers ?? [] { stack.append(sub) }
                }
            }
            visitAll(hostL) { cur in
                guard cur.contents != nil || cur.backgroundColor != nil else { return nil }
                let inHost = cur.convert(cur.bounds, to: hostL)
                guard inHost.contains(pt) else { return nil }
                var eff = false
                var walk: CALayer? = cur
                var clipped = false
                while let w2 = walk {
                    if w2.isHidden { eff = true }
                    if w2 !== cur, w2.masksToBounds {
                        let r = cur.convert(cur.bounds, to: w2)
                        if !r.intersects(w2.bounds) { clipped = true }
                    }
                    walk = w2.superlayer
                }
                var owner = "?"
                t.forEachNode { nd in
                    if nd.layer === cur { owner = "#\(nd.id)" }
                    else if nd.content === cur, nd.content !== nd.layer { owner = "#\(nd.id)(content)" }
                    else if nd.draw === cur { owner = "#\(nd.id)(DRAW)" }
                    else if nd.gradient === cur { owner = "#\(nd.id)(grad)" }
                    else if nd.rich?.contentLayer === cur { owner = "#\(nd.id)(RICHBAND)" }
                }
                var home = ""
                if owner == "?" {
                    // an ORPHAN: name the nearest ANCESTOR layer a node still owns
                    var up = cur.superlayer
                    while let u = up {
                        var uo: String? = nil
                        t.forEachNode { nd in
                            if nd.layer === u { uo = "#\(nd.id)" }
                            else if nd.content === u { uo = "#\(nd.id)(content)" }
                            else if nd.clipHost === u { uo = "#\(nd.id)(cliphost)" }
                        }
                        if let o = uo { home = " ⟸ inside \(o)"; break }
                        up = u.superlayer
                    }
                    if home.isEmpty { home = " ⟸ inside NO owned ancestor" }
                }
                return "\(owner) \(cur.contents != nil ? "img" : "bg") frame@host=\(NSStringFromRect(inHost)) hidden=\(eff) clippedOut=\(clipped)\(home)"
            }
            return lines.isEmpty ? "no content-bearing layer at (\(mx),\(my))" : lines.joined(separator: "\n")
        case "inside":
            // inside <id> — the node's own layer anatomy: sublayers in order,
            // the draw/content/gradient layers, and the transform. `chain` walks
            // UP; this looks DOWN one level, which is where a z-order or a
            // missing-sublayer defect lives.
            guard let t = bridge.tree, let n = t.node(Int(num(1))) else { return "no node" }
            var out: [String] = []
            let tf = n.layer.transform
            out.append("node #\(Int(num(1))) box=\(NSStringFromRect(n.box)) scaleK=\(n.scaleK) hidden=\(n.layer.isHidden)")
            out.append("  transform: m11=\(tf.m11) m22=\(tf.m22) m41=\(tf.m41) m42=\(tf.m42)")
            out.append("  draw layer: \(n.draw == nil ? "NIL" : "present, contents=\(n.draw!.contents == nil ? "NIL" : "set") bounds=\(NSStringFromRect(n.draw!.bounds)) pos=\(NSStringFromPoint(n.draw!.position)) hidden=\(n.draw!.isHidden) super=\(n.draw!.superlayer == nil ? "DETACHED" : "attached")")")
            for (i, sub) in (n.layer.sublayers ?? []).enumerated() {
                let tag = sub === n.draw ? "DRAW" : sub === n.content && n.content !== n.layer ? "content" : sub === n.gradient ? "gradient" : "?"
                out.append("  sub[\(i)] \(tag) bounds=\(NSStringFromRect(sub.bounds)) pos=\(NSStringFromPoint(sub.position)) hidden=\(sub.isHidden) contents=\(sub.contents == nil ? "nil" : "set")")
            }
            return out.joined(separator: "\n")
        case "chain":
            bridge.tree?.dumpLayerChain(Int(num(1)))
            return "ok (see the log)"
        case "subviews":
            // Every AppKit subview and its frame — anything here intercepts REAL
            // presses via overlayOwns(), which injected input does not exercise.
            guard let v = view else { return "no view" }
            var lines: [String] = ["subviews=\(v.subviews.count)"]
            for sub in v.subviews {
                lines.append("  \(type(of: sub)) hidden=\(sub.isHidden) frame=\(NSStringFromRect(sub.frame))")
            }
            return lines.joined(separator: "\n")
        case "activate":
            // Automation deliberately does NOT seize the foreground, but a key
            // equivalent needs somewhere to go: `performClose:` and friends are
            // sent to a nil target and resolved through the key window's
            // responder chain, and an INACTIVE app has no key window. So a test
            // of ⌘W must first put the app where a person pressing ⌘W would
            // have it. Ask for that explicitly rather than making every rig
            // reach for System Events and accessibility permission.
            //
            // AND THEN WAIT FOR IT. `activate` only REQUESTS the foreground; the
            // key window is established a runloop turn or two later, and under
            // load it is later still. A rig that sent `activate` and then
            // `menukey w cmd` in the same breath got "handled" and no close —
            // the menu matched, the nil-target action found no key window, and
            // the whole thing looked like broken ⌘W wiring rather than a race.
            // So "ok" now MEANS there is somewhere for a key equivalent to go;
            // "no key window" says plainly that there is not, instead of
            // handing back a promise the next command cannot rely on.
            // AND THEN WAIT FOR IT, because `activate` only REQUESTS the
            // foreground. The key window arrives a runloop turn or more later,
            // and a rig that sent `activate` and `menukey w cmd` in the same
            // breath got "handled" and no close: the menu matched, the
            // nil-target action found no key window, and a race read as broken
            // ⌘W wiring. Two requesters because they fail in different
            // conditions — NSApp's own call is the historical one, and
            // NSRunningApplication's is the one that still lands when the app
            // was spawned from a terminal rather than through LaunchServices.
            NSApp.activate(ignoringOtherApps: true)
            NSRunningApplication.current.activate(options: [.activateAllWindows])
            // An automated window opens at the back (ProgramWindow.present); a
            // rig asking for the foreground means this window.
            (NSApp.delegate as? AppDelegate)?.front?.window.makeKeyAndOrderFront(nil)
            let deadline = Date().addingTimeInterval(2.0)
            while NSApp.keyWindow == nil && Date() < deadline {
                RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
            }
            // ⚠ "ok" IS STILL NOT A PROMISE OF THE FOREGROUND. The system can
            // withhold it outright — measured 2026-09-19 on this machine, where
            // neither requester moved `NSApp.isActive` off false and no key
            // window ever arrived, through LaunchServices as well as a spawn —
            // and a key equivalent sent then reports "handled" and does nothing.
            // The wait above buys the race; it cannot buy a policy decision. A
            // rig that needs the close ITSELF, rather than the menu wiring,
            // should use `closewindow`, which does not go through the menu.
            return "ok"
        case "menukey":
            // `menukey w cmd` — dispatch a key equivalent through the REAL menu,
            // the same call AppKit makes for a keystroke. Not a keystroke
            // simulation: System Events needs accessibility permission and the
            // app to be frontmost, neither of which a test should require.
            // Answers whether the menu claimed it, so "⌘W is wired" is a fact a
            // test can assert rather than infer from a side effect.
            //
            // ⚠ "handled" means the MENU matched the item, not that anything
            // happened. Items with a nil target reach their action through the
            // key window's responder chain, so in an inactive app ⌘W reports
            // handled and closes nothing. Send `activate` first.
            let ch = a.count > 1 ? a[1] : ""
            guard !ch.isEmpty else { return "usage: menukey <char> [cmd|shift|alt|ctrl]…" }
            var flags: NSEvent.ModifierFlags = []
            for m in a.dropFirst(2) {
                switch m {
                case "cmd", "meta": flags.insert(.command)
                case "shift": flags.insert(.shift)
                case "alt", "option": flags.insert(.option)
                case "ctrl": flags.insert(.control)
                default: break
                }
            }
            guard let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
                                           timestamp: ProcessInfo.processInfo.systemUptime,
                                           windowNumber: NSApp.keyWindow?.windowNumber ?? 0,
                                           context: nil, characters: ch,
                                           charactersIgnoringModifiers: ch, isARepeat: false, keyCode: 0)
            else { return "bad event" }
            return NSApp.mainMenu?.performKeyEquivalent(with: e) == true ? "handled" : "unhandled"
        case "waiting":
            // is the front window waiting for its program, and in what words (WaitingView)
            return target()?.waiting.map { $0.words } ?? "no"
        case "escape":
            // `escape [repeat]`: an Escape as if in full screen, which is not entered (it would take the
            // person's screen); answers whether it would have left
            guard let v = view else { return "no window" }
            let was = (v.inFullScreen, v.leaveFullScreen)
            var left = false
            v.inFullScreen = { true }; v.leaveFullScreen = { left = true }
            v.escape(mods: 0, isRepeat: a.count > 1)
            bridge.needsFrame()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in (v.inFullScreen, v.leaveFullScreen) = was; self?.reply([left ? "left" : "stayed"]) }
            return nil
        case "downloaded":
            // `downloaded <path>`: would a person be asked before this file is opened? (Downloads.swift)
            return a.count > 1 && Downloads.mark(URL(fileURLWithPath: a[1...].joined(separator: " "))) != nil ? "yes" : "no"
        case "windows":
            // Which windows exist, front first — the order every other verb
            // resolves against.
            guard let app = NSApp.delegate as? AppDelegate else { return "no app" }
            if app.windows.isEmpty { return "(none)" }
            return app.windows.map {
                ($0 === target() ? "* " : "  ") + "#\($0.window.windowNumber) "
                + "\(Int($0.window.frame.width))x\(Int($0.window.frame.height)) \($0.currentURL)"
                + ($0.lane.map { " lane=\($0.lane ?? "")" } ?? "")
            }.joined(separator: "\n")
        case "lane":
            // `lane NAME [url]` — a window with a channel of its own (LANES,
            // above). Answers where that channel listens.
            guard lane == nil else { return "error: a lane opens lanes only from the main channel" }
            guard a.count > 1, a[1].allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) else {
                return "usage: lane NAME [url]   (NAME: letters, digits, - and _)"
            }
            guard let app = NSApp.delegate as? AppDelegate else { return "no app" }
            if app.windows.contains(where: { $0.lane?.lane == a[1] }) { return "error: lane \(a[1]) is open" }
            let w = app.newWindow()
            let ch = ControlChannel(lane: a[1], window: w)
            w.lane = ch
            ch.start()
            w.refreshAutomation()
            let url = a.dropFirst(2).joined(separator: " ")
            if !url.isEmpty { w.open(url) }
            return "ok lane=\(a[1]) window=#\(w.window.windowNumber) in=\(ch.inPath)"
        case "newwindow":
            // `newwindow [url]` — a second program, in its own window and its
            // own runtime. Without this the multi-window path has no probe.
            guard lane == nil else { return "error: a lane drives its own window; ask the main channel for another lane" }
            guard let app = NSApp.delegate as? AppDelegate else { return "no app" }
            let url = a.dropFirst().joined(separator: " ")
            let w = app.newWindow()
            if !url.isEmpty { w.open(url) }
            return "ok windows=\(app.windows.count)"
        case "edit":
            // `edit copy|cut|paste` — the Edit menu's action, sent straight to
            // the program's view as the menu item reaches it through the key
            // window. An automated window opens at the back and a test takes no
            // focus, so it has no key window for `menukey c cmd` to reach; this
            // performs the action itself, and `menukey` tests the menu's wiring.
            guard let v = view else { return "no window" }
            switch a.count > 1 ? a[1] : "" {
            case "copy": v.copy(nil)
            case "cut": v.cut(nil)
            case "paste": v.paste(nil)
            case "undo": v.undo(nil)
            case "redo": v.redo(nil)
            case "canundo": return v.validateMenuItem(NSMenuItem(title: "", action: #selector(DeclareView.undo(_:)), keyEquivalent: "")) ? "yes" : "no"
            default: return "usage: edit copy|cut|paste|undo|redo|canundo"
            }
            return "ok"
        case "closewindow":
            guard let app = NSApp.delegate as? AppDelegate else { return "no app" }
            guard let w = target() else { return "no window" }
            w.window.performClose(nil)
            return "ok windows=\(app.windows.count)"
        case "lasterror":
            // What a person would have been shown in a dialog. "-" means the
            // program loaded; anything else is the failure, verbatim.
            return bridge.lastError ?? "-"
        case "chrome":
            // `chrome inspector|source` — the titlebar toggles, which a rig
            // cannot reach any other way: `click` speaks the program's MODEL
            // coordinates, and the title bar is not in them.
            guard let w = (NSApp.delegate as? AppDelegate)?.front else { return "no window" }
            switch a.count > 1 ? a[1] : "" {
            case "inspector": w.toggleInspector()
            case "source": w.toggleViewer()
            case "back": w.goBack()
            case "forward": w.goForward()
            case "": break
            default: return "usage: chrome [inspector|source|back|forward]"
            }
            return "source=\(w.viewing ? "on" : "off")  inspector=\(w.inspectorOpen ? "on" : "off")"
                 + "  back=\(w.canGoBack ? "on" : "off")  forward=\(w.canGoForward ? "on" : "off")"
                 + "  url=\(w.currentURL)"
        case "platform":
            // Where the compiler and library are being read from, and WHICH
            // platform was baked here — the question a rig must be able to ask
            // before it trusts a measurement. There is no "is it stale?" half
            // any more: the platform is fixed when the app is built, and
            // bundle.sh will not assemble a stale one.
            let stamp = Bundle.main.object(forInfoDictionaryKey: "DeclareToolchain") as? String
            return "platform=" + Bridge.platformBase()
                 + "\n  toolchain: " + (stamp.flatMap { $0.isEmpty ? nil : $0 } ?? "unstamped")
        case "statsreset":
            bridge.resetStats()
            return "ok"
        case "stats":
            // timings across the stand-in clock are not the display's: refused, so a locked or
            // sleeping screen can never pass for a measurement (DECLARE_STANDIN_OK=1 on the host
            // reports them anyway, for a reader that wants only the counts)
            let standIn = bridge.standInTicksSinceReset
            if let refused = ControlChannel.standInRefusal(standIn) { return refused }
            return bridge.statsReport() + "\n  clock: " + (standIn > 0 ? "stand-in (\(standIn) ticks since statsreset) — not the display's timing" : "display")
        case "clock":
            // which clock has paced frames since statsreset: the display's, or the stand-in's
            let standIn = bridge.standInTicksSinceReset
            return standIn > 0 ? "stand-in \(standIn)" : "display"
        case "maintrace":
            if let refused = ControlChannel.standInRefusal(bridge.standInTicksSinceReset) { return refused }
            // main's ticks and commit applies since `statsreset` (DECLARE_MAINTRACE), s:
            // "T vsync period entry stepEnd live moved" and "A start end commits" per line
            let ticks = bridge.mainTicks.map {
                String(format: "T %.6f %.6f %.6f %.6f %d %d", $0.vsync, $0.period, $0.entry, $0.stepEnd, $0.live ? 1 : 0, $0.moved ? 1 : 0)
            }
            let applies = bridge.mainApplies.map { String(format: "A %.6f %.6f %d", $0.start, $0.end, $0.n) }
            let all = ticks + applies
            return all.isEmpty ? "none" : all.joined(separator: "\n")
        case "sweep":
            // sweep X0 X1 Y N HZ — inject N pointer moves from X0 to X1 at HZ, with the
            // buttons `down` left held (a drag after `down`, a hover otherwise),
            // RETURNING TO THE RUN LOOP between each so the display link commits
            // frames in between, exactly as it does under a real mouse. (Driving
            // this from the control channel's own reply loop would serialize the
            // moves and measure nothing but the channel.)
            let x0 = num(1), x1 = num(2), y = num(3)
            let n = max(2, Int(num(4))), hz = max(1.0, num(5))
            var i = 0
            let held = buttons
            let t = Timer.scheduledTimer(withTimeInterval: 1.0 / hz, repeats: true) { [weak bridge] timer in
                guard let bridge else { timer.invalidate(); return }
                let f = Double(i) / Double(n - 1)
                bridge.call("__declarePointer", ["pointermove", x0 + (x1 - x0) * f, y, held, 0])
                bridge.needsFrame()
                i += 1
                if i >= n { timer.invalidate() }
            }
            RunLoop.main.add(t, forMode: .common)
            return "sweeping \(n) moves at \(Int(hz))Hz (~\(Int(Double(n) / hz * 1000))ms)"
        case "textinsert", "textundo", "textvalue":
            // The focused native field's own editing path, as the keyboard and
            // the Edit menu drive it: `textinsert <text>` types (or pastes) at
            // the selection through the field editor, so AppKit asks whether the
            // change may happen as it would for a key (editing-values.md §7);
            // `textundo` is Edit > Undo; `textvalue` reads what the field holds.
            guard let tv = view?.window?.firstResponder as? NSTextView else { return "no field has focus" }
            switch a[0] {
            case "textinsert": tv.insertText(a.dropFirst().joined(separator: " "), replacementRange: NSRange(location: NSNotFound, length: 0))
            case "textundo": tv.undoManager?.undo()
            default: break
            }
            return tv.string
        case "eval":
            // Evaluate JS in the app's own context and return the result.
            //
            // The one thing the channel could not do. Every other verb here is a
            // question someone had to predict and compile in; this asks anything
            // the runtime can answer — `__app` (the live App), `__declare` (the
            // inspect bridge), any surface, any attribute — with no rebuild and
            // without losing the app's state, which is what makes probing the
            // native host as cheap as puppeteer's page.evaluate.
            // The runtime lives on its own thread (Bridge, THE RUNTIME THREAD):
            // the script runs there and the reply is written from there. The
            // main thread never waits on the runtime — this verb is the reason
            // the channel can answer asynchronously.
            let src = a.dropFirst().joined(separator: " ")
            guard !src.isEmpty else { return "usage: eval <javascript>" }
            bridge.evaluate(src) { [weak self] r in self?.reply([r]) }
            return nil
        case "frost":
            // Is the frost actually ON? Four things have to line up and any one
            // of them fails silently, invisibly, and looks like "the blur is
            // gone": the BACKDROP op arriving, a frost layer being made, the
            // CIFilter chain landing on it, and the hosting view having
            // `layerUsesCoreImageFilters` (without which backgroundFilters is
            // accepted and ignored — no warning, just an unblurred wash).
            guard let t = bridge.tree else { return "no tree" }
            var specs = 0, layers = 0, filtered = 0, attached = 0, sized = 0
            var sample = ""
            t.forEachNode { n in
                guard let s = n.backdrop else { return }
                specs += 1
                guard let fl = n.frostLayer else { return }
                layers += 1
                if !(fl.backgroundFilters as? [CIFilter] ?? []).isEmpty { filtered += 1 }
                if fl.superlayer != nil { attached += 1 }
                if fl.bounds.width > 0, fl.bounds.height > 0 { sized += 1 }
                if sample.isEmpty {
                    sample = String(format: "#%d blur=%.1f sat=%.2f filters=%d bounds=%@ hidden=%@",
                                    n.id, s.blur, s.saturate,
                                    (fl.backgroundFilters as? [CIFilter] ?? []).count,
                                    NSStringFromRect(fl.bounds), fl.isHidden ? "y" : "n")
                }
            }
            let ciOK = view?.layerUsesCoreImageFilters == true
            return "backdrop specs=\(specs)  frostLayers=\(layers)  withFilters=\(filtered)"
                 + "  inTree=\(attached)  nonEmptyBounds=\(sized)"
                 + "  layerUsesCoreImageFilters=\(ciOK ? "YES" : "NO ⚠ (filters are ignored without it)")"
                 + (sample.isEmpty ? "" : "\n  e.g. " + sample)
        case "frostbench":
            // What would a REBUILT frost cost? `backgroundFilters` is dead on
            // this OS (frostprobe: eight configurations, zero blur, still ~2x
            // WindowServer CPU), so the frost has to be produced from a captured
            // backdrop — and the only unknown in that design is the capture.
            //
            // The old CPU sampler did one full-resolution `render(in:)` PER
            // FROSTED NODE PER COMMIT and ran weather at 0.45fps. This measures
            // the two things that change that: doing it ONCE for the whole
            // window, and doing it at reduced resolution (a 14pt blur does not
            // need 1:1 pixels). `frostbench [scale] [reps]`.
            guard let v = view, let vroot = v.layer else { return "no view" }
            let scale = a.count > 1 ? num(1) : 0.25
            let reps = a.count > 2 ? Int(num(2)) : 5
            // An optional NODE to render instead of the whole tree. The whole
            // tree is what the old sampler did; the point of the rebuild is that
            // a frost only needs the handful of layers actually BENEATH it, so
            // this is how we find out what that costs.
            let root: CALayer = a.count > 3 ? (bridge.tree?.node(Int(num(3)))?.layer ?? vroot) : vroot
            func countLayers(_ l: CALayer) -> Int {
                1 + (l.sublayers ?? []).reduce(0) { $0 + countLayers($1) }
            }
            let subtree = countLayers(root)
            let box = v.bounds
            let w = Int(box.width * scale), h = Int(box.height * scale)
            guard w > 0, h > 0, let cs = CGColorSpace(name: CGColorSpace.sRGB) else { return "bad scale" }
            var renderMs: [Double] = [], blurMs: [Double] = []
            var img: CGImage?
            for _ in 0..<reps {
                guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                          bytesPerRow: 0, space: cs,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue) else { break }
                ctx.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
                let t0 = CFAbsoluteTimeGetCurrent()
                root.render(in: ctx)                       // the capture
                renderMs.append((CFAbsoluteTimeGetCurrent() - t0) * 1000)
                guard let snap = ctx.makeImage() else { break }
                let t1 = CFAbsoluteTimeGetCurrent()
                let ci = CIImage(cgImage: snap)
                if let f = CIFilter(name: "CIGaussianBlur") {
                    f.setValue(ci.clampedToExtent(), forKey: kCIInputImageKey)
                    f.setValue(14.0 * scale, forKey: kCIInputRadiusKey)
                    if let out = f.outputImage?.cropped(to: ci.extent) {
                        img = ControlChannel.ciContext.createCGImage(out, from: ci.extent)
                    }
                }
                blurMs.append((CFAbsoluteTimeGetCurrent() - t1) * 1000)
            }
            func best(_ xs: [Double]) -> Double { xs.min() ?? -1 }
            func med(_ xs: [Double]) -> Double { xs.isEmpty ? -1 : xs.sorted()[xs.count / 2] }
            return String(format: "capture %dx%d (scale %.2f), %d reps, %d layers in the rendered subtree (window has %d)\n"
                          + "  render(in:)  best=%.2fms med=%.2fms\n"
                          + "  blur once    best=%.2fms med=%.2fms\n"
                          + "  TOTAL/frame  %.2fms   (display budget 8.33ms)   image=%@",
                          w, h, scale, reps, subtree, bridge.tree?.layerCount() ?? -1,
                          best(renderMs), med(renderMs), best(blurMs), med(blurMs),
                          best(renderMs) + best(blurMs), img == nil ? "FAILED" : "ok")
        case "planes":
            guard let t = bridge.tree else { return "no tree" }
            let pl = t.planes
            return String(format: "planes views=%d stand-ins=%d moved=%d  arrange n=%d %.3fms each  follow n=%d %.3fms each",
                          pl.planeCount, pl.copyCount, pl.movedCount,
                          pl.arrangeN, pl.arrangeN > 0 ? pl.arrangeMs / Double(pl.arrangeN) : 0,
                          pl.followN, pl.followN > 0 ? pl.followMs / Double(pl.followN) : 0)
                + String(format: "\n  fields: configures=%d redraw asks=%d pictures drawn=%d in %.1fms", EditableOverlay.configures,
                         EditableOverlay.redrawAsks, EditableOverlay.pictureDraws, EditableOverlay.pictureMs)
                + (a.count > 1 && a[1] == "dump" ? "\n" + pl.describe() : "")
        case "froststats":
            let bl = String(format: "  blur batches=%d jobs=%d  setup(CPU)=%.0fms gpu(wait)=%.0fms readback=%.0fms  per job: setup %.2f gpu %.2f read %.2f ms\n",
                            LayerTree.blurBatches, LayerTree.blurJobsN, LayerTree.blurSetupMs, LayerTree.blurGpuMs, LayerTree.blurReadMs,
                            LayerTree.blurJobsN > 0 ? LayerTree.blurSetupMs / Double(LayerTree.blurJobsN) : 0,
                            LayerTree.blurJobsN > 0 ? LayerTree.blurGpuMs / Double(LayerTree.blurJobsN) : 0,
                            LayerTree.blurJobsN > 0 ? LayerTree.blurReadMs / Double(LayerTree.blurJobsN) : 0)
            guard let t = bridge.tree else { return "no tree" }
            var total = 0
            t.forEachNode { if $0.backdrop != nil { total += 1 } }
            return String(format: "frosts declared=%d  last commit: resampled=%d in %.2fms"
                          + "   session: %d resamples, %.0fms total, %.2fms each",
                          total, t.frostLastN, t.frostLastMs,
                          t.frostTotalN, t.frostTotalMs,
                          t.frostTotalN > 0 ? t.frostTotalMs / Double(t.frostTotalN) : 0)
                 + String(format: "\n  of which: paint=%.0fms  makeImage=%.0fms  blur=%.0fms   nodesPainted=%d\n",
                          t.frostPaintMs, t.frostImageMs, t.frostBlurMs, t.frostPainted)
                 + bl
                 + "  costliest nodes: " + t.frostNodeMs.sorted { $0.value > $1.value }.prefix(6).map {
                       let nd = t.node($0.key)
                       return String(format: "#%d=%.0fms[%dx%d%@]", $0.key, $0.value,
                                     Int(nd?.box.width ?? 0), Int(nd?.box.height ?? 0),
                                     nd?.image != nil ? ",img" : (nd?.draw != nil ? ",draw" : ""))
                   }.joined(separator: " ")
        case "frostdump":
            // Arming is what makes the capture happen; otherwise every commit
            // would retain a full canvas copy for a verb nobody ran.
            guard let img = bridge.tree?.frostLastCanvas else {
                LayerTree.frostDumpWanted = true
                return "armed — run a frame (scroll), then ask again"
            }
            let path = a.count > 1 ? a[1] : ControlChannel.scratchDir + "/frost-canvas.png"
            let url = URL(fileURLWithPath: path) as CFURL
            guard let dest = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil)
            else { return "could not write" }
            CGImageDestinationAddImage(dest, img, nil)
            return CGImageDestinationFinalize(dest) ? "wrote \(path) (\(img.width)x\(img.height))" : "write failed"
        case "frostafter":
            // frostafter <id> — snapshot the composite RIGHT AFTER this node's
            // own paint, so frostdump then shows the canvas at that moment.
            // `frostafter off` returns to end-of-pass dumping.
            if a.count > 1, a[1] == "off" {
                LayerTree.frostDumpAfterNode = nil
                return "off"
            }
            LayerTree.frostDumpAfterNode = Int(num(1))
            bridge.tree?.frostLastCanvas = nil
            return "armed after #\(Int(num(1))) — run a frame, then frostdump"
        case "frostreset":
            bridge.tree?.frostTotalN = 0; bridge.tree?.frostTotalMs = 0
            bridge.tree?.frostPaintMs = 0; bridge.tree?.frostImageMs = 0; bridge.tree?.frostBlurMs = 0
            bridge.tree?.frostNodeMs.removeAll(); bridge.tree?.frostPainted = 0
            return "ok"
        case "occl":
            return bridge.tree?.explainOccluders(Int(num(1))) ?? "no tree"
        case "dragsweep":
            // dragsweep X Y DX N HZ — a real drag driven by a timer: move to
            // (X,Y), press, then N moves of DX/N each at HZ, then release.
            // ⚠ The plain `seq "down" "move" …` path serializes on the control
            // channel's file round trip (~30ms per command), so gaps measured
            // that way report the INJECTION rate, not the renderer's. This
            // returns to the run loop between moves, as `sweep` does, so the
            // display link commits in between and the gaps mean something.
            // ⚠ It also MOVES BEFORE PRESSING, which a real mouse always does —
            // `beginSize` captures `app.pointerX` at mousedown, so a press with
            // no prior move captures a stale anchor and the window explodes.
            do {
                let x0 = num(1), y = num(2), total = num(3)
                let n = max(1, Int(num(4))), hz = max(1.0, num(5))
                bridge.call("__declarePointer", ["pointermove", x0, y, 0, 0])
                bridge.call("__declarePointer", ["pointerdown", x0, y, 1, 0])
                bridge.needsFrame()
                var i = 0
                let t = Timer.scheduledTimer(withTimeInterval: 1.0 / hz, repeats: true) { [weak bridge] timer in
                    guard let bridge else { timer.invalidate(); return }
                    i += 1
                    let x = x0 + total * (Double(i) / Double(n))
                    bridge.call("__declarePointer", ["pointermove", x, y, 1, 0])
                    if i >= n {
                        bridge.call("__declarePointer", ["pointerup", x, y, 0, 0])
                        timer.invalidate()
                    }
                    bridge.needsFrame()
                }
                RunLoop.main.add(t, forMode: .common)
                return "dragging \(n) steps at \(Int(hz))Hz"
            }
        case "boxes":
            // Every node whose box height matches — the way to LOCATE a view in
            // the tree when a screenshot only tells you roughly where it is.
            guard let t = bridge.tree else { return "no tree" }
            let want = num(1), tol = a.count > 2 ? num(2) : 1
            var out: [String] = []
            t.forEachNode { n in
                if abs(n.box.height - want) <= tol, n.box.width > 40 {
                    out.append("  id=\(n.id) box=\(NSStringFromRect(n.box)) abs=(\(Int(t.absOrigin(n).x)),\(Int(t.absOrigin(n).y))) hidden=\(t.hiddenAnywhere(n))")
                }
            }
            return out.isEmpty ? "no node with height \(Int(want))" : out.joined(separator: "\n")
        case "wheelat":
            // wheelat X Y — what the host's wheel walk finds under a model
            // point (LayerTree.wheelTarget), and the scroller each axis would
            // land on: the scroll process's own `who`.
            guard let t = bridge.tree else { return "no tree" }
            let p = CGPoint(x: num(1), y: num(2))
            guard let hit = t.wheelTarget(atModel: p) else { return "nothing under (\(Int(p.x)),\(Int(p.y))) — no scroller, no claimant" }
            switch hit {
            case .claim(let n): return "claimant id=\(n.id)"
            case .scroller(let n):
                let y = t.axisScrollerPublic(from: n, vertical: true), x = t.axisScrollerPublic(from: n, vertical: false)
                return "scroller id=\(n.id) box=\(NSStringFromRect(n.box)) extY=\(Int(n.scrollExtent)) offY=\(Int(n.scrollOffset))"
                     + " takesY=\(y.map { String($0.id) } ?? "none") takesX=\(x.map { String($0.id) } ?? "none")"
                     + " scrolling=\(n.scrollingLive) gesture=\(n.gestureLive) glide=\(n.glideY != nil || n.glideX != nil)"
            }
        case "command":
            // command <selector> — send a responder command to the window's
            // FIRST RESPONDER (`insertTab:`, `insertBacktab:`, `insertNewline:`):
            // the path a real keystroke takes inside a native field, which the
            // `key` verb bypasses. Answers with the responder before and after.
            guard let w = view?.window, a.count > 1 else { return "usage: command <selector>" }
            let before = w.firstResponder.map { String(describing: type(of: $0)) } ?? "nil"
            w.firstResponder?.doCommand(by: NSSelectorFromString(a[1]))
            let after = w.firstResponder.map { String(describing: type(of: $0)) } ?? "nil"
            return "sent \(a[1]) responder \(before) -> \(after)"
        case "inserttext":
            // inserttext <text> — text typed or pasted into the FIRST RESPONDER (a native field's
            // editor), as insertText: takes it; `\n` in the text is a line break.
            guard let w = view?.window, a.count > 1 else { return "usage: inserttext <text>" }
            let text = a.dropFirst().joined(separator: " ").replacingOccurrences(of: "\\n", with: "\n")
            guard let r = w.firstResponder as? NSTextView else { return "first responder is not a text view" }
            r.insertText(text, replacementRange: r.selectedRange())
            return "inserted \(text.count) characters"
        case "editfocus":
            // editfocus <nodeId> — make a native field first responder through
            // the host's own EDITFOCUS path (the runtime hears __declareEditFocus),
            // so a following `command insertTab:` exercises the field's delegate.
            guard let t = bridge.tree, let n = t.node(Int(num(1))), let e = n.editable else { return "no editable node \(Int(num(1)))" }
            e.setFocus(true)
            return "focused \(n.id) responder \(view?.window?.firstResponder.map { String(describing: type(of: $0)) } ?? "nil")"
        case "resize":
            // resize W H — set the window's CONTENT size now (one jump).
            guard let w = view?.window else { return "no window" }
            liveResize?.invalidate(); liveResize = nil
            w.setContentSize(NSSize(width: num(1), height: num(2)))
            return "content \(Int(w.contentView?.frame.width ?? 0))x\(Int(w.contentView?.frame.height ?? 0))"
        case "liveresize":
            // liveresize W1 H1 N HZ [wait] — step the content size from where it
            // is to W1×H1 in N steps at HZ, returning to the run loop between
            // steps — a person dragging the corner, as far as a frame change is
            // one. The steps run on a main-thread timer, so they fall behind when
            // main is busy: with `wait` the answer comes when the last step has
            // landed, so a rig waits for the resize rather than for the clock.
            guard let w = view?.window, let cv = w.contentView else { return "no window" }
            let w0 = cv.frame.width, h0 = cv.frame.height, w1 = num(1), h1 = num(2)
            let n = max(2, Int(num(3))), hz = max(1.0, num(4))
            let waits = a.dropFirst(5).contains("wait")
            liveResize?.invalidate()
            var i = 1
            let t = Timer.scheduledTimer(withTimeInterval: 1.0 / hz, repeats: true) { [weak self, weak w] timer in
                guard let w else { timer.invalidate(); return }
                let f = CGFloat(i) / CGFloat(n)
                w.setContentSize(NSSize(width: w0 + (w1 - w0) * f, height: h0 + (h1 - h0) * f))
                i += 1
                if i > n {
                    timer.invalidate()
                    if self?.liveResize === timer { self?.liveResize = nil }
                    if waits { self?.reply(["done \(Int(w.contentView?.frame.width ?? 0))x\(Int(w.contentView?.frame.height ?? 0))"]) }
                }
            }
            liveResize = t
            RunLoop.main.add(t, forMode: .common)
            if waits { return nil }
            return "resizing \(Int(w0))x\(Int(h0)) → \(Int(w1))x\(Int(h1)) in \(n) steps at \(Int(hz))Hz"
        case "frame":
            // frame — the window's frame in SCREEN coordinates (AppKit, origin
            // bottom-left) plus the screen height, so a rig can aim a real
            // CGEvent drag at a corner (CG coordinates are top-left).
            guard let w = view?.window else { return "no window" }
            let f = w.frame, sh = w.screen?.frame.height ?? NSScreen.main?.frame.height ?? 0
            return "x=\(Int(f.origin.x)) y=\(Int(f.origin.y)) w=\(Int(f.width)) h=\(Int(f.height)) screenH=\(Int(sh)) live=\(w.inLiveResize)"
        case "wheelsweep":
            // wheelsweep N HZ DY [X Y] — N wheel ticks of DY at HZ through the
            // host's scroll process (LayerTree.wheel), returning to the run
            // loop between ticks so frames commit as under a real wheel.
            guard let t = bridge.tree else { return "no tree" }
            let n = max(1, Int(num(1))), hz = max(1.0, num(2)), dy = num(3)
            let px = a.count > 4 ? num(4) : 640, py = a.count > 5 ? num(5) : 400
            var i = 0
            let timer = Timer.scheduledTimer(withTimeInterval: 1.0 / hz, repeats: true) { [weak t] timer in
                guard let t else { timer.invalidate(); return }
                t.wheel(atModel: CGPoint(x: px, y: py), dx: 0, dy: CGFloat(dy), pinch: false, phase: [], momentum: [])
                i += 1
                if i >= n { timer.invalidate() }
            }
            RunLoop.main.add(timer, forMode: .common)
            return "sweeping \(n) ticks of \(Int(dy)) at \(Int(hz))Hz"
        case "ax":
            // ax — the window's accessibility tree, as a client of the platform's API reads it; asking starts it.
            // ax <action> <name…> — an action of the element of that name (press, increment, decrement, escape,
            // showMenu, focus), as VoiceOver asks it.
            guard let v = view else { return "no view" }
            _ = v.accessibilityChildren()
            if a.count < 2 { let t = v.ax.told(); return t.isEmpty ? "(nothing yet)" : t }
            if a[1] == "list" { return v.ax.listed() }                 // as data
            let name = a.dropFirst(2).joined(separator: " ")
            guard let n = v.ax.named(name) else { return "no element named \(name)" }
            return v.ax.ask(n, a[1]) ? "asked" : "refused"
        case "flowpicture":
            // flowpicture X Y PATH — the bitmap of the document under a point, as laid out and drawn (a
            // locked screen has no window to photograph).
            guard let (flow, _) = bridge.tree?.richFlow(atModel: CGPoint(x: num(1), y: num(2)), any: true), a.count > 3 else { return "no flow" }
            guard let c = flow.contentLayer.contents, CFGetTypeID(c as CFTypeRef) == CGImage.typeID,
                  let png = NSBitmapImageRep(cgImage: c as! CGImage).representation(using: .png, properties: [:]) else { return "no picture" }
            do { try png.write(to: URL(fileURLWithPath: a[3...].joined(separator: " "))) } catch { return "\(error)" }
            return "ok"
        case "opened":
            // the last address a program's link handed to the system (External.swift): under automation
            // it is noted here and nothing opens
            return External.last.isEmpty ? "none" : External.last
        case "person":
            // person active 0|1 · person prefers [motion] [contrast] [transparency] · person languages fr en …
            // — what the program is told of the person (Person.swift), as if it had just changed.
            guard a.count > 1 else { return "active \(Person.active(view?.window)) prefers \(Person.prefers) languages \(Person.languages.joined(separator: " "))" }
            switch a[1] {
            case "active": Person.activeSaid = a.count > 2 ? num(2) != 0 : nil
            case "prefers": Person.prefersSaid = a.dropFirst(2).joined(separator: " ")
            case "languages": Person.languagesSaid = a.count > 2 ? Array(a.dropFirst(2)) : nil
            default: return "usage: person active|prefers|languages …"
            }
            target()?.pushPerson()
            return "ok"
        case "flowselect":
            // flowselect X0 Y0 X1 Y1 — select a document's text from one point to another, as a drag
            // does, and answer what a copy of it would hold.
            guard let t = bridge.tree, let (flow, from) = t.richFlow(atModel: CGPoint(x: num(1), y: num(2))) else { return "no flow" }
            t.allFlows().forEach { $0.selectionClear() }
            flow.selectionBegin(at: from)
            if let to = t.point(CGPoint(x: num(3), y: num(4)), in: flow) { flow.selectionExtend(to: to) }
            return flow.selectedText ?? ""
        case "flowlink":
            // flowlink X Y — the link of a document under a point, and what the pointer shows there.
            guard let (flow, at) = bridge.tree?.richFlow(atModel: CGPoint(x: num(1), y: num(2))) else { return "no flow" }
            return "\(flow.under(at)) \(flow.link(at: at) ?? "-")"
        case "swipe":
            // swipe X Y DX DY N HZ [M] — a trackpad's gesture through the host's scroll process:
            // N moves of (DX, DY) with the fingers down, the lift (which moves nothing, as AppKit
            // sends it), then M momentum moves dying away (0, the default: a slow release).
            guard let t = bridge.tree else { return "no tree" }
            let at = CGPoint(x: num(1), y: num(2)), n = max(1, Int(num(5))), hz = max(1.0, num(6)), m = a.count > 7 ? Int(num(7)) : 0
            var mx = CGFloat(num(3)), my = CGFloat(num(4)), i = 0
            let swipe = Timer.scheduledTimer(withTimeInterval: 1.0 / hz, repeats: true) { [weak t] timer in
                guard let t else { timer.invalidate(); return }
                if i < n { t.wheel(atModel: at, dx: mx, dy: my, pinch: false, phase: i == 0 ? .began : .changed, momentum: []) }
                else if i == n { t.wheel(atModel: at, dx: 0, dy: 0, pinch: false, phase: .ended, momentum: []); if m == 0 { timer.invalidate() } }
                else if i <= n + m { mx *= 0.9; my *= 0.9; t.wheel(atModel: at, dx: mx, dy: my, pinch: false, phase: [], momentum: i == n + 1 ? .began : .changed) }
                else { t.wheel(atModel: at, dx: 0, dy: 0, pinch: false, phase: [], momentum: .ended); timer.invalidate() }
                i += 1
            }
            RunLoop.main.add(swipe, forMode: .common)
            return "swiping \(n) moves, momentum \(m)"
        case "responder":
            guard let w = view?.window else { return "no window" }
            return w.firstResponder.map { String(describing: type(of: $0)) } ?? "nil"
        case "bar":
            // Is there a grabbable scrollbar thumb here, and whose?
            guard let t = bridge.tree else { return "no tree" }
            guard let hit = t.scrollbarHit(atModel: NSPoint(x: num(1), y: num(2))) else {
                return "no scrollbar thumb at (\(Int(num(1))),\(Int(num(2))))"
            }
            let b = hit.vertical ? hit.node.vbar : hit.node.hbar
            return "thumb node=\(hit.node.id) axis=\(hit.vertical ? "v" : "h")"
                 + " grab=\(Int(hit.grab)) rect=\(NSStringFromRect(b?.thumbRect ?? .zero))"
                 + " travel=\(Int(b?.travel ?? 0)) maxOffset=\(Int(b?.maxOffset ?? 0))"
        case "bardrag":
            // Grab a thumb and drag it — the SAME three calls the mouse path
            // makes, so this exercises the real gesture without a synthetic event.
            guard let v = view else { return "no view" }
            let from = NSPoint(x: num(1), y: num(2)), to = NSPoint(x: num(3), y: num(4))
            guard v.barGrab(atModel: from) else { return "no scrollbar thumb at \(NSStringFromPoint(from))" }
            // a few steps, as a real drag arrives
            for i in 1...8 {
                let f = CGFloat(i) / 8
                v.barMove(toModel: NSPoint(x: from.x + (to.x - from.x) * f,
                                           y: from.y + (to.y - from.y) * f))
            }
            v.barRelease(atModel: to)
            return "dragged"
        case "bargrab", "barmove", "barrelease":
            // The thumb gesture's three calls one at a time — so a rig can hold
            // a grabbed thumb STILL (the scroll is not over while it is held).
            guard let v = view else { return "no view" }
            let p = NSPoint(x: num(1), y: num(2))
            switch a[0] {
            case "bargrab": return v.barGrab(atModel: p) ? "grabbed" : "no scrollbar thumb at \(NSStringFromPoint(p))"
            case "barmove": v.barMove(toModel: p); return "moved"
            default: v.barRelease(atModel: p); return "released"
            }
        case "lines":
            guard let n = bridge.tree?.node(Int(num(1))), let flow = n.rich else { return "no flow \(Int(num(1)))" }
            return flow.dumpLines()
        case "metrics":
            // The measurer's answer for a CSS font string, against which Chrome's
            // canvas fontBoundingBox* can be held. The runtime derives a code
            // block's line box from (ascent+descent)/fontSize, so a disagreement
            // here stretches every line of every code block.
            // `metrics <css font> | <text>` — the text is optional and measures
            // ADVANCE, which is what decides where a line wraps.
            let joined = a.dropFirst().joined(separator: " ")
            let halves = joined.components(separatedBy: "|")
            let css = halves[0].trimmingCharacters(in: .whitespaces)
            let sample = halves.count > 1 ? halves[1].trimmingCharacters(in: .whitespaces) : "Mg"
            guard !css.isEmpty else { return "usage: metrics <css font> [| <text>]" }
            let f = TextEngine.nsFont(TextEngine.parse(css))
            let m = TextEngine.measure(text: sample, font: css, letterSpacing: 0, scale: 2)
            return "\(css) -> face=\(f.fontName) raw asc=\(f.ascender) desc=\(-f.descender)"
                 + " leading=\(f.leading) | reported asc=\(m[1]) desc=\(m[2]) sum=\(m[1] + m[2])"
                 + " width(\(sample.count) chars)=\(m[0])"
                 + { let ink = TextEngine.inkBounds(text: sample, font: css, letterSpacing: 0)
                     return String(format: " | ink x=%.2f..%.2f (overhang left=%.2f right=%.2f)",
                                   ink.minX, ink.maxX, max(0, -ink.minX), max(0, ink.maxX - m[0])) }()
        case "owns":
            // Evaluate the REAL press path's gate at a model point, and name what
            // claims it. Injected input never reaches overlayOwns(), so a bug that
            // only David can reproduce ("clicking the window body doesn't raise
            // it") is invisible to every other verb here — this asks it directly.
            guard let v = view else { return "no view" }
            return v.describeOverlayOwnership(atModel: NSPoint(x: num(1), y: num(2)))
        case "flows":
            bridge.tree?.dumpFlows()
            return "ok (see the log)"
        default:
            return "unknown: \(verb)"
        }
    }

    /// One CIContext, built once — constructing one per call would dominate any
    /// measurement made with it (35ms on the first, sub-ms after).
    static let ciContext = CIContext(options: [.workingColorSpace: NSNull()])

    private var buttons = 0

    private func send(_ type: String, _ x: Double, _ y: Double) {
        bridge.call("__declarePointer", [type, x, y, buttons, 0])
        bridge.needsFrame()
    }
}
