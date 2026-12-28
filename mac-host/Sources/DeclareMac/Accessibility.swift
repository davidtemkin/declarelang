// Accessibility — a program's semantic tree as NSAccessibility elements (docs/system-design/
// accessibility.md §5.4), so VoiceOver, Voice Control, Switch Control and every other client of the
// platform's accessibility API read and work a program as they do any app.
//
// The RUNTIME decides what is there: roles, names, values, states, reading order, what may be done —
// one tree for every platform (runtime semantics.ts). This presents it: an AXNode per node, matched by
// the runtime's id from one tree to the next, so an element a client holds stays the same element while
// its view lives. A request goes back to the runtime, which does what the keyboard would have done.
//
// NOTHING HERE RUNS until a client asks this window for its accessibility: the first question starts the
// runtime's side (`__declareSemantics`), and the tree follows a moment later.

import AppKit

/// One node, as assistive technology is given it.
final class AXNode: NSAccessibilityElement {
    fileprivate(set) var id = -1
    fileprivate var node: [String: Any] = [:]
    fileprivate weak var view: DeclareView?
    fileprivate weak var up: AnyObject?
    fileprivate(set) var kids: [AXNode] = []
    /// A document's node with no box of its own: where its words are, in the document's flow.
    fileprivate var words: NSRange?
    /// The language its program says it is in (BCP-47); nil: it says none, and the person's own voice reads it.
    fileprivate var language: String?

    var kind: String { node["role"] as? String ?? "group" }
    private func has(_ s: String) -> Bool { (node["states"] as? [String])?.contains(s) ?? false }
    /// (what is disabled does nothing, though its role would)
    private func can(_ s: String) -> Bool { !has("disabled") && (node["actions"] as? [String])?.contains(s) ?? false }
    private var numbers: [String: Any]? { node["value"] as? [String: Any] }
    fileprivate var focusedNow: Bool { has("focused") }
    fileprivate var flowId: Int? { (node["flow"] as? NSNumber)?.intValue }

    /// The platform's role and subrole for each of the runtime's (accessibility.md §5.5).
    private static let roles: [String: (NSAccessibility.Role, NSAccessibility.Subrole?)] = [
        "button": (.button, nil), "toggle": (.checkBox, .toggle), "checkbox": (.checkBox, nil), "switch": (.checkBox, .switch),
        "radio": (.radioButton, nil), "radioGroup": (.radioGroup, nil), "slider": (.slider, nil), "spinButton": (.incrementor, nil),
        "progress": (.progressIndicator, nil), "meter": (.levelIndicator, nil), "link": (.link, nil), "image": (.image, nil),
        "text": (.staticText, nil), "heading": (NSAccessibility.Role(rawValue: "AXHeading"), nil),
        "list": (.list, .contentList), "listItem": (.group, nil), "grid": (.table, nil), "row": (.row, .tableRow),
        "cell": (.cell, nil), "columnHeader": (.cell, nil), "rowHeader": (.cell, nil),
        "tabList": (.tabGroup, nil), "tab": (.radioButton, .tabButtonSubrole), "tabPanel": (.group, nil),
        "menu": (.menu, nil), "menuBar": (.menuBar, nil), "menuItem": (.menuItem, nil), "menuItemRadio": (.menuItem, nil),
        "dialog": (.group, .dialog), "alertDialog": (.group, .systemDialog), "group": (.group, nil), "toolbar": (.toolbar, nil),
        "status": (.group, NSAccessibility.Subrole(rawValue: "AXApplicationStatus")), "listbox": (.list, nil), "option": (.staticText, nil),
        "tree": (.outline, nil), "treeItem": (.row, .outlineRow), "combobox": (.comboBox, nil), "separator": (.splitter, nil),
        "textField": (.textField, nil), "searchBox": (.textField, .searchField),
        "navigation": (.group, NSAccessibility.Subrole(rawValue: "AXLandmarkNavigation")), "main": (.group, NSAccessibility.Subrole(rawValue: "AXLandmarkMain")),
        "search": (.group, NSAccessibility.Subrole(rawValue: "AXLandmarkSearch")), "banner": (.group, NSAccessibility.Subrole(rawValue: "AXLandmarkBanner")),
        "complementary": (.group, NSAccessibility.Subrole(rawValue: "AXLandmarkComplementary")),
    ]

    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { Self.roles[kind]?.0 ?? .group }
    override func accessibilitySubrole() -> NSAccessibility.Subrole? {
        if kind == "textField", has("concealed") { return .secureTextField }
        return Self.roles[kind]?.1
    }
    override func accessibilityIdentifier() -> String? { id >= 0 ? "view-\(id)" : nil }
    override func accessibilityParent() -> Any? { up }
    override func accessibilityWindow() -> Any? { view?.window }
    override func accessibilityTopLevelUIElement() -> Any? { view?.window }
    override func accessibilityChildren() -> [Any]? { kids.map { $0.presented } }
    /// A text field being edited is the platform's own field, with its caret and selection; any other
    /// node, and a field at rest, is this element.
    fileprivate var presented: Any {
        guard kind == "textField" || kind == "searchBox", let f = flowId, let native = view?.bridge.tree?.node(f)?.editable?.nativeElement else { return self }
        native.setAccessibilityLabel(name)
        native.setAccessibilityHelp(node["hint"] as? String)
        return native
    }

    fileprivate var name: String { node["name"] as? String ?? "" }
    override func accessibilityLabel() -> String? { kind == "text" || kind == "option" ? nil : name.isEmpty ? nil : name }
    override func accessibilityTitle() -> String? { nil }
    override func accessibilityHelp() -> String? {
        // what is wrong is said with it
        [node["error"] as? String, node["hint"] as? String].compactMap { $0 }.joined(separator: ". ").nilIfEmpty
    }
    override func accessibilityValue() -> Any? {
        switch kind {
        case "text", "option": return name
        case "textField", "searchBox": return numbers?["text"] as? String ?? ""
        case "checkbox", "switch", "radio", "toggle", "menuItemRadio":
            return NSNumber(value: has("checked") || has("pressed") ? 1 : 0)
        case "tab": return NSNumber(value: has("selected") ? 1 : 0)
        case "heading": return node["level"] as? NSNumber
        default:
            if let t = numbers?["text"] as? String, !t.isEmpty, kind == "combobox" { return t }
            return numbers?["now"] as? NSNumber
        }
    }
    override func accessibilityValueDescription() -> String? { kind == "textField" || kind == "searchBox" ? nil : (numbers?["text"] as? String)?.nilIfEmpty }
    override func accessibilityMinValue() -> Any? { numbers?["min"] as? NSNumber }
    override func accessibilityMaxValue() -> Any? { numbers?["max"] as? NSNumber }
    override func isAccessibilityEnabled() -> Bool { !has("disabled") }
    override func isAccessibilitySelected() -> Bool { has("selected") || has("active") }
    override func isAccessibilityExpanded() -> Bool { has("expanded") }
    override func isAccessibilityRequired() -> Bool { has("required") }
    override func isAccessibilityModal() -> Bool { has("modal") }
    override func accessibilityRowCount() -> Int { (node["rowCount"] as? NSNumber)?.intValue ?? kids.filter { $0.kind == "row" }.count }
    override func accessibilityIndex() -> Int { max(0, ((node["rowIndex"] as? NSNumber)?.intValue ?? 1) - 1) }
    override func accessibilityRows() -> [Any]? { kind == "grid" || kind == "tree" ? kids.filter { $0.kind == "row" || $0.kind == "treeItem" } : nil }
    override func accessibilitySelectedChildren() -> [Any]? { kids.filter { $0.isAccessibilitySelected() } }
    override func accessibilityTabs() -> [Any]? { kind == "tabList" ? kids : nil }
    override func accessibilityURL() -> URL? { (node["href"] as? String).flatMap { URL(string: $0) } }
    override func accessibilitySortDirection() -> NSAccessibilitySortDirection { has("sorted ascending") ? .ascending : has("sorted descending") ? .descending : .unknown }

    // The language has no method in the protocol: it is an attribute by name (NSAccessibilityLanguageAttribute,
    // macOS 26; the name browsers have given it for longer).
    private static let languageName = NSAccessibility.Attribute(rawValue: "AXLanguage")
    override func accessibilityAttributeNames() -> [NSAccessibility.Attribute] {
        super.accessibilityAttributeNames() + (language != nil ? [Self.languageName] : [])
    }
    override func accessibilityAttributeValue(_ attribute: NSAccessibility.Attribute) -> Any? {
        attribute == Self.languageName ? language : super.accessibilityAttributeValue(attribute)
    }

    // ── where it is ──
    /// Its box in the window's model space (top-left origin).
    fileprivate func box() -> CGRect {
        if let f = node["frame"] as? [String: Any] {
            func n(_ k: String) -> CGFloat { CGFloat((f[k] as? NSNumber)?.doubleValue ?? 0) }
            return CGRect(x: n("x"), y: n("y"), width: n("width"), height: n("height"))
        }
        // a document's block, by its laid-out lines; a list or a table, by what it holds
        if let w = words, let f = flowId, let tree = view?.bridge.tree, let r = tree.richRect(id: f, w) { return r }
        let held = kids.reduce(CGRect.null) { let b = $1.box(); return b.isEmpty ? $0 : $0.union(b) }
        // (one the document is cut before: the document's own box)
        if held.isNull, let f = flowId, let tree = view?.bridge.tree, let n = tree.node(f) { return CGRect(origin: tree.absOrigin(n), size: n.box.size) }
        return held
    }
    override func accessibilityFrame() -> NSRect {
        guard let v = view, let win = v.window else { return .zero }
        let b = box()
        guard !b.isNull else { return .zero }
        return win.convertToScreen(v.convert(CGRect(x: b.minX, y: v.bounds.height - b.maxY, width: b.width, height: b.height), to: nil))
    }
    override func accessibilityActivationPoint() -> NSPoint { let f = accessibilityFrame(); return NSPoint(x: f.midX, y: f.midY) }

    // ── what is asked of it ──
    @discardableResult fileprivate func ask(_ action: String, _ arg: String = "") -> Bool {
        let target = id >= 0 ? id : (node["of"] as? NSNumber)?.intValue ?? -1
        guard target >= 0, let b = view?.bridge else { return false }
        b.call("__declareSemanticRequest", [target, action, arg])
        b.needsFrame()
        return true
    }
    override func accessibilityPerformPress() -> Bool {
        if let href = node["href"] as? String { return ask("follow", href) }
        return can("press") ? ask("press") : false
    }
    override func accessibilityPerformPick() -> Bool { can("press") ? ask("press") : false }
    override func accessibilityPerformIncrement() -> Bool { can("increment") ? ask("increment") : false }
    override func accessibilityPerformDecrement() -> Bool { can("decrement") ? ask("decrement") : false }
    override func accessibilityPerformCancel() -> Bool { can("escape") ? ask("escape") : false }
    override func accessibilityPerformShowMenu() -> Bool { can("showMenu") ? ask("showMenu") : false }
    override func isAccessibilityFocused() -> Bool { focusedNow }
    override func setAccessibilityFocused(_ on: Bool) { if on { ask("scroll"); ask("focus") } }
    /// Only what it can do is offered: a client lists what a selector is allowed for.
    override func isAccessibilitySelectorAllowed(_ s: Selector) -> Bool {
        switch s {
        case #selector(accessibilityPerformPress): return can("press")
        case #selector(accessibilityPerformPick): return can("press") && (kind == "menuItem" || kind == "menuItemRadio")
        case #selector(accessibilityPerformIncrement): return can("increment")
        case #selector(accessibilityPerformDecrement): return can("decrement")
        case #selector(accessibilityPerformCancel): return can("escape")
        case #selector(accessibilityPerformShowMenu): return can("showMenu")
        case #selector(accessibilityPerformConfirm), #selector(accessibilityPerformRaise), #selector(accessibilityPerformDelete), #selector(accessibilityPerformShowAlternateUI), #selector(accessibilityPerformShowDefaultUI): return false
        case #selector(isAccessibilityExpanded): return has("expanded") || has("collapsed")
        case #selector(accessibilityMinValue): return numbers?["min"] != nil
        case #selector(accessibilityMaxValue): return numbers?["max"] != nil
        case #selector(accessibilityRowCount), #selector(accessibilityRows): return kind == "grid" || kind == "tree" || node["rowCount"] != nil
        case #selector(accessibilityTabs): return kind == "tabList"
        case #selector(accessibilityURL): return node["href"] != nil
        case #selector(isAccessibilityRequired): return has("required")
        case #selector(accessibilitySortDirection): return has("sorted ascending") || has("sorted descending")
        default: return super.isAccessibilitySelectorAllowed(s)
        }
    }

    // A client brings an element into view as its cursor reaches it, with the platform's own action for
    // it: a long list then builds the rows it comes to.
    override func accessibilityActionNames() -> [NSAccessibility.Action] {
        [NSAccessibility.Action(rawValue: "AXScrollToVisible")] + (can("press") ? [.press] : []) + (can("increment") ? [.increment] : [])
            + (can("decrement") ? [.decrement] : []) + (can("escape") ? [.cancel] : []) + (can("showMenu") ? [.showMenu] : [])
    }
    override func accessibilityPerformAction(_ action: NSAccessibility.Action) {
        switch action {
        case .press: _ = accessibilityPerformPress()
        case .increment: _ = accessibilityPerformIncrement()
        case .decrement: _ = accessibilityPerformDecrement()
        case .cancel: _ = accessibilityPerformCancel()
        case .showMenu: _ = accessibilityPerformShowMenu()
        default: if action.rawValue == "AXScrollToVisible" { ask("scroll") }
        }
    }

    /// The deepest node at a point of the screen.
    fileprivate func at(_ p: NSPoint) -> AXNode? {
        for k in kids.reversed() { if let hit = k.at(p) { return hit } }
        return accessibilityFrame().contains(p) ? self : nil
    }
    /// As one line a node, for the control channel: what a client would read.
    fileprivate func told(_ depth: Int = 0) -> String {
        let v = accessibilityValue().map { " = \($0)" } ?? "", f = accessibilityFrame()
        let acts = ["press", "increment", "decrement", "escape", "showMenu"].filter { can($0) }
        let line = String(repeating: "  ", count: depth) + (accessibilityRole()?.rawValue ?? "-") + (accessibilitySubrole().map { "/" + $0.rawValue } ?? "")
            + (accessibilityLabel().map { " \"\($0)\"" } ?? "") + v + (accessibilityValueDescription().map { " (\($0))" } ?? "")
            + (isAccessibilityEnabled() ? "" : " disabled") + (focusedNow ? " focused" : "") + (acts.isEmpty ? "" : " {\(acts.joined(separator: ","))}")
            + (language.map { " lang=\($0)" } ?? "") + " [\(Int(f.width))x\(Int(f.height))]"
        return ([line] + kids.map { $0.told(depth + 1) }).joined(separator: "\n")
    }
}

private extension String { var nilIfEmpty: String? { isEmpty ? nil : self } }
private extension NSAccessibility.Subrole { static let tabButtonSubrole = NSAccessibility.Subrole(rawValue: "AXTabButton") }

/// A window's tree, kept from one sent to the next.
final class AXTree {
    private unowned let view: DeclareView
    private(set) var top: [AXNode] = []
    private var byId: [Int: AXNode] = [:]
    private var started = false
    private var focused: AXNode?
    init(view: DeclareView) { self.view = view }

    /// A client has asked: the runtime's side starts (again, for a program that has replaced another).
    func wanted() {
        guard !started, view.bridge != nil else { return }
        started = true
        view.bridge.call("__declareSemantics", [])
        view.bridge.needsFrame()
    }

    /// A tree from the runtime ("" : a program that gives none).
    func took(_ json: String) {
        let root = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
        let old = byId
        byId = [:]
        var fresh = false, said: [(AXNode, NSAccessibility.Notification)] = [], live: [String] = [], cursors: [Int: Int] = [:]
        func make(_ d: [String: Any], _ up: AnyObject, _ loud: Bool, _ lang: String?, _ was: AXNode?) -> AXNode {
            let id = (d["id"] as? NSNumber)?.intValue ?? -1
            // (a document's nodes have no id: each is matched by its place in what held it before)
            let n = (id >= 0 ? old[id] : was.flatMap { $0.id < 0 && $0.kind == d["role"] as? String ? $0 : nil }) ?? { fresh = true; return AXNode() }()
            let had = n.node, hadName = n.name, hadValue = n.accessibilityValue().map { "\($0)" }, wasNew = had.isEmpty
            n.id = id; n.view = view; n.up = up
            // (each says it, not only the top: a client reads the element it is on)
            let lang = d["role"] as? String == "group" && d["program"] != nil ? d["language"] as? String : lang
            n.language = lang
            n.node = d.filter { $0.key != "children" }
            if id >= 0 { byId[id] = n }
            let loud = loud || d["live"] != nil
            if !wasNew {
                if n.name != hadName { said.append((n, n.kind == "text" ? .valueChanged : .titleChanged)) }
                if n.accessibilityValue().map({ "\($0)" }) != hadValue { said.append((n, .valueChanged)) }
            }
            if loud, n.kind == "text" || (d["live"] != nil && (d["children"] as? [Any])?.isEmpty ?? true), !(wasNew && top.isEmpty), wasNew || n.name != hadName, !n.name.isEmpty { live.append(n.name) }
            if id < 0, let f = n.flowId { n.words = view.bridge.tree?.richFind(id: f, n.name, from: &cursors[f, default: 0]) }
            let kids = d["children"] as? [[String: Any]] ?? []
            let before = n.kids
            n.kids = kids.enumerated().map { i, k in make(k, n, loud, lang, i < before.count ? before[i] : nil) }
            // (what a block holds is inside its words; the next block is after them)
            if id < 0, let f = n.flowId, let w = n.words { cursors[f] = max(cursors[f] ?? 0, NSMaxRange(w)) }
            if before.count != n.kids.count || zip(before, n.kids).contains(where: { $0 !== $1 }) { fresh = true }
            return n
        }
        let was = top
        top = (root["children"] as? [[String: Any]] ?? []).enumerated().map { i, k in make(k, view, false, root["language"] as? String, i < was.count ? was[i] : nil) }
        for (n, note) in said { NSAccessibility.post(element: n, notification: note) }
        if fresh { NSAccessibility.post(element: view, notification: .layoutChanged) }
        for t in live { announce(t, now: false) }
        let now = byId.values.first { $0.focusedNow }
        if now !== focused {
            focused = now
            if let now { NSAccessibility.post(element: now.presented, notification: .focusedUIElementChanged) }
        }
    }

    var focus: Any? { focused?.presented }
    func hit(_ p: NSPoint) -> Any? { for n in top.reversed() { if let h = n.at(p) { return h.presented } }; return nil }
    func announce(_ text: String, now: Bool) {
        guard let w = view.window else { return }
        NSAccessibility.post(element: w, notification: .announcementRequested, userInfo: [
            .announcement: text, .priority: (now ? NSAccessibilityPriorityLevel.high : .medium).rawValue])
    }
    func told() -> String { top.map { $0.told() }.joined(separator: "\n") }
    /// The same as data: [depth, role, what it is called — a text's words, its value].
    func listed() -> String {
        var out: [[Any]] = []
        func go(_ n: AXNode, _ d: Int) {
            out.append([d, n.accessibilityRole()?.rawValue ?? "", n.accessibilityLabel() ?? (n.accessibilityRole() == .staticText ? n.accessibilityValue() as? String : nil) ?? ""])
            n.kids.forEach { go($0, d + 1) }
        }
        top.forEach { go($0, 0) }
        return (try? JSONSerialization.data(withJSONObject: out)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
    }
    /// The first node of a name (its role too, where it is said), for the control channel.
    func named(_ name: String, _ role: String? = nil) -> AXNode? {
        func find(_ ns: [AXNode]) -> AXNode? {
            for n in ns { if n.name == name, role == nil || n.kind == role { return n }; if let k = find(n.kids) { return k } }
            return nil
        }
        return find(top)
    }
    func ask(_ n: AXNode, _ action: String) -> Bool {
        switch action {
        case "press": return n.accessibilityPerformPress()
        case "increment": return n.accessibilityPerformIncrement()
        case "decrement": return n.accessibilityPerformDecrement()
        case "escape": return n.accessibilityPerformCancel()
        case "showMenu": return n.accessibilityPerformShowMenu()
        case "focus": n.setAccessibilityFocused(true); return true
        case "scroll": n.accessibilityPerformAction(NSAccessibility.Action(rawValue: "AXScrollToVisible")); return true
        default: return false
        }
    }
}

extension DeclareView {
    override func isAccessibilityElement() -> Bool { false }
    override func accessibilityChildren() -> [Any]? { ax.wanted(); return ax.top.map { $0.presented } }
    override func accessibilityHitTest(_ point: NSPoint) -> Any? { ax.wanted(); return ax.hit(point) ?? super.accessibilityHitTest(point) }
    override var accessibilityFocusedUIElement: Any? { ax.wanted(); return ax.focus ?? super.accessibilityFocusedUIElement }
}
