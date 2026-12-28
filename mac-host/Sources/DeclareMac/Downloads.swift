// Downloads — a program from disk can read the person's files (FileAccess), and a downloaded one may have been
// opened without a thought: from the Finder, by a double-click. So a file macOS has marked as coming from
// somewhere else (its quarantine attribute, which a browser, Mail or Messages sets) is asked about once.

import AppKit

enum Downloads {
    private static let key = "openedDownloads"

    /// macOS's mark on a file that came from elsewhere: when, and by what; nil on one that did not.
    static func mark(_ url: URL) -> String? {
        guard url.isFileURL else { return nil }
        let path = url.resolvingSymlinksInPath().path, name = "com.apple.quarantine", n = getxattr(path, name, nil, 0, 0, 0)
        guard n > 0 else { return nil }
        var bytes = [UInt8](repeating: 0, count: n)
        return getxattr(path, name, &bytes, n, 0, 0) == n ? String(decoding: bytes, as: UTF8.self) : nil
    }
    /// May this be opened? Asked of the person for a downloaded program they have not yet said yes to. (The
    /// same file downloaded again bears a new mark, and is asked about again.)
    static func mayOpen(_ address: String) -> Bool {
        guard !Launch.isAutomated, let url = URL(string: address), let mark = mark(url) else { return true }
        let id = url.resolvingSymlinksInPath().path + "\n" + mark
        var yes = UserDefaults.standard.stringArray(forKey: key) ?? []
        if yes.contains(id) { return true }
        let a = NSAlert()
        a.messageText = "“\(url.lastPathComponent)” was downloaded or sent to this Mac. Open it?"
        a.informativeText = "It is a program, and can read the files on your Mac. Open it only if you trust where it came from."
        a.addButton(withTitle: "Cancel")
        a.addButton(withTitle: "Open")
        NSApp.activate(ignoringOtherApps: true)
        guard a.runModal() == .alertSecondButtonReturn else { return false }
        yes.append(id)
        UserDefaults.standard.set(Array(yes.suffix(200)), forKey: key)
        return true
    }
}
