// Recents — File ▸ Open Recent: the programs a person opened, from disk or an address, newest first. (Only
// what they opened themselves: not where a program's own links led, and nothing a test opened.)

import AppKit

final class Recents: NSObject, NSMenuDelegate {
    static let shared = Recents()
    private static let key = "recentPrograms", most = 10

    static func note(_ address: String) {
        guard !Launch.isAutomated, !Packaged.isPackaged, !address.isEmpty else { return }
        let all = [address] + saved.filter { $0 != address }
        UserDefaults.standard.set(Array(all.prefix(most)), forKey: key)
    }
    private static var saved: [String] { UserDefaults.standard.stringArray(forKey: key) ?? [] }

    func item() -> NSMenuItem {
        let item = NSMenuItem(title: "Open Recent", action: nil, keyEquivalent: ""), menu = NSMenu(title: "Open Recent")
        menu.delegate = self
        item.submenu = menu
        return item
    }
    /// Filled as it opens. A file that is gone is left out, and kept: its disk may come back.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        for a in Self.saved {
            let u = URL(string: a), file = u?.isFileURL == true
            if file, !FileManager.default.fileExists(atPath: u!.path) { continue }
            let i = menu.addItem(withTitle: file ? u!.lastPathComponent : a, action: #selector(open(_:)), keyEquivalent: "")
            i.target = self; i.representedObject = a
            if file { i.toolTip = (u!.path as NSString).abbreviatingWithTildeInPath }
        }
        if menu.items.isEmpty { return }
        menu.addItem(.separator())
        menu.addItem(withTitle: "Clear Menu", action: #selector(clear), keyEquivalent: "").target = self
    }
    @objc private func open(_ i: NSMenuItem) { if let a = i.representedObject as? String { (NSApp.delegate as? AppDelegate)?.openForPerson(a) } }
    @objc private func clear() { UserDefaults.standard.removeObject(forKey: Self.key) }
}
