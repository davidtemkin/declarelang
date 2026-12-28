// Planes — native views between Declare's layers.
//
// An AppKit subview draws above every layer of the view it is in, so a native view (a text
// field, a web page) cannot sit between two of Declare's layers by itself. The window is split
// into planes instead. DeclareView's own layer tree is the bottom plane. Above each native view
// comes a plane view: a layer-hosting view over the whole window that holds what paints after
// that native view and before the next one. A layer that moves up to a plane keeps its place
// under its ancestors through stand-ins: each ancestor on its path has a copy in that plane with
// its geometry, clip, mask and opacity, but none of its paint. With no native views there is
// one plane, the layer tree as it is.
//
// Paint order is the layer tree's (LayerTree.restack): a node's own layers, then its children
// (flowing, then pinned), then its scroll bars. A native view paints after its node's subtree.
//
// `arrange` sorts every layer into its plane once a commit is applied; `follow` copies the
// stand-ins' geometry again on a scroll frame. Both run inside the transaction that changed the
// layers, so the planes and the native views move together.

import AppKit

/// A plane above a native view. It takes no events: DeclareView decides where a native view
/// answers (hitTest).
final class PlaneView: NSView {
    let top = CALayer()

    override init(frame: NSRect) {
        super.init(frame: frame)
        layer = top
        wantsLayer = true
        top.actions = ["sublayers": NSNull(), "position": NSNull(), "bounds": NSNull()]
        autoresizingMask = [.width, .height]
    }
    required init?(coder: NSCoder) { fatalError() }

    override var isFlipped: Bool { false }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

extension Node {
    /// The native view this node shows, when it shows one now.
    var nativeView: NSView? {
        if let v = editable?.mountedView { return v }
        if let w = web, !w.container.isHidden { return w.container }
        return nil
    }
}

final class Planes {
    private unowned let tree: LayerTree
    /// The plane views above the first, by plane (index 0 is plane 1).
    private var views: [PlaneView] = []
    /// Stand-ins kept from pass to pass, by plane: original layer → its copy there.
    private var copies: [[ObjectIdentifier: CALayer]] = []
    /// The stand-ins in use, with what each copies.
    private var used: [(orig: CALayer, copy: CALayer)] = []
    /// Layers in a plane above the first, and the node whose restack puts each back.
    private var moved: [ObjectIdentifier: Node] = [:]

    // one pass's state
    private var plane = 0
    private var onPath = Set<ObjectIdentifier>()
    private var natives = Set<ObjectIdentifier>()
    private var parentOf: [ObjectIdentifier: CALayer] = [:]
    private var planeOf: [ObjectIdentifier: Int] = [:]
    private var usedNow: [[ObjectIdentifier: CALayer]] = []
    private var kids: [ObjectIdentifier: (parent: CALayer, list: [CALayer])] = [:]
    private var kidOrder: [ObjectIdentifier] = []
    private var restore = Set<ObjectIdentifier>()
    private var restoreNodes: [Node] = []
    private var movedNow: [ObjectIdentifier: Node] = [:]

    var arrangeN = 0, arrangeMs = 0.0, followN = 0, followMs = 0.0
    var planeCount: Int { views.filter { $0.superview != nil }.count }
    var copyCount: Int { used.count }
    var movedCount: Int { moved.count }

    init(tree: LayerTree) { self.tree = tree }

    /// Each plane in the window and the layers in it, for the control channel.
    func describe() -> String {
        guard let view = tree.view else { return "" }
        var out: [String] = []
        func walk(_ l: CALayer, _ depth: Int) {
            guard depth < 8 else { return }
            let r = l.convert(l.bounds, to: view.layer)
            let bg = l.backgroundColor.map { c in (c.components ?? []).map { String(format: "%.2f", $0) }.joined(separator: ",") } ?? "-"
            out.append(String(repeating: "  ", count: depth) + "\(type(of: l)) \(NSStringFromRect(r)) bg=\(bg)"
                       + (l.contents != nil ? " contents" : "") + (l.isHidden ? " hidden" : "") + (l.masksToBounds ? " clips" : ""))
            for c in l.sublayers ?? [] { walk(c, depth + 1) }
        }
        let subLayers = Set(view.subviews.compactMap { $0.layer.map(ObjectIdentifier.init) })
        out.append("LAYER ORDER " + (view.layer?.sublayers ?? []).map { l in
            subLayers.contains(ObjectIdentifier(l)) ? "view" : l === tree.root?.layer ? "ROOT" : "\(type(of: l))"
        }.joined(separator: " "))
        for sub in view.subviews {
            if let p = sub as? PlaneView { out.append("PLANE \(NSStringFromRect(p.frame))"); for c in p.top.sublayers ?? [] { walk(c, 1) } }
            else { out.append("NATIVE \(type(of: sub)) \(NSStringFromRect(sub.frame)) hidden=\(sub.isHidden)") }
        }
        return out.joined(separator: "\n")
    }

    /// Sort every layer into its plane, after a commit's ops.
    func arrange() {
        guard let root = tree.root, let view = tree.view else { return }
        // nothing native on show, and nothing left up from a pass that had some: one plane,
        // the layer tree as it is — no walk
        guard !moved.isEmpty || !used.isEmpty || tree.showsNativeView() else { lastNatives = []; return }
        let t0 = CACurrentMediaTime()
        defer { arrangeN += 1; arrangeMs += (CACurrentMediaTime() - t0) * 1000 }

        // the native views, in paint order, and every node on a path down to one
        var anchors: [(Node, NSView)] = []
        func find(_ n: Node) -> Bool {
            var has = false
            if n.layer.isHidden { return false }
            for c in paintChildren(n) where find(c) { has = true }
            if let v = n.nativeView { anchors.append((n, v)); natives.insert(ObjectIdentifier(n)); has = true }
            if has { onPath.insert(ObjectIdentifier(n)) }
            return has
        }
        onPath.removeAll(keepingCapacity: true); natives.removeAll(keepingCapacity: true)
        _ = find(root)
        lastNatives = Set(anchors.map { ObjectIdentifier($0.1) })
        guard !anchors.isEmpty || !moved.isEmpty || !used.isEmpty else { return }

        plane = 0
        parentOf.removeAll(keepingCapacity: true); planeOf.removeAll(keepingCapacity: true)
        kids.removeAll(keepingCapacity: true); kidOrder.removeAll(keepingCapacity: true)
        restore.removeAll(keepingCapacity: true); restoreNodes.removeAll(keepingCapacity: true)
        movedNow.removeAll(keepingCapacity: true)
        usedNow = Array(repeating: [:], count: anchors.count + 1)
        while copies.count < anchors.count + 1 { copies.append([:]) }
        while views.count < anchors.count { views.append(PlaneView(frame: view.bounds)) }
        used.removeAll(keepingCapacity: true)

        visit(root, host: nil, owner: nil)

        // layers back in the first plane go home by their owner's restack, which also pulls
        // out the ones bound for a plane above; those are taken below
        for (id, o) in moved where movedNow[id] == nil {
            if restore.insert(ObjectIdentifier(o)).inserted { restoreNodes.append(o) }
        }
        for n in restoreNodes { tree.restack(n) }
        for k in kidOrder {
            guard let e = kids[k] else { continue }
            if !Planes.same(e.parent.sublayers, e.list) { e.parent.sublayers = e.list }
        }
        moved = movedNow
        for (i, p) in views.enumerated() {
            let live = i + 1 < usedNow.count && !usedNow[i + 1].isEmpty
            if live {
                p.top.isGeometryFlipped = view.layer?.isGeometryFlipped ?? true
                if p.frame != view.bounds { p.frame = view.bounds }
            } else if p.superview != nil {
                p.top.sublayers = nil
                p.removeFromSuperview()
            }
        }
        for i in 0..<copies.count { copies[i] = i < usedNow.count ? usedNow[i] : [:] }
        follow(timed: false)
        order(anchors.map { $0.1 }, in: view)
    }

    /// After a commit or a scroll frame: sort the layers into their planes again when the
    /// commit may have changed what is where, or the native views on show changed (one
    /// scrolled into or out of view); otherwise the planes hold the same layers, and only the
    /// stand-ins' geometry is copied again.
    func update(restructured: @autoclosure () -> Bool) {
        // nothing native on show and nothing up from an earlier pass: one plane, nothing to do
        guard !used.isEmpty || !moved.isEmpty || tree.showsNativeView() else { lastNatives = []; return }
        if restructured() || tree.shownNatives() != lastNatives { arrange() } else { follow() }
    }
    /// The native views the last arrangement placed.
    private var lastNatives = Set<ObjectIdentifier>()

    /// Copy the stand-ins' geometry from what they stand in for: a scroll frame.
    func follow(timed: Bool = true) {
        guard !used.isEmpty else { return }
        let t0 = CACurrentMediaTime()
        for (o, c) in used { Planes.mirror(o, c) }
        if timed { followN += 1; followMs += (CACurrentMediaTime() - t0) * 1000 }
    }

    // ── the walk ────────────────────────────────────────────────────────────

    private func paintChildren(_ n: Node) -> [Node] {
        n.painted
    }

    /// The layer a child of `p` hangs on (LayerTree.restack).
    private func hostOf(_ p: Node, _ c: Node) -> CALayer {
        if let ch = p.clipHost { return c.ignoresClip ? p.content : ch }
        if p.content !== p.layer && c.ignoresScroll { return p.layer }
        if !p.overs.isEmpty { return p.runLayer(of: c) }
        return p.content
    }

    private func visit(_ n: Node, host: CALayer?, owner: Node?) {
        let own = [n.frostLayer, n.layer, n.blendLayer].compactMap { $0 }
        if let h = host { parentOf[ObjectIdentifier(n.layer)] = h }
        put(own, under: host, owner: owner)
        let p = planeOf[ObjectIdentifier(n.layer)] ?? plane
        planeOf[ObjectIdentifier(n.content)] = p
        for l in n.overs { planeOf[ObjectIdentifier(l)] = p; parentOf[ObjectIdentifier(l)] = n.layer }
        if n.content !== n.layer { parentOf[ObjectIdentifier(n.content)] = n.layer }
        if let ch = n.clipHost { parentOf[ObjectIdentifier(ch)] = n.content; planeOf[ObjectIdentifier(ch)] = p }
        guard onPath.contains(ObjectIdentifier(n)) else { return }
        for c in paintChildren(n) { visit(c, host: hostOf(n, c), owner: n) }
        if natives.contains(ObjectIdentifier(n)) { plane += 1 }
        let bars = [n.vbar?.layer, n.hbar?.layer].compactMap { $0 }
        if !bars.isEmpty { put(bars, under: n.layer, owner: n) }
    }

    /// Paint `layers` in the current plane, under `host` there.
    private func put(_ layers: [CALayer], under host: CALayer?, owner: Node?) {
        for l in layers { planeOf[ObjectIdentifier(l)] = plane }
        guard let h = host, let o = owner else { return }           // the root, always in the first plane
        if (planeOf[ObjectIdentifier(h)] ?? 0) == plane {
            if layers.contains(where: { $0.superlayer !== h }), restore.insert(ObjectIdentifier(o)).inserted { restoreNodes.append(o) }
            return
        }
        let c = copy(h)
        add(layers, to: c)
        for l in layers { movedNow[ObjectIdentifier(l)] = o }
    }

    /// `l`'s stand-in in the current plane, hung under its parent's stand-in there.
    private func copy(_ l: CALayer) -> CALayer {
        let id = ObjectIdentifier(l)
        if let c = usedNow[plane][id] { return c }
        let c = copies[plane][id] ?? Planes.standIn()
        usedNow[plane][id] = c
        used.append((l, c))
        if let parent = parentOf[id] { add([c], to: copy(parent)) }
        else { add([c], to: views[plane - 1].top) }
        return c
    }

    private func add(_ layers: [CALayer], to parent: CALayer) {
        let k = ObjectIdentifier(parent)
        if kids[k] == nil { kids[k] = (parent, []); kidOrder.append(k) }
        kids[k]!.list.append(contentsOf: layers)
    }

    /// Stack the native views and the planes: each native view under the plane that follows it.
    /// Only the planes move. A native view moves only when two are out of paint order: a web
    /// view taken out of the window and put back shows blank until its page repaints.
    private func order(_ natives: [NSView], in view: NSView) {
        var below: NSView?
        for (i, v) in natives.enumerated() {
            if let b = below, let ib = view.subviews.firstIndex(of: b), let iv = view.subviews.firstIndex(of: v), iv < ib {
                view.addSubview(v, positioned: .above, relativeTo: b)
            }
            below = v
            guard !usedNow[i + 1].isEmpty else { continue }
            let p = views[i]
            let subs = view.subviews
            if let iv = subs.firstIndex(of: v), !(iv + 1 < subs.count && subs[iv + 1] === p) {
                view.addSubview(p, positioned: .above, relativeTo: v)
            }
            below = p
        }
    }

    // ── stand-ins ───────────────────────────────────────────────────────────

    private static func standIn() -> CALayer {
        let c = CALayer()
        c.actions = ["position": NSNull(), "bounds": NSNull(), "transform": NSNull(), "sublayerTransform": NSNull(),
                     "opacity": NSNull(), "hidden": NSNull(), "cornerRadius": NSNull(), "mask": NSNull(), "sublayers": NSNull()]
        return c
    }

    private static func same(_ a: [CALayer]?, _ b: [CALayer]) -> Bool {
        guard let a, a.count == b.count else { return b.isEmpty && (a?.isEmpty ?? true) }
        for i in 0..<a.count where a[i] !== b[i] { return false }
        return true
    }

    /// What a stand-in carries of its original: where it is, how it clips, its opacity.
    static func mirror(_ o: CALayer, _ c: CALayer) {
        if c.anchorPoint != o.anchorPoint { c.anchorPoint = o.anchorPoint }
        if c.bounds != o.bounds { c.bounds = o.bounds }
        if c.position != o.position { c.position = o.position }
        if !CATransform3DEqualToTransform(c.transform, o.transform) { c.transform = o.transform }
        if !CATransform3DEqualToTransform(c.sublayerTransform, o.sublayerTransform) { c.sublayerTransform = o.sublayerTransform }
        if c.isGeometryFlipped != o.isGeometryFlipped { c.isGeometryFlipped = o.isGeometryFlipped }
        if c.masksToBounds != o.masksToBounds { c.masksToBounds = o.masksToBounds }
        if c.cornerRadius != o.cornerRadius { c.cornerRadius = o.cornerRadius }
        if c.maskedCorners != o.maskedCorners { c.maskedCorners = o.maskedCorners }
        if c.cornerCurve != o.cornerCurve { c.cornerCurve = o.cornerCurve }
        if c.isHidden != o.isHidden { c.isHidden = o.isHidden }
        if c.opacity != o.opacity { c.opacity = o.opacity }
        if let m = o.mask { c.mask = mirrorMask(m, c.mask) } else if c.mask != nil { c.mask = nil }
    }

    private static func mirrorMask(_ m: CALayer, _ had: CALayer?) -> CALayer {
        let c: CALayer
        if let s = m as? CAShapeLayer {
            let cs = (had as? CAShapeLayer) ?? CAShapeLayer()
            cs.path = s.path; cs.fillRule = s.fillRule; cs.fillColor = s.fillColor
            c = cs
        } else if let g = m as? CAGradientLayer {
            let cg = (had as? CAGradientLayer) ?? CAGradientLayer()
            cg.colors = g.colors; cg.locations = g.locations; cg.startPoint = g.startPoint; cg.endPoint = g.endPoint; cg.type = g.type
            c = cg
        } else {
            c = had.flatMap { type(of: $0) == CALayer.self ? $0 : nil } ?? CALayer()
            c.contents = m.contents; c.contentsGravity = m.contentsGravity; c.contentsScale = m.contentsScale
            c.contentsRect = m.contentsRect; c.backgroundColor = m.backgroundColor
        }
        c.actions = ["position": NSNull(), "bounds": NSNull(), "contents": NSNull(), "path": NSNull(), "transform": NSNull()]
        c.anchorPoint = m.anchorPoint; c.bounds = m.bounds; c.position = m.position; c.transform = m.transform
        c.cornerRadius = m.cornerRadius; c.masksToBounds = m.masksToBounds
        return c
    }
}
