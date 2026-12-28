// External — where a program's link goes when it is not to another program (App.openURL, App.openWindow,
// a view's `link`, a link in a document): an ordinary web page to the person's browser, mail, a call or a
// message to the app they use for it. The program stays where it is.
//
// Only those: a local file, or another app's own scheme, is not something a program may open.

import AppKit

enum External {
    private static let schemes: Set<String> = ["http", "https", "mailto", "tel", "sms"]
    /// The last address handed over, for a rig: under automation it is only noted (`opened`, Control.swift).
    nonisolated(unsafe) private(set) static var last = ""

    /// Is `address` the system's to open? A program's own address ends in `.declare`, whatever serves it.
    static func takes(_ address: String) -> Bool {
        guard let u = URL(string: address), let s = u.scheme?.lowercased(), schemes.contains(s) else { return false }
        return !(s.hasPrefix("http") && u.path.lowercased().hasSuffix(".declare"))
    }
    static func open(_ address: String) {
        guard let u = URL(string: address), let s = u.scheme?.lowercased(), schemes.contains(s) else {
            NSLog("[link] not opened: %@", address)
            return
        }
        DispatchQueue.main.async {
            last = address
            if !Launch.isAutomated { NSWorkspace.shared.open(u) }
        }
    }
}
