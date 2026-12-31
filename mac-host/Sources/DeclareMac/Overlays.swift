// Overlays — the two places where AppKit's own controls are the right answer.
//
// native-host.md §4 rules these as first-class, not workarounds: text INPUT and
// text SELECTION must be the platform's, because caret behavior, IME, and
// selection feel are exactly what a native app is judged on. So a `TextInput`
// is a real NSTextField/NSTextView, and a selectable rich-text flow is a real
// NSTextView — each glued to its surface's box every frame, the same overlay
// pattern the canvas renderer already uses on the web.

import AppKit

/// A rich-text flow: laid out by AppKit's text system, selectable natively,
/// and reporting its flowed height back so the runtime can size the view.
/// Bitmaps for INLINE IMAGES in rich flows (CommonMark `![alt](src)`), keyed by
/// src: one load per URL, shared by every flow that shows it. A local source
/// (file:, data:) decodes synchronously so the image is in its first layout; a
/// network one loads on the shared session and calls every waiting flow back to
/// re-lay itself out — the native twin of a DOM <img> load reflowing the page.
enum RichImages {
    enum State { case loaded(CGImage), failed, pending }
    private static var done: [String: State] = [:]
    private static var waiting: [String: [() -> Void]] = [:]

    static func image(_ src: String, for access: FileAccess, onLoad: @escaping () -> Void) -> State {
        // (asked before what every window shares)
        guard access.mayRead(src) else { return .failed }
        if let s = done[src] { return s }
        if waiting[src] != nil { waiting[src]!.append(onLoad); return .pending }
        guard let url = URL(string: src), url.scheme != nil else { done[src] = .failed; return .failed }
        if url.isFileURL || url.scheme == "data" {
            let s: State = Bridge.decode(try? Data(contentsOf: url)).map { .loaded($0) } ?? .failed
            done[src] = s
            return s
        }
        waiting[src] = [onLoad]
        Bridge.net.dataTask(with: url) { data, _, _ in
            let cg = Bridge.decode(data)
            DispatchQueue.main.async {
                done[src] = cg.map { .loaded($0) } ?? .failed
                for cb in waiting.removeValue(forKey: src) ?? [] { cb() }
            }
        }.resume()
        return .pending
    }
}

final class RichOverlay: NSObject, NSTextViewDelegate, NSLayoutManagerDelegate {
    private let id: Int
    private unowned let view: DeclareView
    private unowned let bridge: Bridge
    /// The layout engine. An NSTextView is kept because its layout manager,
    /// text container and storage are exactly what measured the flow before —
    /// keeping them keeps every baseline where it already is. It is NEVER added
    /// to the view hierarchy: an AppKit subview always draws above the whole
    /// CALayer tree, so a note behind a window still showed its text on top.
    private let text = NSTextView()
    /// What actually renders: a layer in the node's own stack, so z-order,
    /// clipping and scrolling are the layer tree's job, as for any other paint.
    let contentLayer = CALayer()
    private var lastHeight: CGFloat = -1
    private var flowWidth: CGFloat = 0
    /// The slice of the flow currently rastered into `contentLayer`, in the
    /// flow's own top-down coordinates.
    ///
    /// A flow is not always small enough to be one bitmap. The Viewer's Source
    /// pane is 2725 lines — 43860pt, which at 2x is 87720px tall, and 522 MB as
    /// a single buffer. Rastering the whole thing is not just slow, it is
    /// impossible, and the guard in `redraw()` that refuses it left the pane
    /// BLANK. So the layer carries only the visible band plus a margin and is
    /// re-rastered as it scrolls, which is what a browser does with the same
    /// document. `lastHeight` stays the FULL flowed height: that is the number
    /// the runtime sizes the view from, and the geometry every hit and every
    /// selection index is computed in.
    private var bandTop: CGFloat = 0
    private var bandH: CGFloat = 0
    /// The band the CONTENT LAYER's current bitmap actually represents — which
    /// lags `bandTop`/`bandH` (the WANTED band) while an off-thread raster is in
    /// flight. `placeBand` positions from these, so the visible bitmap never jumps
    /// to a new band's coordinates before its pixels have arrived.
    private var displayedBandTop: CGFloat = 0
    private var displayedBandH: CGFloat = 0
    /// How far glyphs reach past their line boxes (a `lineHeight` tighter than
    /// a face — the DOM paints that ink outside the box). The band's bitmap
    /// covers this much above and below, or a descender or a figure top is cut
    /// at the flow's edge. Measured per content in `set`.
    private(set) var inkBleed: CGFloat = 0
    private var displayedBleed: CGFloat = 0
    /// The last box this flow was placed in — the band math needs it when a
    /// scroll asks for a new slice without a re-place.
    private var lastBox: CGSize = .zero
    private(set) var selectable = false
    /// The live selection, in character indices over the flow's storage.
    private var selRange = NSRange(location: 0, length: 0)
    private var selAnchor: Int = 0
    private var scale: CGFloat = 2

    init(id: Int, view: DeclareView, bridge: Bridge) {
        self.id = id; self.view = view; self.bridge = bridge
        super.init()
        text.isEditable = false
        text.isRichText = true
        text.drawsBackground = false
        text.textContainerInset = .zero
        text.textContainer?.lineFragmentPadding = 0
        text.delegate = self
        text.layoutManager?.delegate = self
        text.linkTextAttributes = [.cursor: NSCursor.pointingHand]
        contentLayer.anchorPoint = .zero
        contentLayer.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
    }

    /// The last content this flow was given, and at what width — so a re-set
    /// that changes neither can be answered from the cache.
    private var lastJSON: String = ""
    private var lastWidth: CGFloat = -1
    /// The faces there were when it was laid out: one landing since means laying it out again.
    private var laidFonts = -1
    /// WIDTH ONLY — the `setRichWidth` seam. An all-`pre` flow cannot re-wrap,
    /// so a width change alters nothing about its lines or its height; what it
    /// MUST still do is adopt the width, because the host box bounds the pre's
    /// native horizontal scroller and a box stuck at its boot-time width clips
    /// the flow to nothing. (On the DOM backend that same absence rendered the
    /// Viewer's Source tab blank.) No blocks cross the bridge for this.
    func adoptWidth(_ width: CGFloat) {
        let w = max(1, width)
        guard w != flowWidth else { return }
        if widthShapes || wraps {
            if let style = lastStyle { let was = tcLines; lastWidth = -1; _ = set(blocks: nodes, selectable: selectable, width: width, style: style, json: lastJSON); if was > 0 { _ = clamp(lines: was) } }
            redraw()
            return
        }
        flowWidth = w
        text.frame = CGRect(x: 0, y: 0, width: w, height: max(1, lastHeight))
        text.textContainer?.containerSize = NSSize(width: w, height: .greatestFiniteMagnitude)
        lastWidth = width
        // The rastered band is as wide as the flow; leaving it behind would clip
        // the newly revealed columns to the old width.
        contentLayer.bounds = CGRect(x: 0, y: 0, width: w, height: contentLayer.bounds.height)
        redraw()
    }

    private var tcLines: Int { text.textContainer?.maximumNumberOfLines ?? 0 }

    /// LINE CLAMP (`RichText.maxLines`), applied by the engine that wrapped the
    /// text. `lines` is how many of THIS flow's lines may show; 0 lifts it, so a
    /// re-render never inherits the last clamp. TextKit breaks the lines and
    /// keeps that many; the last is ended here with an ellipsis, by the rule all
    /// renderers share (settleShapes). Returns the new height.
    func clamp(lines: Int) -> CGFloat {
        guard let tc = text.textContainer else { return lastHeight }
        let want = max(0, lines)
        if tc.maximumNumberOfLines == want { return lastHeight }
        tc.maximumNumberOfLines = want
        text.frame = CGRect(x: 0, y: 0, width: flowWidth, height: 10_000)
        let h = settleShapes()
        lastHeight = h
        text.frame = CGRect(x: 0, y: 0, width: flowWidth, height: max(1, h))
        bandDirty = true
        redraw()
        return h
    }

    /// Can this re-set be answered without parsing the JSON at all? The parse
    /// itself was 4.3 MB per resize drag, so the check has to come first.
    func cachedHeight(json: String, width: CGFloat, selectable: Bool) -> CGFloat? {
        guard !json.isEmpty, json == lastJSON, selectable == self.selectable, lastHeight > 0, laidFonts == TextEngine.fontGeneration else { return nil }
        if width != lastWidth, widthShapes { return nil }        // (its shapes are placed from the width)
        if width == lastWidth { return lastHeight }
        flowWidth = max(1, width)
        text.textContainer?.containerSize = NSSize(width: flowWidth, height: .greatestFiniteMagnitude)
        lastWidth = width
        // NOTHING WRAPS (every block is a `pre`) — the lines are already final,
        // so only the container needed the new width.
        if !wraps {
            text.frame = CGRect(x: 0, y: 0, width: flowWidth, height: max(1, lastHeight))
            return lastHeight
        }
        // IT WRAPS, BUT THE TEXT IS IDENTICAL — only the measure changed. Re-wrap
        // the attributed string ALREADY in the storage instead of returning nil
        // and making the caller parse the JSON and rebuild every run from
        // scratch. A resize changes the width sixty times a second and the
        // content not at all, so the rebuild was pure waste: on a real document
        // it was 878ms of the 2466ms a drag spent in richLayout, against 383ms
        // for the layout that a re-wrap genuinely needs.
        text.frame = CGRect(x: 0, y: 0, width: flowWidth, height: 10_000)
        let __e0 = RichStats.on ? CFAbsoluteTimeGetCurrent() : 0
        let h = settleShapes()
        if RichStats.on { RichStats.ensureMs += (CFAbsoluteTimeGetCurrent() - __e0) * 1000 }
        lastHeight = h
        // ⚠ MARK the slice stale; do NOT zero it. `place()` runs during the JS
        // settle and calls `placeBand`, which sizes the layer from `bandH` — so
        // zeroing here collapsed the layer to nothing, and because the raster is
        // deferred to the end of the frame, a frame could be DISPLAYED blank in
        // between. That is the blinking. Holding the previous bitmap for that one
        // frame shows very slightly stale wrapping instead of nothing.
        bandDirty = true
        return h
    }

    /// Does any block in this flow WRAP? A `pre` never does — its lines are
    /// fixed and it scrolls horizontally — so a width change cannot alter its
    /// layout or its height, and re-laying it out is pure waste.
    private var wraps = true

    // ── A WHOLE DOCUMENT (backend.ts RichNode) ───────────────────────────────
    //
    // One flow holds all of it, so a selection crosses its lists, quotes, code and tables. The text is
    // paragraphs, indented to where each belongs, a table's cells in an NSTextTable. What is not text —
    // a list's markers, a quote's bar, a rule, a code box — is no character of the flow: it is drawn
    // beside it (Box, Marker), at a Mark: a place in the document said as "this far below the text
    // before it", read off the lines once they are laid. Space that no text fills is carried (`pend`)
    // to the next paragraph's space above, or to the end of the document.

    private static let blank = "\u{200B}"
    static func num(_ d: [String: Any], _ k: String) -> CGFloat { CGFloat((d[k] as? NSNumber)?.doubleValue ?? 0) }

    private struct Mark { let chars: Int; let below: CGFloat; let row: Int? }
    private enum Deco {
        case rect(Mark, Mark, x: CGFloat, w: CGFloat, color: CGColor, radius: CGFloat)
        case bar(Mark, Mark, x: CGFloat, w: CGFloat, color: CGColor, boxW: CGFloat, radius: CGFloat)
        case rule(Mark, x: CGFloat, w: CGFloat, color: CGColor)
        case marker(Mark, NSAttributedString, x: CGFloat, w: CGFloat, up: CGFloat)
    }
    /// A box to paint, in the flow's top-down space; `within`: clipped to that rounded box.
    fileprivate struct Box { var rect: CGRect; let color: CGColor; let radius: CGFloat; var within: CGRect? = nil }
    fileprivate struct Marker { let line: CTLine; let x: CGFloat; var y: CGFloat }
    /// Code: lines that do not wrap, in a box they scroll across.
    private final class Code {
        let range: NSRange, x: CGFloat, w: CGFloat
        var lines: [(line: CTLine, start: Int, length: Int, top: CGFloat, bottom: CGFloat, baseline: CGFloat, width: CGFloat)] = []
        var offset: CGFloat = 0, showsBar = false
        var box = CGRect.zero
        init(range: NSRange, x: CGFloat, w: CGFloat) { self.range = range; self.x = x; self.w = w }
        var content: CGFloat { lines.reduce(0) { max($0, $1.width) } }
        var limit: CGFloat { max(0, content - w) }
    }
    private var rtl = false
    /// The table being laid right to left: the sum of its left and right edges.
    private var mirror: CGFloat = 0
    private var pend: CGFloat = 0
    private var lastRow: Int? = nil
    private var decos: [Deco] = []
    private var codes: [Code] = []
    private var slotAt: [(String, Int)] = []
    private var anchorAt: [String: Int] = [:]
    fileprivate var boxes: [Box] = []
    fileprivate var markers: [Marker] = []
    private var nodes: [[String: Any]] = []
    /// Something in it is placed from the flow's width (a rule, a box, a table, a capped column).
    private var widthShapes = false
    /// Cut (`maxLines`): the first character of the last line kept that is not drawn, its place the
    /// ellipsis's; and how far right that line reaches with it. nil: nothing is cut.
    private var cutAt: Int?
    private var cutRight: CGFloat = 0

    private func mark(_ s: NSAttributedString) -> Mark { Mark(chars: s.length, below: pend, row: lastRow) }
    private static func color(_ v: Any?) -> CGColor? { (v as? NSNumber).map { TextEngine.declColor($0).cgColor } }

    /// Lay `nodes` in the column at `x`, `w` wide.
    private func layNodes(_ nodes: [[String: Any]], x: CGFloat, w: CGFloat, into s: NSMutableAttributedString) {
        for n in nodes {
            pend += Self.num(n, "gapBefore")
            var x = x, w = max(0, w)
            if let b = n["box"] as? [String: Any] {
                let cap = Self.num(b, "maxWidth"), room = max(0, w - Self.num(b, "ml") - Self.num(b, "mr"))
                x += Self.num(b, "ml")
                w = cap > 0 ? min(cap, room) : room
                if cap > 0 { widthShapes = true }
                if b["align"] as? String == "center" { x += (room - w) / 2 } else if b["align"] as? String == "right" { x += room - w }
            }
            switch n["tag"] as? String {
            case "direction": rtl = (n["rtl"] as? NSNumber)?.boolValue ?? false
            case "list":
                let indent = Self.num(n, "indent"), column = Self.num(n, "markerBox")
                for (k, it) in (n["items"] as? [[String: Any]] ?? []).enumerated() {
                    if k > 0 { pend += Self.num(n, "itemGap") }
                    if let m = it["marker"] as? [String: Any] {
                        let line = NSMutableAttributedString()
                        let keep = (pend, lastRow, anchorAt); append(rtl && m["align"] as? String == "right" ? m.merging(["align": "left"]) { $1 } : m, gap: 0, x: 0, w: column, cell: nil, code: false, into: line); (pend, lastRow, anchorAt) = keep
                        // its baseline in a line of its own height, as the item's first line has its
                        let f = (line.length > 0 ? line.attribute(.font, at: 0, effectiveRange: nil) as? NSFont : nil) ?? NSFont.systemFont(ofSize: Self.num(m, "fontSize"))
                        let fm = TextEngine.webMetrics(f), tall = (Self.num(m, "fontSize") * Self.num(m, "lineHeight")).rounded()
                        decos.append(.marker(mark(s), line, x: rtl ? x + w - column : x, w: column, up: fm.ascent + ((tall - fm.ascent - fm.descent) / 2).rounded(.down)))
                    }
                    layNodes(it["blocks"] as? [[String: Any]] ?? [], x: rtl ? x : x + indent, w: w - indent, into: s)
                }
            case "quote":
                let top = mark(s), at = decos.count
                layNodes(n["blocks"] as? [[String: Any]] ?? [], x: rtl ? x : x + Self.num(n, "indent"), w: w - Self.num(n, "indent"), into: s)
                if let c = Self.color(n["ruleColor"]) { decos.insert(.rect(top, mark(s), x: rtl ? x + w - Self.num(n, "ruleWidth") : x, w: Self.num(n, "ruleWidth"), color: c, radius: 0), at: at) }
            case "rule":
                widthShapes = true
                if let c = Self.color(n["color"]) { decos.append(.rule(mark(s), x: x, w: w, color: c)) }
                pend += 1
            case "code":
                widthShapes = true
                let pad = Self.num(n, "pad"), left = Self.num(n, "padLeft"), top = mark(s), radius = Self.num(n, "radius")
                pend += pad
                let from = s.length
                let gap = pend; pend = 0
                append(n["block"] as? [String: Any] ?? [:], gap: gap, x: x + left, w: max(0, w - left - pad), cell: nil, code: true, into: s)
                let start = from == 0 ? 0 : from + 1                       // (past the break that ended the text before)
                codes.append(Code(range: NSRange(location: start, length: max(0, s.length - start)), x: x + left, w: max(0, w - left - pad)))
                pend = pad
                let end = mark(s)
                if let c = Self.color(n["fill"]) { decos.append(.rect(top, end, x: x, w: w, color: c, radius: radius)) }
                if let b = n["bar"] as? [String: Any], let c = Self.color(b["color"]) {
                    decos.append(.bar(top, end, x: x, w: Self.num(b, "width"), color: c, boxW: w, radius: radius))
                }
            case "table":
                widthShapes = true
                let header = n["header"] as? [[String: Any]] ?? [], rows = n["rows"] as? [[[String: Any]]] ?? []
                let cols = max(1, header.count), gap = Self.num(n, "gap"), rowGap = Self.num(n, "rowGap")
                let cw = max(1, (w - CGFloat(cols - 1) * gap) / CGFloat(cols))
                let t = NSTextTable()
                t.numberOfColumns = cols
                t.layoutAlgorithm = .fixedLayoutAlgorithm
                t.collapsesBorders = false
                t.setContentWidth(x + w, type: .absoluteValueType)
                func row(_ cells: [[String: Any]], _ r: Int, above: CGFloat) {
                    let from = s.length
                    for c in 0..<cols {
                        let cell = NSTextTableBlock(table: t, startingRow: r, rowSpan: 1, startingColumn: c, columnSpan: 1)
                        cell.setContentWidth(cw, type: .absoluteValueType)
                        if c < cols - 1 { cell.setWidth(gap, type: .absoluteValueType, for: .padding, edge: .maxX) }
                        if c == 0 { cell.setWidth(x, type: .absoluteValueType, for: .padding, edge: .minX) }
                        cell.setWidth(above, type: .absoluteValueType, for: .padding, edge: .minY)
                        cell.verticalAlignment = .topAlignment
                        append(c < cells.count ? cells[c] : [:], gap: 0, x: 0, w: cw, cell: cell, code: false, into: s)
                    }
                    lastRow = from == 0 ? 0 : from + 1
                }
                let above = pend; pend = 0
                mirror = 2 * x + w
                row(header, 0, above: above)
                pend = rowGap
                if let c = Self.color(n["ruleColor"]) { decos.append(.rule(mark(s), x: x, w: w, color: c)) }
                for (k, cells) in rows.enumerated() { row(cells, k + 1, above: k == 0 ? 2 * rowGap + 1 : rowGap) }
                pend = rows.isEmpty ? rowGap + 1 : 0
                continue                                               // (its last row is what the next mark is below)
            default:
                let gap = pend; pend = 0
                append(n, gap: gap, x: x, w: w, cell: nil, code: false, into: s)
            }
        }
    }

    /// One paragraph, heading, cell or run of code, ended off the text before it.
    private func append(_ b: [String: Any], gap: CGFloat, x: CGFloat, w: CGFloat, cell: NSTextTableBlock?, code: Bool, into s: NSMutableAttributedString) {
        guard let style = lastStyle else { return }
        lastRow = nil
            // `lineHeight` is a MULTIPLIER of the block's font size (the DOM
            // backend writes round(fontSize × lineHeight) px) — treating it as
            // points clamps every line to about a pixel and a half.
            let fontSize = CGFloat((b["fontSize"] as? NSNumber)?.doubleValue ?? 13)
            // The line box grows to the TALLEST run (the DOM/canvas content-derived
            // inline box). Clamping to the BLOCK font crushed a big inline span —
            // `<span class='big'>` at 40px in 16px prose — into the block's line:
            // its glyphs clipped and the flow reported a short height. Uniform
            // prose keeps the block box (maxRunSize == fontSize), so nothing moves.
            var maxRunSize = fontSize
            for r in (b["runs"] as? [[String: Any]] ?? []) {
                if let rs = (r["size"] as? NSNumber)?.doubleValue { maxRunSize = max(maxRunSize, CGFloat(rs)) }
            }
            let mult = CGFloat((b["lineHeight"] as? NSNumber)?.doubleValue ?? 0)
            let lineHeight = mult > 0 ? (maxRunSize * mult).rounded() : 0
            if Debug.rich {
                NSLog("[rich-block] id=%d tag=%@ pre=%@ fontSize=%.2f mult=%.3f -> lh=%.1f gap=%.1f",
                      id, (b["tag"] as? String) ?? "-", String(describing: b["pre"] ?? "-"),
                      fontSize, mult, lineHeight, gap)
            }
            let align = b["align"] as? String, w0 = w
            // the block's own font — the strut every line of it starts from
            var strut: [NSNumber]? = nil
            if mult > 0, let fam = b["family"] as? String {
                let w: String = { if let n = b["weight"] as? NSNumber { return String(n.intValue) }
                                  if let t = b["weight"] as? String { return Int(t) != nil ? t : (LayerTree.cssWeights[t.lowercased()] ?? "400") }
                                  return "400" }()
                let bf = TextEngine.nsFont(TextEngine.parse("\(w) \(fontSize)px \(fam)"))
                let box = (fontSize * mult).rounded()
                let bm = TextEngine.webMetrics(bf)
                let up = bm.ascent + ((box - bm.ascent - bm.descent) / 2).rounded(.down)
                strut = [NSNumber(value: Double(up)), NSNumber(value: Double(box - up))]
            }
            let para = NSMutableParagraphStyle()
            para.paragraphSpacingBefore = gap
            let rtl = self.rtl && !code                          // (code reads left to right anywhere)
            para.baseWritingDirection = rtl ? .rightToLeft : .leftToRight
            para.firstLineHeadIndent = x; para.headIndent = x
            para.tailIndent = min(0, x + w - flowWidth)
            // (TextKit counts from the side the text starts at; the column is where it is on the page)
            if rtl { para.firstLineHeadIndent = max(0, flowWidth - x - w); para.headIndent = para.firstLineHeadIndent; para.tailIndent = -x }
            if code { para.lineBreakMode = .byClipping; para.tailIndent = 0 }
            if let cell { para.textBlocks = [cell]; para.firstLineHeadIndent = 0; para.headIndent = 0; para.tailIndent = 0 }
            if lineHeight > 0 { para.minimumLineHeight = lineHeight; para.maximumLineHeight = lineHeight }
            switch align {
            case "center": para.alignment = .center
            case "right": para.alignment = .right
            default: para.alignment = rtl && cell != nil && align == nil ? .right : .left
            }
            if s.length > 0 { s.append(NSAttributedString(string: "\n")) }
            let blockStart = s.length
            for r in (b["runs"] as? [[String: Any]] ?? []) {
                if (r["br"] as? NSNumber)?.boolValue == true { s.append(NSAttributedString(string: "\u{2028}")); continue }
                // An INLINE IMAGE run (`![alt](src)`): an NSTextAttachment sized to
                // its natural aspect capped to the flow width, bottom on the baseline
                // (bounds.origin.y = 0) — the DOM/canvas placement. A pending bitmap
                // occupies nothing until it lands, whereupon RichImages calls
                // reflowForImage; a FAILED load renders the alt text, as the other
                // backends do.
                if let img = r["img"] as? [String: Any], let src = img["src"] as? String {
                    switch RichImages.image(src, for: bridge.files, onLoad: { [weak self] in self?.reflowForImage() }) {
                    case .loaded(let cg):
                        let natW = CGFloat(cg.width), natH = CGFloat(cg.height)
                        let w = min(natW, max(1, w0)), h = natW > 0 ? (natH * w / natW).rounded() : 0
                        let att = NSTextAttachment()
                        att.image = NSImage(cgImage: cg, size: NSSize(width: w, height: h))
                        att.bounds = CGRect(x: 0, y: 0, width: w, height: h)
                        if Debug.rich {
                            NSLog("[rich-image] id=%d %.0fx%.0f (natural %dx%d) src=%@", id, w, h, cg.width, cg.height, String(src.prefix(48)))
                        }
                        let a = NSMutableAttributedString(attachment: att)
                        a.addAttribute(.paragraphStyle, value: para, range: NSRange(location: 0, length: a.length))
                        if let href = img["href"] as? String { a.addAttribute(.link, value: href, range: NSRange(location: 0, length: a.length)) }
                        s.append(a)
                    case .failed:
                        var alt: [NSAttributedString.Key: Any] = [.font: TextEngine.nsFont(TextEngine.parse(style.fontCSS)), .paragraphStyle: para]
                        if let c = style.color { alt[.foregroundColor] = c }
                        s.append(NSAttributedString(string: (img["alt"] as? String) ?? "", attributes: alt))
                    case .pending:
                        break
                    }
                    continue
                }
                // A VIEW IN THE LINE: its room, sat on the line by its own baseline (or its bottom); the
                // view is the program's, placed at the box this reports (facts).
                if let v = r["view"] as? [String: Any], let slot = v["slot"] as? String {
                    let w = Self.num(v, "width"), h = Self.num(v, "height"), up = (v["baseline"] as? NSNumber).map { CGFloat($0.doubleValue) } ?? h
                    let att = NSTextAttachment()
                    att.image = NSImage(size: NSSize(width: max(1, w), height: max(1, h)))
                    att.bounds = CGRect(x: 0, y: up - h, width: w, height: h)
                    slotAt.append((slot, s.length))
                    s.append(NSAttributedString(attachment: att))
                    continue
                }
                guard let t = r["text"] as? String else { continue }
                let size = (r["size"] as? NSNumber)?.doubleValue ?? Double(style.fontCSS.contains("px") ? 13 : 13)
                let weight = r["weight"]
                let weightStr: String = {
                    if let n = weight as? NSNumber { return String(n.intValue) }
                    if let w = weight as? String {
                        if let n = Int(w) { return String(n) }               // `fontWeight = 350`
                        return LayerTree.cssWeights[w.lowercased()] ?? "400"   // every keyword the runtime has (measure.ts cssWeight)
                    }
                    return "400"
                }()
                let italic = (r["italic"] as? NSNumber)?.boolValue ?? false
                let family = r["family"] as? String ?? "system-ui"
                let css = "\(italic ? "italic " : "")\(weightStr) \(size)px \(family)"
                var attrs: [NSAttributedString.Key: Any] = [
                    .font: TextEngine.nsFont(TextEngine.parse(css)),
                    .paragraphStyle: para,
                ]
                if lineHeight > 0 && para.maximumLineHeight > 0 {
                    attrs[RichOverlay.leadKey] = Double(mult)
                    attrs[RichOverlay.baseFontKey] = attrs[.font]
                    if let strut { attrs[RichOverlay.strutKey] = strut }
                    if let f = attrs[.font] as? NSFont {
                        let m = TextEngine.webMetrics(f)
                        inkBleed = max(inkBleed, ceil(max(0, (m.ascent + m.descent - CGFloat(size) * mult) / 2)) + 1)
                    }
                }
                if let c = r["color"] as? NSNumber {
                    // declColor knows the alpha encoding; decoding the number raw
                    // shifted every channel of a translucent run and dropped alpha.
                    attrs[.foregroundColor] = TextEngine.declColor(c)
                } else if let c = style.color {
                    attrs[.foregroundColor] = c
                }
                if let tr = (r["tracking"] as? NSNumber)?.doubleValue, tr != 0 { attrs[.kern] = tr }
                // a declared face with no bold is emboldened, as the browser does
                // (an outline, below, takes the stroke over)
                if TextEngine.syntheticBold(TextEngine.parse(css)) {
                    attrs[.strokeWidth] = TextEngine.fakeBoldStroke(size: Double(size))
                    attrs[.strokeColor] = attrs[.foregroundColor]
                }
                if Debug.rich {
                    NSLog("[rich-run] id=%d css=%@ tracking=%@ keys=%@", id, css,
                          String(describing: r["tracking"] ?? "ABSENT"),
                          r.keys.sorted().joined(separator: ","))
                }
                if (r["strike"] as? NSNumber)?.boolValue == true { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                if (r["underline"] as? NSNumber)?.boolValue == true { attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue }
                // The paint treatments — the canvas/DOM span vocabulary, now native.
                if let sh = r["shadow"] as? [String: Any] {
                    let ns = NSShadow()
                    ns.shadowOffset = NSSize(width: (sh["dx"] as? NSNumber)?.doubleValue ?? 0,
                                             height: -((sh["dy"] as? NSNumber)?.doubleValue ?? 0)) // y-down → AppKit y-up
                    ns.shadowBlurRadius = (sh["blur"] as? NSNumber)?.doubleValue ?? 0
                    if let c = sh["color"] as? NSNumber { ns.shadowColor = TextEngine.declColor(c) }
                    attrs[.shadow] = ns
                }
                if let o = r["outline"] as? [String: Any], let w = (o["width"] as? NSNumber)?.doubleValue, w > 0 {
                    // AppKit's negative strokeWidth strokes CENTERED on the glyph
                    // path, over the fill; the visible band is the whole width. CSS
                    // `-webkit-text-stroke` with `paint-order: stroke` shows only the
                    // OUTER half (the fill covers the inner). Halve the width so the
                    // visible red matches the DOM's.
                    attrs[.strokeWidth] = -(w / 2 / size * 100)
                    if let c = o["color"] as? NSNumber { attrs[.strokeColor] = TextEngine.declColor(c) }
                }
                if (r["smallCaps"] as? NSNumber)?.boolValue == true, let f = attrs[.font] as? NSFont {
                    attrs[.font] = TextEngine.smallCaps(f)
                }
                // A gradient textFill (the `brand`/`big` spans): NSLayoutManager has
                // no gradient foreground, so paint the glyphs opaque white here and
                // replace that white with the ramp in redraw() (clipped per run).
                if let fillDict = r["fill"] as? [String: Any], let grad = RichOverlay.richGradient(fillDict) {
                    attrs[.foregroundColor] = NSColor.white
                    attrs[RichOverlay.gradKey] = grad
                    gradientRuns += 1
                } else if let solid = r["fill"] as? NSNumber {
                    attrs[.foregroundColor] = TextEngine.declColor(solid)   // a solid fill is just that colour
                }
                if let href = r["href"] as? String { attrs[.link] = href }
                s.append(NSAttributedString(string: TextEngine.transform(t, r["transform"] as? String), attributes: attrs))
            }
            // (a block with nothing in it still holds its line)
            if s.length == blockStart {
                let css = "400 \(fontSize)px \((b["family"] as? String) ?? "system-ui")"
                s.append(NSAttributedString(string: Self.blank, attributes: [.font: TextEngine.nsFont(TextEngine.parse(css))]))
            }
            let whole = NSRange(location: blockStart, length: s.length - blockStart)
            s.addAttribute(.paragraphStyle, value: para, range: whole)
            if rtl, cell != nil { s.addAttribute(RichOverlay.mirrorKey, value: Double(mirror), range: whole) }
            if mult > 0 {
                s.enumerateAttribute(.attachment, in: whole) { v, r, _ in if v != nil { s.addAttribute(RichOverlay.leadKey, value: Double(mult), range: r) } }
                if let strut { s.addAttribute(RichOverlay.strutKey, value: strut, range: whole) }
            }
            // the space above is the block's, not each of its lines' (code's lines are paragraphs)
            let first = (s.string as NSString).range(of: "\n", range: whole)
            if first.location != NSNotFound, NSMaxRange(first) < s.length {
                let rest = para.mutableCopy() as! NSMutableParagraphStyle
                rest.paragraphSpacingBefore = 0
                s.addAttribute(.paragraphStyle, value: rest, range: NSRange(location: NSMaxRange(first), length: s.length - NSMaxRange(first)))
            }
            if let slug = b["anchor"] as? String { anchorAt[slug] = blockStart }
            }

    // ── what the laid-out flow says ──

    /// A line's box: its top under the paragraph's own space above, and its bottom.
    private func line(at char: Int) -> (top: CGFloat, bottom: CGFloat, baseline: CGFloat, left: CGFloat)? {
        guard let lm = text.layoutManager, let tc = text.textContainer, let ts = text.textStorage, char >= 0, char < ts.length else { return nil }
        let g = lm.glyphIndexForCharacter(at: char)
        guard g < NSMaxRange(lm.glyphRange(for: tc)) else { return nil }
        let r = lm.lineFragmentRect(forGlyphAt: g, effectiveRange: nil), used = lm.lineFragmentUsedRect(forGlyphAt: g, effectiveRange: nil)
        // (the baseline is the line's own: an attachment's glyph is put where its box is, not on it)
        return (r.maxY - used.height, r.maxY, r.maxY - lm.typesetter.baselineOffset(in: lm, glyphIndex: g), r.minX)
    }
    /// Where a Mark is; nil past where the flow was cut.
    private func y(_ m: Mark) -> CGFloat? {
        if m.chars == 0 { return m.below }
        guard var low = line(at: m.chars - 1)?.bottom else { return nil }
        // (below a table's row: below its tallest cell)
        if let from = m.row, let lm = text.layoutManager {
            lm.enumerateLineFragments(forGlyphRange: lm.glyphRange(forCharacterRange: NSRange(location: from, length: m.chars - from), actualCharacterRange: nil)) { r, _, _, _, _ in low = max(low, r.maxY) }
        }
        return low + m.below
    }

    private static func ctLine(_ a: NSAttributedString) -> CTLine {
        let m = NSMutableAttributedString(attributedString: a), full = NSRange(location: 0, length: m.length)
        m.enumerateAttribute(.foregroundColor, in: full) { v, r, _ in
            if let c = v as? NSColor { m.addAttribute(NSAttributedString.Key(kCTForegroundColorAttributeName as String), value: c.cgColor, range: r) }
        }
        m.enumerateAttribute(.font, in: full) { v, r, _ in
            if let f = v as? NSFont { m.addAttribute(NSAttributedString.Key(kCTFontAttributeName as String), value: f, range: r) }
        }
        return CTLineCreateWithAttributedString(m as CFAttributedString)
    }

    /// The flow is laid out: its height, and where all that is drawn beside the text goes.
    private func settleShapes() -> CGFloat {
        guard let lm = text.layoutManager, let tc = text.textContainer, let ts = text.textStorage else { return lastHeight }
        lm.ensureLayout(for: tc)
        let end = Mark(chars: ts.length, below: pend, row: lastRow)
        let height = ts.length == 0 ? pend : (y(end) ?? lm.usedRect(for: tc).maxY)
        boxes = []; markers = []
        for d in decos {
            switch d {
            case let .rect(a, b, x, w, color, radius):
                guard let top = y(a), top < height else { continue }
                boxes.append(Box(rect: CGRect(x: x, y: top, width: w, height: max(1, (y(b) ?? height) - top)), color: color, radius: radius))
            case let .bar(a, b, x, w, color, boxW, radius):
                guard let top = y(a), top < height else { continue }
                let box = CGRect(x: x, y: top, width: boxW, height: max(1, (y(b) ?? height) - top))
                boxes.append(Box(rect: CGRect(x: x, y: top, width: w, height: box.height), color: color, radius: radius, within: box))
            case let .rule(a, x, w, color):
                guard let top = y(a), top < height else { continue }
                boxes.append(Box(rect: CGRect(x: x, y: top, width: w, height: 1), color: color, radius: 0))
            case let .marker(a, t, x, w, up):
                guard let top = y(a), top < height else { continue }
                let l = Self.ctLine(t), lw = CGFloat(CTLineGetTypographicBounds(l, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(l))
                let align = (t.length > 0 ? t.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle : nil)?.alignment ?? .left
                markers.append(Marker(line: l, x: align == .right ? x + w - lw : align == .center ? x + (w - lw) / 2 : x, y: top + up))
            }
        }
        // more follows the last line kept: it ends with an ellipsis, as measure.ts `ellipsize` ends it —
        // whole words dropped until it fits, characters where one word alone is too long
        let shown = lm.glyphRange(for: tc)
        cutAt = nil; cutRight = 0
        if tc.maximumNumberOfLines > 0, shown.length > 0, NSMaxRange(shown) < lm.numberOfGlyphs {
            let str = ts.string as NSString, last = lm.characterRange(forGlyphRange: shown, actualGlyphRange: nil)
            var from = NSRange()
            let room = lm.lineFragmentRect(forGlyphAt: NSMaxRange(shown) - 1, effectiveRange: &from)
            let start = lm.characterRange(forGlyphRange: from, actualGlyphRange: nil).location
            func trimmed(_ e: Int) -> Int { var e = e; while e > start, [9, 10, 32, 0x2028].contains(str.character(at: e - 1)) { e -= 1 }; return e }
            var end = trimmed(NSMaxRange(last))
            let inCode = codes.contains { NSLocationInRange(start, $0.range) }        // (its lines are drawn whole)
            while end > start, let l = line(at: end - 1) {
                var at = ts.attributes(at: end - 1, effectiveRange: nil); at[.link] = nil; at[.underlineStyle] = nil; at[.attachment] = nil
                let para = at[.paragraphStyle] as? NSParagraphStyle, rtl = para?.baseWritingDirection == .rightToLeft, inset = min(0, para?.tailIndent ?? 0)
                let dots = Self.ctLine(NSAttributedString(string: "\u{2026}", attributes: at)), w = CGFloat(CTLineGetTypographicBounds(dots, nil, nil, nil))
                // the far edge of what is kept: where the glyph after it starts, or the line's own end
                let used = lm.lineFragmentUsedRect(forGlyphAt: from.location, effectiveRange: nil), next = lm.glyphIndexForCharacter(at: end)
                let edge = rtl ? room.minX + lm.location(forGlyphAt: lm.glyphIndexForCharacter(at: end - 1)).x
                    : next < NSMaxRange(from) ? room.minX + lm.location(forGlyphAt: next).x : used.maxX
                let x = rtl ? edge - w : edge
                if rtl ? x >= room.minX - inset - 0.5 : x + w <= room.maxX + inset + 0.5 {
                    markers.append(Marker(line: dots, x: x, y: l.baseline))
                    cutAt = end; cutRight = rtl ? used.maxX : x + w
                    break
                }
                if inCode { break }
                let space = str.range(of: " ", options: .backwards, range: NSRange(location: start, length: end - start))
                end = trimmed(space.location != NSNotFound && space.location > start ? space.location : str.rangeOfComposedCharacterSequence(at: end - 1).location)
            }
        }
        for c in codes {
            c.lines = []
            let str = ts.string as NSString
            var at = c.range.location
            while at < NSMaxRange(c.range) {
                var next = 0, stop = 0
                str.getLineStart(nil, end: &next, contentsEnd: &stop, for: NSRange(location: at, length: 0))
                stop = min(stop, NSMaxRange(c.range)); next = min(max(next, at + 1), NSMaxRange(c.range))
                guard let l = line(at: at) else { break }
                let ct = Self.ctLine(ts.attributedSubstring(from: NSRange(location: at, length: stop - at)))
                c.lines.append((ct, at, stop - at, l.top, l.bottom, l.baseline, CGFloat(CTLineGetTypographicBounds(ct, nil, nil, nil))))
                at = next
            }
            c.offset = min(c.offset, c.limit)
            if let a = c.lines.first, let b = c.lines.last { c.box = CGRect(x: c.x, y: a.top, width: c.w, height: b.bottom - a.top) } else { c.box = .zero }
        }
        return ceil(height)
    }

    /// What the runtime asks of the flow: [its height, its first line's baseline (-1: none), its widest
    /// line's right edge, its inline views' boxes as JSON ("" where it has none)].
    func facts() -> [Any] {
        guard let lm = text.layoutManager, let tc = text.textContainer, let ts = text.textStorage else { return [0, -1, 0, ""] }
        var widest: CGFloat = 0
        lm.enumerateLineFragments(forGlyphRange: lm.glyphRange(for: tc)) { r, used, _, g, _ in
            if let c = self.cutAt, NSLocationInRange(max(0, c - 1), lm.characterRange(forGlyphRange: g, actualGlyphRange: nil)) { return }     // (cutRight)
            let last = lm.location(forGlyphAt: g.location).x
            widest = max(widest, max(used.maxX, r.minX + last))
        }
        for c in codes { widest = max(widest, c.x + c.w) }
        widest = max(widest, cutRight)
        var slots: [String: [String: Double]] = [:]
        for (key, at) in slotAt {
            guard let l = line(at: at), let b = (ts.attribute(.attachment, at: at, effectiveRange: nil) as? NSTextAttachment)?.bounds else { continue }
            let x = l.left + lm.location(forGlyphAt: lm.glyphIndexForCharacter(at: at)).x
            slots[key] = ["x": Double(x), "y": Double(l.baseline - b.maxY), "width": Double(b.width), "height": Double(b.height)]
        }
        let json = slots.isEmpty ? "" : (try? JSONSerialization.data(withJSONObject: slots)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        return [Double(max(0, lastHeight)), line(at: 0).map { Double($0.baseline) } ?? -1, Double(widest), json]
    }
    /// How far down a heading is, by its slug; nil when the flow has none.
    func anchorTop(_ slug: String) -> CGFloat? { anchorAt[slug].flatMap { line(at: min($0, max(0, (text.textStorage?.length ?? 1) - 1)))?.top } }

    // ── what is drawn beside the text ──

    fileprivate static func paint(_ boxes: [Box], _ cg: CGContext, dy: CGFloat) {
        for b in boxes {
            cg.saveGState()
            if let w = b.within { cg.addPath(CGPath(roundedRect: w.offsetBy(dx: 0, dy: dy), cornerWidth: min(b.radius, w.width / 2, w.height / 2), cornerHeight: min(b.radius, w.width / 2, w.height / 2), transform: nil)); cg.clip() }
            cg.setFillColor(b.color)
            let r = b.rect.offsetBy(dx: 0, dy: dy)
            if b.radius > 0, b.within == nil {
                let k = min(b.radius, r.width / 2, r.height / 2)
                cg.addPath(CGPath(roundedRect: r, cornerWidth: k, cornerHeight: k, transform: nil)); cg.fillPath()
            } else { cg.fill(r) }
            cg.restoreGState()
        }
    }
    /// Lines of code and markers as drawn: `clip`, the box a line of code shows in.
    fileprivate struct Beside { let line: CTLine; let x: CGFloat; let y: CGFloat; let clip: CGRect? }
    private func beside(top: CGFloat, bottom: CGFloat) -> [Beside] {
        var out = markers.filter { $0.y > top - 60 && $0.y < bottom + 60 }.map { Beside(line: $0.line, x: $0.x, y: $0.y, clip: nil) }
        for c in codes { for l in c.lines where l.bottom > top && l.top < bottom {
            out.append(Beside(line: l.line, x: c.x - c.offset, y: l.baseline, clip: c.box.insetBy(dx: 0, dy: -inkBleed)))
        } }
        return out
    }
    fileprivate static func paint(_ lines: [Beside], _ cg: CGContext, dy: CGFloat) {
        for l in lines {
            cg.saveGState()
            if let c = l.clip { cg.clip(to: c.offsetBy(dx: 0, dy: dy)) }
            cg.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
            cg.textPosition = CGPoint(x: l.x, y: l.y + dy)
            CTLineDraw(l.line, cg)
            cg.restoreGState()
        }
    }
    /// The bars of the code being scrolled.
    private func bars() -> [Box] {
        codes.filter { $0.showsBar && $0.limit > 0 }.map { c in
            let track = c.w, len = max(24, track * c.w / c.content)
            return Box(rect: CGRect(x: c.x + (track - len) * c.offset / c.limit, y: c.box.maxY + 3, width: len, height: 5), color: NSColor(white: 0.5, alpha: 0.6).cgColor, radius: 2.5)
        }
    }
    /// The glyphs of `r` that are not code's: the layout manager's to draw.
    private func prose(_ r: NSRange) -> [NSRange] {
        guard let lm = text.layoutManager else { return [r] }
        var r = r
        if let c = cutAt { r.length = max(0, min(NSMaxRange(r), lm.glyphIndexForCharacter(at: c)) - r.location) }
        var out: [NSRange] = [], from = r.location
        for c in codes {
            let g = lm.glyphRange(forCharacterRange: c.range, actualCharacterRange: nil)
            guard NSMaxRange(g) > from, g.location < NSMaxRange(r) else { continue }
            if g.location > from { out.append(NSRange(location: from, length: g.location - from)) }
            from = max(from, NSMaxRange(g))
        }
        if from < NSMaxRange(r) { out.append(NSRange(location: from, length: NSMaxRange(r) - from)) }
        return out
    }
    /// The selection's boxes: the lines the layout manager holds, and code's, where it is scrolled to.
    private func selectionRects() -> [CGRect] {
        guard selRange.length > 0, let lm = text.layoutManager, let tc = text.textContainer else { return [] }
        var out: [CGRect] = []
        for g in prose(lm.glyphRange(forCharacterRange: selRange, actualCharacterRange: nil)) {
            lm.enumerateEnclosingRects(forGlyphRange: g, withinSelectedGlyphRange: g, in: tc) { r, _ in out.append(r) }
        }
        for c in codes { for l in c.lines {
            let a = max(selRange.location, l.start), b = min(NSMaxRange(selRange), l.start + l.length)
            guard a <= b, NSMaxRange(selRange) > l.start, selRange.location <= l.start + l.length else { continue }
            let x0 = CTLineGetOffsetForStringIndex(l.line, a - l.start, nil), x1 = CTLineGetOffsetForStringIndex(l.line, b - l.start, nil)
            let r = CGRect(x: c.x - c.offset + x0, y: l.top, width: x1 - x0, height: l.bottom - l.top).intersection(c.box)
            if !r.isNull, r.width > 0 { out.append(r) }
        } }
        return out
    }

    /// A sideways scroll over code wider than its box: taken, though it is at its end.
    func scrollCode(at p: CGPoint, by dx: CGFloat) -> Bool {
        guard let c = codes.first(where: { $0.limit > 0 && $0.box.insetBy(dx: -12, dy: -14).contains(p) }) else { return false }
        let to = min(c.limit, max(0, c.offset + dx))
        barTimer?.invalidate()
        barTimer = Timer.scheduledTimer(withTimeInterval: 0.8, repeats: false) { [weak self, weak c] _ in c?.showsBar = false; self?.redraw() }
        if to != c.offset || !c.showsBar { c.offset = to; c.showsBar = true; redraw() }
        return true
    }
    private var barTimer: Timer?

    /// How many runs carry a `textFill` gradient — the redraw() post-pass is
    /// skipped entirely when there are none (the common case).
    private var gradientRuns = 0
    /// It holds something Core Text's own lines do not draw.
    private var managerOnly = false
    /// The custom attribute marking a gradient-filled run (value: TextGradient).
    static let gradKey = NSAttributedString.Key("declareTextGradient")
    /// The block's `lineHeight` multiplier, carried on each run so the line's
    /// baseline can be placed the way the DOM and canvas flows place it.
    static let leadKey = NSAttributedString.Key("declareLineHeightMultiple")
    /// The block's own font as a line's floor — CSS's strut, the root inline
    /// box: [its box above the baseline, its box below], carried on each run.
    static let strutKey = NSAttributedString.Key("declareLineStrut")
    /// A right-to-left table's middle, twice over: its first column is at its right, where TextKit lays
    /// the cells left to right in the order they are written, so each line is laid across from there.
    static let mirrorKey = NSAttributedString.Key("declareMirrorAbout")
    /// The run's own font. TextKit substitutes a fallback face into `.font` for
    /// characters the face lacks (Thonburi for Thai, Kohinoor for Devanagari),
    /// and those faces are taller — but with a numeric line height the browser
    /// sizes the line from the run's own font, whatever face the glyphs come
    /// from. The line box reads this instead.
    static let baseFontKey = NSAttributedString.Key("declareBaseFont")

    /// Break only where the browser may (LineBreaks): TextKit's own breaker
    /// breaks after "/" and elsewhere the web does not, and a flow that broke
    /// differently showed different words on each line than the layout's.
    /// The text as laid out last, and where it may break: worked out once for a text (`takeBreaks`, as
    /// it is set), since the layout manager asks at every word of every line.
    private var breaksFor: (text: String, at: Set<Int>) = ("", [])
    private func takeBreaks(_ text: String) {
        if breaksFor.text != text { breaksFor = (text, Set(LineBreaks.opportunities(text))) }
    }
    func layoutManager(_ lm: NSLayoutManager, shouldBreakLineByWordBeforeCharacterAt charIndex: Int) -> Bool {
        breaksFor.at.contains(charIndex)
    }

    /// EACH LINE'S BOX, THE WAY THE DOM AND CANVAS BUILD IT. With `lineHeight`
    /// set, every run is a box `size × multiple` tall with the difference from
    /// its face split evenly above and below (CSS half-leading), a run's
    /// baseline sits `(size × multiple + ascent − descent) / 2` below its top,
    /// and a line is as tall as its runs (and the block's own font) reach above
    /// and below the shared baseline. TextKit instead gives every line of a
    /// paragraph one fixed height and puts the whole difference at the top: at
    /// `lineHeight = 1` in a face taller than its size figure tops ran out of
    /// the box and were clipped, and a paragraph whose lines differ in size
    /// (a `<br/>` between a small line and a big one) gave every line the
    /// biggest one's height. Here both the baseline and the height are the line's own.
    func layoutManager(_ lm: NSLayoutManager, shouldSetLineFragmentRect lineFragmentRect: UnsafeMutablePointer<NSRect>,
                       lineFragmentUsedRect: UnsafeMutablePointer<NSRect>, baselineOffset: UnsafeMutablePointer<CGFloat>,
                       in textContainer: NSTextContainer, forGlyphRange glyphRange: NSRange) -> Bool {
        guard let storage = lm.textStorage else { return false }
        var above: CGFloat = -.greatestFiniteMagnitude, below: CGFloat = -.greatestFiniteMagnitude
        var fixed: CGFloat = 0, spaceBefore: CGFloat = 0
        let chars = lm.characterRange(forGlyphRange: glyphRange, actualGlyphRange: nil)
        // The paragraph's own space above belongs to its FIRST line only; what
        // else TextKit put above a line (the face's leading) is not the DOM's.
        let firstLine = (storage.string as NSString).paragraphRange(for: NSRange(location: chars.location, length: 0)).location == chars.location
        storage.enumerateAttributes(in: chars) { a, _, _ in
            if let b = (a[.attachment] as? NSTextAttachment)?.bounds {        // an image or a view in the line, on its baseline
                above = max(above, b.maxY); below = max(below, -b.minY)
                if let strut = a[RichOverlay.strutKey] as? [NSNumber], strut.count == 2 {
                    above = max(above, CGFloat(strut[0].doubleValue)); below = max(below, CGFloat(strut[1].doubleValue))
                }
                if let p = a[.paragraphStyle] as? NSParagraphStyle { fixed = max(fixed, p.maximumLineHeight); if firstLine { spaceBefore = max(spaceBefore, p.paragraphSpacingBefore) } }
                return
            }
            guard let mult = (a[RichOverlay.leadKey] as? NSNumber)?.doubleValue,
                  let f = (a[RichOverlay.baseFontKey] ?? a[.font]) as? NSFont,
                  let p = a[.paragraphStyle] as? NSParagraphStyle,
                  p.maximumLineHeight > 0, p.maximumLineHeight == p.minimumLineHeight else { return }   // an image lifted the cap: TextKit's own line
            fixed = p.maximumLineHeight
            if firstLine { spaceBefore = max(spaceBefore, p.paragraphSpacingBefore) }
            let box = (f.pointSize * CGFloat(mult)).rounded()   // round(size × multiple), the DOM's and canvas's line box
            let m = TextEngine.webMetrics(f)
            let up = m.ascent + ((box - m.ascent - m.descent) / 2).rounded(.down)   // the floor above, as the browser splits it
            above = max(above, up); below = max(below, box - up)
            if let strut = a[RichOverlay.strutKey] as? [NSNumber], strut.count == 2 {
                above = max(above, CGFloat(strut[0].doubleValue)); below = max(below, CGFloat(strut[1].doubleValue))
            }
        }
        guard fixed > 0, above > -.greatestFiniteMagnitude else { return false }
        let before = spaceBefore
        let h = above + below
        lineFragmentRect.pointee.size.height = before + h
        lineFragmentUsedRect.pointee.size.height = h
        baselineOffset.pointee = before + above
        if let about = (storage.attribute(RichOverlay.mirrorKey, at: chars.location, effectiveRange: nil) as? NSNumber)?.doubleValue {
            let r = lineFragmentRect.pointee, u = lineFragmentUsedRect.pointee, to = CGFloat(about) - r.maxX
            lineFragmentRect.pointee.origin.x = to
            lineFragmentUsedRect.pointee.origin.x = u.minX - r.minX + to
        }
        return true
    }

    // ── Off-thread band rasterization ────────────────────────────────────────
    // A tall flow re-slices a ~13 Mpx band every ~530px of scroll; on the main
    // thread that is a ~10ms stall per slice — the "jerky, uneven" scroll. The
    // Declare runtime stays single-threaded: layout, selection and the settle all
    // run on main. ONLY the pixel raster moves. The main thread takes an immutable
    // snapshot of the laid-out band (CTLines at their NSLayoutManager positions,
    // plus the selection/gradient geometry — Core-Text/CG value types, no model
    // references), a background queue draws it, and main sets the layer contents
    // behind a generation token so a slice from a stale scroll position is dropped.
    private var rasterGen = 0
    private static let rasterQueue = DispatchQueue(label: "declare.rich.raster", qos: .userInteractive)

    /// One line to draw: its CTLine and the baseline origin in the band's own
    /// top-down space (band-top = y 0), the coordinates redraw() already used.
    private struct BandLine { let line: CTLine; let x: CGFloat; let y: CGFloat }
    /// A gradient fill clipped to a run's glyphs (band top-down space).
    /// `boxes`: each clip rect's ramp box — a run broken across lines is ONE
    /// inline box, its ramp laid over the fragments set end to end (CSS's sliced
    /// decoration), so each fragment's box is the whole run's length, shifted
    /// back by the fragments before it.
    private struct BandGradient { let ramp: CGGradient; let clip: [CGRect]; let boxes: [CGRect]; let angle: CGFloat }
    /// Everything needed to raster a band with no reference back to the model or
    /// the layout manager — safe to hand to a background queue.
    private struct BandSnapshot {
        let pw: Int; let ph: Int; let scale: CGFloat; let h: CGFloat; let bandTop: CGFloat; let bleed: CGFloat
        let lines: [BandLine]
        let selRects: [CGRect]
        let selColor: CGColor
        let gradients: [BandGradient]
        let boxes: [Box]; let beside: [Beside]; let bars: [Box]      // in the flow's space
    }

    /// A rich run's `fill` dict ({angle, stops:[{offset,color}]}, colors as
    /// numbers) → the ramp the redraw() post-pass clips to its glyphs. Mirrors
    /// LayerTree.parseTextStyle's standalone gradient, in the rich-run color shape.
    /// A gradient run's fragments and the ramp box each takes. The run is ONE
    /// inline box broken across lines, its ramp laid over the fragments set end
    /// to end (CSS's sliced decoration): in reading order, each fragment's box
    /// is the whole run's length, shifted back by the fragments before it.
    /// Clipped to the run's TIGHT enclosing rects (the selection geometry), not
    /// its bounding rect, which overran onto the next word.
    static func gradientFragments(_ lm: NSLayoutManager, _ gr: NSRange, _ tc: NSTextContainer, dx: CGFloat, dy: CGFloat) -> [(clip: CGRect, box: CGRect)] {
        var rects: [CGRect] = []
        lm.enumerateEnclosingRects(forGlyphRange: gr, withinSelectedGlyphRange: gr, in: tc) { r, _ in rects.append(r.offsetBy(dx: dx, dy: dy)) }
        // TextKit promises no order; the ramp runs line after line
        rects.sort { abs($0.minY - $1.minY) > 0.5 ? $0.minY < $1.minY : $0.minX < $1.minX }
        let total = rects.reduce(0) { $0 + $1.width }
        var before: CGFloat = 0
        return rects.map { r in
            defer { before += r.width }
            return (r, CGRect(x: r.minX - before, y: r.minY, width: total, height: r.height))
        }
    }

    static func richGradient(_ g: [String: Any]) -> TextGradient? {
        let stops = g["stops"] as? [[String: Any]] ?? []
        let colors = stops.compactMap { ($0["color"] as? NSNumber).map { TextEngine.declColor($0).cgColor } }
        guard !colors.isEmpty else { return nil }
        let locs = stops.enumerated().map { (i, e) -> CGFloat in
            if let n = e["offset"] as? NSNumber { return CGFloat(n.doubleValue) }
            return stops.count <= 1 ? 0 : CGFloat(i) / CGFloat(stops.count - 1)
        }
        let (rc, rl) = GradientStops.resampled(colors: colors, locations: locs)
        guard !rc.isEmpty else { return nil }
        return TextGradient(angle: (g["angle"] as? NSNumber)?.doubleValue ?? 180, colors: rc, locations: rl)
    }

    /// Diagnostic split of a rich re-layout. A width change only genuinely needs
    /// the LAYOUT; the parse and the attributed-string rebuild are the price of
    /// the JS→Swift boundary, and this is what tells them apart.
    enum RichStats {
        static var on = false
        static var buildMs = 0.0
        static var ensureMs = 0.0
        static var buildN = 0
        static func reset() { buildMs = 0; ensureMs = 0; buildN = 0 }
    }

    @discardableResult
    func set(blocks: [[String: Any]], selectable: Bool, width: CGFloat, style: TextStyleSpec,
             json: String = "") -> CGFloat {
        // SAME CONTENT, SAME WIDTH — nothing to do. A resize re-sets every flow
        // in the document whether or not anything about it changed.
        if !json.isEmpty, json == lastJSON, width == lastWidth, selectable == self.selectable, laidFonts == TextEngine.fontGeneration {
            return lastHeight
        }
        // The width-only entry (setRichWidth) reaches the same adoption without
        // carrying the blocks across the bridge at all — see `adoptWidth`.
        // SAME CONTENT, NEW WIDTH, AND NOTHING WRAPS — the lines are identical,
        // so only the container needs the new width. This is every code block:
        // rebuilding the attributed string for them was the bulk of a resize
        // (92 layouts, 996ms, 4.3 MB of JSON re-parsed per drag).
        if !json.isEmpty, json == lastJSON, !wraps, lastHeight > 0, laidFonts == TextEngine.fontGeneration {
            flowWidth = max(1, width)
            text.frame = CGRect(x: 0, y: 0, width: flowWidth, height: max(1, lastHeight))
            text.textContainer?.containerSize = NSSize(width: flowWidth, height: .greatestFiniteMagnitude)
            lastWidth = width
            return lastHeight
        }
        self.selectable = selectable
        text.isSelectable = selectable
        lastJSON = json
        lastWidth = width
        lastStyle = style
        wraps = blocks.contains { ($0["pre"] as? NSNumber)?.boolValue != true }
        // WIDTH FIRST, and on both the view and its container: a container that
        // still believes it is unbounded lays every paragraph on one line, and
        // then reports a height four lines tall for a page of prose.
        flowWidth = max(1, width)
        text.frame = CGRect(x: 0, y: 0, width: flowWidth, height: 10_000)
        text.minSize = NSSize(width: flowWidth, height: 0)
        text.maxSize = NSSize(width: flowWidth, height: .greatestFiniteMagnitude)
        text.isHorizontallyResizable = false
        text.isVerticallyResizable = true
        text.textContainer?.widthTracksTextView = true
        text.textContainer?.containerSize = NSSize(width: flowWidth, height: .greatestFiniteMagnitude)
        let __b0 = RichStats.on ? CFAbsoluteTimeGetCurrent() : 0
        let s = NSMutableAttributedString()
        gradientRuns = 0
        inkBleed = 0
        rtl = false; pend = 0; lastRow = nil; decos = []; codes = []; slotAt = []; anchorAt = [:]; widthShapes = false
        nodes = blocks; laidFonts = TextEngine.fontGeneration
        layNodes(blocks, x: 0, w: flowWidth, into: s)
        takeBreaks(String(s.string.utf16) ?? s.string)       // (a native string: the storage's own is slow to read)
        text.textStorage?.setAttributedString(s)
        managerOnly = false
        s.enumerateAttributes(in: NSRange(location: 0, length: s.length)) { a, _, stop in
            if a[.attachment] != nil && slotAt.isEmpty || a[.strikethroughStyle] != nil || a[.shadow] != nil { managerOnly = true; stop.pointee = true }
        }
        if RichStats.on { RichStats.buildMs += (CFAbsoluteTimeGetCurrent() - __b0) * 1000; RichStats.buildN += 1 }
        // The flowed height, measured now and returned to the caller.
        guard let lm = text.layoutManager, let tc = text.textContainer else { return lastHeight }
        let __e0 = RichStats.on ? CFAbsoluteTimeGetCurrent() : 0
        // (a clamp put on the last document is lifted: what is laid out is the whole of this one)
        tc.maximumNumberOfLines = 0; tc.lineBreakMode = .byWordWrapping
        let h = settleShapes()
        let used = lm.usedRect(for: tc)
        if RichStats.on { RichStats.ensureMs += (CFAbsoluteTimeGetCurrent() - __e0) * 1000 }
        if Debug.rich {
            NSLog("[rich-measure] chars=%d container=%@ used=%@ glyphs=%d",
                  s.length, NSStringFromSize(tc.containerSize), NSStringFromRect(used), lm.numberOfGlyphs)
        }
        lastHeight = h
        selRange = NSRange(location: 0, length: 0)
        bandTop = 0; bandH = 0        // new content: the old slice means nothing
        // NO RASTER HERE. set() cannot know whether this flow is on screen, and
        // rastering unconditionally is what made resizing the Viewer cost ~500ms
        // a frame: a width change re-sets all 69 reader flows, and each one built
        // a full-band bitmap — 458 Mpx (~1.8 GB) per gesture — whose UPLOAD lands
        // in CATransaction.commit. Only ~3 of the 69 are visible. The height
        // above needs no bitmap, and `ensureBand` rasters what is actually
        // showing; it runs from repositionOverlays at the end of this same
        // settle, so a visible flow is still painted in this frame.
        return h
    }

    func textView(_ v: NSTextView, clickedOnLink link: Any, at index: Int) -> Bool {
        let href = (link as? URL)?.absoluteString ?? String(describing: link)
        bridge.call("__declareRichLink", [id, href])
        return true
    }

    /// Place the flow inside its node's box. The box is bottom-up (the layer
    /// tree's space) and the flow is laid out top-down, so the flow's top edge
    /// pins to the box's top. Clipping is NOT done here any more — the node's
    /// own clip (and its ancestors') applies to this layer like any other.
    func place(inBox box: CGSize, scale: CGFloat) {
        lastBox = box
        if scale != self.scale { self.scale = scale; if bandH > 0 { redraw() } }
        placeBand(inBox: box)
    }

    /// Position the rastered band. The box is bottom-up and the flow is laid out
    /// top-down, so flow-y `bandTop` sits at box-y `box.height - bandTop`.
    private func placeBand(inBox box: CGSize) {
        // Position from the DISPLAYED band (what the bitmap shows), not the wanted
        // band — an in-flight async slice must not move the old bitmap early.
        contentLayer.bounds = CGRect(x: 0, y: 0, width: flowWidth, height: displayedBandH + 2 * displayedBleed)
        contentLayer.position = CGPoint(x: 0, y: box.height - displayedBandTop - displayedBandH - displayedBleed)
    }

    /// The whole flowed height, whatever slice is currently rastered.
    var flowHeight: CGFloat { lastHeight > 0 ? lastHeight : 0 }

    /// How tall a slice this flow rasters at once. Generous enough that ordinary
    /// prose is a single band (and so never re-rasters), small enough that the
    /// bitmap stays a few megabytes at 2x.
    private static let bandLimit: CGFloat = 3000
    /// Kept off-screen above and below, so a scroll of a line or two does not
    /// re-raster.
    private static let bandMargin: CGFloat = 600

    /// Ask for the band covering `visible` (the flow's own top-down coords).
    /// Re-rasters only when the wanted range is not already covered — this runs
    /// on every settle and every scroll.
    /// The rastered slice no longer matches the text, but it is still the best
    /// thing to show until the deferred raster runs.
    private var bandDirty = false

    func ensureBand(covering visible: CGRect) {
        let h = flowHeight
        guard h > 0 else { return }
        defer { bandDirty = false }
        // NOTHING OF THIS FLOW IS ON SCREEN — so drop its bitmap.
        //
        // ⚠ This used to "hold whatever bitmap it already has (usually none)".
        // It is not usually none: scroll once through a document and every flow
        // has been on screen, so every flow holds a full CGImage of its band and
        // nothing ever released one. Measured on the Viewer reading
        // desktop.declare: 42 flows, 526 MB retained, for a window showing about
        // 12 MB of them.
        //
        // That is not merely waste. `redraw()` asks CoreGraphics for a fresh
        // buffer each time (a 3000pt band at 2x on a wide window is ~72 MB), and
        // a half-gigabyte of dead bitmaps is exactly what makes that allocation
        // fail — silently, see below. Releasing here keeps the retained set to
        // what is actually being shown; the flow re-rasters when it returns,
        // which is what the band mechanism is for.
        if visible.isNull || visible.isEmpty {
            if contentLayer.contents != nil {
                contentLayer.contents = nil
                bandH = 0                     // no bitmap ⇒ no band; re-raster on return
            }
            return
        }
        if h <= RichOverlay.bandLimit {
            // Small enough to hold whole; raster once and never again.
            if bandDirty || bandTop != 0 || bandH != h { bandTop = 0; bandH = h; redraw() }
            placeBand(inBox: lastBox)
            return
        }
        let wantTop = max(0, visible.minY - RichOverlay.bandMargin)
        let wantBot = min(h, visible.maxY + RichOverlay.bandMargin)
        if !bandDirty, bandH > 0, wantTop >= bandTop, wantBot <= bandTop + bandH {
            placeBand(inBox: lastBox)
            return                                        // already covered
        }
        // Centre a band-limit slice on the wanted range, clamped to the flow.
        let want = visible.midY
        var top = max(0, want - RichOverlay.bandLimit / 2)
        if top + RichOverlay.bandLimit > h { top = max(0, h - RichOverlay.bandLimit) }
        let wasTop = bandTop, wasH = bandH
        bandTop = top
        bandH = min(RichOverlay.bandLimit, h - top)
        // ⚠ VERIFY THE RASTER, do not assume it. `redraw()` can return without
        // drawing anything — its CGContext allocation is a guard with a bare
        // `else { return }`, and a wide window's band is tens of megabytes. When
        // that happened the band's COORDINATES had already been committed above,
        // so `placeBand` positioned the layer for a slice that was never drawn:
        // the flow's own borders and background still painted at full height
        // while the text inside them was simply absent. That is the "blank areas
        // once you scroll down a bit" in the reader, and it is the same class of
        // bug as a build script that reports success for a step that failed.
        //
        // Keeping the OLD band on failure is strictly better: it is a slice of
        // the right document, drawn correctly, merely in the wrong place — and
        // the next scroll asks again.
        if !redraw() {
            bandTop = wasTop; bandH = wasH
            NSLog("[Declare] ⚠︎ rich flow %.0fpt: could not raster its %.0fpt band — keeping the previous one.",
                  h, RichOverlay.bandLimit)
        }
        placeBand(inBox: lastBox)
    }

    /// Render the laid-out glyphs into the layer.
    ///
    /// NSLayoutManager draws top-down, so the bitmap is flipped once here and
    /// handed to AppKit as a flipped context — the same geometry the layout
    /// manager measured with, which is why the baselines do not move.
    /// Instrumentation: how many flow bitmaps a frame produces and how big they
    /// are. Each one becomes a CALayer `contents`, and the UPLOAD lands in
    /// CATransaction.commit — which is where the resize cost turned out to be.
    nonisolated(unsafe) static var redrawCount = 0
    nonisolated(unsafe) static var redrawMP = 0.0
    nonisolated(unsafe) static var redrawMs = 0.0
    nonisolated(unsafe) static var statsOn = false

    /// The text style `set()` was last given — kept so an image landing can
    /// re-lay this flow out from its last blocks without the caller's help.
    private var lastStyle: TextStyleSpec? = nil

    /// An inline image's bitmap landed (or failed to): re-lay this flow out from
    /// its last blocks, repaint, and tell the runtime the new height so the
    /// document re-stacks below it — the native twin of a DOM <img> load
    /// reflowing the page. Nothing native pushed a rich height before this;
    /// the JS side (`__declareRichHeight` → the flow's onResize) already listens.
    private func reflowForImage() {
        guard !lastJSON.isEmpty, let style = lastStyle else { return }
        let json = lastJSON
        lastJSON = ""                                   // bust the same-content early-out
        let blocks = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [[String: Any]] ?? []
        let h = set(blocks: blocks, selectable: selectable, width: lastWidth, style: style, json: json)
        _ = redraw()
        bridge.call("__declareRichHeight", [id, Double(h)])
        bridge.needsFrame()
    }

    /// Raster the current band. ANSWERS WHETHER IT DREW — every caller has
    /// already committed state that is only true if it did (see ensureBand).
    @discardableResult
    func redraw() -> Bool {
        // Large, banded flows raster OFF the main thread — that ~10ms slice, fired
        // a dozen times down a long document, IS the jerky scroll. Small flows keep
        // the exact synchronous path: sub-millisecond, every treatment, selection
        // feedback with no hop. The Declare runtime never moves — only these pixels
        // do (the snapshot is immutable Core-Text/CG data, see the raster fields).
        // (what only the layout manager draws — a picture, a struck run, a shadow — keeps the band on main)
        return lastHeight > RichOverlay.bandLimit && !managerOnly ? redrawAsync() : redrawSync()
    }

    /// Snapshot the band on main, raster it on the background queue, apply it on
    /// main behind a generation token so a slice from a stale scroll is dropped.
    private func redrawAsync() -> Bool {
        guard let snap = buildSnapshot() else { return false }
        rasterGen &+= 1
        let gen = rasterGen
        RichOverlay.rasterQueue.async { [weak self] in
            guard let image = RichOverlay.rasterize(snap) else { return }
            DispatchQueue.main.async {
                guard let self = self, self.rasterGen == gen else { return }   // stale slice → drop
                // Advance the DISPLAYED band and its bitmap together, then place —
                // position and pixels update in one step, so nothing jumps.
                self.displayedBandTop = snap.bandTop
                self.displayedBandH = snap.h
                self.displayedBleed = snap.bleed
                self.contentLayer.contentsScale = snap.scale
                self.contentLayer.contents = image
                self.placeBand(inBox: self.lastBox)
                if RichOverlay.statsOn { RichOverlay.redrawCount += 1; RichOverlay.redrawMP += Double(snap.pw * snap.ph) / 1_000_000 }
            }
        }
        return true
    }

    /// Read the laid-out band into an immutable, background-safe snapshot: one
    /// CTLine per line fragment at its NSLayoutManager baseline (so the drawn text
    /// matches the selection geometry), plus the selection and gradient rects in
    /// the band's top-down space. Core Text ignores AppKit's NS colour/font keys,
    /// so each line is normalized to the CT keys.
    private func buildSnapshot() -> BandSnapshot? {
        guard let lm = text.layoutManager, let tc = text.textContainer, let ts = text.textStorage else { return nil }
        if bandH <= 0 { bandTop = 0; bandH = max(1, min(lastHeight, RichOverlay.bandLimit)) }
        let w = max(1, flowWidth), h = max(1, bandH), bleed = inkBleed
        let pw = Int(ceil(w * scale)), ph = Int(ceil((h + 2 * bleed) * scale))
        guard pw > 0, ph > 0, pw < 20000, ph < 20000 else { return nil }
        let top = bandTop
        let bandRect = CGRect(x: 0, y: top - bleed, width: w, height: h + 2 * bleed)
        let glyphs = lm.glyphRange(forBoundingRect: bandRect, in: tc)
        var lines: [BandLine] = []
        for part in prose(glyphs) { lm.enumerateLineFragments(forGlyphRange: part) { rect, _, _, lineGR, _ in
            let cr = lm.characterRange(forGlyphRange: lineGR, actualGlyphRange: nil)
            guard cr.length > 0 else { return }
            let loc = lm.location(forGlyphAt: lineGR.location)
            lines.append(BandLine(line: RichOverlay.ctLine(ts.attributedSubstring(from: cr)), x: rect.minX + loc.x, y: rect.minY + loc.y - top))
        } }
        let selRects = selectionRects().map { $0.offsetBy(dx: 0, dy: -top) }
        var grads: [BandGradient] = []
        if gradientRuns > 0 {
            ts.enumerateAttribute(RichOverlay.gradKey, in: NSRange(location: 0, length: ts.length)) { val, cr, _ in
                guard let g = val as? TextGradient, let cs = CGColorSpace(name: CGColorSpace.sRGB),
                      let ramp = CGGradient(colorsSpace: cs, colors: g.colors as CFArray, locations: g.locations) else { return }
                let gr = lm.glyphRange(forCharacterRange: cr, actualCharacterRange: nil)
                let frags = RichOverlay.gradientFragments(lm, gr, tc, dx: 0, dy: -top)
                guard !frags.isEmpty else { return }
                let clip = frags.map { $0.clip }, boxes = frags.map { $0.box }
                grads.append(BandGradient(ramp: ramp, clip: clip, boxes: boxes, angle: g.angle))
            }
        }
        return BandSnapshot(pw: pw, ph: ph, scale: scale, h: h, bandTop: top, bleed: bleed, lines: lines, selRects: selRects,
                            selColor: NSColor.selectedTextBackgroundColor.cgColor, gradients: grads,
                            boxes: boxes, beside: beside(top: top, bottom: top + h), bars: bars())
    }

    /// Draw a snapshot into a bitmap — background-queue safe (Core Text + Core
    /// Graphics only; no AppKit view state). The context is the band's top-down
    /// space and CTLine's text matrix is flipped so glyphs sit upright, matching
    /// the synchronous path.
    private static func rasterize(_ s: BandSnapshot) -> CGImage? {
        guard let cs = CGColorSpace(name: CGColorSpace.sRGB),
              let cg = CGContext(data: nil, width: s.pw, height: s.ph, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                                 bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return nil }
        cg.scaleBy(x: s.scale, y: s.scale)
        cg.translateBy(x: 0, y: s.h + 2 * s.bleed)
        cg.scaleBy(x: 1, y: -1)
        cg.translateBy(x: 0, y: s.bleed)          // flow-y bandTop lands `bleed` below the bitmap's top
        cg.setShouldSmoothFonts(true); cg.setShouldSubpixelPositionFonts(true); cg.setShouldSubpixelQuantizeFonts(true)
        paint(s.boxes, cg, dy: -s.bandTop)
        if !s.selRects.isEmpty {
            cg.setFillColor(s.selColor)
            for r in s.selRects { cg.fill(r) }
        }
        cg.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        for ln in s.lines { cg.textPosition = CGPoint(x: ln.x, y: ln.y); CTLineDraw(ln.line, cg) }
        paint(s.beside, cg, dy: -s.bandTop)
        paint(s.bars, cg, dy: -s.bandTop)
        for g in s.gradients {
            for (r, box) in zip(g.clip, g.boxes) {
                cg.saveGState()
                cg.addRect(r); cg.clip()
                cg.setBlendMode(.sourceAtop)
                let rad = g.angle * .pi / 180
                let dx = sin(rad) / 2, dy = -cos(rad) / 2
                let c = CGPoint(x: box.midX, y: box.midY)
                let start = CGPoint(x: c.x - dx * box.width, y: c.y - dy * box.height)
                let end = CGPoint(x: c.x + dx * box.width, y: c.y + dy * box.height)
                cg.drawLinearGradient(g.ramp, start: start, end: end, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
                cg.restoreGState()
            }
        }
        return cg.makeImage()
    }

    @discardableResult
    private func redrawSync() -> Bool {
        let _t0 = RichOverlay.statsOn ? CFAbsoluteTimeGetCurrent() : 0
        defer { if RichOverlay.statsOn { RichOverlay.redrawMs += (CFAbsoluteTimeGetCurrent() - _t0) * 1000 } }
        guard let lm = text.layoutManager, let tc = text.textContainer else { return false }
        // Default the band to the whole flow — capped, so the very first raster
        // is a valid bitmap even for a document no single buffer could hold.
        // `ensureBand` refines it as soon as visibility is known.
        if bandH <= 0 { bandTop = 0; bandH = max(1, min(lastHeight, RichOverlay.bandLimit)) }
        let w = max(1, flowWidth), h = max(1, bandH), bleed = inkBleed
        let pw = Int(ceil(w * scale)), ph = Int(ceil((h + 2 * bleed) * scale))
        guard pw > 0, ph > 0, pw < 20000, ph < 20000,
              let cs = CGColorSpace(name: CGColorSpace.sRGB),
              let cg = CGContext(data: nil, width: pw, height: ph, bitsPerComponent: 8, bytesPerRow: 0,
                                 space: cs,
                                 bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue
                                     | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return false }
        cg.scaleBy(x: scale, y: scale)
        cg.translateBy(x: 0, y: h + 2 * bleed)
        cg.scaleBy(x: 1, y: -1)
        cg.translateBy(x: 0, y: bleed)            // flow-y bandTop lands `bleed` below the bitmap's top
        let ns = NSGraphicsContext(cgContext: cg, flipped: true)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = ns
        // Everything is drawn shifted up by the band's top, so flow-y bandTop
        // lands on the bitmap's first row. Only the glyphs in the band are asked
        // for — drawing 2725 lines to clip 60 of them is the slow way to be right.
        let at = CGPoint(x: 0, y: -bandTop)
        let bandRect = CGRect(x: 0, y: bandTop - bleed, width: w, height: h + 2 * bleed)
        let glyphs = lm.glyphRange(forBoundingRect: bandRect, in: tc)
        RichOverlay.paint(boxes, cg, dy: at.y)
        if selRange.length > 0 {
            NSColor.selectedTextBackgroundColor.setFill()
            for r in selectionRects() { r.offsetBy(dx: at.x, dy: at.y).fill() }
        }
        for part in prose(glyphs) { lm.drawBackground(forGlyphRange: part, at: at); lm.drawGlyphs(forGlyphRange: part, at: at) }
        RichOverlay.paint(beside(top: bandTop, bottom: bandTop + h), cg, dy: at.y)
        RichOverlay.paint(bars(), cg, dy: at.y)
        // textFill gradients: the runs above are opaque white; paint the ramp over
        // each run's fragments with `sourceAtop` so ONLY those glyph pixels take
        // it — one ramp over the run's fragments end to end (gradientFragments),
        // in this y-DOWN flipped context.
        if let ts = text.textStorage, gradientRuns > 0 {
            ts.enumerateAttribute(RichOverlay.gradKey, in: NSRange(location: 0, length: ts.length)) { val, cr, _ in
                guard let grad = val as? TextGradient, let cs = CGColorSpace(name: CGColorSpace.sRGB),
                      let ramp = CGGradient(colorsSpace: cs, colors: grad.colors as CFArray, locations: grad.locations)
                else { return }
                let gr = lm.glyphRange(forCharacterRange: cr, actualCharacterRange: nil)
                for (r, box) in RichOverlay.gradientFragments(lm, gr, tc, dx: at.x, dy: at.y) {
                    cg.saveGState()
                    cg.addRect(r); cg.clip()
                    cg.setBlendMode(.sourceAtop)
                    let rad = grad.angle * .pi / 180
                    let dx = sin(rad) / 2, dy = -cos(rad) / 2       // compass 0 = up = −y in this flipped space
                    let c = CGPoint(x: box.midX, y: box.midY)
                    let start = CGPoint(x: c.x - dx * box.width, y: c.y - dy * box.height)
                    let end = CGPoint(x: c.x + dx * box.width, y: c.y + dy * box.height)
                    cg.drawLinearGradient(ramp, start: start, end: end, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
                    cg.restoreGState()
                }
            }
        }
        NSGraphicsContext.restoreGraphicsState()
        contentLayer.contentsScale = scale
        guard let image = cg.makeImage() else { return false }
        contentLayer.contents = image
        displayedBandTop = bandTop; displayedBandH = bandH; displayedBleed = bleed   // synchronous: bitmap and band advance together
        if RichOverlay.statsOn { RichOverlay.redrawCount += 1; RichOverlay.redrawMP += Double(pw * ph) / 1_000_000 }
        return true
    }

    /// How much bitmap this flow is holding. A rich overlay's `contents` is a
    /// full CGImage of its band, so a document's worth of them is the largest
    /// thing the host retains — and nothing released them.
    var bitmapBytes: Int {
        guard contentLayer.contents != nil else { return 0 }
        let w = contentLayer.bounds.width * contentLayer.contentsScale
        let h = contentLayer.bounds.height * contentLayer.contentsScale
        return Int(w * h * 4)
    }

    // ── selection, against the same layout manager ─────────────────────────

    /// A point in the FLOW's own space (top-left origin) → character index.
    private func index(at p: NSPoint) -> Int {
        guard let lm = text.layoutManager, let tc = text.textContainer else { return 0 }
        for c in codes where p.y >= c.box.minY && p.y < c.box.maxY {
            if let l = c.lines.first(where: { p.y < $0.bottom }) {
                return l.start + min(l.length, max(0, CTLineGetStringIndexForPosition(l.line, CGPoint(x: p.x - c.x + c.offset, y: 0))))
            }
        }
        let g = lm.glyphIndex(for: p, in: tc, fractionOfDistanceThroughGlyph: nil)
        return lm.characterIndexForGlyph(at: g)
    }

    func selectionBegin(at p: NSPoint) {
        guard selectable else { return }
        selAnchor = index(at: p)
        selRange = NSRange(location: selAnchor, length: 0)
        redraw()
    }

    func selectionExtend(to p: NSPoint) {
        guard selectable else { return }
        let i = index(at: p)
        selRange = NSRange(location: min(selAnchor, i), length: abs(i - selAnchor))
        redraw()
    }

    func selectionClear() {
        guard selRange.length > 0 else { return }
        selRange = NSRange(location: 0, length: 0)
        redraw()
    }

    var selectedText: String? {
        guard selRange.length > 0, let st = text.textStorage, selRange.upperBound <= st.length else { return nil }
        // as text elsewhere: a table's cells apart by tabs, a line break a line break, no stand-ins
        let str = st.string as NSString
        var out = ""
        str.enumerateSubstrings(in: selRange, options: [.byParagraphs]) { sub, r, whole, _ in
            out += sub ?? ""
            guard NSMaxRange(whole) > NSMaxRange(r) else { return }
            func cell(_ at: Int) -> NSTextTableBlock? { at < st.length ? (st.attribute(.paragraphStyle, at: at, effectiveRange: nil) as? NSParagraphStyle)?.textBlocks.last as? NSTextTableBlock : nil }
            if let a = cell(r.location), let b = cell(NSMaxRange(whole)), a.table === b.table, a.startingRow == b.startingRow { out += "\t" } else { out += "\n" }
        }
        return out.replacingOccurrences(of: "\u{2028}", with: "\n").replacingOccurrences(of: Self.blank, with: "").replacingOccurrences(of: "\u{FFFC}", with: "")
    }

    /// Is `p` on the words of the line `i` is in, not in the room beside or between them?
    private func onText(_ p: NSPoint, _ i: Int) -> Bool {
        if let c = codes.first(where: { p.y >= $0.box.minY && p.y < $0.box.maxY }) { return c.box.contains(p) }
        guard let lm = text.layoutManager else { return false }
        let used = lm.lineFragmentUsedRect(forGlyphAt: lm.glyphIndexForCharacter(at: i), effectiveRange: nil)
        return used.insetBy(dx: -1, dy: -2).contains(p)
    }
    /// What the pointer is over: a link, text that can be selected, or neither.
    enum Under { case link, text, nothing }
    func under(_ p: NSPoint) -> Under {
        if link(at: p) != nil { return .link }
        guard selectable, let st = text.textStorage, st.length > 0 else { return .nothing }
        return onText(p, index(at: p)) ? .text : .nothing
    }
    var flowId: Int { id }

    /// `words` in the flow from character `from` on (moved to them): where a block of the document is,
    /// for a screen reader. A line break of the text is a space of the block's.
    func find(_ words: String, from: inout Int) -> NSRange? {
        guard let st = text.textStorage, st.length > 0 else { return nil }
        let str = st.string as NSString
        let part = words.split(whereSeparator: { $0.isNewline }).first.map { String($0.prefix(60)) }?.trimmingCharacters(in: .whitespaces) ?? ""
        guard !part.isEmpty, from < str.length else { return nil }
        var hit = str.range(of: part, range: NSRange(location: from, length: str.length - from))
        if hit.location == NSNotFound {
            // (a break inside it, or a view of the program's: by its longest stretch of plain words)
            let head = part.components(separatedBy: "  ").max { $0.count < $1.count }?.trimmingCharacters(in: .whitespaces).split(separator: " ").prefix(4).joined(separator: " ") ?? ""
            guard !head.isEmpty else { return nil }
            hit = str.range(of: head, range: NSRange(location: from, length: str.length - from))
        }
        guard hit.location != NSNotFound else { return nil }
        from = hit.location
        let whole = NSRange(location: hit.location, length: min((words as NSString).length, str.length - hit.location))
        return whole
    }
    /// The box of a range, in the flow's own top-down space.
    func rect(of r: NSRange) -> CGRect? {
        guard let lm = text.layoutManager, let tc = text.textContainer, let st = text.textStorage, NSMaxRange(r) <= st.length else { return nil }
        if let c = codes.first(where: { NSIntersectionRange($0.range, r).length > 0 }) { return c.box }
        let b = lm.boundingRect(forGlyphRange: lm.glyphRange(forCharacterRange: r, actualCharacterRange: nil), in: tc)
        return b.isEmpty ? nil : b
    }

    /// The link at a point, if any — the layout manager answers this too, so
    /// links keep working without an NSTextView in the hierarchy.
    func link(at p: NSPoint) -> String? {
        guard let st = text.textStorage else { return nil }
        let i = index(at: p)
        guard i < st.length, onText(p, i) else { return nil }
        let v = st.attribute(.link, at: i, effectiveRange: nil)
        if let u = v as? URL { return u.absoluteString }
        return v as? String
    }

    var height: CGFloat { lastHeight }
    var isMounted: Bool { contentLayer.superlayer != nil }
    func remove() { contentLayer.removeFromSuperlayer() }
    var acceptsHits: Bool { selectable || hasLinks }
    private var hasLinks: Bool { guard let s = text.textStorage, s.length > 0 else { return false }; var any = false; s.enumerateAttribute(.link, in: NSRange(location: 0, length: s.length)) { v, _, stop in if v != nil { any = true; stop.pointee = true } }; return any }

    /// Diagnostic: where this flow actually BREAKS ITS LINES, and how wide the
    /// container it broke them in is.
    ///
    /// The measurer agrees with Chrome to the last digit on advances, so a wrap
    /// divergence is not a metrics problem — it is the two wrap ENGINES
    /// disagreeing (NSLayoutManager here, the browser there). This prints the
    /// line fragments so the two can be compared break for break.
    func dumpLines(limit: Int = 12) -> String {
        guard let lm = text.layoutManager, let tc = text.textContainer,
              let store = text.textStorage else { return "no layout" }
        var out = ["container=\(NSStringFromSize(tc.containerSize)) flowWidth=\(flowWidth)"
                 + " padding=\(tc.lineFragmentPadding) inset=\(NSStringFromSize(text.textContainerInset))"
                 + " chars=\(store.length) usedW=\(lm.usedRect(for: tc).width)"]
        var shown = 0
        lm.enumerateLineFragments(forGlyphRange: lm.glyphRange(for: tc)) { _, used, _, glyphRange, stop in
            if shown >= limit { stop.pointee = true; return }
            let cr = lm.characterRange(forGlyphRange: glyphRange, actualGlyphRange: nil)
            let s = (store.string as NSString).substring(with: cr)
            out.append(String(format: "  line %2d w=%7.2f chars=%d..%d %@", shown,
                              used.width, cr.location, cr.location + cr.length,
                              "|" + s.replacingOccurrences(of: "\n", with: "⏎").suffix(28)))
            shown += 1
        }
        return out.joined(separator: "\n")
    }
}

/// A single-line field whose field editor asks before a change lands. AppKit
/// asks the field (its field editor's delegate) whether a change may happen;
/// the overlay's answer is the program's `admit` (editing-values.md §7). The
/// question is NSTextField's own Objective-C method, not visible to Swift, so
/// it is overridden by its selector and the superclass's answer asked first.
private let shouldChangeSel = NSSelectorFromString("textView:shouldChangeTextInRange:replacementString:")
private typealias ShouldChangeIMP = @convention(c) (AnyObject, Selector, NSTextView, NSRange, NSString?) -> Bool
private func superShouldChange(_ cls: AnyClass, _ obj: AnyObject, _ tv: NSTextView, _ r: NSRange, _ s: String?) -> Bool {
    guard let m = class_getInstanceMethod(cls, shouldChangeSel) else { return true }
    return unsafeBitCast(method_getImplementation(m), to: ShouldChangeIMP.self)(obj, shouldChangeSel, tv, r, s as NSString?)
}
final class AdmitTextField: NSTextField {
    var shouldChange: ((NSTextView, NSRange, String?) -> Bool)?
    @objc(textView:shouldChangeTextInRange:replacementString:)
    func admitShouldChange(_ tv: NSTextView, _ r: NSRange, _ s: String?) -> Bool {
        guard superShouldChange(NSTextField.self, self, tv, r, s) else { return false }
        return shouldChange?(tv, r, s) ?? true
    }
}
/// The same, concealed: the platform's secure field.
final class AdmitSecureTextField: NSSecureTextField {
    var shouldChange: ((NSTextView, NSRange, String?) -> Bool)?
    @objc(textView:shouldChangeTextInRange:replacementString:)
    func admitShouldChange(_ tv: NSTextView, _ r: NSRange, _ s: String?) -> Bool {
        guard superShouldChange(NSSecureTextField.self, self, tv, r, s) else { return false }
        return shouldChange?(tv, r, s) ?? true
    }
}

/// A native text field over its view's box: caret, IME, autofill, undo — the
/// platform's, not an imitation.
final class EditableOverlay: NSObject, NSTextFieldDelegate, NSTextViewDelegate {
    private let id: Int
    private unowned let view: DeclareView
    private unowned let bridge: Bridge
    private var field: NSTextField?
    private var textView: NSTextView?
    private var scroll: NSScrollView?
    /// A clipping container the editable actually lives in.
    ///
    /// `visibleRect` works out what part of the box survives its ancestors'
    /// clips and anything painted over it — but knowing that is useless if the
    /// overlay is still sized to the FULL box, which is what it was: `vis` only
    /// ever decided hidden-or-not. So a half-covered editor drew its whole self
    /// over the window in front of it. The editable now sits inside this view,
    /// which is sized to the visible part and clips; the editable keeps its full
    /// size and shifts within it, so its own scrolling is untouched.
    private let clipBox: NSView = {
        let v = NSView()
        v.clipsToBounds = true
        return v
    }()
    private var multiline = false
    /// Whether the program's field has an `admit` to ask before a change lands.
    private var admits = false
    /// The text `admit` just let through, so its report says it was judged.
    private var admittedText: String?
    /// A correction being applied: its own change is not asked about again.
    private var applying = false
    /// The text last told to the runtime (or written by it): a report of the
    /// same text again is not a change.
    private var reported: String?
    /// A multi-line field whose Return submits; Shift-Return is the line break.
    private var enterSubmits = false
    /// Does this editor WRAP? False means long lines run off to the right and
    /// the scroll view carries them, which is what `wrap = false` asks for.
    private var wraps = true
    /// Where the text sits inside the field — the TextInput's `padding`, one
    /// inset per side ([top, right, bottom, left] from the runtime).
    private var pad = NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 0)
    private static func insets(_ v: Any?) -> NSEdgeInsets {
        if let a = v as? [NSNumber], a.count == 4 {
            return NSEdgeInsets(top: CGFloat(a[0].doubleValue), left: CGFloat(a[3].doubleValue),
                                bottom: CGFloat(a[2].doubleValue), right: CGFloat(a[1].doubleValue))
        }
        let n = CGFloat((v as? NSNumber)?.doubleValue ?? 0)
        return NSEdgeInsets(top: n, left: n, bottom: n, right: n)
    }
    /// The last spec, kept so a LATER text style can be applied to it.
    ///
    /// The two ops are independent and arrive in either order: EDIT carries the
    /// value/placeholder, TEXTSTYLE the face. Configuring only on EDIT left an
    /// editable wearing whatever style happened to precede it — which is why the
    /// Viewer's live-edit source editor was PROPORTIONAL while the DOM's was
    /// monospace, its TEXTSTYLE having landed after its EDIT.
    private var spec: [String: Any]?

    /// While nobody edits it, the field is a PICTURE: AppKit's own drawing of the
    /// field, in a layer in its node's stack, painted in Declare's order like any
    /// text. The native view is put away, so it takes no plane. A press on the
    /// picture, or focus from the program, brings the native view back; the end of
    /// editing puts it away again.
    let idleLayer = IdleFieldLayer()
    /// Is the native view showing (editing, or about to)?
    private(set) var active = false
    /// The platform's own field while it is being edited: what a screen reader is given then.
    var nativeElement: NSView? { active ? (multiline ? textView : field) : nil }
    /// Nothing of the box survives its ancestors' clips.
    private var clippedAway = true
    /// The control's frame inside the box, in the layer's y-up space.
    fileprivate var pictureFrame = CGRect.zero
    /// Set while the host itself takes focus away, so the end of editing it
    /// causes is not reported a second time.
    private var resigning = false

    init(id: Int, view: DeclareView, bridge: Bridge) {
        self.id = id; self.view = view; self.bridge = bridge
        super.init()
        idleLayer.owner = self
        idleLayer.isHidden = active
        // The read half of the selection (TextInput.selectionStart/End): the
        // multi-line text view, or the single-line field's field editor while it
        // edits, reports each move; only a change crosses the bridge.
        selectionObserver = NotificationCenter.default.addObserver(
            forName: NSTextView.didChangeSelectionNotification, object: nil, queue: .main
        ) { [weak self] note in
            guard let self = self, let tv = note.object as? NSTextView else { return }
            guard tv === self.textView || tv === (self.field?.currentEditor() as? NSTextView) else { return }
            let r = tv.selectedRange()
            let s = r.location, e = r.location + r.length
            if s == self.lastSel.0 && e == self.lastSel.1 { return }
            self.lastSel = (s, e)
            self.bridge.call("__declareEditSelect", [self.id, s, e])
        }
        observeUndo()
    }
    private var selectionObserver: NSObjectProtocol?
    /// Undo and redo in the field: AppKit sends the field no change notification
    /// for them, nor asks before they land, so the undo manager's own say-so is
    /// what reports the text they leave (judged by the runtime, as it lands).
    private var undoObservers: [NSObjectProtocol] = []
    private var lastSel: (Int, Int) = (-1, -1)
    private func observeUndo() {
        for name in [Notification.Name.NSUndoManagerDidUndoChange, .NSUndoManagerDidRedoChange] {
            undoObservers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                guard let self, self.ownsFirstResponder else { return }
                let tv = self.textView ?? (self.field?.currentEditor() as? NSTextView)
                if let tv { self.report(tv.string) }
            })
        }
    }

    /// Re-apply the current spec under a new text style (a TEXTSTYLE after EDIT).
    func restyle(_ style: TextStyleSpec) {
        guard let s = spec else { return }
        configure(s, style: style)
    }

    func configure(_ spec: [String: Any], style: TextStyleSpec) {
        Self.configures += 1
        self.spec = spec
        showsCaret = (spec["caret"] as? NSNumber)?.boolValue ?? true
        defer { applyCaret() }
        let ml = (spec["multiline"] as? NSNumber)?.boolValue ?? false
        enterSubmits = (spec["enterSubmits"] as? NSNumber)?.boolValue ?? false
        admits = (spec["admits"] as? NSNumber)?.boolValue ?? false
        pad = Self.insets(spec["padding"])
        let value = spec["value"] as? String ?? ""
        let placeholder = spec["placeholder"] as? String ?? ""
        let hintCSS = spec["placeholderColor"] as? String ?? ""
        let hintColor = CSSColor.parse(hintCSS) ?? NSColor(srgbRed: 117 / 255, green: 117 / 255, blue: 117 / 255, alpha: 1)
        let font = TextEngine.nsFont(TextEngine.parse(style.fontCSS))
        if ml != multiline { remove(); multiline = ml }
        if ml {
            if scroll == nil {
                let sc = NSScrollView()
                let tv = InsetTextView()
                tv.isEditable = true; tv.isSelectable = true
                tv.drawsBackground = false
                tv.delegate = self
                tv.isAutomaticQuoteSubstitutionEnabled = false
                tv.isAutomaticDashSubstitutionEnabled = false
                // GROW WITH THE TEXT. Without this an NSTextView keeps whatever
                // frame it is given, so the scroll view's document was exactly
                // its own clip view and there was nothing to scroll — see the
                // note in `place`. Same setup RichOverlay uses to flow.
                tv.isVerticallyResizable = true
                tv.minSize = .zero
                tv.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude,
                                    height: CGFloat.greatestFiniteMagnitude)
                sc.drawsBackground = false
                sc.hasVerticalScroller = true
                sc.autohidesScrollers = true
                sc.documentView = tv
                if clipBox.superview == nil { view.addSubview(clipBox) }
                clipBox.addSubview(sc)
                scroll = sc; textView = tv
            }
            // the inset, on every configure: a later `padding` lands too
            if let tv = textView as? InsetTextView {
                tv.insets = pad
                tv.textContainerInset = NSSize(width: (pad.left + pad.right) / 2, height: (pad.top + pad.bottom) / 2)
                docDirty = true
            }
            // WRAP, which crossed the bridge and was being dropped. The backend
            // sends it (mac-backend `wrap: spec.wrap !== false`) and only the
            // single-line field ever read it, so a `wrap = false` editor wrapped
            // natively while the web's textarea scrolled sideways — the Viewer's
            // Edit tab is exactly that editor.
            let wrapText = (spec["wrap"] as? NSNumber)?.boolValue ?? true
            if wrapText != wraps { wraps = wrapText }
            textView?.isHorizontallyResizable = !wrapText
            textView?.textContainer?.widthTracksTextView = wrapText
            scroll?.hasHorizontalScroller = !wrapText
            textView?.font = font
            textView?.textColor = style.color ?? .labelColor
            if let t = textView { t.baseWritingDirection = style.rtl ? .rightToLeft : .leftToRight; t.alignment = style.align }
            textView?.isContinuousSpellCheckingEnabled = (spec["spellcheck"] as? NSNumber)?.boolValue ?? false
            if textView?.string != value { textView?.string = value }
            reported = value
            docDirty = true            // new text (or a new style) ⇒ new height
        } else {
            // a concealed field is the platform's secure field; a reveal swaps it for a plain one
            let concealed = (spec["concealed"] as? NSNumber)?.boolValue ?? false
            if let f = field, (f is NSSecureTextField) != concealed {
                f.removeFromSuperview(); field = nil
            }
            if field == nil {
                let ask: (NSTextView, NSRange, String?) -> Bool = { [weak self] tv, r, s in self?.shouldChange(tv, r, s) ?? true }
                let f: NSTextField
                if concealed { let s = AdmitSecureTextField(); s.shouldChange = ask; f = s }
                else { let p = AdmitTextField(); p.shouldChange = ask; f = p }
                f.isBordered = false
                f.drawsBackground = false
                f.focusRingType = .none
                f.delegate = self
                // One line that scrolls sideways. Not `usesSingleLineMode`: in it, the cell and
                // the field editor set every face on the system font's line (16 pt, baseline 13),
                // so a larger face sits high and is cut off at the top, where the picture of the
                // field shows it whole. Line breaks are kept out of the value instead
                // (controlTextDidChange), as a web input strips them.
                f.cell?.isScrollable = true
                f.cell?.wraps = false
                if clipBox.superview == nil { view.addSubview(clipBox) }
                clipBox.addSubview(f)
                field = f
            }
            // what it holds, for the system's password and code autofill
            switch spec["purpose"] as? String {
            case "username", "email": field?.contentType = .username
            case "password", "newPassword": field?.contentType = .password
            case "oneTimeCode": field?.contentType = .oneTimeCode
            default: field?.contentType = nil
            }
            field?.font = font
            if lineFont !== font, lineFont != font { lineFont = font; lineH = nil }
            field?.textColor = style.color ?? .labelColor
            // the theme's color for a hint; else the browser's gray, on light and dark alike: AppKit's own is half as strong
            field?.baseWritingDirection = style.rtl ? .rightToLeft : .leftToRight
            let hint = NSMutableParagraphStyle(); hint.alignment = style.align; hint.baseWritingDirection = style.rtl ? .rightToLeft : .leftToRight; hint.lineBreakMode = .byClipping
            field?.placeholderAttributedString = NSAttributedString(string: placeholder, attributes: [
                .font: font, .foregroundColor: hintColor, .paragraphStyle: hint])
            field?.alignment = style.align
            if field?.stringValue != value { field?.stringValue = value }
            reported = value
        }
        // the picture changes only when something it shows does: a settle that sends the
        // same spec again draws nothing
        let concealed = field is NSSecureTextField
        let shown = "\(ml)|\(concealed)|\(value)|\(placeholder)|\(hintCSS)|\(style.fontCSS)|\(String(describing: style.color))|\(style.align.rawValue)|\(pad.top),\(pad.left),\(pad.bottom),\(pad.right)"
        if shown != pictureShows {
            pictureShows = shown
            if !active { redrawPicture() }
        }
    }
    /// What the picture last drew, as a key (configure).
    private var pictureShows = ""

    /// The picture as an image, for the frost's sample: drawn once per change of the picture,
    /// at one point per pixel, which is finer than the sample ever is.
    func pictureImage() -> CGImage? {
        let size = idleLayer.bounds.size
        guard size.width >= 1, size.height >= 1 else { return nil }
        if let c = pictureCache, c.version == pictureVersion, c.size == size { return c.img }
        guard let cs = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: Int(ceil(size.width)), height: Int(ceil(size.height)), bitsPerComponent: 8,
                                  bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue) else { return nil }
        drawPicture(in: ctx)
        guard let img = ctx.makeImage() else { return nil }
        pictureCache = (pictureVersion, size, img)
        return img
    }
    private var pictureCache: (version: Int, size: CGSize, img: CGImage)?
    /// Bumped whenever the picture is to be drawn again.
    private var pictureVersion = 0

    /// The text system a single-line picture is set with, shared: pictures are drawn on the
    /// main thread one at a time, and a layout manager is not free to make per picture.
    private static let setter: (NSTextStorage, NSLayoutManager, NSTextContainer) = {
        let storage = NSTextStorage(), lm = NSLayoutManager(), tc = NSTextContainer()
        tc.lineFragmentPadding = 2
        tc.maximumNumberOfLines = 1
        tc.lineBreakMode = .byClipping
        lm.addTextContainer(tc)
        storage.addLayoutManager(lm)
        return (storage, lm, tc)
    }()

    /// How often pictures are drawn and asked for, and the time drawing them (the `planes` verb).
    nonisolated(unsafe) static var pictureDraws = 0, pictureMs = 0.0, configures = 0, redrawAsks = 0

    /// Draw the field as it stands, by the control's own drawing, where the native
    /// view sits in the box: into a context in the box's y-up space — the idle
    /// picture's, or the frost's sample (Frost.swift).
    func drawPicture(in ctx: CGContext) {
        guard !pictureFrame.isEmpty else { return }
        let t0 = CACurrentMediaTime()
        defer { Self.pictureDraws += 1; Self.pictureMs += (CACurrentMediaTime() - t0) * 1000 }
        if multiline {
            // the scroll view clips its document, so its cached display is all of it
            guard let v = scroll, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
            v.cacheDisplay(in: v.bounds, to: rep)
            if let img = rep.cgImage { ctx.draw(img, in: pictureFrame) }
            return
        }
        guard let f = field, let cell = f.cell else { return }
        // Text is set the way the field editor sets it once editing begins — a layout
        // manager over the field's own attributed string, its container the field's
        // bounds, two points of line padding, no inset — so nothing moves at the swap.
        // A concealed field's text is never set: its cell draws it as dots, below.
        if !f.stringValue.isEmpty, !(f is NSSecureTextField) {
            let (storage, lm, tc) = Self.setter
            storage.setAttributedString(f.attributedStringValue)
            tc.size = NSSize(width: pictureFrame.width, height: CGFloat.greatestFiniteMagnitude)
            let glyphs = lm.glyphRange(for: tc)
            ctx.saveGState()
            ctx.clip(to: CGRect(x: pictureFrame.minX, y: 0, width: pictureFrame.width, height: 10_000))
            ctx.translateBy(x: pictureFrame.minX, y: pictureFrame.maxY)
            ctx.scaleBy(x: 1, y: -1)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            f.effectiveAppearance.performAsCurrentDrawingAppearance {
                lm.drawGlyphs(forGlyphRange: glyphs, at: .zero)
            }
            NSGraphicsContext.restoreGraphicsState()
            ctx.restoreGState()
            return
        }
        // The placeholder (and a concealed field's dots) is the cell's in both states. A
        // large face may reach past the field's bounds, as the native view shows it, so the
        // cell draws straight into the layer, unclipped, in the view's own coordinates and
        // appearance.
        ctx.saveGState()
        ctx.translateBy(x: pictureFrame.minX, y: pictureFrame.minY)
        if f.isFlipped { ctx.translateBy(x: 0, y: pictureFrame.height); ctx.scaleBy(x: 1, y: -1) }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: f.isFlipped)
        f.effectiveAppearance.performAsCurrentDrawingAppearance {
            cell.draw(withFrame: CGRect(origin: .zero, size: pictureFrame.size), in: f)
        }
        NSGraphicsContext.restoreGraphicsState()
        ctx.restoreGState()
    }

    /// Draw the picture again — now, or, while the field is clipped away (its controls
    /// hidden draw nothing), when it comes back into view. Scrolling in and out of view
    /// alone never redraws it.
    private func redrawPicture() {
        Self.redrawAsks += 1
        pictureVersion &+= 1
        if clippedAway { pictureStale = true } else { idleLayer.setNeedsDisplay() }
    }
    private var pictureStale = false

    /// Show the native view in place of the picture.
    func activate() {
        guard !active else { return }
        active = true
        CATransaction.begin(); CATransaction.setDisableActions(true)
        // the native view was left where it was while the picture stood in: place it now
        if let (r, vis) = lastPlace { place(r, clippedTo: vis) }
        clipBox.isHidden = clippedAway
        idleLayer.isHidden = true
        bridge.tree?.planes.arrange()
        CATransaction.commit()
    }

    /// Put the native view away and show the picture of where editing left it.
    func deactivate() {
        guard active else { return }
        active = false
        CATransaction.begin(); CATransaction.setDisableActions(true)
        redrawPicture()
        idleLayer.isHidden = false
        clipBox.isHidden = true
        bridge.tree?.planes.arrange()
        CATransaction.commit()
    }

    /// A press on the picture: the native view comes back and takes the press
    /// itself, so the caret lands where the click did; then the program hears the
    /// focus, as a browser's input reports its own.
    func press(_ e: NSEvent) {
        activate()
        // Straight to the view under the press, as the window's own dispatch would
        // hand it (sendEvent would spend a background window's first click on
        // bringing it forward). A single-line field begins editing first, which
        // puts its field editor in place to take the press and set the caret.
        if let w = view.window, let root = w.contentView, let base = root.superview {
            let p = base.convert(e.locationInWindow, from: nil)
            if let h = root.hitTest(p), h.acceptsFirstResponder, w.firstResponder !== h { w.makeFirstResponder(h) }
            root.hitTest(p)?.mouseDown(with: e)
        }
        applyCaret()
        bridge.call("__declareEditFocus", [id, true])
        bridge.needsFrame()
    }

    func controlTextDidEndEditing(_ obj: Notification) { endedEditing() }
    func textDidEndEditing(_ notification: Notification) { endedEditing() }
    /// Editing ended because focus went elsewhere (a press outside, another
    /// window's field): back to the picture, and the program hears the blur.
    private func endedEditing() {
        guard active, !resigning else { return }
        bridge.call("__declareEditFocus", [id, false])
        bridge.needsFrame()
        // The picture is taken on the next turn: during this notification the field
        // editor is still attached, and the cell draws no placeholder while it is.
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.ownsFirstResponder else { return }
            self.deactivate()
        }
    }

    func controlTextDidChange(_ obj: Notification) {
        // one line: a line break pasted or typed in is taken out, the caret kept where it was
        if let f = field, f.stringValue.contains(where: \.isNewline) {
            let s = f.stringValue as NSString
            let caret = f.currentEditor()?.selectedRange.location ?? s.length
            let before = s.substring(to: min(caret, s.length)).filter { !$0.isNewline }
            f.stringValue = f.stringValue.filter { !$0.isNewline }
            f.currentEditor()?.selectedRange = NSRange(location: (before as NSString).length, length: 0)
        }
        report(field?.stringValue ?? "")
    }
    func textDidChange(_ notification: Notification) { report(textView?.string ?? "") }
    /// A change has landed: told to the runtime, `checked` when `admit` saw it first.
    private func report(_ v: String) {
        let checked = admittedText == v
        admittedText = nil
        if v == reported { return }
        reported = v
        bridge.call("__declareEditInput", [id, v, checked])
    }

    /// The multi-line editor's own question (NSTextViewDelegate).
    func textView(_ tv: NSTextView, shouldChangeTextIn r: NSRange, replacementString s: String?) -> Bool {
        shouldChange(tv, r, s)
    }

    /// May this change happen? Put to the program's `admit` with the text it
    /// would produce, waiting a bounded moment for the answer: refused, it
    /// never lands (nor enters undo); rewritten, the rewrite is applied in its
    /// place as one undoable edit; admitted, it lands as asked. What can't be
    /// asked — a composition in progress, undo and redo, an answer that comes
    /// too late — lands, and the runtime judges it after (`applyText`).
    private func shouldChange(_ tv: NSTextView, _ r: NSRange, _ s: String?) -> Bool {
        // undo and redo land, and are judged after (the undo observers report them)
        if let um = tv.undoManager, um.isUndoing || um.isRedoing { return true }
        guard admits, !applying, let s = s, !tv.hasMarkedText() else { return true }
        let cur = tv.string
        let next = (cur as NSString).replacingCharacters(in: r, with: s)
        switch bridge.ask("__declareEditAdmit", [id, next], timeout: 0.03) {
        case .late: return true
        case .null: return false
        case .text(let a):
            if a == next { admittedText = next; return true }
            if a == cur { return false }   // what's already shown: refused too
            // not inside AppKit's own question: once it has finished asking
            DispatchQueue.main.async { [weak self] in self?.applyText(a, ifStill: cur) }
            return false
        }
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy sel: Selector) -> Bool {
        if sel == #selector(NSResponder.insertNewline(_:)) {
            bridge.call("__declareEditEnter", [id]); return true
        }
        return traversal(sel)
    }
    /// The multiline editor's commands (NSTextViewDelegate): Tab must TRAVERSE,
    /// never insert a tab character.
    func textView(_ textView: NSTextView, doCommandBy sel: Selector) -> Bool {
        if enterSubmits && sel == #selector(NSResponder.insertNewline(_:)),
           !(NSApp.currentEvent?.modifierFlags.contains(.shift) ?? false) {
            bridge.call("__declareEditEnter", [id]); return true
        }
        return traversal(sel)
    }

    /// DECLARE OWNS TAB TRAVERSAL (keys.ts, focus.ts): a Tab inside a native
    /// field is the same keystroke the DeclareView forwards — it goes to the
    /// runtime's key path, whose Focus walk answers with EDITFOCUS on the next
    /// field (or none). Left to AppKit, the single-line field handed Tab to
    /// the window's own key-view loop (which knows nothing of the walk — some
    /// presses "ate" the key) and the multiline one inserted a tab character.
    private func traversal(_ sel: Selector) -> Bool {
        // Escape is the program's too (key-bindings.md): a field's own Escape
        // cancels its edit, and the walk takes it on to a dialog or sheet
        if sel == #selector(NSResponder.cancelOperation(_:)) {
            let e = NSApp.currentEvent
            bridge.program?.view.escape(mods: 0, isRepeat: e?.type == .keyDown && e?.isARepeat == true)
            bridge.call("__declareKey", ["keyup", "Escape", 0, 0])
            bridge.needsFrame()
            return true
        }
        // a chord the field's editor has no command for (⌃X, F5, ⌥⌘K…) reaches
        // AppKit as `noop:`: it is the program's to bind, as in a browser
        if sel == Selector(("noop:")), let e = NSApp.currentEvent, e.type == .keyDown {
            let f = e.modifierFlags
            let m = (f.contains(.shift) ? 1 : 0) | (f.contains(.command) ? 2 : 0) | (f.contains(.control) ? 4 : 0) | (f.contains(.option) ? 8 : 0)
            let key = DeclareView.keyName(e)
            bridge.call("__declareKey", ["keydown", key, m, e.isARepeat ? 1 : 0, DeclareView.keyCode(e.keyCode)])
            bridge.call("__declareKey", ["keyup", key, m, 0, DeclareView.keyCode(e.keyCode)])
            bridge.needsFrame()
            return true
        }
        let mods: Int
        if sel == #selector(NSResponder.insertTab(_:)) { mods = 0 }
        else if sel == #selector(NSResponder.insertBacktab(_:)) { mods = 1 }   // shift
        else { return false }
        bridge.call("__declareKey", ["keydown", "Tab", mods, 0])
        bridge.call("__declareKey", ["keyup", "Tab", mods, 0])
        bridge.needsFrame()
        return true
    }

    /// EDITSEL — the caret/selection write half (TextInput.select, #22).
    /// Clamped to the current string. The single-line path goes through the
    /// field editor, which exists once the field has focus — the runtime
    /// orders EDITFOCUS first and re-sends a held selection at focus.
    func setSelection(_ start: Int, _ end: Int) {
        if let tv = textView {
            let n = (tv.string as NSString).length
            let s = max(0, min(n, start)), e = max(0, min(n, end))
            tv.setSelectedRange(NSRange(location: s, length: e - s))
            tv.scrollRangeToVisible(NSRange(location: s == e ? s : e, length: 0))
        } else if let f = field, let ed = f.currentEditor() {
            let n = (ed.string as NSString).length
            let s = max(0, min(n, start)), e = max(0, min(n, end))
            ed.selectedRange = NSRange(location: s, length: e - s)
        }
    }

    /// EDITAPPLY — the field's `admit` refused or rewrote a change after it had
    /// landed: AppKit tells of a change only once it has (editing-values.md §7).
    /// Applied as the person's own edit would be — only the range that differs,
    /// through the text view, so it is one step on the field's undo stack and the
    /// caret goes after it. `from` is the text the correction is of: if the field
    /// has changed again since (the runtime is on its own thread), the newer text
    /// stays, and is reported and judged in its turn.
    func applyText(_ next: String, ifStill from: String?) {
        guard let tv = textView ?? (field?.currentEditor() as? NSTextView) else {
            // not being edited (autofill into an unfocused field): a plain write
            guard let f = field, from == nil || f.stringValue == from else { return }
            f.stringValue = next
            bridge.call("__declareEditInput", [id, next, true])
            return
        }
        let cur = tv.string as NSString, nx = next as NSString
        if let from = from, tv.string != from { return }
        if cur.isEqual(to: next) { return }
        var p = 0
        while p < cur.length && p < nx.length && cur.character(at: p) == nx.character(at: p) { p += 1 }
        var q = 0
        while q < cur.length - p && q < nx.length - p
                && cur.character(at: cur.length - 1 - q) == nx.character(at: nx.length - 1 - q) { q += 1 }
        let range = NSRange(location: p, length: cur.length - q - p)
        let ins = nx.substring(with: NSRange(location: p, length: nx.length - q - p))
        applying = true
        admittedText = next          // the correction is `admit`'s own answer
        if tv.shouldChangeText(in: range, replacementString: ins) {
            tv.replaceCharacters(in: range, with: ins)
            tv.didChangeText()
        }
        applying = false
        tv.setSelectedRange(NSRange(location: p + (ins as NSString).length, length: 0))
    }

    func setFocus(_ on: Bool) {
        let responder: NSView? = multiline ? textView : field
        if on {
            activate()
            // already editing (the program answering a press's focus): taking it
            // again would select the whole text
            if !ownsFirstResponder { view.window?.makeFirstResponder(responder) }
            applyCaret()
        } else {
            resigning = true
            if ownsFirstResponder { view.window?.makeFirstResponder(view) }
            resigning = false
            deactivate()
        }
        bridge.call("__declareEditFocus", [id, on])
    }

    /// TextInput.showsCaret: a field holding the keyboard with no caret and no
    /// selection highlight, so it reads as plain text until it is edited (a
    /// DataGrid's selected cell). A single-line field is drawn by the window's
    /// shared FIELD EDITOR, so this is applied as the field takes the keyboard,
    /// and every field applies its own — the next one puts the defaults back.
    private var showsCaret = true
    private func applyCaret() {
        let editor: NSTextView? = multiline ? textView : (field?.currentEditor() as? NSTextView)
        guard let tv = editor else { return }
        tv.insertionPointColor = showsCaret ? .textColor : .clear
        tv.selectedTextAttributes = [.backgroundColor: showsCaret ? NSColor.selectedTextBackgroundColor : NSColor.clear]
    }
    func controlTextDidBeginEditing(_ obj: Notification) { applyCaret() }
    /// Is this editable the window's first responder? A single-line field is
    /// edited by the window's FIELD EDITOR — an NSTextView whose delegate is
    /// the field — so identity against the NSTextField itself never matched,
    /// and a field Declare had tabbed AWAY from kept the keyboard: the next
    /// Tab went back into its delegate instead of to the view (the "eaten"
    /// Tab in the sampler, 2026-09-10).
    private var ownsFirstResponder: Bool {
        guard let fr = view.window?.firstResponder else { return false }
        if fr === textView || fr === field { return true }
        if let ed = fr as? NSTextView, let f = field, ed.delegate === f { return true }
        return false
    }

    /// The picture's frame and the field's own frame and face, for the control channel.
    var pictureGeometry: String {
        guard let f = field else { return "" }
        let fr = f.convert(f.bounds, to: clipBox)
        let (storage, lm, tc) = Self.setter
        storage.setAttributedString(f.attributedStringValue)
        tc.size = NSSize(width: pictureFrame.width, height: CGFloat.greatestFiniteMagnitude)
        lm.ensureLayout(for: tc)
        let mine = lm.numberOfGlyphs > 0 ? "myfrag=\(NSStringFromRect(lm.lineFragmentRect(forGlyphAt: 0, effectiveRange: nil))) myloc=\(lm.location(forGlyphAt: 0).y) myLeading=\(lm.usesFontLeading) mytb=\(lm.typesetterBehavior.rawValue)" : ""
        return mine + " pic=\(NSStringFromRect(pictureFrame)) fieldInBox=\(NSStringFromRect(fr)) box=\(NSStringFromRect(clipBox.frame)) font=\(f.font.map { "\($0.fontName) \($0.pointSize) asc \($0.ascender) desc \($0.descender)" } ?? "nil") lh=\(f.font.map { NSLayoutManager().defaultLineHeight(for: $0) } ?? 0)"
    }

    /// Where the field editor sits while it edits, for the control channel.
    var editorGeometry: String? {
        guard let f = field, let ed = f.currentEditor() as? NSTextView, let tc = ed.textContainer else { return nil }
        let fr = f.convert(ed.bounds, from: ed)
        let title = f.cell?.titleRect(forBounds: f.bounds) ?? .zero
        let base: String = ed.layoutManager.map { lm -> String in
            lm.ensureLayout(for: tc)
            guard lm.numberOfGlyphs > 0 else { return "-" }
            return "frag=\(NSStringFromRect(lm.lineFragmentRect(forGlyphAt: 0, effectiveRange: nil))) loc=\(lm.location(forGlyphAt: 0).y) origin=\(NSStringFromPoint(ed.textContainerOrigin)) sv=\(ed.superview.map { "\(type(of: $0)) \(NSStringFromRect($0.bounds))" } ?? "-") fontLeading=\(lm.usesFontLeading) tb=\(lm.typesetterBehavior.rawValue) para=\(String(describing: ed.defaultParagraphStyle?.minimumLineHeight)) \(String(describing: ed.typingAttributes[.paragraphStyle]))"
        } ?? "-"
        let held: String = (ed.textStorage?.length ?? 0) > 0
            ? (ed.textStorage!.attributes(at: 0, effectiveRange: nil).map { "\($0.key.rawValue)=\($0.value)" }.sorted().joined(separator: "; "))
                .replacingOccurrences(of: "\n", with: " ")
            : "-"
        return "editor=\(NSStringFromRect(fr)) inset=\(NSStringFromSize(ed.textContainerInset)) pad=\(tc.lineFragmentPadding)"
            + " held=[\(held)]"
            + " title=\(NSStringFromRect(title)) field=\(NSStringFromRect(f.bounds)) flipped=\(f.isFlipped) edFlipped=\(ed.isFlipped) baseline=\(base)"
    }

    /// The native text, for the control channel.
    var nativeText: String { textView?.string ?? field?.stringValue ?? "" }

    /// The native selection, for the control channel.
    var nativeSelection: NSRange? { textView?.selectedRange() ?? field?.currentEditor()?.selectedRange }

    /// The view this editable shows, while it shows one.
    var mountedView: NSView? { clipBox.superview != nil && !clipBox.isHidden ? clipBox : nil }

    /// Where the field was last placed: the native view is placed from it when it comes back.
    private var lastPlace: (CGRect, CGRect)?
    /// The single-line field's height in its face, measured once per face (`intrinsicContentSize`
    /// sets the text to measure it); configure forgets it when the face changes.
    private var lineFont: NSFont?
    private var lineH: CGFloat?
    private func fieldHeight(_ fallback: CGFloat) -> CGFloat {
        guard let f = field else { return fallback }
        if let h = lineH { return h }
        let h = f.intrinsicContentSize.height
        lineH = h
        return h
    }

    func place(_ r: CGRect, clippedTo vis: CGRect) {
        lastPlace = (r, vis)
        // An editable is clipped the same way a flow is: gone when nothing of it
        // survives, and CUT DOWN to what does when only part does.
        let vr = r.intersection(vis)
        let hidden = vis.isEmpty || vr.isNull || vr.isEmpty
        if hidden != clippedAway {
            clippedAway = hidden
            if !hidden, pictureStale { pictureStale = false; idleLayer.setNeedsDisplay() }
        }
        // Idle, the picture is what shows: only it is placed. The native view stays as it was
        // until it comes back (activate), except a multi-line field's size, which its picture
        // is drawn from.
        if !active {
            if !clipBox.isHidden { clipBox.isHidden = true }
            let b = CGRect(origin: .zero, size: r.size)
            if idleLayer.frame != b { idleLayer.frame = b }
            if hidden { return }
            if multiline {
                if let sc = scroll, sc.frame.size != r.size { sc.frame.size = r.size }
                if docDirty || r.size != lastViewport {
                    lastViewport = r.size
                    docDirty = false
                    sizeDocument(toViewport: r.size)
                }
                setPictureFrame(CGRect(origin: .zero, size: r.size))
            } else {
                let (top, h) = lineFrame(r)
                setPictureFrame(CGRect(x: pad.left - 2, y: r.height - top - h, width: max(0, r.width - pad.left - pad.right) + 4, height: h))   // (place, below)
            }
            return
        }
        clipBox.isHidden = hidden || !active
        field?.isHidden = hidden
        scroll?.isHidden = hidden
        let b = CGRect(origin: .zero, size: r.size)
        if idleLayer.frame != b { idleLayer.frame = b }
        if hidden { return }
        // The container takes the visible part; the editable keeps its FULL size
        // and slides within it, so what is on screen stays put and the field's
        // own scrolling is untouched.
        clipBox.frame = vr
        let off = CGPoint(x: r.origin.x - vr.origin.x, y: r.origin.y - vr.origin.y)
        if multiline {
            scroll?.frame = CGRect(origin: off, size: r.size)
            // ⚠ THE DOCUMENT IS NOT THE VIEWPORT. This used to size the text
            // view to the scroll view's own size, every frame — which hands
            // NSScrollView a document exactly as big as its clip view, so there
            // is nothing to scroll: no scroller, and a wheel over the editor
            // correctly does nothing because the document already fits. A file
            // longer than the pane simply ended at the fold, with no way to
            // reach the rest. (The same editor on the web is a <textarea>, which
            // scrolls, so this was native-only.)
            //
            // The document is sized from its TEXT — but only when something that
            // could change that height has changed, because this is called on
            // every commit and laying out 155 KB of source per frame is not free.
            if docDirty || r.size != lastViewport {
                lastViewport = r.size
                docDirty = false
                sizeDocument(toViewport: r.size)
            }
            setPictureFrame(CGRect(origin: .zero, size: r.size))
        } else {
            let (top, h) = lineFrame(r)
            // (AppKit's cell keeps 2 points of its own either side of its text: the frame gives them back,
            // so the text stands at the field's padding, as in a browser)
            let own: CGFloat = 2, w = max(0, r.width - pad.left - pad.right) + 2 * own
            let y = clipBox.isFlipped ? top : r.height - top - h
            field?.frame = CGRect(x: off.x + pad.left - own, y: off.y + y, width: w, height: h)
            setPictureFrame(CGRect(x: pad.left - own, y: r.height - top - h, width: w, height: h))
        }
    }

    /// Where the single-line field sits in a box `r`: its top, measured down from the box's
    /// top, and its height. The LINE centred in the content box, as the web's input centres
    /// it — not the field's own box, whose cell insets sat the text 2–3 pt above a label
    /// beside it, and off the baseline TextInput reports for a row's `align = baseline`. The
    /// line is the font's (ascent + descent + leading, the measure a Text's line takes here);
    /// the field is placed so its own first baseline lands where that centred line's does.
    /// The field and its picture are both placed here, so nothing moves when one replaces
    /// the other.
    private func lineFrame(_ r: CGRect) -> (top: CGFloat, h: CGFloat) {
        let h = fieldHeight(r.height)
        let inner = r.height - pad.top - pad.bottom
        var top = pad.top + (inner - h) / 2
        if let f = field, let font = f.font {
            let line = font.ascender - font.descender + font.leading
            let baseline = pad.top + (inner - line) / 2 + font.ascender
            // the cell draws its text from the top of its title rect, so the field's
            // own baseline sits an ascender below that (its reported first-baseline
            // offset, 15 for an 18-tall field at 15 pt, is not where the glyphs land)
            let title = f.cell?.titleRect(forBounds: NSRect(x: 0, y: 0, width: max(1, r.width), height: h)) ?? .zero
            top = baseline - (title.minY + font.ascender)
        }
        return (top, h)
    }

    private func setPictureFrame(_ f: CGRect) {
        guard f != pictureFrame else { return }
        pictureFrame = f
        if !active { redrawPicture() }
    }

    // the observers live as long as the overlay: `remove()` also runs when a
    // field turns multi-line or back, and the new editor still needs them
    deinit {
        if let o = selectionObserver { NotificationCenter.default.removeObserver(o) }
        for o in undoObservers { NotificationCenter.default.removeObserver(o) }
    }

    func remove() {
        clipBox.removeFromSuperview()
        idleLayer.removeFromSuperlayer()
        field?.removeFromSuperview(); field = nil
        scroll?.removeFromSuperview(); scroll = nil; textView = nil
    }

    func hitTest(_ p: NSPoint) -> Bool {
        if let f = field { return f.frame.contains(p) }
        if let s = scroll { return s.frame.contains(p) }
        return false
    }

    /// Has anything changed that could change the document's height?
    private var docDirty = true
    private var lastViewport: CGSize = .zero

    /// Size the multiline document to its TEXT, which is what gives the scroll
    /// view something to scroll. At least the viewport, so a short file still
    /// fills the pane and clicking below the last line lands in the editor.
    private func sizeDocument(toViewport viewport: CGSize) {
        guard let tv = textView, let lm = tv.layoutManager, let tc = tv.textContainer else { return }
        let insetW = pad.left + pad.right, insetH = pad.top + pad.bottom
        // WRAPPING is a property of the container's width: bounded re-wraps to
        // the pane, unbounded lets long lines run and the scroll view carry them.
        tc.containerSize = NSSize(width: wraps ? max(1, viewport.width - insetW) : CGFloat.greatestFiniteMagnitude,
                                  height: CGFloat.greatestFiniteMagnitude)
        if wraps { tv.frame.size.width = viewport.width }
        lm.ensureLayout(for: tc)
        let used = lm.usedRect(for: tc)
        tv.frame.size = NSSize(width: max(viewport.width, ceil(used.width) + insetW),
                               height: max(viewport.height, ceil(used.height) + insetH))
    }
}

/// An editable's picture while nobody edits it (EditableOverlay.idleLayer).
final class IdleFieldLayer: CALayer {
    weak var owner: EditableOverlay?
    override init() {
        super.init()
        anchorPoint = .zero
        contentsScale = NSScreen.main?.backingScaleFactor ?? 2
        actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull(), "hidden": NSNull()]
    }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }
    override func draw(in ctx: CGContext) { owner?.drawPicture(in: ctx) }
}

/// A text view whose text container sits at its own top-left inset, so a field
/// padded unevenly ([top, right, bottom, left]) puts its text where the web's
/// textarea does — `textContainerInset` alone is the same on opposite sides.
final class InsetTextView: NSTextView {
    var insets = NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 0)
    /// The first line's baseline where a label's line puts it — the face centred in the
    /// default line, below the inset — which is the baseline TextInput reports for a row's
    /// `align = baseline`; the layout manager's own first line sat it a point lower.
    override var textContainerOrigin: NSPoint {
        var y = insets.top
        if let font = font, let lm = layoutManager {
            // where the first line's baseline actually lands in the container: the
            // first glyph's, else (an empty field) the layout manager's default
            var actual = lm.defaultBaselineOffset(for: font)
            if lm.numberOfGlyphs > 0 {
                actual = lm.lineFragmentRect(forGlyphAt: 0, effectiveRange: nil).minY + lm.location(forGlyphAt: 0).y
            }
            // …and where a label's line puts it: the face centred in the default line
            let line = lm.defaultLineHeight(for: font)
            y += (line - (font.ascender - font.descender)) / 2 + font.ascender - actual
        }
        return NSPoint(x: insets.left, y: y)
    }
}
