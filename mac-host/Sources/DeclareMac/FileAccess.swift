// FileAccess — which files on this Mac a window's program may read. Every loader asks here before it opens
// one (data, pictures, fonts, sound and video, islands' pages, what the compiler includes), whatever address
// it was given:
//
//   what this app carries                    always
//   a file the person chose, dropped or pasted   always
//   a program built into its own app         nothing else: what it needs is inside it
//   a program from a web address             nothing else, as in a browser
//   a program opened from disk               any file: it is run as a script is with node, by a developer
//                                            who chose it. Until an island in it shows a program from the
//                                            web, which is content and runs in the same engine: then none

// A path is judged where it leads: `..` and symbolic links are followed first.

import Foundation

final class FileAccess {
    private let lock = NSLock()
    /// The window's program came from disk, and may read any file.
    private var fromDisk = false
    private var chosen = Set<String>()
    /// Code from a web address has run in this window's engine. What it left there would run beside
    /// whatever came next, so the window goes on to no program from disk (ProgramWindow.open).
    private(set) var ranWebCode = false

    /// The window is about to run this program. Whatever the last one was given is not this one's.
    func opened(_ address: String) {
        let url = URL(string: FileAccess.target(of: address))
        lock.lock(); defer { lock.unlock() }
        chosen = []; fromDisk = false
        guard let url, url.isFileURL else { ranWebCode = true; return }
        fromDisk = !ranWebCode && !Packaged.isPackaged && !FileAccess.isOurs(url.absoluteString)
    }
    /// The compiler is taking source from a web address for this window. As an island's program it is
    /// content, and files close to the whole window before it runs. As an include it is part of the
    /// program that names it, as an npm package is, and has what that has. Either way it has run here.
    func takesWebCode(asIsland: Bool) {
        lock.lock(); defer { lock.unlock() }
        if asIsland, fromDisk { NSLog("[files] an island shows a program from the web: files are closed to this window"); fromDisk = false }
        ranWebCode = true
    }
    /// May this window's program include source from here? What a program from disk includes can read the
    /// person's files, so it comes over https, where nobody on the way can change it, or from this Mac.
    func mayInclude(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "http", !["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host?.lowercased() ?? "") else { return true }
        lock.lock(); defer { lock.unlock() }
        return !fromDisk
    }
    /// The person chose these, dropped them in or pasted them.
    func choose(_ records: [[String: Any]]) {
        let paths = records.compactMap { ($0["url"] as? String).flatMap(URL.init(string:)).map(FileAccess.real) }
        lock.lock(); chosen.formUnion(paths); lock.unlock()
    }
    /// May the program read what is at this address? (Anything that is not a file is the network's to refuse.)
    func mayRead(_ url: URL) -> Bool {
        guard url.isFileURL else { return url.scheme != nil && url.scheme?.lowercased() != "file" }
        let path = FileAccess.real(url)
        if FileAccess.within(path, FileAccess.resources) { return true }
        lock.lock(); let may = fromDisk || chosen.contains(path); lock.unlock()
        if may { return true }
        NSLog("[files] refused: %@", path)
        return false
    }
    func mayRead(_ address: String) -> Bool { address.hasPrefix("data:") || (URL(string: address).map(mayRead) ?? false) }

    /// The program an address is about: the Viewer and the error page stand for their `subject`, and
    /// whatever is asked of an address is asked of that.
    static func target(of address: String) -> String {
        var a = address
        for _ in 0..<8 {
            guard isOurs(a), let s = URLComponents(string: a)?.queryItems?.first(where: { $0.name == "subject" })?.value, !s.isEmpty else { return a }
            a = s
        }
        return "file:///"        // (pages about pages without end: no program, and nothing of ours)
    }
    /// Does this address lead to a file outside the app?
    static func leadsToDisk(_ address: String) -> Bool { let t = target(of: address); return URL(string: t)?.isFileURL == true && !isOurs(t) }

    /// Is this address inside the app itself?
    static func isOurs(_ address: String) -> Bool { URL(string: address).map { $0.isFileURL && within(real($0), resources) } ?? false }

    private static let resources: String = Bundle.main.resourceURL.map(real) ?? "/nowhere"
    private static func real(_ url: URL) -> String { url.standardizedFileURL.resolvingSymlinksInPath().path }
    private static func within(_ path: String, _ folder: String) -> Bool { path == folder || path.hasPrefix(folder.hasSuffix("/") ? folder : folder + "/") }
}
