// Person — what the system knows of the person at this Mac that a program may read: the languages they
// prefer (`app.systemLanguages`), their accessibility display settings (`app.accessibilitySettings`), and
// whether a window has their attention (`app.windowActive`). The environment answers the runtime's own
// questions with these (browser/mac-env.js: navigator.languages, the prefers-… queries,
// document.hasFocus), so the runtime asks here as it asks a browser.
//
// Under automation the answers are fixed — English, nothing asked for, every window active — or a run
// would differ with whoever's Mac it is on; a rig sets them (`person …`, Control.swift).

import AppKit

enum Person {
    /// What a rig has said, by name; nil: the system's own answer, or under automation the fixed one.
    nonisolated(unsafe) static var languagesSaid: [String]?
    nonisolated(unsafe) static var prefersSaid: String?
    nonisolated(unsafe) static var activeSaid: Bool?

    /// Most preferred first, as BCP-47 tags.
    static var languages: [String] {
        if let l = languagesSaid { return l }
        return Launch.isAutomated ? ["en"] : Locale.preferredLanguages
    }
    /// The display settings that are on, of "motion", "contrast" and "transparency".
    static var prefers: String {
        if let p = prefersSaid { return p }
        if Launch.isAutomated { return "" }
        let w = NSWorkspace.shared
        return [w.accessibilityDisplayShouldReduceMotion ? "motion" : nil, w.accessibilityDisplayShouldIncreaseContrast ? "contrast" : nil,
                w.accessibilityDisplayShouldReduceTransparency ? "transparency" : nil].compactMap { $0 }.joined(separator: " ")
    }
    /// Frontmost, and the window keys go to: the web's "focused".
    static func active(_ w: NSWindow?) -> Bool {
        if let a = activeSaid { return a }
        return Launch.isAutomated || (NSApp.isActive && w?.isKeyWindow == true)
    }

    /// `changed` as the person changes any of it while the app runs. The app coming forward and going back is
    /// here as well as each window's own becoming key: whichever comes last, the program hears how it ended.
    static func watch(_ changed: @escaping () -> Void) {
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main) { _ in changed() }
        for name in [NSLocale.currentLocaleDidChangeNotification, NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in changed() }
        }
    }
}
