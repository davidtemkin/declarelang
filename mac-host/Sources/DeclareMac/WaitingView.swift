// WaitingView — what a window shows while its program is fetched and compiled, when that takes more than a
// moment (ProgramWindow.waitSoon): the system's spinner, and the program's name.

import AppKit

final class WaitingView: NSView {
    let words: String

    init(for address: String) {
        let file = URL(string: address)?.deletingPathExtension().lastPathComponent ?? ""
        let name = file.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ")
        words = Packaged.isPackaged ? "Opening \(Packaged.name)…" : name.isEmpty ? "Opening…" : "Opening \(name.prefix(1).uppercased() + name.dropFirst())…"
        super.init(frame: .zero)
        wantsLayer = true
        layer?.zPosition = 1_000_000        // (over whatever the window's own tree holds)
        let spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.isIndeterminate = true
        spinner.startAnimation(nil)
        let label = NSTextField(labelWithString: words)
        label.textColor = .secondaryLabelColor
        let stack = NSStackView(views: [spinner, label])
        stack.orientation = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([stack.centerXAnchor.constraint(equalTo: centerXAnchor), stack.centerYAnchor.constraint(equalTo: centerYAnchor)])
    }
    required init?(coder: NSCoder) { nil }
    override var wantsUpdateLayer: Bool { true }
    override func updateLayer() { layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor }
}
