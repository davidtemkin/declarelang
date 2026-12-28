// TextLayer — text drawn at the baseline the RUNTIME chose, not the one a
// text control would choose for itself.
//
// CATextLayer lays text out with its own vertical rules; Declare's contract is
// exact and shared with the other two renderers (dom-backend setTextStyle):
// with the face's own line box the first baseline sits at the ascent from the
// top of the view's box, and a declared `lineHeight` puts half its difference
// from that box above each line and half below (the DOM's line-height, the
// canvas painter's halfLead). Matching that is
// the whole difference between "text appears" and pixel fidelity, so this
// layer draws the glyphs itself with Core Text at that baseline.
//
// Wrapping uses CTTypesetter over the box width — the same greedy line
// breaking the measurer's wrapLines() models, so a wrapped run occupies the
// lines the layout already assumed.

import AppKit
import CoreText

final class TextLayer: CALayer {
    /// The PICTURE's version — bumped by every property the drawing reads, so
    /// a cache of this layer's rendition (the frost sampler's) can key on
    /// identity + version instead of re-running Core Text per walk.
    private(set) var version = 0
    var attributed: NSAttributedString? { didSet { noteText(); lines = nil; wholeMeasured = false; version &+= 1; setNeedsDisplay() } }
    var wrap = false { didSet { lines = nil; wholeMeasured = false; version &+= 1; setNeedsDisplay() } }
    /// LINE CLAMP (measure.ts clampLines): at most this many lines, the last
    /// truncated with an ellipsis; a non-wrapping clamped run is one line.
    var maxLines = 0 { didSet { lines = nil; wholeMeasured = false; version &+= 1; setNeedsDisplay() } }
    var align: NSTextAlignment = .left { didSet { inks = nil; version &+= 1; setNeedsDisplay() } }
    /// Font ascent/descent for the run's style — the baseline contract.
    var ascent: CGFloat = 0 { didSet { version &+= 1; setNeedsDisplay() } }
    var descent: CGFloat = 0 { didSet { version &+= 1; setNeedsDisplay() } }
    /// Declared leading in POINTS (0 = the face's own ascent+descent). The
    /// runtime SIZES THE BOX with this, so a host that ignores it draws bunched
    /// lines inside a box sized for open ones — which is exactly what this did.
    var lineHeight: CGFloat = 0 { didSet { version &+= 1; setNeedsDisplay() } }
    /// Baseline-to-baseline distance actually used.
    var pitch: CGFloat { lineHeight > 0 ? lineHeight : ascent + descent }
    /// Half the declared line's difference from the face's own box: space above
    /// each line when the line is open, ink past its top when it is tight.
    private var halfLead: CGFloat { ((pitch - (ascent + descent)) / 2).rounded(.down) }   // the floor above, as the browser splits it
    /// How far the layer reaches ABOVE the box, so a tight line's ink is inside
    /// the backing store (set by fit).
    private var overTop: CGFloat = 0
    /// The view's own width, and how far the ink reaches past it on either side: a slanted letter
    /// leaning over the end of its word, a word longer than the box, a shadow. A browser paints
    /// these; the layer grows to hold them (set by fit).
    private var boxWidth: CGFloat = 0
    private var overLeft: CGFloat = 0, overRight: CGFloat = 0
    /// `textFill` — a ramp clipped to the glyphs, overriding the solid colour.
    var fillGradient: TextGradient? = nil { didSet { version &+= 1; setNeedsDisplay() } }

    private var lines: [CTLine]? { didSet { inks = nil } }
    /// Each line's ink, from its own start: the least and greatest x its glyphs' outlines reach, and
    /// how wide it is without the space it breaks after. The lines' own, whatever box they are in: a
    /// new width that breaks them no differently asks nothing of Core Text.
    private var inks: [(min: CGFloat, max: CGFloat, width: CGFloat)]?
    /// A one-line clamp's whole text as one line, typeset once per text, and
    /// its width. nil
    /// when there is no text or it holds a hard break (the clamp always cuts).
    private var whole: (line: CTLine, width: CGFloat)?
    private var wholeMeasured = false

    override init() {
        super.init()
        contentsScale = NSScreen.main?.backingScaleFactor ?? 2
        needsDisplayOnBoundsChange = true
        actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
    }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    /// Size the layer to the view's box, then let the glyph rows overflow it
    /// when the box is tighter than the rows themselves (a `lineHeight` under
    /// the font's ascent+descent — an odometer digit at 0.72 — which the DOM
    /// paints past the box, above the first line and below the last). A layer's
    /// backing store is its bounds, so a glyph outside them is never painted,
    /// whatever masksToBounds says: the bounds grow to the ink on both sides.
    func fit(box: CGSize, origin: CGPoint = .zero) {
        let w = max(box.width, 1), h = max(box.height, 1)
        if w != boxWidth {
            boxWidth = w
            if wrap { lines = nil }                  // the breaks were taken at the old width
            else if maxLines > 0 {
                // a one-line clamp at a new width: its whole text while that fits —
                // no typesetting per width — and its ellipsis re-taken at the new
                // width only when it cuts (one fitted before the box was laid out
                // must not keep a bare "…" after the box grows)
                if let wl = wholeLine(), wl.width <= w { lines = [wl.line] } else { lines = nil }
            }
        }
        let ls = lines ?? buildLines()
        if lines == nil { lines = ls }
        (overLeft, overRight) = overhang(ls)
        let full = w + overLeft + overRight, origin = CGPoint(x: origin.x - overLeft, y: origin.y)
        let n = CGFloat(max(ls.count, 1))
        overTop = ceil(max(0, -halfLead))
        let inkBottom = halfLead + (n - 1) * pitch + ascent + descent
        let need = overTop + ceil(max(h, n * pitch, inkBottom))
        if need > h {
            bounds = CGRect(origin: .zero, size: CGSize(width: full, height: need))
            position = CGPoint(x: origin.x, y: origin.y + h + overTop - need)
        } else {
            bounds = CGRect(origin: .zero, size: CGSize(width: full, height: h))
            position = origin
        }
    }

    /// How far the lines' ink reaches past the box's sides, in whole points.
    private func overhang(_ ls: [CTLine]) -> (CGFloat, CGFloat) {
        let ks = inks ?? ls.map { line in
            let ink = GlyphInk.sides(of: line)
            return (min: ink.min, max: ink.max, width: align == .left ? 0 : Self.width(of: line))
        }
        if inks == nil { inks = ks }
        var l: CGFloat = 0, r: CGFloat = 0
        for k in ks where k.max > k.min {
            let x = lineX(k.width)
            l = max(l, -(x + k.min)); r = max(r, x + k.max - boxWidth)
        }
        if let sh = shadow { l = max(0, l + sh.shadowBlurRadius - sh.shadowOffset.width); r = max(0, r + sh.shadowBlurRadius + sh.shadowOffset.width) }
        return (l > 0.05 ? ceil(l) : 0, r > 0.05 ? ceil(r) : 0)
    }
    /// The text's own shadow, and whether it reads from the right: asked once per text.
    private var shadow: NSShadow?
    private var fromRight = false
    private func noteText() {
        guard let a = attributed, a.length > 0 else { shadow = nil; fromRight = false; return }
        shadow = a.attribute(.shadow, at: 0, effectiveRange: nil) as? NSShadow
        fromRight = (a.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.baseWritingDirection == .rightToLeft
    }

    private func wholeLine() -> (line: CTLine, width: CGFloat)? {
        if wholeMeasured { return whole }
        wholeMeasured = true
        whole = nil
        guard let a = attributed, a.length > 0 else { return nil }
        let s = a.string as NSString
        if s.rangeOfCharacter(from: .newlines).location != NSNotFound { return nil }
        let line = CTTypesetterCreateLine(CTTypesetterCreateWithAttributedString(a), CFRange(location: 0, length: a.length))
        whole = (line, CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)))
        return whole
    }

    /// Break into lines once per (text, width) — CTTypesetter answers the same
    /// greedy breaks the runtime measured with.
    private func buildLines() -> [CTLine] {
        guard let a = attributed, a.length > 0 else { return [] }
        let clamp = max(maxLines, 0)
        if !wrap && clamp == 0 { return [CTLineCreateWithAttributedString(a)] }
        let width = boxWidth > 0 ? boxWidth : .greatestFiniteMagnitude
        if !wrap { return [oneLine(a, width: width)] }
        let ts = CTTypesetterCreateWithAttributedString(a)
        let breaker = BrowserBreaker(a, typesetter: ts)
        var out: [CTLine] = []
        var start = 0
        while start < a.length {
            let count = breaker.next(from: start, width: width)
            if count <= 0 { break }
            if clamp > 0 && out.count == clamp - 1 && (start + count < a.length || wider(ts, start, count, than: width)) {
                // the last kept line, ended with an ellipsis by the shared rule
                // (measure.ts ellipsize — what the DOM and the canvas show): whole
                // words dropped from ITS end until it and the ellipsis fit, then
                // characters if one word alone is too long
                out.append(ellipsized(a, from: start, count: count, width: width))
                return out
            }
            out.append(CTTypesetterCreateLine(ts, CFRange(location: start, length: count)))
            start += count
        }
        return out
    }

    /// Is the line at `start` wider than the box: one word too long to wrap?
    private func wider(_ ts: CTTypesetter, _ start: Int, _ count: Int, than width: CGFloat) -> Bool {
        let l = CTTypesetterCreateLine(ts, CFRange(location: start, length: count))
        return CGFloat(CTLineGetTypographicBounds(l, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(l)) > width + 0.5
    }

    /// A clamped run that does not wrap: its first hard line, cut at a letter where it is wider than the
    /// box or more lines follow it (measure.ts ellipsizeLetters). As much of its start is kept as fits
    /// with the ellipsis after it: whole characters as a person counts them, no space left at the end.
    private func oneLine(_ a: NSAttributedString, width: CGFloat) -> CTLine {
        let ns = a.string as NSString
        let br = ns.range(of: "\n")
        let length = br.location == NSNotFound ? ns.length : br.location
        if br.location == NSNotFound {
            let whole = CTLineCreateWithAttributedString(a)
            // (a box sized to its text may come out a fraction under Core Text's own width)
            if CGFloat(CTLineGetTypographicBounds(whole, nil, nil, nil)) <= width + 0.5 { return whole }
        }
        var ends = [0]                              // where each character ends, in the string's own units
        for c in ns.substring(to: length) { ends.append(ends[ends.count - 1] + c.utf16.count) }
        func head(_ n: Int) -> CTLine {
            var e = ends[n]
            while e > 0, let u = Unicode.Scalar(ns.character(at: e - 1)), CharacterSet.whitespacesAndNewlines.contains(u) { e -= 1 }
            let m = NSMutableAttributedString(attributedString: a.attributedSubstring(from: NSRange(location: 0, length: e)))
            m.append(NSAttributedString(string: "\u{2026}", attributes: a.attributes(at: max(0, e - 1), effectiveRange: nil)))
            return CTLineCreateWithAttributedString(m)
        }
        var lo = 0, hi = ends.count - 1
        while lo < hi {
            let mid = (lo + hi + 1) / 2
            if CGFloat(CTLineGetTypographicBounds(head(mid), nil, nil, nil)) <= width { lo = mid } else { hi = mid - 1 }
        }
        return head(lo)
    }

    /// A line's text with an ellipsis, cut as `measure.ts ellipsize` cuts it.
    private func ellipsized(_ a: NSAttributedString, from start: Int, count: Int, width: CGFloat) -> CTLine {
        let ns = a.string as NSString
        var end = start + count
        func trimmed(_ e: Int) -> Int { var e = e; while e > start, [32, 9, 10].contains(ns.character(at: e - 1)) { e -= 1 }; return e }
        func line(_ e: Int) -> CTLine {
            let m = NSMutableAttributedString(attributedString: a.attributedSubstring(from: NSRange(location: start, length: e - start)))
            let attrs = a.attributes(at: max(start, e - 1), effectiveRange: nil)
            m.append(NSAttributedString(string: "\u{2026}", attributes: attrs))
            return CTLineCreateWithAttributedString(m)
        }
        end = trimmed(end)
        while end > start, CGFloat(CTLineGetTypographicBounds(line(end), nil, nil, nil)) > width {
            let space = ns.rangeOfCharacter(from: .whitespaces, options: .backwards, range: NSRange(location: start, length: end - start))
            if space.location != NSNotFound && space.location > start { end = trimmed(space.location) }
            else { end = ns.rangeOfComposedCharacterSequence(at: end - 1).location }
        }
        return line(end)
    }

    /// How wide a line is: the space it breaks after HANGS, as it does on the web, and takes no part
    /// in centring or right-aligning it.
    private static func width(of line: CTLine) -> CGFloat {
        CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(line))
    }
    /// Where a line that wide starts, from the box's left side.
    private func lineX(_ w: CGFloat) -> CGFloat {
        if align == .left { return 0 }
        // one wider than the box runs over its far side, however it is aligned
        if w > boxWidth + 0.5 { return fromRight ? boxWidth - w : 0 }
        return align == .center ? (boxWidth - w) / 2 : align == .right ? boxWidth - w : 0
    }

    /// Where line `i`'s origin sits, in the layer's own bottom-up space.
    private func origin(of line: CTLine, index i: Int) -> CGPoint {
        let x = overLeft + (align == .left ? 0 : lineX(Self.width(of: line)))
        // Text is laid top-down from the box's top; the layer is bottom-up.
        let baseline = overTop + halfLead + ascent + CGFloat(i) * pitch
        return CGPoint(x: x, y: bounds.height - baseline)
    }

    /// Instrumentation: how much of a frame is spent drawing plain text, and
    /// how much of that is line breaking. Off unless the stats window is open.
    nonisolated(unsafe) static var drawCount = 0
    nonisolated(unsafe) static var drawMs = 0.0
    nonisolated(unsafe) static var buildCount = 0
    nonisolated(unsafe) static var statsOn = false

    override func draw(in ctx: CGContext) {
        let t0 = TextLayer.statsOn ? CFAbsoluteTimeGetCurrent() : 0
        defer { if TextLayer.statsOn { TextLayer.drawCount += 1; TextLayer.drawMs += (CFAbsoluteTimeGetCurrent() - t0) * 1000 } }
        if lines == nil, TextLayer.statsOn { TextLayer.buildCount += 1 }
        let ls = lines ?? buildLines()
        if lines == nil { lines = ls }
        guard !ls.isEmpty else { return }
        ctx.saveGState()
        ctx.setAllowsAntialiasing(true)
        ctx.setShouldSmoothFonts(true)
        ctx.setShouldSubpixelPositionFonts(true)
        ctx.setShouldSubpixelQuantizeFonts(true)
        drawOutline(ls, in: ctx)
        if let g = fillGradient {
            drawGradientFilled(ls, g, in: ctx)
        } else {
            // Baselines are placed in the layer's own y-up space, so the glyphs
            // need no per-line flip: CTLineDraw draws upright as it is.
            for (i, line) in ls.enumerated() {
                ctx.textPosition = origin(of: line, index: i)
                CTLineDraw(line, ctx)
            }
        }
        ctx.restoreGState()
    }

    /// The outline (`TextEngine.outlineKey`), UNDER the fill: each line again,
    /// stroke only, at the outline's full width, so the fill drawn after covers
    /// its inner half — CSS `-webkit-text-stroke` with `paint-order: stroke`.
    /// Without the glyph shadow, which the fill pass casts.
    private func drawOutline(_ ls: [CTLine], in ctx: CGContext) {
        guard let a = attributed, a.length > 0,
              let o = a.attribute(TextEngine.outlineKey, at: 0, effectiveRange: nil) as? [Any], o.count == 2,
              let w = (o[0] as? NSNumber)?.doubleValue, let color = o[1] as? NSColor else { return }
        for (i, line) in ls.enumerated() {
            let r = CTLineGetStringRange(line)
            guard r.location >= 0, r.location + r.length <= a.length else { continue }
            let m = NSMutableAttributedString(attributedString: a.attributedSubstring(from: NSRange(location: r.location, length: r.length)))
            let full = NSRange(location: 0, length: m.length)
            m.removeAttribute(.shadow, range: full)
            m.enumerateAttribute(.font, in: full) { v, rr, _ in
                guard let f = v as? NSFont else { return }
                m.addAttribute(.strokeWidth, value: w / Double(f.pointSize) * 100, range: rr)   // positive: stroke only
            }
            m.addAttribute(.strokeColor, value: color, range: full)
            let under = CTLineCreateWithAttributedString(m)
            ctx.textPosition = origin(of: line, index: i)
            CTLineDraw(under, ctx)
        }
    }

    /// `textFill`: build the union of the glyph outlines, clip to it, and run the
    /// ramp across the layer's box.
    ///
    /// The outlines are collected as a PATH rather than drawn in
    /// `.clip` text mode: a clip is an intersection, so clipping line by line
    /// would leave nothing once a run has more than one line.
    private func drawGradientFilled(_ ls: [CTLine], _ g: TextGradient, in ctx: CGContext) {
        let path = CGMutablePath()
        for (i, line) in ls.enumerated() {
            let o = origin(of: line, index: i)
            for run in (CTLineGetGlyphRuns(line) as? [CTRun] ?? []) {
                let attrs = CTRunGetAttributes(run) as NSDictionary
                guard let fontRef = attrs[kCTFontAttributeName as String] else { continue }
                let font = fontRef as! CTFont
                let count = CTRunGetGlyphCount(run)
                guard count > 0 else { continue }
                var glyphs = [CGGlyph](repeating: 0, count: count)
                var pos = [CGPoint](repeating: .zero, count: count)
                let all = CFRange(location: 0, length: count)
                CTRunGetGlyphs(run, all, &glyphs)
                CTRunGetPositions(run, all, &pos)
                for j in 0..<count {
                    guard let gp = CTFontCreatePathForGlyph(font, glyphs[j], nil) else { continue }
                    var t = CGAffineTransform(translationX: o.x + pos[j].x, y: o.y + pos[j].y)
                    path.addPath(gp, transform: t)
                }
            }
        }
        guard !path.isEmpty,
              let cs = CGColorSpace(name: CGColorSpace.sRGB),
              let ramp = CGGradient(colorsSpace: cs, colors: g.colors as CFArray,
                                    locations: g.locations) else { return }
        // The glyph shadow (the run's NSShadow, which CTLineDraw would have
        // painted) lands with the filled glyphs as ONE shape: set on the context
        // and composited through a transparency layer — set on the clipped ramp
        // it would be clipped away with it, and a gradient-filled word lost its
        // shadow.
        var shadow: NSShadow?
        if let first = ls.first, let run = (CTLineGetGlyphRuns(first) as? [CTRun])?.first {
            shadow = (CTRunGetAttributes(run) as NSDictionary)[NSAttributedString.Key.shadow] as? NSShadow
        }
        ctx.saveGState()
        if let sh = shadow {
            ctx.setShadow(offset: sh.shadowOffset, blur: sh.shadowBlurRadius, color: (sh.shadowColor as? NSColor)?.cgColor)
            ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        }
        defer { if shadow != nil { ctx.endTransparencyLayer() }; ctx.restoreGState() }
        ctx.saveGState()
        ctx.addPath(path)
        ctx.clip()
        // The CSS compass (0 = up, clockwise) over the box, in this y-UP space —
        // the same arithmetic applyGradient() uses, with no flip to cancel.
        let rad = g.angle * .pi / 180
        let dx = sin(rad) / 2, dy = cos(rad) / 2
        let c = CGPoint(x: overLeft + boxWidth / 2, y: bounds.midY)
        let start = CGPoint(x: c.x - dx * boxWidth, y: c.y - dy * bounds.height)
        let end = CGPoint(x: c.x + dx * boxWidth, y: c.y + dy * bounds.height)
        ctx.drawLinearGradient(ramp, start: start, end: end,
                               options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        ctx.restoreGState()
    }
}


/// How far a line's ink reaches to either side. Only the letters at its ends can reach past it, so
/// only those are asked: the first two and the last two that draw anything, in the order they stand.
/// A letter's own reach is its font's to say, once.
private enum GlyphInk {
    nonisolated(unsafe) private static var reach: [CTFont: [CGGlyph: (CGFloat, CGFloat)]] = [:]
    nonisolated(unsafe) private static var lastFont: CTFont?
    nonisolated(unsafe) private static var known: [CGGlyph: (CGFloat, CGFloat)] = [:]

    static func sides(of line: CTLine) -> (min: CGFloat, max: CGFloat) {
        guard let runs = CTLineGetGlyphRuns(line) as? [CTRun], !runs.isEmpty else { return (0, 0) }
        var lo = CGFloat.greatestFiniteMagnitude, hi = -CGFloat.greatestFiniteMagnitude
        func ends(_ order: any Sequence<CTRun>, fromStart: Bool) {
            var left = 2
            for run in order {
                let n = CTRunGetGlyphCount(run)
                use(fontOf(run))
                var j = fromStart ? 0 : n - 1
                while j >= 0, j < n {
                    var g = CGGlyph(0), p = CGPoint.zero
                    CTRunGetGlyphs(run, CFRange(location: j, length: 1), &g)
                    let (a, b) = side(g)
                    if b > a {
                        CTRunGetPositions(run, CFRange(location: j, length: 1), &p)
                        lo = Swift.min(lo, p.x + a); hi = Swift.max(hi, p.x + b)
                        left -= 1
                        if left == 0 { return }
                    }
                    j += fromStart ? 1 : -1
                }
            }
        }
        ends(runs, fromStart: true)
        ends(runs.reversed(), fromStart: false)
        return hi > lo ? (lo, hi) : (0, 0)
    }
    private static func fontOf(_ run: CTRun) -> CTFont {
        let v = CFDictionaryGetValue(CTRunGetAttributes(run), Unmanaged.passUnretained(kCTFontAttributeName).toOpaque())
        return v.map { Unmanaged<CTFont>.fromOpaque($0).takeUnretainedValue() } ?? NSFont.systemFont(ofSize: 13)
    }
    private static func use(_ f: CTFont) {
        if f === lastFont { return }
        if let l = lastFont { if reach.count > 64 { reach.removeAll() }; reach[l] = known }
        lastFont = f
        known = reach[f] ?? [:]
    }
    private static func side(_ g: CGGlyph) -> (CGFloat, CGFloat) {
        if let k = known[g] { return k }
        var r = CGRect.zero, one = g
        CTFontGetBoundingRectsForGlyphs(lastFont!, .horizontal, &one, &r, 1)
        let k = r.isNull || r.width <= 0 ? (CGFloat(0), CGFloat(0)) : (r.minX, r.maxX)
        known[g] = k
        return k
    }
}

/// Greedy line filling over the BROWSER's break opportunities (LineBreaks),
/// with Core Text's advances: a line takes the furthest opportunity whose
/// text, less the spaces it ends with, fits the width; a word wider than the
/// line overflows on a line of its own (`overflow-wrap: normal`), as a box of
/// text does on the web. Hard breaks end a line wherever they fall.
final class BrowserBreaker {
    private let text: NSString
    private let full: CTLine
    /// THE COMMON CASE ANSWERED FIRST: a left-to-right line with no hard break
    /// and no trailing space fits whole when its typographic width does — a
    /// label, most text on screen. That width is the line's end offset but for
    /// the last bits of a double (~1e-14), so it decides only when it is clearly
    /// on one side of the limit; nearer than FIT_EPS, and for every other line,
    /// the offsets decide exactly as below. nil: not such a line.
    private let wholeWidth: CGFloat?
    private static let FIT_EPS: CGFloat = 1e-6
    private lazy var opps: [Int] = LineBreaks.opportunities(text as String)
    /// Every string index's caret offset, taken in ONE pass over the line —
    /// built only when a line has to break. `CTLineGetOffsetForStringIndex`
    /// walks the line's carets on each call, and a break asks it twice per
    /// candidate, so a long line cost its length × its breaks. The pass gives
    /// the same number at every index it reports (held against the per-index
    /// answer over emoji, combining marks, CJK, Thai, tabs, bidi); an index it
    /// does not report (a line's end, the inside of a cluster) is asked the
    /// per-index way, and a line with a right-to-left run is asked that way
    /// throughout (xs nil).
    private lazy var xs: [CGFloat]? = BrowserBreaker.carets(full, text.length, ltr: ltr)
    private let ltr: Bool

    init(_ a: NSAttributedString, typesetter: CTTypesetter) {
        text = a.string as NSString
        full = CTTypesetterCreateLine(typesetter, CFRange(location: 0, length: a.length))
        ltr = !(CTLineGetGlyphRuns(full) as! [CTRun]).contains { CTRunGetStatus($0).contains(.rightToLeft) }
        let n = text.length
        let plain = ltr && n > 0
            && text.rangeOfCharacter(from: .newlines).location == NSNotFound
            && text.character(at: n - 1) != 32 && text.character(at: n - 1) != 9
        wholeWidth = plain ? CGFloat(CTLineGetTypographicBounds(full, nil, nil, nil)) : nil
    }

    private static func carets(_ line: CTLine, _ n: Int, ltr: Bool) -> [CGFloat]? {
        guard ltr else { return nil }
        var t = [CGFloat](repeating: .nan, count: n + 1)
        CTLineEnumerateCaretOffsets(line) { off, i, leading, _ in
            if leading, i >= 0, i < n, t[i].isNaN { t[i] = CGFloat(off) }
        }
        return t
    }

    private func x(_ i: Int) -> CGFloat {
        if let xs, i < xs.count, !xs[i].isNaN { return xs[i] }
        return CTLineGetOffsetForStringIndex(full, i, nil)
    }
    private func isSpace(_ i: Int) -> Bool { let c = text.character(at: i); return c == 32 || c == 9 }

    /// The width of [start, end) as a line shows it: trailing spaces hang.
    private func width(_ start: Int, _ end: Int) -> CGFloat {
        var e = end
        while e > start, isSpace(e - 1) { e -= 1 }
        return abs(x(e) - x(start))
    }

    /// How many UTF-16 units the line starting at `start` takes.
    func next(from start: Int, width limit: CGFloat) -> Int {
        let n = text.length
        if start == 0, let w = wholeWidth, abs(w - limit) > BrowserBreaker.FIT_EPS, w <= limit { return n }
        // a hard break ends the line (the newline goes with it)
        let nl = text.rangeOfCharacter(from: .newlines, options: [], range: NSRange(location: start, length: n - start))
        let hard = nl.location == NSNotFound ? n : nl.location
        if width(start, hard) <= limit { return (hard < n ? hard + 1 : n) - start }
        var best = -1
        for o in opps where o > start && o < hard {
            if width(start, o) <= limit { best = o } else { break }
        }
        if best < 0 {
            // nothing fits: the first word overflows on its own line
            best = opps.first(where: { $0 > start && $0 < hard }) ?? hard
            if best == hard { return (hard < n ? hard + 1 : n) - start }
        }
        return best - start
    }
}
