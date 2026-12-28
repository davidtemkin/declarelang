// App — the Mac shell: a real NSWindow, a real menu bar, and the view that
// hosts the layer tree and turns NSEvents into the runtime's input.
//
// The window is ordinary and resizable; `app.hostWidth/hostHeight` follow it
// through the same reactive path the web client uses, so responsiveness is the
// program's own business. Events are forwarded as the pointer/key shapes
// mac-env.js dispatches into the unchanged input router.

import AppKit
import UniformTypeIdentifiers

final class DeclareView: NSView {
    var bridge: Bridge!
    private var tracking: NSTrackingArea?
    private var rootLayer: CALayer?
    private var cursorName = ""
    /// The program as assistive technology is given it (Accessibility.swift).
    private(set) lazy var ax = AXTree(view: self)
    private var buttons = 0

    override var isFlipped: Bool { false }             // AppKit's own flip fights the layer flags
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer = CALayer()
        // AFTER the layer is installed — this flag configures the backing
        // layer, so setting it first and then replacing the layer loses it.
        // Core Image filters on layers — specifically `backgroundFilters`, the
        // frost (LayerTree, case 36) — do nothing at all without it. Silently:
        // no warning, no effect, just an unblurred wash.
        layerUsesCoreImageFilters = true
        layer?.isGeometryFlipped = true                 // manual sublayers: top-left
        layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        registerForDraggedTypes([.fileURL])             // files dragged in from the Finder (Files.swift)
    }
    required init?(coder: NSCoder) { fatalError() }

    // ── files dragged in ────────────────────────────────────────────────────
    //
    // The runtime decides which view takes them (files.ts deliverFiles, the
    // same hit test a press uses); the drag is answered as a copy, and a drop
    // where no view takes files does nothing.

    private func dragPoint(_ info: NSDraggingInfo) -> NSPoint {
        let v = convert(info.draggingLocation, from: nil)
        return NSPoint(x: v.x, y: bounds.height - v.y)
    }
    private func dragOver(_ info: NSDraggingInfo) -> NSDragOperation {
        let p = dragPoint(info)
        bridge.call("__declareFilesDrag", ["over", Double(p.x), Double(p.y), FileRecords.dragged(info).count, "[]"])
        bridge.needsFrame()
        return .copy
    }
    override func draggingEntered(_ info: NSDraggingInfo) -> NSDragOperation { dragOver(info) }
    override func draggingUpdated(_ info: NSDraggingInfo) -> NSDragOperation { dragOver(info) }
    override func draggingExited(_ info: NSDraggingInfo?) {
        bridge.call("__declareFilesDrag", ["out", 0.0, 0.0, 0, "[]"])
        bridge.needsFrame()
    }
    override func performDragOperation(_ info: NSDraggingInfo) -> Bool {
        let p = dragPoint(info)
        let urls = FileRecords.dragged(info)
        // a folder's files are found off the main thread, then delivered at once
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let records = FileRecords.of(urls)
            self?.bridge.files.choose(records)
            self?.bridge.call("__declareFilesDrag", ["drop", Double(p.x), Double(p.y), records.count, FileRecords.json(records)])
            self?.bridge.needsFrame()
        }
        return true
    }

    /// DECLARE_DEBUG_RICH, read once: placing the overlays runs on every commit, scroll frame
    /// and resize step, and reading the environment builds it afresh each time.
    private static let debugRich = Env.vars["DECLARE_DEBUG_RICH"] != nil

    /// Between planes, a native view answers only where nothing of Declare's paints over it.
    override func hitTest(_ point: NSPoint) -> NSView? {
        let hit = super.hitTest(point)
        guard let hit, hit !== self, let tree = bridge?.tree else { return hit }
        let p = convert(point, from: superview)
        for (node, _) in tree.overlays() {
            guard let v = node.nativeView, hit === v || hit.isDescendant(of: v) else { continue }
            return tree.paintedOver(node, at: p) ? self : hit
        }
        return hit
    }

    func setRoot(_ l: CALayer) {
        rootLayer?.removeFromSuperlayer()
        rootLayer = l
        layer?.addSublayer(l)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let t = tracking { removeTrackingArea(t) }
        let t = NSTrackingArea(rect: bounds,
                               options: [.activeInKeyWindow, .mouseMoved, .mouseEnteredAndExited, .inVisibleRect, .cursorUpdate],
                               owner: self, userInfo: nil)
        addTrackingArea(t)
        tracking = t
    }

    // ── pointer ─────────────────────────────────────────────────────────────

    private func mods(_ e: NSEvent) -> Int {
        var m = 0
        if e.modifierFlags.contains(.shift) { m |= 1 }
        if e.modifierFlags.contains(.command) { m |= 2 }
        if e.modifierFlags.contains(.control) { m |= 4 }
        if e.modifierFlags.contains(.option) { m |= 8 }
        return m
    }
    /// Model coordinates: top-left origin, which is what the runtime's hit
    /// walk expects (the view itself is unflipped).
    private func pt(_ e: NSEvent) -> NSPoint {
        let v = convert(e.locationInWindow, from: nil)
        return NSPoint(x: v.x, y: bounds.height - v.y)
    }

    /// An overlay (a selectable flow, a text field) owns its own interior —
    /// exactly the island rule. Those events must not become app input too.
    private func overlayOwns(_ pModel: NSPoint) -> Bool {
        let p = NSPoint(x: pModel.x, y: bounds.height - pModel.y)   // model → view space
        for sub in subviews where !sub.isHidden {
            guard sub.frame.contains(p) else { continue }
            if let sc = sub as? NSScrollView, let tv = sc.documentView as? NSTextView {
                if tv.isSelectable || tv.isEditable { return true }
                continue
            }
            return true
        }
        return false
    }

    /// The same walk `overlayOwns` does, narrated — the control channel's `owns`
    /// verb. Injected pointer input enters at `__declarePointer` and so never
    /// touches this gate; when a press misbehaves only under a real mouse, this
    /// is the thing to ask.
    func describeOverlayOwnership(atModel pModel: NSPoint) -> String {
        let p = NSPoint(x: pModel.x, y: bounds.height - pModel.y)
        var lines = ["point model=(\(Int(pModel.x)),\(Int(pModel.y))) view=(\(Int(p.x)),\(Int(p.y)))"]
        var owner = "NOBODY — the press reaches the app"
        for sub in subviews {
            let has = sub.frame.contains(p)
            var verdict = "no"
            if has && sub.isHidden { verdict = "CONTAINS but hidden — skipped" }
            else if has {
                if let sc = sub as? NSScrollView, let tv = sc.documentView as? NSTextView,
                   !(tv.isSelectable || tv.isEditable) {
                    verdict = "CONTAINS but inert text view — skipped"
                } else {
                    verdict = "OWNS — the press is swallowed here"
                    if owner.hasPrefix("NOBODY") { owner = "\(type(of: sub)) \(NSStringFromRect(sub.frame))" }
                }
            }
            lines.append("  \(type(of: sub)) hidden=\(sub.isHidden) frame=\(NSStringFromRect(sub.frame)) -> \(verdict)")
        }
        lines.append("verdict: \(owner)")
        return lines.joined(separator: "\n")
    }

    /// `button` is the DOM's numbering: 0 the primary (left) button, 1 the
    /// middle, 2 the secondary (right) — what the runtime reads to keep a
    /// secondary press from activating or dragging anything.
    private func send(_ type: String, _ e: NSEvent, button: Int = 0) {
        let p = pt(e)
        if Debug.input, type != "pointermove" {
            NSLog("[input] %@ model=(%.0f,%.0f) viewH=%.0f", type, p.x, p.y, bounds.height)
        }
        // NB: no pump() here. Input updates the model; the DISPLAY LINK decides
        // when a frame is committed. Pumping per event committed at whatever
        // rate the mouse reported (measured p50 5.7ms against a 8.3ms display),
        // so frames landed at arbitrary phases of the refresh — which reads as
        // hesitancy during a slow drag even though every frame was cheap.
        bridge.call("__declarePointer", [type, Double(p.x), Double(p.y), buttons, mods(e), button])
        bridge.needsFrame()
    }

    /// The flow a drag is currently painting a selection in.
    private var selecting: RichOverlay?

    /// The scrollbar being dragged: its node, axis, and where within the thumb it
    /// was grabbed (so the thumb does not jump under the pointer).
    private var barDrag: (node: Node, vertical: Bool, grab: CGFloat)?

    /// Grab whatever scrollbar is at a model point. The three bar* methods are
    /// the whole gesture, so the control channel can drive it exactly as the
    /// mouse does — no synthetic events anywhere.
    @discardableResult
    func barGrab(atModel p: NSPoint) -> Bool {
        guard let hit = bridge?.tree?.scrollbarHit(atModel: p) else { return false }
        barDrag = hit
        bridge?.tree?.setHotBar(hit)
        bridge?.tree?.holdScrollbar(hit.node, held: true)
        return true
    }

    func barMove(toModel p: NSPoint) {
        guard let d = barDrag, let tree = bridge?.tree, let host = layer else { return }
        // Where the THUMB's leading edge should now sit, in the surface's own
        // space — the pointer minus wherever inside the thumb it was grabbed.
        let py = bounds.height - p.y
        let inNode = d.node.layer.convert(CGPoint(x: p.x, y: py), from: host)
        let local = CGPoint(x: inNode.x, y: d.node.box.height - inNode.y)
        tree.dragScrollbar(d.node, vertical: d.vertical,
                           to: (d.vertical ? local.y : local.x) - d.grab)
    }

    func barRelease(atModel p: NSPoint) {
        guard let d = barDrag else { return }
        barDrag = nil
        bridge?.tree?.holdScrollbar(d.node, held: false)
        // hand the bar back to hover state (it may still be under the pointer)
        bridge?.tree?.setHotBar(bridge?.tree?.scrollbarHit(atModel: p))
    }

    var barDragging: Bool { barDrag != nil }

    override func mouseDown(with e: NSEvent) {
        window?.makeFirstResponder(self)
        // A scrollbar is drawn ABOVE the content it scrolls, so it gets the press
        // first — and it is not in the model tree, so nothing else would claim it.
        if barGrab(atModel: pt(e)) { return }       // swallowed: not app input
        // a field drawn as a picture: its native view comes back and takes the press
        if e.clickCount == 1,
           let ed = bridge?.tree?.idleEditable(at: convert(e.locationInWindow, from: nil)) {
            ed.press(e); return
        }
        if overlayOwns(pt(e)) {
            if Debug.sel {
                NSLog("[sel] down SWALLOWED by an overlay at (%.0f,%.0f)", pt(e).x, pt(e).y)
            }
            super.mouseDown(with: e); return
        }
        // Selection rides ALONGSIDE app input, as on the web: pressing inside a
        // Markdown body both raises its window and starts a selection.
        let m = pt(e)
        let tree = bridge?.tree
        tree?.allFlows().forEach { $0.selectionClear() }
        selecting = nil
        if Debug.sel {
            let all = tree?.allFlows() ?? []
            NSLog("[sel] down model=(%.0f,%.0f) flows=%d selectable=%d hit=%@", m.x, m.y,
                  all.count, all.filter { $0.acceptsHits }.count,
                  tree?.richFlow(atModel: m) == nil ? "none" : "yes")
        }
        if let (flow, local) = tree?.richFlow(atModel: m) {
            linkPressed = e.clickCount == 1 ? flow.link(at: local).map { (flow, $0) } : nil
            flow.selectionBegin(at: local)
            selecting = flow
        }
        buttons = 1; send("pointerdown", e)
        // Control-click is the Mac's secondary click: the context menu as well,
        // as browsers on the Mac deliver it
        if e.modifierFlags.contains(.control) { send("contextmenu", e, button: 0) }
    }
    override func mouseUp(with e: NSEvent) {
        if barDrag != nil { barRelease(atModel: pt(e)); return }
        // a link is followed at the release, on the link still, when the press did not become a selection
        if let (flow, href) = linkPressed, flow.selectedText == nil, let (hit, at) = bridge?.tree?.richFlow(atModel: pt(e)), hit === flow, flow.link(at: at) == href {
            bridge.call("__declareRichLink", [flow.flowId, href])
        }
        linkPressed = nil
        selecting = nil; buttons = 0; send("pointerup", e)
    }
    private var linkPressed: (RichOverlay, String)?
    override func mouseDragged(with e: NSEvent) {
        if barDrag != nil { barMove(toModel: pt(e)); return }
        extendSelection(e)
        send("pointermove", e)
    }
    override func mouseMoved(with e: NSEvent) {
        // A press is live, so this is a drag however the event was labelled —
        // extend the selection here too rather than trusting the event kind.
        if selecting != nil { extendSelection(e) }
        if barDrag == nil { bridge?.tree?.setHotBar(bridge?.tree?.scrollbarHit(atModel: pt(e))) }
        pictureCursor(e)
        flowCursor(e)
        send("pointermove", e)
    }

    /// Over a field drawn as a picture (EditableOverlay's idle picture) the pointer is an
    /// I-beam, as AppKit shows it over the native field.
    private var overPicture = false
    private func pictureCursor(_ e: NSEvent) {
        guard window?.isKeyWindow == true else { return }
        let over = bridge?.tree?.idleEditable(at: convert(e.locationInWindow, from: nil)) != nil
        guard over != overPicture else { return }
        overPicture = over
        (over ? NSCursor.iBeam : cursorFor(cursorName)).set()
    }

    /// Over a document's text: a hand on a link, an I-beam on text that can be selected, unless the
    /// program shows a cursor of its own there.
    private var flowShows = RichOverlay.Under.nothing
    private func flowCursor(_ e: NSEvent) {
        guard window?.isKeyWindow == true, !overPicture else { return }
        let hit = cursorName.isEmpty || cursorName == "auto" || cursorName == "default" ? bridge?.tree?.richFlow(atModel: pt(e)) : nil
        let now = overlayOwns(pt(e)) ? .nothing : hit.map { $0.0.under($0.1) } ?? .nothing
        guard now != flowShows else { return }
        flowShows = now
        (now == .link ? NSCursor.pointingHand : now == .text ? NSCursor.iBeam : cursorFor(cursorName)).set()
    }

    private func extendSelection(_ e: NSEvent) {
        guard let f = selecting else { return }
        if let local = bridge?.tree?.point(pt(e), in: f) { f.selectionExtend(to: local) }
    }
    override func mouseExited(with e: NSEvent) { send("pointerout", e) }
    // The secondary and middle buttons: a press, its moves and its release, each
    // marked with its button — a right-click used to arrive as a LEFT press that
    // never ended, so the next hover moved as a drag — and the context menu.
    override func rightMouseDown(with e: NSEvent) {
        window?.makeFirstResponder(self)
        buttons |= 2; send("pointerdown", e, button: 2)
        send("contextmenu", e, button: 2)
    }
    override func rightMouseUp(with e: NSEvent) { buttons &= ~2; send("pointerup", e, button: 2) }
    override func rightMouseDragged(with e: NSEvent) { send("pointermove", e, button: 2) }
    override func otherMouseDown(with e: NSEvent) {
        window?.makeFirstResponder(self)
        buttons |= 4; send("pointerdown", e, button: 1)
    }
    override func otherMouseUp(with e: NSEvent) { buttons &= ~4; send("pointerup", e, button: 1) }
    override func otherMouseDragged(with e: NSEvent) { send("pointermove", e, button: 1) }

    override func scrollWheel(with e: NSEvent) {
        let p = pt(e)
        // AppKit's deltaY is inverted relative to the web's wheel convention.
        let k: CGFloat = e.hasPreciseScrollingDeltas ? 1 : 10
        let dy = -e.scrollingDeltaY * k
        // A trackpad reports BOTH axes; sending only dy meant the Files column
        // strip could never be dragged sideways even while its scroller showed.
        let dx = -e.scrollingDeltaX * k
        // The HOST's scroll process (LayerTree.wheel, scrolling.md): its walk
        // hands a declared `onWheel` view its stream first — the web's
        // delegation — and scrolls whatever no claim took, here, with the
        // trackpad's own phases (momentum applied as delivered). A ctrl+wheel
        // is a PINCH, exactly as Chrome spells trackpad pinch, so `e.pinch`
        // zoom math ports.
        let pinch = e.modifierFlags.contains(.control)
        bridge.tree?.wheel(atModel: p, dx: dx, dy: dy, pinch: pinch, phase: e.phase, momentum: e.momentumPhase)
    }

    /// The trackpad PINCH, as the web presents it (gestures.md): a wheel with
    /// `pinch` true and the magnification mapped onto deltaY — Chrome's own
    /// ctrl+wheel spelling, zoom-in = negative delta, ×100 so per-event
    /// deltas land in the same few-unit range Chrome reports. An app's
    /// `onWheel(e) { if (e.pinch) … }` now behaves identically on the
    /// native host and in a browser with a trackpad.
    override func magnify(with e: NSEvent) {
        let p = pt(e)
        bridge.tree?.wheel(atModel: p, dx: 0, dy: -e.magnification * 100, pinch: true, phase: [], momentum: [])
    }

    // ── keyboard ────────────────────────────────────────────────────────────

    /// ⌘ chords the walk has been offered and not yet answered (keyAnswered).
    private var pendingKeys: [Int: NSEvent] = [:]
    private var keySeq = 0

    /// THE WALK GOES FIRST (key-bindings.md). AppKit offers a ⌘ chord to the
    /// view hierarchy (this) before the main menu; the program's bindings get it
    /// first, as in a browser. The host never waits on the runtime: the key is
    /// posted, AppKit is told it was handled, and a key nothing in the program
    /// took comes back (keyAnswered) and is replayed to the menu. Quit, Close,
    /// Hide and Minimize stay the host's, ahead of the walk. A native field's
    /// own editing chords are its own (its nil-targeted Edit commands).
    override func performKeyEquivalent(with e: NSEvent) -> Bool {
        guard e.type == .keyDown, e.modifierFlags.contains(.command), bridge != nil else { return super.performKeyEquivalent(with: e) }
        let k = Self.keyName(e).lowercased()
        let plain = e.modifierFlags.intersection([.shift, .option, .control]).isEmpty
        if plain && ["q", "w", "h", "m"].contains(k) { return false }
        guard let fr = window?.firstResponder as? NSView, fr === self || fr.isDescendant(of: self) else { return super.performKeyEquivalent(with: e) }
        if fr !== self && ["a", "c", "x", "v", "z"].contains(k) {
            // the native field's own, unless the program binds it on this very field
            guard case .text = bridge.ask("__declareFieldBinds", [k, mods(e)], timeout: 0.03) else { return false }
        }
        // ⌘C over a live selection in a drawn flow copies it (no text view holds it)
        if plain && k == "c", let text = bridge.tree?.allFlows().first(where: { $0.selectedText != nil })?.selectedText {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            return true
        }
        keySeq += 1
        pendingKeys[keySeq] = e
        bridge.call("__declareKey", ["keydown", Self.keyName(e), mods(e), e.isARepeat ? 1 : 0, Self.keyCode(e.keyCode), keySeq])
        bridge.needsFrame()
        return true
    }

    /// The program answered a posted ⌘ chord: one it didn't take goes on to
    /// the host's menu, as it would have without the walk.
    func keyAnswered(_ id: Int, taken: Bool) {
        if pendingEscapes.remove(id) != nil { if !taken { leaveFullScreen() }; return }
        guard let e = pendingKeys.removeValue(forKey: id) else { return }
        if !taken { replaying = true; _ = NSApp.mainMenu?.performKeyEquivalent(with: e); replaying = false }
    }

    // ── Escape in full screen ─────────────────────────────────────────────────
    //
    // The program has Escape first: a dialog, an edit, a drag, a binding of its own. One nothing
    // took leaves full screen, as a browser does for a page. (A KeyListener only hears keys, and
    // takes none: a game that pauses on Escape pauses, and leaves.) A held key's repeats leave
    // nothing: the press that closed a dialog does no more than that.
    private var pendingEscapes = Set<Int>()
    /// Is the window in full screen? What a test stands in for, which would otherwise take the
    /// person's screen.
    lazy var inFullScreen: () -> Bool = { [weak self] in self?.window?.styleMask.contains(.fullScreen) == true }
    lazy var leaveFullScreen: () -> Void = { [weak self] in
        guard let w = self?.window, w.styleMask.contains(.fullScreen) else { return }
        w.toggleFullScreen(nil)
    }
    func escape(mods: Int, isRepeat: Bool) {
        guard mods == 0, !isRepeat, inFullScreen() else {
            bridge.call("__declareKey", ["keydown", "Escape", mods, isRepeat ? 1 : 0, "Escape"])
            return
        }
        keySeq += 1
        pendingEscapes.insert(keySeq)
        bridge.call("__declareKey", ["keydown", "Escape", 0, 0, "Escape", keySeq])
    }

    override func keyDown(with e: NSEvent) {
        if Self.debugHooks, e.modifierFlags.contains(.control), Self.keyName(e).lowercased() == "t" {
            // A key event carries no mouse location — ask the window where the
            // pointer actually is.
            let win = window?.mouseLocationOutsideOfEventStream ?? .zero
            let v = convert(win, from: nil)
            let p = NSPoint(x: v.x, y: bounds.height - v.y)
            bridge?.call("__declareTraceHit", [Double(p.x), Double(p.y)])
            return
        }
        if Self.debugHooks, e.modifierFlags.contains(.control), Self.keyName(e).lowercased() == "d" {
            bridge?.tree?.dumpFlows()
            bridge?.tree?.dumpText(Env.vars["DECLARE_DUMP_TEXT"] ?? "Desktop")
            return
        }
        let key = Self.keyName(e)
        if key == "Escape" { escape(mods: mods(e), isRepeat: e.isARepeat) }
        else { bridge.call("__declareKey", ["keydown", key, mods(e), e.isARepeat ? 1 : 0, Self.keyCode(e.keyCode)]) }
        bridge.needsFrame()
    }

    /// ⌃T (trace the hit under the pointer) and ⌃D (dump the drawn text) are
    /// the host's debugging hooks: a debug build's, or DECLARE_DEBUG_KEYS=1.
    static let debugHooks: Bool = {
        #if DEBUG
        return true
        #else
        return Env.vars["DECLARE_DEBUG_KEYS"] == "1"
        #endif
    }()
    // ── the Edit menu's Copy, Cut and Paste ───────────────────────────────────
    //
    // Reached when no text view is first responder (a field keeps its own). A
    // live selection in a drawn flow copies as text; otherwise the runtime's
    // focused view takes the command (clipboard.ts), and an item no view takes
    // is disabled.

    /// Edit > Undo and Redo where no native field has them: the program's own, by the key it binds
    /// (⌘Z, ⇧⌘Z), as if it had been pressed. In a field they are the field's.
    @objc func undo(_ sender: Any?) { sayUndo(mods: 2) }
    @objc func redo(_ sender: Any?) { sayUndo(mods: 3) }
    private func sayUndo(mods: Int) {
        guard !replaying else { return }        // (it was offered the key just now, and took nothing)
        bridge.call("__declareKey", ["keydown", mods == 3 ? "Z" : "z", mods, 0, "KeyZ"])
        bridge.call("__declareKey", ["keyup", mods == 3 ? "Z" : "z", mods, 0, "KeyZ"])
        bridge.needsFrame()
    }
    private var replaying = false

    @objc func copy(_ sender: Any?) {
        if let text = bridge?.tree?.allFlows().first(where: { $0.selectedText != nil })?.selectedText {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            return
        }
        put("copy")
    }
    @objc func cut(_ sender: Any?) { put("cut") }
    @objc func paste(_ sender: Any?) {
        bridge.call("__declareClipboard", ["paste", Clipboard.read(for: bridge.files)])
        bridge.needsFrame()
    }
    private func put(_ kind: String) {
        if case .text(let json) = bridge.ask("__declareClipboard", [kind, ""], timeout: 0.5) { Clipboard.write(json: json) }
        bridge.needsFrame()
    }
    @objc func validateMenuItem(_ item: NSMenuItem) -> Bool {
        let kind: String
        if item.action == #selector(undo(_:)) || item.action == #selector(redo(_:)) {
            if case .text = bridge.ask("__declareCanUndo", [item.action == #selector(redo(_:))], timeout: 0.05) { return true }
            return false
        }
        switch item.action {
        case #selector(copy(_:)):
            if bridge?.tree?.allFlows().contains(where: { $0.selectedText != nil }) == true { return true }
            kind = "copy"
        case #selector(cut(_:)): kind = "cut"
        case #selector(paste(_:)): kind = "paste"
        default: return true
        }
        guard let bridge else { return false }
        if case .text = bridge.ask("__declareClipboard", ["can-" + kind, ""], timeout: 0.1) { return true }
        return false
    }

    override func keyUp(with e: NSEvent) {
        bridge.call("__declareKey", ["keyup", Self.keyName(e), mods(e), 0, Self.keyCode(e.keyCode)])
        bridge.needsFrame()
    }

    /// A modifier key is a key, as in a browser: Shift, Control, Option and
    /// Command go down and up on their own, each side by its own code. AppKit
    /// reports them only as a change of flags, so which side moved, and which
    /// way, is read from the flag of that side.
    override func flagsChanged(with e: NSEvent) {
        guard let (key, sideMask) = Self.modifierKeys[e.keyCode] else { return }
        let down = e.keyCode == 57 ? e.modifierFlags.contains(.capsLock)
                                   : e.modifierFlags.rawValue & sideMask != 0
        bridge.call("__declareKey", [down ? "keydown" : "keyup", key, mods(e), 0, Self.keyCode(e.keyCode)])
        bridge.needsFrame()
    }
    /// Modifier key codes → their `key`, and the device flag of that side.
    private static let modifierKeys: [UInt16: (String, UInt)] = [
        56: ("Shift", 0x2), 60: ("Shift", 0x4), 59: ("Control", 0x1), 62: ("Control", 0x2000),
        58: ("Alt", 0x20), 61: ("Alt", 0x40), 55: ("Meta", 0x8), 54: ("Meta", 0x10), 57: ("CapsLock", 0),
    ]

    /// NSEvent → `KeyboardEvent.key`: what the key means, as a browser on this
    /// Mac reports it. Option composes (⌥E is a dead key, ⌥A is "å"); with ⌘ or
    /// Control the key is the unmodified character.
    static func keyName(_ e: NSEvent) -> String {
        switch e.keyCode {
        case 36, 76: return "Enter"
        case 48: return "Tab"
        case 49: return " "
        case 51: return "Backspace"
        case 53: return "Escape"
        case 117: return "Delete"
        case 114: return "Insert"
        case 123: return "ArrowLeft"
        case 124: return "ArrowRight"
        case 125: return "ArrowDown"
        case 126: return "ArrowUp"
        case 115: return "Home"
        case 119: return "End"
        case 116: return "PageUp"
        case 121: return "PageDown"
        default:
            let code = keyCode(e.keyCode)
            if code.count > 1, code.hasPrefix("F"), Int(code.dropFirst()) != nil { return code }
            let composed = e.modifierFlags.contains(.option)
                && !e.modifierFlags.contains(.command) && !e.modifierFlags.contains(.control)
            let c = (composed ? e.characters : e.charactersIgnoringModifiers) ?? ""
            if c.isEmpty { return composed ? "Dead" : "Unidentified" }
            // AppKit's private-use function-key characters have no DOM name
            if let u = c.unicodeScalars.first, (0xF700...0xF8FF).contains(u.value) { return "Unidentified" }
            return c
        }
    }

    /// The Mac's virtual key code → `KeyboardEvent.code`: the PHYSICAL key, by
    /// its place on a US keyboard, whatever the layout prints on it — the names
    /// a browser gives (Chromium's table), so `Keyboard.isDown("KeyA")` is the same
    /// key on every host.
    static func keyCode(_ k: UInt16) -> String {
        Self.codes[k] ?? "Unidentified"
    }
    private static let codes: [UInt16: String] = [
        0: "KeyA", 1: "KeyS", 2: "KeyD", 3: "KeyF", 4: "KeyH", 5: "KeyG", 6: "KeyZ", 7: "KeyX",
        8: "KeyC", 9: "KeyV", 10: "IntlBackslash", 11: "KeyB", 12: "KeyQ", 13: "KeyW", 14: "KeyE",
        15: "KeyR", 16: "KeyY", 17: "KeyT", 18: "Digit1", 19: "Digit2", 20: "Digit3", 21: "Digit4",
        22: "Digit6", 23: "Digit5", 24: "Equal", 25: "Digit9", 26: "Digit7", 27: "Minus", 28: "Digit8",
        29: "Digit0", 30: "BracketRight", 31: "KeyO", 32: "KeyU", 33: "BracketLeft", 34: "KeyI",
        35: "KeyP", 36: "Enter", 37: "KeyL", 38: "KeyJ", 39: "Quote", 40: "KeyK", 41: "Semicolon",
        42: "Backslash", 43: "Comma", 44: "Slash", 45: "KeyN", 46: "KeyM", 47: "Period", 48: "Tab",
        49: "Space", 50: "Backquote", 51: "Backspace", 53: "Escape", 54: "MetaRight", 55: "MetaLeft",
        56: "ShiftLeft", 57: "CapsLock", 58: "AltLeft", 59: "ControlLeft", 60: "ShiftRight",
        61: "AltRight", 62: "ControlRight", 64: "F17", 65: "NumpadDecimal", 67: "NumpadMultiply",
        69: "NumpadAdd", 71: "NumLock", 72: "AudioVolumeUp", 73: "AudioVolumeDown", 74: "AudioVolumeMute",
        75: "NumpadDivide", 76: "NumpadEnter", 78: "NumpadSubtract", 79: "F18", 80: "F19",
        81: "NumpadEqual", 82: "Numpad0", 83: "Numpad1", 84: "Numpad2", 85: "Numpad3", 86: "Numpad4",
        87: "Numpad5", 88: "Numpad6", 89: "Numpad7", 90: "F20", 91: "Numpad8", 92: "Numpad9",
        93: "IntlYen", 94: "IntlRo", 95: "NumpadComma", 96: "F5", 97: "F6", 98: "F7", 99: "F3",
        100: "F8", 101: "F9", 102: "Lang2", 103: "F11", 104: "Lang1", 105: "F13", 106: "F16",
        107: "F14", 109: "F10", 110: "ContextMenu", 111: "F12", 113: "F15", 114: "Insert", 115: "Home",
        116: "PageUp", 117: "Delete", 118: "F4", 119: "End", 120: "F2", 121: "PageDown", 122: "F1",
        123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp",
    ]

    // ── cursor + overlays ───────────────────────────────────────────────────

    func setCursor(_ name: String) {
        guard name != cursorName else { return }
        cursorName = name
        // Only the KEY window owns the pointer. Setting NSCursor from a
        // background window would reach across the whole machine — which is
        // also what let injected test input disturb the real cursor.
        guard window?.isKeyWindow == true else { return }
        window?.invalidateCursorRects(for: self)
        (overPicture ? NSCursor.iBeam : cursorFor(name)).set()
    }

    override func cursorUpdate(with event: NSEvent) { (overPicture ? NSCursor.iBeam : cursorFor(cursorName)).set() }

    private func cursorFor(_ n: String) -> NSCursor {
        switch n {
        case "pointer": return .pointingHand
        case "text": return .iBeam
        case "ew-resize", "col-resize", "e-resize", "w-resize": return .resizeLeftRight
        case "ns-resize", "row-resize", "n-resize", "s-resize": return .resizeUpDown
        // The DIAGONAL pair. AppKit had no public cursor for these, and the
        // stand-in was a CROSSHAIR — which is what every window corner showed:
        // a crosshair reads as "draw a selection", the opposite of "drag this
        // corner". macOS 15 added the real ones (frameResize), so use them; the
        // pair is bidirectional, so the corner named here only picks the
        // diagonal, not a direction.
        case "nwse-resize":
            if #available(macOS 15.0, *) { return .frameResize(position: .topLeft, directions: .all) }
            return .crosshair
        case "nesw-resize":
            if #available(macOS 15.0, *) { return .frameResize(position: .topRight, directions: .all) }
            return .crosshair
        case "grab": return .openHand
        case "grabbing": return .closedHand
        case "move", "all-scroll": return .openHand
        case "not-allowed": return .operationNotAllowed
        case "crosshair": return .crosshair
        case "none": return Self.blankCursor
        default: return .arrow
        }
    }

    /// `cursor = "none"`: a transparent cursor rather than NSCursor.hide(),
    /// whose hide/unhide calls must balance — this one simply stops showing
    /// when the pointer leaves, like every other cursor.
    private static let blankCursor = NSCursor(image: NSImage(size: NSSize(width: 1, height: 1)), hotSpot: .zero)

    /// Glue every native overlay to its surface's box (after each commit).
    /// The model's rects are top-left; this view is unflipped (the layer tree
    /// owns its own flip), so overlay frames convert here — the one place the
    /// two coordinate conventions meet.
    func repositionOverlays() {
        guard let tree = bridge?.tree else { return }
        // windowRect answers in the hosting LAYER's space, which is bottom-left
        // — the same convention this (unflipped) view uses for subviews, so the
        // rect transfers directly. No second flip: that was the bug.
        for (node, rect) in tree.overlays() {
            if Self.debugRich, node.rich != nil {
                NSLog("[rich-place] id=%d rect=%@ inView=%@", node.id, NSStringFromRect(rect),
                      node.rich!.isMounted ? "y" : "n")
            }
            let vis = tree.visibleRect(node, occluded: false)
            node.editable?.place(rect, clippedTo: vis)
            node.web?.place(rect, clippedTo: vis)
            if let v = node.nativeView { tree.roundNative(node, v) }
            // A tall flow rasters only the slice that is on screen, so it needs
            // telling where that is — on every settle and every scroll, which is
            // exactly when this runs.
            if node.rich != nil { tree.refreshBand(node) }
        }
        // A scroll or a window resize reaches here without going through an op
        // apply, so this is the flush that covers those.
        tree.flushBands()
    }
}

// ── the shell ───────────────────────────────────────────────────────────────

final class AppDelegate: NSObject, NSApplicationDelegate {
    /// The one delegate, reachable from the Bridge's compile callbacks (which
    /// have no window in hand and are asking an APP-level question: is anything
    /// still starting up?).
    static var current: AppDelegate? { NSApp.delegate as? AppDelegate }
    /// The document the Finder handed us, held until there is something to open it
    /// WITH. AppKit delivers `application(_:open:)` BEFORE
    /// applicationDidFinishLaunching on a double-click launch, so there is no
    /// window yet — opening immediately crashed on the implicit unwrap
    /// (EXC_BREAKPOINT inside AppDelegate.open). Held here, the launch handler
    /// uses it as the start URL; once running, a second document opens straight
    /// away, in its own window.
    private var pendingOpen: String?
    private(set) var windows: [ProgramWindow] = []
    var control: ControlChannel?
    /// Has `applicationDidFinishLaunching` run? A Finder document that arrives
    /// before it has nowhere to go yet.
    private var launched = false

    /// The window everything global addresses: the menu actions, the
    /// published geometry. Key first, then the most recent — a harness that
    /// just opened a window has not necessarily focused it.
    var front: ProgramWindow? {
        windows.first { $0.window.isKeyWindow } ?? windows.last
    }

    /// The window the MAIN control channel addresses: the front one that is not
    /// a lane's (a lane's window answers only to its own channel).
    var frontUnlaned: ProgramWindow? {
        windows.first { $0.window.isKeyWindow && $0.lane == nil } ?? windows.last { $0.lane == nil }
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        // a main thread that stops answering is logged with what it was doing
        Watchdog.shared.start()
        Watchdog.shared.set("launch")
        defer { Watchdog.shared.set("untagged") }
        Person.watch { [weak self] in self?.windows.forEach { $0.pushPerson() } }
        // Pin the theme when asked, so a parity run measures the program rather
        // than the machine it happens to be on (see the `appearance` bridge fn).
        if let forced = Env.vars["DECLARE_APPEARANCE"] {
            NSApp.appearance = NSAppearance(named: forced == "dark" ? .darkAqua : .aqua)
        }
        // The brand icon (generated from the desktop's own Declare Viewer glyph
        // — mac-host/make-icon.mjs). Info.plist names it for the Finder; this
        // sets it for the running process, from the same baked copy.
        if !Packaged.isPackaged, let icns = Bundle.main.resourceURL?.appendingPathComponent("Declare.icns"),
           let img = NSImage(contentsOf: icns) { NSApp.applicationIconImage = img }
        launched = true
        buildMenu()
        Bridge.assertPlatform()
        // Before anything is compiled or laid out: is this engine actually
        // compiling? A signing slip costs 40x and presents as "the app is slow",
        // which is the least diagnosable thing a host can be.
        Bridge.assertJIT()

        // DECLARE_CONTROL opens the injection channel (Control.swift), so tests
        // drive the app without posting system events — the machine stays usable
        // while they run, and the events cannot land in someone else's window.
        // It addresses whichever window is front, so it outlives any one of them.
        if Env.vars["DECLARE_CONTROL"] != nil, !Packaged.isPackaged || Packaged.testable {
            control = ControlChannel(target: { [weak self] in self?.frontUnlaned })
            ControlChannel.main = control
            control?.start()
        }
        // An app built from one program opens that, and takes no other from anywhere.
        if Packaged.isPackaged {
            NSWindow.allowsAutomaticWindowTabbing = false        // (one window: no tab items in its menus)
            if !Launch.isAutomated { activateWhenReady = true }
            newWindow(frame: ProgramWindow.firstFrame()).open(Packaged.address)
            NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
                self?.windows.forEach { $0.keepOnScreen() }
            }
            return
        }
        // A document handed to us wins over every default: it is what the
        // user actually asked for.
        // …except under automation (a rig launched us with DECLARE_URL): the
        // rig's program wins over a document the system replays at launch, or
        // a variant app shot whatever the OS last handed the other one.
        let asked = Env.vars["DECLARE_URL"]
            ?? CommandLine.arguments.dropFirst().first(where: { !$0.hasPrefix("-") })
        let explicit = Launch.isAutomated ? (asked ?? pendingOpen) : (pendingOpen ?? asked)
        // ACTIVATE WHEN THERE IS SOMETHING TO SHOW. Taking the foreground first
        // and then compiling for a second puts an empty window in front of
        // whatever the person was doing — and, because an active app's dock icon
        // does not bounce, it also throws away the one indicator the platform
        // has for "still starting". Deferred when a program is on its way; the
        // chooser is itself something to show, so that path activates now.
        if !Launch.isAutomated {
            if explicit != nil { activateWhenReady = true } else { NSApp.activate(ignoringOtherApps: true) }
        }
        if let start = explicit {
            if start == pendingOpen { openForPerson(start); if windows.isEmpty { NSApp.activate(ignoringOtherApps: true); showLaunchChooser() } }
            else { newWindow().open(start) }
        } else if Launch.isAutomated {
            // A rig that named no program still expects a window to talk to.
            newWindow().open(UserDefaults.standard.string(forKey: "lastURL")
                             ?? "http://127.0.0.1:8260/apps/desktop/desktop.declare")
        } else {
            // Launched by hand with nothing to show — ask, rather than guessing
            // at a program the person may not want.
            showLaunchChooser()
        }

        if let benchOut = Env.vars["DECLARE_BENCH"] {
            // after the app has settled, measure and quit
            let delay = Double(Env.vars["DECLARE_BENCH_DELAY"] ?? "6") ?? 6
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                self?.front?.bridge.runBenchmarks(to: benchOut)
                NSApp.terminate(nil)
            }
        }

        DistributedNotificationCenter.default.addObserver(
            self, selector: #selector(appearanceChanged),
            name: NSNotification.Name("AppleInterfaceThemeChangedNotification"), object: nil)
    }

    // needsFrame, not a direct pump: the frame observers (island dark-mode
    // follow, title mirror) ride on real frames, and pump() without a pending
    // request is a no-op — this is one of the host events whose frame they
    // are promised.
    @objc func appearanceChanged() { windows.forEach { $0.appearanceChanged() } }

    // ── still starting: the dock bounce ─────────────────────────────────────
    //
    // A Mac app's launch bounce ends when the app looks launched, and this host
    // used to look launched a whole compile before it was: the icon went quiet
    // and an empty "Loading…" rectangle sat there instead.
    //
    // WHAT ACTUALLY CONTROLS THE BOUNCE is ProgramWindow.present() — ordering a
    // window front is the signal — so the fix lives there, and this counts how
    // many windows are still starting so it knows when to stop.
    //
    // ⚠ `requestUserAttention(.criticalRequest)` is NOT that mechanism, though
    // it reads like it. Called during launch it returns 0 and does nothing at
    // all (measured: token=0 with the app inactive). It is kept below because it
    // IS right for the other case — a second document opened while the app sits
    // in the background — where it bounces until cancelled.
    //
    // The activation is deferred alongside: an app that has drawn nothing has no
    // business taking the foreground, and would pull the person out of what they
    // were doing to look at an empty window.
    //
    // Never under automation: a rig deliberately stays in the background, and a
    // bouncing icon in a test run is noise on someone's actual screen.

    /// Windows that have asked for a program and not yet got one on screen.
    private var starting = 0
    private var attention: Int?
    /// Interactive launch defers its activation until there is a program to
    /// show; this remembers that one is owed.
    private var activateWhenReady = false

    /// A window began loading a program.
    ///
    /// Scoped to a WINDOW's load, not to a compile: the compile service also
    /// runs for islands (opening the desktop's Calendar mounts a child app), and
    /// bouncing the dock because a window that is already on screen is filling
    /// in a pane would be nonsense. A window's load spans its compile anyway.
    func beginStarting() {
        starting += 1
        guard !Launch.isAutomated, attention == nil else { return }
        attention = NSApp.requestUserAttention(.criticalRequest)
    }

    /// A window finished — painted, or failed. Either way it is no longer
    /// "starting", and a failure especially must not leave the icon bouncing
    /// forever.
    func endStarting() {
        starting = max(0, starting - 1)
        guard starting == 0 else { return }
        if let a = attention { NSApp.cancelUserAttentionRequest(a); attention = nil }
        if activateWhenReady {
            activateWhenReady = false
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    /// A window waiting on its program is on screen, saying so: the foreground it was owed comes now.
    func shownWaiting() {
        guard activateWhenReady else { return }
        activateWhenReady = false
        NSApp.activate(ignoringOtherApps: true)
    }

    // ── windows ─────────────────────────────────────────────────────────────

    /// A new window, cascaded off the front one so a second program does not
    /// land exactly on top of the first.
    private var cascade = NSPoint.zero

    @discardableResult
    func newWindow(frame: NSRect? = nil) -> ProgramWindow {
        let w = ProgramWindow(frame: frame ?? NSRect(x: 0, y: 0, width: 1280, height: 800), owner: self)
        if frame == nil {
            if windows.isEmpty { w.window.center() }
            cascade = w.window.cascadeTopLeft(from: cascade)
        }
        windows.append(w)
        sessionChanged()
        return w
    }

    /// Where a program should open: a window that has never loaded anything is
    /// an empty slot, not a document, so reuse it rather than stranding it.
    func windowForOpening() -> ProgramWindow {
        if let empty = windows.first(where: { !$0.loaded }) { return empty }
        return newWindow()
    }

    /// `app.openWindow(url)` — a program asking for a window of its own. Always
    /// a NEW one, never the empty-slot reuse `windowForOpening` does: the verb's
    /// whole meaning is "beside what I am, not instead of it".
    func openInNewWindow(_ url: String, frame: NSRect? = nil) {
        let w = newWindow(frame: frame)
        w.open(url)
        w.present()
    }

    func windowClosed(_ w: ProgramWindow) {
        w.lane?.stop()
        windows.removeAll { $0 === w }
        sessionChanged()
    }

    /// Persist what is open. Cheap enough to call on every change, which is why
    /// it is called on every change — the alternative is a session that is only
    /// correct after a clean quit.
    func sessionChanged() { SessionStore.save(windows.compactMap { $0.sessionEntry }) }

    /// Quitting while a program holds unsaved changes (`app.unsavedChanges`)
    /// asks first, as closing its window does.
    func applicationShouldTerminate(_ s: NSApplication) -> NSApplication.TerminateReply {
        guard windows.contains(where: { $0.window.isDocumentEdited }) else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "Some windows have changes that haven't been saved."
        alert.informativeText = "If you quit now, they will be lost."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Quit Anyway")
        return alert.runModal() == .alertSecondButtonReturn ? .terminateNow : .terminateCancel
    }

    func applicationWillTerminate(_ n: Notification) { sessionChanged() }

    /// Closing the last window does NOT quit: this host can sit with no windows
    /// while the chooser or the File menu decides what comes next.
    /// An app built from one program is its window: closing it quits.
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { Packaged.isPackaged && !Launch.isAutomated }

    // ── the launch chooser ──────────────────────────────────────────────────

    /// Double-clicked with no document. Three ways forward, and the third is
    /// offered only when there is in fact something to restore.
    func showLaunchChooser() {
        let saved = SessionStore.load()
        switch LaunchChooser.run(canRestore: !saved.isEmpty) {
        case .openFile: openFile()
        case .openURL: promptForLocation(into: nil)
        case .restore: restore(saved)
        case .dropped: if let u = LaunchChooser.droppedFile { openForPerson(u.absoluteString) }
        case .cancel: break
        }
    }

    private func restore(_ saved: [SessionStore.Entry]) {
        for e in saved {
            // A window saved on a display that is now gone would open offscreen.
            let onscreen = NSScreen.screens.contains { $0.visibleFrame.intersects(e.frame) }
            newWindow(frame: onscreen ? e.frame : nil).open(e.url)
        }
    }

    // ── a program handed to the app ─────────────────────────────────────────

    /// From the Finder (Open With, a double-click where no other app has it, the Dock icon), or
    /// `open -a "Declare Mac" program.declare`. Each gets its own window.
    func application(_ app: NSApplication, open urls: [URL]) {
        guard !Packaged.isPackaged, let u = urls.first else { return }
        guard launched else { pendingOpen = u.absoluteString; return }   // pre-launch: hold it
        // the starting panel goes first, once its own loop has let go
        let waited = LaunchChooser.showing
        LaunchChooser.end()
        func go() {
            if LaunchChooser.showing { DispatchQueue.main.async { go() }; return }
            openForPerson(u.absoluteString)
            if waited, windows.isEmpty { showLaunchChooser() }        // (they said no to it: back to the choice)
        }
        go()
    }

    /// A program the person asked for by name: opened, and kept in Open Recent.
    func openForPerson(_ address: String, in target: ProgramWindow? = nil) {
        guard Downloads.mayOpen(address) else { return }
        Recents.note(address)
        (target ?? windowForOpening()).open(address)
    }

    // ── menus ───────────────────────────────────────────────────────────────

    func buildMenu() {
        let main = NSMenu(), own = Packaged.isPackaged, name = own ? Packaged.name : "Declare"

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About \(name)", action: #selector(about), keyEquivalent: "").target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide \(name)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let others = appMenu.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        others.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit \(name)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)

        let fileItem = NSMenuItem()
        let fileMenu = NSMenu(title: "File")
        if !own {
            fileMenu.addItem(withTitle: "Open Location…", action: #selector(openLocationInNewWindow), keyEquivalent: "l").target = self
            fileMenu.addItem(withTitle: "Open File…", action: #selector(openFile), keyEquivalent: "o").target = self
            fileMenu.addItem(Recents.shared.item())
            fileMenu.addItem(.separator())
        }
        fileMenu.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        if !own { fileMenu.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self }
        fileItem.submenu = fileMenu
        main.addItem(fileItem)

        // A real Edit menu: ⌘C on a native selection is the platform's own.
        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        main.addItem(editItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        if !own { viewMenu.addItem(withTitle: "Actual Size", action: nil, keyEquivalent: "0") }
        viewMenu.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        if !own {
        viewMenu.addItem(.separator())
        // The titlebar carries these too, but the menu is where the keyboard
        // shortcut lives, where Help search finds them, and what VoiceOver
        // navigates — a control that exists only as a button in the chrome is
        // invisible to all three.
        let insp = viewMenu.addItem(withTitle: "Inspector", action: #selector(toggleInspector), keyEquivalent: "i")
        insp.keyEquivalentModifierMask = [.command, .option]      // ⌥⌘I, the browser convention
        insp.target = self
        viewMenu.addItem(withTitle: "Source", action: #selector(toggleViewer), keyEquivalent: "u").target = self
        viewMenu.addItem(.separator())
        // ⌘[ / ⌘] — Safari's and the Finder's, not ⌘← (which is line-start in
        // every text field the Viewer's edit tab puts on screen).
        viewMenu.addItem(withTitle: "Back", action: #selector(goBack), keyEquivalent: "[").target = self
        viewMenu.addItem(withTitle: "Forward", action: #selector(goForward), keyEquivalent: "]").target = self
        }
        viewItem.submenu = viewMenu
        main.addItem(viewItem)

        let winItem = NSMenuItem()
        let winMenu = NSMenu(title: "Window")
        winMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winItem.submenu = winMenu
        main.addItem(winItem)
        NSApp.windowsMenu = winMenu

        NSApp.mainMenu = main
    }

    @objc func about() {
        // (its name, icon, version and copyright, from its Info.plist)
        if Packaged.isPackaged { NSApp.orderFrontStandardAboutPanel(nil); return }
        let a = NSAlert()
        a.messageText = "Declare — native host"
        a.informativeText = "A Declare program rendered by Core Animation.\n\n\(front?.currentURL ?? "")"
        a.runModal()
    }

    /// Ask for a URL. `into` names the window to load it in — the one that just
    /// failed, when this is an error retry; otherwise a fresh one.
    func promptForLocation(into target: ProgramWindow?) {
        let a = NSAlert()
        a.messageText = "Open Location"
        a.informativeText = "URL of a .declare program (or a built app directory)."
        let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 420, height: 24))
        f.stringValue = target?.currentURL ?? front?.currentURL ?? ""
        a.accessoryView = f
        a.addButton(withTitle: "Open")
        a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = f
        guard a.runModal() == .alertFirstButtonReturn, !f.stringValue.isEmpty else { return }
        openForPerson(f.stringValue, in: target)
    }

    @objc func openLocationInNewWindow() { promptForLocation(into: nil) }

    @objc func openFile() {
        let p = NSOpenPanel()
        p.allowedContentTypes = UTType(filenameExtension: "declare").map { [$0] } ?? []
        p.message = "Choose a Declare program."
        if p.runModal() == .OK, let u = p.url { openForPerson(u.absoluteString) }
    }

    @objc func reload() { front?.reload() }

    /// ⌥⌘I / the titlebar control — the Inspector over the FRONT window's
    /// program. A toggle, and per window: the overlay lives in that window's
    /// own runtime (mac-boot toggleInspector), so two windows can be inspected
    /// independently and neither knows about the other.
    @objc func toggleInspector() { front?.toggleInspector() }

    /// ⌘U / the titlebar control — this window becomes a VIEW OF its program:
    /// the Declare Viewer, showing the source, with the running app under its
    /// Edit tab. A state of the window rather than a second window, because it
    /// is another way of looking at the same thing.
    @objc func toggleViewer() { front?.toggleViewer() }

    /// History is per WINDOW (ProgramWindow.trail), so these address the front
    /// one exactly as the toggles above do.
    @objc func goBack() { front?.goBack() }
    @objc func goForward() { front?.goForward() }
}

@main
struct Main {
    static func main() {
        let app = NSApplication.shared
        // A rig's launch must not take the foreground from the person at the machine. An
        // ordinary (.regular) app is activated by the system as it launches, whatever the
        // app itself asks; an accessory app is not, and its windows show and render just
        // the same. A rig that wants the foreground asks for it (`ctl activate`).
        app.setActivationPolicy(Launch.isAutomated ? .accessory : .regular)
        let delegate = AppDelegate()
        app.delegate = delegate
        app.run()
    }
}
