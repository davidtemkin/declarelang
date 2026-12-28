// WebIsland — a DOMIsland's content, in a WKWebView.
//
// The runtime works out what the island shows (mac-boot.js webContent) and hands it
// over as WebIsland.Content: a page to load, or a module to mount, which a small shell
// page imports and calls with its box — as a web page mounts a tenant into the
// island's element. The web view is a native view over the island's box, placed like
// an editable (EditableOverlay.place) and stacked between Declare's layers by Planes.
//
// THE HANDLE. A module reaches its island through the same handle it gets on the web:
// provides, hostProvided, watchProvided, expose, post, onPost. A client script injected
// at document start into the shell page builds it (the module's function is called with
// it, and it is on the box as `box.__declareIsland`), and messages carry it across. A
// page named by `source` is shown as it is, as a browser frames it: no handle. For a
// module, the runtime's link (mac-boot.js linkPage) sends
// what the island provides and its posts down through `fromRuntime`; the page's
// expose and post come up through the script message handler to
// `__declareWebMessage`. The runtime's messages are kept (the latest of each
// provided value) and replayed whenever a document says hello, so a page that
// loads, or reloads, after the link starts from the island's current values.
//
// UNDER A FROST. The frost sampler (Frost.swift drawNative) paints the page from a
// snapshot, kept fresh while a frost samples it; a changed page samples the frosts again.

import AppKit
import UniformTypeIdentifiers
import WebKit

final class WebIsland: NSObject, WKScriptMessageHandler {
    enum Content {
        case url(URL)
        case module(URL, export: String)

        var address: URL { switch self { case .url(let u): u; case .module(let u, _): u } }

        init?(json: String) {
            guard let d = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
                  let s = d["url"] as? String, let u = URL(string: s) else { return nil }
            if d["kind"] as? String == "module" { self = .module(u, export: d["export"] as? String ?? "default") }
            else { self = .url(u) }
        }
    }

    /// A clipping container the web view lives in, sized to the part of the box its ancestors'
    /// clips leave; the web view keeps the full box and shifts within it.
    let container: NSView = {
        let v = NSView()
        v.clipsToBounds = true
        return v
    }()
    let web: WKWebView
    private let id: Int
    private unowned let bridge: Bridge

    /// The runtime's messages kept for a document that says hello later: which names the
    /// island provides, the latest value of each, and whether the link is complete.
    private var providesMsg: String?
    private var provided: [String: String] = [:]
    private var linked = false
    /// A document has said hello and been brought up to date.
    private var ready = false
    /// Posts sent down before any document was ready, delivered in order once one is.
    private var early: [String] = []

    init(id: Int, content: Content, in view: NSView, bridge: Bridge) {
        self.id = id
        self.bridge = bridge
        let cfg = WKWebViewConfiguration()
        // a module on disk is served to its page from its folder (IslandFiles)
        var served: URL? = nil
        if case .module(let u, _) = content, u.isFileURL {
            let files = IslandFiles(root: u.deletingLastPathComponent())
            cfg.setURLSchemeHandler(files, forURLScheme: IslandFiles.scheme)
            served = files.url(for: u)
        }
        // the handle is a module's: a page is shown as it is
        let ucc = WKUserContentController()
        let talks: Bool = { if case .module = content { return true } else { return false } }()
        if talks { ucc.addUserScript(WKUserScript(source: WebIsland.client, injectionTime: .atDocumentStart, forMainFrameOnly: true)) }
        cfg.userContentController = ucc
        web = WKWebView(frame: .zero, configuration: cfg)
        super.init()
        if talks { ucc.add(WeakHandler(self), name: "declareIsland") }
        if Env.vars["DECLARE_CONTROL"] != nil { setOcclusionAside() }
        container.addSubview(web)
        container.isHidden = true
        view.addSubview(container)
        switch content {
        case .url(let u):
            if u.isFileURL { web.loadFileURL(u, allowingReadAccessTo: u.deletingLastPathComponent()) }
            else { web.load(URLRequest(url: u)) }
        case .module(let u, let export):
            // a mounted module is the island's interior: the island's own fill shows through
            web.setValue(false, forKey: "drawsBackground")
            let m = served ?? u
            web.loadHTMLString(WebIsland.shell(module: m, export: export), baseURL: m.deletingLastPathComponent())
        }
    }

    /// WebKit's own window-occlusion detection is set aside.
    private var occlusionSetAside = false

    /// A rig's window renders while covered (`occlusion ignore`), and WebKit stops painting
    /// a page it believes is hidden, so its own detection is set aside too: from the start
    /// under the control channel (WebKit takes it up when the page loads), or once a rig
    /// says so later.
    private func setOcclusionAside() {
        guard web.responds(to: NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")) else { return }
        web.setValue(false, forKey: "windowOcclusionDetectionEnabled")
        occlusionSetAside = true
    }

    func place(_ r: CGRect, clippedTo vis: CGRect) {
        if Launch.ignoreOcclusion, !occlusionSetAside { setOcclusionAside() }
        let vr = r.intersection(vis)
        let hidden = vis.isEmpty || vr.isNull || vr.isEmpty
        if container.isHidden != hidden { container.isHidden = hidden }
        if hidden { return }
        if container.frame != vr { container.frame = vr }
        let f = CGRect(origin: CGPoint(x: r.origin.x - vr.origin.x, y: r.origin.y - vr.origin.y), size: r.size)
        if web.frame != f { web.frame = f }
    }

    func remove() {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "declareIsland")
        container.removeFromSuperview()
    }

    // ── under a frost ───────────────────────────────────────────────────────

    /// The page's latest picture of the part a frost samples (LayerTree drawNative, its
    /// rect `frostSnapshotRect`), at the frost canvas's own scale (`frostSnapshotScale` pixels
    /// to the point), so a pass copies it into the canvas rather than resampling it.
    private(set) var frostSnapshot: CGImage?
    private(set) var frostSnapshotScale: CGFloat = 0
    /// The last frost pass drew this page into its sample.
    var sampled = false
    private var snapshotting = false
    private var snapshotSum = 0
    /// Snapshots taken, how many came back changed, and their time (the control channel's `webislands`).
    private(set) var snapshotsTaken = 0, snapshotsChanged = 0, snapshotMs = 0.0

    /// A frost samples the page: keep its picture fresh. One snapshot at a time, the next
    /// due a thirtieth of a second later — a page seen through a blur moves smoothly at
    /// that — and a tenth of a second once two in a row come back unchanged, for
    /// as long as the last frost pass sampled the page, so a page that changes on its own
    /// is seen without a commit of Declare's. A changed picture samples the frosts again.
    func wantSnapshot(for tree: LayerTree, of need: CGRect) {
        self.tree = tree
        // the snapshot covers what the frost samples, with a margin a scroll takes a few
        // frames to cross; a sample past what the last one covered is taken again at once
        if !snapshotRect.contains(need) || tree.frostCanvasScale != frostSnapshotScale {
            snapshotRect = need.insetBy(dx: -96, dy: -96).intersection(CGRect(origin: .zero, size: web.bounds.size))
            unchanged = 0
            if !snapshotting { schedule(after: 0) }
            return
        }
        if !snapshotting { schedule(after: 0) }
    }
    /// The part of the page the next snapshot takes, in its own space.
    private var snapshotRect = CGRect.null
    /// The part of the page `frostSnapshot` shows.
    private(set) var frostSnapshotRect = CGRect.zero

    private weak var tree: LayerTree?
    private var pollPending = false
    /// Snapshots in a row that came back as the last one.
    private var unchanged = 0

    private func schedule(after delay: Double) {
        guard !pollPending else { return }
        pollPending = true
        let t = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
            guard let self else { return }
            self.pollPending = false
            guard self.sampled, !self.snapshotting, !self.container.isHidden, self.web.bounds.width >= 1 else { return }
            self.take()
        }
        RunLoop.main.add(t, forMode: .common)
    }

    private func take() {
        snapshotting = true
        let t0 = CACurrentMediaTime()
        let cfg = WKSnapshotConfiguration()
        cfg.afterScreenUpdates = false
        let rect = snapshotRect.isNull || snapshotRect.isEmpty ? CGRect(origin: .zero, size: web.bounds.size) : snapshotRect
        cfg.rect = rect
        // in points, which the image comes back at the screen's scale
        let k = tree?.frostCanvasScale ?? 0.5, bs = web.window?.backingScaleFactor ?? 2
        cfg.snapshotWidth = NSNumber(value: Double(max(1, rect.width * k / bs)))
        web.takeSnapshot(with: cfg) { [weak self] img, _ in
            guard let self else { return }
            self.snapshotsTaken += 1
            self.snapshotMs += (CACurrentMediaTime() - t0) * 1000
            guard let src = img?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
                self.snapshotting = false
                self.schedule(after: 0.1)
                return
            }
            // off the main thread: into the frost canvas's own space once, rather than on every
            // pass that draws it, and a hash of every fourth row, enough to tell a page that
            // changed under a blur
            WebIsland.prepare.async {
                let made = WebIsland.converted(src)
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.snapshotting = false
                    guard let (cg, sum) = made else { self.schedule(after: 0.1); return }
                    let changed = sum != self.snapshotSum || self.frostSnapshot == nil
                    if changed || rect != self.frostSnapshotRect || k != self.frostSnapshotScale, let tree = self.tree {
                        self.snapshotSum = sum
                        self.frostSnapshot = cg
                        self.frostSnapshotRect = rect
                        self.frostSnapshotScale = k
                        self.snapshotsChanged += 1
                        tree.frostEpoch &+= 1
                        tree.frostSoon()
                    }
                    self.unchanged = changed ? 0 : self.unchanged + 1
                    self.schedule(after: self.unchanged < 2 ? 1.0 / 30 : 0.1)
                }
            }
        }
    }

    private static let prepare = DispatchQueue(label: "declare.web-snapshot", qos: .userInitiated)

    /// A snapshot in sRGB, and the hash that tells it from the last one.
    private static func converted(_ src: CGImage) -> (CGImage, Int)? {
        guard let cs = CGColorSpace(name: CGColorSpace.sRGB),
              let bc = CGContext(data: nil, width: src.width, height: src.height, bitsPerComponent: 8, bytesPerRow: 0,
                                 space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue),
              let data = bc.data else { return nil }
        bc.interpolationQuality = .none
        bc.draw(src, in: CGRect(x: 0, y: 0, width: src.width, height: src.height))
        var h = Hasher()
        let row = bc.bytesPerRow
        var y = 0
        while y < src.height { h.combine(bytes: UnsafeRawBufferPointer(start: data + y * row, count: row)); y += 4 }
        guard let img = bc.makeImage() else { return nil }
        return (img, h.finalize())
    }

    // ── runtime → page ──────────────────────────────────────────────────────

    /// A message from the island's link (mac-boot.js linkPage).
    func fromRuntime(_ json: String) {
        guard let d = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              let k = d["k"] as? String else { return }
        switch k {
        case "provides": providesMsg = json
        case "provided": if let n = d["name"] as? String { provided[n] = json }
        case "linked":
            linked = true
            if helloPending { helloPending = false; bringUp() }
            return
        case "post" where !ready:
            early.append(json)
            return
        default: break
        }
        if ready { deliver(json) }
    }

    private func deliver(_ json: String) {
        web.evaluateJavaScript("window.__declareIslandReceive && __declareIslandReceive(\(json))", completionHandler: nil)
    }

    /// A document said hello before the link was complete.
    private var helloPending = false

    /// Bring a document that has said hello up to date: what the island provides, then
    /// ready (the handle resolves), then any posts that were waiting for it.
    private func bringUp() {
        if let p = providesMsg { deliver(p) }
        for m in provided.values { deliver(m) }
        deliver(#"{"k":"ready"}"#)
        ready = true
        for m in early { deliver(m) }
        early.removeAll()
    }

    // ── page → runtime ──────────────────────────────────────────────────────

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let json = message.body as? String,
              let d = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              let k = d["k"] as? String else { return }
        if k == "hello" {
            ready = false
            if linked { bringUp() } else { helloPending = true }
            return
        }
        bridge.call("__declareWebMessage", [id, json])
        bridge.needsFrame()
    }

    /// WKUserContentController keeps its handlers strongly; this keeps the island weakly.
    /// A module on disk, and what it imports, served to its page under a scheme of the host's
    /// own: a page whose origin is `file:` may not import modules at all, so the shell page,
    /// the module and its imports share this origin instead. Only files under the module's
    /// folder are served.
    private final class IslandFiles: NSObject, WKURLSchemeHandler {
        static let scheme = "declare-island"
        private let root: URL
        init(root: URL) { self.root = root.standardizedFileURL.resolvingSymlinksInPath() }

        /// The address a file under the root is served at.
        func url(for file: URL) -> URL {
            var c = URLComponents()
            c.scheme = Self.scheme
            c.host = "local"
            c.path = file.standardizedFileURL.resolvingSymlinksInPath().path
            return c.url ?? file
        }

        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            guard let u = task.request.url else { return }
            let file = URL(fileURLWithPath: u.path).standardizedFileURL.resolvingSymlinksInPath()
            guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
                task.didReceive(HTTPURLResponse(url: u, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!)
                task.didFinish()
                return
            }
            let type = UTType(filenameExtension: file.pathExtension)
            let mime = file.pathExtension == "js" || file.pathExtension == "mjs" ? "text/javascript"
                : type?.preferredMIMEType ?? "application/octet-stream"
            task.didReceive(HTTPURLResponse(url: u, statusCode: 200, httpVersion: "HTTP/1.1",
                                            headerFields: ["Content-Type": mime, "Content-Length": String(data.count)])!)
            task.didReceive(data)
            task.didFinish()
        }
        func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
    }

    private final class WeakHandler: NSObject, WKScriptMessageHandler {
        weak var target: WebIsland?
        init(_ t: WebIsland) { target = t }
        func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
            target?.userContentController(ucc, didReceive: message)
        }
    }

    // ── the page's half ─────────────────────────────────────────────────────

    /// The handle, built in every document the web view loads.
    private static let client = #"""
    (() => {
      const up = (m) => window.webkit.messageHandlers.declareIsland.postMessage(JSON.stringify(m));
      let names = [];
      const provided = new Map(), watchers = new Map(), postCbs = [];
      let resolveReady;
      const isReady = new Promise((r) => { resolveReady = r; });
      const handle = {
        provides: () => names.slice(),
        hostProvided: (n) => provided.get(n),
        watchProvided: (n, cb) => {
          let s = watchers.get(n);
          if (!s) watchers.set(n, s = new Set());
          s.add(cb);
          cb(provided.get(n));
          return () => s.delete(cb);
        },
        expose: (n, v) => up({ k: "expose", name: n, value: v }),
        post: (topic, payload) => up({ k: "post", topic, payload }),
        onPost: (cb) => { postCbs.push(cb); return () => { const i = postCbs.indexOf(cb); if (i >= 0) postCbs.splice(i, 1); }; },
      };
      window.__declareIslandReceive = (m) => {
        if (m.k === "provides") names = m.names;
        else if (m.k === "provided") {
          provided.set(m.name, m.value);
          for (const cb of [...(watchers.get(m.name) ?? [])]) cb(m.value);
        }
        else if (m.k === "post") for (const cb of postCbs.slice()) cb({ topic: m.topic, payload: m.payload });
        else if (m.k === "ready") resolveReady(handle);
      };
      window.declareIsland = () => isReady;
      up({ k: "hello" });
    })();
    """#

    /// The page a module is mounted in: one box filling the view, the handle on it, and
    /// the module's export called with it once the handle is up to date.
    private static func shell(module: URL, export: String) -> String {
        let src = String(data: try! JSONSerialization.data(withJSONObject: [module.absoluteString, export], options: [.fragmentsAllowed]), encoding: .utf8)!
        return """
        <!doctype html><html><head><meta charset="utf-8">
        <style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}#box{position:absolute;inset:0}</style>
        </head><body><div id="box"></div><script type="module">
        const [url, name] = \(src);
        const box = document.getElementById("box");
        box.__declareIsland = await window.declareIsland();
        const m = await import(url);
        (m[name] ?? m.default)(box, box.__declareIsland);
        </script></body></html>
        """
    }
}
