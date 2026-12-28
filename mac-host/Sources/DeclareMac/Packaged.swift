// Packaged — is this app one Declare program, built into it (declarec --platform=mac)? Its Info.plist says so,
// and what the program is called. Such an app runs that program and nothing else: it opens no address or
// file, carries no compiler, and has none of the development app's tools.

import AppKit

/// The DECLARE_ variables a developer's tools start the app with. An app built from one program takes none
/// of them: whoever starts it cannot open its test channel, change how it runs or have it write files.
enum Env {
    static let vars: [String: String] = Packaged.isPackaged && !Packaged.testable ? [:] : ProcessInfo.processInfo.environment
}

enum Packaged {
    private static func info(_ key: String) -> String? { Bundle.main.object(forInfoDictionaryKey: key) as? String }
    /// The program's file name in Resources/app, "calendar.declare"; nil in the development app.
    static let program: String? = info("DeclareProgram")
    static var isPackaged: Bool { program != nil }
    /// Built to be driven by a test (never by default): only such an app opens the test channel.
    static let testable = info("DeclareTestChannel") == "yes"

    static var address: String {
        guard let p = program, let r = Bundle.main.resourceURL else { return "" }
        return r.appendingPathComponent("app", isDirectory: true).appendingPathComponent(p).absoluteString
    }
    static var name: String { info("CFBundleDisplayName") ?? info("CFBundleName") ?? "Declare" }
    /// The first window's size, where the build was told one.
    static let size = size(of: "DeclareWindow")
    /// The smallest it may be made, where the program or the build says.
    static let smallest = size(of: "DeclareSmallestWindow")
    private static func size(of key: String) -> NSSize? {
        guard let s = info(key) else { return nil }
        let n = s.split(separator: "x").compactMap { Double($0) }
        return n.count == 2 ? NSSize(width: n[0], height: n[1]) : nil
    }
}
